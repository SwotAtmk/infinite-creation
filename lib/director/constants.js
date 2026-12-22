// lib/director/constants.js
// 从 reveric director 移植的全部常量：姿态参数、骨骼映射、道具目录、运镜预设、机位预设。

export const DEG2RAD = Math.PI / 180;

// ── 文档约束 ──
export const REQUIRED_FIELDS = 'format id revision title units up_axis fps duration_frames output objects cameras lighting tracks motion_paths camera_moves camera_cuts default_camera_id';
export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_TRACKS = 128, MAX_PATHS = 128, MAX_MOVES = 256, MAX_UNITS = 2048;
export const MAX_PROPS = 20, MAX_CAMERAS = 8;
export const MIN_FRAMES = 24, MAX_FRAMES = 720, FRAME_RATE = 24;

// ── 几何 ──
export const ACTOR_GEOMETRIES = ['actor.male.v1', 'actor.female.v1'];
export const ACTOR_COLORS = ['#3B82F6', '#EF4444', '#10B981', '#F59E0B', '#8B5CF6', '#06B6D4', '#EC4899', '#84CC16'];
export const ASSET_MAP = {
  'actor.male.v1': '/director-assets/models/quaternius-standard-male.glb',
  'actor.female.v1': '/director-assets/models/quaternius-standard-female.glb',
};

// ── 姿态参数（26 参数）──
// 范围按人体关节实际活动度收紧：过宽的范围会让滑杆拖到极限时模型穿模/不跟手。
// 预设值必须落在范围内（cheer 131、raise_hand 154、squat hip_raise 97.4 等均已核对）。
export const POSE_PARAMETERS = [
  ['body_pitch', -180, 180], ['body_yaw', -360, 360], ['body_roll', -180, 180],
  ['torso_pitch', -45, 45], ['torso_yaw', -60, 60], ['torso_roll', -45, 45],
  ['head_pitch', -45, 75], ['head_yaw', -90, 90], ['head_roll', -45, 45],
  ['left_shoulder_raise', -180, 180], ['left_shoulder_abduct', -100, 180], ['left_shoulder_twist', -90, 90],
  ['right_shoulder_raise', -180, 180], ['right_shoulder_abduct', -100, 180], ['right_shoulder_twist', -90, 90],
  ['left_elbow_bend', 0, 150], ['right_elbow_bend', 0, 150],
  ['left_hip_raise', -45, 110], ['left_hip_abduct', -30, 60], ['left_hip_twist', -90, 90],
  ['right_hip_raise', -45, 110], ['right_hip_abduct', -30, 60], ['right_hip_twist', -90, 90],
  ['left_knee_bend', 0, 135], ['right_knee_bend', 0, 135],
  ['root_offset_y', -50, 50],
];
export const POSE_IDS = POSE_PARAMETERS.map(p => p[0]);

// ── 骨骼映射（director bone → GLB bone）──
export const RIG_BONE_NAMES = {
  hips: 'pelvis', spine: 'spine_01', chest: 'spine_02', neck: 'neck_01',
  head: 'Head', leftUpperArm: 'upperarm_l', leftLowerArm: 'lowerarm_l', leftHand: 'hand_l',
  rightUpperArm: 'upperarm_r', rightLowerArm: 'lowerarm_r', rightHand: 'hand_r',
  leftUpperLeg: 'thigh_l', leftLowerLeg: 'calf_l', leftFoot: 'foot_l',
  rightUpperLeg: 'thigh_r', rightLowerLeg: 'calf_r', rightFoot: 'foot_r',
};
export const HUMANOID_BONES = Object.keys(RIG_BONE_NAMES);

// ── 接触半径（贴地标定用）──
export const RIG_CONTACT_RADII = {
  foot_l: 0.0865, foot_r: 0.0865, ball_l: 0.025, ball_r: 0.025, calf_l: 0.06, calf_r: 0.06,
};

// ── 属性定义 ──
export const PROPERTY_KINDS = { vector: 0, rotation: 1, scale: 2, color: 3, visible: 4, pose: 5, target: 6, scalar: 7, direction: 8 };
export const DIRECTOR_PROPERTIES = {
  position: { kind: 0, min: -50, max: 50 },
  rotation: { kind: 1 },
  scale: { kind: 2, min: 0.1, max: 10 },
  color: { kind: 3 },
  visible: { kind: 4 },
  pose: { kind: 5 },
  camera_target: { kind: 6 },
  focal_length_mm: { kind: 7, min: 18, max: 120 },
  focus_distance_m: { kind: 7, min: 0.2, max: 200 },
  aperture_fstop: { kind: 7, min: 0, max: 32 },
  roll: { kind: 7 },
  'lighting.ambient_intensity': { kind: 7, min: 0, max: 4 },
  'lighting.key_intensity': { kind: 7, min: 0, max: 4 },
  'lighting.key_direction': { kind: 8 },
};

// ── 运镜预设（34 种）──
export const MOVE_GROUPS = ['basic', 'follow', 'space'];
export const MOVE_GROUP_LABELS = { basic: '基础', follow: 'A相机（专属）', space: '空间' };
// 运镜中文显示名（对齐 reveric 标杆），键是 m.id
export const MOVE_LABELS = {
  static: '固定', pan_l: '左摇', pan_r: '右摇', tilt_u: '上摇', tilt_d: '下摇',
  dolly_in: '前推', dolly_out: '后撤', zoom_in: '变焦推', zoom_out: '变焦拉远',
  truck_l: '镜头左移', truck_r: '镜头右移', handheld: '手持拍摄', slide_reveal: '滑动揭示',
  foreground_pass: '前景掠过', fly_through: '穿越物体', whip_pan: '甩摇', crash_zoom: '急推',
  rack_focus: '焦点转移',
  follow_pan: '跟随摇摄', follow: '跟随', lead: '引导', side_follow: '侧面跟随',
  orbit: '环绕', orbit_half: '环绕180°', orbit_full: '环绕360°',
  crane_up: '上升', crane_down: '下降', rise_out: '提升拍摄', spiral_up: '螺旋提升',
  spiral_down: '螺旋下降', aerial: '航拍', fpv: '穿越机运动', dive: '俯冲下降',
  custom: '自由曲线',
};
export const MOVE_PRESETS = [
  { id: 'static', group: 'basic', base: 'static', subject: false },
  { id: 'pan_l', group: 'basic', base: 'pan', subject: false },
  { id: 'pan_r', group: 'basic', base: 'pan', subject: false },
  { id: 'tilt_u', group: 'basic', base: 'tilt', subject: false },
  { id: 'tilt_d', group: 'basic', base: 'tilt', subject: false },
  { id: 'dolly_in', group: 'basic', base: 'push', subject: false },
  { id: 'dolly_out', group: 'basic', base: 'pull', subject: false },
  { id: 'zoom_in', group: 'basic', base: 'push', subject: false },
  { id: 'zoom_out', group: 'basic', base: 'pull', subject: false },
  { id: 'truck_l', group: 'basic', base: 'track', subject: false },
  { id: 'truck_r', group: 'basic', base: 'track', subject: false },
  { id: 'handheld', group: 'basic', base: 'pan', subject: false },
  { id: 'slide_reveal', group: 'basic', base: 'track', subject: false },
  { id: 'foreground_pass', group: 'basic', base: 'track', subject: true },
  { id: 'fly_through', group: 'basic', base: 'push', subject: false },
  { id: 'whip_pan', group: 'basic', base: 'pan', subject: false },
  { id: 'crash_zoom', group: 'basic', base: 'push', subject: false },
  { id: 'rack_focus', group: 'basic', base: 'focus', subject: true },
  { id: 'follow_pan', group: 'follow', base: 'pan', subject: true },
  { id: 'follow', group: 'follow', base: 'track', subject: true },
  { id: 'lead', group: 'follow', base: 'track', subject: true },
  { id: 'side_follow', group: 'follow', base: 'track', subject: true },
  { id: 'orbit', group: 'follow', base: 'orbit', subject: true },
  { id: 'orbit_half', group: 'follow', base: 'orbit', subject: true },
  { id: 'orbit_full', group: 'follow', base: 'orbit', subject: true },
  { id: 'crane_up', group: 'space', base: 'crane', subject: false },
  { id: 'crane_down', group: 'space', base: 'crane', subject: false },
  { id: 'rise_out', group: 'space', base: 'crane', subject: false },
  { id: 'spiral_up', group: 'space', base: 'orbit', subject: false },
  { id: 'spiral_down', group: 'space', base: 'orbit', subject: false },
  { id: 'aerial', group: 'space', base: 'track', subject: false },
  { id: 'fpv', group: 'space', base: 'push', subject: true },
  { id: 'dive', group: 'space', base: 'crane', subject: true },
  { id: 'custom', group: 'space', base: 'custom', subject: false },
];
export const MOVE_KINDS = MOVE_PRESETS.map(m => m.id);

// ── 机位预设（10 种）──
export const CAMERA_PRESETS = ['current', 'front_medium', 'front_close', 'side_close', 'over_left', 'over_right', 'high_45', 'low_angle', 'bird', 'dutch'];

// ── 道具预设 ──
export const PROP_GROUPS = ['basic', 'furniture', 'architecture', 'story', 'weapons'];
// 中文显示名：只用于 UI，p.name 仍是英文键（glb 文件名 / geometry_key / schema 校验都依赖它）
export const PROP_GROUP_LABELS = {
  basic: '基础几何', furniture: '家具', architecture: '建筑结构', story: '剧情道具', weapons: '武器',
};
export const PROP_LABELS = {
  cube: '立方体', cylinder: '圆柱', cone: '圆锥', sphere: '球体', capsule: '胶囊体',
  torus: '圆环', tube: '管道', plane: '平面',
  table: '桌子', chair: '椅子', bench: '长椅', bed: '床', counter: '柜台', sofa: '沙发',
  coffee_table: '茶几', television: '电视', floor_lamp: '落地灯', suitcase: '行李箱',
  monitor: '显示器', open_shelf: '置物架', filing_cabinet: '文件柜', whiteboard: '白板',
  booth_seat: '卡座', wardrobe: '衣柜', refrigerator: '冰箱', dining_table: '餐桌',
  conference_table: '会议桌', school_desk: '课桌',
  wall: '墙', column: '立柱', platform: '平台', stairs: '楼梯', doorframe: '门框',
  office_partition: '办公隔断', folding_screen: '屏风', window_frame_sill: '窗框窗台',
  door_leaf: '门扇', railing: '栏杆', trash_bin: '垃圾桶', road_barrier: '路障',
  service_trolley: '服务推车', wheelchair: '轮椅', iv_stand: '输液架', hospital_bed: '病床',
  storage_chest: '储物箱', wooden_rack: '木架', lantern: '灯笼', candlestick: '烛台',
  phone: '手机', cup: '杯子', documents: '文件', book: '书', keys: '钥匙',
  single_bed: '单人床', double_bed: '双人床',
  dagger: '匕首', sword: '剑', saber: '军刀', spear: '长矛', staff: '法杖', axe: '斧头',
  hammer: '锤子', shield: '盾牌', bow: '弓', pistol: '手枪', rifle: '步枪',
};
export const PROP_PRESETS = [
  { name: 'cube', group: 'basic', size: [1,1,1], minimum: [-0.5,0,-0.5] },
  { name: 'cylinder', group: 'basic', size: [1,1,1], minimum: [-0.5,0,-0.5] },
  { name: 'cone', group: 'basic', size: [1,1,1], minimum: [-0.5,0,-0.5] },
  { name: 'sphere', group: 'basic', size: [1,1,1], minimum: [-0.5,0,-0.5] },
  { name: 'capsule', group: 'basic', size: [0.5,1.8,0.5], minimum: [-0.25,0,-0.25] },
  { name: 'torus', group: 'basic', size: [1,0.2,1], minimum: [-0.5,0,-0.5] },
  { name: 'tube', group: 'basic', size: [1,1,1], minimum: [-0.5,0,-0.5] },
  { name: 'plane', group: 'basic', size: [2,0,2], minimum: [-1,0,-1], origin: 'plane_center' },
  { name: 'table', group: 'furniture', size: [1.6,0.75,0.9], minimum: [-0.8,0,-0.45], support: [0.75] },
  { name: 'chair', group: 'furniture', size: [0.45,0.9,0.5], minimum: [-0.225,0,-0.25], support: [0.45] },
  { name: 'bench', group: 'furniture', size: [1.5,0.45,0.4], minimum: [-0.75,0,-0.2], support: [0.45] },
  { name: 'bed', group: 'furniture', size: [1.8,0.5,2.1], minimum: [-0.9,0,-1.05], support: [0.5] },
  { name: 'counter', group: 'furniture', size: [2,1,0.6], minimum: [-1,0,-0.3], support: [1] },
  { name: 'sofa', group: 'furniture', size: [1.8,0.85,0.85], minimum: [-0.9,0,-0.425], support: [0.45] },
  { name: 'coffee_table', group: 'furniture', size: [1.1,0.42,0.6], minimum: [-0.55,0,-0.3], support: [0.42] },
  { name: 'television', group: 'furniture', size: [1.1,0.75,0.25], minimum: [-0.55,0,-0.125] },
  { name: 'floor_lamp', group: 'furniture', size: [0.45,1.65,0.45], minimum: [-0.225,0,-0.225] },
  { name: 'suitcase', group: 'furniture', size: [0.45,0.68,0.28], minimum: [-0.225,0,-0.14] },
  { name: 'monitor', group: 'furniture', size: [0.55,0.45,0.22], minimum: [-0.275,0,-0.11] },
  { name: 'open_shelf', group: 'furniture', size: [0.9,1.8,0.35], minimum: [-0.45,0,-0.175], support: [0.05,0.485,0.925,1.365,1.8] },
  { name: 'filing_cabinet', group: 'furniture', size: [0.8,1.2,0.45], minimum: [-0.4,0,-0.225], support: [1.2] },
  { name: 'whiteboard', group: 'furniture', size: [1.2,1.8,0.55], minimum: [-0.6,0,-0.275] },
  { name: 'booth_seat', group: 'furniture', size: [1.5,1.05,0.65], minimum: [-0.75,0,-0.325], support: [0.45] },
  { name: 'wardrobe', group: 'furniture', size: [1.2,2,0.6], minimum: [-0.6,0,-0.3], support: [2] },
  { name: 'refrigerator', group: 'furniture', size: [0.7,1.75,0.7], minimum: [-0.35,0,-0.35], support: [1.75] },
  { name: 'dining_table', group: 'furniture', size: [1.4,0.75,0.8], minimum: [-0.7,0,-0.4], support: [0.75] },
  { name: 'conference_table', group: 'furniture', size: [3,0.75,1.2], minimum: [-1.5,0,-0.6], support: [0.75] },
  { name: 'school_desk', group: 'furniture', size: [0.65,0.75,0.45], minimum: [-0.325,0,-0.225], support: [0.5375,0.75] },
  { name: 'wall', group: 'architecture', size: [3,2.8,0.15], minimum: [-1.5,0,-0.075] },
  { name: 'column', group: 'architecture', size: [0.4,3,0.4], minimum: [-0.2,0,-0.2] },
  { name: 'platform', group: 'architecture', size: [2,0.4,2], minimum: [-1,0,-1], support: [0.4] },
  { name: 'stairs', group: 'architecture', size: [1.2,0.6,0.9], minimum: [-0.6,0,-0.45], support: [0.2,0.4,0.6] },
  { name: 'doorframe', group: 'architecture', size: [1.2,2.2,0.1], minimum: [-0.6,0,-0.05] },
  { name: 'office_partition', group: 'architecture', size: [1.6,1.5,0.4], minimum: [-0.8,0,-0.2] },
  { name: 'folding_screen', group: 'architecture', size: [1.8,1.8,0.5], minimum: [-0.9,0,-0.25] },
  { name: 'window_frame_sill', group: 'architecture', size: [1.5,1.4,0.3], minimum: [-0.75,0,-0.15] },
  { name: 'door_leaf', group: 'architecture', size: [0.9,2.1,0.1], minimum: [-0.45,0,-0.05] },
  { name: 'railing', group: 'architecture', size: [2,1.1,0.16], minimum: [-1,0,-0.08] },
  { name: 'trash_bin', group: 'architecture', size: [0.45,0.65,0.45], minimum: [-0.225,0,-0.225] },
  { name: 'road_barrier', group: 'architecture', size: [2,1,0.5], minimum: [-1,0,-0.25] },
  { name: 'service_trolley', group: 'story', size: [0.7,0.97,0.49], minimum: [-0.35,0,-0.245], support: [0.85] },
  { name: 'wheelchair', group: 'story', size: [0.635,0.935,0.985], minimum: [-0.3175,0,-0.4925], support: [0.48] },
  { name: 'iv_stand', group: 'story', size: [0.513435,1.875,0.583571], minimum: [-0.2567175,0,-0.2917855] },
  { name: 'hospital_bed', group: 'story', size: [1.036,0.925,2.1], minimum: [-0.518,0,-1.05], support: [0.65] },
  { name: 'storage_chest', group: 'story', size: [0.948,0.515,0.5425], minimum: [-0.474,0,-0.27125] },
  { name: 'wooden_rack', group: 'story', size: [1,1.7,0.5], minimum: [-0.5,0,-0.25], support: [1.6] },
  { name: 'lantern', group: 'story', size: [0.36,0.632,0.36], minimum: [-0.18,0,-0.18] },
  { name: 'candlestick', group: 'story', size: [0.26,0.535,0.26], minimum: [-0.13,0,-0.13] },
  { name: 'phone', group: 'story', size: [0.075,0.0108,0.155], minimum: [-0.0375,0,-0.0775] },
  { name: 'cup', group: 'story', size: [0.134,0.1,0.09], minimum: [-0.067,0,-0.045] },
  { name: 'documents', group: 'story', size: [0.218,0.01,0.305], minimum: [-0.109,0,-0.1525] },
  { name: 'book', group: 'story', size: [0.16,0.033,0.24], minimum: [-0.08,0,-0.12] },
  { name: 'keys', group: 'story', size: [0.07,0.009,0.1305], minimum: [-0.035,0,-0.06525] },
  { name: 'single_bed', group: 'story', size: [1,0.925,2.1], minimum: [-0.5,0,-1.05], support: [0.5] },
  { name: 'double_bed', group: 'story', size: [1.8,0.925,2.1], minimum: [-0.9,0,-1.05], support: [0.5] },
  { name: 'dagger', group: 'weapons', size: [0.15,0.45,0.045], minimum: [-0.075,-0.085,-0.0225], origin: 'grip_center' },
  { name: 'sword', group: 'weapons', size: [0.24,1.03,0.048], minimum: [-0.12,-0.125,-0.024], origin: 'grip_center' },
  { name: 'saber', group: 'weapons', size: [0.31,1.07,0.05], minimum: [-0.09,-0.1,-0.025], origin: 'grip_center' },
  { name: 'spear', group: 'weapons', size: [0.17,2.26,0.044], minimum: [-0.085,-0.9,-0.022], origin: 'grip_center' },
  { name: 'staff', group: 'weapons', size: [0.05,1.8,0.05], minimum: [-0.025,-0.9,-0.025], origin: 'grip_center' },
  { name: 'axe', group: 'weapons', size: [0.44,0.99,0.09], minimum: [-0.14,-0.18,-0.045], origin: 'grip_center' },
  { name: 'hammer', group: 'weapons', size: [0.34,0.78,0.16], minimum: [-0.17,-0.16,-0.08], origin: 'grip_center' },
  { name: 'shield', group: 'weapons', size: [0.68,0.9,0.12], minimum: [-0.34,-0.48,-0.022], origin: 'grip_center' },
  { name: 'bow', group: 'weapons', size: [0.05,1.57,0.185], minimum: [-0.025,-0.787,-0.034], origin: 'grip_center' },
  { name: 'pistol', group: 'weapons', size: [0.055,0.27,0.38], minimum: [-0.0275,-0.09,-0.0725], origin: 'grip_center' },
  { name: 'rifle', group: 'weapons', size: [0.075,0.3,0.89], minimum: [-0.0375,-0.0775,-0.352], origin: 'grip_center' },
];
export const PROP_GEOMETRIES = PROP_PRESETS.map(p => `prop.${p.name}.v1`);
export const PROP_ASSET_MAP = Object.fromEntries(
  PROP_PRESETS.map(p => [`prop.${p.name}.v1`, `/director-assets/props/${p.name}.glb`])
);

// ── 姿态预设（22 种）──
// neutral 必须含全部 26 参数为 0：rig.applyPoseToBones 用 {...neutral, ...params} 取基线，
// 若 neutral 为空，预设未写的参数会是 undefined → NaN 四元数 → 骨骼变换失效（预设动作点了没反应）。
// 基准站姿：双臂自然下垂（rig 静止姿态是 T 字平举，abduct=-75 把手臂落到体侧；0 才是 T 字平举）
const NEUTRAL_POSE = { ...Object.fromEntries(POSE_PARAMETERS.map(([name]) => [name, 0])), left_shoulder_abduct: -75, right_shoulder_abduct: -75 };
export const ACTOR_POSES = {
  neutral: NEUTRAL_POSE,
  t_pose: { left_shoulder_abduct: 0, right_shoulder_abduct: 0 },
  walk: { left_shoulder_raise: -20, right_shoulder_raise: 20, left_elbow_bend: 15, right_elbow_bend: 15, left_hip_raise: 18, right_hip_raise: -18 },
  run: { left_shoulder_raise: -40, right_shoulder_raise: 40, left_elbow_bend: 80, right_elbow_bend: 80, left_hip_raise: 37, right_hip_raise: -32, right_knee_bend: 46, torso_pitch: 9 },
  // 坐/蹲/跪：大腿水平朝前 → hip_raise 与 knee_bend 均取负（正值会把大腿向后甩、小腿朝天）；
  // root_offset_y 把臀部落到地面高度（否则人物悬空）。数值经 probe-pose.mjs 世界坐标验证。
  sit: { left_hip_raise: -77.35, right_hip_raise: -77.35, left_knee_bend: -77.35, right_knee_bend: -77.35, root_offset_y: -42 },
  squat: { left_shoulder_raise: 60, right_shoulder_raise: 60, left_elbow_bend: 25, right_elbow_bend: 25, torso_pitch: 20, left_hip_raise: -97.4, right_hip_raise: -97.4, left_knee_bend: -97.4, right_knee_bend: -97.4, root_offset_y: -42 },
  kneel: { left_hip_raise: -83.08, left_knee_bend: -83.08, right_hip_raise: -2.86, right_knee_bend: -95, root_offset_y: -42 },
  kneel_both: { left_knee_bend: -100, right_knee_bend: -100, root_offset_y: -33 },
  hands_hips: { left_shoulder_abduct: -55, left_shoulder_raise: 10, left_shoulder_twist: 90, left_elbow_bend: 60, right_shoulder_abduct: -55, right_shoulder_raise: 10, right_shoulder_twist: 90, right_elbow_bend: 60 },
  lean: { body_roll: 10, torso_roll: -7, head_roll: -5 },
  bow: { torso_pitch: 49, head_pitch: -9 },
  think: { right_shoulder_abduct: -80, right_shoulder_raise: 50, right_shoulder_twist: 45, right_elbow_bend: 120, left_shoulder_raise: 10, left_elbow_bend: 90, head_pitch: 9 },
  fight: { left_shoulder_abduct: -80, left_shoulder_raise: 40, left_shoulder_twist: 30, left_elbow_bend: 90, right_shoulder_abduct: -80, right_shoulder_raise: 40, right_shoulder_twist: 30, right_elbow_bend: 90, torso_yaw: 12, left_hip_raise: 17, right_hip_raise: -14, left_knee_bend: 17, right_knee_bend: 17 },
  kick: { left_shoulder_abduct: -55, right_shoulder_abduct: -55, right_hip_raise: -63, right_knee_bend: 20 },
  throw: { left_shoulder_abduct: -90, left_shoulder_raise: 90, left_shoulder_twist: 75, left_elbow_bend: 10, right_shoulder_abduct: 50, right_shoulder_raise: 120, right_elbow_bend: 120, torso_yaw: -23, left_hip_raise: 23, right_hip_raise: -17 },
  push: { left_shoulder_abduct: -90, left_shoulder_raise: 70, left_shoulder_twist: 15, left_elbow_bend: 20, right_shoulder_abduct: -90, right_shoulder_raise: 70, right_shoulder_twist: 15, right_elbow_bend: 20, torso_pitch: 9, left_hip_raise: 23, right_hip_raise: -17 },
  wave: { right_shoulder_abduct: 60, right_shoulder_raise: -10, right_shoulder_twist: -90, right_elbow_bend: 30 },
  point: { right_shoulder_abduct: -100, right_shoulder_raise: 90, right_shoulder_twist: -90, right_elbow_bend: 10 },
  raise_hand: { right_shoulder_abduct: 90, right_shoulder_twist: -45 },
  cheer: { left_shoulder_abduct: 80, left_elbow_bend: 10, left_shoulder_twist: -30, right_shoulder_abduct: 80, right_elbow_bend: 10, right_shoulder_twist: -30, head_pitch: -12 },
  arms_crossed: { left_shoulder_abduct: -90, left_shoulder_raise: 50, left_shoulder_twist: 90, left_elbow_bend: 80, right_shoulder_abduct: -100, right_shoulder_raise: 50, right_shoulder_twist: 75, right_elbow_bend: 60 },
  phone: { right_shoulder_abduct: -60, right_shoulder_raise: 70, right_shoulder_twist: 30, right_elbow_bend: 140 },
};
export const POSE_PRESET_IDS = Object.keys(ACTOR_POSES);

// ── 运镜通道 ──
export function moveChannels(kind, mode) {
  const direction = mode === 'free' ? 'rotation' : 'camera_target';
  switch (kind) {
    case 'rack_focus': return new Set(['focus_distance_m', 'aperture_fstop']);
    case 'zoom_in': case 'zoom_out': case 'crash_zoom': return new Set(['focal_length_mm']);
    case 'pan_l': case 'pan_r': case 'tilt_u': case 'tilt_d': case 'follow_pan': case 'whip_pan': return new Set([direction]);
    case 'static': return new Set(['position', direction, 'focal_length_mm', 'focus_distance_m', 'aperture_fstop', ...(mode === 'look_at' ? ['roll'] : [])]);
    case 'custom': return new Set(['position', direction, 'camera_target_keys']);
    default: return new Set(['position', direction]);
  }
}

// ── 相机参数范围 ──
export const CAMERA_OPTICS_RANGES = {
  sensor_height_mm: [1, 100],
  near: [0.001, 10],
  far: [0.01, 10000],
};
export const OBJECT_POSITION_LIMIT = 50;
export const CAMERA_POSITION_LIMIT = 100;
