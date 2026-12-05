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
    return new Promise((resolve, reject) => {
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        if (blob.size === 0) reject(new Error('录制结果为空，请重试'));
        else resolve(blob);
      };
      recorder.onerror = (e) => reject(new Error('录制失败：' + (e.error?.message || '未知错误')));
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
