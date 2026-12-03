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
    const { ambient_intensity, key_intensity, key_direction } = this.doc.lighting;
    this.ambient = new THREE.AmbientLight(0xffffff, ambient_intensity);
    this.scene.add(this.ambient);
    const [dx, dy, dz] = key_direction;
    const len = Math.hypot(dx, dy, dz) || 1;
    this.key = new THREE.DirectionalLight(0xffffff, key_intensity);
    this.key.position.set(dx / len * 8, dy / len * 8 + 2, dz / len * 8);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.camera.near = 0.1;
    this.key.shadow.camera.far = 30;
    this.key.shadow.camera.left = -5;
    this.key.shadow.camera.right = 5;
    this.key.shadow.camera.top = 5;
    this.key.shadow.camera.bottom = -5;
    this.scene.add(this.key);
    const hemi = new THREE.HemisphereLight(0xb0c4de, 0x3a3a2a, 0.15);
    this.scene.add(hemi);
  }

  _setupGround() {
    const grid = new THREE.GridHelper(20, 40, 0x333844, 0x222630);
    this.scene.add(grid);
    const groundGeo = new THREE.PlaneGeometry(40, 40);
    const groundMat = new THREE.ShadowMaterial({ opacity: 0.3 });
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
    this.objects3d.forEach((o, oid) => {
      o.traverse(child => {
        if (child.isMesh && child.material) {
          if (child.material.emissive) {
            child.material.emissive.setHex(oid === id ? 0x222244 : 0x000000);
          }
        }
      });
    });
  }

  resize(w, h) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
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

  _animate() {
    if (this.playing) {
      this.currentFrame = (this.currentFrame + 1) % (this.doc.duration_frames + 1);
      if (this.onFrameSelect) this.onFrameSelect(this.currentFrame);
    }
    if (this.playing || this._dirty) {
      this._dirty = false;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    }
    if (this.playing || this._dirty) requestAnimationFrame(this._animate);
    else this._running = false;
  }

  render() { this.requestRender(); }

  dispose() {
    this._running = false;
    this.renderer.dispose();
  }
}
