// lib/director/actors.js
// 角色管理：加载 GLB、绑定骨骼、应用姿态、贴地
import * as THREE from 'three';
import { buildPoseBones, applyContactAlignment } from './rig.js';
import { ACTOR_RIG_NODES } from './rig_data.js';
import { loadActorModel, setObjectTransform, getBoneByName } from './models.js';
import { ACTOR_GEOMETRIES, RIG_BONE_NAMES, ACTOR_POSES } from './constants.js';

export class ActorManager {
  constructor(scene) {
    this.scene = scene;
    this.actors = new Map();
  }

  async add(actorDef) {
    const model = await loadActorModel(this.scene, actorDef.geometry_key);
    model.name = actorDef.id;
    setObjectTransform(model, { position: actorDef.position, rotation: actorDef.rotation, scale: actorDef.scale });
    // 纯色皮肤：glb 无材质/贴图，统一替换为单一纯色 MeshStandardMaterial。
    // 旧实现逐 mesh clone+改色，多材质/共享材质时会出现蓝橙混杂；单一材质保证全身纯色且响应场景光照。
    const color = actorDef.color || '#bdbdbd';
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.0 });
    model.traverse(o => {
      if (o.isMesh) {
        o.material = mat;
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    model.visible = actorDef.visible !== false;
    this.scene.addObject(model, actorDef.id);
    // 全景模式下给角色脚底挂柔和接触阴影，让人物"踩实"在场景地面上（白模模式自动隐藏）
    this.scene.attachContactShadow?.(model, { width: 1.05, depth: 0.85 });
    const actor = {
      def: actorDef,
      model,
      rig: ACTOR_RIG_NODES[actorDef.geometry_key],
      bones: buildPoseBones(actorDef.geometry_key, actorDef.pose || {}),
    };
    this.actors.set(actorDef.id, actor);
    actor.material = mat;
    this.applyPose(actorDef.id, actorDef.pose || {});
    return actor;
  }

  applyPose(id, poseParams) {
    const actor = this.actors.get(id);
    if (!actor) return;
    // 记录姿态参数到 def，供保存工程时持久化（此前保存写死 pose:{}，改完一刷新就丢）
    actor.def.pose = poseParams || {};
    const bones = buildPoseBones(actor.def.geometry_key, poseParams);
    actor.bones = bones;
    applyContactAlignment(bones, actor.def.geometry_key);
    // 将骨骼变换应用到 GLB 骨骼节点
    for (const bone of bones) {
      const node = getBoneByName(actor.model, bone.name);
      if (node) {
        node.position.fromArray(bone.position);
        node.quaternion.fromArray(bone.rotation);
        node.scale.fromArray(bone.scale);
      }
    }
    actor.model.updateMatrixWorld(true);
  }

  applyPreset(id, presetName) {
    const actor = this.actors.get(id);
    if (!actor) return;
    const preset = ACTOR_POSES[presetName];
    if (!preset) return;
    this.applyPose(id, preset);
  }

  setPosition(id, position) {
    const actor = this.actors.get(id);
    if (actor) actor.model.position.fromArray(position);
  }

  setRotation(id, quat) {
    const actor = this.actors.get(id);
    if (actor) actor.model.quaternion.fromArray(quat);
  }

  setScale(id, scale) {
    const actor = this.actors.get(id);
    if (actor) actor.model.scale.fromArray(scale);
  }

  setVisible(id, visible) {
    const actor = this.actors.get(id);
    if (actor) actor.model.visible = visible;
  }

  setColor(id, color) {
    const actor = this.actors.get(id);
    if (actor?.material) actor.material.color.set(color);
  }

  remove(id) {
    this.scene.removeObject(id);
    this.actors.delete(id);
  }

  get(id) { return this.actors.get(id); }
  all() { return [...this.actors.values()]; }
}
