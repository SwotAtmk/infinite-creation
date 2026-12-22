// set_storyboard 的 chapter 三级回退（PR #36）回归测试：
// 分镜内 chapter → 顶层 args.chapter → ctx.chapter。
// 通过真实 runTool 走完整链路（参数白名单 + 章节解析），落库后用 Shots.list 验证归属。
// 环境变量必须在动态 import 之前设置：config.js 在模块加载时读取 IC_DATA_DIR/IC_CONFIG。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-set-storyboard-test-'));
process.env.IC_DATA_DIR = tmp; // 单测在临时目录里建库，避免污染真实 data/ic.db
process.env.IC_CONFIG = path.join(tmp, 'config.json'); // 不存在 → 全默认配置（强制 SQLite）
process.env.IC_DB = 'sqlite';

const { runTool } = await import('../lib/agent/tools.js');
const { Projects, Chapters, Shots } = await import('../lib/core/index.js');

let projectId;

before(() => {
  const p = Projects.create({ name: 'set-storyboard-chapter-test' });
  projectId = p.id;
  // Projects.create 默认自带第1章；缺哪章补哪章，避免标题重复被拒
  const titles = new Set(Chapters.list(projectId).map((c) => c.title));
  for (const t of ['第1章', '第2章']) {
    if (!titles.has(t)) Chapters.create(projectId, { title: t });
  }
});

function makeCtx(chapter) {
  return {
    projectId,
    project: Projects.get(projectId),
    chapter: chapter || '',
    renderDisabled: true, // 创作阶段不碰渲染：兜底只检测不生成，测试环境也没有 ComfyUI
    report() {},
  };
}

const shot = (extra = {}) => ({ visual: '一扇旧木门缓缓打开，门外是雨后的街道', ...extra });
const chapterOf = (idx) => [...new Set(Shots.list(projectId).filter((s) => s.idx === idx).map((s) => s.chapter))];

test('顶层 chapter（标题）生效：整批分镜同属一章', async () => {
  const out = await runTool(makeCtx(), 'set_storyboard', {
    chapter: '第1章',
    shots: [shot({ idx: 1 })],
  });
  assert.ok(out.startsWith('分镜已写入'), out);
  assert.deepEqual(chapterOf(1), ['第1章']);
});

test('顶层 chapter（章节 id）生效：传 id 归到对应标题章', async () => {
  const ch2 = Chapters.list(projectId).find((c) => c.title === '第2章');
  assert.ok(ch2, '第2章应存在');
  const out = await runTool(makeCtx(), 'set_storyboard', {
    chapter: ch2.id,
    shots: [shot({ idx: 1 })],
  });
  assert.ok(out.startsWith('分镜已写入'), out);
  assert.deepEqual(chapterOf(1), ['第1章', '第2章']);
});

test('分镜内 chapter 优先于顶层 chapter', async () => {
  await runTool(makeCtx(), 'set_storyboard', {
    chapter: '第1章',
    shots: [shot({ idx: 2, chapter: '第2章' })],
  });
  assert.deepEqual(chapterOf(2), ['第2章']);
});

test('顶层 chapter 优先于 ctx.chapter（Agent 运行时当前章节）', async () => {
  await runTool(makeCtx('第1章'), 'set_storyboard', {
    chapter: '第2章',
    shots: [shot({ idx: 2 })],
  });
  assert.deepEqual(chapterOf(2), ['第2章']);
});

test('三级全缺（顶层/分镜内/ctx.chapter 都没有）→ 拒绝写入', async () => {
  await assert.rejects(
    () => runTool(makeCtx(), 'set_storyboard', { shots: [shot({ idx: 99 })] }),
    (e) => /分镜缺少 chapter/.test(e.message),
  );
  assert.equal(Shots.list(projectId).some((s) => s.idx === 99), false);
});
