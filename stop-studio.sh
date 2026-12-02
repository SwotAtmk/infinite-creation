#!/usr/bin/env bash
set -u

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" || exit 1

# 停止统一服务（页面 + API 同端口）
PORT="${PORT:-4600}"

echo "============================================"
echo "  infinite-creation Studio 停止（端口 ${PORT}）"
echo "============================================"
echo ""

pids="$(lsof -ti "tcp:${PORT}" -sTCP:LISTEN 2>/dev/null || true)"
for pid in $pids; do
  [ -n "$pid" ] || continue
  echo "  Stopping port ${PORT} (PID ${pid})"
  kill "$pid" 2>/dev/null || true
done

sleep 2

if lsof -ti "tcp:${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "  [FAILED] 端口 ${PORT} 仍被占用"
  echo ""
  echo "可手动结束占用进程："
  echo "  lsof -ti tcp:${PORT} -sTCP:LISTEN | xargs kill -9"
  exit 1
fi

echo "  [OK] Studio stopped"
echo ""
echo "如需重新启动，请运行 start-studio-prod.sh"
exit 0
