// lib/director/scene.js
// Three.js 场景引擎：初始化、渲染循环、灯光、网格地面
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

// 从等距柱状全景图采样平均亮度、整体色调与天/地色调，用于全景模式下的灯光染色/强度匹配（让白模人物融入场景明暗）
function analyzePanoramaPalette(texture) {
  try {
    const img = texture?.image;
    if (!img) return null;
    const w = 64, h = 32;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const avgRows = (y0, y1) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 8) continue;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
      }
      return n ? [r / n / 255, g / n / 255, b / n / 255] : null;
    };
    const all = avgRows(0, h);
    if (!all) return null;
    const [r, g, b] = all;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const toHue = (rgb) => {
      if (!rgb) return [1, 1, 1];
      const mx = Math.max(rgb[0], rgb[1], rgb[2], 1e-4);
      return [rgb[0] / mx, rgb[1] / mx, rgb[2] / mx];
    };
    return {
      lum,
      hue: toHue(all),
      sky: toHue(avgRows(0, Math.max(1, Math.round(h * 0.4)))),
      ground: toHue(avgRows(Math.round(h * 0.6), h)),
    };
  } catch {
    return null;
  }
}

export class DirectorScene {
  constructor(canvas, doc) {
    this.canvas = canvas;
    this.doc = doc;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(doc.output.background);

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.01, 1000);
    this.camera.position.set(4, 3, 5);
    this.renderCamera = null; // 机位预览：非空时用选中机位的相机渲染

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 1, 0);
    // 相机轨道交互（阻尼在帧间生效）→ 触发一次按需重绘
    this.controls.addEventListener('change', () => this.requestRender());

    // 3D 物品 XYZ 轴位移拖动框：选中角色/道具时 attach，拖轴期间暂停 OrbitControls，
    // 拖动变化经 onTransformChange 回写 doc（属性面板数字框同步更新）。
    this.transformControls = new TransformControls(this.camera, canvas);
    this.transformControls.setMode('translate');
    this.transformControls.setSpace('world');
    this.transformControls.setSize(0.85);
    this.transformControls.addEventListener('change', () => this.requestRender());
    this.transformControls.addEventListener('dragging-changed', (e) => {
      this.controls.enabled = !e.value;
      this.requestRender();
    });
    this.transformControls.addEventListener('mouseDown', () => {
      this._lastTransformDragAt = Date.now();
      this.onTransformStart?.();
    });
    this.transformControls.addEventListener('mouseUp', () => {
      this._lastTransformDragAt = Date.now();
      this.onTransformEnd?.(this.selectedId);
    });
    this.transformControls.addEventListener('objectChange', () => {
      const o = this.transformControls.object;
      if (o && this.selectedId) {
        this.onTransformChange?.(this.selectedId, [o.position.x, o.position.y, o.position.z]);
      }
      this.requestRender();
    });

    this.loader = new GLTFLoader();
    this.modelCache = new Map();
    this.objects3d = new Map();
    this.currentFrame = 0;
    this.playing = false;
    this.onFrameSelect = null;
    this.selectedId = null;
    this._dirty = false;

    this._setupLights();
    this._setupGround();
    this._setupHelpers();
    this._animate = this._animate.bind(this);
    this._running = false;
  }

  _setupLights() {
    // 基础光照：环境光打底 + 主光（投影）+ 半球光（天/地补色）+ 补光（背侧提亮）。
    // 旧版只有环境光 0.18 + 主光，且主光方向 y=-0.85 被放到地面以下，场景极暗。
    this.ambient = new THREE.AmbientLight(0xffffff, 1);
    this.scene.add(this.ambient);
    this.key = new THREE.DirectionalLight(0xffffff, 1);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.camera.near = 0.1;
    this.key.shadow.camera.far = 30;
    this.key.shadow.camera.left = -5;
    this.key.shadow.camera.right = 5;
    this.key.shadow.camera.top = 5;
    this.key.shadow.camera.bottom = -5;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.02;
    this.scene.add(this.key);
    this.hemi = new THREE.HemisphereLight(0xdbe7ff, 0x4a4438, 1);
    this.scene.add(this.hemi);
    this.fill = new THREE.DirectionalLight(0xffffff, 1);
    this.scene.add(this.fill);
    this.applyLighting(this.doc.lighting);
  }

  // 灯光实时调节：环境光强度 / 主光强度 / 主光方向。
  // key_direction 是「光线照射方向」（y 为负表示向下照），光源位置取反方向并抬到地面以上，
  // 否则默认 [0.55,-0.85,0.35] 会把主光放到 y=-4.8 的地下导致场景全黑。
  // 白色调场景收敛系数：白模/白地面反射强，hemi/fill 若随主光线性放大会过曝发白（白模变"发光"）。
  // 全景模式下再按全景图的平均亮度与色调给灯光染色/降强，并叠加全景环境光（IBL），让人物融入场景。
  applyLighting(lighting) {
    if (!this.ambient || !this.key) return;
    const l = lighting || {};
    const baseAmbient = Math.max(l.ambient_intensity ?? 0.55, 0.35);
    const baseKey = Math.max(l.key_intensity ?? 1.1, 0.8);
    const [dx, dy, dz] = l.key_direction || [0.55, -0.85, 0.35];
    const len = Math.hypot(dx, dy, dz) || 1;
    // 取反：光线朝 (-y) 照 → 光源在 +y 高处
    this.key.position.set(-dx / len * 8, Math.max(3, -dy / len * 8), -dz / len * 8);
    // 半球光与补光：随环境光小幅变化、不随主光放大，保证背光面不死黑又不过曝
    const baseHemi = Math.min(0.75, 0.5 + (l.ambient_intensity ?? 0.85) * 0.2);
    const baseFill = Math.min(0.55, 0.25 + (l.key_intensity ?? 1.6) * 0.15);
    this.fill.position.set(dx / len * 7, 5, dz / len * 7);

    const pal = this.panoramaTexture && this.panoramaPalette ? this.panoramaPalette : null;
    if (pal) {
      // 按全景平均亮度决定光强，但给夜景/暗场景保留足够的人脸与材质可读性（保底可见），
      // 颜色仍取全景色调染色，避免白模在夜景里发亮像贴图、也避免暗到看不清人物。
      const k = Math.min(1.15, Math.max(0.55, 0.45 + pal.lum * 1.4));
      const mix = (hue, a) => hue.map(v => a + (1 - a) * v);
      const hc = pal.hue || [1, 1, 1];
      const hcMix = mix(hc, 0.35);
      const sky = mix(pal.sky || hc, 0.35);
      const gnd = mix(pal.ground || hc, 0.3);
      this.ambient.intensity = baseAmbient * k * 0.9;
      this.key.intensity = baseKey * k * 1.0;
      this.hemi.intensity = baseHemi * k * 0.7;
      this.fill.intensity = baseFill * k * 0.65;
      this.ambient.color.setRGB(hcMix[0], hcMix[1], hcMix[2], THREE.SRGBColorSpace);
      this.key.color.setRGB(hcMix[0], hcMix[1], hcMix[2], THREE.SRGBColorSpace);
      this.hemi.color.setRGB(sky[0], sky[1], sky[2], THREE.SRGBColorSpace);
      this.hemi.groundColor.setRGB(gnd[0], gnd[1], gnd[2], THREE.SRGBColorSpace);
      this.fill.color.setRGB(sky[0], sky[1], sky[2], THREE.SRGBColorSpace);
      this.scene.environmentIntensity = Math.min(1.9, Math.max(1.1, 1.05 + pal.lum * 1.6));
    } else {
      this.ambient.intensity = baseAmbient;
      this.key.intensity = baseKey;
      this.hemi.intensity = baseHemi;
      this.fill.intensity = baseFill;
      this.ambient.color.setRGB(1, 1, 1);
      this.key.color.setRGB(1, 1, 1);
      this.hemi.color.setHex(0xdbe7ff);
      this.hemi.groundColor.setHex(0x4a4438);
      this.fill.color.setRGB(1, 1, 1);
      this.scene.environmentIntensity = 1;
    }
  }

  _setupGround() {
    // 白色调场景：浅色地面 + 浅灰网格，和项目白色皮肤一致
    const grid = new THREE.GridHelper(20, 40, 0xc8ced8, 0xe4e8ef);
    this.scene.add(grid);
    const groundGeo = new THREE.PlaneGeometry(40, 40);
    const groundMat = new THREE.MeshStandardMaterial({ color: 0xf2f4f8, roughness: 0.95, metalness: 0 });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    // 全景模式专用：透明阴影承接面（只显示人物/道具投在地面 y=0 上的影子，不遮挡全景图里的地面）
    const shadowCatcher = new THREE.Mesh(
      new THREE.PlaneGeometry(40, 40),
      new THREE.ShadowMaterial({ opacity: 0.55, transparent: true, depthWrite: false }),
    );
    shadowCatcher.rotation.x = -Math.PI / 2;
    shadowCatcher.position.y = 0.004;
    shadowCatcher.receiveShadow = true;
    shadowCatcher.visible = false;
    this.scene.add(shadowCatcher);
    this.grid = grid;
    this.ground = ground;
    this.shadowCatcher = shadowCatcher;
    // applyDocument 会重建地面/灯光后重新添加角色，旧的接触阴影贴片随旧角色一起移除
    this.contactShadows = [];
  }

  _contactShadowTexture() {
    if (this._contactShadowTex) return this._contactShadowTex;
    try {
      const size = 128;
      const c = document.createElement('canvas');
      c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      g.addColorStop(0, 'rgba(0,0,0,0.72)');
      g.addColorStop(0.45, 'rgba(0,0,0,0.4)');
      g.addColorStop(0.78, 'rgba(0,0,0,0.12)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      this._contactShadowTex = tex;
      return tex;
    } catch {
      return null;
    }
  }

  // 给角色脚底挂一张柔和接触阴影贴片（仅全景模式可见），让人物"踩实"在场景地面上；
  // 纯黑半透明非标准材质、不参与拾取与选中高亮，随角色模型一起移动/缩放。
  attachContactShadow(model, { width = 1.05, depth = 0.85, offsetY = 0.012, opacity = 0.85 } = {}) {
    const tex = this._contactShadowTexture();
    if (!model || !tex) return null;
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0, offsetY, 0);
    mesh.scale.set(width, depth, 1);
    mesh.visible = !!this.panoramaTexture;
    mesh.userData.__contactShadow = true;
    mesh.renderOrder = 2;
    mesh.raycast = () => {};
    model.add(mesh);
    (this.contactShadows ||= []).push(mesh);
    return mesh;
  }

  // 暗全景（夜景/室内）按平均亮度连续提亮背景，亮场景保持原样；
  // 与 _buildPanoramaFloor 的地板亮度共用同一系数，避免地板比背景暗一截。
  // 只提亮背景/地板（Basic 不受灯光影响），人物仍由 applyLighting 的全景染色光控制，夜景不会发白发光。
  _panoramaBackgroundIntensity() {
    const lum = this.panoramaPalette?.lum ?? 1;
    return 1 + 3 * Math.min(1, Math.max(0, (0.45 - lum) / 0.45));
  }

  // 从全景 ERP 图底部地面区域裁一张纹理，铺成 y=0 的实体地板 —— 人物真正"站在"场景地面上，
  // 而不是悬浮在无限远的球形背景前。边缘用径向 alpha 渐隐，自然融进背景地面，避免硬边。
  _buildPanoramaFloor(tex, boost = 1) {
    this._clearPanoramaFloor();
    try {
      const img = tex?.image;
      if (!img || !img.width || !img.height) return;
      const iw = img.width, ih = img.height;
      const c = document.createElement('canvas');
      c.width = 1024; c.height = 1024;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      // 地面带：ERP 垂直 68%~97% 靠近 nadir，里面混进了墙根/物体边缘，直接平铺会出现斜向色块分界。
      // 只取正下方一小块相对均匀的泥土，先做「镜像无缝」拼接（相邻 tile 互为镜像 → 边界连续），
      // 再整体平铺，避免普通平铺那条突兀的斜接线。
      const tile = 256;
      const sx = Math.round(iw * 0.44), sw = Math.round(iw * 0.12);
      const sy = Math.round(ih * 0.72), sh = Math.round(ih * 0.2);
      const cell = document.createElement('canvas');
      cell.width = cell.height = tile;
      const cc = cell.getContext('2d');
      cc.drawImage(img, sx, sy, sw, sh, 0, 0, tile, tile);
      for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 4; tx++) {
        ctx.save();
        ctx.translate(tx * tile, ty * tile);
        if (tx % 2) { ctx.translate(tile, 0); ctx.scale(-1, 1); }
        if (ty % 2) { ctx.translate(0, tile); ctx.scale(1, -1); }
        ctx.drawImage(cell, 0, 0);
        ctx.restore();
      }
      const map = new THREE.CanvasTexture(c);
      map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.set(6, 6); // 偶数重复，保证镜像拼接边界对齐
      // 径向 alpha 遮罩：中心大面积不透明，边缘用很宽的过渡渐隐融入背景，
      // 避免地板色与背景地面色在窄边界上形成一条明显的斜切线。
      const ac = document.createElement('canvas');
      ac.width = ac.height = 256;
      const ax = ac.getContext('2d');
      const g = ax.createRadialGradient(128, 128, 30, 128, 128, 128);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.5, 'rgba(255,255,255,1)');
      g.addColorStop(0.78, 'rgba(255,255,255,0.55)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ax.fillStyle = g; ax.fillRect(0, 0, 256, 256);
      const alphaMap = new THREE.CanvasTexture(ac);
      // 用 Basic 材质（不受灯光影响），与同样不走灯光的 skybox 背景亮度一致，避免地板比背景暗一截的硬接缝。
      // 阴影由独立的透明 shadowCatcher + 角色接触阴影贴片负责，地板本身不再 receiveShadow。
      const mat = new THREE.MeshBasicMaterial({
        map, alphaMap, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        // 与背景同倍率提亮（MeshBasicMaterial 的 color 是线性倍率，>1 允许），暗夜地板不再比背景暗一截
        color: new THREE.Color().setRGB(boost, boost, boost),
      });
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(36, 36), mat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = 0;
      floor.receiveShadow = false; // 避免与 shadowCatcher 双重投影叠加成硬斜边
      floor.userData.__panoFloor = true;
      floor.renderOrder = 1;
      this.scene.add(floor);
      this.panoramaFloor = floor;
    } catch (e) {
      console.warn('[director] 全景实体地板生成失败：', e?.message || e);
    }
  }

  _clearPanoramaFloor() {
    if (!this.panoramaFloor) return;
    const m = this.panoramaFloor;
    this.scene.remove(m);
    m.material?.map?.dispose?.();
    m.material?.alphaMap?.dispose?.();
    m.material?.dispose?.();
    m.geometry?.dispose?.();
    this.panoramaFloor = null;
  }

  _disposePanoramaEnv() {
    if (this.panoramaEnv) {
      this.scene.environment = null;
      try { this.panoramaEnv.dispose?.(); } catch { /* ignore */ }
      this.panoramaEnv = null;
    }
  }

  // 用全景图生成 PMREM 环境光贴图（人物/道具接收与场景一致的冷暖光和反射）
  _setPanoramaEnvironment(tex) {
    this._disposePanoramaEnv();
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const envRT = pmrem.fromEquirectangular(tex);
      pmrem.dispose();
      this.panoramaEnv = envRT;
      this.scene.environment = envRT.texture;
    } catch (e) {
      console.warn('[director] 全景环境光生成失败，仅使用染色直射光：', e?.message || e);
    }
  }

  // 场景图全景模式：单张 2:1 等距柱状（equirectangular）360° 全景图 → Three.js 环境背景。
  // 加载成功时隐藏白模地面与网格（让全景图里的地面露出来），白模人物照常站在 y=0 上；
  // 同时生成全景环境光 + 采样色调调整灯光 + 开启透明阴影承接面，让人物像是"站在场景里"。
  // 全景图水平中心（0°）对准 pano.yaw 指定的水平观察方向（默认世界 -Z）；失败/无全景数据时恢复白模地面（clearPanorama）。
  async setPanorama(pano) {
    const token = (this._panoToken = (this._panoToken || 0) + 1);
    const url = pano && typeof pano.panorama === 'string' ? pano.panorama : '';
    if (!url) { this.clearPanorama(); return; }
    try {
      const loader = (this._panoLoader ||= new THREE.TextureLoader());
      const tex = await loader.loadAsync(url);
      if (token !== this._panoToken) { tex.dispose?.(); return; } // 已切换到别的文档/全景，作废本次加载
      tex.mapping = THREE.EquirectangularReflectionMapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      this.panoramaTexture = tex;
      this.panoramaPalette = analyzePanoramaPalette(tex);
      const bgBoost = this._panoramaBackgroundIntensity();
      this.scene.background = tex;
      this._buildPanoramaFloor(tex, bgBoost);
      // 全景图水平中心（参考图正前方）对准 pano.yaw 指定的水平观察方向；
      // 未指定时对准世界 -Z（导演台默认机位朝向）。Three 的 ERP 映射中心在 +X，绕 Y 旋转角按 atan2(-dz, dx) 换算。
      const yaw = Number.isFinite(pano?.yaw) ? pano.yaw : Math.PI / 2;
      this.scene.backgroundRotation.set(0, yaw, 0);
      // 暗场景（如夜景/暴风雨）按亮度连续提亮背景，避免整个画面黑成一团；明亮场景保持原亮度
      this.scene.backgroundIntensity = bgBoost;
      this._setPanoramaEnvironment(tex);
      this.applyLighting(this.doc?.lighting);
      this._setPanoramaGroundVisible(false);
      this.requestRender();
    } catch (e) {
      if (token !== this._panoToken) return;
      console.warn('[director] 场景全景贴图加载失败，回退纯色背景：', e?.message || e);
      this.clearPanorama();
    }
  }

  clearPanorama() {
    this._panoToken = (this._panoToken || 0) + 1; // 作废进行中的全景加载
    if (this.panoramaTexture) {
      this.panoramaTexture.dispose?.();
      this.panoramaTexture = null;
    }
    this.panoramaPalette = null;
    this._clearPanoramaFloor();
    this._disposePanoramaEnv();
    this.scene.background = new THREE.Color(this.doc?.output?.background || '#F2F4F8');
    this.scene.backgroundRotation?.set?.(0, 0, 0);
    this.scene.backgroundIntensity = 1;
    this.applyLighting(this.doc?.lighting);
    this._setPanoramaGroundVisible(true);
  }

  _setPanoramaGroundVisible(visible) {
    if (this.ground) this.ground.visible = visible;
    if (this.grid) this.grid.visible = visible;
    // 全景模式：从全景地面裁出的实体地板（Basic 材质）+ 透明阴影承接面叠加投影
    if (this.panoramaFloor) this.panoramaFloor.visible = !visible;
    if (this.shadowCatcher) this.shadowCatcher.visible = !visible;
    if (this.contactShadows) for (const m of this.contactShadows) m.visible = !visible;
  }

  // ===== 高斯场景（3D Gaussian Splatting）模式 =====
  // 用 @mkkellogg/gaussian-splats-3d 的 DropInViewer 把 SHARP 生成的 .ply 高斯作为背景层
  // 加入现有 THREE.Scene，与白模人物/机位共用同一个 WebGLRenderer（不改渲染循环：
  // DropInViewer 的 onBeforeRender 会自动 viewer.update(renderer,camera)）。
  async setGaussian(opts = {}) {
    const url = typeof opts === 'string' ? opts : opts.url;
    if (!url) { this.clearGaussian(); return; }
    this.clearGaussian(false); // 先清旧场景（会递增 token），再取新 token
    const token = this._gaussToken;
    try {
      const mod = await import('@mkkellogg/gaussian-splats-3d');
      if (token !== this._gaussToken) return;
      const viewer = new mod.DropInViewer({
        sharedMemoryForWorkers: false, // 导演台 dev server 无 COOP/COEP 头，禁用 SharedArrayBuffer
        // three.js 0.187 下 GPU 深度排序（computeDistancesOnGPU）会挂起，后置 sort worker 永远收不到任务，
        // 导致 instanceCount 一直为 0、splat 不显示。改用 CPU 排序稳定可用（117 万点约几百毫秒）。
        gpuAcceleratedSort: false,
        integerBasedSort: true,
        sphericalHarmonicsDegree: 0,
        splatAlphaRemovalThreshold: 5,
        logLevel: mod.LogLevel?.Error ?? 2,
      });
      await viewer.addSplatScene(url, { splatAlphaRemovalThreshold: 5, showLoadingUI: false });
      if (token !== this._gaussToken) { viewer.dispose?.(); return; }
      // SHARP 用 OpenCV 坐标（x右/y下/z前），three 是 y 上；先绕 X 轴转 180° 翻正，
      // 再绕世界 Y 轴转 (yaw - π/2)，让高斯正前方对齐全景图中心（pano.yaw 指定的观察方向）。
      // 未传 yaw 时按 π/2（默认 -Z 前方）处理，高斯正前方保持 -Z。
      if (opts.rotation) {
        viewer.rotation.set(opts.rotation[0], opts.rotation[1], opts.rotation[2]);
      } else {
        const yaw = Number.isFinite(opts.yaw) ? opts.yaw : Math.PI / 2;
        const qX = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
        const qY = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw - Math.PI / 2);
        viewer.quaternion.copy(qY.multiply(qX));
      }
      const pos = opts.position || [0, 0, 0];
      viewer.position.set(pos[0], pos[1], pos[2]);
      const scale = opts.scale || 1;
      viewer.scale.setScalar(scale);
      viewer.traverse?.(o => { o.frustumCulled = false; });
      // DropInViewer 靠一个隐藏 callbackMesh 的 onBeforeRender 触发 splat 渲染；
      // 该 mesh 默认在原点半径 1，相机看别处时不在视锥内 → 回调不触发、splat 全黑。
      // 记录它，每帧移到相机位置（见 _syncGaussianCallback）。
      this._gaussCallback = viewer.children?.find(c => c.material?.colorWrite === false) || null;
      if (this._gaussCallback) this._gaussCallback.scale.setScalar(2);
      this.scene.add(viewer);
      this.gaussianViewer = viewer;
      // 高斯场景自带背景，隐藏全景球/实体地板/白模地面；保留人物与接触阴影
      this.scene.background = new THREE.Color(this.doc?.output?.background || '#101014');
      if (this.ground) this.ground.visible = false;
      if (this.grid) this.grid.visible = false;
      if (this.panoramaFloor) this.panoramaFloor.visible = false;
      if (this.shadowCatcher) this.shadowCatcher.visible = false;
      this.applyLighting(this.doc?.lighting);
      this.requestRender();
      this._gaussInfo = { url, count: viewer.viewer?.splatMesh?.splatCount ?? null };
    } catch (e) {
      if (token !== this._gaussToken) return;
      console.warn('[director] 高斯场景加载失败：', e?.message || e);
      this.clearGaussian();
    }
  }

  clearGaussian(resetGround = true) {
    this._gaussToken = (this._gaussToken || 0) + 1;
    if (this.gaussianViewer) {
      this.scene.remove(this.gaussianViewer);
      try { this.gaussianViewer.dispose?.(); } catch { /* ignore */ }
      this.gaussianViewer = null;
    }
    this._gaussCallback = null;
    this._gaussInfo = null;
    if (resetGround) {
      // 有全景贴图时恢复全景背景与地板/环境光，否则回退纯色背景 + 白模地面
      if (this.panoramaTexture) {
        this.scene.background = this.panoramaTexture;
        const yaw = Number.isFinite(this.doc?.panorama?.yaw) ? this.doc.panorama.yaw : Math.PI / 2;
        this.scene.backgroundRotation?.set?.(0, yaw, 0);
        this.scene.backgroundIntensity = this._panoramaBackgroundIntensity();
        this._setPanoramaEnvironment(this.panoramaTexture);
        this._setPanoramaGroundVisible(false);
      } else {
        this.scene.background = new THREE.Color(this.doc?.output?.background || '#F2F4F8');
        if (this.ground) this.ground.visible = true;
        if (this.grid) this.grid.visible = true;
      }
      this.applyLighting(this.doc?.lighting);
      this.requestRender();
    }
  }

  // 全景模式编辑器取景：把轨道相机放到人物群眼睛高度、约 3 米处看人物，
  // 避免默认俯视远景（(4,3,5)）把 1.7m 人物在巨大全景背景前显成小纸片。
  // preferredDir 为从人物群中心指向机位方向的水平向量（一般取角色正面方向），缺省从 +Z 略偏右看人物正面。
  frameActorsForPanorama(points = [], preferredDir = null) {
    const pts = (points || []).filter(p => Array.isArray(p.position));
    if (!pts.length) return;
    const cx = pts.reduce((s, p) => s + (Number(p.position[0]) || 0), 0) / pts.length;
    const cz = pts.reduce((s, p) => s + (Number(p.position[2]) || 0), 0) / pts.length;
    let radius = 0.35;
    for (const p of pts) radius = Math.max(radius, Math.hypot((p.position[0] || 0) - cx, (p.position[2] || 0) - cz));
    const dist = Math.min(6.5, Math.max(3.0, radius * 2.2 + 1.7));
    let dx = 0.12, dz = 1;
    if (Array.isArray(preferredDir) && preferredDir.length === 2) {
      const l = Math.hypot(preferredDir[0], preferredDir[1]);
      if (l > 1e-3) { dx = preferredDir[0] / l; dz = preferredDir[1] / l; }
    }
    this.camera.fov = 52;
    this.camera.position.set(cx + dx * dist, 1.5, cz + dz * dist);
    this.camera.updateProjectionMatrix();
    this.controls.target.set(cx, 0.95, cz);
    this.controls.update();
    this.requestRender();
  }

  // 高斯模式编辑器取景：从 splat 树节点算高斯世界包围盒，沿全景正前方（yaw）把相机放到场景前
  // 合适距离，让整个高斯场景与前景人物都落在画面内（避免相机插进点云里看到糊成一片）。
  frameGaussianView(yaw = Math.PI / 2, _retry = 0) {
    const viewer = this.gaussianViewer;
    const sm = viewer?.viewer?.splatMesh;
    const nodes = sm?.getSplatTree?.()?.subTrees?.[0]?.nodesWithIndexes;
    // splat 树由异步排序 worker 构建，setGaussian 返回时可能还未就绪；稍后重试几次
    if (!viewer || !nodes?.length) {
      if (_retry < 20) setTimeout(() => this.frameGaussianView(yaw, _retry + 1), 250);
      return;
    }
    viewer.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const n of nodes) {
      if (!n.center) continue;
      v.copy(n.center).applyMatrix4(sm.matrixWorld);
      box.expandByPoint(v);
    }
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(1.5, Math.hypot(size.x, size.z) / 2);
    const dist = Math.min(9, Math.max(4, radius * 1.2 + 1.2));
    // 全景正前方（相机→场景）：与 setPanorama 的 backgroundRotation yaw 一致
    const fx = Math.cos(yaw), fz = -Math.sin(yaw);
    this.camera.fov = 52;
    this.camera.position.set(center.x - fx * dist, center.y + 1.4, center.z - fz * dist);
    this.camera.updateProjectionMatrix();
    this.controls.target.set(center.x, center.y + 0.2, center.z);
    this.controls.update();
    this.requestRender();
  }

  _setupHelpers() {
    this.axes = new THREE.AxesHelper(1);
    this.axes.visible = false;
    this.scene.add(this.axes);
    this.cameraHelper = null;
  }

  setCameraHelper(camera) {
    if (this.cameraHelper) this.scene.remove(this.cameraHelper);
    if (camera) {
      this.cameraHelper = new THREE.CameraHelper(camera);
      this.scene.add(this.cameraHelper);
    }
  }

  async loadModel(assetUrl) {
    if (this.modelCache.has(assetUrl)) return this.modelCache.get(assetUrl);
    const gltf = await this.loader.loadAsync(assetUrl);
    gltf.scene.traverse(o => {
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
    });
    this.modelCache.set(assetUrl, gltf);
    return gltf;
  }

  addObject(obj3d, id) {
    obj3d.userData.__directorId = id; // 画布点击拾取：射线命中的子网格向上找所属对象 id
    this.scene.add(obj3d);
    this.objects3d.set(id, obj3d);
  }

  removeObject(id) {
    const o = this.objects3d.get(id);
    if (o) {
      if (this.transformControls?.object === o) this.transformControls.detach();
      this.scene.remove(o);
      this.objects3d.delete(id);
    }
  }

  getObject(id) { return this.objects3d.get(id); }

  // 变换框 helper 在 applyDocument 清空 children 时会被移出，需要时重新挂回（helper 自身不 dispose）
  _addTransformHelper() {
    const helper = this.transformControls?.getHelper?.();
    if (helper && helper.parent !== this.scene) this.scene.add(helper);
  }

  select(id, opts = {}) {
    this.selectedId = id;
    this._applySelection();
    this._syncTransformGizmo(opts);
  }

  // 选中高亮 + XYZ 位移拖动框开关：机位预览 / 导出成品时隐藏（编辑辅助物不进画面）
  setSelectionVisible(visible) {
    this._selectionVisible = visible;
    this._applySelection();
    this._syncTransformGizmo();
  }

  _syncTransformGizmo(opts = {}) {
    const tc = this.transformControls;
    if (!tc) return;
    const vis = this._selectionVisible !== false;
    const obj = vis && opts.allowGizmo !== false && this.selectedId
      ? this.objects3d.get(this.selectedId) : null;
    if (obj && obj.visible !== false) {
      this._addTransformHelper();
      if (tc.object !== obj) tc.attach(obj);
      tc.enabled = true;
    } else {
      if (tc.object) tc.detach();
      tc.enabled = false;
    }
    this.requestRender();
  }

  // 刚拖动完 XYZ 轴时抑制紧随其后的 click 拾取（避免拖动框附近误点取消选中）
  wasTransformDragging() {
    return !!this.transformControls?.dragging || (Date.now() - (this._lastTransformDragAt || 0)) < 200;
  }

  // 画布点击拾取：射线命中角色/道具网格 → 返回所属对象 id（忽略隐形接触阴影贴片）
  pickObject(ndcX, ndcY) {
    const targets = [...this.objects3d.values()].filter(o => o.visible !== false);
    if (!targets.length) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.renderCamera || this.camera);
    for (const hit of ray.intersectObjects(targets, true)) {
      if (hit.object.userData?.__contactShadow) continue;
      let cur = hit.object;
      while (cur) {
        if (cur.userData?.__directorId) return cur.userData.__directorId;
        cur = cur.parent;
      }
    }
    return null;
  }

  // 高亮实现：共享材质（白模统一材质）不能直接改 emissive——会串到所有共享该材质的道具。
  // 高亮时给选中对象换成带高亮的克隆材质，取消时还原。
  _applySelection() {
    const vis = this._selectionVisible !== false;
    this.objects3d.forEach((o, oid) => {
      const selected = vis && oid === this.selectedId;
      o.traverse(child => {
        if (!child.isMesh || !child.material || child.userData?.__contactShadow) return;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        if (selected) {
          if (!child.userData._hlMats) {
            child.userData._hlMats = mats;
            child.userData._origMat = child.material;
            // 保持原来的单材质/材质数组形态：SkinnedMesh 单材质若被赋成数组（无 geometry.groups）会整块不渲染
            const cloneMat = (m) => {
              const c = m.clone();
              if (c.emissive) c.emissive.setHex(0x1a2b4a);
              return c;
            };
            child.material = Array.isArray(child.material) ? mats.map(cloneMat) : cloneMat(mats[0]);
          }
        } else if (child.userData._hlMats) {
          child.material = child.userData._origMat;
          delete child.userData._hlMats;
          delete child.userData._origMat;
        }
      });
    });
  }

  resize(w, h) {
    if (!w || !h) return; // 容器折叠/窗口过渡时会短暂给出 0 尺寸，不能让 aspect 变 0（投影矩阵 NaN、拾取失效）
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.renderCamera) {
      this.renderCamera.aspect = w / h;
      this.renderCamera.updateProjectionMatrix();
    }
  }

  setFrame(frame) {
    this.currentFrame = frame;
    if (this.onFrameSelect) this.onFrameSelect(frame);
  }

  // 按需渲染：场景/相机变化后调 requestRender()，空闲时不占 GPU；
  // 播放或有待渲染帧时连续渲染，空闲自动停表。
  requestRender() {
    this._dirty = true;
    if (!this._running) { this._running = true; requestAnimationFrame(this._animate); }
  }

  play() { this.playing = true; this.requestRender(); }
  pause() { this.playing = false; }
  stop() { this.pause(); this.setFrame(0); this.requestRender(); }

  _animate(now) {
    if (this.playing) {
      // 按真实时间推进帧：rAF ≈60Hz，直接 +1 帧会变成 60fps 播放（120 帧 2 秒播完）；
      // 以 doc.fps（24fps）做时间基准，120 帧正好 5 秒
      if (this._lastTick == null) this._lastTick = now;
      const fps = (this.doc && this.doc.fps) || 24;
      this._frameAcc = (this._frameAcc || 0) + (now - this._lastTick) / 1000 * fps;
      this._lastTick = now;
      const step = Math.floor(this._frameAcc);
      if (step > 0) {
        this._frameAcc -= step;
        const total = (this.doc?.duration_frames || 96) + 1;
        this.currentFrame = (this.currentFrame + step) % total;
        if (this.onFrameSelect) this.onFrameSelect(this.currentFrame);
      }
    } else {
      this._lastTick = null;
      this._frameAcc = 0;
    }
    // 高斯场景激活时保持连续渲染：DropInViewer 的排序是异步 worker，首帧触发排序、worker 回填
    // instanceCount 后必须再渲染一帧才能画出 splat；按需渲染（只画一帧就停）会导致 splat 永远不显示。
    const hasGaussian = !!this.gaussianViewer;
    if (this.playing || this._dirty || hasGaussian) {
      this._dirty = false;
      this.controls.update();
      // 高斯 DropInViewer 的回调 mesh 必须落在当前相机视锥内才会触发 splat 渲染；
      // 每帧把它移到实际渲染相机位置，保证任意机位下高斯背景都可见。
      if (this._gaussCallback) {
        const cam = this.renderCamera || this.camera;
        this._gaussCallback.position.copy(cam.position);
        this._gaussCallback.updateMatrixWorld(true);
      }
      this.renderer.render(this.scene, this.renderCamera || this.camera);
    }
    if (this.playing || this._dirty || hasGaussian) requestAnimationFrame(this._animate);
    else this._running = false;
  }

  render() { this.requestRender(); }

  // 地面拾取：屏幕坐标（NDC，[-1,1]）→ y=planeY 水平面上的世界坐标；用于寻路点选取
  pickGround(ndcX, ndcY, planeY = 0) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
    const hit = new THREE.Vector3();
    return ray.ray.intersectPlane(plane, hit) ? [hit.x, planeY, hit.z] : null;
  }

  // 对象拾取：屏幕坐标（NDC）→ 命中的角色/道具顶层对象 id（取最近交点）；未命中返回 null
  pickObject(ndcX, ndcY) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const meshes = [];
    this.objects3d.forEach((o, id) => {
      if (!o.visible) return;
      o.traverse(c => { if (c.isMesh && c.visible) { c.__pickOwnerId = id; meshes.push(c); } });
    });
    if (!meshes.length) return null;
    const hits = ray.intersectObjects(meshes, false);
    return hits.length ? (hits[0].object.__pickOwnerId ?? null) : null;
  }

  dispose() {
    this._running = false;
    this.renderer.dispose();
  }
}
