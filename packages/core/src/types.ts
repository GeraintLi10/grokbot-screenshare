export type ProviderId = 'xai';

export interface VoiceInfo {
  id: string;
  name: string;
  description?: string;
  recommended?: boolean;
}

export interface ProviderCapabilities {
  inputSampleRate: number;
  outputSampleRate: number;
  supportsServerVad: boolean;
  supportsInterrupt: boolean;
  voiceOptions: VoiceInfo[];
}

export interface VadConfig {
  threshold?: number;
  prefixPaddingMs?: number;
  silenceDurationMs?: number;
}

export interface SessionConfig {
  apiKey?: string;
  instructions: string;
  voice?: string;
  speed?: number;
  model?: string;
  language?: 'auto' | 'en' | 'zh';
  turnDetection?: 'server_vad' | 'manual';
  vad?: VadConfig;
}

export type VoiceState =
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'closed'
  | 'error';

export type AudioCallback = (pcm16: Buffer | Uint8Array) => void;
export type TranscriptCallback = (
  who: 'user' | 'assistant',
  text: string,
  final: boolean,
) => void;
export type StateCallback = (state: VoiceState, detail?: string) => void;

export interface VoiceProvider {
  readonly id?: ProviderId;
  readonly caps: ProviderCapabilities;
  connect(cfg: SessionConfig): Promise<void>;
  sendAudio(pcm16: Buffer | Uint8Array): void;
  sendText?(text: string): void;
  injectContext?(text: string, triggerResponse?: boolean): void;
  interrupt(): void;
  close(): Promise<void>;
  onAudio(cb: AudioCallback): void;
  onTranscript(cb: TranscriptCallback): void;
  onState(cb: StateCallback): void;
}

export interface XaiConfigView {
  configured: boolean;
  keyHint: string | null;
  voice: string;
  model: string;
  speed: number;
  screenIntervalSec: number;
  voices: VoiceInfo[];
  hasAvatar: boolean;
  avatarUrl: string | null;
}

export interface PersonaView {
  content: string;
  isCustom: boolean;
  defaultContent: string;
}

export interface MemorySummaryItem {
  id: number;
  text: string;
  createdAt: string;
}

export interface MemorySnapshot {
  profile: Record<string, string>;
  summaries: MemorySummaryItem[];
  pendingTurns: number;
}

export type ClientWsMessage =
  | { type: 'audio.in'; audio: string }
  | { type: 'interrupt' }
  | { type: 'text.in'; text: string }
  | { type: 'screen.mode'; enabled: boolean }
  | {
      type: 'screen.frame';
      imageDataUrl: string;
      askNow?: boolean;
      activeWindowTitle?: string;
      ocrText?: string;
    };

export type ServerWsMessage =
  | {
      type: 'session.ready';
      provider: ProviderId;
      voice: string;
      inputSampleRate: number;
      outputSampleRate: number;
    }
  | { type: 'audio.out'; audio: string }
  | { type: 'transcript'; who: 'user' | 'assistant'; text: string; final: boolean }
  | { type: 'state'; state: VoiceState; detail?: string }
  | { type: 'screen.ack'; summary: string; mode?: 'ocr' | 'vision' }
  | { type: 'screen.request_capture' }
  | { type: 'error'; code: string; message: string };
