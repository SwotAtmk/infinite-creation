// lib/director/mounts.js
// 道具挂载：让道具「手持 / 背负 / 头顶」跟随角色骨骼。
// prop.mount = { actor_id, socket }，socket ∈ hand_r|hand_l|back|spine|head
// 每帧渲染前 syncAll()：把挂载道具的世界变换同步为骨骼世界变换 × 局部偏移，
// 角色移动 / 转身 / 摆姿态 / 沿行动路径走位时道具自动跟随。
import * as THREE from 'three';
import { getBoneByName } from './models.js';

// socket → GLB 骨骼名（与 constants.js RIG_BONE_NAMES 对齐）
const SOCKET_BONES = {
  hand_r: 'hand_r',   // 右手（武器/物品握把贴手）
  hand_l: 'hand_l',   // 左手
  back: 'spine_02',   // 后背（背包/披风类贴背）
  spine: 'spine_01',  // 脊柱中段（小幅背负）
  head: 'Head',       // 头顶（帽子/头盔类）
};

// socket → 骨骼局部偏移（米）：道具原点相对骨骼原点的偏移
const SOCKET_OFFSETS = {
  hand_r: [0, 0, -0.05],   // 手前方 5cm，握把贴掌心不穿手
  hand_l: [0, 0, -0.05],
  back: [0, 0.05, -0.22],  // 背部向后 22cm、上抬 5cm（背包贴背）
  spine: [0, 0.05, -0.12],
  head: [0, 0.16, 0],      // 头顶向上 16cm（帽子戴头上）
};

export const MOUNT_SOCKETS = Object.keys(SOCKET_BONES);
export const MOUNT_SOCKET_LABELS = {
  hand_r: '右手（手持）', hand_l: '左手（手持）',
  back: '后背（背负）', spine: '脊柱（背负）', head: '头顶（戴置）',
};

export class MountSync {
  // actorMgr / propMgr：DirectorPage 的 ActorManager / PropManager
  syncAll(actorMgr, propMgr) {
    if (!propMgr) return;
    for (const [id, prop] of propMgr.props || []) {
      const mount = prop.def.mount;
      if (!mount || !mount.actor_id || !mount.socket) continue;
      const actor = actorMgr?.get(mount.actor_id);
      if (!actor) continue; // 角色已删：挂载失效，道具留在原地（保存时 schema 会拦）
      const boneName = SOCKET_BONES[mount.socket];
      const bone = getBoneByName(actor.model, boneName);
      if (!bone) continue;
      // 骨骼世界变换（角色 transform + 当前姿态均已应用）
      actor.model.updateMatrixWorld(true);
      bone.updateMatrixWorld(true);
      // matrixWorld 是 Matrix4（无 .quaternion/.position 属性），须从矩阵提取世界旋转与平移
      const worldPos = new THREE.Vector3();
      bone.getWorldPosition(worldPos);
      const worldQuat = new THREE.Quaternion().setFromRotationMatrix(bone.matrixWorld);
      const offset = SOCKET_OFFSETS[mount.socket] || [0, 0, 0];
      // 局部偏移转世界：骨骼朝向旋转偏移向量
      const worldOffset = new THREE.Vector3(...offset).applyQuaternion(worldQuat);
      prop.model.position.copy(worldPos).add(worldOffset);
      prop.model.quaternion.copy(worldQuat);
    }
  }
}
