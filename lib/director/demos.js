// lib/director/demos.js
// 工程 demo 场景：双人互动 + 多人开会
// 每个 demo 都包含：角色 / 道具 / 场景物品 / 多机位 / 关键帧轨道 / 切镜 / 运镜 / 运动路径
import * as THREE from 'three';
import { defaultDocument } from './schema.js';
import { ACTOR_COLORS, ACTOR_POSES } from './constants.js';

function uuid() { return crypto.randomUUID(); }
// schema 要求 rotation 为四元数 [x,y,z,w]；demo 里按欧拉角写，这里统一转换
function eulerToQuat([x, y, z]) {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)).toArray();
}
// 计算朝向目标点的 yaw（three.js：rotY(θ) 把 -Z 朝向转到 (-sinθ, 0, -cosθ)）
function facingTo(from, to) {
  return Math.atan2(from[0] - to[0], from[2] - to[2]);
}

// ── 双人互动：餐厅里两人面对面，A 挥手 B 鞠躬，双机位切镜 + 摇摄 + A 走向桌中 ──
export function demoTwoPerson() {
  const d = defaultDocument();
  d.title = '双人互动 Demo';
  d.duration_frames = 96;

  const tableW = 1.4, tableD = 0.8;
  const actorZ = tableD / 2 + 0.3;
  const posA = [-0.5, 0, -actorZ], posB = [0.5, 0, actorZ];
  const actorAId = uuid(), actorBId = uuid(), bookId = uuid();

  d.objects = [
    // ── 角色 ──
    {
      id: actorAId, kind: 'actor', name: '角色A',
      geometry_key: 'actor.male.v1', color: ACTOR_COLORS[0],
      position: posA, rotation: eulerToQuat([0, facingTo(posA, [0, 0, 0]), 0]), scale: [1, 1, 1],
      visible: true, pose: {},
    },
    {
      id: actorBId, kind: 'actor', name: '角色B',
      geometry_key: 'actor.female.v1', color: ACTOR_COLORS[1],
      position: posB, rotation: eulerToQuat([0, facingTo(posB, [0, 0, 0]), 0]), scale: [1, 1, 1],
      visible: true, pose: {},
    },
    // ── 道具 ──
    {
      id: uuid(), kind: 'prop', name: '餐桌',
      geometry_key: 'prop.dining_table.v1',
      position: [0, 0, 0], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '椅子A',
      geometry_key: 'prop.chair.v1',
      position: [-0.5, 0, -actorZ - 0.6], rotation: eulerToQuat([0, facingTo(posA, [0, 0, 0]) + Math.PI, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '椅子B',
      geometry_key: 'prop.chair.v1',
      position: [0.5, 0, actorZ + 0.6], rotation: eulerToQuat([0, facingTo(posB, [0, 0, 0]) + Math.PI, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '桌上水杯',
      geometry_key: 'prop.cup.v1',
      position: [0.25, 0.75, 0], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '桌上文件',
      geometry_key: 'prop.documents.v1',
      position: [-0.3, 0.76, 0.1], rotation: eulerToQuat([0, 0.3, 0]), scale: [1, 1, 1],
      visible: true,
    },
    // ── 场景物品 ──
    {
      id: uuid(), kind: 'prop', name: '背景墙',
      geometry_key: 'prop.wall.v1',
      position: [0, 0, -2.8], rotation: eulerToQuat([0, 0, 0]), scale: [1.4, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '窗户',
      geometry_key: 'prop.window_frame_sill.v1',
      position: [-2.5, 0, -2.7], rotation: eulerToQuat([0, Math.PI / 2, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '落地灯',
      geometry_key: 'prop.floor_lamp.v1',
      position: [2.8, 0, -1.6], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '地毯',
      geometry_key: 'prop.plane.v1',
      position: [0, 0.005, 0.2], rotation: eulerToQuat([0, 0, 0]), scale: [1.6, 1, 2],
      visible: true,
    },
    {
      id: bookId, kind: 'prop', name: '桌上之书',
      geometry_key: 'prop.book.v1',
      position: [0.1, 0.783, -0.15], rotation: eulerToQuat([0, 0.5, 0]), scale: [1, 1, 1],
      visible: false, // 关键帧：frame 12 时出现
    },
  ];

  // ── 机位 ──
  const cam1 = { id: uuid(), name: '正面中景', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0, 1.0, 0] },
    position: [0, 2.2, 4.5], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 35, sensor_height_mm: 24, focus_distance_m: 5,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  const cam2 = { id: uuid(), name: '侧面机位', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [-0.5, 1.0, -actorZ] },
    position: [-3.6, 1.7, 1.2], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 50, sensor_height_mm: 18, focus_distance_m: 4,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  d.cameras = [cam1, cam2];
  d.default_camera_id = cam1.id;

  // ── 关键帧轨道 ──
  d.tracks = [
    // A：frame 48 挥手，frame 72 收回
    { id: uuid(), target_id: actorAId, property: 'pose', keys: [
      { frame: 0, value: {}, easing: 'hold' },
      { frame: 48, value: ACTOR_POSES.wave, easing: 'smoothstep' },
      { frame: 72, value: {}, easing: 'smoothstep' },
    ] },
    // B：frame 24 鞠躬致意，frame 48 起身
    { id: uuid(), target_id: actorBId, property: 'pose', keys: [
      { frame: 0, value: {}, easing: 'hold' },
      { frame: 24, value: ACTOR_POSES.bow, easing: 'smoothstep' },
      { frame: 48, value: {}, easing: 'smoothstep' },
    ] },
    // 之书：frame 12 出现
    { id: uuid(), target_id: bookId, property: 'visible', keys: [
      { frame: 0, value: false, easing: 'hold' },
      { frame: 12, value: true, easing: 'hold' },
    ] },
  ];

  // ── 镜头段：48-72 侧面机位，72 后自动回主镜头（正面中景）──
  d.camera_cuts = [{ id: uuid(), frame: 48, end_frame: 72, camera_id: cam2.id }];

  // ── 运镜切换：每段都落在该机位实际生效的镜头段内（72 后已回主镜头 cam1）──
  d.camera_moves = [
    { id: uuid(), kind: 'crane_up', camera_id: cam1.id, start_frame: 0, end_frame: 24 },
    { id: uuid(), kind: 'pan_r', camera_id: cam1.id, start_frame: 24, end_frame: 48 },
    { id: uuid(), kind: 'dolly_in', camera_id: cam2.id, start_frame: 48, end_frame: 72 },
    { id: uuid(), kind: 'pan_l', camera_id: cam1.id, start_frame: 72, end_frame: 96 },
  ];

  // ── 运动路径：A frame 48-96 从桌左走到桌中 ──
  d.motion_paths = [{ id: uuid(), kind: 'line', target_id: d.objects[0].id,
    start: [-0.5, 0, -actorZ], end: [0.2, 0, 0.4], start_frame: 48, end_frame: 96 }];

  return d;
}

// ── 寻路 Demo：角色从门口绕桌子走到白板前，用 waypoints 路径点序列导航 ──
export function demoWaypoints() {
  const d = defaultDocument();
  d.title = '寻路 Demo';
  d.duration_frames = 120;

  const actorId = uuid();
  // 角色初始在门口（左下角）
  const startPos = [-3.5, 0, 3.0];
  d.objects = [
    // ── 角色 ──
    {
      id: actorId, kind: 'actor', name: '角色',
      geometry_key: 'actor.male.v1', color: ACTOR_COLORS[0],
      position: startPos, rotation: eulerToQuat([0, facingTo(startPos, [0, 0, 0]), 0]), scale: [1, 1, 1],
      visible: true, pose: {},
    },
    // ── 场景物品 ──
    {
      id: uuid(), kind: 'prop', name: '会议桌',
      geometry_key: 'prop.conference_table.v1',
      position: [0, 0, 0], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '白板',
      geometry_key: 'prop.whiteboard.v1',
      position: [0, 0, -3.2], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '文件柜',
      geometry_key: 'prop.filing_cabinet.v1',
      position: [2.9, 0, -1.2], rotation: eulerToQuat([0, -Math.PI / 2, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '储物箱',
      geometry_key: 'prop.storage_chest.v1',
      position: [-2.9, 0, 1.2], rotation: eulerToQuat([0, Math.PI / 2, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '落地灯',
      geometry_key: 'prop.floor_lamp.v1',
      position: [3.2, 0, 2.2], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '背景墙',
      geometry_key: 'prop.wall.v1',
      position: [0, 0, -2.8], rotation: eulerToQuat([0, 0, 0]), scale: [1.4, 1, 1],
      visible: true,
    },
  ];

  // ── 机位：全景跟拍 ──
  const cam1 = { id: uuid(), name: '全景跟拍', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0, 1.0, 0] },
    position: [0, 4.5, 5.5], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 28, sensor_height_mm: 24, focus_distance_m: 6,
    aperture_fstop: 4, near: 0.1, far: 100 };
  const cam2 = { id: uuid(), name: '白板前近景', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0, 1.2, -2.4] },
    position: [0, 1.8, -0.8], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 50, sensor_height_mm: 18, focus_distance_m: 3,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  d.cameras = [cam1, cam2];
  d.default_camera_id = cam1.id;

  // ── 关键帧：frame 40 思考，frame 80 指向白板 ──
  d.tracks = [
    { id: uuid(), target_id: actorId, property: 'pose', keys: [
      { frame: 0, value: {}, easing: 'hold' },
      { frame: 40, value: ACTOR_POSES.think, easing: 'smoothstep' },
      { frame: 80, value: ACTOR_POSES.point, easing: 'smoothstep' },
      { frame: 100, value: {}, easing: 'smoothstep' },
    ] },
  ];

  // ── 镜头段：80-104 白板前近景，104 后自动回主镜头（全景跟拍）──
  d.camera_cuts = [{ id: uuid(), frame: 80, end_frame: 104, camera_id: cam2.id }];

  // ── 运镜切换：每段都落在该机位生效的镜头段内（104 后回主镜头 cam1）──
  d.camera_moves = [
    { id: uuid(), kind: 'dolly_in', camera_id: cam1.id, start_frame: 0, end_frame: 40 },
    { id: uuid(), kind: 'follow', camera_id: cam1.id, target_id: actorId, start_frame: 40, end_frame: 80 },
    { id: uuid(), kind: 'dolly_in', camera_id: cam2.id, start_frame: 80, end_frame: 104 },
    { id: uuid(), kind: 'dolly_out', camera_id: cam1.id, start_frame: 104, end_frame: 120 },
  ];

  // ── 寻路路径：角色从门口绕桌子走到白板前 ──
  // waypoints：依次经过门口 → 绕桌左侧 → 桌后 → 白板前
  d.motion_paths = [{
    id: uuid(), kind: 'waypoints', target_id: actorId,
    points: [
      [-3.5, 0, 3.0],   // 门口起点
      [-2.0, 0, 2.0],   // 绕储物箱
      [-1.2, 0, 0.8],   // 桌左侧
      [-0.8, 0, -0.5],  // 桌后
      [0, 0, -1.8],     // 接近白板
      [0, 0, -2.4],     // 白板前
    ],
    motion: 'ease_in_out', // 先加速后减速，像走近停下
    start_frame: 0, end_frame: 80,
  }];

  return d;
}

// ── 两人瑜伽：女主在垫上做深蹲→跪→坐→伸展，男主从右侧走入辅助下/起身，最后齐庆祝 ──
export function demoYoga() {
  const d = defaultDocument();
  d.title = '两人瑜伽 Demo';
  d.duration_frames = 120;

  const maleId = uuid(), femaleId = uuid();
  // 女主站垫中央面朝镜头；男主从右侧走入到垫旁
  const posF = [0, 0, 0];
  const posM0 = [2.6, 0, 0.8], posM1 = [1.1, 0, 0.35];

  d.objects = [
    // ── 角色 ──
    {
      id: femaleId, kind: 'actor', name: '女主',
      geometry_key: 'actor.female.v1', color: ACTOR_COLORS[1],
      position: posF, rotation: eulerToQuat([0, facingTo(posF, [0, 0, 4.5]), 0]), scale: [1, 1, 1],
      visible: true, pose: {},
    },
    {
      id: maleId, kind: 'actor', name: '男主',
      geometry_key: 'actor.male.v1', color: ACTOR_COLORS[0],
      position: posM0, rotation: eulerToQuat([0, facingTo(posM0, [0, 0, 0]), 0]), scale: [1, 1, 1],
      visible: true, pose: {},
    },
    // ── 道具 ──
    {
      id: uuid(), kind: 'prop', name: '瑜伽垫',
      geometry_key: 'prop.plane.v1',
      position: [0, 0.005, 0.1], rotation: eulerToQuat([0, 0, 0]), scale: [1.4, 1, 2],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '水壶',
      geometry_key: 'prop.cup.v1',
      position: [1.9, 0, 0.9], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '椅子',
      geometry_key: 'prop.chair.v1',
      position: [2.9, 0, -0.6], rotation: eulerToQuat([0, facingTo([2.9, 0, -0.6], [0, 0, 0]) + Math.PI, 0]), scale: [1, 1, 1],
      visible: true,
    },
    // ── 场景物品 ──
    {
      id: uuid(), kind: 'prop', name: '背景墙',
      geometry_key: 'prop.wall.v1',
      position: [0, 0, -2.8], rotation: eulerToQuat([0, 0, 0]), scale: [1.6, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '窗户',
      geometry_key: 'prop.window_frame_sill.v1',
      position: [-2.5, 0, -2.7], rotation: eulerToQuat([0, Math.PI / 2, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '落地灯',
      geometry_key: 'prop.floor_lamp.v1',
      position: [2.8, 0, -1.6], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '绿植盆栽',
      geometry_key: 'prop.cube.v1',
      position: [-2.6, 0, 1.6], rotation: eulerToQuat([0, 0, 0]), scale: [0.5, 1.1, 0.5],
      visible: true,
    },
  ];

  // ── 机位：正面中景（全景）/ 侧近景（看两人互动）──
  const cam1 = { id: uuid(), name: '正面中景', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0.4, 0.9, 0] },
    position: [0, 2.2, 4.5], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 35, sensor_height_mm: 24, focus_distance_m: 5,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  const cam2 = { id: uuid(), name: '侧近景', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0.55, 0.9, 0] },
    position: [3.4, 1.6, 1.6], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 50, sensor_height_mm: 18, focus_distance_m: 4,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  d.cameras = [cam1, cam2];
  d.default_camera_id = cam1.id;

  // ── 关键帧轨道 ──
  d.tracks = [
    // 女主：站 → 深蹲（男主辅助）→ 双膝跪姿 → 坐姿 → 后弯伸展 → 起身 → 庆祝
    { id: uuid(), target_id: femaleId, property: 'pose', keys: [
      { frame: 0, value: {}, easing: 'hold' },
      { frame: 24, value: ACTOR_POSES.squat, easing: 'smoothstep' },
      { frame: 48, value: ACTOR_POSES.kneel_both, easing: 'smoothstep' },
      { frame: 72, value: ACTOR_POSES.sit, easing: 'smoothstep' },
      { frame: 96, value: ACTOR_POSES.lean, easing: 'smoothstep' },
      { frame: 108, value: {}, easing: 'smoothstep' },
      { frame: 120, value: ACTOR_POSES.cheer, easing: 'smoothstep' },
    ] },
    // 男主：走入 → 辅助下压 → 叉腰旁观 → 跪旁协助 → 辅助起身 → 鼓励 → 庆祝
    { id: uuid(), target_id: maleId, property: 'pose', keys: [
      { frame: 0, value: {}, easing: 'hold' },
      { frame: 24, value: ACTOR_POSES.push, easing: 'smoothstep' },
      { frame: 48, value: ACTOR_POSES.hands_hips, easing: 'smoothstep' },
      { frame: 72, value: ACTOR_POSES.kneel, easing: 'smoothstep' },
      { frame: 96, value: ACTOR_POSES.push, easing: 'smoothstep' },
      { frame: 108, value: ACTOR_POSES.raise_hand, easing: 'smoothstep' },
      { frame: 120, value: ACTOR_POSES.cheer, easing: 'smoothstep' },
    ] },
  ];

  // ── 镜头段：48-96 侧近景，96 起身切回主镜头（正面中景）到片尾 ──
  d.camera_cuts = [
    { id: uuid(), frame: 48, end_frame: 96, camera_id: cam2.id },
    { id: uuid(), frame: 96, end_frame: 120, camera_id: cam1.id },
  ];

  // ── 运镜：前推 → 上升 → 环绕 → 切回正面后拉，四段连续切换 ──
  d.camera_moves = [
    { id: uuid(), kind: 'dolly_in', camera_id: cam1.id, start_frame: 0, end_frame: 24 },
    { id: uuid(), kind: 'crane_up', camera_id: cam1.id, start_frame: 24, end_frame: 48 },
    { id: uuid(), kind: 'orbit_half', camera_id: cam2.id, target_id: femaleId, start_frame: 48, end_frame: 96 },
    { id: uuid(), kind: 'dolly_out', camera_id: cam1.id, start_frame: 96, end_frame: 120 },
  ];

  // ── 运动路径：男主 frame 0-24 从右侧走入到垫旁 ──
  d.motion_paths = [{ id: uuid(), kind: 'line', target_id: maleId,
    start: posM0, end: posM1, start_frame: 0, end_frame: 24, motion: 'ease_in_out' }];

  return d;
}

// ── 多人开会：4 人围坐会议桌，3 机位 2 次切镜，轮流发言/同意/指白板，1 人起身走位 ──
export function demoMeeting() {
  const d = defaultDocument();
  d.title = '多人开会 Demo';
  d.duration_frames = 96;

  const r = 1.6; // 会议桌半长
  const angles = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
  const colors = [ACTOR_COLORS[0], ACTOR_COLORS[1], ACTOR_COLORS[2], ACTOR_COLORS[3]];

  d.objects = [
    // ── 道具：会议桌 ──
    {
      id: uuid(), kind: 'prop', name: '会议桌',
      geometry_key: 'prop.conference_table.v1',
      // 道具原点在底部：position.y = 底部离地高度（桌面高 0.75 → 桌 y=0）
      position: [0, 0, 0], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
  ];

  const actorIds = [];
  for (let i = 0; i < 4; i++) {
    const a = angles[i];
    const cx = Math.cos(a) * (r + 0.4);
    const cz = Math.sin(a) * (r + 0.4);
    // 角色面朝桌子中心
    const facing = Math.atan2(-cz, -cx);
    const ax = Math.cos(a) * (r + 0.9);
    const az = Math.sin(a) * (r + 0.9);

    const actorId = uuid();
    actorIds.push(actorId);
    d.objects.push({
      id: actorId, kind: 'actor', name: `参会者${i + 1}`,
      geometry_key: i % 2 === 0 ? 'actor.male.v1' : 'actor.female.v1',
      color: colors[i],
      position: [cx, 0, cz], rotation: eulerToQuat([0, facing, 0]), scale: [1, 1, 1],
      visible: true, pose: { ...ACTOR_POSES.sit },
    });

    // 椅子放在角色身后（原点贴地，y=0）
    d.objects.push({
      id: uuid(), kind: 'prop', name: `椅子${i + 1}`,
      geometry_key: 'prop.chair.v1',
      position: [ax, 0, az], rotation: eulerToQuat([0, facing + Math.PI, 0]), scale: [1, 1, 1],
      visible: true,
    });
  }

  // ── 场景物品 ──
  d.objects.push(
    {
      id: uuid(), kind: 'prop', name: '白板',
      geometry_key: 'prop.whiteboard.v1',
      position: [0, 0, -3.2], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '文件柜',
      geometry_key: 'prop.filing_cabinet.v1',
      position: [2.9, 0, -1.2], rotation: eulerToQuat([0, -Math.PI / 2, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '储物箱',
      geometry_key: 'prop.storage_chest.v1',
      position: [-2.9, 0, 1.2], rotation: eulerToQuat([0, Math.PI / 2, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '落地灯',
      geometry_key: 'prop.floor_lamp.v1',
      position: [3.2, 0, 2.2], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '桌上水杯',
      geometry_key: 'prop.cup.v1',
      // 桌高 0.75，杯底贴桌面 → y=0.75（原点在底部）
      position: [0.6, 0.75, 0], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '桌上文件',
      geometry_key: 'prop.documents.v1',
      position: [-0.5, 0.76, 0.2], rotation: eulerToQuat([0, 0.4, 0]), scale: [1, 1, 1],
      visible: true,
    },
  );

  // ── 机位：俯拍全景 / 正面近景（看参会者1）/ 另一侧（看参会者3）──
  const cam1 = { id: uuid(), name: '俯拍全景', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0, 0.75, 0] },
    position: [0, 5.5, 4.5], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 28, sensor_height_mm: 18, focus_distance_m: 7,
    aperture_fstop: 4, near: 0.1, far: 100 };
  const cam2 = { id: uuid(), name: '参会者1近景', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [r + 0.4, 1.0, 0] },
    position: [4.6, 1.7, 1.8], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 50, sensor_height_mm: 18, focus_distance_m: 4,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  const cam3 = { id: uuid(), name: '参会者3近景', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [-(r + 0.4), 1.0, 0] },
    position: [-4.6, 1.7, -1.8], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 50, sensor_height_mm: 18, focus_distance_m: 4,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  d.cameras = [cam1, cam2, cam3];
  d.default_camera_id = cam1.id;

  // ── 关键帧轨道：轮流发言 ──
  d.tracks = [
    // 参会者1：frame 32 思考，frame 64 起身（pose 回站立，随后沿路径走向白板）
    { id: uuid(), target_id: actorIds[0], property: 'pose', keys: [
      { frame: 0, value: { ...ACTOR_POSES.sit }, easing: 'hold' },
      { frame: 32, value: ACTOR_POSES.think, easing: 'smoothstep' },
      { frame: 64, value: {}, easing: 'smoothstep' },
    ] },
    // 参会者2：frame 48 挥手发言
    { id: uuid(), target_id: actorIds[1], property: 'pose', keys: [
      { frame: 0, value: { ...ACTOR_POSES.sit }, easing: 'hold' },
      { frame: 48, value: ACTOR_POSES.wave, easing: 'smoothstep' },
      { frame: 72, value: { ...ACTOR_POSES.sit }, easing: 'smoothstep' },
    ] },
    // 参会者3：frame 48 举手同意
    { id: uuid(), target_id: actorIds[2], property: 'pose', keys: [
      { frame: 0, value: { ...ACTOR_POSES.sit }, easing: 'hold' },
      { frame: 48, value: ACTOR_POSES.cheer, easing: 'smoothstep' },
      { frame: 72, value: { ...ACTOR_POSES.sit }, easing: 'smoothstep' },
    ] },
    // 参会者4：frame 64 指向白板
    { id: uuid(), target_id: actorIds[3], property: 'pose', keys: [
      { frame: 0, value: { ...ACTOR_POSES.sit }, easing: 'hold' },
      { frame: 64, value: ACTOR_POSES.point, easing: 'smoothstep' },
      { frame: 80, value: { ...ACTOR_POSES.sit }, easing: 'smoothstep' },
    ] },
  ];

  // ── 镜头段：32-64 参会者1近景，64-96 参会者3近景；两段之外都是主镜头（俯拍全景）──
  d.camera_cuts = [
    { id: uuid(), frame: 32, end_frame: 64, camera_id: cam2.id },
    { id: uuid(), frame: 64, end_frame: 96, camera_id: cam3.id },
  ];

  // ── 运镜：俯拍全景前推 → 参会者1右摇 → 参会者3环绕，随切镜切换运镜 ──
  d.camera_moves = [
    { id: uuid(), kind: 'dolly_in', camera_id: cam1.id, start_frame: 0, end_frame: 32 },
    { id: uuid(), kind: 'pan_r', camera_id: cam2.id, start_frame: 32, end_frame: 64 },
    { id: uuid(), kind: 'orbit', camera_id: cam3.id, target_id: actorIds[2], start_frame: 64, end_frame: 96 },
  ];

  // ── 运动路径：参会者1 frame 64-96 起身走到白板前 ──
  d.motion_paths = [{ id: uuid(), kind: 'line', target_id: actorIds[0],
    start: [r + 0.4, 0, 0], end: [0, 0, -2.4], start_frame: 64, end_frame: 96 }];

  return d;
}

// ── 镜头寻路：环绕 → 近景特写 → 俯瞰 → 跟随人物走动跟踪（四段镜头段自动切换）──
export function demoCameraPath() {
  const d = defaultDocument();
  d.title = '镜头寻路 Demo · 环绕→近景→俯瞰→跟随';
  d.duration_frames = 192;

  const actorId = uuid();
  d.objects = [
    {
      id: actorId, kind: 'actor', name: '主角',
      geometry_key: 'actor.male.v1', color: ACTOR_COLORS[0],
      position: [0, 0, 0], rotation: eulerToQuat([0, facingTo([0, 0, 0], [0, 0, 4]), 0]),
      scale: [1, 1, 1], visible: true, pose: {},
    },
    { id: uuid(), kind: 'prop', name: '白板', geometry_key: 'prop.whiteboard.v1',
      position: [0, 0, -4.6], rotation: eulerToQuat([0, 0, 0]), scale: [1.6, 1, 1], visible: true },
    { id: uuid(), kind: 'prop', name: '立柱A', geometry_key: 'prop.column.v1',
      position: [3.2, 0, 0], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1], visible: true },
    { id: uuid(), kind: 'prop', name: '立柱B', geometry_key: 'prop.column.v1',
      position: [-3.2, 0, 0], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1], visible: true },
    { id: uuid(), kind: 'prop', name: '立柱C', geometry_key: 'prop.column.v1',
      position: [0, 0, 3.2], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1], visible: true },
    { id: uuid(), kind: 'prop', name: '立柱D', geometry_key: 'prop.column.v1',
      position: [0, 0, -3.2], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1], visible: true },
    { id: uuid(), kind: 'prop', name: '储物箱', geometry_key: 'prop.storage_chest.v1',
      position: [-3.4, 0, 2.4], rotation: eulerToQuat([0, 0.6, 0]), scale: [1, 1, 1], visible: true },
    { id: uuid(), kind: 'prop', name: '落地灯', geometry_key: 'prop.floor_lamp.v1',
      position: [3.4, 0, -2.6], rotation: eulerToQuat([0, 0, 0]), scale: [1, 1, 1], visible: true },
  ];

  // 环绕/特写/俯瞰机位盯主角头肩（定点构图）；跟随机位用 object 模式锁定走动中的主角
  const lookAtHead = { mode: 'point', point: [0, 1.55, 0] };
  const camOrbit = { id: uuid(), name: '环绕机位（寻路）', orientation_mode: 'look_at',
    camera_target: lookAtHead,
    position: [4, 2.4, 0], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 40, sensor_height_mm: 24, focus_distance_m: 5,
    aperture_fstop: 4, near: 0.1, far: 150 };
  const camClose = { id: uuid(), name: '近景特写', orientation_mode: 'look_at',
    camera_target: { ...lookAtHead },
    position: [0.9, 1.65, 2.6], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 85, sensor_height_mm: 18, focus_distance_m: 3,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  const camBird = { id: uuid(), name: '俯瞰机位', orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0, 0.6, 0] },
    position: [0, 6.5, 0.5], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 28, sensor_height_mm: 24, focus_distance_m: 8,
    aperture_fstop: 4, near: 0.1, far: 150 };
  // 起点避开立柱（立柱在 ±3.2 的轴上），焦距放宽到中景，跟随走动时不被柱子挡住
  const camFollow = { id: uuid(), name: '跟随机位', orientation_mode: 'look_at',
    camera_target: { mode: 'object', target_id: actorId, reference_up: 'world', roll: 0 },
    position: [2.4, 1.7, 2.4], rotation: eulerToQuat([0, 0, 0]),
    focal_length_mm: 24, sensor_height_mm: 18, focus_distance_m: 4,
    aperture_fstop: 2.8, near: 0.1, far: 100 };
  d.cameras = [camOrbit, camClose, camBird, camFollow];
  d.default_camera_id = camOrbit.id;

  d.tracks = [
    { id: uuid(), target_id: actorId, property: 'pose', keys: [
      { frame: 0, value: {}, easing: 'hold' },
      { frame: 36, value: ACTOR_POSES.think, easing: 'smoothstep' },
      { frame: 72, value: ACTOR_POSES.raise_hand, easing: 'smoothstep' },
      { frame: 120, value: ACTOR_POSES.walk, easing: 'smoothstep' },
      { frame: 186, value: ACTOR_POSES.walk, easing: 'smoothstep' },
      { frame: 192, value: {}, easing: 'smoothstep' },
    ] },
  ];

  // 四段镜头：环绕(主镜头 0-48) → 近景特写 → 俯瞰 → 跟随走动
  d.camera_cuts = [
    { id: uuid(), frame: 48, end_frame: 84, camera_id: camClose.id },
    { id: uuid(), frame: 84, end_frame: 120, camera_id: camBird.id },
    { id: uuid(), frame: 120, end_frame: 192, camera_id: camFollow.id },
  ];
  // 每段运镜都落在该机位生效的镜头段内
  d.camera_moves = [
    { id: uuid(), kind: 'dolly_in', camera_id: camClose.id, start_frame: 48, end_frame: 84 },
    { id: uuid(), kind: 'crane_up', camera_id: camBird.id, start_frame: 84, end_frame: 120 },
    { id: uuid(), kind: 'follow', camera_id: camFollow.id, target_id: actorId, start_frame: 120, end_frame: 192 },
  ];

  // 环绕段：相机沿寻路点绕主角大半圈（主镜头段内）
  d.motion_paths = [
    {
      id: uuid(), kind: 'waypoints', target_id: camOrbit.id, motion: 'ease_in_out',
      points: [
        [4, 2.4, 0], [2.8, 2.4, -2.8], [0, 2.4, -4], [-2.8, 2.4, -2.8],
        [-4, 2.4, 0], [-2.8, 2.2, 2.8], [0, 2, 4],
      ],
      start_frame: 0, end_frame: 48,
    },
    // 跟随段：主角从中心走向白板，跟随机位按 follow 运镜动态跟踪
    {
      id: uuid(), kind: 'waypoints', target_id: actorId, motion: 'linear',
      points: [[0, 0, 0], [0.6, 0, -0.8], [1.4, 0, -2], [1.8, 0, -3.2]],
      start_frame: 120, end_frame: 192,
    },
  ];

  return d;
}
