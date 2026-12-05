// lib/director/exporter.js
// 帧导出：静帧 PNG + 预演 WebM（canvas + MediaRecorder）
// 导出分辨率：360p(640×360) / 480p(854×480)，导出时临时缩放渲染器，导出后恢复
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

  // 导出静帧 PNG（resolution: [w, h] 或 null=原尺寸）
  async exportFrame(frame, resolution) {
    const prev = this._applyResolution(resolution);
    try {
      this.renderer.render(this.scene, this.camera);
      const canvas = this.renderer.domElement;
      return new Promise((resolve) => {
        canvas.toBlob((blob) => {
          resolve(blob);
        }, 'image/png');
      });
    } finally {
      this._restoreResolution(prev);
    }
  }

  // 导出预演 WebM（resolution: [w, h] 或 null=原尺寸）
  async exportPreview(doc, fps = 24, onProgress, onFrame, resolution) {
    const prev = this._applyResolution(resolution);
    const canvas = this.renderer.domElement;
    const stream = canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    return new Promise((resolve, reject) => {
      recorder.onstop = () => {
        this._restoreResolution(prev);
        const blob = new Blob(chunks, { type: 'video/webm' });
        if (blob.size === 0) reject(new Error('录制结果为空，请重试'));
        else resolve(blob);
      };
      recorder.onerror = (e) => {
        this._restoreResolution(prev);
        reject(new Error('录制失败：' + (e.error?.message || '未知错误')));
      };
      recorder.start();
      const total = Math.max(1, doc.duration_frames || 96);
      let frame = 0;
      const tick = () => {
        try {
          if (frame > total) {
            if (recorder.state !== 'inactive') recorder.stop();
            return;
          }
          if (onFrame) onFrame(frame);
          this.renderer.render(this.scene, this.camera);
          if (onProgress) onProgress(frame, total);
        } catch (e) {
          // 之前这里只打日志然后静默 return，Promise 永不 settle → UI 卡在「开始导出」无反馈
          if (recorder.state !== 'inactive') recorder.stop();
          reject(e);
          return;
        }
        frame++;
        setTimeout(tick, 1000 / fps);
      };
      tick();
    });
  }
}
