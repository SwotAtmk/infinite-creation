// lib/director/recognize.js
// AI 识图导入：图片 → LLM 视觉分析 → reveric.director 文档
import { llmChat, extractJson, buildVisionUserMessage } from '../core/llm.js';
import { loadConfig } from '../core/config.js';
import { defaultDocument } from './schema.js';

const PROMPT = `你是一个 3D 场景分析专家。用户上传了一张参考图片，你需要分析图片中的场景、角色和道具，
生成一个 3D 导演台工程文档（reveric.director v1 格式）。

要求：
1. 识别图片中的角色（actor）和道具（prop），为每个对象分配合理的 position、rotation、scale
2. 角色使用 actor.male.v1 或 actor.female.v1 几何体
3. 道具使用 prop.*.v1 几何体（根据形状选择最接近的）
4. 设置一个主相机（look_at 模式，注视场景中心）
5. 设置合理的灯光（ambient_intensity 0.6-1.0, key_intensity 1.2-2.0；key_direction 为光线方向，y 为负表示向下照）
6. duration_frames 设为 96（4秒）
7. output 设为 1920x1080

输出严格的 JSON，格式如下：
{
  "format": "reveric.director",
  "format_version": 1,
  "id": "<UUID>",
  "revision": 1,
  "title": "识图导入",
  "units": "meters",
  "up_axis": "Y",
  "fps": 24,
  "duration_frames": 96,
  "output": { "width": 1920, "height": 1080, "background": "#F2F4F8", "aspect_mode": "auto" },
  "lighting": { "ambient_intensity": 0.85, "key_intensity": 1.6, "key_direction": [0.55, -0.85, 0.35] },
  "objects": [
    { "id": "<UUID>", "kind": "actor", "name": "角色1", "geometry_key": "actor.male.v1",
      "position": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1],
      "visible": true, "color": "#bdbdbd", "pose": {} }
  ],
  "cameras": [
    { "id": "<UUID>", "name": "主相机", "orientation_mode": "look_at",
      "position": [3, 2, 5], "rotation": [0, 0, 0, 1], "focal_length_mm": 50,
      "focus_distance_m": 5, "aperture_fstop": 0, "sensor_height_mm": 24, "near": 0.1, "far": 100,
      "camera_target": { "mode": "point", "point": [0, 1, 0] } }
  ],
  "tracks": [],
  "motion_paths": [],
  "camera_moves": [],
  "camera_cuts": [],
  "default_camera_id": "<相机UUID>"
}

只输出 JSON，不要输出其他文字。`;

// LLM 输出归一化：补齐 schema 必填但模型常漏的字段，避免好端端的识别结果被丢弃。
// 只做有确定默认值的补全 + actor 等比缩放收敛，不臆造对象/机位。
function normalizeLlmDoc(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const out = { ...doc };
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  out.cameras = (Array.isArray(doc.cameras) ? doc.cameras : []).map((c) => ({
    ...c,
    sensor_height_mm: num(c.sensor_height_mm) ? c.sensor_height_mm : 24,
    focus_distance_m: num(c.focus_distance_m) ? c.focus_distance_m : 5,
    aperture_fstop: num(c.aperture_fstop) ? c.aperture_fstop : 0,
    near: num(c.near) ? c.near : 0.1,
    far: num(c.far) ? c.far : 100,
  }));
  out.objects = (Array.isArray(doc.objects) ? doc.objects : []).map((o) => {
    if (o.kind !== 'actor' || !Array.isArray(o.scale) || o.scale.length !== 3 || !o.scale.every(num)) return o;
    // schema 要求 actor 等比缩放：取三轴均值
    const s = o.scale.reduce((a, b) => a + b, 0) / 3;
    return { ...o, scale: [s, s, s] };
  });
  return out;
}

export async function recognizeToDirectorDoc(imageBuf, mimeType) {
  const cfg = loadConfig().llm;
  if (!cfg?.baseUrl) throw new Error('未配置 LLM Base URL');
  const dataUrl = `data:${mimeType};base64,${imageBuf.toString('base64')}`;
  const messages = [
    { role: 'system', content: '你是 3D 场景分析专家，输出严格的 JSON。' },
    buildVisionUserMessage(PROMPT, [dataUrl]),
  ];
  // 推理模型思考链占用大量 token：4000 会让 content 为空、识图失败。
  const { content } = await llmChat(cfg, messages, { json: true, temperature: 0.3, maxTokens: 12000 });
  const doc = normalizeLlmDoc(extractJson(content));
  // 走 schema 归一化：补默认值（sensor_height_mm 等）+ 校验，LLM 漏字段不再炸页面
  const { validateDocument, DirectorSchemaError } = await import('./schema.js');
  try {
    return validateDocument(doc);
  } catch (e) {
    if (e instanceof DirectorSchemaError) {
      // 校验失败：退回默认文档（保留 LLM 识别出的 objects/cameras 若可用）
      const base = defaultDocument();
      const merged = normalizeLlmDoc({ ...base, ...doc, objects: doc.objects || base.objects, cameras: doc.cameras || base.cameras });
      try {
        return validateDocument(merged);
      } catch {
        return base;
      }
    }
    throw e;
  }
}
