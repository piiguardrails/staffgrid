import { Router } from 'express';
import { openInstantTtsStream } from '../voice/elevenlabs_stream.js';
import { ALLOWED_KOKORO_VOICES, isEnglishKokoroVoice } from '../voice/kokoro_guard.js';
import { getLocalKokoroStatus, initLocalKokoro } from '../voice/kokoro_local.js';
import { getLocalPiperStatus, prewarmLocalPiper, synthesizeWithLocalPiper } from '../voice/piper_local.js';
import { cleanWisprText, getVoiceHealth, synthesizeSpeech } from '../voice/voice_client.js';

export const voiceRouter = Router();

voiceRouter.get('/voice/health', async (_req, res) => {
  res.json({ success: true, ...(await getVoiceHealth()) });
});

voiceRouter.post('/voice/prewarm', async (_req, res) => {
  const piper = prewarmLocalPiper();
  const ok = await initLocalKokoro();
  res.json({ success: ok || piper.ready, piper, status: getLocalKokoroStatus() });
});

voiceRouter.get('/voice/allowed', (_req, res) => {
  res.json({ success: true, voices: ALLOWED_KOKORO_VOICES });
});

/**
 * Progressive HTTP audio stream:
 *   1. ElevenLabs Flash v2.5 (~75ms TTFB) if ELEVENLABS_API_KEY is set
 *   2. OpenAI gpt-4o-mini-tts (~250ms TTFB) if OPENAI_API_KEY is set
 *   3. Local MIT Piper CPU (~300ms-700ms offline, 0ms cached!) with zero API key
 */
voiceRouter.get('/voice/stream', async (req, res) => {
  const text = String(req.query.text || '').trim();
  if (!text) return res.status(400).json({ success: false, error: 'Query param "text" is required.' });

  const employeeId = req.query.employeeId ? String(req.query.employeeId) : undefined;
  const gender = req.query.gender ? String(req.query.gender) : undefined;
  const speed = req.query.speed ? Number(req.query.speed) : undefined;
  const reqProvider = String(req.query.provider || 'auto');

  if (reqProvider !== 'piper') {
    const streamRes = await openInstantTtsStream({
      text: text.slice(0, 1000),
      employeeId,
      gender,
      speed,
      provider: reqProvider === 'elevenlabs' || reqProvider === 'openai' ? reqProvider : 'auto',
    });

    if (streamRes) {
      res.setHeader('Content-Type', streamRes.contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Voice-Engine', streamRes.engine);
      res.setHeader('X-Voice-Id', streamRes.voiceUsed);
      streamRes.stream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      req.on('close', () => {
        try { streamRes.stream.destroy(); } catch {}
      });
      streamRes.stream.pipe(res);
      return;
    }
  }

  // Zero-key local fallback: MIT Piper CPU (fast, offline, public-domain voices, SHA-256 cached!)
  if (getLocalPiperStatus().ready) {
    const piperRes = await synthesizeWithLocalPiper({ text: text.slice(0, 600), employeeId, gender, speed });
    if (piperRes) {
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Voice-Engine', piperRes.engine);
      res.setHeader('X-Voice-Id', piperRes.voiceUsed);
      res.setHeader('X-Voice-Cached', piperRes.cached ? '1' : '0');
      res.setHeader('X-Voice-Latency-Ms', String(piperRes.latencyMs));
      res.send(piperRes.wavBuffer);
      return;
    }
  }

  return res.status(503).json({
    success: false,
    error: 'No streaming or local Piper TTS ready.',
  });
});

voiceRouter.post('/voice/fast-tts', async (req, res) => {
  const { text, voice, employeeId, gender, speed, rate, preferEngine } = req.body || {};
  if (!text || typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ success: false, error: 'Field "text" is required.' });
  }
  const result = await synthesizeSpeech({
    text,
    voice,
    employeeId,
    gender,
    speed: speed || rate || 1.0,
    preferEngine: preferEngine === 'kokoro' || preferEngine === 'piper' ? preferEngine : 'auto',
  });
  if (!result) {
    return res.status(503).json({
      success: false,
      error: 'No neural TTS server reachable. Use browser SpeechSynthesis fallback.',
      voiceValid: isEnglishKokoroVoice(voice),
    });
  }
  res.json({ success: true, ...result });
});

voiceRouter.post('/speech/clean', (req, res) => {
  res.json({ success: true, cleaned: cleanWisprText(String(req.body?.text || '')) });
});
