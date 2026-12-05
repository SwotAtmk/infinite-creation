import { normBaseUrl } from './utils.js';
import { logger } from './logger.js';

export function llmEndpoint(baseUrl) {
  let base = normBaseUrl(baseUrl || '');
  if (/\/chat\/completions$/.test(base)) return base;
  if (!/\/v\d+$/.test(base)) base += '/v1';
  return base + '/chat/completions';
}

// openclaude（Agent 运行时）走 OpenAI SDK，SDK 自己拼 '/chat/completions'，所以只能给它 base。
// 归一化必须与 llmEndpoint 完全一致（补 /v1）：baseUrl 形如 'http://127.0.0.1:11434'
//（Ollama/LM Studio 的常见写法，界面允许省略 /v1）时，预检（/v1/models）与直连 llmChat
//（/v1/chat/completions）都能通过，唯独整条 Agent 流水线去请求 '/chat/completions' → 404，
// 即「预检通过、一跑就全失败」。统一从这里取 base，两条链路才不会再漂移。
export function openaiCompatBaseUrl(baseUrl) {
  return llmEndpoint(baseUrl).replace(/\/chat\/completions$/, '');
}

// 把 base64 dataURL 列表转成 OpenAI 多模态 image_url 内容块（视觉模型用）
export function imageUrlParts(dataUrls) {
  return (dataUrls || []).filter(Boolean).map((url) => ({ type: 'image_url', image_url: { url } }));
}

// 组装一条 user 消息：文本 + 可选图片；无图时保持纯字符串 content（兼容普通模型）
export function buildVisionUserMessage(text, dataUrls) {
  const parts = imageUrlParts(dataUrls);
  if (!parts.length) return { role: 'user', content: text };
  return { role: 'user', content: [{ type: 'text', text }, ...parts] };
}

// 把文本 + { data, mimeType } 图片列表转成 OpenClaude/Anthropic 内容块（供 openclaude SDK 初始消息投喂视觉模型）
export function buildVisionContentBlocks(text, images) {
  const blocks = [{ type: 'text', text }];
  for (const img of (images || [])) {
    if (img && img.data && img.mimeType) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } });
    }
  }
  return blocks;
}

// 429/5xx 是限流或上游临时故障，属于可恢复错误。此前 llmChat 一次失败即抛，
// 界面「测试连接」遇到智谱等免费模型限流就直接红。这里做有限次重试 + 退避，
// 遵守 Retry-After；4xx（除 429）属请求本身错误，不重试。
const LLM_RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
// 网络层错误没有 HTTP 状态（err.code 是字符串，Number() 后是 NaN）。连接被重置/超时
// 同样属于「上游临时故障」，不补这张表的话它们一次都不会重试，与上面的注释不符。
const LLM_RETRY_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENETUNREACH',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);
const LLM_MAX_RETRIES = 3;
const LLM_RETRY_BASE_MS = 800;

function retryDelayMs(res, attempt) {
  const ra = res?.headers?.get?.('retry-after');
  if (ra) {
    const sec = Number(ra);
    if (Number.isFinite(sec)) return Math.min(sec * 1000, 30_000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.min(Math.max(0, at - Date.now()), 30_000);
  }
  return Math.min(LLM_RETRY_BASE_MS * 2 ** attempt, 10_000);
}

async function llmChatOnce(llmCfg, messages, { json = false, tools = null, temperature = 0.8, maxTokens = 4000, timeoutMs = 180_000 } = {}) {
  // 与 preflight 的口径一致：本地 llama.cpp 这类无鉴权端点本来就不发 Authorization，
  // 这里也只在配了 key 时才带。此前无条件要求 apiKey，于是「预检通过、真正调用全失败」：
  // 用无鉴权本地 LLM 的用户每一个 LLM 阶段都报「未配置 api_key」。
  // 需要鉴权的云端端点会回 401，错误体里能看到原因（基址没配才是这里要拦的）。
  if (!llmCfg?.baseUrl) throw new Error('未配置 LLM Base URL，请先到「设置」里配置。');
  const url = llmEndpoint(llmCfg.baseUrl);
  const body = { model: llmCfg.model, messages, temperature, max_tokens: maxTokens, stream: false };
  if (json) body.response_format = { type: 'json_object' };
  if (tools && tools.length) body.tools = tools;
  logger.debug('LLM 请求', { url, model: llmCfg.model, json, hasTools: !!(tools && tools.length) });
  // LLM 服务假死（TCP 挂着不响应）时无超时的 fetch 会永久 pending，JOB 永不结束。
  // 挂 AbortSignal.timeout：超时抛错给上层 catch，任务以 failed 收尾而非卡在 running。
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(llmCfg.apiKey ? { Authorization: 'Bearer ' + llmCfg.apiKey } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((e) => {
    // 超时和「连不上」是两回事：服务在跑但卡住（模型加载/排队）时，把用户引向「请确认服务已启动」
    // 只会让他去重启一个本来就活着的服务。
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new Error('LLM 响应超时（' + Math.round(timeoutMs / 1000) + ' 秒无响应）：' + url + '。服务可能在跑但卡住了，或模型加载过慢。');
    }
    // undici 连接失败只给 "fetch failed"，对用户毫无信息量 → 补上目标地址与排查提示
    throw new Error('无法连接 LLM（' + url + '），请确认 LLM 服务已启动、Base URL 正确。原始错误：' + (e?.message || e));
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error('LLM 请求失败 ' + res.status + ': ' + text.slice(0, 500));
    err.status = res.status;
    const ra = res.headers?.get?.('retry-after');
    if (ra) {
      const sec = Number(ra);
      if (Number.isFinite(sec)) err.retryAfterMs = sec * 1000;
      else {
        const at = Date.parse(ra);
        if (Number.isFinite(at)) err.retryAfterMs = Math.max(0, at - Date.now());
      }
    }
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    const text = await res.text().catch(() => '');
    throw new Error('LLM 接口返回了非 JSON 内容（可能返回网页 HTML）。请检查 API Base URL 是否需以 /v1 结尾。返回开头：' + text.slice(0, 200));
  }
  const data = await res.json();
  const choice = data?.choices?.[0] ?? {};
  const message = choice.message ?? {};
  logger.debug('LLM 响应', { content: String(message.content || '').slice(0, 2000), toolCalls: (message.tool_calls || []).length, finishReason: choice.finish_reason });
  return { content: message.content ?? '', toolCalls: message.tool_calls || [], finishReason: choice.finish_reason || '', message };
}

export async function llmChat(llmCfg, messages, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await llmChatOnce(llmCfg, messages, opts);
    } catch (err) {
      const status = Number(err?.status ?? err?.response?.status ?? err?.code);
      const code = String(err?.code || err?.cause?.code || '').toUpperCase();
      // 主动中止（AbortError/TimeoutError）不重试：调用方已经决定不等了，重试只会拖住它。
      const aborted = err?.name === 'AbortError' || err?.name === 'TimeoutError';
      const retryable = !aborted && (LLM_RETRY_STATUS.has(status) || LLM_RETRY_CODES.has(code)
        || /\b(429|503|502|504|408)\b/.test(String(err?.message || '')));
      if (!retryable || attempt >= LLM_MAX_RETRIES) throw err;
      const delay = Math.min(err?.retryAfterMs ?? retryDelayMs(null, attempt), 30_000);
      logger.warn('LLM 可恢复错误，重试', { attempt: attempt + 1, max: LLM_MAX_RETRIES, status, code, delayMs: delay, message: String(err?.message || '').slice(0, 200) });
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

export function extractJson(text) {
  const cleaned = String(text || '').replace(/\u0060\u0060\u0060(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('LLM 返回内容不是合法 JSON：' + String(text || '').slice(0, 300));
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}
