// 3D 导演台 AI 助手：一句话生成/修改场景
// 输入 { message, document, history } → 输出 { reply, document }
import { NextResponse } from 'next/server';
import { loadConfig, llmChat } from '@/lib/core/index.js';
import { DIRECTOR_CHAT_SYSTEM_PROMPT, buildDirectorChatUserPrompt } from '@/lib/director/prompts.js';
import { validateDocument, DirectorSchemaError, defaultDocument } from '@/lib/director/schema.js';
import { ACTOR_GEOMETRIES, PROP_GEOMETRIES, POSE_PARAMETERS } from '@/lib/director/constants.js';

export const dynamic = 'force-dynamic';

// LLM 常漏字段/写错格式，这里做确定性归一化后再校验，避免一句话生成的结果被丢弃。
function normalizeDoc(doc, base) {
  if (!doc || typeof doc !== 'object') return null;
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const out = { ...(base || defaultDocument()), ...doc };
  out.format = 'reveric.director';
  out.format_version = 1;
  out.units = 'meters';
  out.up_axis = 'Y';
  out.fps = 24;
  if (!Number.isInteger(out.duration_frames) || out.duration_frames < 24 || out.duration_frames > 720) {
    out.duration_frames = base?.duration_frames || 96;
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  let actorIdx = 0;
  out.objects = (Array.isArray(doc.objects) ? doc.objects : []).map((o) => {
    let scale = Array.isArray(o.scale) && o.scale.length === 3 && o.scale.every(num) ? o.scale : [1, 1, 1];
    scale = scale.map(s => clamp(s, 0.1, 10));
    if (o.kind === 'actor') { const s = (scale[0] + scale[1] + scale[2]) / 3; scale = [s, s, s]; }
    // LLM 可能编造 geometry_key（如 prop.desk.v1）；回退到合法默认，避免整份文档被拒
    const kind = o.kind === 'actor' ? 'actor' : 'prop';
    const geometry_key = (kind === 'actor' ? ACTOR_GEOMETRIES : PROP_GEOMETRIES).includes(o.geometry_key)
      ? o.geometry_key : (kind === 'actor' ? 'actor.male.v1' : 'prop.cube.v1');
    return {
      ...o,
      kind,
      geometry_key,
      // LLM 有时写出非 UUID v4（如全数字段），这里换成合法 UUID
      id: uuid.test(o.id || '') ? o.id : crypto.randomUUID(),
      name: String(o.name || (o.kind === 'actor' ? `角色${++actorIdx}` : '道具')).slice(0, 60),
      rotation: Array.isArray(o.rotation) && o.rotation.length === 4 && o.rotation.every(num) ? o.rotation : [0, 0, 0, 1],
      position: Array.isArray(o.position) && o.position.length === 3 && o.position.every(num)
        ? o.position.map(v => clamp(v, -100, 100)) : [0, 0, 0],
      scale,
      color: /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color : '#bdbdbd',
      visible: o.visible !== false,
      ...(kind === 'actor'
        ? { pose: Object.fromEntries(Object.entries(o.pose && typeof o.pose === 'object' ? o.pose : {})
            .filter(([k, v]) => POSE_PARAMETERS.some(([name]) => name === k) && num(v))) }
        : {}),
    };
  });
  const camIds = new Set((Array.isArray(doc.cameras) ? doc.cameras : []).map(c => c.id));
  out.cameras = (Array.isArray(doc.cameras) ? doc.cameras : []).map((c, i) => {
    const id = uuid.test(c.id || '') ? c.id : crypto.randomUUID();
    camIds.add(id);
    return {
      ...c,
      id,
      name: String(c.name || `相机${i + 1}`).slice(0, 60),
      sensor_height_mm: clamp(num(c.sensor_height_mm) ? c.sensor_height_mm : 24, 1, 100),
      focus_distance_m: clamp(num(c.focus_distance_m) ? c.focus_distance_m : 5, 0.2, 200),
      aperture_fstop: clamp(num(c.aperture_fstop) ? c.aperture_fstop : 0, 0, 32),
      focal_length_mm: clamp(num(c.focal_length_mm) ? c.focal_length_mm : 50, 18, 120),
      rotation: Array.isArray(c.rotation) && c.rotation.length === 4 && c.rotation.every(num) ? c.rotation : [0, 0, 0, 1],
      position: Array.isArray(c.position) && c.position.length === 3 && c.position.every(num)
        ? c.position.map(v => clamp(v, -100, 100)) : [3, 2, 5],
      near: clamp(num(c.near) ? c.near : 0.1, 0.001, 10),
      far: clamp(num(c.far) ? c.far : 100, 11, 10000),
      camera_target: { mode: 'point', point: Array.isArray(c.camera_target?.point) && c.camera_target.point.length === 3 && c.camera_target.point.every(num)
        ? c.camera_target.point : [0, 1, 0] },
    };
  });
  const validObjIds = new Set(out.objects.map(o => o.id));
  out.tracks = (Array.isArray(doc.tracks) ? doc.tracks : []).filter(t => validObjIds.has(t.target_id) || camIds.has(t.target_id));
  out.motion_paths = (Array.isArray(doc.motion_paths) ? doc.motion_paths : [])
    .filter(p => validObjIds.has(p.target_id) && ['line', 'circle', 'rectangle'].includes(p.kind))
    .map(p => ({ ...p, id: uuid.test(p.id || '') ? p.id : crypto.randomUUID(),
      start: Array.isArray(p.start) ? p.start : [0,0,0], end: Array.isArray(p.end) ? p.end : [1,0,0],
      start_frame: clamp(Number(p.start_frame) || 0, 0, out.duration_frames),
      end_frame: clamp(Number(p.end_frame) || out.duration_frames, 1, out.duration_frames) }));
  out.camera_moves = (Array.isArray(doc.camera_moves) ? doc.camera_moves : [])
    .filter(m => camIds.has(m.camera_id))
    .map(m => ({ ...m, id: uuid.test(m.id || '') ? m.id : crypto.randomUUID(),
      start_frame: clamp(Number(m.start_frame) || 0, 0, out.duration_frames - 1),
      end_frame: clamp(Number(m.end_frame) || (Number(m.start_frame) || 0) + 24, (Number(m.start_frame) || 0) + 1, out.duration_frames),
      ...(m.target_id && !validObjIds.has(m.target_id) ? { target_id: undefined } : {}) }));
  out.camera_cuts = (Array.isArray(doc.camera_cuts) ? doc.camera_cuts : [])
    .filter(c => Number(c.frame) >= 1 && Number(c.frame) <= out.duration_frames)
    .sort((a, b) => a.frame - b.frame)
    .filter((c, i, arr) => i === 0 || c.frame > arr[i - 1].frame) // 严格递增
    .map(c => ({ id: uuid.test(c.id || '') ? c.id : crypto.randomUUID(), frame: c.frame,
      camera_id: camIds.has(c.camera_id) ? c.camera_id : [...camIds][0] }));
  out.default_camera_id = camIds.has(out.default_camera_id) ? out.default_camera_id : (out.cameras[0]?.id || null);
  out.output = {
    width: Number.isInteger(out.output?.width) && out.output.width > 0 ? Math.min(out.output.width, 4096) : 1920,
    height: Number.isInteger(out.output?.height) && out.output.height > 0 ? Math.min(out.output.height, 4096) : 1080,
    background: /^#[0-9a-f]{6}$/i.test(out.output?.background || '') ? out.output.background : '#101418',
    aspect_mode: ['auto', '16:9', '4:3', '1:1', '9:16'].includes(out.output?.aspect_mode) ? out.output.aspect_mode : 'auto',
  };
  out.id = uuid.test(out.id || '') ? out.id : crypto.randomUUID();
  out.revision = Number.isInteger(out.revision) && out.revision >= 1 ? out.revision : 1;
  out.title = String(out.title || 'AI 生成场景').slice(0, 80);
  out.lighting = {
    ambient_intensity: num(doc.lighting?.ambient_intensity) ? doc.lighting.ambient_intensity : 0.85,
    key_intensity: num(doc.lighting?.key_intensity) ? doc.lighting.key_intensity : 1.6,
    key_direction: Array.isArray(doc.lighting?.key_direction) && doc.lighting.key_direction.length === 3 && doc.lighting.key_direction.every(num)
      ? doc.lighting.key_direction : [0.55, -0.85, 0.35],
  };
  return out;
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const message = String(body?.message || '').trim();
  if (!message) return NextResponse.json({ error: '缺少 message' }, { status: 400 });
  const cfg = loadConfig().llm;
  if (!cfg?.baseUrl) return NextResponse.json({ error: '未配置 LLM Base URL，请先到「设置」里配置' }, { status: 400 });

  const base = body?.document && typeof body.document === 'object' ? body.document : null;
  const history = Array.isArray(body?.history) ? body.history.slice(-8) : [];
  const messages = [
    { role: 'system', content: DIRECTOR_CHAT_SYSTEM_PROMPT },
    { role: 'user', content: buildDirectorChatUserPrompt(message, base, history) },
  ];

  try {
    const { content } = await llmChat(cfg, messages, { json: true, temperature: 0.4, maxTokens: 8000 });
    let parsed;
    try {
      parsed = JSON.parse(String(content).replace(/```json|```/g, '').trim());
    } catch {
      return NextResponse.json({ error: 'AI 返回的不是有效 JSON，请再试一次', raw: String(content).slice(0, 300) }, { status: 500 });
    }
    const doc = normalizeDoc(parsed.document || parsed, base);
    let validated;
    try {
      validated = validateDocument(doc);
      if (validated !== doc) validated = normalizeDoc(validated, base);
    } catch (e) {
      if (e instanceof DirectorSchemaError) {
        return NextResponse.json({ error: 'AI 生成的文档校验失败：' + e.message, raw: String(content).slice(0, 300) }, { status: 500 });
      }
      throw e;
    }
    return NextResponse.json({ reply: String(parsed.reply || '已完成修改'), document: validated });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
