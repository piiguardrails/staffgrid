import axios from 'axios';
import { config } from '../config.js';
import { ChatMessage } from '../types/domain.js';
import { localSlm } from './local_slm.js';
import { stripReasoningAndMeta } from './text_cleanup.js';

export interface LlmGenerateOptions {
  messages: ChatMessage[];
  model?: string;
  provider?: 'openai' | 'openrouter' | 'local';
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
  allowedNames?: string[];
  rawOutput?: boolean; // Set true for structured JSON / tool-call steps (don't append sentence punctuation!)
}

export interface LlmGenerateResult {
  text: string;
  model: string;
  provider: 'openai' | 'openrouter' | 'local' | 'fallback';
  latencyMs: number;
}

/**
 * Unified LLM gateway supporting OpenAI, OpenRouter, optional on-device SLM,
 * and graceful offline fallback (never crashes when no API key is set).
 */
export async function generateCompletion(opts: LlmGenerateOptions): Promise<LlmGenerateResult> {
  const t0 = Date.now();
  const requestedModel = opts.model || config.defaultModel;
  const isOpenRouter =
    opts.provider === 'openrouter' ||
    requestedModel.includes('/') ||
    requestedModel.includes(':free') ||
    (!opts.apiKey && !config.openaiApiKey && Boolean(config.openrouterApiKey));

  const provider: 'openai' | 'openrouter' | 'local' =
    opts.provider === 'local' || requestedModel.startsWith('local')
      ? 'local'
      : isOpenRouter
      ? 'openrouter'
      : 'openai';

  if (provider === 'local') {
    if (config.enableLocalSlm) {
      try {
        const sys = opts.messages.find(m => m.role === 'system')?.content || '';
        const lastUser = [...opts.messages].reverse().find(m => m.role === 'user')?.content || '';
        const history = opts.messages.filter(m => m.role !== 'system').slice(0, -1);
        const text = await localSlm.generate({
          systemPrompt: sys,
          prompt: lastUser,
          history,
          maxNewTokens: opts.maxTokens || 100,
          temperature: opts.temperature ?? 0.2,
          allowedNames: opts.allowedNames,
        });
        return { text, model: localSlm.getStatus().modelId, provider: 'local', latencyMs: Date.now() - t0 };
      } catch (err: any) {
        console.warn(`⚠️  [LLM] Local SLM unavailable (${err.message}). Using fallback.`);
      }
    }
    return { text: '', model: 'local-fallback', provider: 'fallback', latencyMs: Date.now() - t0 };
  }

  const apiKey =
    opts.apiKey || (provider === 'openrouter' ? config.openrouterApiKey : config.openaiApiKey);

  if (!apiKey) {
    return { text: '', model: 'no-api-key', provider: 'fallback', latencyMs: Date.now() - t0 };
  }

  const baseUrl = provider === 'openrouter' ? config.openrouterBaseUrl : config.openaiBaseUrl;
  const chosenModel =
    provider === 'openrouter'
      ? requestedModel.includes('/')
        ? requestedModel
        : 'openrouter/free'
      : requestedModel;

  const callProvider = async (modelToUse: string) => {
    const payload: Record<string, unknown> = {
      model: modelToUse,
      messages: opts.messages,
      temperature: opts.temperature ?? 0.55,
      max_tokens: opts.maxTokens ?? 180,
    };
    if (provider === 'openrouter') {
      payload.reasoning = { max_tokens: 0 };
    }
    return axios.post(`${baseUrl}/chat/completions`, payload, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'VirtualDesk Multi-Agent Workspace',
      },
      timeout: Math.min(config.requestTimeoutMs, 20000),
    });
  };

  const formatOut = (raw: string) =>
    opts.rawOutput
      ? (raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
      : stripReasoningAndMeta(raw);

  try {
    const res = await callProvider(chosenModel);
    const raw =
      res.data?.choices?.[0]?.message?.content || res.data?.choices?.[0]?.message?.reasoning || '';
    const actualModel = res.data?.model || chosenModel;
    return {
      text: formatOut(raw),
      model: actualModel,
      provider,
      latencyMs: Date.now() - t0,
    };
  } catch (err: any) {
    // Auto-retry once on OpenRouter free meta-router if a specific free model 429s or 404s
    const status = err?.response?.status;
    if (provider === 'openrouter' && chosenModel !== 'openrouter/free' && (status === 429 || status === 404 || status === 503)) {
      try {
        const res = await callProvider('openrouter/free');
        const raw =
          res.data?.choices?.[0]?.message?.content || res.data?.choices?.[0]?.message?.reasoning || '';
        return {
          text: formatOut(raw),
          model: res.data?.model || 'openrouter/free',
          provider,
          latencyMs: Date.now() - t0,
        };
      } catch (retryErr: any) {
        console.warn(`⚠️  [LLM] openrouter/free retry failed (${retryErr.message}).`);
      }
    }
    console.warn(`⚠️  [LLM] ${provider} call failed (${err.message}).`);
    return { text: '', model: chosenModel, provider: 'fallback', latencyMs: Date.now() - t0 };
  }
}

export function getProviderStatus() {
  const effectiveOpenRouter = Boolean(config.openrouterApiKey) && (config.defaultProvider === 'openrouter' || !config.openaiApiKey);
  const effectiveModel =
    effectiveOpenRouter && !config.defaultModel.includes('/')
      ? 'openrouter/free'
      : config.defaultModel;
  return {
    defaultProvider: effectiveOpenRouter ? 'openrouter' : config.defaultProvider,
    defaultModel: effectiveModel,
    openaiConfigured: Boolean(config.openaiApiKey),
    openrouterConfigured: Boolean(config.openrouterApiKey),
    localSlm: localSlm.getStatus(),
  };
}
