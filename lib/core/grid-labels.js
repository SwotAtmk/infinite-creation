// 分镜宫格图后期叠加角色名：调用 scripts/draw-grid-labels.py，
// 按纯色额带定位人物脸部。失败只记录日志，不影响已经生成的分镜图。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './config.js';
import { resolveProjectPath } from './refs.js';
import { logger } from './logger.js';

export function applyGridLabels(projectId, relPath, { rows = 3, cols = 3, cast = [] } = {}) {
  const abs = resolveProjectPath(projectId, relPath);
  if (!abs || !fs.existsSync(abs) || !cast.length) return false;
  const specPath = path.join(os.tmpdir(), 'ic-grid-' + process.pid + '-' + Date.now() + '.json');
  try {
    fs.writeFileSync(specPath, JSON.stringify({ rows, cols, cast }), 'utf8');
    const r = spawnSync('python3', [path.join(ROOT, 'scripts', 'draw-grid-labels.py'), abs, specPath], {
      timeout: 120_000, encoding: 'utf8',
    });
    if (r.status !== 0) {
      logger.warn('分镜图名字叠加失败：' + String(r.stderr || r.error || '').slice(0, 500));
      return false;
    }
    return true;
  } catch (e) {
    logger.warn('分镜图名字叠加异常：' + e.message);
    return false;
  } finally {
    try { fs.rmSync(specPath, { force: true }); } catch {}
  }
}
