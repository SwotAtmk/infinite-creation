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

  // 躯干链：body 作用于 spine，body+torso 作用于 chest，body+torso+head 作用于 neck
  rotate(find('spine_01'), p.body_pitch, p.body_yaw, p.body_roll);
  rotate(find('spine_02'), p.body_pitch + p.torso_pitch, p.body_yaw + p.torso_yaw, p.body_roll + p.torso_roll);
  rotate(find('neck_01'), p.body_pitch + p.torso_pitch + p.head_pitch,
    p.body_yaw + p.torso_yaw + p.head_yaw, p.body_roll + p.torso_roll + p.head_roll);
  rotate(find('Head'), p.body_pitch + p.torso_pitch + p.head_pitch,
    p.body_yaw + p.torso_yaw + p.head_yaw, p.body_roll + p.torso_roll + p.head_roll);

  // 左右臂：raise→X、abduct→Y（左右符号相反）、twist→Z；肘/腕弯曲→X
  for (const side of ['l', 'r']) {
    const sgn = side === 'l' ? -1 : 1;
    const raise = p[`${side === 'l' ? 'left' : 'right'}_shoulder_raise`];
    const abduct = p[`${side === 'l' ? 'left' : 'right'}_shoulder_abduct`];
    const twist = p[`${side === 'l' ? 'left' : 'right'}_shoulder_twist`];
    const elbow = p[`${side === 'l' ? 'left' : 'right'}_elbow_bend`];
    rotate(find(`clavicle_${side}`), raise, sgn * abduct, twist);
    rotate(find(`upperarm_${side}`), raise, sgn * abduct, twist);
    rotate(find(`lowerarm_${side}`), elbow, 0, 0);
    rotate(find(`hand_${side}`), elbow * 0.3, 0, 0);
  }

  // 左右腿：hip raise→X、abduct→Y、twist→Z；膝盖弯曲→X
  for (const side of ['l', 'r']) {
    const sgn = side === 'l' ? -1 : 1;
    const raise = p[`${side === 'l' ? 'left' : 'right'}_hip_raise`];
    const abduct = p[`${side === 'l' ? 'left' : 'right'}_hip_abduct`];
    const twist = p[`${side === 'l' ? 'left' : 'right'}_hip_twist`];
    const knee = p[`${side === 'l' ? 'left' : 'right'}_knee_bend`];
    rotate(find(`thigh_${side}`), raise, sgn * abduct, twist);
    rotate(find(`calf_${side}`), knee, 0, 0);
    rotate(find(`foot_${side}`), knee * 0.3, 0, 0);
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
export function applyContactAlignment(bones, rigKey) {
  const world = computeWorldTransforms(bones, ACTOR_RIG_NODES[rigKey]);
  let minY = Infinity;
  for (const name of ['foot_l', 'foot_r', 'ball_l', 'ball_r']) {
    const w = world.get(name);
    if (w && w.position[1] < minY) minY = w.position[1];
  }
  if (minY === Infinity) return;
  const root = bones.find(b => b.name === 'root');
  if (root) root.position[1] -= minY;
}
