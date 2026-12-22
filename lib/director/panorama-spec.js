// lib/director/panorama-spec.js
// 场景全景（360° 等距柱状投影 equirectangular，2:1）定义与提示词：无 Node 依赖，可被后端与测试安全 import。
//
// 采用 Qwen-Image 2.1 Edit 的 360 全景 LoRA（pano360_qwen21_edit_v1，Gogodr / Poly Haven）：
//   - 输入：1 张场景参考图（放在全景正中心 0° 方向）+ 一句英文场景描述
//   - 输出：单张 2:1 全景图（2048×1024），水平 360°、垂直 180°，可直接作为 Three.js 环境背景
//   - 提示词模板固定为：Transform this set of images into an equirectangular 360 panorama. Scene: <描述>
// 描述要求 15-35 个英文词、一句话：地点与主要特征 + 光照（时段/天气/自然光或人工光/对比） + 可选氛围，
// 描述整个环绕空间（前后左右、头顶与脚下），而不是只描述参考图可见部分。

export const PANORAMA_WIDTH = 2048;
export const PANORAMA_HEIGHT = 1024;
export const PANORAMA_PROMPT_VERSION = 'v2-erp-2048';
export const PANORAMA_TRIGGER_PREFIX = 'Transform this set of images into an equirectangular 360 panorama. Scene: ';
export const PANORAMA_DEFAULT_DESCRIPTION = 'A detailed 360-degree environment with consistent architecture, natural proportions and even lighting.';
export const PANORAMA_MAX_DESCRIPTION_CHARS = 400;

// 给 LLM 的场景描述提示词：把场景资产的中文名称/描述（+ 参考图）改写成 LoRA 训练格式的英文场景句
export function buildSceneDescriptionPrompt(sceneName = '', sceneDesc = '') {
  const name = String(sceneName || '').trim();
  const desc = String(sceneDesc || '').trim();
  return [
    'You are preparing a one-sentence English scene caption for a 360-degree equirectangular panorama generator.',
    'Look at the reference image and the scene notes (which may be in Chinese) and describe the whole surrounding space: what the place is, its main features and materials, then the lighting (time of day, weather, natural or artificial light, contrast) and optionally the mood.',
    'Explicitly make clear whether it is an interior (indoor) or exterior (outdoor) scene, and infer the unseen surroundings (behind the camera, both sides, overhead, and the floor/ground) consistently with the visible style.',
    'Rules: output ONLY one plain English sentence of 15 to 35 words; no quotes, no line breaks, no labels, no camera or panorama words, no mention of images; keep it faithful to the reference, do not invent modern objects or people.',
    name ? `Scene name: ${name}` : '',
    desc ? `Scene notes: ${desc}` : '',
  ].filter(Boolean).join('\n');
}

export function normalizePanoramaDescription(text) {
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '').trim();
  s = s.replace(/^(scene\s*:\s*)/i, '').trim();
  if (s.length > PANORAMA_MAX_DESCRIPTION_CHARS) s = s.slice(0, PANORAMA_MAX_DESCRIPTION_CHARS).trim();
  return s;
}

// LLM 不可用时的确定性兜底：保留原场景描述，并尽量点明内景/外景
export function fallbackPanoramaDescription(sceneName = '', sceneDesc = '') {
  const desc = normalizePanoramaDescription(sceneDesc);
  const probe = `${sceneName || ''} ${desc}`;
  let kind = '';
  if (/外景|室外|户外/.test(desc) && !/内景|室内/.test(desc)) kind = 'Exterior';
  else if (/内景|室内/.test(desc)) kind = 'Interior';
  else {
    if (/房|室|堂|殿|厅|廊|仓|牢|洞|茅屋|客栈|酒楼/.test(probe)) kind = 'Interior';
    if (/旷野|野外|广场|山坡|山顶|山门|街道|街|码头|田野|梯田/.test(probe) && !kind) kind = 'Exterior';
  }
  const body = desc || String(sceneName || '').trim();
  if (!body) return PANORAMA_DEFAULT_DESCRIPTION;
  return normalizePanoramaDescription(`${kind ? kind + ' scene: ' : ''}${body}`);
}

// 拼接 LoRA 触发句式（与训练 caption 完全一致）
export function buildPanoramaPrompt(sceneDescription) {
  const desc = normalizePanoramaDescription(sceneDescription) || PANORAMA_DEFAULT_DESCRIPTION;
  return `${PANORAMA_TRIGGER_PREFIX}${desc}`;
}
