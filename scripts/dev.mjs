// 统一服务开发启动器（UI 与 API 同端口 4600）：
//   node scripts/dev.mjs   前台常驻：启动统一服务（server.js，端口 4600），完整日志直接输出到终端
// 日常使用请走生产一键启动：start-studio-prod.bat / start-studio-prod.sh。
// Studio Vite 前端已并入 Next（app/studio），单端口对外，不再有独立的 Studio 前后端端口。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runForeground();

function runForeground() {
  console.log('============================================');
  console.log('  infinite-creation 统一服务（前台，端口 4600）');
  console.log('============================================');
  console.log('  页面与 API：http://127.0.0.1:4600');
  console.log('  完整日志直接输出到当前终端，Ctrl+C 停止服务');
  console.log('');

  const child = spawn(process.execPath, ['--max-old-space-size=8192', 'server.js'], {
    cwd: root,
    stdio: 'inherit',
  });
  child.on('error', (err) => {
    console.error('[错误] 启动 server.js 失败：' + err.message);
    process.exit(1);
  });
  child.on('exit', (code) => process.exit(code == null ? 1 : code));

  process.on('SIGINT', () => {
    child.kill('SIGINT');
  });
  process.on('SIGTERM', () => {
    child.kill('SIGTERM');
  });
}
