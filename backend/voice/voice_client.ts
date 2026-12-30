import axios from 'axios';
import { config } from '../config.js';
import { getStreamingTtsStatus } from './elevenlabs_stream.js';
import { ALLOWED_KOKORO_VOICES, enforceEnglishKokoroVoice } from './kokoro_guard.js';
import { getLocalKokoroStatus, synthesizeWithLocalKokoro } from './kokoro_local.js';
import { getLocalPiperStatus, synthesizeWithLocalPiper } from './piper_local.js';
import { getTtsCacheStats } from './tts_cache.js';

export interface TtsResult {
  audioDataUri: string;
  engine: string;
  voiceUsed: string;
}

// Fast negative/positive reachability cache so offline servers cost 0ms per turn
const healthCache: Record<string, { ok: boolean; checkedAt: number }> = {};
const CACHE_TTL_MS = 30_000;

async function isReachableCached(url: string, force = false): Promise<boolean> {
  const now = Date.now();
  const cached = healthCache[url];
  if (!force && cached && now - cached.checkedAt < CACHE_TTL_MS) {
    return cached.ok;
  }
  try {
    await axios.get(url, { timeout: 250 });
    healthCache[url] = { ok: true, checkedAt: now };
    return true;
  } catch {
    healthCache[url] = { ok: false, checkedAt: now };
    return false;
  }
}

export async function getVoiceHealth() {
  const [kokoroHttp, openvoice] = await Promise.all([
    isReachableCached(`${config.kokoroTtsUrl}/v1/audio/voices`, true),
    isReachableCached(`${config.openvoiceUrl}/health`, true),
  ]);
  return {
    streaming: getStreamingTtsStatus(),
    piperLocal: getLocalPiperStatus(),
    kokoroLocal: getLocalKokoroStatus(),
    kokoroHttp: { reachable: kokoroHttp, url: config.kokoroTtsUrl, license: 'Apache-2.0' },
    openvoice: { reachable: openvoice, url: config.openvoiceUrl, license: 'MIT' },
    cache: getTtsCacheStats(),
    allowedEnglishVoices: ALLOWED_KOKORO_VOICES,
    browserFallback: true,
  };
}

export async function synthesizeSpeech(opts: {
  text: string;
  voice?: string;
  employeeId?: string;
  gender?: 'male' | 'female' | 'nonbinary';
  speed?: number;
  preferEngine?: 'auto' | 'piper' | 'kokoro';
}): Promise<TtsResult | null> {
  const text = (opts.text || '').trim();
  if (!text) return null;

  const voiceUsed = enforceEnglishKokoroVoice(opts.voice, opts.gender || 'male');

  // 0. Local MIT Piper CPU TTS (fast real-time offline neural voice, zero API key, cached 0ms repeats!)
  if (opts.preferEngine !== 'kokoro' && getLocalPiperStatus().ready) {
    const piper = await synthesizeWithLocalPiper({
      text,
      employeeId: opts.employeeId,
      gender: opts.gender,
      speed: opts.speed,
    });
    if (piper) {
      return {
        audioDataUri: piper.audioDataUri,
        engine: piper.engine,
        voiceUsed: piper.voiceUsed,
      };
    }
  }

  // 1. External Kokoro-82M HTTP server ONLY if cached reachable (zero timeout penalty when offline)
  if (await isReachableCached(`${config.kokoroTtsUrl}/v1/audio/voices`)) {
    try {
      const res = await axios.post(
        `${config.kokoroTtsUrl}/v1/audio/speech`,
        {
          model: 'kokoro',
          input: text,
          voice: voiceUsed,
          response_format: 'mp3',
          speed: opts.speed ?? 1.0,
        },
        { responseType: 'arraybuffer', timeout: 4000 }
      );
      const b64 = Buffer.from(res.data).toString('base64');
      return {
        audioDataUri: `data:audio/mpeg;base64,${b64}`,
        engine: 'kokoro-82m-http',
        voiceUsed,
      };
    } catch {
      healthCache[`${config.kokoroTtsUrl}/v1/audio/voices`] = { ok: false, checkedAt: Date.now() };
    }
  }

  // 2. Embedded kokoro-js ONNX CPU — ONLY if already warmed up & ready (never block live speech on download!)
  const localStatus = getLocalKokoroStatus();
  if (localStatus.enabled && localStatus.ready) {
    const local = await synthesizeWithLocalKokoro({
      text,
      voice: voiceUsed,
      gender: opts.gender,
      speed: opts.speed,
    });
    if (local) {
      return {
        audioDataUri: local.audioDataUri,
        engine: local.engine,
        voiceUsed: local.voiceUsed,
      };
    }
  }

  // 3. Optional OpenVoice v2 (MIT) HTTP microservice ONLY if cached reachable
  if (await isReachableCached(`${config.openvoiceUrl}/health`)) {
    try {
      const res = await axios.post(
        `${config.openvoiceUrl}/api/voice/fast-tts`,
        { text, voice: voiceUsed, rate: opts.speed ?? 1.0 },
        { timeout: 6000 }
      );
      if (res.data?.success && res.data?.audioDataUri) {
        return {
          audioDataUri: res.data.audioDataUri,
          engine: res.data.engine || 'openvoice-v2 (MIT)',
          voiceUsed,
        };
      }
    } catch {
      healthCache[`${config.openvoiceUrl}/health`] = { ok: false, checkedAt: Date.now() };
    }
  }

  return null;
}

export function cleanWisprText(raw: string): string {
  return (raw || '')
    .replace(/\b(uh+|um+|er+|ah+)\b[\s,]*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
