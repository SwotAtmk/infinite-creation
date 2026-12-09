// lib/director/paths.js
// 行动路径：line/circle/rectangle/waypoints（多点寻路）+ 弧长采样 + 运动函数（匀速/加速/减速）
import * as THREE from 'three';

// 运动函数：把归一化进度 t∈[0,1] 映射为沿路径的进度
// linear=匀速 / ease_in=起步加速 / ease_out=末段减速 / ease_in_out=先加速后减速
const MOTION_FNS = {
  linear: t => t,
  ease_in: t => t * t,
  ease_out: t => 1 - (1 - t) * (1 - t),
  ease_in_out: t => t * t * (3 - 2 * t),
};

export class PathManager {
  constructor(scene) {
    this.scene = scene;
    this.paths = new Map();
    this.lines = new Map();
  }

  add(pathDef) {
    const points = this._generatePoints(pathDef);
    // 视觉路径线：抬升 3cm 避免与地面 z-fighting（路径线在 y=0 与地面共面会完全看不见），
    // 用细管而非 Line（WebGL 的 linewidth 几乎恒为 1px，4K/高分屏上太细难辨）
    const lifted = points.map(p => p.clone().setY(p.y + 0.03));
    const curve = new THREE.CatmullRomCurve3(lifted);
    const geometry = new THREE.TubeGeometry(curve, Math.max(8, lifted.length * 4), 0.022, 8, false);
    const material = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    const tube = new THREE.Mesh(geometry, material);
    tube.visible = false;
    this.scene.scene.add(tube);
    // 寻路点标记：每个路径点放一个小球（waypoints 用，也便于看 line/circle 的端点）
    const markers = [];
    if (pathDef.kind === 'waypoints') {
      const markerGeo = new THREE.SphereGeometry(0.07, 12, 12);
      const markerMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
      for (const p of points) {
        const m = new THREE.Mesh(markerGeo, markerMat);
        m.position.set(p.x, p.y + 0.03, p.z);
        m.visible = false;
        this.scene.scene.add(m);
        markers.push(m);
      }
    }
    const entry = { def: pathDef, points, line: tube, markers };
    this.paths.set(pathDef.id, entry);
    this.lines.set(pathDef.id, tube);
    return entry;
  }

  _generatePoints(def) {
    const { kind, start, end } = def;
    switch (kind) {
      case 'waypoints': {
        // 寻路模式：场景里点选的路径点序列（至少 2 个）
        const pts = (def.points || []).map(p => new THREE.Vector3(...p));
        return pts.length >= 2 ? pts : [new THREE.Vector3(...(start || [0, 0, 0])), new THREE.Vector3(...(end || [1, 0, 0]))];
      }
      case 'line': return [new THREE.Vector3(...start), new THREE.Vector3(...end)];
      case 'circle': {
        const pts = [];
        const cx = (start[0] + end[0]) / 2, cz = (start[2] + end[2]) / 2;
        const r = Math.hypot(end[0] - start[0], end[2] - start[2]) / 2;
        for (let i = 0; i <= 64; i++) {
          const a = (i / 64) * Math.PI * 2;
          pts.push(new THREE.Vector3(cx + Math.cos(a) * r, start[1], cz + Math.sin(a) * r));
        }
        return pts;
      }
      case 'rectangle': {
        const x0 = Math.min(start[0], end[0]), x1 = Math.max(start[0], end[0]);
        const z0 = Math.min(start[2], end[2]), z1 = Math.max(start[2], end[2]);
        return [
          new THREE.Vector3(x0, start[1], z0), new THREE.Vector3(x1, start[1], z0),
          new THREE.Vector3(x1, start[1], z1), new THREE.Vector3(x0, start[1], z1),
          new THREE.Vector3(x0, start[1], z0),
        ];
      }
      case 'pencil': case 'pen': {
        // 简化处理：直接连线（完整 RDP/贝塞尔在后续版本）
        return [new THREE.Vector3(...start), new THREE.Vector3(...end)];
      }
      default: return [new THREE.Vector3(...start), new THREE.Vector3(...end)];
    }
  }

  // 弧长采样 + 运动函数：给定 t∈[0,1] 返回路径上的位置
  sample(id, t) {
    const entry = this.paths.get(id);
    if (!entry || entry.points.length < 2) return null;
    const fn = MOTION_FNS[entry.def.motion] || MOTION_FNS.linear;
    const eased = fn(Math.min(1, Math.max(0, t)));
    const pts = entry.points;
    const segs = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = pts[i].distanceTo(pts[i - 1]);
      segs.push(d);
      total += d;
    }
    if (total === 0) return pts[0].clone();
    let target = eased * total;
    for (let i = 0; i < segs.length; i++) {
      if (target <= segs[i] || i === segs.length - 1) {
        const f = segs[i] > 0 ? target / segs[i] : 0;
        return pts[i].clone().lerp(pts[i + 1], Math.min(1, Math.max(0, f)));
      }
      target -= segs[i];
    }
    return pts[pts.length - 1].clone();
  }

  show(id, show) {
    const line = this.lines.get(id);
    if (line) line.visible = show;
    const entry = this.paths.get(id);
    if (entry) for (const m of entry.markers || []) m.visible = show;
  }

  remove(id) {
    const entry = this.paths.get(id);
    if (entry) {
      const line = entry.line;
      if (line) this.scene.scene.remove(line);
      for (const m of entry.markers || []) this.scene.scene.remove(m);
    }
    this.paths.delete(id);
    this.lines.delete(id);
  }
}
