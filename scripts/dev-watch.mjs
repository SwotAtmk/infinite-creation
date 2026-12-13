// scripts/dev-watch.mjs
// 开发热更新守护：轮询 app/ 与 lib/ 源码 mtime，变更后自动重启 server.js。
// 背景：本机 Next dev 的 watchpack 收不到文件事件（inotify 句柄受限），
// 表现为改了代码 chunk 不重编译、必须手动重启。这里不依赖 inotify，纯 stat 轮询，稳定可靠。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const WATCH_DIRS = ['app', 'lib', 'components'];
const EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json', '.css']);
const INTERVAL = 1000;
const DEBOUNCE = 400;

let child = null;
let restarting = false;
let timer = null;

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
  return files;
}

function startServer() {
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: process.env.PORT || '4611' },
    stdio: 'inherit',
  });
  child.on('exit', (code) => {
    if (!restarting) {
      console.log(`[dev-watch] server 退出（code=${code}），5 秒后重启`);
      setTimeout(() => { if (!restarting) startServer(); }, 5000);
    }
  });
}

function restart(reason) {
  if (restarting) return;
  restarting = true;
  console.log(`[dev-watch] 变更：${reason} → 重启服务`);
  const old = child;
  child = null;
  try { old?.kill('SIGTERM'); } catch {}
  setTimeout(() => {
    restarting = false;
    startServer();
  }, 600);
}

function tick() {
  const files = scan();
  let changed = null;
  for (const f of files) {
    let m = 0;
    try { m = fs.statSync(f).mtimeMs; } catch { continue; }
    const prev = mtimes.get(f);
    if (prev === undefined) mtimes.set(f, m);
    else if (m !== prev) { mtimes.set(f, m); changed = f; }
  }
  if (changed) {
    clearTimeout(timer);
    timer = setTimeout(() => restart(path.relative(ROOT, changed)), DEBOUNCE);
  }
}

// 首轮建立基线，避免启动即被判定为"全量变更"
scan().forEach((f) => { try { mtimes.set(f, fs.statSync(f).mtimeMs); } catch {} });
console.log(`[dev-watch] 监听 ${WATCH_DIRS.join(' / ')}，轮询 ${INTERVAL}ms`);
startServer();
setInterval(tick, INTERVAL);
