// lib/director/gaussian.js
// 按场景参考图（或 360° 全景图）现场生成 3D 高斯（SHARP 单图重建），落盘到项目目录供导演台加载。
// 流程：图片 → 裁透视切片（带 EXIF 焦距）→ SHARP CLI 推理出 .ply → 精简 → 缓存并按 /files/ 暴露。
// 支持两种来源：imageUrl=场景参考图（直接生成，无需 360° 全景）、panoramaUrl=ERP 全景（裁正前方视角）。
// 生成是异步任务，通过 jobId 轮询进度（裁图 / 重建 / 精简 / 完成），前端据此显示生成弹框。
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'node:child_process';
import { projectDir, PROJECTS_DIR, logger } from '../core/index.js';

// SHARP 装在独立 venv（不碰 ComfyUI 常驻）；图像处理用 ComfyUI venv 的 numpy/PIL/piexif。
const SHARP_ROOT = process.env.IC_SHARP_ROOT || '/home/hx/1/sharp-env';
const SHARP_BIN = path.join(SHARP_ROOT, '.venv/bin/sharp');
const SHARP_MODEL = path.join(SHARP_ROOT, 'models/sharp_2572gikvuh.pt');
const IMG_PYTHON = process.env.IC_IMG_PYTHON || '/home/hx/1/ComfyUI/venv/bin/python';
const CROP_SCRIPT = path.resolve(process.cwd(), 'lib/director/erp_crop.py');
const PREPARE_REF_SCRIPT = path.resolve(process.cwd(), 'lib/director/prepare_ref.py');
const SIMPLIFY_SCRIPT = path.resolve(process.cwd(), 'lib/director/gaussian_simplify.py');
// 精简目标点数：把 SHARP 上百万碎点抽稀成简洁的大块面（可用环境变量调）
const SIMPLIFY_TARGET = Math.max(10000, Number(process.env.IC_GAUSSIAN_TARGET) || 160000);

// 内存任务表：{ jobId -> { phase, pct, done, error, result } }
const jobs = new Map();
// 同一全景并发请求合并（避免连点重复跑 SHARP / 抢显存）
const inflight = new Map();

function run(cmd, args, { cwd, timeoutMs = 300000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('子进程超时')); }, timeoutMs);
    child.on('error', e => { clearTimeout(t); reject(e); });
    child.on('close', code => {
      clearTimeout(t);
      if (code === 0) resolve({ out, err });
      else reject(new Error(`${path.basename(cmd)} 退出码 ${code}: ${(err || out).trim().slice(-600)}`));
    });
  });
}

function countPlyVertices(plyPath) {
  if (!fs.existsSync(plyPath)) return null;
  const fd = fs.openSync(plyPath, 'r');
  try {
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const m = buf.toString('latin1', 0, n).match(/element vertex (\d+)/);
    return m ? Number(m[1]) : null;
  } finally { fs.closeSync(fd); }
}

// 从 /files/projects/<pid>/... 形式的 URL 解析出绝对路径并校验越界。
// 全景图资产可能来自导入的来源工程（与当前导演台工程 id 不同），故按 PROJECTS_DIR 校验，
// 与 server.js 的 /files/ 静态映射保持一致；生成产物仍落在当前 projectId 下。
function imageAbsFromUrl(url) {
  const s = String(url || '').split('?')[0];
  const m = s.match(/^\/files\/(projects\/[^/]+\/.*)$/);
  if (!m) return null;
  let rel;
  try { rel = decodeURIComponent(m[1]); } catch { return null; }
  const sub = rel.slice('projects/'.length);
  const abs = path.resolve(PROJECTS_DIR, sub);
  const safe = path.relative(PROJECTS_DIR, abs);
  if (!safe || safe.startsWith('..') || path.isAbsolute(safe)) return null;
  return abs;
}

// 启动一个高斯生成任务，返回 jobId（缓存命中则直接返回 done + result）
// source 可为场景参考图 imageUrl（直出，无需全景）或 ERP 全景 panoramaUrl（裁正前方视角）
export function startGaussianJob({ projectId, panoramaUrl = '', imageUrl = '', yaw = null, force = false }) {
  const kind = imageUrl ? 'reference' : 'panorama';
  const sourceUrl = imageUrl || panoramaUrl;
  const abs = imageAbsFromUrl(sourceUrl);
  if (!abs) {
    const e = new Error('图片路径无效'); e.status = 400; throw e;
  }
  if (!fs.existsSync(abs)) {
    const e = new Error('场景图片文件不存在'); e.status = 404; throw e;
  }
  if (!fs.existsSync(SHARP_BIN) || !fs.existsSync(SHARP_MODEL)) {
    const e = new Error('SHARP 环境未就绪（缺少 sharp 可执行文件 or 模型）'); e.status = 503; throw e;
  }

  const hash = crypto.createHash('sha1').update(kind).update('\n').update(fs.readFileSync(abs));
  if (kind === 'panorama') hash.update('\n').update(String(yaw ?? ''));
  const key = hash.digest('hex').slice(0, 12);
  const outRel = `projects/${projectId}/director-gaussian/${key}/scene.ply`;
  const outAbs = path.join(projectDir(projectId), 'director-gaussian', key, 'scene.ply');
  const result = {
    url: '/files/' + outRel, ply: outRel, key, count: countPlyVertices(outAbs),
    yaw: kind === 'panorama' ? yaw : null, kind, source: sourceUrl,
  };

  const fullAbs = path.join(path.dirname(outAbs), 'scene-full.ply');
  // 兼容旧的未精简缓存：若 scene.ply 点数仍远超目标且没有 raw 备份，走一次异步精简（不必重跑 SHARP）
  const oldUnsimplified = fs.existsSync(outAbs) && !fs.existsSync(fullAbs)
    && (result.count || 0) > SIMPLIFY_TARGET * 1.25;
  if (!force && fs.existsSync(outAbs) && fs.statSync(outAbs).size > 0 && !oldUnsimplified) {
    return { jobId: null, done: true, result: { ...result, cached: true } };
  }

  const cacheKey = `${projectId}:${outRel}`;
  if (inflight.has(cacheKey)) return { jobId: inflight.get(cacheKey), done: false };

  const jobId = crypto.randomUUID();
  if (oldUnsimplified) {
    jobs.set(jobId, { phase: 'simplify', pct: 80, done: false, error: null, result: null });
    inflight.set(cacheKey, jobId);
    _simplifyExisting({ jobId, outAbs, fullAbs, result }).finally(() => inflight.delete(cacheKey));
    return { jobId, done: false };
  }

  jobs.set(jobId, { phase: 'crop', pct: 10, done: false, error: null, result: null });
  inflight.set(cacheKey, jobId);
  _runJob({ jobId, abs, outAbs, result, yaw, kind }).finally(() => inflight.delete(cacheKey));
  return { jobId, done: false };
}

async function _runJob({ jobId, abs, outAbs, result, yaw, kind }) {
  const job = jobs.get(jobId);
  const workDir = path.dirname(outAbs);
  const cropPath = path.join(workDir, 'crop.png');
  const sharpOutDir = path.join(workDir, 'sharp-out');
  try {
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(sharpOutDir, { recursive: true });
    job.phase = 'crop'; job.pct = 15;
    const prepArgs = kind === 'reference'
      ? [PREPARE_REF_SCRIPT, abs, cropPath]
      : [CROP_SCRIPT, abs, cropPath, String(yaw ?? 0)];
    await run(IMG_PYTHON, prepArgs, { timeoutMs: 60000 });

    job.phase = 'reconstruct'; job.pct = 35;
    await run(SHARP_BIN, [
      'predict', '-i', cropPath, '-o', sharpOutDir,
      '-c', SHARP_MODEL, '--device', 'cuda', '-v',
    ], { cwd: SHARP_ROOT, timeoutMs: 300000 });

    const generated = path.join(sharpOutDir, 'crop.ply');
    if (!fs.existsSync(generated)) throw new Error('SHARP 未生成 .ply 文件');
    // 原始重建结果另存 scene-full.ply，供重新调精简强度时使用；对外暴露的是精简后的 scene.ply
    fs.renameSync(generated, path.join(workDir, 'scene-full.ply'));

    job.phase = 'simplify'; job.pct = 85;
    await run(IMG_PYTHON, [SIMPLIFY_SCRIPT, path.join(workDir, 'scene-full.ply'), outAbs, '--target', String(SIMPLIFY_TARGET)],
      { timeoutMs: 120000 });

    job.phase = 'done'; job.pct = 100; job.done = true;
    job.result = { ...result, count: countPlyVertices(outAbs), cached: false };
    logger.info(`[director/gaussian] 已生成 ${result.ply}（精简后 ${job.result.count} 个高斯点）`);
  } catch (e) {
    job.phase = 'error'; job.done = true; job.error = e.message;
    logger.warn(`[director/gaussian] 生成失败：${e.message}`);
  }
}

// 把旧的未精简缓存就地精简（无需重跑 SHARP）
async function _simplifyExisting({ jobId, outAbs, fullAbs, result }) {
  const job = jobs.get(jobId);
  try {
    job.phase = 'simplify'; job.pct = 80;
    fs.renameSync(outAbs, fullAbs);
    await run(IMG_PYTHON, [SIMPLIFY_SCRIPT, fullAbs, outAbs, '--target', String(SIMPLIFY_TARGET)],
      { timeoutMs: 120000 });
    job.phase = 'done'; job.pct = 100; job.done = true;
    job.result = { ...result, count: countPlyVertices(outAbs), cached: false };
    logger.info(`[director/gaussian] 已精简旧缓存 ${result.ply} → ${job.result.count} 个高斯点`);
  } catch (e) {
    // 精简失败时恢复原文件，不影响已有缓存可用
    if (!fs.existsSync(outAbs) && fs.existsSync(fullAbs)) {
      try { fs.renameSync(fullAbs, outAbs); } catch { /* ignore */ }
    }
    job.phase = 'error'; job.done = true; job.error = e.message;
    logger.warn(`[director/gaussian] 精简失败：${e.message}`);
  }
}

export function getGaussianJob(jobId) {
  const j = jobs.get(jobId);
  if (!j) return null;
  // 完成后保留一段时间供前端取结果，避免内存无限增长
  if (j.done && jobs.size > 100) {
    for (const [k, v] of jobs) if (v.done) jobs.delete(k);
  }
  return { ...j };
}
