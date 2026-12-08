const DEFAULT_XAI_API_BASE = 'https://api.x.ai/v1';
const DEFAULT_XAI_VISION_MODEL = 'grok-4.20-0309-non-reasoning';

const SCREEN_VISION_SYSTEM_PROMPT = `你是桌面陪伴体 Liora 的极速视觉观察助手。只用 1 句凝练自然的中文（不超过 40 字）概括用户当前前台应用正在做什么，以及肉眼可见的关键焦点或报错。
严禁照抄代码、列清单或使用“在这张截图中”等废话。`;

export async function analyzeScreenFrame(
  imageDataUrl: string,
  apiKey: string,
  previousSummary?: string,
  activeWindowTitleOrFetch?: string | typeof fetch,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const actualFetch: typeof fetch =
    typeof activeWindowTitleOrFetch === 'function' ? activeWindowTitleOrFetch : fetchImpl;
  const activeWindowTitle =
    typeof activeWindowTitleOrFetch === 'string' ? activeWindowTitleOrFetch.trim() : '';

  const trimmedUrl = imageDataUrl.trim();
  if (!trimmedUrl.startsWith('data:image/')) {
    throw new Error('屏幕画面格式无效，需要 base64 图片数据。');
  }

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error('未配置 xAI API Key，无法启用屏幕视觉陪伴。');
  }

  const apiBase = (process.env.XAI_API_BASE || DEFAULT_XAI_API_BASE)
    .trim()
    .replace(/\/+$/, '');
  const model = (process.env.XAI_VISION_MODEL || DEFAULT_XAI_VISION_MODEL).trim();

  const promptParts: string[] = [];
  if (activeWindowTitle) {
    promptParts.push(
      `当前前台窗口：${activeWindowTitle}（请重点观察这个前台应用的内容，而不是背景桌面图标）。`,
    );
  }
  if (previousSummary?.trim()) {
    promptParts.push(`上次画面：${previousSummary.trim()}`);
    promptParts.push('用 1 句（≤40字）说出最新画面变化或正在做的事。');
  } else {
    promptParts.push('用 1 句（≤40字）说出用户此刻前台屏幕在做什么。');
  }
  const userPrompt = promptParts.join('\n');

  let res: Response;
  try {
    res = await actualFetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 75,
        messages: [
          { role: 'system', content: SCREEN_VISION_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: userPrompt },
              { type: 'image_url', image_url: { url: trimmedUrl } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('无法连接到 xAI 视觉服务，请确认本机 VPN 已开启。');
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error('xAI API Key 无效或无视觉模型权限。');
  }
  if (!res.ok) {
    throw new Error(`xAI 视觉请求失败（HTTP ${res.status}）。`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const summary = (data.choices?.[0]?.message?.content || '').trim();
  if (!summary) {
    throw new Error('视觉模型未返回有效描述。');
  }

  console.info(`[screen-vision] analyzed frame ok (len=${summary.length})`);
  return summary;
}
