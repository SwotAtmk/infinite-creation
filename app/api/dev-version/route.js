// app/api/dev-version/route.js
// 开发版本号：每次服务进程启动时生成。前端轮询它，服务重启（代码变更）后版本变化 → 页面自动 reload。
// 必须用进程级来源（dev-watch 注入的 IC_BOOT_VERSION 或挂在 globalThis 上），
// 不能用模块级 Date.now()：Next dev 按需编译/重算路由模块时会重新求值，版本号凭空变化，
// 正在进行的导入/全景生成会被整页刷新打断、结果丢失。
export const dynamic = 'force-dynamic';

export async function GET() {
  if (!globalThis.__icDevBootVersion) globalThis.__icDevBootVersion = `${Date.now()}`;
  return Response.json({ version: process.env.IC_BOOT_VERSION || globalThis.__icDevBootVersion });
}
