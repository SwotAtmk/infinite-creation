// 从 infinite 项目的分镜审查数据生成 3D 导演台工程文档（LLM 驱动）
// GET /api/director/import-shots?projectId=xxx&chapter=标题&fps=24
// 场景资产带参考图时：先经 sculta 识图建模（LLM 视觉 → Sculta-Pipe → GLB），
// 建模产物作为 prop.scene.<id>.v1 道具注入文档（model_url 指向项目内 GLB）。
import { NextResponse } from 'next/server';
import { Projects, Assets, Shots, Chapters } from '@/lib/core/index.js';
import { loadConfig, llmChat } from '@/lib/core/index.js';
import { DIRECTOR_IMPORT_SHOTS_PROMPT, buildImportShotsUserPrompt } from '@/lib/director/prompts.js';
import { normalizeDoc } from '@/lib/director/normalize.js';
import { validateDocument, DirectorSchemaError } from '@/lib/director/schema.js';
import { MAX_PROPS } from '@/lib/director/constants.js';
import { buildSceneGlb, validateSceneScript, FALLBACK_SCENE_SCRIPT } from '@/lib/director/sculta.js';
import { resolveProjectPath } from '@/lib/core/refs.js';
import { buildVisionUserMessage, extractJson } from '@/lib/core/llm.js';
import fs from 'node:fs';

export const dynamic = 'force-dynamic';

function guessGender(a) {
  const text = [a.name, a.description, a.voice_desc].filter(Boolean).join(' ');
  if (/女|姑娘|小姐|妈|姐|妹|婆婆|她们|她/.test(text)) return 'female';
  return 'male';
}

// sculta 场景识图建模提示词（与 app/api/director/scene-model/route.js 共用同一份）
const SCENE_MODEL_PROMPT = `你是一个 3D 场景建模师。用户给你一张场景参考图，你需要用 Sculta-Pipe 脚本把它建模成简单的 3D 场景（硬表面：房间、墙体、家具、建筑构件）。

## Sculta-Pipe 语法要点
- 第一行必须 units('m')（单位米，Z-up）
- 原语：box(sx,sy,sz, at=(x,y,z)) / cyl(r,h,segs=32, at=) / cone(r0,r1,h) / sphere(r) / torus(R,r) / pipe(ro,ri,h)
- 组合：union([a, b, c])（并集）、cut(a, b)（差集）
- 定位：at=(x,y,z) 是中心点；z0= 是 Z 起点；rot=(rx,ry,rz) 旋转
- 多部件：每个部件单独赋值（如 floor = box(...)），最后一行用 scene = union([...]) 合并导出（最后一行赋值即导出，不要写 export() —— sculta 不支持 export 语句）
- 禁止使用 mat()/color()/smooth()/flat() 等材质语句：导演台统一白模渲染，材质无效且 mat() 作独立语句会报「expected mesh」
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

export async function GET(req) {
  const url = new URL(req.url);
  const projectId = url.searchParams.get('projectId') || '';
  const chapter = url.searchParams.get('chapter') || '';
  const shotIdsParam = url.searchParams.get('shotIds') || '';
  const fps = Math.max(12, Math.min(60, Number(url.searchParams.get('fps')) || 24));
  if (!projectId) return NextResponse.json({ error: '缺少 projectId' }, { status: 400 });
  const project = Projects.get(projectId);
  if (!project) return NextResponse.json({ error: '项目不存在' }, { status: 404 });

  try {
    // listNarrative 按「章节 seq → 章内镜号」排序，切镜顺序与成片一致
    let shots = typeof Shots.listNarrative === 'function' ? Shots.listNarrative(projectId) : Shots.list(projectId);
    if (chapter) {
      let targetTitle = chapter;
      const chapters = Chapters.list(projectId);
      const hit = chapters.find(c => c.title === chapter || c.id === chapter);
      if (hit) targetTitle = hit.title;
      shots = shots.filter(s => s.chapter === targetTitle);
    }
    // 弹框精选：只导入勾选的分镜（保持项目叙事顺序，不重排）
    const picked = new Set(shotIdsParam.split(',').map(s => s.trim()).filter(Boolean));
    if (picked.size) shots = shots.filter(s => picked.has(s.id));
    if (!shots.length) return NextResponse.json({ error: picked.size ? '所选分镜不存在或没有可导入的分镜' : (chapter ? '该章节没有分镜' : '该项目还没有分镜，请先到「分镜审查」生成分镜') }, { status: 400 });

    const assets = Assets.list(projectId);
    // 只导入分镜实际引用的角色/场景/道具，避免把整个项目的资产全搬进导演台
    const referencedCharIds = new Set(shots.flatMap(s => Array.isArray(s.character_ids) ? s.character_ids : []));
    const referencedSceneIds = new Set(shots.flatMap(s => Array.isArray(s.scene_ids) ? s.scene_ids : []));
    const referencedPropIds = new Set(shots.flatMap(s => Array.isArray(s.prop_ids) ? s.prop_ids : []));
    const actors = assets
      .filter(a => a.category === 'character' && referencedCharIds.has(a.id))
      .map(a => ({ id: a.id, name: a.name, gender: guessGender(a), description: a.description }));
    const props = assets
      .filter(a => ['scene', 'prop'].includes(a.category)
        && (referencedSceneIds.has(a.id) || referencedPropIds.has(a.id)))
      .slice(0, MAX_PROPS)
      .map(a => ({ id: a.id, name: a.name, category: a.category, image_path: a.image_path || '' }));

    // ── sculta 场景建模：带参考图的场景资产 → 识图建模 → GLB ──
    // 建模失败的场景不阻塞导入：跳过该场景（不注入 prop.scene 对象），LLM 仍会按名字摆内置道具。
    const sceneModels = new Map(); // assetId → { geometry_key, model_url, name }
    const cfg0 = loadConfig().llm;
    for (const p of props.filter(p => p.category === 'scene' && p.image_path)) {
      try {
        const abs = resolveProjectPath(projectId, p.image_path);
        if (!abs || !fs.existsSync(abs)) continue;
        const buf = fs.readFileSync(abs);
        const mime = p.image_path.match(/\.(png|jpe?g|webp)$/i)?.[0] || '.png';
        const mimeType = mime === '.jpg' || mime === '.jpeg' ? 'image/jpeg' : mime === '.webp' ? 'image/webp' : 'image/png';
        const dataUrl = `data:${mimeType};base64,${buf.toString('base64')}`;
        let script = FALLBACK_SCENE_SCRIPT;
        if (cfg0?.baseUrl) {
          try {
            const messages = [
              { role: 'system', content: '你是 3D 场景建模师，输出严格的 JSON。' },
              buildVisionUserMessage(SCENE_MODEL_PROMPT, [dataUrl]),
            ];
            // 推理模型思考链会先吃掉大量 token：4000 时 content 为空 → 一直用兜底脚本。
            const { content } = await llmChat(cfg0, messages, { json: true, temperature: 0.3, maxTokens: 12000 });
            const parsed = extractJson(content);
            if (parsed?.script) {
              const candidate = String(parsed.script);
              // LLM 脚本先校验，非法则保持兜底，不让整个场景建模失败
              await validateSceneScript(candidate);
              script = candidate;
            }
          } catch { /* 识图失败用兜底脚本 */ }
        }
        await validateSceneScript(script);
        const r = await buildSceneGlb(projectId, p.id, script);
        sceneModels.set(p.id, {
          geometry_key: `prop.scene.${p.id}.v1`,
          // /files 静态托管要求 projects/<projectId>/ 前缀（server.js 只放开 data/projects/）
          model_url: `projects/${projectId}/${r.relPath}`,
          name: p.name,
        });
      } catch { /* 建模失败：跳过该场景 */ }
    }

    // LLM 生成导演台文档
    const cfg = loadConfig().llm;
    if (!cfg?.baseUrl) return NextResponse.json({ error: '未配置 LLM Base URL，请先到「设置」里配置' }, { status: 400 });

    const title = chapter ? chapter + '·导演台' : (project.name || '分镜') + '·导演台';
    const messages = [
      { role: 'system', content: DIRECTOR_IMPORT_SHOTS_PROMPT },
      { role: 'user', content: buildImportShotsUserPrompt(shots, actors, props) },
    ];

    const { content } = await llmChat(cfg, messages, { json: true, temperature: 0.3, maxTokens: 12000 });
    let parsed;
    try {
      parsed = JSON.parse(String(content).replace(/```json|```/g, '').trim());
    } catch {
      return NextResponse.json({ error: 'AI 返回的不是有效 JSON，请再试一次', raw: String(content).slice(0, 300) }, { status: 500 });
    }

    const doc = normalizeDoc(parsed, null);
    // 角色必须进角色栏：LLM 偶尔把角色标成 prop 输出，按 actors 名单强制纠正
    // （名字命中 actor 资产的对象改回 actor，并按性别修正 geometry_key）
    const actorByName = new Map(actors.map(a => [a.name, a]));
    for (const o of doc.objects || []) {
      const actor = actorByName.get(o.name);
      if (!actor) continue;
      o.kind = 'actor';
      o.geometry_key = ['actor.male.v1', 'actor.female.v1'].includes(o.geometry_key)
        ? o.geometry_key
        : (actor.gender === 'female' ? 'actor.female.v1' : 'actor.male.v1');
      delete o.mount; // 角色不应有挂载
    }
    // ── 注入 sculta 场景建模对象 ──
    // LLM 不知道 prop.scene.* 的存在，场景建模产物由服务端强制注入：
    // 1) LLM 已输出同名场景 prop（geometry_key 是内置道具）→ 原地替换为建模对象
    // 2) LLM 漏掉场景 → 追加到 objects（放在原点，地板在 z=0 平面）
    let propCount = doc.objects.filter(o => o.kind === 'prop').length;
    for (const [assetId, sm] of sceneModels) {
      const existing = doc.objects.find(o => o.kind === 'prop' && o.name === sm.name);
      if (existing) {
        existing.geometry_key = sm.geometry_key;
        existing.model_url = sm.model_url;
        continue;
      }
      if (propCount >= MAX_PROPS) break;
      doc.objects.push({
        id: crypto.randomUUID(), kind: 'prop', name: sm.name,
        geometry_key: sm.geometry_key, model_url: sm.model_url,
        position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
        visible: true, color: '#bdbdbd',
      });
      propCount++;
    }
    try {
      validateDocument(doc);
    } catch (e) {
      if (e instanceof DirectorSchemaError) {
        return NextResponse.json({ error: '分镜生成文档校验失败：' + e.message, code: e.code }, { status: 500 });
      }
      throw e;
    }

    return NextResponse.json({
      document: doc,
      meta: {
        project_id: projectId,
        chapter: chapter || '全部章节',
        cameras: doc.cameras.length,
        moves: doc.camera_moves.length,
        cuts: doc.camera_cuts.length,
        move_kinds: [...new Set(doc.camera_moves.map(m => m.kind))],
        scene_models: [...sceneModels.values()].map(s => s.name),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
