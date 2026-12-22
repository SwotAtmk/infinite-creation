// lib/director/cameras.js
// 相机系统：free/look_at 双模式 + 10 种机位预设 + custom 自由曲线运镜
import * as THREE from 'three';
import { CAMERA_PRESETS } from './constants.js';
import { sampleCustomMove, sampleCustomTarget } from './moves.js';

export class CameraManager {
  constructor(scene, doc) {
    this.scene = scene;
    this.doc = doc;
    this.cameras = new Map();
    this.activeCamera = null;
    // 相机可视化 gizmo：每个相机一个「小相机模型 + 视场锥」，导演视角下能看到每个相机看哪里
    this.gizmos = new Map();
    this.gizmoGroup = new THREE.Group();
    this.gizmoGroup.name = 'camera-gizmos';
    this.gizmoGroup.renderOrder = 5; // 保证半透明 gizmo 在物体之后渲染
    scene.scene.add(this.gizmoGroup);
  }

  add(camDef) {
    const cam = new THREE.PerspectiveCamera(50, 1, camDef.near || 0.1, camDef.far || 100);
    cam.name = camDef.id;
    camDef._three = cam;
    this.cameras.set(camDef.id, camDef);
    this._createGizmo(camDef);
    // 加入即应用一次：否则非激活机位的 THREE 相机/gizmo 停在原点与默认朝向，切预览或显示视场锥都不对
    this._apply(camDef, 0);
    if (!this.activeCamera) this.setActive(camDef.id);
    return camDef;
  }

  // 为相机创建可视化 gizmo：相机本体（小盒子）+ 视场锥（金字塔形，半透明）
  _createGizmo(camDef) {
    const old = this.gizmos.get(camDef.id);
    if (old) { this.gizmoGroup.remove(old.group); this._disposeGizmo(old.group); }
    const group = new THREE.Group();
    // 相机本体：扁盒子，朝向 -Z（three.js 相机看 -Z）
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.1, 0.26),
      new THREE.MeshBasicMaterial({ color: 0x22D3EE, transparent: true, opacity: 0.9 })
    );
    group.add(body);
    // 镜头：圆柱朝 -Z（相机看的方向），让相机本体方向一眼可辨
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.035, 0.08, 12),
      new THREE.MeshBasicMaterial({ color: 0x0EA5E9, transparent: true, opacity: 0.95 })
    );
    lens.rotation.x = Math.PI / 2; // 圆柱轴向 +Y→+Z，再朝 -Z 平移到盒子前脸
    lens.position.z = -0.17;
    group.add(lens);
    // 视场锥：尖端在原点（相机位置），沿相机看方向（-Z）展开。用 4 段圆柱近似金字塔（矩形截面视场）
    const coneHolder = new THREE.Group(); // 平移层：把尖端移到原点（与缩放解耦）
    const cone = new THREE.Mesh(
      new THREE.CylinderGeometry(0.02, 1, 1, 4, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x22D3EE, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false })
    );
    // CylinderGeometry 沿 +Y（尖端 +Y、底部 -Y）；旋转 +90° 后尖端朝 +Z、底部朝 -Z
    cone.rotation.x = Math.PI / 2; // +Y→+Z
    coneHolder.add(cone);
    // cone 高 1：尖端在 +Y=0.5，旋转后在 +Z=0.5；平移 -0.5 让尖端回原点、锥体朝 -Z 展开
    coneHolder.position.z = -0.5;
    group.add(coneHolder);
    group.userData.cameraId = camDef.id; // 拾取时从命中 mesh 沿父链找回相机 id
    cone.userData.isCone = true; // 拾取优先命中相机本体，视场锥仅兜底
    this.gizmos.set(camDef.id, { group, cone, coneHolder });
    this.gizmoGroup.add(group);
  }

  _disposeGizmo(group) {
    group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }

  // 同步 gizmo 位置/朝向/视场形状到相机
  _updateGizmo(def) {
    const gizmo = this.gizmos.get(def.id);
    const cam = def._three;
    if (!gizmo || !cam) return;
    gizmo.group.position.copy(cam.position);
    gizmo.group.quaternion.copy(cam.quaternion);
    // 视场锥：长度取可视距离，半径随焦距/传感器换算的 fov 与画幅比
    const len = 3;
    const fovRad = (cam.fov || 50) * Math.PI / 180;
    const aspect = cam.aspect || 1.6;
    // 水平半径（画幅宽方向，水平视场更大）；垂直半径按 aspect 反推
    const rH = len * Math.tan(fovRad / 2) * aspect;
    const rV = len * Math.tan(fovRad / 2);
    gizmo.cone.scale.set(rH, len, rV);
    // 缩放后高度=len，尖端在 +Y*len/2 → 旋转 +90° 后 +Z*len/2；平移 -len/2 让尖端回到原点、锥体朝 -Z 展开
    gizmo.coneHolder.position.z = -len / 2;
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
      // 运镜旋转覆盖优先：pan/tilt 运镜设置了四元数覆盖，或 free 旋转覆盖
      if (def._moveQuatOverride) {
        cam.quaternion.copy(def._moveQuatOverride);
      } else if (def._moveRotationOverride && def.rotation) {
        cam.quaternion.fromArray(def.rotation);
      } else {
        cam.lookAt(target[0], target[1], target[2]);
        if (def.roll) cam.rotateZ(def.roll * Math.PI / 180);
      }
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
    // 同步 gizmo（位置/朝向/视场形状）到相机
    this._updateGizmo(def);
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
    const eased = (move._ease || easeInOut)(t);
    const channels = move._channels;
    // moveChannels 返回 Set，通道判断统一走 has()（对象属性写法会让所有运镜失效）
    const has = (name) => channels?.has?.(name) || false;
    // 重置覆盖标记
    def._moveQuatOverride = null;
    def._moveRotationOverride = false;

    // ── 位置通道 ──
    if (has('position') && move._start_position) {
      let endPos = move._end_position || move._start_position;
      // custom 自由曲线：沿曲线采样位置（运动函数 + 弧长参数化），不走直线 lerp
      if (move.kind === 'custom' && move._curve) {
        const sampled = sampleCustomMove(move, t);
        if (sampled) {
          def.position = [sampled[0], sampled[1], sampled[2]];
        }
      } else {
        // follow 类运镜：动态跟踪角色当前位置（从场景取，而非文档静态值）
        const followKinds = ['follow', 'lead', 'side_follow', 'follow_pan', 'foreground_pass'];
        if (followKinds.includes(move.kind)) {
          const subj = move.target_id ? this.scene.getObject(move.target_id) : null;
          // 没选跟随对象时用相机前方 3m 的虚拟主体，预设依然有可见运动
          const p = subj ? subj.position : { x: move._start_position[0], y: move._start_position[1] - 1.5, z: move._start_position[2] - 3, _virtual: true };
          endPos = this._computeFollowPosition(move, p);
        }
        // orbit 类运镜：环绕角色（非直线位移）
        const orbitKinds = ['orbit', 'orbit_half', 'orbit_full', 'spiral_up', 'spiral_down'];
        if (orbitKinds.includes(move.kind)) {
          const subj = move.target_id ? this.scene.getObject(move.target_id) : null;
          const p = subj ? subj.position : { x: move._start_position[0], y: move._start_position[1] - 1.5, z: move._start_position[2] - 3 };
          endPos = this._computeOrbitPosition(move, p, eased);
        }
        def.position = [
          lerp(move._start_position[0], endPos[0], eased),
          lerp(move._start_position[1], endPos[1], eased),
          lerp(move._start_position[2], endPos[2], eased),
        ];
      }
    }

    // ── 旋转通道（free 模式）──
    if (has('rotation') && move._start_rotation && move._end_rotation) {
      def.rotation = [
        lerp(move._start_rotation[0], move._end_rotation[0], eased),
        lerp(move._start_rotation[1], move._end_rotation[1], eased),
        lerp(move._start_rotation[2], move._end_rotation[2], eased),
        lerp(move._start_rotation[3], move._end_rotation[3], eased),
      ];
      def._moveRotationOverride = true;
    }

    // ── camera_target 通道（look_at 模式的 pan/tilt/follow_pan/whip_pan）──
    if (has('camera_target')) {
      const cam = def._three;
      if (cam) {
        let baseTarget = this._computeTarget(def, frame);
        // custom 自由曲线：注视目标关键帧插值（可选），覆盖基础注视点
        if (move.kind === 'custom' && move._target_keys) {
          const tk = sampleCustomTarget(move, frame);
          if (tk) baseTarget = tk;
        }
        // 必须按本帧 def.position 算朝向：cam.position 还是上一帧（切镜瞬间甚至是上一机位）的位置，
        // 用它算 lookAt 会让新机位一上来就朝错误方向拍。
        const eye = new THREE.Vector3().fromArray(def.position || [cam.position.x, cam.position.y, cam.position.z]);
        const baseDir = new THREE.Vector3(
          baseTarget[0] - eye.x,
          baseTarget[1] - eye.y,
          baseTarget[2] - eye.z
        ).normalize();
        // 计算 pan/tilt 偏移角度
        let panAngle = 0, tiltAngle = 0;
        const maxAngle = Math.PI / 4; // 45°
        switch (move.kind) {
          case 'pan_l': panAngle = -maxAngle * eased; break;
          case 'pan_r': panAngle = maxAngle * eased; break;
          case 'tilt_u': tiltAngle = -maxAngle * eased; break;
          case 'tilt_d': tiltAngle = maxAngle * eased; break;
          case 'follow_pan': panAngle = maxAngle * eased; break;
          case 'whip_pan': panAngle = (Math.PI / 2) * eased; break; // 甩摇：90° + expo 曲线，区别于常速摇摄
        }
        // 基础朝向四元数（相机看 -Z，用 lookAt 矩阵）
        const m = new THREE.Matrix4();
        m.lookAt(eye, new THREE.Vector3(baseTarget[0], baseTarget[1], baseTarget[2]), new THREE.Vector3(0, 1, 0));
        const baseQuat = new THREE.Quaternion().setFromRotationMatrix(m);
        // 偏移：先 pan（Y 轴）再 tilt（X 轴）
        const qPan = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), panAngle);
        const qTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tiltAngle);
        const offset = qTilt.multiply(qPan);
        def._moveQuatOverride = offset.multiply(baseQuat);
      }
    }

    if (has('focal_length_mm') && move._start_focal && move._end_focal) {
      def.focal_length_mm = lerp(move._start_focal, move._end_focal, eased);
    }
    if (has('focus_distance_m') && move._start_focus && move._end_focus) {
      def.focus_distance_m = lerp(move._start_focus, move._end_focus, eased);
    }
    if (has('aperture_fstop') && move._start_aperture !== undefined && move._end_aperture !== undefined) {
      def.aperture_fstop = lerp(move._start_aperture, move._end_aperture, eased);
    }

    // ── 预设特有的质感层：确定性抖动 / dutch roll ──
    if (move.kind === 'handheld') {
      const wobble = (seed, freq) => Math.sin((frame + seed) * freq) * 0.62 + Math.sin((frame + seed) * freq * 2.17) * 0.38;
      const amp = 0.035;
      def.position = [
        def.position[0] + wobble(3, 0.37) * amp,
        def.position[1] + wobble(11, 0.29) * amp,
        def.position[2] + wobble(19, 0.41) * amp * 0.4,
      ];
      if (def._moveQuatOverride) {
        const roll = wobble(7, 0.33) * 0.012;
        def._moveQuatOverride.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
      }
    }
    if ((move.kind === 'fpv' || move.kind === 'dive') && def._moveQuatOverride) {
      const rollDeg = (move.kind === 'fpv' ? -12 : 16) * eased;
      def._moveQuatOverride.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rollDeg * Math.PI / 180));
    }
  }

  // follow 类运镜：根据主体（或虚拟主体）当前位置算相机终点
  _computeFollowPosition(move, p) {
    switch (move.kind) {
      case 'follow': return [p.x, p.y + 1.5, p.z + (p._virtual ? 1 : 3)];
      case 'lead': return [p.x, p.y + 1.5, p.z - 3];
      case 'side_follow': return [p.x + 3, p.y + 1.5, p.z];
      case 'follow_pan': return [p.x, p.y + 1.5, p.z + 3];
      case 'foreground_pass': return [p.x + 1, p.y + 0.5, p.z + 1];
      default: return move._end_position;
    }
  }

  // orbit 类运镜：环绕主体（非直线）
  _computeOrbitPosition(move, p, eased) {
    const r = 3;
    let totalAngle;
    switch (move.kind) {
      case 'orbit': totalAngle = Math.PI / 2; break;       // 90°
      case 'orbit_half': totalAngle = Math.PI; break;       // 180°
      case 'orbit_full': totalAngle = Math.PI * 2; break;   // 360°
      case 'spiral_up': totalAngle = Math.PI; break;         // 180° + 上升
      case 'spiral_down': totalAngle = Math.PI; break;       // 180° + 下降
      default: totalAngle = Math.PI / 2;
    }
    const angle = totalAngle * eased;
    const yOffset = move.kind === 'spiral_up' ? 1.5 * eased : move.kind === 'spiral_down' ? -1.5 * eased : 0;
    return [
      p.x + r * Math.sin(angle),
      p.y + 1.5 + yOffset,
      p.z + r * Math.cos(angle),
    ];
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
    const gizmo = this.gizmos.get(id);
    if (gizmo) { this.gizmoGroup.remove(gizmo.group); this._disposeGizmo(gizmo.group); this.gizmos.delete(id); }
    if (this.activeCamera?.id === id) this.activeCamera = null;
  }

  get(id) { return this.cameras.get(id); }
  all() { return [...this.cameras.values()]; }

  // 机位拾取：屏幕坐标（NDC）→ 命中的相机 gizmo id；优先命中相机本体/镜头，视场锥兜底；未命中返回 null
  pickCamera(ndcX, ndcY) {
    if (!this.gizmoGroup.children.length) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.scene.camera);
    const hits = ray.intersectObjects(this.gizmoGroup.children, true);
    let coneHit = null;
    for (const h of hits) {
      let o = h.object;
      if (o.userData?.isCone) { coneHit = coneHit || h; continue; }
      while (o) {
        if (o.userData?.cameraId) return o.userData.cameraId;
        o = o.parent;
      }
    }
    if (coneHit) {
      let o = coneHit.object;
      while (o) {
        if (o.userData?.cameraId) return o.userData.cameraId;
        o = o.parent;
      }
    }
    return null;
  }

  // 拖拽机位：写回 def.position 并按朝向模式重新应用（look_at 自动重算朝向），gizmo 同步
  setPosition(id, pos) {
    const def = this.cameras.get(id);
    if (!def) return;
    def.position = [pos[0], pos[1], pos[2]];
    def._moveQuatOverride = null; // 清掉残留的运镜朝向覆盖，避免拖动后朝向不动
    this._apply(def, 0);
  }
}

function lerp(a, b, t) { return a + (b - a) * t; }
function easeInOut(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
