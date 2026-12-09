// 分镜 ⇄ 3D 导演台桥接
// 正向：infinite 分镜（shots + 角色资产）→ reveric.director 工程文档
//   - 角色资产 → actor（color 与 shot-grid 白模额带同色，保证两视图角色一一对应）
//   - 场景/道具资产 → prop
//   - 每个分镜 → 一台机位 + 一条切镜（camera_cuts 按帧递增）
//   - duration_frames = Σ duration × fps（超 720 帧按比例整体压缩，保住全部分镜）
// 反向：工程文档 → 分镜参考帧清单（静帧/预演导出时按帧取景）

import { CHARACTER_COLORS, parseSubShots } from '../core/shot-grid.js';
import { MAX_CAMERAS, MOVE_KINDS } from './constants.js';

// shot.camera 是自由文本（"中景固定机位"之类），映射到机位参数：景别→焦距/距离，
// 视角词（俯视/低角度/侧面）→机位高度与方向，文本本身保留在机位名字里。
const DEFAULT_CAMERA_POSITION = [4.5, 3.2, -6.5];
const DEFAULT_CAMERA_TARGET = [0, 1.4, 0];

// 「近景/中景/全景…」→ 焦距 + 机位距离系数
function parseCameraSpec(text) {
  const s = String(text || '');
  let focal = 35, dist = 1;
  if (/大特写|特写|极近/.test(s)) { focal = 85; dist = 0.45; }
  else if (/近景|近拍|面部/.test(s)) { focal = 70; dist = 0.6; }
  else if (/中近景/.test(s)) { focal = 55; dist = 0.75; }
  else if (/中景|半身/.test(s)) { focal = 45; dist = 0.9; }
  else if (/全景|全身|远景|广角/.test(s)) { focal = 24; dist = 1.5; }
  else if (/超远|大远景/.test(s)) { focal = 18; dist = 2; }
  let y = 3.2, x = 4.5, z = -6.5;
  if (/俯视|俯拍|鸟瞰|高高|上帝视角/.test(s)) { y = 7.5; z = -3; }
  else if (/低角度|仰拍|仰视/.test(s)) { y = 0.9; z = -5; }
  else if (/侧面|侧拍|侧脸/.test(s)) { x = 7; z = -2; }
  else if (/正面|正脸/.test(s)) { x = 0.5; z = -7; }
  else if (/背面|背影|背后/.test(s)) { x = 0.5; z = 7; }
  return { focal, position: [x * dist, y * (0.6 + dist * 0.4), z * dist] };
}

// sub_shots / camera / visual 里的运镜描述 → 合法 MOVE_KINDS
function parseMoveKind(text) {
  const s = String(text || '');
  if (/环绕|绕行|360/.test(s)) return /半圈|180/.test(s) ? 'orbit_half' : 'orbit';
  if (/螺旋/.test(s)) return /下|降/.test(s) ? 'spiral_down' : 'spiral_up';
  if (/跟拍|跟随|追拍/.test(s)) return /侧/.test(s) ? 'side_follow' : 'follow';
  if (/推轨|前推|推近|推进|缓慢推/.test(s)) return 'dolly_in';
  if (/拉远|后拉|后退|拉开/.test(s)) return 'dolly_out';
  if (/急推|冲/.test(s)) return 'crash_zoom';
  if (/变焦推/.test(s)) return 'zoom_in';
  if (/变焦拉/.test(s)) return 'zoom_out';
  if (/升|上升|抬升|航拍/.test(s)) return 'crane_up';
  if (/下降|降/.test(s)) return 'crane_down';
  if (/左摇|向左摇/.test(s)) return 'pan_l';
  if (/右摇|向右摇/.test(s)) return 'pan_r';
  if (/上摇/.test(s)) return 'tilt_u';
  if (/下摇/.test(s)) return 'tilt_d';
  if (/横移|左移/.test(s)) return 'truck_l';
  if (/右移/.test(s)) return 'truck_r';
  if (/手持|抖动/.test(s)) return 'handheld';
  if (/前景掠过|掠过/.test(s)) return 'foreground_pass';
  if (/穿越穿过/.test(s)) return 'fly_through';
  if (/焦点转移|变焦转移|对焦/.test(s)) return 'rack_focus';
  if (/甩镜头|甩摇/.test(s)) return 'whip_pan';
  return null;
}

export function shotsToDocument({ shots = [], actors = [], props = [], title = '分镜导入工程', fps = 24 }) {
  const objects = [];
  const cameras = [];
  const cameraMoves = [];
  const cameraCuts = [];

  // 角色 → actor：六色额带循环取色（与 shot-grid 的 CHARACTER_COLORS 同序）
  actors.forEach((a, i) => {
    const color = CHARACTER_COLORS[i % CHARACTER_COLORS.length];
    objects.push({
      id: actorId(a.id || a.name),
      kind: 'actor',
      name: a.name || ('角色' + (i + 1)),
      geometry_key: a.gender === 'female' ? 'actor.female.v1' : 'actor.male.v1',
      position: actorAnchor(i).position,
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      color: color.hex,
      visible: true,
      meta: { source: 'shot-bridge', asset_id: a.id || '', band_color: color.name },
    });
  });

  // 道具 → prop：排在角色身后一点，避免初始机位构图里全部糊在一起
  props.forEach((p, i) => {
    objects.push({
      id: propId(p.id || p.name),
      kind: 'prop',
      name: p.name || ('道具' + (i + 1)),
      geometry_key: propGeometry(p.name, p.category),
      position: [1.6 + i * 0.9, 0, 1.2 + i * 0.6],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      color: '#CFD5DE',
      visible: true,
      meta: { source: 'shot-bridge', asset_id: p.id || '' },
    });
  });

  // 分镜 → 机位 + 切镜：帧边界递增。schema 要求 cut.frame 严格递增且 > 0，
  // 所以首镜机位直接作为 default_camera_id，切镜从第二镜开始。
  // 机位容量 MAX_CAMERAS=8：超出后分镜轮转复用机位（同名机位跨镜复用是常规做法）。
  // 总时长上限 MAX_FRAMES=720：超了按比例整体压缩（保住全部分镜与相对节奏，
  // 而不是丢掉后半段剧情）。
  const MAX_FRAMES = 720;
  const planned = shots.map((shot, i) => ({ shot, i, frames: Math.max(1, Math.round((shot.duration || 5) * fps)) }));
  const totalRaw = planned.reduce((s, p) => s + p.frames, 0);
  let scaled = false;
  if (totalRaw > MAX_FRAMES && planned.length > 1) {
    const k = MAX_FRAMES / totalRaw;
    planned.forEach((p) => { p.frames = Math.max(1, Math.round(p.frames * k)); });
    scaled = true;
  }
  let frame = 0;
  planned.forEach(({ shot, i, frames }) => {
    const camIdx = i % Math.max(1, MAX_CAMERAS);
    let camera = cameras[camIdx];
    // 该镜绑定的角色 → 机位注视主体（用 shot.character_ids 精确对应，不用全量第一个）
    const shotActorIds = (Array.isArray(shot.character_ids) ? shot.character_ids : [])
      .map(id => actorId(id)).filter(id => objects.some(o => o.id === id && o.kind === 'actor'));
    const targetId = shotActorIds[0] || objects.find(o => o.kind === 'actor')?.id || null;
    const spec = parseCameraSpec(shot.camera);
    if (!camera) {
      const camName = shotSceneName(shot, i);
      camera = {
        id: cameraId(camIdx),
        name: camName,
        orientation_mode: 'look_at',
        position: spec.position,
        camera_target: targetId
          ? { mode: 'object', target_id: targetId, reference_up: 'world', roll: 0 }
          : { mode: 'point', point: DEFAULT_CAMERA_TARGET },
        focal_length_mm: spec.focal,
        focus_distance_m: 8,
        aperture_fstop: 2.8,
        sensor_height_mm: 18,
        near: 0.1,
        far: 200,
      };
      cameras.push(camera);
    } else {
      // 复用机位时按本镜景别更新参数；注视主体跟随本镜角色
      camera.position = spec.position;
      camera.focal_length_mm = spec.focal;
      if (targetId) camera.camera_target = { mode: 'object', target_id: targetId, reference_up: 'world', roll: 0 };
    }
    // 镜头段：本镜占用的帧区间到下一段起点（末段到片尾）；段外由 default_camera_id 自动兜底
    if (i > 0) {
      const nextStart = planned[i + 1] ? frame + planned[i + 1].frames : MAX_FRAMES;
      cameraCuts.push({ id: cutId(i), frame, end_frame: Math.min(nextStart, MAX_FRAMES), camera_id: camera.id });
    }

    // sub_shots 运镜描述 → camera_moves：每个节拍的运镜词生成一段，落在当前镜的帧区间内。
    const beats = parseSubShots(shot.sub_shots);
    const text = [shot.camera, shot.visual, shot.sub_shots, ...beats].join(' ');
    const kind = parseMoveKind(text) || 'static';
    if (kind && frames >= 2 && (kind !== 'static' || beats.length)) {
      const movesPerShot = 1;
      const seg = Math.max(1, Math.floor(frames / movesPerShot));
      cameraMoves.push({
        id: '00000000-0000-4000-8000-' + pad('move' + i),
        kind,
        camera_id: camera.id,
        start_frame: frame,
        end_frame: frame + seg,
        ...(targetId ? { target_id: targetId } : {}),
      });
    }
    frame += frames;
  });

  const durationFrames = Math.max(24, Math.min(MAX_FRAMES, frame));
  return {
    format: 'reveric.director',
    format_version: 1,
    id: crypto.randomUUID(),
    revision: 1,
    title,
    units: 'meters',
    up_axis: 'Y',
    fps,
    duration_frames: durationFrames,
    output: { width: 1920, height: 1080, background: '#F2F4F8', aspect_mode: 'auto' },
    lighting: { ambient_intensity: 0.85, key_intensity: 1.6, key_direction: [0.55, -0.85, 0.35] },
    objects,
    cameras,
    tracks: [],
    motion_paths: [],
    camera_moves: cameraMoves,
    camera_cuts: cameraCuts,
    default_camera_id: cameras[0]?.id || null,
    meta: { source: 'shot-bridge', shot_count: planned.length, requested_shots: shots.length, frame_scaled: scaled, actor_count: actors.length, prop_count: props.length },
  };
}

// 工程文档 → 分镜参考帧清单：每个切镜给一帧（静帧导出/预演抽帧用）。
// 无切镜（单镜工程）时以 default_camera_id 兜底，保证反向清单不为空。
export function documentToShotRefs(document) {
  const cuts = (document && document.camera_cuts) || [];
  const cameras = (document && document.cameras) || [];
  const byId = new Map(cameras.map((c) => [c.id, c]));
  const list = cuts.map((cut, i) => ({
    seq: i + 1,
    frame: cut.frame,
    camera_id: cut.camera_id,
    camera_name: byId.get(cut.camera_id)?.name || ('机位' + (i + 1)),
  }));
  if (!list.length && document?.default_camera_id) {
    const cam = byId.get(document.default_camera_id);
    if (cam) list.push({ seq: 1, frame: 0, camera_id: cam.id, camera_name: cam.name });
  }
  return list;
}

// ── 内部工具 ──
function actorId(assetId) {
  return assetId && /^[0-9a-f-]{36}$/i.test(assetId) ? assetId : '00000000-0000-4000-8000-' + pad(assetId || 'actor');
}
function propId(assetId) {
  return assetId && /^[0-9a-f-]{36}$/i.test(assetId) ? assetId : '00000000-0000-4000-8000-' + pad(assetId || 'prop');
}
function cameraId(i) {
  return '00000000-0000-4000-8000-' + pad('cam' + i);
}
function cutId(i) {
  return '00000000-0000-4000-8000-' + pad('cut' + i);
}
function pad(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h.toString(16).padStart(8, '0') + '00000000').slice(0, 12);
}
// 角色站位：两排错开，前排站中间后排站两侧，避免初始画面全挤成一团
function actorAnchor(i) {
  const row = Math.floor(i / 3);
  const col = i % 3;
  const x = (col - 1) * 2.2;
  const z = -row * 2.4;
  return { position: [x, 0, z] };
}
function shotSceneName(shot, i) {
  const scene = String(shot.scene_name || '').trim();
  return scene ? scene + '·镜' + (i + 1) : '镜' + (i + 1);
}
// 道具名 → geometry_key：常见词走内置 prop 键，其余统一 box
const PROP_GEOMETRY_HINTS = [
  [/椅|凳|座(?!位)/, 'prop.chair.v1'],
  [/桌|案(?!发现)|讲台/, 'prop.table.v1'],
  [/床/, 'prop.bed.v1'],
  [/门/, 'prop.doorframe.v1'],
  [/窗/, 'prop.window_frame_sill.v1'],
  [/箱|盒|柜/, 'prop.storage_chest.v1'],
  [/瓶|壶|罐|杯/, 'prop.cup.v1'],
  [/书|卷|册/, 'prop.book.v1'],
  [/剑|刀/, 'prop.sword.v1'],
  [/枪|矛|戟/, 'prop.spear.v1'],
  [/杖|棍|棒|扇/, 'prop.staff.v1'],
  [/灯笼|烛/, 'prop.lantern.v1'],
];
export function propGeometry(name, category) {
  const n = String(name || '');
  for (const [re, key] of PROP_GEOMETRY_HINTS) if (re.test(n)) return key;
  return 'prop.cube.v1';
}
