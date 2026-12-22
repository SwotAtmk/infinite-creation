// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
const BASE = '';

// dev-watch 热重启或长耗时请求（如分镜导入 LLM）偶发连接被重置，浏览器抛
// "NetworkError when attempting to fetch resource." / "Failed to fetch"。
// 对幂等的 GET 做有限次重试，避免一次瞬时断连直接报失败。
async function req(method, url, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const retries = method === 'GET' ? 2 : 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(BASE + url, opts);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || (res.status + ' ' + res.statusText));
      return data;
    } catch (e) {
      const isNetwork = e instanceof TypeError || /NetworkError|Failed to fetch|fetch failed/i.test(String(e?.message));
      if (isNetwork && attempt < retries) {
        await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      throw isNetwork ? new Error('网络连接中断，请稍后重试（' + (e?.message || 'NetworkError') + '）') : e;
    }
  }
}

export const api = {
  get: (u) => req('GET', u),
  post: (u, b) => req('POST', u, b),
  put: (u, b) => req('PUT', u, b),
  patch: (u, b) => req('PATCH', u, b),
  del: (u, b) => req('DELETE', u, b),
};
