// app/api/director/recognize/route.js
// AI 识图导入：上传图片 → LLM 分析 → 生成 reveric.director 文档
import { NextResponse } from 'next/server';
import { recognizeToDirectorDoc } from '@/lib/director/recognize.js';

export const dynamic = 'force-dynamic';

export async function POST(req) {
  const formData = await req.formData().catch(() => null);
  if (!formData) return NextResponse.json({ error: '需要 multipart/form-data' }, { status: 400 });
  const image = formData.get('image');
  if (!image) return NextResponse.json({ error: '缺少 image 文件' }, { status: 400 });
  const buf = Buffer.from(await image.arrayBuffer());
  try {
    const doc = await recognizeToDirectorDoc(buf, image.type || 'image/png');
    return NextResponse.json({ document: doc });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
