/**
 * AudioWorkletProcessor for Liora Multi-Provider Voice Shell.
 * Captures mono microphone audio, resamples from browser AudioContext sampleRate
 * to dynamic targetSampleRate (default 24 kHz), converts Float32 -> PCM16 Int16 LE,
 * and emits 40ms chunks (e.g. 960 samples @ 24 kHz) + RMS energy with zero-copy transfer.
 */

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this._targetRate =
      typeof opts.targetSampleRate === "number" && opts.targetSampleRate >= 8000
        ? opts.targetSampleRate
        : 24000;
    this._chunkSamples = Math.max(160, Math.round(this._targetRate * 0.04)); // 40ms
    this._buffer = new Float32Array(this._chunkSamples);
    this._bufferIndex = 0;
    this._resampleRatio = sampleRate / this._targetRate;
    this._phase = 0;
    this._prevSample = 0;
    this._hasPrev = false;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === "setSampleRate" && typeof msg.sampleRate === "number" && msg.sampleRate >= 8000) {
        if (msg.sampleRate !== this._targetRate) {
          this._targetRate = msg.sampleRate;
          this._chunkSamples = Math.max(160, Math.round(this._targetRate * 0.04));
          this._buffer = new Float32Array(this._chunkSamples);
          this._bufferIndex = 0;
          this._resampleRatio = sampleRate / this._targetRate;
          this._phase = 0;
          this._hasPrev = false;
        }
      } else if (msg.type === "reset") {
        this._bufferIndex = 0;
        this._phase = 0;
        this._prevSample = 0;
        this._hasPrev = false;
      }
    };
  }

  _pushSample(sample) {
    this._buffer[this._bufferIndex++] = sample;
    if (this._bufferIndex >= this._chunkSamples) {
      this._flushChunk();
    }
  }

  _flushChunk() {
    const n = this._chunkSamples;
    const pcm16 = new Int16Array(n);
    let sumSq = 0;

    for (let i = 0; i < n; i++) {
      let s = this._buffer[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      sumSq += s * s;
      pcm16[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }

    const rms = Math.sqrt(sumSq / n);
    this._bufferIndex = 0;

    this.port.postMessage(
      { pcm16: pcm16.buffer, rms },
      [pcm16.buffer]
    );
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    if (sampleRate === this._targetRate) {
      for (let i = 0; i < channel.length; i++) {
        this._pushSample(channel[i]);
      }
      return true;
    }

    const len = channel.length;
    const ratio = this._resampleRatio;

    if (!this._hasPrev) {
      this._prevSample = channel[0];
      this._hasPrev = true;
    }

    while (this._phase < len) {
      const idx = Math.floor(this._phase);
      const frac = this._phase - idx;
      const s0 = idx === 0 ? this._prevSample : channel[idx - 1];
      const s1 = channel[idx];
      this._pushSample(s0 + (s1 - s0) * frac);
      this._phase += ratio;
    }

    this._phase -= len;
    this._prevSample = channel[len - 1];
    return true;
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor);
