export interface AudioChunkPayload {
  base64: string;
  rms: number;
}

export interface AudioEngineCallbacks {
  onMicChunk: (chunk: AudioChunkPayload) => void;
  onPlaybackDrained: () => void;
}

/**
 * High-performance full-duplex Web Audio engine:
 * - AudioWorklet PCM16 capture with dynamic targetSampleRate (40ms chunks)
 * - 25ms-lead gapless PCM16 playback queue
 * - Instant queue flush on barge-in
 * - Real-time AnalyserNode output RMS & spectrum metering
 */
export class AudioEngine {
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private outputGain: GainNode | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private outputTimeDomain: Uint8Array<ArrayBuffer> | null = null;
  private outputFreqData: Uint8Array<ArrayBuffer> | null = null;
  private workletLoaded = false;

  private inputSampleRate = 24000;
  private outputSampleRate = 24000;

  private nextPlayTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private playing = false;
  private fallbackOutputRms = 0;
  private lastMicRms = 0;

  private callbacks: AudioEngineCallbacks;

  constructor(callbacks: AudioEngineCallbacks) {
    this.callbacks = callbacks;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get micRms(): number {
    return this.lastMicRms;
  }

  get freqData(): Uint8Array<ArrayBuffer> | null {
    return this.outputFreqData;
  }

  setSampleRates(inputRate: number, outputRate: number): void {
    if (inputRate >= 8000 && inputRate !== this.inputSampleRate) {
      this.inputSampleRate = inputRate;
      if (this.workletNode) {
        this.workletNode.port.postMessage({
          type: "setSampleRate",
          sampleRate: inputRate,
        });
      }
    }
    if (outputRate >= 8000) {
      this.outputSampleRate = outputRate;
    }
  }

  async start(): Promise<void> {
    if (!this.audioCtx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        this.audioCtx = new Ctor({ sampleRate: this.inputSampleRate });
      } catch {
        this.audioCtx = new Ctor();
      }

      this.outputGain = this.audioCtx.createGain();
      this.outputGain.gain.value = 1.0;

      this.outputAnalyser = this.audioCtx.createAnalyser();
      this.outputAnalyser.fftSize = 256;
      this.outputAnalyser.smoothingTimeConstant = 0.72;
      this.outputTimeDomain = new Uint8Array(this.outputAnalyser.fftSize);
      this.outputFreqData = new Uint8Array(this.outputAnalyser.frequencyBinCount);

      this.outputGain.connect(this.outputAnalyser);
      this.outputAnalyser.connect(this.audioCtx.destination);
    }

    if (this.audioCtx.state === "suspended") {
      await this.audioCtx.resume();
    }

    if (!this.workletLoaded) {
      await this.audioCtx.audioWorklet.addModule("/pcm-worklet.js");
      this.workletLoaded = true;
    }

    if (!this.micStream) {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      this.micSource = this.audioCtx.createMediaStreamSource(this.micStream);
      this.workletNode = new AudioWorkletNode(this.audioCtx, "pcm-capture-processor", {
        processorOptions: { targetSampleRate: this.inputSampleRate },
      });

      this.silentGain = this.audioCtx.createGain();
      this.silentGain.gain.value = 0;

      this.micSource.connect(this.workletNode);
      this.workletNode.connect(this.silentGain);
      this.silentGain.connect(this.audioCtx.destination);

      this.workletNode.port.onmessage = (event: MessageEvent) => {
        const data = event.data as { pcm16?: ArrayBuffer; rms?: number } | null;
        if (!data || !data.pcm16) return;
        const rms = typeof data.rms === "number" ? data.rms : 0;
        this.lastMicRms = rms;
        this.callbacks.onMicChunk({
          base64: arrayBufferToBase64(data.pcm16),
          rms,
        });
      };
    }
  }

  enqueueBase64Pcm16(base64Audio: string): void {
    if (!base64Audio || !this.audioCtx || !this.outputGain) return;

    const { float32, rms } = base64Pcm16ToFloat32(base64Audio);
    if (float32.length === 0) return;

    this.fallbackOutputRms = Math.max(this.fallbackOutputRms * 0.5, rms);

    const buffer = this.audioCtx.createBuffer(1, float32.length, this.outputSampleRate);
    buffer.copyToChannel(float32, 0);

    const source = this.audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.outputGain);

    const now = this.audioCtx.currentTime;
    const startAt = this.nextPlayTime > now + 0.005 ? this.nextPlayTime : now + 0.025;
    source.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;

    this.activeSources.add(source);
    this.playing = true;

    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {
        // Already disconnected
      }
      if (this.activeSources.size === 0) {
        this.playing = false;
        this.fallbackOutputRms = 0;
        this.callbacks.onPlaybackDrained();
      }
    };
  }

  flushPlayback(): void {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop(0);
        src.disconnect();
      } catch {
        // Ignore already-stopped source
      }
    }
    this.activeSources.clear();
    this.nextPlayTime = 0;
    this.playing = false;
    this.fallbackOutputRms = 0;
  }

  sampleOutputRms(): number {
    if (!this.playing || !this.outputAnalyser || !this.outputTimeDomain) {
      return this.playing ? this.fallbackOutputRms : 0;
    }
    this.outputAnalyser.getByteTimeDomainData(this.outputTimeDomain);
    if (this.outputFreqData) {
      this.outputAnalyser.getByteFrequencyData(this.outputFreqData);
    }
    let sumSq = 0;
    const arr = this.outputTimeDomain;
    for (let i = 0; i < arr.length; i++) {
      const v = (arr[i] - 128) / 128;
      sumSq += v * v;
    }
    return Math.max(Math.sqrt(sumSq / arr.length), this.fallbackOutputRms * 0.4);
  }

  stopMic(): void {
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // Ignore
      }
      this.workletNode = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // Ignore
      }
      this.micSource = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // Ignore
      }
      this.silentGain = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    this.lastMicRms = 0;
  }

  stopAll(): void {
    this.flushPlayback();
    this.stopMic();
  }
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(binary);
}

export function base64Pcm16ToFloat32(base64Str: string): {
  float32: Float32Array<ArrayBuffer>;
  rms: number;
} {
  const binary = atob(base64Str);
  const byteLen = binary.length;
  const sampleCount = Math.floor(byteLen / 2);
  const bytes = new Uint8Array(new ArrayBuffer(byteLen));
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  const view = new DataView(bytes.buffer);
  const float32 = new Float32Array(new ArrayBuffer(sampleCount * 4));
  let sumSq = 0;

  for (let i = 0; i < sampleCount; i++) {
    const s = view.getInt16(i * 2, true) / 32768;
    float32[i] = s;
    sumSq += s * s;
  }

  const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;
  return { float32, rms };
}
