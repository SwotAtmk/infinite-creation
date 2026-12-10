#!/usr/bin/env bash
set -u

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" || exit 1

# Studio UI 已并入 Next.js（app/studio）：页面 + API + WebSocket 由同一个 server.js 提供，单端口对外。
# 默认不重新构建，直接用已有产物启动；仅当传入 --builder 参数时才先重新构建。
REBUILD=0
for arg in "$@"; do
  if [ "$arg" = "--builder" ]; then REBUILD=1; fi
done

# 统一服务端口（页面与 API 同端口），可用 PORT 环境变量覆盖
PORT="${PORT:-4600}"
# 长任务（Agent + 多候选渲染）内存峰值较高，避免默认 4GB 堆直接 OOM
export NODE_OPTIONS="--max-old-space-size=8192"
export HOST="${HOST:-0.0.0.0}"
LOG_DIR="$(pwd)/logs"
PROD_LOG="$LOG_DIR/studio-prod.log"
PROD_ERR_LOG="$LOG_DIR/studio-prod.err.log"

port_in_use() {
  lsof -i "tcp:${1}" -sTCP:LISTEN -n -P >/dev/null 2>&1
}

# HTTP 就绪探测：端口通了不代表服务可用——首个请求还要冷加载路由模块，
# 期间前端健康检查会超时并显示「主服务连接不上」。必须等 /api/health 真正返回 200。
wait_for_http() {
  local port="$1"
  local timeout="$2"
  local elapsed=0
  local code=""
  while [ "$elapsed" -lt "$timeout" ]; do
    code="$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "http://127.0.0.1:${port}/api/health" 2>/dev/null)"
    if [ "$code" = "200" ]; then
      return 0
    fi
    sleep 2
    elapsed=$(( elapsed + 2 ))
    # 每 10 秒输出一次进度，避免长时间静默像卡死
    if [ $(( elapsed % 10 )) -eq 0 ]; then
      echo "  [等待] 已等待 ${elapsed}s，/api/health 最后状态码：${code:-无响应}（超时上限 ${timeout}s）"
    fi
  done
  echo "  [错误] /api/health 在 ${timeout} 秒内未就绪（最后一次 HTTP 状态码：${code:-无响应}）" >&2
  return 1
}

mkdir -p "$LOG_DIR"

echo "============================================"
echo "  infinite-creation Studio 生产模式（单端口）"
echo "============================================"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 node，请先安装 Node.js 22 或更高版本"
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1; then
  echo "[错误] 未找到 pnpm，请先执行：npm i -g pnpm"
  exit 1
fi

if [ "$REBUILD" = "1" ]; then
  echo "[1/3] 构建生产产物（next build）..."
  pnpm build || {
    echo "[错误] 构建失败，请查看上方输出"
    exit 1
  }
else
  # 生产启动必须有完整产物（BUILD_ID）。缺产物（首次运行 / 上次以开发模式启动过）时自动补构建，
  # 否则 server.js 会在 prepare 阶段直接崩溃，就绪探测只会干等。
  if [ ! -f ".next/BUILD_ID" ]; then
    echo "[1/3] 未发现生产构建产物（.next/BUILD_ID 缺失），自动执行构建（next build）..."
    pnpm build || {
      echo "[错误] 构建失败，请查看上方输出"
      exit 1
    }
  else
    echo "[1/3] 跳过构建（已有生产产物；需要强制重建时请加 --builder 参数）"
  fi
fi

export NODE_ENV=production
export PORT="$PORT"

# 生产模式必须存在完整构建产物（BUILD_ID）。缺产物时 server.js 会在 prepare 阶段直接崩溃，
# 之前的就绪探测只会干等 180 秒——提前拦截并给出明确指引。
if [ ! -f ".next/BUILD_ID" ]; then
  echo "[错误] 未发现生产构建产物（.next/BUILD_ID 缺失）"
  echo "  原因：.next 不存在，或上次服务以开发模式启动（开发产物不能用于生产启动）"
  echo "  解决：执行 ./start-studio-prod.sh --builder 先构建，再启动"
  exit 1
fi

echo "[2/3] 启动统一服务 ${PORT}（生产模式）..."
if ! port_in_use "$PORT"; then
  nohup node server.js > "$PROD_LOG" 2> "$PROD_ERR_LOG" &
  echo "  [等待] 探测 /api/health 就绪（返回 200 才代表页面与接口真正可用）..."
  wait_for_http "$PORT" 180 || {
    echo "[错误] 服务 180 秒内未就绪，请查看 $PROD_ERR_LOG"
    exit 1
  }
  echo "  [就绪] /api/health 已返回 200，现在打开页面即可正常加载数据"
else
  echo "  [提示] 端口 ${PORT} 已有服务在运行，跳过启动"
fi

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "本机内网IP")"

echo "[3/3] 完成"
echo ""
echo "  Studio（生产模式，页面 + API 同端口）"
echo "  http://127.0.0.1:${PORT}"
echo "  局域网：http://${LAN_IP}:${PORT}"
echo ""
echo "  日志"
echo "  ${PROD_LOG}"
echo "  ${PROD_ERR_LOG}"
echo ""
echo "停止服务请运行 stop-studio.sh"
exit 0
