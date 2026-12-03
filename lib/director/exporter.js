// lib/director/exporter.js
// 帧导出：静帧 PNG + 预演 WebM（canvas + MediaRecorder）
export class Exporter {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
  }

  // 导出静帧 PNG
  async exportFrame(frame) {
    this.renderer.render(this.scene, this.camera);
    const canvas = this.renderer.domElement;
    return new Promise((resolve) => {
      canvas.toBlob((blob) => {
        resolve(blob);
      }, 'image/png');
    });
  }

  // 导出预演 WebM
  async exportPreview(doc, fps = 24, onProgress, onFrame) {
    const canvas = this.renderer.domElement;
    const stream = canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    return new Promise((resolve) => {
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        resolve(blob);
      };
      recorder.start();
      const total = doc.duration_frames;
      let frame = 0;
      const tick = () => {
        if (frame > total) {
          recorder.stop();
          return;
        }
        if (onFrame) onFrame(frame);
        this.renderer.render(this.scene, this.camera);
        if (onProgress) onProgress(frame, total);
        frame++;
        setTimeout(tick, 1000 / fps);
      };
      tick();
    });
  }
}
