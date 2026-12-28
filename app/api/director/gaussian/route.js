// app/api/director/gaussian/route.js
// 高斯场景生成：POST { projectId, imageUrl?, panoramaUrl?, yaw?, force? } 启动生成任务；
// imageUrl=场景参考图直接生成（无需 360° 全景）；panoramaUrl=ERP 全景裁正前方视角。
// GET ?jobId=... 轮询进度（crop / reconstruct / simplify / done / error）。
import { NextResponse } from 'next/server';
import { Projects } from '@/lib/core/index.js';
import { startGaussianJob, getGaussianJob } from '@/lib/director/gaussian.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 3600;

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const projectId = String(body?.projectId || '');
  const imageUrl = String(body?.imageUrl || '');
  const panoramaUrl = String(body?.panoramaUrl || '');
  if (!projectId || (!imageUrl && !panoramaUrl)) {
    return NextResponse.json({ error: '缺少 projectId 或图片地址（imageUrl / panoramaUrl）' }, { status: 400 });
  }
  if (!Projects.get(projectId)) {
    return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  }
  try {
    const yaw = Number.isFinite(body?.yaw) ? body.yaw : null;
    const r = startGaussianJob({ projectId, imageUrl, panoramaUrl, yaw, force: !!body?.force });
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: e.status || 500 });
  }
}

export async function GET(req) {
  const { searchParams } = new URL(req.url);
  const jobId = String(searchParams.get('jobId') || '');
  if (!jobId) return NextResponse.json({ error: '缺少 jobId' }, { status: 400 });
  const j = getGaussianJob(jobId);
  if (!j) return NextResponse.json({ error: '任务不存在或已过期' }, { status: 404 });
  return NextResponse.json(j);
}
