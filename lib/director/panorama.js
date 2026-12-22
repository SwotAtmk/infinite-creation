// lib/director/panorama.js
// 场景图全景模式：根据场景资产参考图，调用 Qwen-Image 2.1 + Pano360 LoRA 工作流，
// 生成单张 2:1 等距柱状（equirectangular）360° 全景图，落盘到项目目录供导演台作为环境背景加载。
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  Assets, loadConfig, projectDir, logger, resolveProjectPath,
  checkBackend, getDefaultSpecById, runWorkflow, pickOutput, downloadToFile, uploadTaskInput,
  llmChat, buildVisionUserMessage,
} from '../core/index.js';
import {
  PANORAMA_WIDTH, PANORAMA_HEIGHT, PANORAMA_PROMPT_VERSION,
  buildPanoramaPrompt, buildSceneDescriptionPrompt, normalizePanoramaDescription, fallbackPanoramaDescription,
} from './panorama-spec.js';

export const PANORAMA_SPEC_ID = 'qwen_image_2_1_panorama_i2i';

// 同一工程同一场景资产的并发请求合并（避免连点重复提交生图）
const inflight = new Map();

// 全景专用工作流规格：单图 → 2:1 全景（Pano360 LoRA + 空 latent + 2048×1024）
export function panoramaWorkflowSpec() {
  const spec = getDefaultSpecById(PANORAMA_SPEC_ID);
  if (!spec) throw new Error('未找到全景工作流规格：' + PANORAMA_SPEC_ID);
  return spec;
}

function panoRelPath(projectId, assetId, key) {
  return `projects/${projectId}/director-panoramas/${assetId}/${key}/panorama.png`;
}

function mimeFromPath(p) {
  const m = String(p || '').match(/\.(jpe?g|webp|png)$/i);
  if (!m) return 'image/png';
  const ext = m[1].toLowerCase();
  return ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
}

// 求出该场景全景图的英文场景描述（带缓存，避免每次重新调 LLM 导致描述漂移）
async function resolveSceneDescription({ projectId, asset, imageBuf, imagePath }) {
  const imgSig = crypto.createHash('sha1').update(imageBuf).digest('hex').slice(0, 12);
  const cacheFile = path.join(projectDir(projectId), 'director-panoramas', asset.id, `scene-desc-${imgSig}.json`);
  try {
    if (fs.existsSync(cacheFile)) {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      const desc = normalizePanoramaDescription(cached?.description);
      if (desc) return { description: desc, source: cached.source || 'cache' };
    }
  } catch { /* ignore broken cache */ }

  let description = '';
  let source = 'fallback';
  const cfg = loadConfig();
  const llmCfg = cfg?.llm;
  if (llmCfg?.baseUrl) {
    try {
      const mime = mimeFromPath(imagePath);
      const dataUrl = `data:${mime};base64,${imageBuf.toString('base64')}`;
      const messages = [
        { role: 'system', content: 'You write short, precise English captions for panorama generation. Output only one sentence.' },
        buildVisionUserMessage(buildSceneDescriptionPrompt(asset.name, asset.description), [dataUrl]),
      ];
      const { content } = await llmChat(llmCfg, messages, { temperature: 0.3, maxTokens: 4000, timeoutMs: 90000 });
      const norm = normalizePanoramaDescription(content);
      if (norm) { description = norm; source = 'llm'; }
    } catch (e) {
      logger.warn('[director/panorama] LLM 生成场景描述失败，使用兜底描述：' + (e?.message || e));
    }
  }
  if (!description) description = fallbackPanoramaDescription(asset.name, asset.description);
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ description, source, image: imagePath || '', createdAt: new Date().toISOString() }, null, 2));
  } catch { /* ignore cache write failure */ }
  return { description, source };
}

// 生成（或复用缓存）某场景资产的 360° 全景图。
// 返回 { assetId, name, image_path, key, panorama: 'projects/<pid>/director-panoramas/.../panorama.png', width, height, description, generated, cached }
// panorama 路径前端加 /files/ 前缀即可加载。
export async function generateScenePanorama({ projectId, assetId, force = false, onProgress } = {}) {
  const k = `${projectId}:${assetId}`;
  if (inflight.has(k)) return inflight.get(k);
  const p = _generate({ projectId, assetId, force, onProgress }).finally(() => inflight.delete(k));
  inflight.set(k, p);
  return p;
}

async function _generate({ projectId, assetId, force, onProgress }) {
  const asset = Assets.get(assetId);
  if (!asset || asset.project_id !== projectId) {
    const e = new Error('场景资产不存在'); e.status = 404; throw e;
  }
  if (asset.category !== 'scene') {
    const e = new Error('该资产不是场景资产，无法生成场景全景图'); e.status = 400; throw e;
  }
  const imageAbs = resolveProjectPath(projectId, asset.image_path || '');
  if (!imageAbs || !fs.existsSync(imageAbs)) {
    const e = new Error('场景参考图不存在，请先生成或上传场景图'); e.status = 400; throw e;
  }
  const imageBuf = fs.readFileSync(imageAbs);

  if (onProgress) onProgress({ phase: 'describe' });
  const { description, source: descSource } = await resolveSceneDescription({
    projectId, asset, imageBuf, imagePath: asset.image_path,
  });

  const key = crypto.createHash('sha1')
    .update(imageBuf).update('\n').update(PANORAMA_PROMPT_VERSION).update('\n').update(description)
    .digest('hex').slice(0, 10);
  const relPath = panoRelPath(projectId, assetId, key);
  const absPath = path.join(projectDir(projectId), 'director-panoramas', assetId, key, 'panorama.png');
  fs.mkdirSync(path.dirname(absPath), { recursive: true });

  const baseInfo = {
    assetId, name: asset.name, image_path: asset.image_path, key,
    panorama: relPath, width: PANORAMA_WIDTH, height: PANORAMA_HEIGHT,
    description, description_source: descSource,
  };

  if (!force && fs.existsSync(absPath) && fs.statSync(absPath).size > 0) {
    logger.info(`[director/panorama] 复用缓存全景图 ${assetId}（${key}）`);
    return { ...baseInfo, generated: 0, cached: true };
  }

  // 先确认生图后端可用
  const cfg = loadConfig();
  const be = await checkBackend(cfg);
  if (!be?.ok) {
    const where = cfg?.comfyui?.provider === 'runninghub' ? 'RunningHub' : (cfg?.comfyui?.baseUrl || 'ComfyUI');
    const err = new Error(`生图后端不可用（${where}）：${be?.error || '无法连接'}。请先启动生图后端后再试。`);
    err.status = 503;
    err.code = 'PANORAMA_BACKEND_DOWN';
    throw err;
  }

  if (onProgress) onProgress({ phase: 'upload' });
  const refName = await uploadTaskInput(cfg, imageAbs, `pano_ref_${assetId.slice(0, 8)}_${key}${path.extname(imageAbs) || '.png'}`);

  const spec = panoramaWorkflowSpec();
  const baseSeed = parseInt(key.slice(0, 8), 16) % 2147483647;
  const timeoutMs = (Number(cfg?.generation?.imageTimeoutMinutes) || 30) * 60 * 1000;
  const tmpPath = `${absPath}.tmp`;

  if (onProgress) onProgress({ phase: 'generating' });
  try {
    const params = {
      positive_prompt: buildPanoramaPrompt(description),
      image: refName,
      seed: baseSeed,
      filename_prefix: `panorama/${assetId.slice(0, 8)}_${key}`,
      width: PANORAMA_WIDTH,
      height: PANORAMA_HEIGHT,
      use_empty_latent: true,
    };
    const { outputs } = await runWorkflow(cfg, spec, params, {
      timeoutMs,
      projectId,
      subject: `${asset.name || '场景'}·360°全景`,
      dedupeKey: `panorama:${projectId}:${assetId}:${key}`,
      onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); },
    });
    const img = pickOutput(outputs, 'images');
    if (!img) throw new Error('生图工作流未返回图片');
    await downloadToFile(cfg, img, tmpPath);
    if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size === 0) throw new Error('下载的图片为空');
    fs.renameSync(tmpPath, absPath);
    logger.info(`[director/panorama] ${asset.name || assetId} 360° 全景完成（${key}）`);
  } catch (e) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    const err = new Error(`场景全景图生成失败：${e.message}`);
    err.status = 502;
    err.code = 'PANORAMA_GENERATE_FAILED';
    throw err;
  }

  return { ...baseInfo, generated: 1, cached: false };
}
