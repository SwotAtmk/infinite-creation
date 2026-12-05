// 3D 导演台 AI 助手：一句话生成/修改场景
// 输入 { message, document, history } → 输出 { reply, document }
import { NextResponse } from 'next/server';
import { loadConfig, llmChat } from '@/lib/core/index.js';
import { DIRECTOR_CHAT_SYSTEM_PROMPT, buildDirectorChatUserPrompt } from '@/lib/director/prompts.js';
import { validateDocument, DirectorSchemaError, defaultDocument } from '@/lib/director/schema.js';
import { normalizeDoc } from '@/lib/director/normalize.js';

export const dynamic = 'force-dynamic';

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const message = String(body?.message || '').trim();
  if (!message) return NextResponse.json({ error: '缺少 message' }, { status: 400 });
  const cfg = loadConfig().llm;
  if (!cfg?.baseUrl) return NextResponse.json({ error: '未配置 LLM Base URL，请先到「设置」里配置' }, { status: 400 });

  const base = body?.document && typeof body.document === 'object' ? body.document : null;
  const history = Array.isArray(body?.history) ? body.history.slice(-8) : [];
  const messages = [
    { role: 'system', content: DIRECTOR_CHAT_SYSTEM_PROMPT },
    { role: 'user', content: buildDirectorChatUserPrompt(message, base, history) },
  ];

  try {
    const { content } = await llmChat(cfg, messages, { json: true, temperature: 0.4, maxTokens: 8000 });
    let parsed;
    try {
      parsed = JSON.parse(String(content).replace(/```json|```/g, '').trim());
    } catch {
      return NextResponse.json({ error: 'AI 返回的不是有效 JSON，请再试一次', raw: String(content).slice(0, 300) }, { status: 500 });
    }
    const doc = normalizeDoc(parsed.document || parsed, base);
    let validated;
    try {
      validated = validateDocument(doc);
      if (validated !== doc) validated = normalizeDoc(validated, base);
    } catch (e) {
      if (e instanceof DirectorSchemaError) {
        return NextResponse.json({ error: 'AI 生成的文档校验失败：' + e.message, raw: String(content).slice(0, 300) }, { status: 500 });
      }
      throw e;
    }
    return NextResponse.json({ reply: String(parsed.reply || '已完成修改'), document: validated });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
