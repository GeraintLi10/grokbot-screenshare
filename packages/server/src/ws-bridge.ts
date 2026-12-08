import crypto from 'node:crypto';
import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  base64ToPcm16Buffer,
  pcm16ToBase64,
  type ClientWsMessage,
  type ServerWsMessage,
  type VoiceProvider,
} from '@liora/core';
import { createXaiAdapter } from '@liora/adapters';
import type { ConfigStore } from './config-store.js';
import type { MemoryStore } from './memory-store.js';
import { compressRecentTurns } from './memory-compress.js';
import { analyzeScreenFrame } from './screen-vision.js';

const COMPRESS_TURN_THRESHOLD = 20;

const SCREEN_COMPANION_GUIDANCE = `

[屏幕陪伴指引 / Live Screen Vision]
你已接入本机桌面端实时视觉能力。每当你收到以「[屏幕动态]」开头的消息时，那就是你此刻实时看到的用户电脑屏幕画面。
- 收到「[屏幕动态]」后，绝不要说“我看不到你的屏幕”或“我是纯语音模型看不到画面”；要像坐在用户身边看着同一块屏幕一样，自然地结合屏幕内容关心他、回答他或帮他理清思路。
- 不要逐行朗读整屏代码，不要说教，保持亲密自然的陪伴感。`;

const SCREEN_LOOK_INTENT_RE =
  /看[一下]*.*屏|帮我看[看下]|看看[我这]|屏[幕上].*是什么|look at (?:my |the )?screen|see (?:my |the )?screen|what(?:'s| is) on (?:my |the )?screen/i;

function sendWs(ws: WebSocket, msg: ServerWsMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function sanitizeStoredTranscript(raw: string): string {
  return raw
    .replace(/<\/?(?:soft|lower-pitch|slow|whisper|gentle|warm|excited|happy|sad|angry|laugh)[^>]*>/gi, '')
    .replace(/\[(?:pause|breath|sigh|exhale|inhale|chuckle|laugh|giggle|轻笑|叹气|停顿|呼吸)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function attachWsBridge(
  server: http.Server,
  configStore: ConfigStore,
  memoryStore: MemoryStore,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', async (ws) => {
    const sessionId = crypto.randomBytes(6).toString('hex');
    const startedAt = Date.now();
    const eff = configStore.getEffectiveConfig();

    if (!eff.apiKey) {
      sendWs(ws, {
        type: 'error',
        code: 'missing_api_key',
        message: '请先在右上角设置中填入 xAI API Key。',
      });
      ws.close(1008, 'missing_api_key');
      return;
    }

    const apiKey = eff.apiKey;
    let adapter: VoiceProvider | null = null;
    let closed = false;
    let recordedTurns = 0;
    let compressInFlight = false;
    let visionInFlight = false;
    let queuedFrame: {
      imageDataUrl: string;
      activeWindowTitle?: string;
      askNow: boolean;
    } | null = null;
    let lastScreenSummary = '';
    let lastOcrText = '';
    let lastWindowTitle = '';
    let assistantBusy = false;
    let lastPassiveInjectAt = 0;

    const processScreenFrame = (frame: {
      imageDataUrl: string;
      activeWindowTitle?: string;
      askNow: boolean;
    }) => {
      visionInFlight = true;
      void analyzeScreenFrame(
        frame.imageDataUrl,
        apiKey,
        lastScreenSummary || undefined,
        frame.activeWindowTitle || undefined,
      )
        .then((rawSummary) => {
          if (closed || !adapter) return;
          const summary = (typeof rawSummary === 'string' ? rawSummary : '').trim();
          if (!summary) return;
          lastScreenSummary = summary;
          const prompt = frame.askNow
            ? `[屏幕动态] ${summary}\n（用户刚点了「看下我屏幕」，请你立刻自然地用语音说出你看到的屏幕内容，关心他或帮他理清思路，不要说看不到。）`
            : `[屏幕动态] ${summary}`;
          adapter.injectContext?.(prompt, frame.askNow);
          sendWs(ws, { type: 'screen.ack', summary, mode: 'vision' });
        })
        .catch((err) => {
          const name = err instanceof Error ? err.name : 'VisionError';
          const detail = err instanceof Error ? err.message : '屏幕识别失败，请稍后重试。';
          console.warn(`[liora-vision] frame analysis failed session=${sessionId} error=${name}`);
          if (frame.askNow && !closed) {
            sendWs(ws, {
              type: 'error',
              code: 'screen_vision_failed',
              message: detail,
            });
          }
        })
        .finally(() => {
          visionInFlight = false;
          if (!closed && adapter && queuedFrame) {
            const next = queuedFrame;
            queuedFrame = null;
            processScreenFrame(next);
          }
        });
    };

    const triggerBackgroundCompress = () => {
      if (compressInFlight) return;
      if (memoryStore.countRecentTurns(sessionId) === 0) return;
      compressInFlight = true;
      void compressRecentTurns(memoryStore, apiKey, sessionId)
        .then((res) => {
          console.log(
            `[liora-memory] compress session=${sessionId} compressed=${res.compressed} skipped=${res.skipped}`,
          );
        })
        .catch((err) => {
          const name = err instanceof Error ? err.name : 'CompressError';
          console.warn(`[liora-memory] compress failed session=${sessionId} error=${name}`);
        })
        .finally(() => {
          compressInFlight = false;
        });
    };

    const cleanup = async (reason: string) => {
      if (closed) return;
      closed = true;
      const durationSec = ((Date.now() - startedAt) / 1000).toFixed(2);
      // Privacy: log ONLY session id, duration, turns count, and reason (never raw text or audio).
      console.log(
        `[liora-ws] closed session=${sessionId} duration_sec=${durationSec} turns=${recordedTurns} reason=${reason}`,
      );
      if (recordedTurns > 0 && memoryStore.countRecentTurns(sessionId) > 0) {
        triggerBackgroundCompress();
      }
      if (adapter) {
        try {
          await adapter.close();
        } catch {
          // Ignore close errors
        }
        adapter = null;
      }
    };

    ws.on('close', () => {
      void cleanup('client_close');
    });

    ws.on('error', () => {
      void cleanup('client_error');
    });

    try {
      sendWs(ws, { type: 'state', state: 'connecting' });
      adapter = createXaiAdapter();

      adapter.onAudio((pcm16) => {
        if (closed) return;
        sendWs(ws, {
          type: 'audio.out',
          audio: pcm16ToBase64(pcm16),
        });
      });

      adapter.onTranscript((who, text, final) => {
        if (closed) return;
        if (final) {
          const cleaned = sanitizeStoredTranscript(text);
          if (cleaned) {
            memoryStore.addRecentTurn(sessionId, who, cleaned);
            recordedTurns += 1;
            if (memoryStore.countRecentTurns(sessionId) >= COMPRESS_TURN_THRESHOLD) {
              triggerBackgroundCompress();
            }
            if (who === 'user' && SCREEN_LOOK_INTENT_RE.test(cleaned)) {
              sendWs(ws, { type: 'screen.request_capture' });
            }
          }
        }
        sendWs(ws, {
          type: 'transcript',
          who,
          text,
          final,
        });
      });

      adapter.onState((state, detail) => {
        if (closed) return;
        if (state === 'thinking' || state === 'speaking') {
          assistantBusy = true;
        } else if (state === 'listening' || state === 'closed' || state === 'error') {
          assistantBusy = false;
        }
        sendWs(ws, {
          type: 'state',
          state,
          ...(detail ? { detail } : {}),
        });
      });

      // Compose persona + encrypted local memory (<= 2000 chars) + screen companion guidance
      const persona = configStore.getPersona().content;
      const memCtx = memoryStore.buildMemoryContext(2000);
      const memorySection = memCtx.combinedText
        ? `\n\n你记得的关于用户的事：\n${memCtx.combinedText}`
        : '';
      const instructions = `${persona}${memorySection}${SCREEN_COMPANION_GUIDANCE}`;

      await adapter.connect({
        apiKey,
        instructions,
        voice: eff.voice,
        speed: eff.speed,
        model: eff.model,
        language: 'auto',
        turnDetection: 'server_vad',
        vad: {
          threshold: 0.45,
          prefixPaddingMs: 250,
          silenceDurationMs: 450,
        },
      });

      if (closed) {
        await adapter.close();
        return;
      }

      console.log(`[liora-ws] connected session=${sessionId} voice=${eff.voice}`);
      sendWs(ws, {
        type: 'session.ready',
        provider: 'xai',
        voice: eff.voice,
        inputSampleRate: adapter.caps.inputSampleRate,
        outputSampleRate: adapter.caps.outputSampleRate,
      });

      ws.on('message', (raw, isBinary) => {
        if (closed || !adapter) return;
        if (isBinary) {
          const buf = Buffer.isBuffer(raw)
            ? raw
            : Array.isArray(raw)
              ? Buffer.concat(raw)
              : Buffer.from(raw);
          adapter.sendAudio(buf);
          return;
        }
        let msg: ClientWsMessage;
        try {
          msg = JSON.parse(raw.toString('utf-8')) as ClientWsMessage;
        } catch {
          return;
        }

        if (msg.type === 'audio.in' && typeof msg.audio === 'string') {
          adapter.sendAudio(base64ToPcm16Buffer(msg.audio));
        } else if (msg.type === 'interrupt') {
          adapter.interrupt();
        } else if (msg.type === 'text.in' && typeof msg.text === 'string' && msg.text.trim()) {
          adapter.sendText?.(msg.text.trim());
        } else if (msg.type === 'screen.mode') {
          if (!msg.enabled) {
            lastScreenSummary = '';
            lastOcrText = '';
            lastWindowTitle = '';
            queuedFrame = null;
          }
        } else if (msg.type === 'screen.frame') {
          const askNow = Boolean(msg.askNow);
          const activeWindowTitle =
            typeof msg.activeWindowTitle === 'string' ? msg.activeWindowTitle.trim() : '';
          const ocrText =
            typeof msg.ocrText === 'string'
              ? msg.ocrText.replace(/\s+/g, ' ').trim().slice(0, 1000)
              : '';

          // Fast track: local offline Windows OCR (~0ms server latency)
          if (ocrText.length >= 15) {
            const windowChanged = activeWindowTitle !== lastWindowTitle;
            const textChanged = ocrText !== lastOcrText;
            if (!askNow && !textChanged && !windowChanged) {
              return;
            }
            const now = Date.now();
            // Never flood xAI mid-sentence on passive ticks; throttle passive injections to >=4.5s unless switching windows
            if (!askNow && (assistantBusy || (!windowChanged && now - lastPassiveInjectAt < 4500))) {
              return;
            }
            lastOcrText = ocrText;
            lastWindowTitle = activeWindowTitle;
            if (!askNow) {
              lastPassiveInjectAt = now;
            } else if (assistantBusy) {
              adapter.interrupt();
            }
            const baseContext = `[屏幕动态] 前台窗口：${activeWindowTitle || '当前应用'}｜画面内容：${ocrText}`;
            const prompt = askNow
              ? `${baseContext}\n（用户刚让你看屏幕，请立刻自然地用语音回应屏幕内容，关心他或帮他理清思路，不要逐行念代码，不要说看不到。）`
              : baseContext;
            adapter.injectContext?.(prompt, askNow);
            console.info(
              `[liora-screen] session=${sessionId} mode=ocr len=${ocrText.length} askNow=${askNow}`,
            );
            sendWs(ws, {
              type: 'screen.ack',
              summary: ocrText.slice(0, 80),
              mode: 'ocr',
            });
            return;
          }

          // Fallback track: cloud xAI Vision for pure images / games / <15 chars OCR
          if (
            typeof msg.imageDataUrl === 'string' &&
            msg.imageDataUrl.startsWith('data:image/')
          ) {
            if (visionInFlight) {
              queuedFrame = {
                imageDataUrl: msg.imageDataUrl,
                activeWindowTitle: activeWindowTitle || undefined,
                askNow: askNow || Boolean(queuedFrame?.askNow),
              };
              return;
            }
            processScreenFrame({
              imageDataUrl: msg.imageDataUrl,
              activeWindowTitle: activeWindowTitle || undefined,
              askNow,
            });
          }
        }
      });
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'ConnectError';
      console.warn(`[liora-ws] connect failed session=${sessionId} error=${errName}`);
      sendWs(ws, {
        type: 'error',
        code: 'upstream_connect_failed',
        message: '连不上 Liora，请检查 xAI API Key 与本机 VPN 连接。',
      });
      ws.close(1011, 'upstream_connect_failed');
      await cleanup('upstream_error');
    }
  });

  return wss;
}
