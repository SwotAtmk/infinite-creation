// lib/director/demos.js
// 工程 demo 场景：双人互动 + 多人开会
import { defaultDocument } from './schema.js';
import { ACTOR_COLORS, PROP_PRESETS } from './constants.js';

function uuid() { return crypto.randomUUID(); }

// 双人互动：两人面对面站在餐桌两侧
export function demoTwoPerson() {
  const d = defaultDocument();
  d.title = '双人互动 Demo';
  d.duration_frames = 96;

  const tableW = 1.4, tableD = 0.8;
  const actorZ = tableD / 2 + 0.3;

  d.objects = [
    {
      id: uuid(), kind: 'actor', name: '角色A',
      geometry_key: 'actor.male.v1', color: ACTOR_COLORS[0],
      position: [-0.5, 0, -actorZ], rotation: [0, 0.785, 0], scale: [1, 1, 1],
      visible: true, pose: { right_shoulder_abduct: 30, right_elbow_bend: 60 },
    },
    {
      id: uuid(), kind: 'actor', name: '角色B',
      geometry_key: 'actor.female.v1', color: ACTOR_COLORS[1],
      position: [0.5, 0, actorZ], rotation: [0, -2.356, 0], scale: [1, 1, 1],
      visible: true, pose: { left_shoulder_abduct: 30, left_elbow_bend: 60 },
    },
    {
      id: uuid(), kind: 'prop', name: '餐桌',
      geometry_key: 'prop.dining_table.v1',
      position: [0, 0.375, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '椅子A',
      geometry_key: 'prop.chair.v1',
      position: [-0.5, 0.45, -0.6], rotation: [0, 0.785, 0], scale: [1, 1, 1],
      visible: true,
    },
    {
      id: uuid(), kind: 'prop', name: '椅子B',
      geometry_key: 'prop.chair.v1',
      position: [0.5, 0.45, 0.6], rotation: [0, -2.356, 0], scale: [1, 1, 1],
      visible: true,
    },
  ];

  d.cameras = [{
    id: uuid(), name: '正面中景',
    orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0, 1.0, 0] },
    position: [0, 2.2, 4.5], rotation: [0, 0, 0],
    focal_length_mm: 35, sensor_height_mm: 18, focus_distance_m: 5,
    aperture_fstop: 2.8, near: 0.1, far: 100,
  }];
  d.default_camera_id = d.cameras[0].id;

  return d;
}

// 多人开会：4 人围坐会议桌
export function demoMeeting() {
  const d = defaultDocument();
  d.title = '多人开会 Demo';
  d.duration_frames = 96;

  const r = 1.6; // 会议桌半长
  const angles = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
  const colors = [ACTOR_COLORS[0], ACTOR_COLORS[1], ACTOR_COLORS[2], ACTOR_COLORS[3]];

  d.objects = [
    {
      id: uuid(), kind: 'prop', name: '会议桌',
      geometry_key: 'prop.conference_table.v1',
      position: [0, 0.375, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
      visible: true,
    },
  ];

  for (let i = 0; i < 4; i++) {
    const a = angles[i];
    const cx = Math.cos(a) * (r + 0.4);
    const cz = Math.sin(a) * (r + 0.4);
    // 角色面朝桌子中心
    const facing = Math.atan2(-cz, -cx);

    d.objects.push({
      id: uuid(), kind: 'actor', name: `参会者${i + 1}`,
      geometry_key: i % 2 === 0 ? 'actor.male.v1' : 'actor.female.v1',
      color: colors[i],
      position: [cx, 0, cz], rotation: [0, facing, 0], scale: [1, 1, 1],
      visible: true, pose: { left_shoulder_raise: -10, right_shoulder_raise: -10, left_elbow_bend: 70, right_elbow_bend: 70 },
    });

    // 椅子放在角色身后
    const bx = Math.cos(a) * (r + 0.9);
    const bz = Math.sin(a) * (r + 0.9);
    d.objects.push({
      id: uuid(), kind: 'prop', name: `椅子${i + 1}`,
      geometry_key: 'prop.chair.v1',
      position: [bx, 0.45, bz], rotation: [0, facing + Math.PI, 0], scale: [1, 1, 1],
      visible: true,
    });
  }

  d.cameras = [{
    id: uuid(), name: '俯拍全景',
    orientation_mode: 'look_at',
    camera_target: { mode: 'point', point: [0, 0.75, 0] },
    position: [0, 5.5, 4.5], rotation: [0, 0, 0],
    focal_length_mm: 28, sensor_height_mm: 18, focus_distance_m: 7,
    aperture_fstop: 4, near: 0.1, far: 100,
  }];
  d.default_camera_id = d.cameras[0].id;

  return d;
}
