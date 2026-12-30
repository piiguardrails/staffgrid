import axios from 'axios';
import { Readable } from 'stream';
import { config } from '../config.js';

/**
 * Distinct ElevenLabs premade voice IDs mapped per VirtualDesk teammate.
 * Override any mapping via ELEVENLABS_VOICE_MAP='{"emp-vishal-01":"<voiceId>"}' in .env.
 */
const DEFAULT_ELEVENLABS_VOICES: Record<string, string> = {
  'emp-ceo-01': 'pNInz6obpgDQGcFmaJgB',    // Adam — crisp executive male
  'emp-cfo-01': '21m00Tcm4TlvDq8ikWAM',    // Rachel — calm analytical female
  'emp-arch-01': 'ErXwobaYiN019PkySvjV',   // Antoni — steady technical male
  'emp-hr-01': 'TxGEqnHWrfWFTfGW9XjX',     // Josh — warm conversational male
  'emp-vishal-01': 'VR6AewLTigWG4xSOukaG', // Arnold — confident engineering male
  'emp-clo-01': 'EXAVITQu4vr4xnSDxMaL',    // Bella — poised articulate female
};

const DEFAULT_OPENAI_VOICES: Record<string, string> = {
  'emp-ceo-01': 'onyx',
  'emp-cfo-01': 'nova',
  'emp-arch-01': 'echo',
  'emp-hr-01': 'fable',
  'emp-vishal-01': 'ash',
  'emp-clo-01': 'shimmer',
};

function parseCustomVoiceMap(): Record<string, string> {
  const raw = process.env.ELEVENLABS_VOICE_MAP;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveElevenLabsVoiceId(employeeId?: string, gender?: string): string {
  const custom = parseCustomVoiceMap();
  if (employeeId && custom[employeeId]) return custom[employeeId];
  if (employeeId && DEFAULT_ELEVENLABS_VOICES[employeeId]) return DEFAULT_ELEVENLABS_VOICES[employeeId];
  return gender === 'female' ? '21m00Tcm4TlvDq8ikWAM' : 'pNInz6obpgDQGcFmaJgB';
}

export function resolveOpenAiVoice(employeeId?: string, gender?: string): string {
  if (employeeId && DEFAULT_OPENAI_VOICES[employeeId]) return DEFAULT_OPENAI_VOICES[employeeId];
  return gender === 'female' ? 'nova' : 'onyx';
}

export function getStreamingTtsStatus() {
  const hasEleven = Boolean(config.elevenlabsApiKey);
  const hasOpenAi = Boolean(config.openaiApiKey);
  const activeEngine =
    config.voiceProvider === 'fast'
      ? 'fast'
      : config.voiceProvider === 'kokoro'
      ? 'kokoro'
      : config.voiceProvider === 'elevenlabs' && hasEleven
      ? 'elevenlabs'
      : config.voiceProvider === 'openai' && hasOpenAi
      ? 'openai'
      : hasEleven
      ? 'elevenlabs'
      : hasOpenAi
      ? 'openai'
      : 'fast';

  return {
    configuredProvider: config.voiceProvider,
    activeEngine,
    elevenlabs: {
      configured: hasEleven,
      model: config.elevenlabsModel,
      latencyProfile: '~75ms TTFB streaming',
      license: 'Commercial API (no revenue cap)',
    },
    openaiTts: {
      configured: hasOpenAi,
      model: config.openaiTtsModel,
      latencyProfile: '~250ms TTFB streaming',
      license: 'Commercial API (no revenue cap)',
    },
  };
}

export interface StreamAudioResult {
  stream: Readable;
  contentType: string;
  engine: string;
  voiceUsed: string;
}

export async function openInstantTtsStream(opts: {
  text: string;
  employeeId?: string;
  gender?: string;
  speed?: number;
  provider?: 'auto' | 'elevenlabs' | 'openai';
}): Promise<StreamAudioResult | null> {
  const text = (opts.text || '').trim();
  if (!text) return null;

  const pref = opts.provider || (config.voiceProvider === 'openai' ? 'openai' : 'auto');
  const tryEleven = Boolean(config.elevenlabsApiKey) && (pref === 'auto' || pref === 'elevenlabs');
  const tryOpenAi = Boolean(config.openaiApiKey) && (pref === 'auto' || pref === 'openai');

  // 1. ElevenLabs Flash v2.5 (~75ms TTFB HTTP MP3 stream)
  if (tryEleven) {
    const voiceId = resolveElevenLabsVoiceId(opts.employeeId, opts.gender);
    try {
      const url = `${config.elevenlabsBaseUrl}/text-to-speech/${encodeURIComponent(voiceId)}/stream?optimize_streaming_latency=4&output_format=mp3_44100_128`;
      const res = await axios.post(
        url,
        {
          text,
          model_id: config.elevenlabsModel,
          voice_settings: {
            stability: 0.45,
            similarity_boost: 0.78,
            style: 0.15,
            use_speaker_boost: true,
            speed: Math.min(1.2, Math.max(0.7, opts.speed ?? 1.0)),
          },
        },
        {
          headers: {
            'xi-api-key': config.elevenlabsApiKey!,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          responseType: 'stream',
          timeout: 12000,
        }
      );
      return {
        stream: res.data as Readable,
        contentType: 'audio/mpeg',
        engine: `elevenlabs (${config.elevenlabsModel})`,
        voiceUsed: voiceId,
      };
    } catch (err: any) {
      console.warn(`⚠️  [ElevenLabs Stream] Failed (${err?.response?.status || err?.message}).`);
    }
  }

  // 2. OpenAI streaming TTS (gpt-4o-mini-tts)
  if (tryOpenAi) {
    const voiceId = resolveOpenAiVoice(opts.employeeId, opts.gender);
    try {
      const res = await axios.post(
        `${config.openaiBaseUrl}/audio/speech`,
        {
          model: config.openaiTtsModel,
          voice: voiceId,
          input: text,
          response_format: 'mp3',
          speed: Math.min(1.5, Math.max(0.7, opts.speed ?? 1.0)),
        },
        {
          headers: {
            Authorization: `Bearer ${config.openaiApiKey!}`,
            'Content-Type': 'application/json',
          },
          responseType: 'stream',
          timeout: 12000,
        }
      );
      return {
        stream: res.data as Readable,
        contentType: 'audio/mpeg',
        engine: `openai (${config.openaiTtsModel})`,
        voiceUsed: voiceId,
      };
    } catch (err: any) {
      console.warn(`⚠️  [OpenAI TTS Stream] Failed (${err?.response?.status || err?.message}).`);
    }
  }

  return null;
}
