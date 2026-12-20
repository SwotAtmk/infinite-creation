// lib/director/normalize.js
// LLM 输出的文档归一化：修复漏字段/格式错误，确保能通过 schema 校验。
import { defaultDocument } from './schema.js';
import { ACTOR_GEOMETRIES, PROP_GEOMETRIES, POSE_PARAMETERS } from './constants.js';

export function normalizeDoc(doc, base) {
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
  // 挂载兜底：先收集合法 actor id，prop.mount 指向不存在角色时丢弃 mount（道具留原地）
  const actorIds = new Set((Array.isArray(doc.objects) ? doc.objects : []).filter(o => o.kind === 'actor').map(o => (uuid.test(o.id || '') ? o.id : null)).filter(Boolean));
  const sourceObjIds = new Set((Array.isArray(doc.objects) ? doc.objects : []).map(o => o.id).filter(id => uuid.test(id || '')));
  out.objects = (Array.isArray(doc.objects) ? doc.objects : []).map((o) => {
    let scale = Array.isArray(o.scale) && o.scale.length === 3 && o.scale.every(num) ? o.scale : [1, 1, 1];
    scale = scale.map(s => clamp(s, 0.1, 10));
    if (o.kind === 'actor') { const s = (scale[0] + scale[1] + scale[2]) / 3; scale = [s, s, s]; }
    // LLM 可能编造 geometry_key（如 prop.desk.v1）；回退到合法默认，避免整份文档被拒
    const kind = o.kind === 'actor' ? 'actor' : 'prop';
    // prop.scene.* 是外部建模（sculta）产物：格式合法就保留，否则回退默认
    const isSceneModel = typeof o.geometry_key === 'string' && /^prop\.scene\.[a-z0-9-]+\.v1$/.test(o.geometry_key);
    const geometry_key = (kind === 'actor' ? ACTOR_GEOMETRIES : PROP_GEOMETRIES).includes(o.geometry_key)
      ? o.geometry_key
      : isSceneModel ? o.geometry_key
      : (kind === 'actor' ? 'actor.male.v1' : 'prop.cube.v1');
    const outObj = {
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
      // 外部建模产物（sculta 场景 GLB）：保留 model_url（项目内相对路径）
      ...(typeof o.model_url === 'string' && o.model_url ? { model_url: o.model_url } : {}),
      ...(kind === 'actor'
        ? { pose: Object.fromEntries(Object.entries(o.pose && typeof o.pose === 'object' ? o.pose : {})
            .filter(([k, v]) => POSE_PARAMETERS.some(([name]) => name === k) && num(v))) }
        : {}),
    };
    // 挂载清洗：actor_id 必须指向本场景角色、socket 合法，否则丢弃 mount（道具留原地）
    if (kind === 'prop' && outObj.mount) {
      const m = outObj.mount;
      const socketOk = m && typeof m === 'object' && ['hand_r', 'hand_l', 'back', 'spine', 'head'].includes(m.socket);
      if (socketOk && actorIds.has(m.actor_id)) outObj.mount = { actor_id: m.actor_id, socket: m.socket };
      else delete outObj.mount;
    }
    return outObj;
  });
  let camIds = new Set((Array.isArray(doc.cameras) ? doc.cameras : []).map(c => c.id));
  const camIdMap = new Map(); // LLM 常返回 cam_01 这类非 uuid 机位 id，记录原名→规范 id 映射
  out.cameras = (Array.isArray(doc.cameras) ? doc.cameras : []).map((c, i) => {
    const id = uuid.test(c.id || '') ? c.id : crypto.randomUUID();
    if (c.id) camIdMap.set(c.id, id);
    camIds.add(id);
    return {
      ...c,
      id,
      orientation_mode: ['free', 'look_at'].includes(c.orientation_mode) ? c.orientation_mode : 'free',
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
      // 保留 look_at→对象的注视关系（镜头寻路 demo 靠它锁定主角），非法引用才回退到定点
      camera_target: c.camera_target?.mode === 'object' && sourceObjIds.has(c.camera_target.target_id)
        ? { mode: 'object', target_id: c.camera_target.target_id, reference_up: 'world', roll: num(c.camera_target.roll) ? c.camera_target.roll : 0 }
        : { mode: 'point', point: Array.isArray(c.camera_target?.point) && c.camera_target.point.length === 3 && c.camera_target.point.every(num)
          ? c.camera_target.point : [0, 1, 0] },
    };
  });
  // 机位 id 已规范化（非法 id 换成 uuid），集合只保留规范 id；引用旧名的运镜/切镜经 camIdMap 归位
  camIds = new Set(out.cameras.map(c => c.id));
  const validObjIds = new Set(out.objects.map(o => o.id));
  out.tracks = (Array.isArray(doc.tracks) ? doc.tracks : [])
    .map(t => ({ ...t, target_id: camIdMap.get(t.target_id) || t.target_id }))
    .filter(t => validObjIds.has(t.target_id) || camIds.has(t.target_id));
  out.motion_paths = (Array.isArray(doc.motion_paths) ? doc.motion_paths : [])
    .map(p => ({ ...p, target_id: camIdMap.get(p.target_id) || p.target_id }))
    // 相机也可作为寻路目标（镜头沿路径飞行）
    .filter(p => (validObjIds.has(p.target_id) || camIds.has(p.target_id)) && ['line', 'circle', 'rectangle', 'waypoints'].includes(p.kind))
    .map(p => {
      const def = {
        ...p, id: uuid.test(p.id || '') ? p.id : crypto.randomUUID(),
        motion: ['linear', 'ease_in', 'ease_out', 'ease_in_out'].includes(p.motion) ? p.motion : 'linear',
        start: Array.isArray(p.start) ? p.start : [0,0,0], end: Array.isArray(p.end) ? p.end : [1,0,0],
        start_frame: clamp(Number(p.start_frame) || 0, 0, out.duration_frames),
        end_frame: clamp(Number(p.end_frame) || out.duration_frames, 1, out.duration_frames),
      };
      if (p.kind === 'waypoints') {
        // 寻路：保留场景点选的路径点序列（≥2），不足则回退为 start→end 直线
        def.points = Array.isArray(p.points) && p.points.length >= 2 && p.points.every(v => Array.isArray(v) && v.length === 3 && v.every(num))
          ? p.points.map(v => v.slice(0, 3)) : [def.start, def.end];
      }
      return def;
    });
  out.camera_moves = (Array.isArray(doc.camera_moves) ? doc.camera_moves : [])
    .map(m => ({ ...m, camera_id: camIdMap.get(m.camera_id) || m.camera_id }))
    .filter(m => camIds.has(m.camera_id))
    .map(m => ({ ...m, id: uuid.test(m.id || '') ? m.id : crypto.randomUUID(),
      start_frame: clamp(Number(m.start_frame) || 0, 0, out.duration_frames - 1),
      end_frame: clamp(Number(m.end_frame) || (Number(m.start_frame) || 0) + 24, (Number(m.start_frame) || 0) + 1, out.duration_frames),
      ...(m.target_id && !validObjIds.has(m.target_id) ? { target_id: undefined } : {}),
      // 自由曲线运镜：保留航点序列与运动函数（LLM 生成的 custom 运镜靠它重建曲线）
      ...(m.kind === 'custom'
        ? { points: Array.isArray(m.points) && m.points.length >= 2 && m.points.every(v => Array.isArray(v) && v.length === 3 && v.every(num))
            ? m.points.map(v => v.slice(0, 3)) : undefined,
            motion: ['linear', 'ease_in', 'ease_out', 'ease_in_out'].includes(m.motion) ? m.motion : 'linear' }
        : {}) }));
  // 同一机位运镜不允许帧区间重叠（schema 硬约束）：按起始帧排序，重叠者丢弃
  out.camera_moves.sort((a, b) => a.camera_id.localeCompare(b.camera_id) || a.start_frame - b.start_frame || a.end_frame - b.end_frame);
  const moveEnd = new Map();
  out.camera_moves = out.camera_moves.filter(m => {
    const prevEnd = moveEnd.get(m.camera_id);
    if (prevEnd !== undefined && m.start_frame < prevEnd) return false; // 与前一运镜重叠，丢弃
    moveEnd.set(m.camera_id, m.end_frame);
    return true;
  });
  // 镜头段 [frame, end_frame)：end_frame 省略时补成下一条切镜起点或片尾，段外回主镜头
  const cutDefs = (Array.isArray(doc.camera_cuts) ? doc.camera_cuts : [])
    .map(c => ({ ...c, frame: Number(c.frame) || 0 }))
    .filter(c => c.frame >= 1 && c.frame <= out.duration_frames)
    .sort((a, b) => a.frame - b.frame)
    .filter((c, i, arr) => i === 0 || c.frame > arr[i - 1].frame); // 严格递增
  out.camera_cuts = cutDefs.map((c, i) => {
    const nextFrame = cutDefs[i + 1]?.frame ?? out.duration_frames;
    const explicitEnd = Number(c.end_frame);
    const end = Number.isInteger(explicitEnd) && explicitEnd > c.frame && explicitEnd <= out.duration_frames
      ? Math.min(explicitEnd, nextFrame) : nextFrame;
    return { id: uuid.test(c.id || '') ? c.id : crypto.randomUUID(), frame: c.frame, end_frame: end,
      camera_id: camIdMap.get(c.camera_id) || (camIds.has(c.camera_id) ? c.camera_id : [...camIds][0]) };
  }).filter(c => c.end_frame > c.frame);
  out.default_camera_id = camIdMap.get(out.default_camera_id)
    || (camIds.has(out.default_camera_id) ? out.default_camera_id : (out.cameras[0]?.id || null));
  out.output = {
    width: Number.isInteger(out.output?.width) && out.output.width > 0 ? Math.min(out.output.width, 4096) : 1920,
    height: Number.isInteger(out.output?.height) && out.output.height > 0 ? Math.min(out.output.height, 4096) : 1080,
    background: /^#[0-9a-f]{6}$/i.test(out.output?.background || '') ? out.output.background : '#F2F4F8',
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
