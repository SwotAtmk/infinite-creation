// lib/director/camera-rig.js
// 分镜导入后的确定性机位纠偏：LLM 直接给出的 position/target 常与角色站位脱节，
// 且缺省 orientation_mode 会被 normalizeDoc 兜底成 free（朝向恒为 -Z），
// 导致「镜头没对着人、乱摆放、不符合运镜规范」。这里按主体站位 + 景别/焦距/视角词
// 重算每个机位的位置与注视目标，并给运镜补上主体 target_id。

const ACTOR_EYE_HEIGHT = 1.15; // 注视点：白模人物胸口/脸之间（1.7m 身高）
const ACTOR_FULL_HEIGHT = 1.7;
// 对准按钮的注视高度：必须与 CameraManager._computeTarget 的 object 目标（position.y + 1）一致，
// 否则「对准角色」每点一次相机就往上漂一点。
export const AIM_TARGET_HEIGHT = 1;

function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

// 景别词 → 期望画面纵向覆盖高度（米）：越近覆盖越少
function framingHeight(text, focal) {
  if (/大特写|极近|特写/.test(text)) return 0.95;
  if (/近景|近拍|面部|脸/.test(text)) return 1.35;
  if (/中近景/.test(text)) return 1.75;
  if (/中景|半身/.test(text)) return 2.2;
  if (/全景|全身/.test(text)) return 3.0;
  if (/远景|大远景|超远|广角/.test(text)) return 4.4;
  // 没写景别时按焦距推断：长焦=近，广角=远
  if (focal >= 75) return 1.2;
  if (focal >= 50) return 2.0;
  if (focal <= 28) return 3.6;
  return 2.4;
}

// 视角词 → 方位角（度，0=角色正前方 +Z，正=偏右）与仰俯角（度，正=俯拍）
function viewAngles(text, index) {
  let az = (index % 2 === 0 ? 28 : -28); // 默认 3/4 侧前，经典影视轴线，左右交替保构图连贯
  let el = 8;
  if (/背面|背影|背后|后脑/.test(text)) az = 175;
  else if (/侧面|侧拍|侧脸|侧身/.test(text)) az = /左/.test(text) ? -72 : 72;
  else if (/过肩|越肩|肩后/.test(text)) az = /左/.test(text) ? -24 : 24;
  else if (/正面|正脸|直面/.test(text)) az = 0;
  if (/左前|左方|左侧/.test(text) && Math.abs(az) < 60) az = -Math.abs(az);
  if (/右前|右方|右侧/.test(text) && Math.abs(az) < 60) az = Math.abs(az);
  if (/俯视|俯拍|鸟瞰|上帝视角|高角度|航拍/.test(text)) el = 38;
  else if (/低角度|仰拍|仰视|贴地/.test(text)) el = -8;
  else if (/平视|平拍/.test(text)) el = 0;
  return { az: az * Math.PI / 180, el: el * Math.PI / 180 };
}

// 按景别 + 焦距算机位到主体的距离：薄透镜 H_frame = d · sensor / focal → d = H_frame · focal / sensor
function shotDistance(text, focal, sensor) {
  const h = framingHeight(text, focal);
  return clamp(h * focal / sensor, 1.6, 14);
}

// 把分镜文本按帧区间匹配到机位（优先切镜，找不到就按机位序号轮转）
function cameraShotTexts(doc, shots) {
  const byId = new Map(doc.cameras.map(c => [c.id, []]));
  const cuts = [...(doc.camera_cuts || [])].sort((a, b) => a.frame - b.frame);
  const fps = doc.fps || 24;
  const perShot = shots.map(s => Math.max(1, Math.round((s.duration || 5) * fps)));
  const total = perShot.reduce((a, b) => a + b, 0);
  const k = total > (doc.duration_frames || total) ? (doc.duration_frames || total) / total : 1;
  let cursor = 0;
  perShot.forEach((frames, i) => {
    const start = cursor * k;
    const end = (cursor + frames) * k;
    cursor += frames;
    const mid = (start + end) / 2;
    const cut = cuts.find(c => mid >= c.frame && mid < (c.end_frame || Infinity))
      || cuts.find(c => Math.abs(c.frame - start) < 2);
    const cam = cut && byId.has(cut.camera_id) ? cut.camera_id : doc.cameras[i % Math.max(1, doc.cameras.length)]?.id;
    if (cam && shots[i]) byId.get(cam).push(`${shots[i].camera || ''} ${shots[i].visual || ''} ${shots[i].sub_shots || ''}`);
  });
  return byId;
}

/**
 * 就地纠偏导入文档的机位与运镜。
 * @param {object} doc 已 normalizeDoc 的导演台文档
 * @param {Array} shots 来源分镜数组（用于景别/视角文本）
 */
export function enforceCameraRig(doc, shots = []) {
  const actors = (doc.objects || []).filter(o => o.kind === 'actor');
  if (!actors.length || !doc.cameras?.length) return { fixed: 0 };
  const actorById = new Map(actors.map(a => [a.id, a]));
  const textByCam = cameraShotTexts(doc, shots);
  const subjectByCam = new Map();
  let fixed = 0;

  doc.cameras.forEach((cam, i) => {
    const text = (textByCam.get(cam.id) || []).join(' ') || cam.name || '';
    // 1) 确定注视主体：优先已有合法 object 目标；其次按本镜 character_ids；再退到主角色
    let subject = cam.camera_target?.mode === 'object' || cam.camera_target?.mode === 'bone'
      ? actorById.get(cam.camera_target.target_id) : null;
    if (!subject) {
      for (const s of textByCam.has(cam.id) ? shots : []) {
        const hit = (s.character_ids || []).map(id => actorById.get(id)).find(Boolean);
        if (hit) { subject = hit; break; }
      }
    }
    if (!subject) subject = actors[0];

    const focal = clamp(num(cam.focal_length_mm) || 50, 18, 120);
    const sensor = clamp(num(cam.sensor_height_mm) || 18, 8, 36);
    const dist = shotDistance(text, focal, sensor);
    const { az, el } = viewAngles(text, i);
    const sx = num(subject.position?.[0]) || 0;
    const sy = num(subject.position?.[1]) || 0;
    const sz = num(subject.position?.[2]) || 0;
    const target = [sx, sy + ACTOR_EYE_HEIGHT, sz];
    const pos = [
      target[0] + dist * Math.sin(az) * Math.cos(el),
      Math.max(0.35, target[1] + dist * Math.sin(el)),
      target[2] + dist * Math.cos(az) * Math.cos(el),
    ];

    // 2) 规范化机位：注视角色、位置跟着角色走、FOV/对焦距离与景别一致
    cam.orientation_mode = 'look_at';
    cam.position = pos.map(v => Math.round(v * 1000) / 1000);
    cam.camera_target = {
      mode: 'object', target_id: subject.id, reference_up: 'world',
      roll: clamp(num(cam.camera_target?.roll) || 0, -15, 15),
    };
    cam.focal_length_mm = focal;
    cam.sensor_height_mm = sensor;
    cam.focus_distance_m = Math.round(dist * 100) / 100;
    delete cam.rotation; // look_at 模式不用 free 四元数，避免残留错误朝向
    subjectByCam.set(cam.id, subject.id);
    fixed++;
  });

  // 3) 运镜补主体：orbit/follow 类没有 target_id 时会绕虚拟点乱转，统一绑定到本镜主体
  for (const move of doc.camera_moves || []) {
    const sid = subjectByCam.get(move.camera_id);
    if (sid && (!move.target_id || !actorById.has(move.target_id))) move.target_id = sid;
  }
  return { fixed, subjects: [...subjectByCam.values()] };
}

/**
 * 角色被挪动后让已有相机重新对准：保持当前视线方向和拍摄距离，把机位平移到新主体前方，
 * 并把注视目标切回该角色（look_at + object）。不影响焦距/光圈等其他参数。
 * @param {object} cam 机位定义（就地修改）
 * @param {object} actor 目标角色定义（含 position）
 * @param {{forward?: number[], distance?: number}} opts forward=当前视线单位向量（相机→主体），distance=保持的距离
 */
export function reaimCameraAtActor(cam, actor, opts = {}) {
  if (!cam || !actor) return null;
  const ap = actor.position || [0, 0, 0];
  const target = [num(ap[0]) || 0, (num(ap[1]) || 0) + AIM_TARGET_HEIGHT, num(ap[2]) || 0];
  let fwd = Array.isArray(opts.forward) && opts.forward.length === 3 && opts.forward.every(num)
    ? opts.forward.map(Number) : null;
  if (!fwd) {
    const p = Array.isArray(cam.position) ? cam.position : [3, 2, 5];
    const v = [target[0] - p[0], target[1] - p[1], target[2] - p[2]];
    const len = Math.hypot(...v);
    fwd = len > 1e-3 ? v.map(x => x / len) : [0, -0.12, -1];
  }
  const flen = Math.hypot(...fwd) || 1;
  fwd = fwd.map(x => x / flen);
  const oldPos = Array.isArray(cam.position) ? cam.position : [3, 2, 5];
  const dist = clamp(num(opts.distance) || num(cam.focus_distance_m)
    || Math.hypot(target[0] - oldPos[0], target[1] - oldPos[1], target[2] - oldPos[2]) || 5, 0.5, 80);
  const pos = [
    target[0] - fwd[0] * dist,
    Math.max(0.35, target[1] - fwd[1] * dist),
    target[2] - fwd[2] * dist,
  ];
  cam.position = pos.map(v => Math.round(v * 1000) / 1000);
  cam.orientation_mode = 'look_at';
  cam.camera_target = {
    mode: 'object', target_id: actor.id, reference_up: 'world',
    roll: clamp(num(cam.camera_target?.roll) || 0, -15, 15),
  };
  cam.focus_distance_m = Math.round(Math.hypot(
    pos[0] - target[0], pos[1] - target[1], pos[2] - target[2],
  ) * 100) / 100;
  delete cam.rotation;
  delete cam._preset_position;
  return cam;
}

// 相机当前实际视线方向（世界坐标单位向量，相机朝本地 -Z）
export function cameraForward(cam) {
  const q = cam?._three?.quaternion;
  if (!q) return null;
  const x = num(q.x) || 0, y = num(q.y) || 0, z = num(q.z) || 0;
  const w = num(q.w) === null ? 1 : q.w;
  return [-2 * (x * z + w * y), -2 * (y * z + w * x), 2 * (x * x + y * y) - 1];
}

// 角色/道具被挪动 delta 后，同步平移所有注视它的机位（look_at + object/bone），
// 保持导入时的取景角度与距离，避免「挪动模型后机位拍偏」。自由视角与空间点目标不动。
export function shiftCamsWithObject(cams, targetId, delta) {
  if (!Array.isArray(cams) || !targetId || !Array.isArray(delta)) return [];
  const d = delta.map(v => num(v) || 0);
  if (!d[0] && !d[1] && !d[2]) return [];
  const moved = [];
  for (const cam of cams) {
    if (!cam || cam.orientation_mode === 'free') continue;
    const t = cam.camera_target;
    if (!t || t.mode === 'point' || t.target_id !== targetId) continue;
    if (!Array.isArray(cam.position)) continue;
    cam.position = [
      Math.round((cam.position[0] + d[0]) * 1000) / 1000,
      Math.round((cam.position[1] + d[1]) * 1000) / 1000,
      Math.round((cam.position[2] + d[2]) * 1000) / 1000,
    ];
    if (Array.isArray(cam._preset_position)) cam._preset_position = [...cam.position];
    moved.push(cam);
  }
  return moved;
}
