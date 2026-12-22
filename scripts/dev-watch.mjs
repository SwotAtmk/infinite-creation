// scripts/dev-watch.mjs
// 开发热更新守护：轮询源码 mtime，变更后自动重启 server.js。
// 背景：本机 Next dev 的 watchpack 收不到文件事件（inotify 句柄受限），
// 表现为改了代码 chunk 不重编译、必须手动重启。这里不依赖 inotify，纯 stat 轮询。
// 覆盖：app/ lib/ components/ scripts/ + 根目录配置文件（next.config.mjs、server.js 等）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const WATCH_DIRS = ['app', 'lib', 'components', 'scripts'];
const WATCH_FILES = ['server.js', 'next.config.mjs', 'package.json', 'postcss.config.mjs', 'tailwind.config.js'];
const EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json', '.css']);
const INTERVAL = 1000;
const DEBOUNCE = 400;

let child = null;
let restarting = false;
let timer = null;
let pending = null; // 重启窗口内又检测到的变更（不能丢）
let stopping = false;

const mtimes = new Map();

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.next' || e.name.startsWith('.next-')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (EXTS.has(path.extname(e.name))) out.push(p);
  }
  return out;
}

function scan() {
  const files = [];
  for (const d of WATCH_DIRS) {
    const abs = path.join(ROOT, d);
    if (fs.existsSync(abs)) walk(abs, files);
  }
  for (const f of WATCH_FILES) {
    const abs = path.join(ROOT, f);
    if (fs.existsSync(abs)) files.push(abs);
  }
  return files;
}

function startServer() {
  if (stopping) return;
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    // 进程级启动版本号：每次真正重启才变化（供前端 /api/dev-version 判断是否自动刷新）
    env: { ...process.env, PORT: process.env.PORT || '4611', IC_BOOT_VERSION: String(Date.now()) },
    stdio: 'inherit',
  });
  child = proc;
  proc.on('exit', (code) => {
    if (child === proc) child = null;
    if (stopping || restarting) return;
    console.log(`[dev-watch] server 退出（code=${code}），5 秒后重启`);
    setTimeout(() => { if (!stopping && !restarting && !child) startServer(); }, 5000);
  });
}

function restart(reason) {
  if (stopping) return;
  if (restarting) { pending = reason; return; }
  restarting = true;
  pending = null;
  console.log(`[dev-watch] 变更：${reason} → 重启服务`);
  const old = child;
  child = null;
  let done = false;
  const launch = () => {
    if (done) return;
    done = true;
    restarting = false;
    startServer();
    // 重启期间如果又有新变更，补一次重启（不丢最后一次修改）
    if (pending) {
      const r = pending;
      pending = null;
      clearTimeout(timer);
      timer = setTimeout(() => restart(r), DEBOUNCE);
    }
  };
  const finish = () => setTimeout(launch, 300);
  if (old && old.exitCode == null) {
    // 等旧进程真正退出（端口释放）再启动新进程，避免 EADDRINUSE
    old.once('exit', finish);
    try { old.kill('SIGTERM'); } catch { finish(); }
    setTimeout(() => { if (!done) { try { old.kill('SIGKILL'); } catch {} finish(); } }, 1500);
  } else {
    setTimeout(launch, 300);
  }
}

function tick() {
  const files = scan();
  let changed = null;
  for (const f of files) {
    let m = 0;
    try { m = fs.statSync(f).mtimeMs; } catch { continue; }
    const prev = mtimes.get(f);
    if (prev === undefined) mtimes.set(f, m);
    else if (m !== prev) { mtimes.set(f, m); if (!changed) changed = f; }
  }
  if (changed) {
    const reason = path.relative(ROOT, changed);
    if (restarting) { pending = reason; return; }
    clearTimeout(timer);
    timer = setTimeout(() => restart(reason), DEBOUNCE);
  }
}

function shutdown() {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  try { child?.kill('SIGTERM'); } catch {}
  setTimeout(() => {
    try { child?.kill('SIGKILL'); } catch {}
    process.exit(0);
  }, 800);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// 首轮建立基线，避免启动即被判定为"全量变更"
scan().forEach((f) => { try { mtimes.set(f, fs.statSync(f).mtimeMs); } catch {} });
console.log(`[dev-watch] 监听 ${WATCH_DIRS.join(' / ')} + ${WATCH_FILES.join(' / ')}，轮询 ${INTERVAL}ms`);
startServer();
setInterval(tick, INTERVAL);
