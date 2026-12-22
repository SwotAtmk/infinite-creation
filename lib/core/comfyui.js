import fs from 'node:fs';
import { normBaseUrl, sleep } from './utils.js';
import { logger } from './logger.js';

// —— ComfyUI HTTP 调用超时兜底 ——
// 背景：ComfyUI 进程可能「假死」——TCP 连接还挂着，但前端永不响应。此时无超时的 fetch
// 会永远 pending，generate() 的 deadline 兜底就卡死在 await getHistory() 里，分钟级
// 超时形同虚设 → 任务永不结束 → project.status 永远是 running → 前端「停止」按钮常亮。
// 所以这里所有 fetch 统一挂 AbortSignal.timeout：端点假死时 fetch 会按时抛错，
// getHistory/getQueue 吞错继续轮询直到 deadline，queuePrompt/downloadOutput/freeComfy
// 则直接抛给上层收尾成 failed，保证生成任务必然在有界时间内结束。
const HTTP_TIMEOUT = {
  poll: 15_000,          // /history /queue 轮询：本地回环正常 <50ms，15s 只可能是假死
  queue: 30_000,         // 提交工作流 /prompt（工作流可能有大量文本节点）
  upload: 60_000,        // 上传参考图/音频
  download: 5 * 60_000,  // 下载产物视频/音频（可达数百 MB）
  free: 30_000,          // /free 释放显存
  objectInfo: 30_000,    // /object_info
};

// ComfyUI 连接失败（未启动/端口错/中间断连）时 undici 只抛 "fetch failed"，对用户毫无信息量。
// 统一包一层：补上目标地址与排查提示，原始错误附在末尾。
async function comfyFetch(url, opts) {
  try {
    return await fetch(url, opts);
  } catch (e) {
    // 超时和「连不上」是两回事：假死（TCP 通、不回应）说成「请确认 ComfyUI 已启动」会把用户
    // 引去重启一个本来就活着的服务；连接被拒才是真的没启动。
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new Error('ComfyUI 响应超时（' + url + '）：连接正常但服务未按时响应，可能正在加载模型或排队。');
    }
    throw new Error('无法连接 ComfyUI（' + url + '），请确认 ComfyUI 已启动、地址端口正确。原始错误：' + (e?.message || e));
  }
}

function authHeaders(apiKey) {
  const k = String(apiKey || '').trim();
  return k ? { Authorization: 'Bearer ' + k } : {};
}

export async function uploadToInput(baseUrl, localPath, filename, apiKey) {
  const buf = fs.readFileSync(localPath);
  logger.debug('上传文件到 ComfyUI input', { filename, bytes: buf.length });
  const form = new FormData();
  form.append('image', new Blob([buf]), filename);
  form.append('type', 'input');
  form.append('overwrite', 'true');
  const res = await comfyFetch(normBaseUrl(baseUrl) + '/upload/image', { method: 'POST', body: form, headers: authHeaders(apiKey), signal: AbortSignal.timeout(HTTP_TIMEOUT.upload) });
  if (!res.ok) throw new Error('上传到 ComfyUI 失败 ' + res.status + ': ' + (await res.text()).slice(0, 300));
  return res.json();
}

export async function queuePrompt(baseUrl, workflow, clientId, apiKey) {
  logger.debug('ComfyUI 提交工作流', { nodes: Object.keys(workflow).length });
  const res = await comfyFetch(normBaseUrl(baseUrl) + '/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) },
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT.queue),
  });
  if (!res.ok) throw new Error('提交工作流失败 ' + res.status + ': ' + (await res.text()).slice(0, 500));
  const body = await res.json();
  if (body?.error) {
    throw new Error('ComfyUI 校验失败: ' + JSON.stringify(body.error).slice(0, 800) + (body?.node_errors ? ' ' + JSON.stringify(body.node_errors).slice(0, 500) : ''));
  }
  return body;
}

export async function getHistory(baseUrl, promptId, apiKey) {
  try {
    const res = await comfyFetch(normBaseUrl(baseUrl) + '/history/' + promptId, { headers: authHeaders(apiKey), signal: AbortSignal.timeout(HTTP_TIMEOUT.poll) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

async function getQueue(baseUrl, apiKey) {
  try {
    const res = await comfyFetch(normBaseUrl(baseUrl) + '/queue', { headers: authHeaders(apiKey), signal: AbortSignal.timeout(HTTP_TIMEOUT.poll) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

export async function getPromptStatus(baseUrl, promptId, apiKey) {
  if (!promptId) return { status: 'not_found' };
  const h = await getHistory(baseUrl, promptId, apiKey);
  if (h && h[promptId]) {
    const entry = h[promptId];
    if (entry.status?.status_str === 'error') return { status: 'error', entry };
    return { status: 'done', entry, outputs: collectOutputs(entry.outputs) };
  }
  const q = await getQueue(baseUrl, apiKey);
  const inQueue = (q?.queue_running || []).concat(q?.queue_pending || []).some((it) => it?.[1] === promptId);
  if (inQueue) return { status: 'running' };
  return { status: 'not_found' };
}

const VIDEO_EXT = /\.(mp4|webm|mov|avi|mkv|m4v|gif)$/i;

// 从 history.outputs 收集产物，正确区分图片/视频/音频（视频节点可能挂在 images 键下）
export function collectOutputs(outputs) {
  const result = [];
  for (const nodeOut of Object.values(outputs || {})) {
    const animated = Array.isArray(nodeOut?.animated) ? nodeOut.animated : [];
    for (const kind of ['images', 'gifs', 'videos', 'audio']) {
      const arr = nodeOut?.[kind] || [];
      arr.forEach((item, i) => {
        const name = item?.filename || '';
        let outKind = kind;
        if (kind === 'gifs') outKind = 'videos';
        if (kind === 'images' && (animated[i] === true || VIDEO_EXT.test(name))) outKind = 'videos';
        result.push({ ...item, kind: outKind });
      });
    }
  }
  return result;
}

// 提交并等待完成
// isAborted：调用方传入的停止标记函数；轮询期间一旦返回 true，立即中断 ComfyUI
// 当前执行的任务并抛错，让「停止任务」能在单个视频/图片生成中途生效，而不是
// 空等到该次生成跑完或超时（视频单镜可达数分钟、超时上限 90 分钟）。
export async function generate(baseUrl, workflow, { timeoutMs = 30 * 60 * 1000, pollMs = 1500, onStatus, onSubmitted, isAborted, apiKey } = {}) {
  const clientId = crypto.randomUUID();
  let ws = null;
  try {
    ws = new WebSocket(normBaseUrl(baseUrl).replace(/^http/, 'ws') + '/ws?clientId=' + clientId);
    ws.onerror = () => {};
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.type === 'progress' && onStatus) onStatus({ kind: 'progress', value: m.data?.value, max: m.data?.max, node: m.data?.node });
        else if (m.type === 'execution_error' && onStatus) onStatus({ kind: 'error', message: m.data?.exception_message || '执行出错' });
      } catch {}
    };
  } catch {}

  // 提交阶段的失败也必须关掉刚建立的 WS：否则每次失败（ComfyUI 校验失败 / 5xx / 超时）
  // 都会泄漏一条到 ComfyUI 的长连接 + 一个仍活着的 onmessage 闭包。上层对同一分镜会重试多次，
  // 批量重跑时泄漏量随失败数线性累积，可能耗尽 ComfyUI 的连接数。
  // 已停止就别提交：提交出去的任务排在 ComfyUI 队列里，/interrupt 只打断**正在执行**的那一项，
  // 排队项稍后仍会被自动执行（白烧 GPU）。用户按下「停止」之后不该再有任何新的生成被提交。
  if (isAborted && isAborted()) { try { ws?.close(); } catch {} throw new Error('任务已停止'); }

  let prompt_id;
  try {
    ({ prompt_id } = await queuePrompt(baseUrl, workflow, clientId, apiKey));
    if (onSubmitted) onSubmitted(prompt_id);
    if (onStatus) onStatus({ kind: 'queued', prompt_id });
  } catch (e) {
    try { ws?.close(); } catch {}
    throw e;
  }

  const finish = (entry) => {
    const outputs = collectOutputs(entry.outputs);
    try { ws?.close(); } catch {}
    return { prompt_id, outputs, entry };
  };
  const abort = async () => {
    try { ws?.close(); } catch {}
    // 取消策略：
    //   · 串行模式（本地 ComfyUI，并发=1）：/interrupt 只可能打断我们自己，直接打断，立即释放 GPU。
    //   · 并发模式（RunningHub 等，并发>1）：/interrupt 是**全局**的，会误杀同批其他正在跑的镜头，
    //     所以只删除自己尚未执行的排队项，已提交的那一项让它自然跑完（用户已选「只删排队项」）。
    const { renderConcurrencyLimit } = await import('./render-gate.js');
    const { loadConfig } = await import('./config.js');
    const cfg = loadConfig();
    // 本机 ComfyUI（含单测里的 127.0.0.1 mock）只有我们自己，直接 /interrupt；
    // 云端 RunningHub 并发 >1 时才跳过全局 interrupt，只删自己的排队项。
    const localBackend = /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(String(baseUrl));
    if (localBackend || renderConcurrencyLimit(cfg) <= 1) {
      try { await interrupt(baseUrl, apiKey); } catch {}
    }
    // 把自己**尚未执行**的队列项删掉：/interrupt 只打断当前运行项，排队项会被 ComfyUI 依次
    // 执行（前面还有别的任务时我们的项就排在队里），等于停止后继续烧 GPU。
    try { if (prompt_id) await deleteQueued(baseUrl, [prompt_id], apiKey); } catch {}
    throw new Error('任务已停止');
  };
  if (isAborted && isAborted()) await abort();

  // timeoutMs <= 0 = 不设生成超时（关闭「多用户排队调度」的单人自用模式）：
  // 只要任务还在 ComfyUI 队列/执行中就一直等，只能由「停止」或任务丢失检测结束。
  const noTimeout = !(Number(timeoutMs) > 0);
  const deadline = noTimeout ? Infinity : Date.now() + timeoutMs;
  // 主动查询任务状态（不能只靠分钟级超时兜底）：
  //   每轮并行查 /history + /queue —— 任务还在队列里就正常等待；
  //   既不在队列又无产出记录（ComfyUI 被重启/清队/执行中断未写回）时主动判失败，
  //   连续 MISSING_CONFIRM 次确认才抛错，缓冲 history/queue 迁移的瞬时窗口。
  let missingStreak = 0;
  const MISSING_CONFIRM = 3;
  while (Date.now() < deadline) {
    if (isAborted && isAborted()) await abort();
    const [h, q] = await Promise.all([getHistory(baseUrl, prompt_id, apiKey), getQueue(baseUrl, apiKey)]);
    if (h && h[prompt_id]) {
      const entry = h[prompt_id];
      if (entry.status?.status_str === 'error') {
        const msgs = entry.status?.messages || [];
        // 被中断（用户在 ComfyUI 后台手动 interrupt / 服务中断）会以 error 状态写回 history，
        // 且 messages 里带 execution_interrupted。这种要单独标记，不能和「执行失败」混为一谈，
        // 否则上层会把中断当失败，继续生成下一个分镜。
        const interrupted = msgs.some((m) => Array.isArray(m) && m[0] === 'execution_interrupted');
        const err = new Error(interrupted
          ? 'ComfyUI 任务被中断'
          : 'ComfyUI 执行出错: ' + JSON.stringify(msgs).slice(0, 1000));
        err.interrupted = interrupted;
        throw err;
      }
      missingStreak = 0;
      return finish(entry);
    }
    if (!q) {
      // /queue 也查不到（端点假死/重启中）：不计数，由 fetch 超时 + deadline 兜底
    } else {
      const stillQueued = (q.queue_running || []).concat(q.queue_pending || []).some((it) => it?.[1] === prompt_id);
      if (stillQueued) missingStreak = 0;
      else if (++missingStreak >= MISSING_CONFIRM) {
        try { ws?.close(); } catch {}
        throw new Error('ComfyUI 任务丢失：prompt_id=' + prompt_id + ' 已不在执行/等待队列，也没有产出记录。疑似 ComfyUI 被重启或队列被清空，任务已主动放弃（不等待超时）。');
      }
    }
    await sleep(pollMs);
  }
  // 复查一次：可能刚好在最后一次轮询与超时判定之间完成，误判会丢掉已生成的产物
  const last = await getHistory(baseUrl, prompt_id, apiKey);
  if (last && last[prompt_id] && last[prompt_id].status?.status_str !== 'error') {
    logger.warn('ComfyUI 在超时临界点完成，按成功返回', { prompt_id });
    return finish(last[prompt_id]);
  }
  try { ws?.close(); } catch {}
  throw new Error('ComfyUI 生成超时（' + Math.round(timeoutMs / 60000) + ' 分钟），prompt_id=' + prompt_id);
}

// 调用 ComfyUI /interrupt：中断当前正在执行的任务（队列里的当前 prompt）。
export async function interrupt(baseUrl, apiKey) {
  const res = await comfyFetch(normBaseUrl(baseUrl) + '/interrupt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) },
    signal: AbortSignal.timeout(HTTP_TIMEOUT.queue),
  });
  if (!res.ok) throw new Error('ComfyUI /interrupt 失败 ' + res.status + ': ' + (await res.text()).slice(0, 300));
  return res.json().catch(() => ({}));
}

// 从 ComfyUI 队列里删除**尚未执行**的任务（POST /queue {"delete":[...]}，见 ComfyUI server.py post_queue）。
// 与 /interrupt 的分工：interrupt 只打断当前正在运行的那一项，排队项必须显式删除，否则会被依次执行。
export async function deleteQueued(baseUrl, promptIds, apiKey) {
  const ids = (promptIds || []).filter(Boolean);
  if (!ids.length) return;
  const res = await comfyFetch(normBaseUrl(baseUrl) + '/queue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) },
    body: JSON.stringify({ delete: ids }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT.free),
  });
  if (!res.ok) throw new Error('ComfyUI 清队列失败 ' + res.status + ': ' + (await res.text()).slice(0, 300));
}

// 调用 ComfyUI /free：卸载全部模型 + 清空显存缓存。
// 注意该端点只设置队列 flag，实际清理发生在「下一个任务执行完成后」（main.py 执行循环消费）。
// 用途：连续生成多个视频后释放 dynamic-vram 累积的显存状态，防止速度逐步退化。
export async function freeComfy(baseUrl, apiKey) {
  const res = await comfyFetch(normBaseUrl(baseUrl) + '/free', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) },
    body: JSON.stringify({ unload_models: true, free_memory: true }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT.free),
  });
  if (!res.ok) throw new Error('ComfyUI /free 失败 ' + res.status + ': ' + (await res.text()).slice(0, 300));
  return res.json().catch(() => ({}));
}

export async function downloadOutput(baseUrl, out, apiKey) {
  // 注意：不能用 new URL('/view', baseUrl)——'/view' 是绝对路径，会把 RunningHub 的
  // `/proxy/<key>` 前缀丢掉（打成 https://www.runninghub.cn/view → 401）。这里必须字符串拼接。
  const url = new URL(normBaseUrl(baseUrl) + '/view');
  url.searchParams.set('filename', out.filename);
  url.searchParams.set('subfolder', out.subfolder || '');
  url.searchParams.set('type', out.type || 'output');
  const res = await comfyFetch(url, { headers: authHeaders(apiKey), signal: AbortSignal.timeout(HTTP_TIMEOUT.download) });
  if (!res.ok) throw new Error('下载输出失败 ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  // RunningHub 云端产物下载失败时仍返回 HTTP 200，但 body 是 JSON/XML 错误文本
  // （如 {"code":500,...} 或 <Error><Code>NoSuchKey</Code>...）。这里识别并抛错，
  // 避免把错误文本当图片/视频写进素材库，导致「图片不显示」。
  const ct = String(res.headers?.get?.('content-type') || '');
  if (/json|xml|text\/plain/.test(ct)) {
    throw new Error('下载输出失败（返回了非文件内容）：' + buf.toString('utf8').slice(0, 300));
  }
  return buf;
}

export async function checkComfyUI(baseUrl, apiKey) {
  try {
    const res = await comfyFetch(normBaseUrl(baseUrl) + '/system_stats', { headers: authHeaders(apiKey), signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error('status ' + res.status);
    const j = await res.json();
    const argv = j.system?.argv || [];
    return {
      ok: true,
      system: j.system?.comfyui_version || 'unknown',
      device: j.devices?.[0]?.name || '',
      // 阶段调度要用：CK 注意力开关、comfy-kitchen 版本（判定 CK 回归是否命中）、显存余量
      ckAttention: argv.includes('--use-ck-attention'),
      ckKitchen: (j.system?.comfy_package_versions || []).find((p) => p.name === 'comfy-kitchen')?.installed || '',
      vramFree: j.devices?.[0]?.vram_free || 0,
      // Dynamic VRAM 默认开启，--disable-dynamic-vram 关闭（独立生图实例会关）
      dynamicVram: !argv.includes('--disable-dynamic-vram'),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export async function getObjectInfo(baseUrl, apiKey) {
  const res = await comfyFetch(normBaseUrl(baseUrl) + '/object_info', { headers: authHeaders(apiKey), signal: AbortSignal.timeout(HTTP_TIMEOUT.objectInfo) });
  if (!res.ok) throw new Error('读取 object_info 失败 ' + res.status);
  return res.json();
}
