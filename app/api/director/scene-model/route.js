// app/api/director/scene-model/route.js
// 场景资产 → sculta 建模：读取场景资产的参考图 → LLM 视觉识图生成 Sculta-Pipe 建模脚本
// → 导出 GLB（缓存）→ 返回 { assetId, name, relPath, bytes }，供 import-shots 注入导演台文档。
// POST { projectId, assetIds: [] }（assetIds 缺省时取项目全部带图场景资产）
import { NextResponse } from 'next/server';
import { Projects, Assets, loadConfig, llmChat, extractJson, buildVisionUserMessage, resolveProjectPath, logger } from '@/lib/core/index.js';
import { buildSceneGlb, validateSceneScript } from '@/lib/director/sculta.js';
import {
  FALLBACK_SCENE_SCRIPT, SCENE_MODEL_PROMPT, MAX_SCENE_PRIMITIVES,
  repairSceneScript, countScenePrimitives,
} from '@/lib/director/scene-script.js';
import fs from 'node:fs';

export const dynamic = 'force-dynamic';

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const projectId = String(body?.projectId || '');
  if (!projectId) return NextResponse.json({ error: '缺少 projectId' }, { status: 400 });
  const project = Projects.get(projectId);
  if (!project) return NextResponse.json({ error: '项目不存在' }, { status: 404 });

  // 场景资产：指定 ids 或全部带图场景资产
  let scenes = Assets.list(projectId, 'scene');
  const ids = Array.isArray(body?.assetIds) ? body.assetIds.map(String).filter(Boolean) : [];
  if (ids.length) scenes = scenes.filter(a => ids.includes(a.id));
  scenes = scenes.filter(a => a.image_path);
  if (!scenes.length) return NextResponse.json({ error: '没有带参考图的场景资产' }, { status: 400 });

  const cfg = loadConfig().llm;
  const results = [];
  for (const scene of scenes) {
    const item = { assetId: scene.id, name: scene.name, script: null, relPath: null, bytes: 0, error: null };
    try {
      // 读场景参考图
      const abs = resolveProjectPath(projectId, scene.image_path);
      if (!abs || !fs.existsSync(abs)) {
        item.error = '参考图文件不存在';
        results.push(item);
        continue;
      }
      const buf = fs.readFileSync(abs);
      const mime = scene.image_path.match(/\.(png|jpe?g|webp)$/i)?.[0] || '.png';
      const mimeType = mime === '.jpg' || mime === '.jpeg' ? 'image/jpeg' : mime === '.webp' ? 'image/webp' : 'image/png';
      const dataUrl = `data:${mimeType};base64,${buf.toString('base64')}`;

      // LLM 识图生成建模脚本
      let script = FALLBACK_SCENE_SCRIPT;
      if (cfg?.baseUrl) {
        try {
          const messages = [
            { role: 'system', content: '你是 3D 场景建模师，输出严格的 JSON。' },
            buildVisionUserMessage(SCENE_MODEL_PROMPT, [dataUrl]),
          ];
          // 推理模型（如 deepseek-v4-flash-vision-exp）思考链会先吃掉大量 token：
          // 4000 时 reasoning 占满、content 为空 → 一直走兜底脚本。12000 才能留出最终 JSON 的空间。
          const { content } = await llmChat(cfg, messages, { json: true, temperature: 0.3, maxTokens: 12000 });
          const parsed = extractJson(content);
          if (parsed?.script) {
            // 确定性纠偏：墙面轴写反/悬空/地板不贴地 → 修好；部件仍然过多（未按要求最简化）→ 用极简兜底
            let candidate = repairSceneScript(String(parsed.script));
            if (countScenePrimitives(candidate) > MAX_SCENE_PRIMITIVES) {
              logger.warn(`[director/scene-model] 场景部件过多（${countScenePrimitives(candidate)} 个原语），回退极简兜底脚本`);
              candidate = FALLBACK_SCENE_SCRIPT;
            }
            // LLM 脚本先校验，非法（如误用 mat() 语句）则保持兜底，不让整个场景建模失败
            await validateSceneScript(candidate);
            script = candidate;
          }
        } catch (e) {
          logger.warn('[director/scene-model] LLM 识图建模失败，使用兜底脚本：' + e.message);
        }
      }
      // 校验脚本并建模（兜底脚本必然合法）
      await validateSceneScript(script);
      const r = await buildSceneGlb(projectId, scene.id, script);
      item.script = script;
      item.relPath = r.relPath;
      item.bytes = r.bytes;
      item.cached = r.cached;
    } catch (e) {
      item.error = e.message;
    }
    results.push(item);
  }
  return NextResponse.json({ items: results });
}