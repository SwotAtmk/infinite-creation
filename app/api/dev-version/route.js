// app/api/dev-version/route.js
// 开发版本号：每次服务进程启动时生成。前端 layout 轮询它，
// 服务重启（代码变更）后版本变化 → 页面自动 reload，避免浏览器长期跑旧 JS。
export const dynamic = 'force-dynamic';

const BOOT_VERSION = `${Date.now()}`;

export async function GET() {
  return Response.json({ version: BOOT_VERSION });
}
