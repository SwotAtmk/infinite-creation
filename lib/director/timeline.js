// lib/director/timeline.js
// 时间轴：轨道插值（linear/smoothstep/hold）+ 关键帧求值
import { DIRECTOR_PROPERTIES, PROPERTY_KINDS } from './constants.js';

export class TimelineManager {
  constructor(doc) {
    this.doc = doc;
    this.tracks = new Map(); // key: "targetId:property" → track
    this._parse();
  }

  _parse() {
    for (const tr of this.doc.tracks || []) {
      this.tracks.set(`${tr.target_id}:${tr.property}`, tr);
    }
  }

  // 求值某帧某属性
  evaluate(targetId, property, frame) {
    const key = `${targetId}:${property}`;
    const track = this.tracks.get(key);
    if (!track || !track.keys || track.keys.length === 0) return null;
    const keys = [...track.keys].sort((a, b) => a.frame - b.frame);
    if (frame <= keys[0].frame) return keys[0].value ?? null;
    if (frame >= keys[keys.length - 1].frame) return keys[keys.length - 1].value ?? null;
    for (let i = 0; i < keys.length - 1; i++) {
      if (frame >= keys[i].frame && frame <= keys[i + 1].frame) {
        const t = (frame - keys[i].frame) / (keys[i + 1].frame - keys[i].frame);
        return this._interpolate(keys[i], keys[i + 1], t);
      }
    }
    return null;
  }

  _interpolate(k1, k2, t) {
    if (k1.easing === 'hold') return k1.value;
    const eased = k1.easing === 'smoothstep' ? t * t * (3 - 2 * t) : t;
    if (Array.isArray(k1.value) && Array.isArray(k2.value)) {
      return k1.value.map((v, i) => v + (k2.value[i] - v) * eased);
    }
    if (typeof k1.value === 'number' && typeof k2.value === 'number') {
      return k1.value + (k2.value - k1.value) * eased;
    }
    // 对象值（如 pose 姿态参数）：逐数值参数平滑插值，其余字段跳变
    if (k1.value && typeof k1.value === 'object' && k2.value && typeof k2.value === 'object') {
      const out = {};
      for (const key of Object.keys(k1.value)) {
        const a = k1.value[key], b = k2.value?.[key];
        if (typeof a === 'number' && typeof b === 'number') out[key] = a + (b - a) * eased;
        else out[key] = t < 0.5 ? a : b;
      }
      return out;
    }
    return t < 0.5 ? k1.value : k2.value;
  }

  // 应用所有轨道到指定帧
  applyFrame(frame, actorManager, propManager, cameraManager) {
    for (const [key, track] of this.tracks) {
      const [targetId, property] = key.split(':');
      const value = this.evaluate(targetId, property, frame);
      if (value === null) continue;
      this._applyValue(targetId, property, value, actorManager, propManager, cameraManager);
    }
  }

  _applyValue(targetId, property, value, actorMgr, propMgr, camMgr) {
    if (property === 'position') {
      if (actorMgr.get(targetId)) actorMgr.setPosition(targetId, value);
      else if (propMgr.get(targetId)) propMgr.setPosition(targetId, value);
    } else if (property === 'rotation') {
      if (actorMgr.get(targetId)) actorMgr.setRotation(targetId, value);
      else if (propMgr.get(targetId)) propMgr.setRotation(targetId, value);
    } else if (property === 'scale') {
      if (actorMgr.get(targetId)) actorMgr.setScale(targetId, value);
      else if (propMgr.get(targetId)) propMgr.setScale(targetId, value);
    } else if (property === 'color') {
      if (actorMgr.get(targetId)) actorMgr.setColor(targetId, value);
      else if (propMgr.get(targetId)) propMgr.setColor(targetId, value);
    } else if (property === 'visible') {
      if (actorMgr.get(targetId)) actorMgr.setVisible(targetId, value);
      else if (propMgr.get(targetId)) propMgr.setVisible(targetId, value);
    } else if (property === 'pose') {
      if (actorMgr.get(targetId)) actorMgr.applyPose(targetId, value);
    } else if (property.startsWith('lighting.')) {
      // 灯光轨道在 scene 级别处理
    } else if (property === 'focal_length_mm' || property === 'focus_distance_m' || property === 'aperture_fstop' || property === 'roll') {
      if (camMgr.get(targetId)) {
        const cam = camMgr.get(targetId);
        cam[property] = value;
      }
    } else if (property === 'camera_target') {
      if (camMgr.get(targetId)) camMgr.get(targetId).camera_target = value;
    }
  }
}
