// lib/director/sculta.js
// sculta 场景建模：Sculta-Pipe 脚本 → GLB（多部件场景，每个部件是独立 named node）
// 供「从分镜导入」链路使用：场景资产带图 → LLM 识图生成建模脚本 → 导出 GLB → 导演台加载。
// 注意：本模块被前端页面 import（FALLBACK_SCENE_SCRIPT），不能用 node: 前缀协议——
// webpack 对 node:crypto 报 UnhandledSchemeError，统一用裸 'crypto'/'fs'/'path'。
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { projectDir } from '../core/config.js';
import { logger } from '../core/logger.js';

// 建模产物缓存目录：data/director-scenes/<projectId>/<assetId>-<hash>.glb
// 按资产 id + 脚本 hash 缓存：同一场景图重复导入不重复建模；脚本变了自动失效。
function sceneCacheDir(projectId) {
  return path.join(projectDir(projectId), 'director-scenes');
}

function cacheKey(script) {
  return crypto.createHash('sha1').update(script).digest('hex').slice(0, 12);
}

// 规范化 LLM 生成的脚本：sculta 0.4.7 不支持 export() 语句（末行赋值即导出）。
// LLM 偶发会输出 `export(x)` / `export x` / `scene=true` 之类，这里统一剥掉/改写，避免整场建模失败。
export function normalizeSceneScript(script) {
  let s = String(script || '');
  const lines = s.split('\n');
  const out = [];
  let exported = null;
  for (const line of lines) {
    const trimmed = line.trim();
    // export(...) → 记录其参数作为导出对象，末行改为 `scene = <arg>`
    let m = /^export\s*\(\s*(.+?)\s*\)\s*;?\s*$/.exec(trimmed);
    if (m) { exported = m[1]; continue; }
    // export x → scene = x
    m = /^export\s+([^=;\n]+?)\s*;?\s*$/.exec(trimmed);
    if (m) { exported = m[1]; continue; }
    // scene=true / --scene 这类导出开关直接丢弃（末行赋值已足够导出）
    if (/^(scene\s*=\s*true|--scene|set\s+scene\s*=?\s*true)\s*;?$/i.test(trimmed)) continue;
    out.push(line);
  }
  if (exported) out.push(`scene = ${exported}`);
  s = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

// 生成场景 GLB：script 是 Sculta-Pipe 代码（units('m') 开头，最后一行导出）
// 返回 { glbPath, relPath, bytes }；relPath 相对项目目录，可经 /files/<rel> 静态托管。
export async function buildSceneGlb(projectId, assetId, script) {
  script = normalizeSceneScript(script);
  const dir = sceneCacheDir(projectId);
  fs.mkdirSync(dir, { recursive: true });
  const key = cacheKey(script);
  const fileName = `${assetId}-${key}.glb`;
  const glbPath = path.join(dir, fileName);
  if (fs.existsSync(glbPath) && fs.statSync(glbPath).size > 0) {
    return { glbPath, relPath: relOf(projectId, glbPath), bytes: fs.statSync(glbPath).size, cached: true };
  }
  const { exportMesh } = await import('sculta-3d');
  const glb = await exportMesh(script, 'glb', { strict: true });
  if (!glb || glb.length < 64) throw new Error('sculta 导出 GLB 为空');
  fs.writeFileSync(glbPath, glb);
  logger.info(`[director/sculta] 场景建模完成 ${assetId}（${glb.length} bytes）`);
  return { glbPath, relPath: relOf(projectId, glbPath), bytes: glb.length, cached: false };
}

function relOf(projectId, absPath) {
  return path.relative(projectDir(projectId), absPath).split(path.sep).join('/');
}

// 校验 LLM 生成的 Sculta-Pipe 脚本：必须含 units('m')、至少一个 box/cyl 原语、
// 且以赋值或导出语句结尾。只做轻量语法冒烟（evalPipe），不通过则抛错。
export async function validateSceneScript(script) {
  const s = normalizeSceneScript(script);
  if (!/units\(\s*['"]m['"]\s*\)/.test(s)) throw new Error('脚本缺少 units(\'m\')');
  if (!/\b(box|cyl|cone|sphere|torus|pipe|revolve|extrude2d)\s*\(/.test(s)) throw new Error('脚本没有建模原语');
  const { evalPipe } = await import('sculta-3d');
  const obs = await evalPipe(s, { strict: true });
  const text = String(obs?.text || '');
  if (/error|Error/.test(text) && !/OK/.test(text)) throw new Error('脚本求值失败：' + text.slice(0, 200));
  return true;
}

// 内置示例脚本：LLM 不可用时的兜底（一个简单房间）
// 定义在 scene-script.js（无 Node 依赖，前端可安全 import），这里 re-export 保持后端兼容。
export { FALLBACK_SCENE_SCRIPT } from './scene-script.js';