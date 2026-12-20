// lib/director/scene.js
// Three.js 场景引擎：初始化、渲染循环、灯光、网格地面
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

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
  applyLighting(lighting) {
    if (!this.ambient || !this.key) return;
    const l = lighting || {};
    this.ambient.intensity = Math.max(l.ambient_intensity ?? 0.55, 0.35);
    this.key.intensity = Math.max(l.key_intensity ?? 1.1, 0.8);
    const [dx, dy, dz] = l.key_direction || [0.55, -0.85, 0.35];
    const len = Math.hypot(dx, dy, dz) || 1;
    // 取反：光线朝 (-y) 照 → 光源在 +y 高处
    this.key.position.set(-dx / len * 8, Math.max(3, -dy / len * 8), -dz / len * 8);
    // 半球光与补光：随环境光小幅变化、不随主光放大，保证背光面不死黑又不过曝
    this.hemi.intensity = Math.min(0.75, 0.5 + (l.ambient_intensity ?? 0.85) * 0.2);
    this.fill.intensity = Math.min(0.55, 0.25 + (l.key_intensity ?? 1.6) * 0.15);
    this.fill.position.set(dx / len * 7, 5, dz / len * 7);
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
    this.grid = grid;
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
    this.scene.add(obj3d);
    this.objects3d.set(id, obj3d);
  }

  removeObject(id) {
    const o = this.objects3d.get(id);
    if (o) { this.scene.remove(o); this.objects3d.delete(id); }
  }

  getObject(id) { return this.objects3d.get(id); }

  select(id) {
    this.selectedId = id;
    this._applySelection();
  }

  // 选中高亮开关：机位预览 / 导出成品时隐藏（编辑辅助物不进画面）
  setSelectionVisible(visible) {
    this._selectionVisible = visible;
    this._applySelection();
  }

  // 高亮实现：共享材质（白模统一材质）不能直接改 emissive——会串到所有共享该材质的道具。
  // 高亮时给选中对象换成带高亮的克隆材质，取消时还原。
  _applySelection() {
    const vis = this._selectionVisible !== false;
    this.objects3d.forEach((o, oid) => {
      const selected = vis && oid === this.selectedId;
      o.traverse(child => {
        if (!child.isMesh || !child.material) return;
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        if (selected) {
          if (!child.userData._hlMats) {
            child.userData._hlMats = mats;
            child.userData._origMat = child.material;
            child.material = mats.map(m => {
              const c = m.clone();
              if (c.emissive) c.emissive.setHex(0x1a2b4a);
              return c;
            });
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
    if (this.playing || this._dirty) {
      this._dirty = false;
      this.controls.update();
      this.renderer.render(this.scene, this.renderCamera || this.camera);
    }
    if (this.playing || this._dirty) requestAnimationFrame(this._animate);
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

  dispose() {
    this._running = false;
    this.renderer.dispose();
  }
}
