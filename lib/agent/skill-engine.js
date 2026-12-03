import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { SKILLS_DIR, Skills, slugify, uid } from '../core/index.js';

// 解析 SKILL.md 的 YAML frontmatter（name / description 单行）
export function parseFrontmatter(text) {
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n?/.exec(text || '');
  if (!m) return {};
  const meta = {};
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      let v = line.slice(idx + 1).trim();
      v = v.replace(/^['"]|['"]$/g, '');
      meta[k] = v;
    }
  }
  return meta;
}

// 读取技能主体（frontmatter 之后的内容）
export function stripFrontmatter(text) {
  const m = /^---\s*\n[\s\S]*?\n---\s*\n?/.exec(text || '');
  return m ? text.slice(m[0].length) : (text || '');
}

// 技能名只允许是 skills/ 下的一个目录名：拒绝路径分隔符、上跳段、盘符/ADS 冒号，
// 否则 LLM 传入 name='../../x' 会让 path.join 逃出 SKILLS_DIR 去读别处的 SKILL.md（越界读）。
// 非法名返回 null，调用方按「技能不存在」处理。
export function skillDir(name) {
  const n = String(name == null ? '' : name);
  if (!n || n === '.' || n === '..' || n.includes('/') || n.includes('\\') || n.includes(':') || path.isAbsolute(n)) return null;
  return path.join(SKILLS_DIR, n);
}

export function readSkillFile(name) {
  const dir = skillDir(name);
  if (!dir) return null;
  const cn = path.join(dir, 'SKILL.cn.md');
  const en = path.join(dir, 'SKILL.md');
  let file = en;
  if (fs.existsSync(cn)) file = cn; // 中文优先
  else if (!fs.existsSync(en)) return null;
  return fs.readFileSync(file, 'utf8');
}

// 扫描 skills/ 目录，解析 frontmatter 并注册到 DB
export function scanSkills() {
  const result = [];
  const seen = new Set();
  for (const name of fs.existsSync(SKILLS_DIR) ? fs.readdirSync(SKILLS_DIR) : []) {
    const dir = skillDir(name);
    if (!dir || !fs.statSync(dir).isDirectory()) continue;
    const text = readSkillFile(name);
    if (!text) continue;
    const meta = parseFrontmatter(text);
    const skillName = meta.name || name;
    const metaYaml = path.join(dir, 'meta.yaml');
    const manifest = fs.existsSync(metaYaml) ? { metaYaml: true } : {};
    const s = Skills.upsert({
      name: skillName,
      description: meta.description || '',
      version: manifest.version || '',
      source: name === 'novel-to-video' ? 'bundled' : 'installed',
      enabled: true,
      path: 'skills/' + name,
      manifest,
    });
    seen.add(s.id);
    result.push(s);
  }
  // 清掉「技能目录已被删除」的陈旧行：upsert 只按 name 匹配、从不删行，而界面上的技能列表
  // 读的就是这张表 —— 删掉 skills/xxx（或整个 skills/ 目录）后它仍列在那里，连带一个点了没用的
  // 启用开关；而按它加载（loadSkillWithResources）只会拿到 null。只清理 path 指向 skills/、
  // 且技能文件已读不到的行，不碰非扫描来源的行（如历史遗留的 generated）。
  for (const s of Skills.list()) {
    if (seen.has(s.id)) continue;
    const rel = String(s.path || '');
    if (!rel.startsWith('skills/')) continue;
    if (readSkillFile(rel.slice('skills/'.length))) continue;
    Skills.remove(s.id);
  }
  return result;
}

export function loadSkill(name) {
  const text = readSkillFile(name);
  if (!text) return null;
  const meta = parseFrontmatter(text);
  return { name: meta.name || name, description: meta.description || '', body: stripFrontmatter(text) };
}

// 递归收集 references 下的 .md/.txt：新套装把规范放在 references/style-bible/ 等子目录，
// 只读第一层会让 skill_reference 找不到它们。返回的 name 是相对 references/ 的路径（/ 分隔），
// 旧技能的顶层文件名保持不变（如 script-master 的 framework.md）。
export function collectSkillReferences(refDir) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(abs); continue; }
      if (!/\.(md|txt)$/i.test(ent.name)) continue;
      try {
        out.push({ name: path.relative(refDir, abs).split(path.sep).join('/'), content: fs.readFileSync(abs, 'utf8') });
      } catch { /* 单个文件读不到不影响其余参考文件 */ }
    }
  };
  walk(refDir);
  return out;
}

// 加载技能的 references 目录（可选，供需要时注入）
export function loadSkillReferences(name) {
  const base = skillDir(name);
  if (!base) return [];
  const dir = path.join(base, 'references');
  if (!fs.existsSync(dir)) return [];
  return collectSkillReferences(dir);
}

// 技能目录（仅摘要：name/description/whenToUse，供模型发现技能）
export function listSkills() {
  if (!fs.existsSync(SKILLS_DIR)) return [];
  const result = [];
  for (const name of fs.readdirSync(SKILLS_DIR)) {
    const dir = skillDir(name);
    if (!dir || !fs.statSync(dir).isDirectory()) continue;
    const text = readSkillFile(name);
    if (!text) continue;
    const meta = parseFrontmatter(text);
    result.push({ name: meta.name || name, description: meta.description || '', whenToUse: meta.whenToUse || '' });
  }
  return result.sort((a, b) => (a.name < b.name ? -1 : 1));
}

// 把技能正文渲染为模型可读的 <skill_content> 块（对齐 DSH renderSkillContent）
export function renderSkillContent(skill) {
  const name = skill?.name || '';
  const body = skill?.body || skill?.content || '';
  const base = skill?.resourceBase || '';
  const resourceLines = base
    ? ['<skill_resources>', 'Base directory for this skill: ' + base, 'Resolve relative paths against this base directory before using them. Load referenced resources only as needed.', '</skill_resources>', '']
    : [];
  return ['<skill_content name="' + name + '">', ...resourceLines, '<skill_instructions>', body, '</skill_instructions>', '</skill_content>'].join('\n');
}

// 一次返回技能正文 + references（供按需加载工具使用）
export function loadSkillWithResources(name) {
  const skill = loadSkill(name);
  if (!skill) return null;
  return { ...skill, references: loadSkillReferences(name), resourceBase: skillDir(name) };
}

// 递归收集技能目录下的全部文件（供流水线配置包导出打包）。目录不存在/不可读返回 []。
export function collectSkillDirFiles(name) {
  const base = skillDir(name);
  if (!base || !fs.existsSync(base)) return [];
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(abs); continue; }
      out.push({ abs, rel: path.relative(base, abs).split(path.sep).join('/') });
    }
  };
  walk(base);
  return out;
}

// 技能路由：优先用户显式指定，其次关键词，最后默认 novel-to-video
const KEYWORD_ROUTES = [
  { re: /H3.*(提示词|打磨|美化|精修)|提示词.*(多轮|打磨|美化|精修)|导演组/, skill: 'h3-director-polish' },
  // 漫剧老李 V7.4.26 套装（新，优先于旧的短剧/漫剧路由）。
  // 注意顺序：玄幻/真人打戏必须排在通用打戏之前；泛化词（短剧/漫剧/微短剧）仍留给旧路由。
  { re: /漫剧老李|short.?drama.?director|全流程导演|短剧导演套装/, skill: 'short-drama-director' },
  { re: /台词诊断|台词口语化|台词拟人化|分集规划|开发圣经|故事圣经|外来剧本润色/, skill: 'sd-script-engine' },
  { re: /故事板|分镜图|面板链|镜头衔接|运镜衔接/, skill: 'sd-storyboard-engine' },
  { re: /拆资产|资产提取|资产图册|角色资产板|场景提示词|道具提示词|三清单|九宫格场景图|人物立绘|素材接线单/, skill: 'sd-asset-engine' },
  { re: /玄幻打斗|仙侠斗法|法术对轰|万剑归宗|神魔大战/, skill: 'sd-xuanhuan-engine' },
  { re: /真人打斗|写实格斗|现代搏击|警匪追逐|MMA|一打多/, skill: 'sd-real-engine' },
  { re: /打戏|武打|战斗场面|剑阵|法阵|法相|终结技|群战|军阵/, skill: 'sd-combat-engine' },
  { re: /投喂|Seedance|提示词包|素材映射|人物锚定|多段衔接/, skill: 'sd-feed-engine' },
  { re: /质检|连续性检查|剪辑转场|声音设计|配BGM|机检/, skill: 'sd-qc-engine' },
  { re: /情境映射|情绪锚点|构图雷区|这场戏用什么机位/, skill: 'sd-decision-engine' },
  { re: /解说|旁白稿|历史人物|历史事件|科普|纪录片解说/, skill: 'sd-jieshuo-engine' },
  { re: /海外剧|英文剧本|北美英语|美式对白|本土化|localization/, skill: 'sd-overseas-engine' },
  { re: /对标爆款|扒一下|采风|题材调研|赛道调研|爆款分析/, skill: 'sd-recon-engine' },
  { re: /微短剧剧本|50.?100集|分集剧本|付费卡点|钩子设计|爽感矩阵|爆款短剧/, skill: 'short-drama-scriptwriting' },

  // 短剧/漫剧创作（更具体的关键词在前，避免被下方 3D/动画短片 等通用词抢占）
  { re: /年代一致|道具一致|时代错误|维多利亚|近未来/, skill: 'era-consistency-optimizer' },
  { re: /站位|位置关系|左右漂移|人物站位|道具位置|越轴|轴线/, skill: 'scene-blocking-consistency' },
  { re: /全栈技能包|14要素|五维框架|运镜模板/, skill: 'manga-full-stack' },
  { re: /前期策划|漫剧策划|世界观构建/, skill: 'ai-manga-planner' },
  { re: /漫剧导演|帮我做.*漫剧|做一集漫剧|小说转漫剧/, skill: 'manju-director-agent' },
  { re: /文字分镜|可拍摄分镜|分镜.*JSON/, skill: 'hf-drama-storyboard-script' },
  { re: /小说转剧本|小说改编|短剧改编|漫剧改编|novel.?to.?screenplay/, skill: 'novel-to-skitscreenplay' },
  { re: /剧本转分镜|转分镜脚本|novel.?to.?storyboard/, skill: 'novel-to-storyboard' },
  { re: /脚本转漫剧|剧本转.*漫剧|生成漫剧提示词|script.?to.?manga/, skill: 'script-to-manga' },
  { re: /漫剧分镜解析|3D漫剧|comic.?drama/, skill: 'comic-drama-generator' },
  { re: /镜头库|影视级|cinematic.*comic|漫剧生成|漫剧制作/, skill: 'cinematic-ai-comic-director' },
  { re: /编剧|大纲扩写|逐集|70.?90集|0715/, skill: '0715-scriptwriter' },
  { re: /剧本创作|剧本总控|交付剧本|给甲方/, skill: 'script-master' },
  { re: /漫剧全流程|小说转动漫|manga.?drama/, skill: 'manga-drama-generator' },
  { re: /短剧|漫剧|微短剧|竖屏剧/, skill: 'micro-drama-creator' },
  { re: /3d|三维|3D|动画短片/, skill: '3d-animation-short-generator' },
  { re: /纸艺|剪纸|stop.motion|定格/, skill: 'papercraft-stop-motion-explainer' },
  { re: /手绘|hand.drawn|live/, skill: 'handdrawn-live-video-generator' },
  { re: /产品广告|promo|带货|广告/, skill: 'brand-promo-video-generator' },
  { re: /音乐视频|MV|歌词|字幕/, skill: 'music-video-subtitle-generator' },
  { re: /游戏开场|co.op|双人游戏/, skill: 'co-op-game-intro-generator' },
  { re: /极简|minimalist|电商/, skill: 'minimalist-product-ad-generator' },
  { re: /纸拼贴|collage|知识科普/, skill: 'paper-collage-explainer-generator' },
];

export function routeSkill(taskDescription, explicitStyle) {
  const text = String(explicitStyle || '') + ' ' + String(taskDescription || '');
  for (const r of KEYWORD_ROUTES) {
    if (r.re.test(text)) return r.skill;
  }
  return 'novel-to-video';
}

// —— zip 技能包安装 ——

const SKILL_MD_FILES = new Set(['SKILL.md', 'SKILL.cn.md']);

// 校验并归一化 zip 条目路径：反斜杠→正斜杠、去前导斜杠、按 / 切分；拒绝盘符绝对路径与越界段。
// 返回段数组；非法返回 null。
// 越界判定不能只看「精确等于 ..」：Win32 会剥掉每个路径分量结尾的点与空格，
// 「... 」「.. 」「...」这类分量会被文件系统当成 .. 解析，拼出的路径就跳出了目标目录。
// 因此凡是「全由点组成」或「以点/空格结尾」的分量一律拒绝。
function safeZipParts(entryName) {
  const s = String(entryName || '').replace(/\\/g, '/');
  if (/^[a-zA-Z]:/.test(s)) return null;
  const parts = s.split('/').filter((seg) => seg.length > 0);
  if (parts.some((seg) => /^\.+$/.test(seg) || /[ .]$/.test(seg))) return null;
  return parts;
}

/**
 * 从 zip 缓冲区安装技能到 targetDir（默认 SKILLS_DIR）。
 * 每个「含 SKILL.md / SKILL.cn.md 的目录」视为一个技能；根位于 zip 顶层时整包视为单技能。
 * 纯文件操作、不触库；返回 [{ name, dir, files }]。
 */
export function installSkillsFromZip(buffer, { sourceName = '', targetDir = SKILLS_DIR, overwrite = false } = {}) {
  let zip;
  try { zip = new AdmZip(buffer); } catch (e) { throw new Error('无法解析 zip 文件：' + e.message); }
  const entries = zip.getEntries();
  if (!entries || !entries.length) throw new Error('zip 文件为空');

  const files = []; // { parts, entry }
  for (const entry of entries) {
    const parts = safeZipParts(entry.entryName);
    if (!parts) throw new Error('zip 含不安全路径：' + entry.entryName);
    if (entry.isDirectory || parts.length === 0) continue;
    files.push({ parts, entry });
  }

  const roots = files.filter((f) => SKILL_MD_FILES.has(f.parts[f.parts.length - 1]));
  if (!roots.length) throw new Error('未在 zip 中找到 SKILL.md 或 SKILL.cn.md');

  // 按父目录深度降序处理：嵌套技能的文件优先归属更深技能根，避免误并入父技能。
  const rootList = roots
    .map((f) => ({ file: f, parent: f.parts.slice(0, -1) }))
    .sort((a, b) => b.parent.length - a.parent.length);

  // 每个文件归属「最深匹配」的技能根。
  const assigned = new Map();
  for (let i = 0; i < rootList.length; i++) {
    const prefix = rootList[i].parent;
    for (let j = 0; j < files.length; j++) {
      if (assigned.has(j)) continue;
      const p = files[j].parts;
      if (prefix.length === 0) {
        assigned.set(j, i); // 根在 zip 顶层：吸收所有未归属文件（更深根已优先处理）
      } else if (p.length > prefix.length && p.slice(0, prefix.length).join('/') === prefix.join('/')) {
        assigned.set(j, i);
      }
    }
  }

  const used = new Set();
  const installed = [];
  for (let i = 0; i < rootList.length; i++) {
    const { file: rootFile, parent } = rootList[i];
    let dirName;
    if (parent.length === 0) {
      const md = rootFile.entry.getData().toString('utf8');
      const metaName = parseFrontmatter(md).name;
      dirName = slugify(metaName || String(sourceName).replace(/\.zip$/i, '') || 'skill');
    } else {
      dirName = slugify(parent[parent.length - 1]);
    }
    if (!dirName) dirName = 'skill_' + uid().slice(0, 6);
    let finalName = dirName;
    if (overwrite) {
      // 覆盖语义（流水线配置包导入）：同名目录直接复用名字，不生成 _2 后缀，先清空再写。
      used.add(finalName);
    } else {
      let k = 2;
      while (used.has(finalName)) finalName = dirName + '_' + (k++);
      used.add(finalName);
    }

    // 覆盖模式：写出前先删除同名技能目录，避免残留旧文件（引用已删的文件）。
    if (overwrite) {
      try { fs.rmSync(path.join(targetDir, finalName), { recursive: true, force: true }); } catch { /* 忽略 */ }
    }

    let wrote = 0;
    for (let j = 0; j < files.length; j++) {
      if (assigned.get(j) !== i) continue;
      const parts = files[j].parts;
      const relParts = parent.length === 0 ? parts : parts.slice(parent.length);
      const abs = path.join(targetDir, finalName, ...relParts);
      // 兜底：条目路径经上面的规范化后仍必须落在 targetDir 内（Win32 的点/空格归一化是
      // 文件系统层面的行为，正则拦不住所有形态）。越界宁可整包安装失败，也不能写出目录外。
      const inside = path.relative(targetDir, abs);
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('zip 含不安全路径：' + files[j].parts.join('/'));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, files[j].entry.getData());
      wrote++;
    }
    installed.push({ name: finalName, dir: finalName, files: wrote });
  }
  return installed;
}
