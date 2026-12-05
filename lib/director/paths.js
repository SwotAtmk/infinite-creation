// lib/director/paths.js
// 运动路径：line/circle/rectangle/pencil/pen + 弧长采样
import * as THREE from 'three';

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
    const entry = { def: pathDef, points, line: tube };
    this.paths.set(pathDef.id, entry);
    this.lines.set(pathDef.id, tube);
    return entry;
  }

  _generatePoints(def) {
    const { kind, start, end } = def;
    switch (kind) {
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

  // 弧长匀速采样：给定 t∈[0,1] 返回路径上的位置
  sample(id, t) {
    const entry = this.paths.get(id);
    if (!entry || entry.points.length < 2) return null;
    const pts = entry.points;
    const segs = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = pts[i].distanceTo(pts[i - 1]);
      segs.push(d);
      total += d;
    }
    if (total === 0) return pts[0].clone();
    let target = t * total;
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
  }

  remove(id) {
    const line = this.lines.get(id);
    if (line) this.scene.scene.remove(line);
    this.paths.delete(id);
    this.lines.delete(id);
  }
}
