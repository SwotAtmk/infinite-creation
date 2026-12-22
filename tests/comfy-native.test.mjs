// 原生 ComfyUI 授权接口的集成测试：覆盖 comfyui.js 用到的全部接口。
// 需设置 H3_API_KEY（可选 H3_BASE_URL）才会真正执行；未设置时自动跳过。
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  checkComfyUI, getObjectInfo, uploadToInput, queuePrompt, getHistory, getPromptStatus,
  interrupt, deleteQueued, freeComfy, downloadOutput,
} from '../lib/core/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const BASE = process.env.H3_BASE_URL || 'http://60.191.14.5:8192';
const KEY = (process.env.H3_API_KEY || '').trim();
const skip = !KEY;
const log = (...a) => console.log('    [log]', ...a);

let submittedPromptId = null;

test('1. GET /system_stats（checkComfyUI）', { skip }, async () => {
  const r = await checkComfyUI(BASE, KEY);
  log('ok=', r.ok, '| comfyui=', r.system, '| device=', r.device);
  assert.equal(r.ok, true, r.error);
});

test('2. GET /object_info（getObjectInfo）', { skip }, async () => {
  const j = await getObjectInfo(BASE, KEY);
  log('节点总数=', Object.keys(j).length);
  assert.ok(j.SP8EasyGenerateVideo || j.MiniMaxH3Easy, '应包含 H3 节点');
});

test('3. POST /upload/image（uploadToInput）', { skip }, async (t) => {
  const files = ['顾忻杳_4588778e.png', '角色参考音色 (1).wav'];
  const missing = files.filter((f) => !fs.existsSync(path.join(ROOT, f)));
  if (missing.length) {
    t.skip('缺少本地素材文件：' + missing.join(', '));
    return;
  }
  for (const f of files) {
    const r = await uploadToInput(BASE, path.join(ROOT, f), f, KEY);
    log('上传', f, '=>', JSON.stringify(r));
    assert.equal(r.name, f);
    assert.equal(r.type, 'input');
  }
});

test('4. POST /prompt（queuePrompt）', { skip }, async () => {
  const wf = JSON.parse(fs.readFileSync(path.join(ROOT, 'comfy-workflow.json'), 'utf8'));
  const r = await queuePrompt(BASE, wf, 'ic-test-' + Date.now(), KEY);
  submittedPromptId = r.prompt_id;
  log('prompt_id=', r.prompt_id, '| node_errors=', JSON.stringify(r.node_errors || {}));
  assert.ok(r.prompt_id);
  assert.deepEqual(r.node_errors || {}, {});
});

test('5. GET /history/{id}（getHistory）', { skip }, async () => {
  const h = await getHistory(BASE, submittedPromptId, KEY);
  log('history=', h && h[submittedPromptId] ? '有记录 status=' + (h[submittedPromptId].status?.status_str) : '空（排队/执行中，正常）');
  assert.ok(h === null || typeof h === 'object');
});

test('6. GET /queue（经 getPromptStatus）', { skip }, async () => {
  const s = await getPromptStatus(BASE, submittedPromptId, KEY);
  log('任务状态=', s.status);
  assert.ok(['running', 'done', 'not_found'].includes(s.status));
});

test('7. POST /queue delete（deleteQueued 取消排队任务）', { skip }, async () => {
  const wf = JSON.parse(fs.readFileSync(path.join(ROOT, 'comfy-workflow.json'), 'utf8'));
  const r = await queuePrompt(BASE, wf, 'ic-del-' + Date.now(), KEY);
  await deleteQueued(BASE, [r.prompt_id], KEY);
  log('已提交并删除排队任务', r.prompt_id);
  assert.ok(r.prompt_id);
});

test('8. POST /interrupt（interrupt 中断当前任务）', { skip }, async () => {
  const r = await interrupt(BASE, KEY);
  log('返回=', JSON.stringify(r));
  assert.ok(r !== undefined);
});

test('9. POST /free（freeComfy 释放显存）', { skip }, async () => {
  const r = await freeComfy(BASE, KEY);
  log('返回=', JSON.stringify(r));
  assert.ok(r !== undefined);
});

test('10. GET /view（downloadOutput）', { skip }, async () => {
  await assert.rejects(
    () => downloadOutput(BASE, { filename: '__not_exist__.mp4', subfolder: '', type: 'output' }, KEY),
    /下载输出失败/,
    '不存在的文件应抛「下载输出失败」',
  );
  log('/view 鉴权通过，不存在的文件正确报错');
});
