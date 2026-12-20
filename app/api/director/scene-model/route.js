// app/api/director/scene-model/route.js
// 场景资产 → sculta 建模：读取场景资产的参考图 → LLM 视觉识图生成 Sculta-Pipe 建模脚本
// → 导出 GLB（缓存）→ 返回 { assetId, name, relPath, bytes }，供 import-shots 注入导演台文档。
// POST { projectId, assetIds: [] }（assetIds 缺省时取项目全部带图场景资产）
import { NextResponse } from 'next/server';
import { Projects, Assets, loadConfig, llmChat, extractJson, buildVisionUserMessage, resolveProjectPath, logger } from '@/lib/core/index.js';
import { buildSceneGlb, validateSceneScript, FALLBACK_SCENE_SCRIPT } from '@/lib/director/sculta.js';
import fs from 'node:fs';

export const dynamic = 'force-dynamic';

const SCENE_MODEL_PROMPT = `你是一个 3D 场景建模师。用户给你一张场景参考图，你需要用 Sculta-Pipe 脚本把它建模成简单的 3D 场景（硬表面：房间、墙体、家具、建筑构件）。

## Sculta-Pipe 语法要点
- 第一行必须 units('m')（单位米，Z-up）
- 原语：box(sx,sy,sz, at=(x,y,z)) / cyl(r,h,segs=32, at=) / cone(r0,r1,h) / sphere(r) / torus(R,r) / pipe(ro,ri,h)
- 组合：union([a, b, c])（并集）、cut(a, b)（差集）、add(a, other=b)
- 定位：at=(x,y,z) 是中心点；z0= 是 Z 起点；rot=(rx,ry,rz) 旋转
- 多部件：每个部件单独赋值（如 floor = box(...)），最后一行用 scene = union([...]) 合并导出（最后一行赋值即导出，不要写 export() —— sculta 不支持 export 语句）
- 禁止使用 mat()/color()/smooth()/flat() 等材质或着色语句：导演台会把所有部件统一渲染成白模，材质无效且 mat() 单独作语句会导致「expected mesh」校验失败。只输出几何原语与 union/cut/add。
- 列表推导：[box(1,1,1, at=(i,0,0)) for i in range(3)]

## 建模要求
1. 场景主体：地板（box 大平面）+ 至少两面墙（沿场景边缘），墙高 2.5-3m
2. 固定家具/结构：根据图片内容建模（桌子、椅子、床、柜子、门框、窗框、楼梯等），用 box/cyl 组合近似
3. 尺寸合理：房间 4-10m 见方，家具按真实比例（桌高 0.75m、椅高 0.45m、门高 2.1m）
4. 坐标：场景中心在原点 (0,0,0)，地板在 z≈0 平面
5. 部件命名用英文小写（floor/wall_back/table/chair 等），便于导演台识别
6. 最多 30 个部件，保持简单——这是导演台的白模场景，不是精细模型

## 输出格式（严格 JSON）
{
  "script": "<完整的 Sculta-Pipe 脚本，多行用 \\n 分隔>",
  "summary": "<一句话描述建模了什么>"
}

只输出 JSON，不要输出其他文字。`;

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
            const candidate = String(parsed.script);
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