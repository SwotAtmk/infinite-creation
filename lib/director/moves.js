// lib/director/moves.js
// 运镜引擎：34 种运镜预设 + custom 自由曲线 + moveChannels 计算
import { MOVE_PRESETS, moveChannels } from './constants.js';

// custom 自由曲线运动函数：把归一化进度 t∈[0,1] 映射为沿曲线的进度
// 与 paths.js 的 MOTION_FNS 保持一致（linear/ease_in/ease_out/ease_in_out）
const CUSTOM_MOTION_FNS = {
  linear: t => t,
  ease_in: t => t * t,
  ease_out: t => 1 - (1 - t) * (1 - t),
  ease_in_out: t => t * t * (3 - 2 * t),
};

// 解析运镜：预计算起止状态
export function resolveMoves(moves, cameras, objects, duration) {
  const result = [];
  for (const move of moves) {
    const cam = cameras.find(c => c.id === move.camera_id);
    if (!cam) continue;
    const channels = moveChannels(move.kind, cam.orientation_mode);
    const resolved = { ...move, _channels: channels };
    // moveChannels 返回的是 Set：必须用 has() 判断通道，写成 channels.position 恒为 undefined，
    // 会让所有预设的起止状态都解析不出来（表现为点了运镜却没有任何画面变化）。
    const has = (name) => channels.has(name);
    resolved._ease = easingFor(move.kind);
    // custom 自由曲线：预计算曲线采样函数（Catmull-Rom 弧长参数化）
    if (move.kind === 'custom' && Array.isArray(move.points) && move.points.length >= 2) {
      resolved._curve = buildCurveSampler(move.points);
    }
    // 预计算起止状态
    if (has('position')) {
      resolved._start_position = [...(cam.position || [0, 2, 5])];
      resolved._end_position = computeMoveEndPosition(move, cam, objects);
      // 滑动揭示：从主体一侧 2.5m 外滑入基准构图
      if (move.kind === 'slide_reveal') {
        resolved._start_position = [resolved._start_position[0] - 2.5, resolved._start_position[1], resolved._start_position[2]];
      }
    }
    if (has('rotation') || has('camera_target')) {
      resolved._start_rotation = cam.rotation ? [...cam.rotation] : [0, 0, 0, 1];
      resolved._end_rotation = computeMoveEndRotation(move, cam, objects);
    }
    if (has('focal_length_mm')) {
      resolved._start_focal = cam.focal_length_mm || 50;
      resolved._end_focal = computeMoveEndFocal(move, cam);
    }
    if (has('focus_distance_m')) {
      resolved._start_focus = cam.focus_distance_m || 5;
      resolved._end_focus = computeMoveEndFocus(move, cam, objects);
    }
    if (has('aperture_fstop')) {
      resolved._start_aperture = cam.aperture_fstop || 0;
      resolved._end_aperture = computeMoveEndAperture(move, cam);
    }
    // custom 运镜的注视目标关键帧（可选）：[{ frame, target:[x,y,z] }]，至少 1 个
    if (move.kind === 'custom' && Array.isArray(move.target_keys) && move.target_keys.length > 0) {
      resolved._target_keys = move.target_keys
        .filter(k => Array.isArray(k?.target) && k.target.length === 3 && k.target.every(v => typeof v === 'number' && Number.isFinite(v)))
        .map(k => ({ frame: Number(k.frame) || 0, target: k.target.slice(0, 3) }));
    }
    result.push(resolved);
  }
  return result;
}

// 构建 custom 运镜的曲线采样器：Catmull-Rom 样条 + 弧长参数化。
// 返回 sample(t) → [x,y,z]，t∈[0,1] 沿曲线均匀（按弧长）推进。
function buildCurveSampler(points) {
  const pts = points.map(p => ({ x: p[0], y: p[1], z: p[2] }));
  // 端点重复：让曲线过首尾点（Catmull-Rom 需要每段有 p0/p1/p2/p3 四个控制点）
  const ext = [pts[0], ...pts, pts[pts.length - 1]];
  const segs = [];
  let total = 0;
  // 每段 i 覆盖 ext[i+1]→ext[i+2]，控制点为 ext[i], ext[i+1], ext[i+2], ext[i+3]
  // 段数 = pts.length - 1（首尾点重复后 ext 长度 = pts.length + 2，可生成 pts.length - 1 段）
  const N = 24; // 每段细分
  for (let i = 0; i < ext.length - 3; i++) {
    const p0 = ext[i], p1 = ext[i + 1], p2 = ext[i + 2], p3 = ext[i + 3];
    // 段起点（t=0 即 p1）也加入弧长表，保证 t=0 精确落在首点
    segs.push({ a: { x: p1.x, y: p1.y, z: p1.z }, b: { x: p1.x, y: p1.y, z: p1.z }, cum: total });
    for (let j = 1; j <= N; j++) {
      const t = j / N;
      const pt = catmullRom(p0, p1, p2, p3, t);
      const prev = segs[segs.length - 1].b;
      total += Math.hypot(pt.x - prev.x, pt.y - prev.y, pt.z - prev.z);
      segs.push({ a: prev, b: pt, cum: total });
    }
  }
  return function sample(t) {
    const target = Math.min(1, Math.max(0, t)) * total;
    let prevCum = 0;
    for (const s of segs) {
      if (target <= s.cum) {
        const segLen = s.cum - prevCum;
        const f = segLen > 0 ? (target - prevCum) / segLen : 0;
        return [
          s.a.x + (s.b.x - s.a.x) * f,
          s.a.y + (s.b.y - s.a.y) * f,
          s.a.z + (s.b.z - s.a.z) * f,
        ];
      }
      prevCum = s.cum;
    }
    const last = pts[pts.length - 1];
    return [last.x, last.y, last.z];
  };
}

// Catmull-Rom 样条插值：p1→p2 段在 t∈[0,1] 上的点
function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  const h1 = 2 * t3 - 3 * t2 + 1;
  const h2 = -2 * t3 + 3 * t2;
  const h3 = t3 - 2 * t2 + t;
  const h4 = t3 - t2;
  return {
    x: h1 * p1.x + h2 * p2.x + h3 * (p2.x - p0.x) * 0.5 + h4 * (p3.x - p1.x) * 0.5,
    y: h1 * p1.y + h2 * p2.y + h3 * (p2.y - p0.y) * 0.5 + h4 * (p3.y - p1.y) * 0.5,
    z: h1 * p1.z + h2 * p2.z + h3 * (p2.z - p0.z) * 0.5 + h4 * (p3.z - p1.z) * 0.5,
  };
}

// custom 运镜的曲线位置采样：运动函数 + 弧长采样
export function sampleCustomMove(move, t) {
  if (!move?._curve) return null;
  const fn = CUSTOM_MOTION_FNS[move.motion] || CUSTOM_MOTION_FNS.linear;
  return move._curve(fn(Math.min(1, Math.max(0, t))));
}

// custom 运镜的注视目标插值：按 target_keys 的帧区间分段线性插值
export function sampleCustomTarget(move, frame) {
  const keys = move?._target_keys;
  if (!keys || keys.length === 0) return null;
  if (frame <= keys[0].frame) return keys[0].target;
  if (frame >= keys[keys.length - 1].frame) return keys[keys.length - 1].target;
  for (let i = 0; i < keys.length - 1; i++) {
    if (frame >= keys[i].frame && frame <= keys[i + 1].frame) {
      const t = (frame - keys[i].frame) / Math.max(1, keys[i + 1].frame - keys[i].frame);
      return [
        keys[i].target[0] + (keys[i + 1].target[0] - keys[i].target[0]) * t,
        keys[i].target[1] + (keys[i + 1].target[1] - keys[i].target[1]) * t,
        keys[i].target[2] + (keys[i + 1].target[2] - keys[i].target[2]) * t,
      ];
    }
  }
  return keys[keys.length - 1].target;
}

function computeMoveEndPosition(move, cam, objects) {
  const base = [...(cam.position || [0, 2, 5])];
  const distance = 2;
  switch (move.kind) {
    case 'dolly_in': case 'zoom_in': case 'crash_zoom':
      return [base[0], base[1], base[2] - distance];
    case 'dolly_out': case 'zoom_out':
      return [base[0], base[1], base[2] + distance];
    case 'truck_l': return [base[0] - distance, base[1], base[2]];
    case 'truck_r': return [base[0] + distance, base[1], base[2]];
    case 'crane_up': return [base[0], base[1] + distance, base[2]];
    case 'crane_down': return [base[0], base[1] - distance, base[2]];
    case 'rise_out': return [base[0], base[1] + distance * 2, base[2]];
    case 'aerial': return [base[0] + distance, base[1] + distance, base[2] + distance];
    case 'fly_through': return [base[0] * 2, base[1] + 1, base[2] * 2];
    case 'slide_reveal': return base; // 起点已在左侧，终点回到基准构图
    case 'fpv': return [base[0] + 0.6, Math.max(0.4, base[1] - 0.8), base[2] - 5];
    case 'dive': return [base[0], Math.max(0.35, base[1] - 2.6), base[2] - 3.5];
    case 'foreground_pass': {
      const subj = objects.find(o => o.id === move.target_id);
      return subj ? [subj.position[0] + 1, subj.position[1] + 0.5, subj.position[2] + 1] : base;
    }
    case 'follow': case 'lead': case 'side_follow': case 'follow_pan': {
      const subj = objects.find(o => o.id === move.target_id);
      if (subj) return [subj.position[0] + 3, subj.position[1] + 1.5, subj.position[2] + 3];
      return base;
    }
    case 'orbit': case 'orbit_half': case 'orbit_full': case 'spiral_up': case 'spiral_down': {
      const subj = objects.find(o => o.id === move.target_id);
      if (subj) {
        const r = 3;
        return [subj.position[0] + r, subj.position[1] + 1.5, subj.position[2] + r];
      }
      return base;
    }
    default: return base;
  }
}

function computeMoveEndRotation(move, cam, objects) {
  return cam.rotation || [0, 0, 0, 1];
}

function computeMoveEndFocal(move, cam) {
  switch (move.kind) {
    case 'zoom_in': return Math.min(120, (cam.focal_length_mm || 50) + 30);
    case 'crash_zoom': return Math.min(120, (cam.focal_length_mm || 50) + 55);
    case 'zoom_out': return Math.max(18, (cam.focal_length_mm || 50) - 30);
    default: return cam.focal_length_mm || 50;
  }
}

function computeMoveEndFocus(move, cam, objects) {
  if (move.kind === 'rack_focus') {
    const subj = objects.find(o => o.id === move.target_id);
    const c = cam.position || [0, 0, 5];
    // 对焦转移：从当前焦平面明显拉到主体（或主体不存在的近景），差值得够大才看得出来
    if (subj) return Math.max(0.5, Math.hypot(subj.position[0] - c[0], subj.position[2] - c[2]) * 0.45);
    return Math.max(0.5, (cam.focus_distance_m || 5) * 0.3);
  }
  return cam.focus_distance_m || 5;
}

function computeMoveEndAperture(move, cam) {
  if (move.kind === 'rack_focus') return Math.min(cam.aperture_fstop || 4, 1.8);
  return cam.aperture_fstop || 0;
}

// 甩摇/急推/俯冲需要“前段慢、后段猛”的曲线；普通 easeInOut 看起来像匀速平移，没有冲击感
function easingFor(kind) {
  if (kind === 'whip_pan' || kind === 'crash_zoom' || kind === 'dive') {
    return (t) => (t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, 10 * t - 10));
  }
  return null;
}

export function getMovePresets() { return MOVE_PRESETS; }
