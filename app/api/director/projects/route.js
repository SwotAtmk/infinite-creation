// app/api/director/projects/route.js
// 导演台工程：列表 + 新建
import { NextResponse } from 'next/server';
import { Projects } from '@/lib/core/index.js';
import { defaultDocument } from '@/lib/director/schema.js';

export const dynamic = 'force-dynamic';

export async function GET(req) {
  const url = new URL(req.url);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const pageSize = Math.max(1, Number(url.searchParams.get('pageSize')) || 10);
  const all = Projects.list().filter(p => p.type === 'director');
  const start = (page - 1) * pageSize;
  const items = all.slice(start, start + pageSize).map(p => ({
    id: p.id, name: p.name, type: p.type,
    updatedAt: p.updated_at,
  }));
  return NextResponse.json({ items, total: all.length });
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const name = body.name || '新导演台工程';
  const doc = body.document || defaultDocument();
  // Projects.create 内部会再 JSON.stringify 一次，这里必须传对象，避免双重编码
  const project = Projects.create({ name, type: 'director', context: { directorDocument: doc } });
  return NextResponse.json({ id: project.id, document: doc });
}
