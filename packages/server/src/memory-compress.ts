import type { MemoryStore } from './memory-store.js';

export interface CompressResult {
  compressed: number;
  skipped: boolean;
  summaryId?: number;
  profileUpdatedKeys?: string[];
  reason?: string;
  error?: string;
}

const DEFAULT_XAI_API_BASE = 'https://api.x.ai/v1';
const DEFAULT_XAI_TEXT_MODEL = 'grok-4.20-0309-non-reasoning';

const COMPRESS_SYSTEM_PROMPT = `你是一个私密记忆整理助手。请根据提供的对话记录和已有用户画像，提炼出简短的中文对话摘要和需要新增/更新的用户画像字段。
严格只输出合法的 JSON 对象，不要包含任何额外解释或 Markdown 标记，格式如下：
{
  "summary": "简短对话摘要（2-4句，抓住情绪、重要事件和延续话题）",
  "profile_updates": {
    "称呼": "",
    "喜好": "",
    "禁忌": "",
    "重要日期": "",
    "近况": ""
  }
}
规则：
1. profile_updates 中只保留本次对话里新出现或有实质更新的非空字段；未提及的字段不要输出或留空。
2. summary 必须简洁自然、客观准确，控制在 2-4 句内。
3. 严禁虚构对话中没有出现的信息。`;

function extractJsonObject(rawText: string): Record<string, unknown> {
  let text = rawText.trim();
  const fenceMatch = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
  if (fenceMatch) {
    text = fenceMatch[1];
  } else {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      text = text.slice(start, end + 1);
    }
  }
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Model response is not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export async function compressRecentTurns(
  store: MemoryStore,
  apiKey: string,
  sessionId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CompressResult> {
  const turns = store.getRecentTurns(sessionId);
  if (turns.length === 0) {
    return { compressed: 0, skipped: true };
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    console.warn(
      `[memory-compress] skipped: missing XAI_API_KEY (pending_turns=${turns.length})`,
    );
    return { compressed: 0, skipped: true, reason: 'missing_api_key' };
  }

  const apiBase = (process.env.XAI_API_BASE || DEFAULT_XAI_API_BASE)
    .trim()
    .replace(/\/+$/, '');
  const model = (process.env.XAI_TEXT_MODEL || DEFAULT_XAI_TEXT_MODEL).trim();

  const existingProfile = store.getProfile();
  const transcriptBlock = turns
    .map((turn) => `${turn.role === 'user' ? 'user' : 'Liora'}: ${turn.content}`)
    .join('\n');

  const userMessage =
    `已有用户画像：${JSON.stringify(existingProfile)}\n\n` +
    `本次对话记录：\n${transcriptBlock}`;

  let data: Record<string, unknown>;
  try {
    const res = await fetchImpl(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: COMPRESS_SYSTEM_PROMPT },
          { role: 'user', content: userMessage },
        ],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      console.error(
        `[memory-compress] HTTP error status=${res.status} turns=${turns.length}`,
      );
      return { compressed: 0, skipped: false, error: `http_${res.status}` };
    }
    data = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    const errName = err instanceof Error ? err.name : 'UnknownError';
    console.error(
      `[memory-compress] request failed turns=${turns.length} error=${errName}`,
    );
    return { compressed: 0, skipped: false, error: errName };
  }

  let parsed: Record<string, unknown>;
  try {
    const choices = data.choices as Array<{
      message?: { content?: string };
    }>;
    const content = choices?.[0]?.message?.content ?? '';
    parsed = extractJsonObject(content);
  } catch {
    console.error(
      `[memory-compress] invalid model JSON turns=${turns.length}`,
    );
    return { compressed: 0, skipped: false, error: 'invalid_model_json' };
  }

  const summary =
    typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  const rawUpdates = parsed.profile_updates;
  const profileUpdates: Record<string, string> = {};
  if (rawUpdates && typeof rawUpdates === 'object' && !Array.isArray(rawUpdates)) {
    for (const [k, v] of Object.entries(rawUpdates as Record<string, unknown>)) {
      const ks = k.trim();
      const vs = typeof v === 'string' ? v.trim() : '';
      if (ks && vs) {
        profileUpdates[ks] = vs;
      }
    }
  }

  let summaryId: number | undefined;
  if (summary) {
    summaryId = store.addSummary(summary);
  }
  if (Object.keys(profileUpdates).length > 0) {
    store.upsertProfile(profileUpdates);
  }

  const cleared = store.clearRecentTurns(sessionId);
  console.info(
    `[memory-compress] completed turns=${turns.length} cleared=${cleared} summary_added=${Boolean(summary)} profile_keys=${Object.keys(profileUpdates).length}`,
  );

  return {
    compressed: cleared,
    skipped: false,
    summaryId,
    profileUpdatedKeys: Object.keys(profileUpdates),
  };
}
