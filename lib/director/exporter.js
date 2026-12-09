// lib/director/exporter.js
// 帧导出：静帧 PNG + 预演 WebM（canvas + MediaRecorder）
// 导出分辨率：360p(640×360) / 480p(854×480)，导出时临时缩放渲染器，导出后恢复
import * as THREE from 'three';

// 录制编码降级：优先 VP9，其次 VP8，再退到纯 webm / mp4。
// 部分浏览器（或无专利解码器的 Chromium）不支持 VP9，直接 new MediaRecorder 会抛
// 「video/webm;codecs=vp9 indicates an unsupported codec」
function pickRecorderMime() {
  const candidates = [
    'video/mp4;codecs=h264',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mime of candidates) {
    try {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return mime;
    } catch (e) { /* ignore */ }
  }
  return '';
}

// 深度材质：把场景整体按线性深度渲染成灰度（近处亮、远处暗），背景清黑
// range: [sceneNear, sceneFar] 场景实际深度范围（按场景内容归一化，保证对比度），缺省回退相机 near/far
function makeDepthMaterial(range) {
  const [near, far] = range || [0.1, 100];
  return new THREE.ShaderMaterial({
    uniforms: {
      uNear: { value: near },
      uFar: { value: far },
    },
    vertexShader: `
      varying float vDepth;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }`,
    fragmentShader: `
      uniform float uNear; uniform float uFar;
      varying float vDepth;
      void main() {
        float z = clamp((vDepth - uNear) / max(uFar - uNear, 0.0001), 0.0, 1.0);
        gl_FragColor = vec4(vec3(z), 1.0);
      }`,
  });
}

// 场景实际深度范围（相对相机）：用包围球近似。
// 直接用 camera.far（常见 100+）会把场景内容挤到灰度最底端 → 深度图几乎全黑不可用
function computeSceneDepthRange(scene, camera) {
  try {
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene);
    if (box.isEmpty()) return null;
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    const dist = camera.position.distanceTo(sphere.center);
    const r = Math.max(sphere.radius, 0.001);
    let near = Math.max(dist - r, 0.01);
    let far = dist + r;
    if (far - near < 0.5) far = near + 0.5; // 范围过窄时兜底
    return [near, far];
  } catch (e) {
    return null;
  }
}

// 进入深度渲染：换深度材质、清背景、隐藏网格/线框等辅助物，退出时全部恢复
function enterDepth(scene, renderer, camera) {
  const depthMat = makeDepthMaterial(computeSceneDepthRange(scene, camera));
  const prev = {
    override: scene.overrideMaterial,
    background: scene.background,
    clearColor: renderer.getClearColor(new THREE.Color()),
    clearAlpha: renderer.getClearAlpha(),
    hidden: [],
  };
  scene.overrideMaterial = depthMat;
  scene.background = null;
  renderer.setClearColor(0x000000, 1); // 深度图背景纯黑（不透明，避免视频带 alpha 通道）
  scene.traverse(o => {
    const isHelper = o.type === 'GridHelper' || o.type === 'CameraHelper' ||
      (o.material && (o.material.isLineBasicMaterial || o.material.isLineDashedMaterial));
    if (isHelper && o.visible) { prev.hidden.push(o); o.visible = false; }
  });
  return { depthMat, prev };
}

function exitDepth(scene, renderer, state) {
  scene.overrideMaterial = state.prev.override;
  scene.background = state.prev.background;
  renderer.setClearColor(state.prev.clearColor, state.prev.clearAlpha);
  state.prev.hidden.forEach(o => { o.visible = true; });
}

export class Exporter {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
  }

  // 临时切换导出分辨率（pixelRatio=1，画布 buffer 精确等于目标尺寸）
  _applyResolution(resolution) {
    if (!resolution) return null;
    const [w, h] = resolution;
    const renderer = this.renderer;
    const prev = {
      size: [renderer.domElement.width, renderer.domElement.height],
      pixelRatio: renderer.getPixelRatio(),
      aspect: this.camera.aspect,
    };
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    return prev;
  }

  _restoreResolution(prev) {
    if (!prev) return;
    const renderer = this.renderer;
    renderer.setPixelRatio(prev.pixelRatio);
    renderer.setSize(prev.size[0], prev.size[1], false);
    this.camera.aspect = prev.aspect;
    this.camera.updateProjectionMatrix();
  }

  // 导出静帧 PNG（resolution: [w, h] 或 null=原尺寸；depth=true 导出深度灰度图）
  async exportFrame(frame, resolution, depth) {
    const prev = this._applyResolution(resolution);
    const ds = depth ? enterDepth(this.scene, this.renderer, this.camera) : null;
    try {
      this.renderer.render(this.scene, this.camera);
      const canvas = this.renderer.domElement;
      return new Promise((resolve) => {
        canvas.toBlob((blob) => {
          resolve(blob);
        }, 'image/png');
      });
    } finally {
      if (ds) exitDepth(this.scene, this.renderer, ds);
      this._restoreResolution(prev);
    }
  }

  // 导出预演 WebM（resolution: [w, h] 或 null=原尺寸）
  // fps = 导出视频帧率（帧/秒）；场景帧率取 doc.fps（默认 24），fps < 场景帧率时按比例抽样：
  // 场景 24fps、导出 6fps → 每 4 个场景帧取 1 帧，导出视频保持正常速度
  async exportPreview(doc, fps = 24, onProgress, onFrame, resolution) {
    const prev = this._applyResolution(resolution);
    const canvas = this.renderer.domElement;
    const stream = canvas.captureStream(fps);
    const mime = pickRecorderMime();
    const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    return new Promise((resolve, reject) => {
      recorder.onstop = () => {
        this._restoreResolution(prev);
        const blob = new Blob(chunks, { type: mime ? mime.split(';')[0] : 'video/webm' });
        if (blob.size === 0) reject(new Error('录制结果为空，请重试'));
        else resolve(blob);
      };
      recorder.onerror = (e) => {
        this._restoreResolution(prev);
        reject(new Error('录制失败：' + (e.error?.message || '未知错误')));
      };
      recorder.start();
      const sceneFps = doc.fps || 24;
      const full = Math.max(1, doc.duration_frames || 96);
      const step = sceneFps / fps; // 每个输出帧对应的场景帧数（24fps 场景导出 6fps → step=4）
      const total = Math.max(1, Math.ceil(full / step));
      let out = 0;
      const tick = () => {
        try {
          if (out >= total) {
            if (recorder.state !== 'inactive') recorder.stop();
            return;
          }
          const sceneFrame = Math.min(full - 1, Math.round(out * step));
          if (onFrame) onFrame(sceneFrame);
          this.renderer.render(this.scene, this.camera);
          if (onProgress) onProgress(out + 1, total);
        } catch (e) {
          // 之前这里只打日志然后静默 return，Promise 永不 settle → UI 卡在「开始导出」无反馈
          if (recorder.state !== 'inactive') recorder.stop();
          reject(e);
          return;
        }
        out++;
        setTimeout(tick, 1000 / fps);
      };
      tick();
    });
  }

  // 导出深度版预演 WebM：深度灰度材质逐帧录制，导出后恢复常规材质并补一帧颜色画面
  async exportDepthPreview(doc, fps = 24, onProgress, onFrame, resolution) {
    const prev = this._applyResolution(resolution);
    const scene = this.scene;
    const ds = enterDepth(scene, this.renderer, this.camera);
    const canvas = this.renderer.domElement;
    const stream = canvas.captureStream(fps);
    const mime = pickRecorderMime();
    const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    const restore = () => {
      exitDepth(scene, this.renderer, ds);
      this._restoreResolution(prev);
      this.renderer.render(this.scene, this.camera); // 恢复颜色画面
    };
    return new Promise((resolve, reject) => {
      recorder.onstop = () => {
        restore();
        const blob = new Blob(chunks, { type: mime ? mime.split(';')[0] : 'video/webm' });
        if (blob.size === 0) reject(new Error('录制结果为空，请重试'));
        else resolve(blob);
      };
      recorder.onerror = (e) => {
        restore();
        reject(new Error('录制失败：' + (e.error?.message || '未知错误')));
      };
      recorder.start();
      const sceneFps = doc.fps || 24;
      const full = Math.max(1, doc.duration_frames || 96);
      const step = sceneFps / fps; // 每个输出帧对应的场景帧数（24fps 场景导出 6fps → step=4）
      const total = Math.max(1, Math.ceil(full / step));
      let out = 0;
      const tick = () => {
        try {
          if (out >= total) {
            if (recorder.state !== 'inactive') recorder.stop();
            return;
          }
          const sceneFrame = Math.min(full - 1, Math.round(out * step));
          if (onFrame) onFrame(sceneFrame);
          this.renderer.render(this.scene, this.camera);
          if (onProgress) onProgress(out + 1, total);
        } catch (e) {
          if (recorder.state !== 'inactive') recorder.stop();
          reject(e);
          return;
        }
        out++;
        setTimeout(tick, 1000 / fps);
      };
      tick();
    });
  }
}
