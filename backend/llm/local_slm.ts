import { config } from '../config.js';
import { ChatMessage } from '../types/domain.js';
import {
  cleanHallucinatedGreetings,
  cleanRepetitiveLoops,
  cleanSentenceBoundaries,
  cleanSystemPromptEchoes,
} from './text_cleanup.js';

export class LocalSlmEngine {
  private generator: any = null;
  private isLoading = false;
  private isReady = false;
  private modelId: string;

  constructor(modelId?: string) {
    this.modelId = modelId || config.localSlmModelId;
  }

  public getStatus() {
    return {
      isReady: this.isReady,
      isLoading: this.isLoading,
      modelId: this.modelId,
      enabled: config.enableLocalSlm,
    };
  }

  public async init(): Promise<boolean> {
    if (this.isReady) return true;
    if (!config.enableLocalSlm) return false;
    if (this.isLoading) {
      while (this.isLoading) await new Promise(r => setTimeout(r, 200));
      return this.isReady;
    }

    this.isLoading = true;
    try {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = config.modelCacheDir;
      if (config.offlineMode) env.allowRemoteModels = false;
      this.generator = await pipeline('text-generation', this.modelId, { dtype: 'q4' });
      this.isReady = true;
      return true;
    } catch (err: any) {
      console.warn(`⚠️  [LocalSLM] Failed to load ${this.modelId}:`, err.message);
      return false;
    } finally {
      this.isLoading = false;
    }
  }

  public async generate(options: {
    prompt: string;
    systemPrompt: string;
    history?: ChatMessage[];
    maxNewTokens?: number;
    temperature?: number;
    allowedNames?: string[];
  }): Promise<string> {
    const ok = await this.init();
    if (!ok || !this.generator) {
      throw new Error('Local SLM is disabled or unavailable.');
    }

    const messages: ChatMessage[] = [{ role: 'system', content: options.systemPrompt }];
    if (options.history?.length) {
      for (const h of options.history.slice(-4)) {
        if (h.role === 'user' || h.role === 'assistant') messages.push(h);
      }
    }
    messages.push({ role: 'user', content: options.prompt });

    const output = await this.generator(messages, {
      max_new_tokens: options.maxNewTokens || 90,
      do_sample: false,
      repetition_penalty: 1.25,
      no_repeat_ngram_size: 3,
      temperature: options.temperature ?? 0.2,
    });

    let reply = '';
    const gen = output?.[0]?.generated_text;
    if (Array.isArray(gen)) {
      reply = [...gen].reverse().find(m => m?.role === 'assistant')?.content || '';
    } else if (typeof gen === 'string') {
      reply = gen.includes('<|im_start|>assistant')
        ? gen.split('<|im_start|>assistant').pop() || ''
        : gen;
    }

    reply = reply.replace(/<\|.*?\|>/g, '').trim();
    return cleanHallucinatedGreetings(
      cleanRepetitiveLoops(cleanSystemPromptEchoes(cleanSentenceBoundaries(reply))),
      options.allowedNames
    );
  }
}

export const localSlm = new LocalSlmEngine();
