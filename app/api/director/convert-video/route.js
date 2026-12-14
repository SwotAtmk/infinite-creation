// 导演台导出转码：浏览器 MediaRecorder 录到的可能是 webm/vp9（Chromium 系没有 H.264 编码器，
// 「video/mp4」也只是 VP9 套 MP4 壳）。统一上传到这里用项目内置 ffmpeg 转成真 H.264 MP4。
// 不做兜底：转码失败直接报错，绝不把 webm 内容当 mp4 返回。
import { NextResponse } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFfmpeg } from '@/lib/core/ffmpeg.js';

const MAX_BYTES = 300 * 1024 * 1024; // 300MB 上限（360p/480p 预演远小于此）

export async function POST(request) {
  // 导出帧率：前端选定的导出 fps（6/12/24）。MediaRecorder 录的 webm 时间基是毫秒（1/1000），
  // ffmpeg 猜帧率会猜成 1000fps，必须用 -r 强制输出帧率，元数据才正确。
  const url = new URL(request.url);
  const fps = Math.max(1, Math.min(60, Number(url.searchParams.get('fps')) || 24));

  let buf;
  try {
    buf = Buffer.from(await request.arrayBuffer());
  } catch {
    return NextResponse.json({ error: '请求体读取失败' }, { status: 400 });
  }
  if (!buf || buf.length === 0) return NextResponse.json({ error: '上传内容为空' }, { status: 400 });
  if (buf.length > MAX_BYTES) return NextResponse.json({ error: '文件过大（>300MB）' }, { status: 413 });

  const tag = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const inPath = path.join(os.tmpdir(), `ic-director-in-${tag}`);
  const outPath = path.join(os.tmpdir(), `ic-director-out-${tag}.mp4`);
  fs.writeFileSync(inPath, buf);
  try {
    // 只转视频轨（预演无声），libx264 + yuv420p + faststart，任何播放器可播
    // -r fps：强制输出帧率，修 webm 毫秒时间基导致的 1000fps 元数据错误
    await runFfmpeg([
      '-y', '-loglevel', 'error',
      '-i', inPath,
      '-r', String(fps),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-an', outPath,
    ], { timeoutMs: 120_000 });
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error('ffmpeg 未产出文件');
    }
    const data = fs.readFileSync(outPath);
    return new Response(data, {
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Disposition': 'attachment; filename="director-preview.mp4"',
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    return NextResponse.json({ error: '服务端转码失败：' + (e.message || '未知错误') }, { status: 502 });
  } finally {
    try { fs.unlinkSync(inPath); } catch { /* ignore */ }
    try { fs.unlinkSync(outPath); } catch { /* ignore */ }
  }
}
