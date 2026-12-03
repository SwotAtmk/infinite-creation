// lib/director/rig.js
// 姿态参数 → 骨骼局部变换采样（镜像 rig.dart）
import { ACTOR_RIG_NODES } from './rig_data.js';
import { RIG_BONE_NAMES, ACTOR_POSES, DEG2RAD } from './constants.js';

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

// 将姿态参数应用到骨骼表（就地修改）
export function applyPoseToBones(bones, rigKey, params) {
  const p = { ...ACTOR_POSES.neutral, ...params };
  const deg = DEG2RAD;
  const q = (x, y, z) => eulerDegToQuat([x * deg, y * deg, z * deg]);

  // 躯干链
  const spine = bones.find(b => b.name === 'spine_01');
  const chest = bones.find(b => b.name === 'spine_02');
  const neck = bones.find(b => b.name === 'neck_01');
  if (spine) spine.rotation = q(p.body_pitch, p.body_yaw, p.body_roll);
  if (chest) {
    const bq = eulerDegToQuat([p.body_pitch * deg, p.body_yaw * deg, p.body_roll * deg]);
    const tq = eulerDegToQuat([p.torso_pitch * deg, p.torso_yaw * deg, p.torso_roll * deg]);
    chest.rotation = multiplyQuat(bq, tq);
  }
  if (neck) {
    const bq = eulerDegToQuat([p.body_pitch * deg, p.body_yaw * deg, p.body_roll * deg]);
    const tq = eulerDegToQuat([p.torso_pitch * deg, p.torso_yaw * deg, p.torso_roll * deg]);
    const nq = eulerDegToQuat([p.head_pitch * deg, p.head_yaw * deg, p.head_roll * deg]);
    neck.rotation = multiplyQuat(multiplyQuat(bq, tq), nq);
  }

  // 左臂
  const lShoulder = bones.find(b => b.name === 'clavicle_l');
  const lUpperArm = bones.find(b => b.name === 'upperarm_l');
  const lLowerArm = bones.find(b => b.name === 'lowerarm_l');
  if (lShoulder) {
    const rq = eulerDegToQuat([0, 0, 90]);
    const aq = eulerDegToQuat([p.left_shoulder_raise * deg, 0, 0]);
    const bq = eulerDegToQuat([0, -p.left_shoulder_abduct * deg, 0]);
    const tq = eulerDegToQuat([0, 0, p.left_shoulder_twist * deg]);
    lShoulder.rotation = multiplyQuat(multiplyQuat(multiplyQuat(rq, aq), bq), tq);
  }
  if (lUpperArm) {
    const rq = eulerDegToQuat([0, 0, 90]);
    const aq = eulerDegToQuat([p.left_shoulder_raise * deg, 0, 0]);
    const bq = eulerDegToQuat([0, -p.left_shoulder_abduct * deg, 0]);
    const tq = eulerDegToQuat([0, 0, p.left_shoulder_twist * deg]);
    lUpperArm.rotation = multiplyQuat(multiplyQuat(multiplyQuat(rq, aq), bq), tq);
  }
  if (lLowerArm) lLowerArm.rotation = eulerDegToQuat([p.left_elbow_bend * deg, 0, 0]);

  // 右臂
  const rShoulder = bones.find(b => b.name === 'clavicle_r');
  const rUpperArm = bones.find(b => b.name === 'upperarm_r');
  const rLowerArm = bones.find(b => b.name === 'lowerarm_r');
  if (rShoulder) {
    const rq = eulerDegToQuat([0, 0, 90]);
    const aq = eulerDegToQuat([p.right_shoulder_raise * deg, 0, 0]);
    const bq = eulerDegToQuat([0, p.right_shoulder_abduct * deg, 0]);
    const tq = eulerDegToQuat([0, 0, p.right_shoulder_twist * deg]);
    rShoulder.rotation = multiplyQuat(multiplyQuat(multiplyQuat(rq, aq), bq), tq);
  }
  if (rUpperArm) {
    const rq = eulerDegToQuat([0, 0, 90]);
    const aq = eulerDegToQuat([p.right_shoulder_raise * deg, 0, 0]);
    const bq = eulerDegToQuat([0, p.right_shoulder_abduct * deg, 0]);
    const tq = eulerDegToQuat([0, 0, p.right_shoulder_twist * deg]);
    rUpperArm.rotation = multiplyQuat(multiplyQuat(multiplyQuat(rq, aq), bq), tq);
  }
  if (rLowerArm) rLowerArm.rotation = eulerDegToQuat([p.right_elbow_bend * deg, 0, 0]);

  // 左腿
  const lThigh = bones.find(b => b.name === 'thigh_l');
  const lCalf = bones.find(b => b.name === 'calf_l');
  if (lThigh) {
    const rq = eulerDegToQuat([0, 0, 90]);
    const aq = eulerDegToQuat([p.left_hip_raise * deg, 0, 0]);
    const bq = eulerDegToQuat([0, p.left_hip_abduct * deg, 0]);
    const tq = eulerDegToQuat([0, 0, p.left_hip_twist * deg]);
    lThigh.rotation = multiplyQuat(multiplyQuat(multiplyQuat(rq, aq), bq), tq);
  }
  if (lCalf) lCalf.rotation = eulerDegToQuat([p.left_knee_bend * deg, 0, 0]);

  // 右腿
  const rThigh = bones.find(b => b.name === 'thigh_r');
  const rCalf = bones.find(b => b.name === 'calf_r');
  if (rThigh) {
    const rq = eulerDegToQuat([0, 0, 90]);
    const aq = eulerDegToQuat([p.right_hip_raise * deg, 0, 0]);
    const bq = eulerDegToQuat([0, p.right_hip_abduct * deg, 0]);
    const tq = eulerDegToQuat([0, 0, p.right_hip_twist * deg]);
    rThigh.rotation = multiplyQuat(multiplyQuat(multiplyQuat(rq, aq), bq), tq);
  }
  if (rCalf) rCalf.rotation = eulerDegToQuat([p.right_knee_bend * deg, 0, 0]);

  // root_offset_y
  const rootBone = bones.find(b => b.name === 'root');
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
