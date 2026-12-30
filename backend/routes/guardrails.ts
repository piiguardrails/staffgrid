import { Router } from 'express';
import {
  configureGuardrails,
  getGuardrailStatus,
  guardrail,
  testStudioConnection,
} from '../guardrails/index.js';
import { GuardrailMode } from '../guardrails/types.js';

export const guardrailsRouter = Router();

guardrailsRouter.get('/guardrails/status', async (req, res) => {
  const check = req.query.check !== 'false';
  const status = await getGuardrailStatus(check);
  res.json({ success: true, ...status });
});

guardrailsRouter.post('/guardrails/config', async (req, res) => {
  const { mode, studioUrl, studioApiKey } = req.body || {};
  const validModes: GuardrailMode[] = ['local', 'studio', 'off'];
  if (mode !== undefined && !validModes.includes(mode)) {
    return res.status(400).json({ success: false, error: 'mode must be "local", "studio", or "off".' });
  }
  let cleanUrl: string | undefined;
  if (typeof studioUrl === 'string') {
    const trimmed = studioUrl.trim();
    if (trimmed) {
      try {
        const parsed = new URL(trimmed);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          return res.status(400).json({ success: false, error: 'studioUrl must use http:// or https://.' });
        }
        cleanUrl = trimmed;
      } catch {
        return res.status(400).json({ success: false, error: 'Invalid studioUrl.' });
      }
    } else {
      cleanUrl = '';
    }
  }
  // Never forward an old Studio API key to a newly changed URL unless explicitly supplied
  const current = await getGuardrailStatus(false);
  const urlChanged = cleanUrl !== undefined && cleanUrl.replace(/\/+$/, '') !== current.studioUrl.replace(/\/+$/, '');
  const nextKey =
    typeof studioApiKey === 'string' && studioApiKey.trim()
      ? studioApiKey.trim()
      : urlChanged
      ? ''
      : undefined;

  configureGuardrails({
    mode: mode as GuardrailMode | undefined,
    studioUrl: cleanUrl,
    studioApiKey: nextKey,
  });
  const status = await getGuardrailStatus(true);
  res.json({ success: true, ...status });
});

guardrailsRouter.post('/guardrails/studio/test', async (_req, res) => {
  const studio = await testStudioConnection();
  res.json({ success: studio.connected, studio });
});

/**
 * Zero-PII Sandbox: runs the active guardrail pipeline on sample text WITHOUT calling any LLM.
 * Returns the exact redacted string the LLM would receive + entity types + round-trip unmask check.
 */
guardrailsRouter.post('/guardrails/test', async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ success: false, error: 'Field "text" is required.' });

  let masked;
  try {
    masked = await guardrail.mask(text);
  } catch (err: any) {
    return res.status(err?.statusCode || 503).json({
      success: false,
      error: err?.message || 'PII Guardrail unavailable.',
    });
  }
  // Demonstrate bracket-agnostic unmasking using a simulated LLM reply that swaps <TOKEN> to [TOKEN]
  const simulatedLlmReply = masked.maskedText.replace(/<([A-Z0-9_]+)>/g, '[$1]');
  const unmasked = await guardrail.unmask(simulatedLlmReply, masked.mapping);

  res.json({
    success: true,
    provider: masked.provider,
    configuredMode: guardrail.mode,
    maskedText: masked.maskedText,
    entityCount: masked.entities.length,
    entities: masked.entities,
    interceptionCounts: masked.interceptionCounts || {},
    highlightedHtml: masked.highlightedHtml || null,
    unmaskedRoundTripOk: unmasked === text,
    latencyMs: masked.latencyMs ?? 0,
  });
});
