// app/api/director/panorama/route.js
// 场景图全景模式：POST { projectId, assetId, force? }
// 读取场景资产参考图 → 调用 Qwen-Image 2.1 + Pano360 LoRA 生成单张 2:1 等距柱状 360° 全景图 → 返回 panorama 路径。
import { NextResponse } from 'next/server';
import { Projects, Assets } from '@/lib/core/index.js';
import { generateScenePanorama } from '@/lib/director/panorama.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 3600;

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const projectId = String(body?.projectId || '');
  const assetId = String(body?.assetId || '');
  if (!projectId || !assetId) return NextResponse.json({ error: '缺少 projectId 或 assetId' }, { status: 400 });
  if (!Projects.get(projectId)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const asset = Assets.get(assetId);
  if (!asset || asset.project_id !== projectId) return NextResponse.json({ error: '场景资产不存在' }, { status: 404 });
  if (asset.category !== 'scene') return NextResponse.json({ error: '该资产不是场景资产' }, { status: 400 });

  try {
    const r = await generateScenePanorama({ projectId, assetId, force: !!body?.force });
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json(
      { error: e.message, code: e.code || 'PANORAMA_FAILED' },
      { status: e.status || 500 },
    );
  }
}
