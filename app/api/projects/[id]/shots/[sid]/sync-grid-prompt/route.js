// 把「分镜图提示词」同步进该分镜的视频提示词：
// - 分镜提示词本身存在素材库 asset.prompt（由前端 PATCH assets 保存）
// - 这里只维护视频提示词里的【分镜提示词】…【/分镜提示词】区块，
//   保留 LLM 生成的原有画面/台词/声音描述，不整段覆盖。
import { NextResponse } from 'next/server';
import { Shots, withWriteContext } from '@/lib/core/index.js';

export const dynamic = 'force-dynamic';

const BLOCK_RE = /[；;]?\s*【分镜提示词】[\s\S]*?【\/分镜提示词】/g;

export async function POST(req, { params }) {
  const { id, sid } = await params;
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const prompt = String(body?.prompt ?? '').trim();

  return withWriteContext('POST /api/projects/:id/shots/:sid/sync-grid-prompt', async () => {
    const cur = String(shot.video_prompt || '');
    // 先清掉旧区块，避免多次点击后重复堆叠
    const cleaned = cur.replace(BLOCK_RE, '').replace(/[；;]\s*$/, '').trim();
    const block = prompt ? '【分镜提示词】' + prompt + '【/分镜提示词】' : '';
    const next = block ? (cleaned ? cleaned + '；' + block : block) : cleaned;
    const updated = Shots.update(sid, { video_prompt: next, video_prompt_used: '' });
    return NextResponse.json({ ok: true, video_prompt: updated.video_prompt });
  });
}
