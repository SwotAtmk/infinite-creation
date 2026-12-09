// lib/director/props.js
// 道具管理：加载 GLB 或程序化生成
import { loadPropModel, setObjectTransform } from './models.js';

export class PropManager {
  constructor(scene) {
    this.scene = scene;
    this.props = new Map();
  }

  async add(propDef) {
    const model = await loadPropModel(this.scene, propDef.geometry_key);
    model.name = propDef.id;
    setObjectTransform(model, { position: propDef.position, rotation: propDef.rotation, scale: propDef.scale });
    if (propDef.color) {
      model.traverse(o => {
        if (o.isMesh && o.material && o.material.color) o.material.color.set(propDef.color);
      });
    }
    model.visible = propDef.visible !== false;
    this.scene.addObject(model, propDef.id);
    const prop = { def: propDef, model };
    this.props.set(propDef.id, prop);
    return prop;
  }

  setPosition(id, position) {
    const p = this.props.get(id);
    if (p) p.model.position.fromArray(position);
  }

  setRotation(id, quat) {
    const p = this.props.get(id);
    if (p) p.model.quaternion.fromArray(quat);
  }

  setScale(id, scale) {
    const p = this.props.get(id);
    if (p) p.model.scale.fromArray(scale);
  }

  setVisible(id, visible) {
    const p = this.props.get(id);
    if (p) p.model.visible = visible;
  }

  setColor(id, color) {
    const p = this.props.get(id);
    if (p) p.model.traverse(o => { if (o.isMesh && o.material && o.material.color) o.material.color.set(color); });
  }

  remove(id) {
    this.scene.removeObject(id);
    this.props.delete(id);
  }

  get(id) { return this.props.get(id); }
  all() { return [...this.props.values()]; }
}
