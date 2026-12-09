// 分镜参考图（多宫格）：从分镜脚本推导宫格数与每格内容，供本地 t2i 工作流直接消费。
// 纯函数，无 Node/DOM 依赖，便于测试与 API/Agent 复用。
//
// 人物名字不交给生图模型写（多人物时极易写成同一个名字），改为：
// 1) 白模人物戴高饱和纯色额带，颜色与角色一一对应；
// 2) 生成后用 scripts/draw-grid-labels.py 按额带颜色定位，把名字叠加到脸上。

export function parseSubShots(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
  let s = String(raw || '').trim();
  if (!s) return [];
  // 兼容 JSON 数组字符串
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map((x) => String(x || '').trim()).filter(Boolean);
    } catch {}
  }
  // 子镜头真正的边界是「时间码」，不是换行/竖线/分号：
  // 一个节拍内部常含「0-3s｜中景：…｜运镜：…」，旧实现会在 ｜ 处切开，
  // 把 3 个子镜头拆成 5~9 段，宫格数跟着虚高、动作也被拆散。
  const timeRe = /(^|[\n；;｜|])\s*(\d+(?:\.\d+)?\s*[-~—至]\s*\d+(?:\.\d+)?\s*(?:s|秒)?)/g;
  const marks = [...s.matchAll(timeRe)];
  if (marks.length) {
    const out = [];
    for (let i = 0; i < marks.length; i++) {
      const start = marks[i].index + marks[i][1].length;
      const end = i + 1 < marks.length ? marks[i + 1].index : s.length;
      const beat = s.slice(start, end).replace(/^[\s；;｜|]+|[\s；;｜|]+$/g, '').trim();
      if (beat) out.push(beat);
    }
    if (out.length) return out;
  }
  // 没有时间码时才退回换行/分号拆分；单行多拍再按竖线拆。
  const lines = s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (lines.length > 1) return lines;
  return lines[0].split(/[；;｜|]+/).map((x) => x.trim()).filter(Boolean);
}

// 按实际叙事节拍数选宫格：宁少勿多，格数只覆盖真实内容，不为了版式凑格。
// 返回值语义：cols 列 × rows 行，例如 {cols:3, rows:1} = 3x1 三宫格横排。
export function chooseGrid(count) {
  const n = Math.max(1, Number(count) || 1);
  if (n <= 1) return { rows: 1, cols: 1, cells: 1 };
  if (n === 2) return { rows: 1, cols: 2, cells: 2 };
  if (n === 3) return { rows: 1, cols: 3, cells: 3 };
  if (n === 4) return { rows: 2, cols: 2, cells: 4 };
  if (n <= 6) return { rows: 2, cols: 3, cells: 6 };
  return { rows: 3, cols: 3, cells: 9 };
}

export function gridLabel(rows, cols) {
  return cols + 'x' + rows;
}

// 高饱和、场景里几乎不会自然出现的颜色，便于后期按颜色定位额带。
// 导出给 lib/director/shot-bridge.js：导演台导入分镜时，角色 actor 的 color
// 与分镜白模额带同色，保证「分镜→导演台」两个视图里角色一一对应。
export const CHARACTER_COLORS = [
  { name: '洋红', hex: '#FF00FF' },
  { name: '青色', hex: '#00FFFF' },
  { name: '亮绿', hex: '#00FF00' },
  { name: '亮黄', hex: '#FFFF00' },
  { name: '亮橙', hex: '#FF8000' },
  { name: '亮紫', hex: '#8000FF' },
];

// 脸部文字越短越容易被写对/叠加：把「接引弟子」这类身份名缩成「弟子」。
function faceLabel(name) {
  const n = String(name || '').trim();
  const m = n.match(/^(接引|杂役|外门|内门|守门|护卫|执事)(弟子|长老|管事|师兄|师姐)$/);
  if (m) return m[2];
  return n.length > 4 ? n.slice(-2) : n;
}

// 分镜脚本里的景别缩写/五官描写会诱导模型画真人脸；送进白模宫格前统一清洗。
function cleanCell(text) {
  return String(text || '')
    .replace(/^\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*s?\s*[｜|:：]?\s*/i, '')
    .replace(/\b(ECU|CU|MCU|MLS|MS|LS|OTS|POV)\b/gi, '')
    .replace(/(大特写|特写|中近景|中景|近景|全景|远景|半身|广角)/g, '')
    .replace(/运镜[:：][^；;\n]*/g, '')
    .replace(/猛地睁眼/g, '猛地抬头')
    .replace(/抬眼/g, '抬头')
    .replace(/越睁越亮/g, '越来越亮')
    .replace(/眼前/g, '面前')
    .replace(/(睁开眼|睁眼|闭上眼)/g, '抬头')
    .replace(/眼白|眼神|眼睛|眼/g, '面部')
    .replace(/嘴唇|嘴角|五官/g, '口型')
    .replace(/白色面部越越亮/g, '白色面部发亮')
    .replace(/照亮他[^，。；;]*的脸/g, '照亮他的白色面部')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[：:，,、\s]+/, '')
    .trim();
}

// 逐格描述保留时间码/景别/运镜（这些正是分镜要表达的信息），
// 只清洗会诱导模型画真人五官的词，避免把整个节拍删空。
const SHOT_SIZE_CN = {
  ECU: '大特写', CU: '特写', MCU: '中近景', MS: '中景', MLS: '中远景',
  LS: '远景', WIDE: '大远景', OTS: '过肩', POV: '主观',
};
function cleanBeat(text) {
  return String(text || '')
    .replace(/\b(ECU|CU|MCU|MLS|MS|LS|OTS|POV|WIDE)\b\s*(大特写|特写|中近景|中景|近景|全景|远景|半身|广角)?/gi,
      (_m, abbr, cn) => cn || SHOT_SIZE_CN[String(abbr).toUpperCase()] || '')
    .replace(/猛地睁眼/g, '猛地抬头')
    .replace(/抬眼/g, '抬头')
    .replace(/越睁越亮/g, '越来越亮')
    .replace(/眼前/g, '面前')
    .replace(/(睁开眼|睁眼|闭上眼)/g, '抬头')
    .replace(/眼白|眼神|眼睛|眼/g, '面部')
    .replace(/嘴唇|嘴角|五官/g, '口型')
    .replace(/白色面部越越亮/g, '白色面部发亮')
    .replace(/照亮他[^，。；;]*的脸/g, '照亮他的白色面部')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[：:，,、\s]+/, '')
    .trim();
}

export function buildGridPlan({ shot = {}, rows = 3, cols = 3, style = '', characters = [] } = {}) {
  const cells = rows * cols;
  const subs = parseSubShots(shot.sub_shots);
  const cast = (Array.isArray(characters) ? characters : [])
    .map((c) => (typeof c === 'string' ? c : (c && c.name) || ''))
    .filter(Boolean)
    .map((name, i) => {
      const color = CHARACTER_COLORS[i % CHARACTER_COLORS.length];
      return { name, label: faceLabel(name), color: color.name, hex: color.hex };
    });
  const castLine = cast.length
    ? cast.map((c, i) => '角色' + (i + 1) + '「' + c.name + '」额头戴一条纯' + c.color + '额带').join('；')
    : '如画面出现人物，统一使用白色素体/白膜';
  // 画面总述只用来统一场景/服装/光线，不再把台词旁白塞进生图提示；
  // 逐格动作严格由 sub_shots 决定，避免长段 visual 盖过子镜头。
  const main = cleanCell([
    shot.visual ? '画面：' + shot.visual : '',
    shot.camera ? '机位：' + shot.camera : '',
  ].filter(Boolean).join('；'));
  const lines = subs.length
    ? subs.slice(0, cells).map((x, i) => '第' + (i + 1) + '格：' + cleanBeat(x))
    : ['第1格：' + (main || '本镜画面')];
  if (lines.length < cells) {
    for (let i = lines.length; i < cells; i++) {
      lines.push('第' + (i + 1) + '格：承接上一格的连续叙事瞬间，与全场保持同一人物、场景与画风');
    }
  }
  const prompt = [
    '一张完整的连续叙事分镜参考图（电影分镜格 / storyboard contact sheet），仅用于引导视频构图与动作，不追求写实人物长相。',
    '整张图被均匀分割成 ' + rows + ' 行 × ' + cols + ' 列，共 ' + cells + ' 格；格与格之间有清晰细分隔线。',
    '整张图不要出现任何文字、字母、数字、标签、水印、logo 或注释；角色名字由后期叠加，模型只负责画白色素体与动作。',
    '阅读与叙事顺序严格为从左到右、从上到下；每格都是独立成立的电影画面，诸格属于同一故事世界、时间连续、动作连续、空间连续。',
    '人物表现：所有人物统一使用未上色的 3D 白模素体（white mannequin / base mesh / low-poly dummy），身体为纯白或浅灰；面部是一个平滑的白色椭圆面，绝对不要生成眼睛、眉毛、鼻子、嘴巴、牙齿、瞳孔、皮肤纹理或任何表情；不是真人、不是雕塑、不是面具。',
    '角色识别色：' + castLine + '；额带必须是高饱和纯色、横跨额头且清晰可见，同一角色跨格颜色必须一致。',
    '场景布局、光线方向与画风统一' + (shot.scene_name ? '（场景：' + shot.scene_name + '）' : '') + (style ? '（画风：' + style + '）' : '') + '；人物体型、发型、服装剪影跨格一致，但不追求长相细节。',
    // 逐格景别由子镜头决定时，不再用「至少 1 个广角/2 个中景」的版式要求去改写它。
    ...(subs.length ? [] : ['镜头语言覆盖：至少 1 个广角/大远景建立空间，1 个全身，2 个中景或半身，1 个侧面或三分之二侧面，1 个手部/关键道具特写（只拍手或道具，不拍脸）；不要出现头部大特写或面部特写，最紧的人物景别到半身为止；不得连续三格相同景别或近似构图。']),
    // 有子镜头时不再塞整段 visual（它会盖过逐格动作）；只有没有子镜头才退回整体描述。
    ...(subs.length ? [] : ['本镜整体设定：' + (main || '见逐格描述')]),
    '逐格分镜（必须严格按以下子镜头逐格出图，保持时间顺序、景别与动作，不得合并、拆分或改写）：',
    lines.join('\n'),
  ].filter(Boolean).join('\n');
  return { prompt, cast, rows, cols, cells };
}

export function buildGridPrompt(opts) {
  return buildGridPlan(opts).prompt;
}

export function gridHint(rows, cols, refIndex) {
  const cells = rows * cols;
  const names = { 1: '单格', 2: '两宫格', 3: '三宫格', 4: '四宫格', 6: '六宫格', 9: '九宫格' };
  return '@__MINIMAX_H3_REF_' + refIndex + '__ 是' + cols + 'x' + rows + '的' +
    (names[cells] || cells + '宫格') +
    '分镜参考图，请严格遵循分镜参考图的描述，识别逻辑从左向右从上向下';
}
