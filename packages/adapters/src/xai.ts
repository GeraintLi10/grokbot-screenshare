import type {
  ProviderCapabilities,
  SessionConfig,
  VoiceInfo,
} from '@liora/core';
import {
  RealtimeBaseAdapter,
  type WebSocketFactory,
} from './realtime-base.js';

export const DEFAULT_XAI_MODEL = 'grok-voice-latest';
export const DEFAULT_XAI_VOICE = 'liora';

export const DEFAULT_XAI_VOICES: VoiceInfo[] = [
  {
    id: 'liora',
    name: 'Liora',
    description: '温柔慵懒、带气声 · 推荐',
    recommended: true,
  },
  {
    id: 'ara',
    name: 'Ara',
    description: '温暖自然、亲切对话',
  },
  {
    id: 'eve',
    name: 'Eve',
    description: '活泼明亮、富有感染力',
  },
  {
    id: 'sal',
    name: 'Sal',
    description: '顺滑平衡、清脆耐听',
  },
  {
    id: 'rex',
    name: 'Rex',
    description: '自信干练、清晰专业',
  },
  {
    id: 'leo',
    name: 'Leo',
    description: '沉稳有力、低沉磁性',
  },
  {
    id: 'aurora',
    name: 'Aurora',
    description: '柔和空灵、轻声陪伴',
  },
  {
    id: 'carina',
    name: 'Carina',
    description: '细腻知性、柔和叙述',
  },
  {
    id: 'luna',
    name: 'Luna',
    description: '安静治愈、深夜陪伴',
  },
  {
    id: 'orion',
    name: 'Orion',
    description: '从容温和、稳重男声',
  },
  {
    id: 'helix',
    name: 'Helix',
    description: '理性清晰、节奏明快',
  },
  {
    id: 'zagan',
    name: 'Zagan',
    description: '深沉低语、氛围感强',
  },
];

export class XaiAdapter extends RealtimeBaseAdapter {
  readonly id = 'xai' as const;
  readonly caps: ProviderCapabilities = {
    inputSampleRate: 24000,
    outputSampleRate: 24000,
    supportsServerVad: true,
    supportsInterrupt: true,
    voiceOptions: DEFAULT_XAI_VOICES.map((v) => ({ ...v })),
  };

  constructor(wsFactory?: WebSocketFactory) {
    super(wsFactory);
  }

  protected getWsUrl(cfg: SessionConfig): string {
    const model = (cfg.model || DEFAULT_XAI_MODEL).trim();
    return `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(model)}`;
  }

  protected getHeaders(cfg: SessionConfig): Record<string, string> {
    return {
      Authorization: `Bearer ${(cfg.apiKey || '').trim()}`,
    };
  }

  protected buildSessionUpdate(cfg: SessionConfig): Record<string, unknown> {
    const vad = cfg.vad ?? {};
    const turnDetection =
      cfg.turnDetection === 'manual'
        ? null
        : {
            type: 'server_vad',
            threshold: vad.threshold ?? 0.45,
            prefix_padding_ms: vad.prefixPaddingMs ?? 250,
            silence_duration_ms: vad.silenceDurationMs ?? 450,
          };

    return {
      type: 'session.update',
      session: {
        voice: (cfg.voice || DEFAULT_XAI_VOICE).trim(),
        instructions: cfg.instructions,
        turn_detection: turnDetection,
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
          },
          output: {
            format: { type: 'audio/pcm', rate: 24000 },
            speed: cfg.speed ?? 1.0,
          },
        },
      },
    };
  }
}

function parseVoiceListPayload(data: unknown): VoiceInfo[] {
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as Record<string, unknown> | null)?.voices)
      ? ((data as Record<string, unknown>).voices as unknown[])
      : Array.isArray((data as Record<string, unknown> | null)?.data)
        ? ((data as Record<string, unknown>).data as unknown[])
        : [];

  const parsed: VoiceInfo[] = [];
  for (const item of items) {
    if (typeof item === 'string' && item.trim()) {
      const id = item.trim().toLowerCase();
      parsed.push({
        id,
        name: id.charAt(0).toUpperCase() + id.slice(1),
      });
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const rawId = rec.id ?? rec.voice_id ?? rec.name;
      if (typeof rawId === 'string' && rawId.trim()) {
        const id = rawId.trim().toLowerCase();
        const name =
          typeof rec.name === 'string' && rec.name.trim()
            ? rec.name.trim()
            : id.charAt(0).toUpperCase() + id.slice(1);
        const description =
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim()
            : undefined;
        parsed.push({ id, name, description });
      }
    }
  }
  return parsed;
}

export async function listXaiVoices(
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VoiceInfo[]> {
  const merged = new Map<string, VoiceInfo>();
  for (const voice of DEFAULT_XAI_VOICES) {
    merged.set(voice.id.toLowerCase(), { ...voice });
  }

  const trimmedKey = apiKey?.trim();
  if (trimmedKey) {
    let res: Response;
    try {
      res = await fetchImpl('https://api.x.ai/v1/models', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
        },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new Error('无法连接到 xAI 服务器，请确认本机 VPN 已开启后重试。');
    }

    if (res.status === 401 || res.status === 403) {
      throw new Error('xAI API Key 无效或没有权限，请检查后重试。');
    }
    if (!res.ok) {
      throw new Error(`xAI Key 校验失败（HTTP ${res.status}），请稍后重试。`);
    }

    // Best-effort dynamic voice discovery (ignore 404 or unsupported endpoints)
    for (const url of [
      'https://api.x.ai/v1/voices',
      'https://api.x.ai/v1/tts/voices',
    ]) {
      try {
        const vRes = await fetchImpl(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${trimmedKey}`,
          },
          signal: AbortSignal.timeout(5000),
        });
        if (vRes.ok) {
          const payload = (await vRes.json()) as unknown;
          for (const discovered of parseVoiceListPayload(payload)) {
            if (!merged.has(discovered.id)) {
              merged.set(discovered.id, discovered);
            }
          }
        }
      } catch {
        // Ignore optional discovery endpoint errors
      }
    }
  }

  return Array.from(merged.values());
}
