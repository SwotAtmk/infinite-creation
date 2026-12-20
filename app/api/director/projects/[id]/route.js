// app/api/director/projects/[id]/route.js
// 导演台工程：读取 + 更新（id 走 URL 路径参数）
import { NextResponse } from 'next/server';
import { Projects } from '@/lib/core/index.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const project = Projects.get(id);
  if (!project) return NextResponse.json({ error: '工程不存在' }, { status: 404 });
  let doc = null;
  const rawCtx = project.context;
  const ctx = typeof rawCtx === 'string' ? safeParse(rawCtx) : (rawCtx || {});
  doc = ctx.directorDocument || null;
  return NextResponse.json({ id: project.id, name: project.name, document: doc });
}

function safeParse(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

export async function PUT(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const project = Projects.get(id);
  if (!project) return NextResponse.json({ error: '工程不存在' }, { status: 404 });
  const doc = body.document;
  if (!doc) return NextResponse.json({ error: '缺少 document' }, { status: 400 });
  const rawCtx = project.context;
  const ctx = typeof rawCtx === 'string' ? safeParse(rawCtx) : (rawCtx || {});
  ctx.directorDocument = doc;
  // Projects.update 内部会再 JSON.stringify 一次，这里必须传对象而不是字符串，
  // 否则库里 context 变成双重编码，下次 GET 解出来是字符串 → directorDocument 丢失
  Projects.update(id, { context: ctx });
  return NextResponse.json({ ok: true });
}
