import WebSocket from 'ws';
import type {
  AudioCallback,
  ProviderCapabilities,
  SessionConfig,
  StateCallback,
  TranscriptCallback,
  VoiceProvider,
  VoiceState,
} from '@liora/core';

export type WebSocketFactory = (
  url: string,
  headers: Record<string, string>,
) => WebSocket;

const DEFAULT_WS_FACTORY: WebSocketFactory = (url, headers) =>
  new WebSocket(url, { headers });

function toBuffer(pcm16: Buffer | Uint8Array): Buffer {
  if (Buffer.isBuffer(pcm16)) {
    return pcm16;
  }
  return Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
}

function isBenignCancelError(code: string, message: string): boolean {
  if (code === 'response_cancel_not_active') {
    return true;
  }
  return message.toLowerCase().includes('no active response');
}

export abstract class RealtimeBaseAdapter implements VoiceProvider {
  abstract readonly caps: ProviderCapabilities;

  protected ws: WebSocket | null = null;
  protected activeResponse = false;
  private closedByUser = false;
  private readonly wsFactory: WebSocketFactory;

  private readonly audioListeners = new Set<AudioCallback>();
  private readonly transcriptListeners = new Set<TranscriptCallback>();
  private readonly stateListeners = new Set<StateCallback>();

  constructor(wsFactory: WebSocketFactory = DEFAULT_WS_FACTORY) {
    this.wsFactory = wsFactory;
  }

  protected abstract getWsUrl(cfg: SessionConfig): string;
  protected abstract getHeaders(cfg: SessionConfig): Record<string, string>;
  protected abstract buildSessionUpdate(
    cfg: SessionConfig,
  ): Record<string, unknown>;

  isActiveResponse(): boolean {
    return this.activeResponse;
  }

  onAudio(cb: AudioCallback): void {
    this.audioListeners.add(cb);
  }

  onTranscript(cb: TranscriptCallback): void {
    this.transcriptListeners.add(cb);
  }

  onState(cb: StateCallback): void {
    this.stateListeners.add(cb);
  }

  protected emitAudio(pcm16: Buffer): void {
    for (const cb of this.audioListeners) {
      cb(pcm16);
    }
  }

  protected emitTranscript(
    who: 'user' | 'assistant',
    text: string,
    final: boolean,
  ): void {
    for (const cb of this.transcriptListeners) {
      cb(who, text, final);
    }
  }

  protected emitState(state: VoiceState, detail?: string): void {
    for (const cb of this.stateListeners) {
      cb(state, detail);
    }
  }

  protected sendJson(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  async connect(cfg: SessionConfig): Promise<void> {
    if (!cfg.apiKey || !cfg.apiKey.trim()) {
      const msg = '未配置 xAI API Key，请先在设置中填写。';
      this.emitState('error', msg);
      throw new Error(msg);
    }

    this.closedByUser = false;
    this.activeResponse = false;
    this.emitState('connecting');

    const url = this.getWsUrl(cfg);
    const headers = this.getHeaders(cfg);
    const socket = this.wsFactory(url, headers);
    this.ws = socket;

    await new Promise<void>((resolve, reject) => {
      let settled = false;

      const handleOpen = (): void => {
        if (settled) return;
        settled = true;
        try {
          this.sendJson(this.buildSessionUpdate(cfg));
          this.emitState('listening');
          resolve();
        } catch (err) {
          reject(err);
        }
      };

      const handleError = (err: Error): void => {
        const safeMsg = err?.message || '实时语音连接失败，请检查网络或 VPN。';
        if (!settled) {
          settled = true;
          this.emitState('error', safeMsg);
          reject(new Error(safeMsg));
          return;
        }
        this.emitState('error', safeMsg);
      };

      const handleClose = (code: number, reasonBuf: Buffer): void => {
        this.activeResponse = false;
        this.ws = null;
        const reason = reasonBuf?.toString('utf8') || '';
        if (!settled) {
          settled = true;
          const msg = reason || `连接被远端关闭（code=${code}）`;
          this.emitState('error', msg);
          reject(new Error(msg));
          return;
        }
        this.emitState(
          'closed',
          this.closedByUser ? undefined : reason || `code=${code}`,
        );
      };

      socket.once('open', handleOpen);
      socket.on('error', handleError);
      socket.on('close', handleClose);
      socket.on('message', (raw: WebSocket.RawData) => {
        const text =
          typeof raw === 'string'
            ? raw
            : Buffer.isBuffer(raw)
              ? raw.toString('utf8')
              : Array.isArray(raw)
                ? Buffer.concat(raw).toString('utf8')
                : Buffer.from(raw).toString('utf8');
        try {
          const event = JSON.parse(text) as Record<string, unknown>;
          this.handleServerEvent(event);
        } catch {
          // Ignore malformed frames without logging raw content
        }
      });
    });
  }

  sendAudio(pcm16: Buffer | Uint8Array): void {
    const buf = toBuffer(pcm16);
    if (buf.byteLength === 0) return;
    this.sendJson({
      type: 'input_audio_buffer.append',
      audio: buf.toString('base64'),
    });
  }

  sendText(text: string): void {
    this.injectContext(text, true);
  }

  injectContext(text: string, triggerResponse = false): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: trimmed }],
      },
    });
    if (triggerResponse) {
      this.sendJson({ type: 'response.create' });
    }
  }

  interrupt(): void {
    if (!this.activeResponse) {
      return;
    }
    this.activeResponse = false;
    this.sendJson({ type: 'response.cancel' });
  }

  async close(): Promise<void> {
    this.closedByUser = true;
    this.activeResponse = false;
    const socket = this.ws;
    this.ws = null;
    if (!socket) {
      return;
    }
    if (
      socket.readyState === WebSocket.CLOSED ||
      socket.readyState === WebSocket.CLOSING
    ) {
      return;
    }
    await new Promise<void>((resolve) => {
      const done = (): void => resolve();
      socket.once('close', done);
      socket.close(1000, 'client_close');
      setTimeout(done, 500).unref();
    });
  }

  protected handleServerEvent(event: Record<string, unknown>): void {
    const type = typeof event.type === 'string' ? event.type : '';
    switch (type) {
      case 'response.created': {
        this.activeResponse = true;
        this.emitState('thinking');
        break;
      }
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        const delta = event.delta;
        if (typeof delta === 'string' && delta.length > 0) {
          this.activeResponse = true;
          this.emitAudio(Buffer.from(delta, 'base64'));
          this.emitState('speaking');
        }
        break;
      }
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta': {
        const delta = event.delta;
        if (typeof delta === 'string' && delta.length > 0) {
          this.emitTranscript('assistant', delta, false);
        }
        break;
      }
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done': {
        const transcript = event.transcript;
        if (typeof transcript === 'string' && transcript.length > 0) {
          this.emitTranscript('assistant', transcript, true);
        }
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const transcript = event.transcript;
        if (typeof transcript === 'string' && transcript.trim().length > 0) {
          this.emitTranscript('user', transcript.trim(), true);
        }
        break;
      }
      case 'input_audio_buffer.speech_started': {
        this.emitState('listening', 'speech_started');
        break;
      }
      case 'response.done': {
        this.activeResponse = false;
        this.emitState('listening', 'response_done');
        break;
      }
      case 'response.cancelled': {
        this.activeResponse = false;
        this.emitState('listening', 'cancelled');
        break;
      }
      case 'response.failed': {
        this.activeResponse = false;
        const resp = (event.response as Record<string, unknown> | undefined) ?? {};
        const statusDetails =
          (resp.status_details as Record<string, unknown> | undefined) ?? {};
        const errObj =
          (statusDetails.error as Record<string, unknown> | undefined) ?? {};
        const code = String(errObj.code ?? '');
        const message = String(errObj.message ?? '模型响应失败');
        if (!isBenignCancelError(code, message)) {
          this.emitState('error', message);
        } else {
          this.emitState('listening');
        }
        break;
      }
      case 'error': {
        const errObj =
          (event.error as Record<string, unknown> | undefined) ?? event;
        const code = String(errObj.code ?? '');
        const message = String(errObj.message ?? '');
        if (isBenignCancelError(code, message)) {
          return;
        }
        this.emitState('error', message || code || '实时语音服务返回错误');
        break;
      }
      default:
        break;
    }
  }
}
