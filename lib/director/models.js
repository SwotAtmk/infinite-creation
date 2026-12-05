// lib/director/models.js
// 模型加载与创建：角色 GLB + 程序化道具
import * as THREE from 'three';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ASSET_MAP, PROP_ASSET_MAP, PROP_PRESETS } from './constants.js';

export async function loadActorModel(scene, geometryKey) {
  const url = ASSET_MAP[geometryKey];
  if (!url) throw new Error(`unknown actor geometry: ${geometryKey}`);
  const gltf = await scene.loadModel(url);
  // SkinnedMesh 必须用 SkeletonUtils.clone：普通 Object3D.clone 不会重绑 skeleton，
  // 导致改骨骼 quaternion 时蒙皮网格纹丝不动（预设动作点了没反应）。
  return cloneSkeleton(gltf.scene);
}

export async function loadPropModel(scene, geometryKey) {
  const url = PROP_ASSET_MAP[geometryKey];
  if (url) {
    const gltf = await scene.loadModel(url);
    return gltf.scene.clone();
  }
  // 程序化生成
  const preset = PROP_PRESETS.find(p => `prop.${p.name}.v1` === geometryKey);
  if (!preset) throw new Error(`unknown prop geometry: ${geometryKey}`);
  return createPrimitive(preset);
}

function createPrimitive(preset) {
  const [w, h, d] = preset.size;
  let geo;
  switch (preset.name) {
    case 'cube': geo = new THREE.BoxGeometry(w, h, d); break;
    case 'cylinder': geo = new THREE.CylinderGeometry(w / 2, w / 2, h, 24); break;
    case 'cone': geo = new THREE.ConeGeometry(w / 2, h, 24); break;
    case 'sphere': geo = new THREE.SphereGeometry(w / 2, 24, 16); break;
    case 'capsule': geo = new THREE.CapsuleGeometry(w / 2, h - w, 8, 16); break;
    case 'torus': geo = new THREE.TorusGeometry(w / 2, d / 2, 12, 24); break;
    case 'tube': geo = new THREE.CylinderGeometry(d / 2, d / 2, h, 16); break;
    case 'plane': geo = new THREE.PlaneGeometry(w, d); break;
    default: geo = new THREE.BoxGeometry(w, h, d);
  }
  const mat = new THREE.MeshStandardMaterial({ color: 0xaaaaaa, roughness: 0.7, metalness: 0.1 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

// 设置对象变换
export function setObjectTransform(obj3d, { position, rotation, scale, color }) {
  if (position) obj3d.position.set(position[0], position[1], position[2]);
  if (rotation) {
    const [x, y, z, w] = rotation;
    obj3d.quaternion.set(x, y, z, w);
  }
  if (scale) obj3d.scale.set(scale[0], scale[1], scale[2]);
  if (color) {
    obj3d.traverse(o => {
      if (o.isMesh && o.material && o.material.color) o.material.color.set(color);
    });
  }
}

// 从骨骼名获取 Object3D
export function getBoneByName(model, boneName) {
  let result = null;
  model.traverse(o => { if (o.name === boneName) result = o; });
  return result;
}
