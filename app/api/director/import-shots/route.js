// 从 infinite 项目的分镜审查数据生成 3D 导演台工程文档（LLM 驱动）
// GET /api/director/import-shots?projectId=xxx&chapter=标题&fps=24&mode=model|panorama
// mode=model（模型道具模式）：场景资产带参考图时先经 sculta 识图建模（LLM 视觉 → Sculta-Pipe → GLB），
//   建模产物作为 prop.scene.<id>.v1 道具注入文档（model_url 指向项目内 GLB）。
// mode=panorama（场景图全景模式）：不建白模场景模型，只生成角色/机位/运镜文档；
//   前端随后调用 /api/director/panorama 用分镜场景图生成 360° 全景图作为环境背景。
import { NextResponse } from 'next/server';
import { Projects, Assets, Shots, Chapters } from '@/lib/core/index.js';
import { loadConfig, llmChat, logger } from '@/lib/core/index.js';
import { DIRECTOR_IMPORT_SHOTS_PROMPT, buildImportShotsUserPrompt } from '@/lib/director/prompts.js';
import { normalizeDoc } from '@/lib/director/normalize.js';
import { enforceCameraRig } from '@/lib/director/camera-rig.js';
import { snapPoseToPreset } from '@/lib/director/rig.js';
import { validateDocument, DirectorSchemaError } from '@/lib/director/schema.js';
import { MAX_PROPS } from '@/lib/director/constants.js';
import { buildSceneGlb, validateSceneScript } from '@/lib/director/sculta.js';
import {
  FALLBACK_SCENE_SCRIPT, SCENE_MODEL_PROMPT, MAX_SCENE_PRIMITIVES,
  repairSceneScript, countScenePrimitives,
} from '@/lib/director/scene-script.js';
import { resolveProjectPath } from '@/lib/core/refs.js';
import { buildVisionUserMessage, extractJson } from '@/lib/core/llm.js';
import fs from 'node:fs';

export const dynamic = 'force-dynamic';

function guessGender(a) {
  const text = [a.name, a.description, a.voice_desc].filter(Boolean).join(' ');
  if (/女|姑娘|小姐|妈|姐|妹|婆婆|她们|她/.test(text)) return 'female';
  return 'male';
}

export async function GET(req) {
  const url = new URL(req.url);
  const projectId = url.searchParams.get('projectId') || '';
  const chapter = url.searchParams.get('chapter') || '';
  const shotIdsParam = url.searchParams.get('shotIds') || '';
  const mode = url.searchParams.get('mode') === 'panorama' ? 'panorama' : 'model';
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
    // 场景图全景模式：场景由 360° 全景图当环境背景，不建白模场景模型；
    // 也不把 scene 资产放进 props 给 LLM，避免 LLM 再摆一个内置 prop.wall/table 之类的场景道具。
    const sceneAssets = props
      .filter(p => p.category === 'scene' && p.image_path)
      .map(p => ({ id: p.id, name: p.name, image_path: p.image_path }));
    const llmProps = mode === 'panorama' ? props.filter(p => p.category !== 'scene') : props;

    // ── sculta 场景建模（仅模型道具模式）：带参考图的场景资产 → 识图建模 → GLB ──
    // 建模失败的场景不阻塞导入：跳过该场景（不注入 prop.scene 对象），LLM 仍会按名字摆内置道具。
    const sceneModels = new Map(); // assetId → { geometry_key, model_url, name }
    if (mode === 'model') {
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
                // 确定性纠偏：墙面轴写反/悬空/地板不贴地 → 修好；仍过多部件（未最简化）→ 极简兜底
                let candidate = repairSceneScript(String(parsed.script));
                const prims = countScenePrimitives(candidate);
                if (prims > MAX_SCENE_PRIMITIVES) {
                  logger.warn(`[director/import-shots] 场景「${p.name}」部件过多（${prims} 个原语），回退极简兜底脚本`);
                  candidate = FALLBACK_SCENE_SCRIPT;
                }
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
    }

    // LLM 生成导演台文档
    const cfg = loadConfig().llm;
    if (!cfg?.baseUrl) return NextResponse.json({ error: '未配置 LLM Base URL，请先到「设置」里配置' }, { status: 400 });

    const title = chapter ? chapter + '·导演台' : (project.name || '分镜') + '·导演台';
    const messages = [
      { role: 'system', content: DIRECTOR_IMPORT_SHOTS_PROMPT },
      { role: 'user', content: buildImportShotsUserPrompt(shots, actors, llmProps) },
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
    // 姿态纠偏：LLM 常把预设与自编手臂角度混写（手臂横平/反折），统一吸附回校准过的标准预设
    for (const o of doc.objects || []) {
      if (o.kind === 'actor') o.pose = snapPoseToPreset(o.pose);
    }
    // 机位纠偏：LLM 给的位置/朝向常与角色站位脱节，按主体 + 景别/焦距重算，保证镜头对着人、符合运镜规范
    const rig = enforceCameraRig(doc, shots);
    if (rig.fixed) logger.info(`[director/import-shots] 已纠偏 ${rig.fixed} 个机位（注视主体 + 景别距离 + 运镜目标）`);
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
    // 场景图全景模式：场景陈设（墙面/门窗/地面/油灯/草席等）已由全景图提供，只保留分镜实际引用的道具资产与角色，
    // 去掉 LLM 额外摆出的内置场景道具，避免墙板/门板挡住全景背景或与全景里的陈设重复。
    if (mode === 'panorama') {
      const assetPropNames = props.filter(p => p.category === 'prop').map(p => String(p.name || '').trim()).filter(Boolean);
      const PANO_ARCH_GEOMS = new Set([
        'prop.wall.v1', 'prop.door_leaf.v1', 'prop.doorframe.v1', 'prop.window_frame_sill.v1',
        'prop.column.v1', 'prop.stairs.v1',
      ]);
      const PANO_ARCH_NAME = /墙|门|窗|地板|地面|屋顶|天花板|房梁|横梁|立柱|柱子|楼梯|台阶|栏杆|栅栏/;
      const isAssetProp = (name) => {
        const n = String(name || '').trim();
        if (!n) return false;
        return assetPropNames.some(a => a === n || n.includes(a) || a.includes(n));
      };
      const before = (doc.objects || []).length;
      doc.objects = (doc.objects || []).filter(o => {
        if (o.kind !== 'prop') return true;
        if (PANO_ARCH_GEOMS.has(o.geometry_key) || PANO_ARCH_NAME.test(String(o.name || ''))) return false;
        return isAssetProp(o.name);
      });
      if (doc.objects.length !== before) logger.info(`[director/import-shots] 全景模式已移除 ${before - doc.objects.length} 个内置场景道具（只保留角色与分镜引用的道具资产）`);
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
        mode,
        chapter: chapter || '全部章节',
        cameras: doc.cameras.length,
        moves: doc.camera_moves.length,
        cuts: doc.camera_cuts.length,
        move_kinds: [...new Set(doc.camera_moves.map(m => m.kind))],
        scene_models: [...sceneModels.values()].map(s => s.name),
        // 场景图全景模式用：所选分镜引用的带图场景资产（前端调用 /api/director/panorama 生成 360° 全景图）
        scene_assets: sceneAssets,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
