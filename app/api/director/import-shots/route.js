// 从 infinite 项目的分镜审查数据生成 3D 导演台工程文档（LLM 驱动）
// GET /api/director/import-shots?projectId=xxx&chapter=标题&fps=24
import { NextResponse } from 'next/server';
import { Projects, Assets, Shots, Chapters } from '@/lib/core/index.js';
import { loadConfig, llmChat } from '@/lib/core/index.js';
import { DIRECTOR_IMPORT_SHOTS_PROMPT, buildImportShotsUserPrompt } from '@/lib/director/prompts.js';
import { normalizeDoc } from '@/lib/director/normalize.js';
import { validateDocument, DirectorSchemaError } from '@/lib/director/schema.js';
import { MAX_PROPS } from '@/lib/director/constants.js';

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
      .map(a => ({ id: a.id, name: a.name, category: a.category }));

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
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
