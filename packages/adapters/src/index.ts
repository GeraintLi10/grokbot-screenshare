import type { VoiceProvider } from '@liora/core';
import {
  DEFAULT_XAI_MODEL,
  DEFAULT_XAI_VOICE,
  DEFAULT_XAI_VOICES,
  XaiAdapter,
  listXaiVoices,
} from './xai.js';

export { RealtimeBaseAdapter } from './realtime-base.js';
export type { WebSocketFactory } from './realtime-base.js';
export {
  DEFAULT_XAI_MODEL,
  DEFAULT_XAI_VOICE,
  DEFAULT_XAI_VOICES,
  XaiAdapter,
  listXaiVoices,
} from './xai.js';

export function createXaiAdapter(): VoiceProvider {
  return new XaiAdapter();
}
