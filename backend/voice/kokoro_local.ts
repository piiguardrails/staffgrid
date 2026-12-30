import { config } from '../config.js';
import { enforceEnglishKokoroVoice } from './kokoro_guard.js';
import { buildTtsCacheKey, getCachedTts, putCachedTts } from './tts_cache.js';

let ttsInstance: any = null;
let isLoading = false;
let loadError: string | null = null;

export function getLocalKokoroStatus() {
  return {
    enabled: config.enableLocalKokoro,
    ready: Boolean(ttsInstance),
    loading: isLoading,
    dtype: config.kokoroDtype,
    model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    license: 'Apache-2.0',
    error: loadError,
  };
}

/**
 * Lazy-load embedded Kokoro-82M ONNX model via kokoro-js (Apache 2.0, CPU-friendly).
 */
export async function initLocalKokoro(): Promise<boolean> {
  if (ttsInstance) return true;
  if (!config.enableLocalKokoro) return false;
  if (isLoading) {
    while (isLoading) await new Promise(r => setTimeout(r, 150));
    return Boolean(ttsInstance);
  }

  isLoading = true;
  loadError = null;
  try {
    console.log(`🔊 [Kokoro-JS] Loading Apache-2.0 Kokoro-82M ONNX on CPU (dtype: ${config.kokoroDtype})...`);
    const t0 = Date.now();
    // @ts-ignore - kokoro-js ships ESM JS
    const { KokoroTTS } = await import('kokoro-js');
    ttsInstance = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
      dtype: config.kokoroDtype,
      device: 'cpu',
    });
    console.log(`✅ [Kokoro-JS] Ready in ${Date.now() - t0}ms (offline CPU TTS active)!`);
    return true;
  } catch (err: any) {
    loadError = err?.message || String(err);
    console.warn(`⚠️  [Kokoro-JS] Could not initialize (${loadError}).`);
    return false;
  } finally {
    isLoading = false;
  }
}

/**
 * Encode Float32 PCM samples (-1..1) into a standard 16-bit mono WAV Buffer.
 */
function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20);  // PCM format
  buffer.writeUInt16LE(1, 22);  // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buffer.writeUInt16LE(2, 32);  // Block align
  buffer.writeUInt16LE(16, 34); // Bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), offset);
    offset += 2;
  }
  return buffer;
}

export async function synthesizeWithLocalKokoro(opts: {
  text: string;
  voice?: string;
  gender?: 'male' | 'female' | 'nonbinary';
  speed?: number;
}): Promise<{ audioDataUri: string; engine: string; voiceUsed: string; latencyMs: number } | null> {
  if (!config.enableLocalKokoro) return null;
  const ok = await initLocalKokoro();
  if (!ok || !ttsInstance) return null;

  const t0 = Date.now();
  const voiceUsed = enforceEnglishKokoroVoice(opts.voice, opts.gender || 'male');
  const speed = opts.speed ?? 1.0;
  const cacheKey = buildTtsCacheKey(`kokoro-${config.kokoroDtype}`, voiceUsed, speed, opts.text);
  const cached = getCachedTts(cacheKey, 'wav');
  if (cached) {
    return {
      audioDataUri: `data:audio/wav;base64,${cached.buffer.toString('base64')}`,
      engine: `kokoro-js (cached 0ms)`,
      voiceUsed,
      latencyMs: Date.now() - t0,
    };
  }
  try {
    const audio = await ttsInstance.generate(opts.text, {
      voice: voiceUsed,
      speed,
    });
    const rawSamples: Float32Array =
      audio?.audio instanceof Float32Array ? audio.audio : new Float32Array(audio?.audio || []);
    const sampleRate: number = Number(audio?.sampling_rate || 24000);
    if (rawSamples.length === 0) return null;

    const wav = encodeWav(rawSamples, sampleRate);
    putCachedTts(cacheKey, wav, 'wav');
    return {
      audioDataUri: `data:audio/wav;base64,${wav.toString('base64')}`,
      engine: `kokoro-js (Apache-2.0 ${config.kokoroDtype} CPU)`,
      voiceUsed,
      latencyMs: Date.now() - t0,
    };
  } catch (err: any) {
    console.warn(`⚠️  [Kokoro-JS] Synthesis failed (${err.message}).`);
    return null;
  }
}
