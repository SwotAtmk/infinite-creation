// 分镜参考图：根据分镜脚本自动推导宫格数，用本地 t2i 生成一张多宫格参考图，
// 存到素材库「其他」，并绑定到该分镜参与后续视频渲染。
import { NextResponse } from 'next/server';
import fs from 'node:fs';
import { Assets, Shots, Projects, withWriteContext, resolveProjectPath, buildGridPlan, chooseGrid, parseSubShots, gridLabel, uid } from '@/lib/core/index.js';
import { startShotGridJob } from '@/lib/agent/index.js';
import { broadcast } from '@/lib/ws.js';

export const dynamic = 'force-dynamic';

// 分镜图只要白模构图，不要真人脸/多余文字；负向词条直接交给本地 t2i 工作流。
const GRID_NEGATIVE = '写实人脸, 眼睛, 眉毛, 鼻子, 嘴巴, 牙齿, 瞳孔, 皮肤纹理, 真人照片, 电影海报, 雕塑细节, 面具, 景别缩写, CU, MS, MCU, MLS, LS, 英文文字, 数字, 时间码, 水印, logo, 重复名字, 两个相同名字';

export async function POST() {
  // 白模分镜参考功能已停用（失败方案）：不再生成白模宫格，也不再把它加入视频参考。
  return NextResponse.json({ error: '白模分镜参考功能已停用（失败方案）' }, { status: 410 });
}

async function startGrid(_req, { params }) {
  const { id, sid } = await params;
  const project = Projects.get(id);
  if (!project) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  try {
    const subs = parseSubShots(shot.sub_shots);
    const grid = chooseGrid(subs.length || 1);
    const assets = Assets.list(id);
    const characters = (shot.character_ids || [])
      .map((aid) => assets.find((a) => a.id === aid))
      .filter(Boolean)
      .map((a) => ({ name: a.name }));
    const plan = buildGridPlan({ shot, rows: grid.rows, cols: grid.cols, style: project.style, characters });
    const prompt = plan.prompt;
    const label = gridLabel(grid.rows, grid.cols);
    const name = '分镜图-镜' + (shot.idx ?? '') + '-' + label + '-' + uid().slice(0, 4);
    let asset;
    withWriteContext('POST /api/projects/:id/shots/:sid/storyboard-grid', () => {
      asset = Assets.create(id, { category: 'other', name, description: label, prompt, negative_prompt: GRID_NEGATIVE });
      Assets.update(asset.id, { status: 'generating' });
    });
    const job = startShotGridJob({
      projectId: id, shotId: sid, assetId: asset.id,
      grid, cast: plan.cast,
      onProgress: (p) => broadcast(p),
    });
    return NextResponse.json({ job, asset, grid, prompt });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

// 删除该分镜的分镜图与生图提示词：解绑、删素材行、删磁盘图片；若同一素材被别的分镜引用则只解绑。
export async function DELETE(_req, { params }) {
  const { id, sid } = await params;
  const project = Projects.get(id);
  if (!project) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  const ids = Array.isArray(shot.storyboard_grid_ids) ? shot.storyboard_grid_ids.filter(Boolean) : [];
  if (!ids.length) return NextResponse.json({ ok: true, deleted: [] });
  const allShots = Shots.list(id);
  const deleted = [];
  const kept = [];
  withWriteContext('DELETE /api/projects/:id/shots/:sid/storyboard-grid', () => {
    for (const aid of ids) {
      const asset = Assets.get(aid);
      if (!asset || asset.project_id !== id) continue;
      const usedByOther = allShots.some((s) => s.id !== sid && (s.storyboard_grid_ids || []).includes(aid));
      if (usedByOther) { kept.push(aid); continue; }
      if (asset.image_path) {
        const abs = resolveProjectPath(id, asset.image_path);
        if (abs) { try { fs.rmSync(abs, { force: true }); } catch {} }
      }
      Assets.remove(aid);
      deleted.push(aid);
    }
    Shots.update(sid, { storyboard_grid_ids: kept, video_prompt_used: '' });
  });
  return NextResponse.json({ ok: true, deleted, kept });
}
