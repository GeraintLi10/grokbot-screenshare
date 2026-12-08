/**
 * Lightweight PCM16 (little-endian signed 16-bit) audio helpers.
 */

export function resamplePcm16(
  int16: Int16Array,
  fromRate: number,
  toRate: number,
): Int16Array {
  if (fromRate === toRate || int16.length === 0) {
    return int16;
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(int16.length / ratio));
  const output = new Int16Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = int16[Math.min(idx, int16.length - 1)];
    const s1 = int16[Math.min(idx + 1, int16.length - 1)];
    const interpolated = s0 + (s1 - s0) * frac;
    output[i] = Math.max(-32768, Math.min(32767, Math.round(interpolated)));
  }

  return output;
}

export function pcm16ToBase64(pcm16: Buffer | Uint8Array | Int16Array): string {
  if (Buffer.isBuffer(pcm16)) {
    return pcm16.toString('base64');
  }
  const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
  return Buffer.from(bytes).toString('base64');
}

export function base64ToPcm16Buffer(base64: string): Buffer {
  return Buffer.from(base64, 'base64');
}

export function bufferToInt16Array(buf: Buffer | Uint8Array): Int16Array {
  const byteLength = buf.byteLength - (buf.byteLength % 2);
  if (byteLength === 0) {
    return new Int16Array(0);
  }
  if (buf.byteOffset % 2 === 0) {
    return new Int16Array(buf.buffer, buf.byteOffset, byteLength / 2);
  }
  const copy = new Uint8Array(byteLength);
  copy.set(buf.subarray(0, byteLength));
  return new Int16Array(copy.buffer, 0, byteLength / 2);
}

export function int16ArrayToBuffer(int16: Int16Array): Buffer {
  return Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength);
}

export function computeRms(int16: Int16Array): number {
  if (int16.length === 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = 0; i < int16.length; i++) {
    const norm = int16[i] / 32768;
    sumSq += norm * norm;
  }
  return Math.sqrt(sumSq / int16.length);
}
