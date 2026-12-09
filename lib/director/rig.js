// lib/director/rig.js
// 姿态参数 → 骨骼局部变换采样（镜像 rig.dart）
import { ACTOR_RIG_NODES } from './rig_data.js';
import { RIG_BONE_NAMES, ACTOR_POSES, POSE_PARAMETERS } from './constants.js';

const ZERO3 = [0, 0, 0];

// 四元数 → XYZ Euler（度）
function quatToEulerDegrees(q) {
  const [x, y, z, w] = q;
  const sx = 2 * (w * x - y * z), cx = 1 - 2 * (x * x + y * y);
  const sy = 2 * (w * y + x * z), cy = 1 - 2 * (y * y + z * z);
  const sz = 2 * (w * z - x * y), cz = 1 - 2 * (z * z + x * x);
  const ex = Math.atan2(sx, cx) * 180 / Math.PI;
  const ey = Math.asin(Math.max(-1, Math.min(1, sy))) * 180 / Math.PI;
  const ez = Math.atan2(sz, cz) * 180 / Math.PI;
  return [ex, ey, ez];
}

function eulerDegToQuat(deg) {
  const [rx, ry, rz] = deg.map(d => d * Math.PI / 180);
  const cx = Math.cos(rx / 2), sx = Math.sin(rx / 2);
  const cy = Math.cos(ry / 2), sy = Math.sin(ry / 2);
  const cz = Math.cos(rz / 2), sz = Math.sin(rz / 2);
  return [
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
}

// 从 rig 节点表构建骨骼链
function buildBoneChains(rigNodes) {
  const children = new Map();
  let root = null;
  for (const [name, node] of Object.entries(rigNodes)) {
    if (!node.parent) { root = name; continue; }
    if (!children.has(node.parent)) children.set(node.parent, []);
    children.get(node.parent).push(name);
  }
  return { children, root };
}

// 构建姿态骨骼表：每个骨骼的局部 position/rotation/scale
export function buildPoseBones(rigKey, poseParams) {
  const rigNodes = ACTOR_RIG_NODES[rigKey];
  if (!rigNodes) return [];
  const { children, root } = buildBoneChains(rigNodes);
  const ordered = [];
  const stack = [root];
  while (stack.length) {
    const name = stack.pop();
    ordered.push(name);
    const kids = children.get(name);
    if (kids) for (const k of kids) stack.push(k);
  }
  const out = ordered.map(name => {
    const node = rigNodes[name];
    return { name, parent: node.parent, position: [...node.position], rotation: [...node.rotation], scale: [...node.scale] };
  });
  applyPoseToBones(out, rigKey, poseParams);
  return out;
}

// 将姿态参数应用到骨骼表（就地修改）。
// 关键：姿态参数是「相对骨骼静止姿态的欧拉角偏移」，不是绝对旋转。
// 旧版用统一 rq=rotZ(90°) 覆盖静止旋转，导致 neutral 都不等于模型自然站姿 → 全部预设错位。
export function applyPoseToBones(bones, rigKey, params) {
  const zeros = Object.fromEntries(POSE_PARAMETERS.map(([name]) => [name, 0]));
  const p = { ...zeros, ...ACTOR_POSES.neutral, ...params };
  const find = (name) => bones.find(b => b.name === name);
  // 在静止旋转上叠加偏移：偏移四元数左乘静止四元数（局部坐标系）。
  // 不用「四元数→欧拉→加偏移→四元数」的往返：欧拉多解/奇异会让 neutral(全0) 都偏离静止姿态。
  const rotate = (bone, dx = 0, dy = 0, dz = 0) => {
    if (!bone) return;
    if (!dx && !dy && !dz) return; // 零偏移：严格保留静止旋转
    const offset = eulerDegToQuat([dx, dy, dz]);
    bone.rotation = multiplyQuat(bone.rotation, offset);
  };

  // 躯干链：每级只加本级偏移（不累加——累加会让 body_pitch=45 在 Head 翻转 180°）
  // body=整体躯干倾斜、torso=胸段额外、head=颈部额外，逐级叠加到世界旋转
  rotate(find('spine_01'), p.body_pitch, p.body_yaw, p.body_roll);
  rotate(find('spine_02'), p.torso_pitch, p.torso_yaw, p.torso_roll);
  rotate(find('neck_01'), p.head_pitch, p.head_yaw, p.head_roll);
  rotate(find('Head'), p.head_pitch, p.head_yaw, p.head_roll);

  // 左右臂：模型 T-pose 手臂沿局部 X 轴（rig_data 静止旋转证实）。
  // 故：raise→Z（手臂上下举/侧举）、abduct→Y（手臂前后举）、twist→X（沿长度拧）；
  //     肘弯→Z（前臂上下弯）、腕补偿→Z 同轴 0.3 倍
  // raise / elbow 必须按 sgn 镜像：左右臂骨骼静止旋转互为镜像共轭，同符号偏移产生非镜像世界运动
  // （squat 对称参数却一高一低、walk 双手同向摆、arms_crossed 交叉不对称）。
  // 实证：raise 与 elbow 均 mirror=true 时 squat/arms_crossed 对称、walk 双手反向。
  for (const side of ['l', 'r']) {
    const sgn = side === 'l' ? -1 : 1;
    const raise = p[`${side === 'l' ? 'left' : 'right'}_shoulder_raise`];
    const abduct = p[`${side === 'l' ? 'left' : 'right'}_shoulder_abduct`];
    const twist = p[`${side === 'l' ? 'left' : 'right'}_shoulder_twist`];
    const elbow = p[`${side === 'l' ? 'left' : 'right'}_elbow_bend`];
    rotate(find(`clavicle_${side}`), twist, sgn * abduct, sgn * raise);
    rotate(find(`upperarm_${side}`), twist, sgn * abduct, sgn * raise);
    rotate(find(`lowerarm_${side}`), 0, 0, sgn * elbow);
    rotate(find(`hand_${side}`), 0, 0, sgn * elbow * 0.3);
  }

  // 左右腿：腿沿局部 Y 轴朝下（标准方向）。
  // 故：raise→X（大腿前抬）、abduct→Z（腿外展）、twist→Y（沿长度拧）；
  //     膝弯→X 取负（小腿往后甩，不是往前）、踝补偿→X 同轴 0.3 倍
  for (const side of ['l', 'r']) {
    const sgn = side === 'l' ? -1 : 1;
    const raise = p[`${side === 'l' ? 'left' : 'right'}_hip_raise`];
    const abduct = p[`${side === 'l' ? 'left' : 'right'}_hip_abduct`];
    const twist = p[`${side === 'l' ? 'left' : 'right'}_hip_twist`];
    const knee = p[`${side === 'l' ? 'left' : 'right'}_knee_bend`];
    rotate(find(`thigh_${side}`), raise, twist, sgn * abduct);
    rotate(find(`calf_${side}`), -knee, 0, 0);
    rotate(find(`foot_${side}`), -knee * 0.3, 0, 0);
  }

  // root_offset_y 抬升根节点（米）
  const rootBone = find('root');
  if (rootBone) rootBone.position[1] += p.root_offset_y / 100;
}

function multiplyQuat(a, b) {
  return [
    a[0] * b[3] + a[3] * b[0] + a[1] * b[2] - a[2] * b[1],
    a[1] * b[3] + a[3] * b[1] + a[2] * b[0] - a[0] * b[2],
    a[2] * b[3] + a[3] * b[2] + a[0] * b[1] - a[1] * b[0],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

// 从骨骼表计算世界变换（用于贴地）
export function computeWorldTransforms(bones, rigNodes) {
  const byName = new Map(bones.map(b => [b.name, b]));
  const world = new Map();
  function resolve(name) {
    if (world.has(name)) return world.get(name);
    const bone = byName.get(name);
    if (!bone) return null;
    const node = rigNodes[name];
    const localPos = bone.position;
    const localRot = bone.rotation;
    const localScale = bone.scale;
    let parentWorld = null;
    if (node.parent) parentWorld = resolve(node.parent);
    const wp = parentWorld ? addVec(parentWorld.position, rotateVec(localPos, parentWorld.rotation, parentWorld.scale)) : [...localPos];
    const wr = parentWorld ? multiplyQuat(parentWorld.rotation, localRot) : [...localRot];
    const ws = parentWorld ? mulVec(parentWorld.scale, localScale) : [...localScale];
    const entry = { position: wp, rotation: wr, scale: ws };
    world.set(name, entry);
    return entry;
  }
  for (const name of Object.keys(rigNodes)) resolve(name);
  return world;
}

function rotateVec(v, q, s) {
  const [x, y, z] = v;
  const [qx, qy, qz, qw] = q;
  const t = [
    2 * (qy * z - qz * y),
    2 * (qz * x - qx * z),
    2 * (qx * y - qy * x),
  ];
  return [
    x + qw * t[0] + (qy * t[2] - qz * t[1]),
    y + qw * t[1] + (qz * t[0] - qx * t[2]),
    z + qw * t[2] + (qx * t[1] - qy * t[0]),
  ].map((c, i) => c * s[i]);
}

function addVec(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function mulVec(a, b) { return [a[0] * b[0], a[1] * b[1], a[2] * b[2]]; }

// 贴地标定：将接触骨骼最低点对齐到地面 Y=0
// 小腿一并参与：跪双膝（knee_bend 大）时膝盖低于脚，不纳入会让膝盖入地 3cm。
// 站立/行走/坐下时小腿 y≈0.4+，远高于地面，纳入不会误抬。
export function applyContactAlignment(bones, rigKey) {
  const world = computeWorldTransforms(bones, ACTOR_RIG_NODES[rigKey]);
  let minY = Infinity;
  for (const name of ['foot_l', 'foot_r', 'ball_l', 'ball_r', 'calf_l', 'calf_r']) {
    const w = world.get(name);
    if (w && w.position[1] < minY) minY = w.position[1];
  }
  if (minY === Infinity) return;
  const root = bones.find(b => b.name === 'root');
  if (root) root.position[1] -= minY;
}
