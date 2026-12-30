/**
 * Kokoro-82M English Voice Guard
 *
 * Kokoro voice ID prefixes determine the phonemizer language:
 *   a = American English (af_*, am_*)
 *   b = British English  (bf_*, bm_*)
 *   i = Italian (DO NOT use for English personas — e.g. if_sara, im_nicola)
 *   h = Hindi, e = Spanish, f = French
 */

export const VALID_ENGLISH_PREFIXES = ['af_', 'am_', 'bf_', 'bm_'] as const;

export const ALLOWED_KOKORO_VOICES = {
  female: ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'bf_emma'],
  male: ['am_michael', 'am_puck', 'am_fenrir', 'am_adam', 'bm_george', 'bm_fable'],
} as const;

export function isEnglishKokoroVoice(voice?: string | null): boolean {
  if (!voice || typeof voice !== 'string') return false;
  const v = voice.trim().toLowerCase();
  return VALID_ENGLISH_PREFIXES.some(prefix => v.startsWith(prefix));
}

export function enforceEnglishKokoroVoice(
  voice?: string | null,
  gender: 'male' | 'female' | 'nonbinary' = 'male'
): string {
  if (isEnglishKokoroVoice(voice)) {
    return voice!.trim().toLowerCase();
  }
  return gender === 'female' ? 'af_bella' : 'am_michael';
}
