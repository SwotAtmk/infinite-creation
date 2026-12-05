// lib/director/cameras.js
// 相机系统：free/look_at 双模式 + 10 种机位预设
import * as THREE from 'three';
import { CAMERA_PRESETS } from './constants.js';

export class CameraManager {
  constructor(scene, doc) {
    this.scene = scene;
    this.doc = doc;
    this.cameras = new Map();
    this.activeCamera = null;
  }

  add(camDef) {
    const cam = new THREE.PerspectiveCamera(50, 1, camDef.near || 0.1, camDef.far || 100);
    cam.name = camDef.id;
    camDef._three = cam;
    this.cameras.set(camDef.id, camDef);
    if (!this.activeCamera) this.setActive(camDef.id);
    return camDef;
  }

  setActive(id) {
    const def = this.cameras.get(id);
    if (!def) return;
    this.activeCamera = def;
    this._apply(def, 0);
  }

  _apply(def, frame) {
    const cam = def._three;
    if (!cam) return;
    // 近/远裁剪实时生效（schema 要求 near < far）
    const near = Number.isFinite(def.near) ? def.near : 0.1;
    const far = Number.isFinite(def.far) ? def.far : 100;
    if (cam.near !== near || cam.far !== far) { cam.near = near; cam.far = far; }
    if (def.orientation_mode === 'free') {
      if (def.rotation) cam.quaternion.fromArray(def.rotation);
      if (def.position) cam.position.fromArray(def.position);
    } else {
      // look_at
      const target = this._computeTarget(def, frame);
      const position = def.position || def._preset_position;
      if (position) cam.position.fromArray(position);
      cam.lookAt(target[0], target[1], target[2]);
      if (def.roll) cam.rotateZ(def.roll * Math.PI / 180);
    }
    // FOV 由焦距 + 传感器高度换算：fov = 2·atan(sensor_height/(2·focal))
    const focal = def.focal_length_mm || 50;
    const sensor = def.sensor_height_mm || 24;
    cam.fov = 2 * Math.atan(sensor / (2 * focal)) * 180 / Math.PI;
    // 旁轴（移轴）：用 view offset 平移投影中心，X/Y 均以传感器高度为单位
    const sx = Number.isFinite(def.shift_x) ? def.shift_x : 0;
    const sy = Number.isFinite(def.shift_y) ? def.shift_y : 0;
    const aspect = cam.aspect || 1.6;
    if (sx || sy) {
      const w = Math.max(1, Math.round(1000 * aspect));
      const h = 1000;
      const ox = sx / sensor * w;
      const oy = sy / sensor * h;
      cam.setViewOffset(w, h, ox, oy, w, h);
    } else if (cam.view) {
      cam.clearViewOffset();
    }
    cam.updateProjectionMatrix();
  }

  _computeTarget(def, frame) {
    const t = def.camera_target;
    if (!t) return [0, 1, 0];
    if (t.mode === 'point') return t.point;
    // object/bone: 从场景查找
    const obj = this.scene.getObject(t.target_id);
    if (!obj) return [0, 1, 0];
    if (t.mode === 'bone') {
      let bone = null;
      obj.traverse(o => { if (o.name === t.bone) bone = o; });
      if (bone) {
        bone.updateWorldMatrix(true, false);
        return [bone.position.x, bone.position.y + obj.position.y, bone.position.z];
      }
    }
    return [obj.position.x, obj.position.y + 1, obj.position.z];
  }

  // 应用运镜到相机（position/rotation/opts 变化）
  applyMove(def, frame, move) {
    if (!move) return;
    const t = (frame - move.start_frame) / Math.max(1, move.end_frame - move.start_frame);
    const eased = easeInOut(t);
    const channels = move._channels;
    if (channels.position && move._start_position && move._end_position) {
      def.position = [
        lerp(move._start_position[0], move._end_position[0], eased),
        lerp(move._start_position[1], move._end_position[1], eased),
        lerp(move._start_position[2], move._end_position[2], eased),
      ];
    }
    if (channels.rotation && move._start_rotation && move._end_rotation) {
      def.rotation = [
        lerp(move._start_rotation[0], move._end_rotation[0], eased),
        lerp(move._start_rotation[1], move._end_rotation[1], eased),
        lerp(move._start_rotation[2], move._end_rotation[2], eased),
        lerp(move._start_rotation[3], move._end_rotation[3], eased),
      ];
    }
    if (channels.focal_length_mm && move._start_focal && move._end_focal) {
      def.focal_length_mm = lerp(move._start_focal, move._end_focal, eased);
    }
    if (channels.focus_distance_m && move._start_focus && move._end_focus) {
      def.focus_distance_m = lerp(move._start_focus, move._end_focus, eased);
    }
    if (channels.aperture_fstop && move._start_aperture !== undefined && move._end_aperture !== undefined) {
      def.aperture_fstop = lerp(move._start_aperture, move._end_aperture, eased);
    }
  }

  // 机位预设
  applyPreset(camDef, presetId, subjectId) {
    const subject = this.scene.getObject(subjectId);
    if (!subject) return;
    const [x, y, z] = [subject.position.x, subject.position.y, subject.position.z];
    const configs = {
      current: { pos: [x + 3, y + 2, z + 3], target: [x, y + 1, z], focal: 50 },
      front_medium: { pos: [x, y + 1.5, z + 4], target: [x, y + 1, z], focal: 50 },
      front_close: { pos: [x, y + 1.2, z + 2.5], target: [x, y + 1.2, z], focal: 85 },
      side_close: { pos: [x + 3, y + 1, z], target: [x, y + 1, z], focal: 50 },
      over_left: { pos: [x - 2, y + 3, z + 1], target: [x, y + 0.5, z], focal: 35 },
      over_right: { pos: [x + 2, y + 3, z + 1], target: [x, y + 0.5, z], focal: 35 },
      high_45: { pos: [x + 3, y + 3, z + 3], target: [x, y, z], focal: 50 },
      low_angle: { pos: [x + 2, y + 0.3, z + 2], target: [x, y + 1.5, z], focal: 35 },
      bird: { pos: [x, y + 8, z + 0.5], target: [x, y, z], focal: 50 },
      dutch: { pos: [x + 2.5, y + 1.5, z + 2.5], target: [x, y + 1, z], focal: 50, roll: 8 },
    };
    const cfg = configs[presetId];
    if (!cfg) return;
    camDef.orientation_mode = 'look_at';
    camDef.position = cfg.pos;
    camDef.camera_target = { mode: 'object', target_id: subjectId, reference_up: 'world', roll: cfg.roll || 0 };
    camDef.focal_length_mm = cfg.focal;
    camDef._preset_position = cfg.pos;
  }

  update(frame) {
    for (const def of this.cameras.values()) {
      this._apply(def, frame);
    }
  }

  remove(id) {
    this.cameras.delete(id);
    if (this.activeCamera?.id === id) this.activeCamera = null;
  }

  get(id) { return this.cameras.get(id); }
  all() { return [...this.cameras.values()]; }
}

function lerp(a, b, t) { return a + (b - a) * t; }
function easeInOut(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
