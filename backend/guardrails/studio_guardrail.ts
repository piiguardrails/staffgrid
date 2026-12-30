import axios from 'axios';
import { config } from '../config.js';
import { LocalGuardrailProvider } from './local_guardrail.js';
import { GuardrailProvider, MaskResult } from './types.js';

/**
 * Optional adapter for connecting VirtualDesk to Enterprise PII Guardrail Studio.
 * Automatically falls back to the local regex/entropy masker if Studio is unreachable.
 */
export class StudioGuardrailProvider implements GuardrailProvider {
  public readonly mode = 'studio' as const;
  private fallback = new LocalGuardrailProvider();

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.studioApiKey) {
      headers['Authorization'] = `Bearer ${config.studioApiKey}`;
      headers['X-API-Key'] = config.studioApiKey;
    }
    return headers;
  }

  public async mask(text: string): Promise<MaskResult> {
    if (!config.studioUrl) {
      return this.fallback.mask(text);
    }
    try {
      const localRes = await this.fallback.mask(text);
      const res = await axios.post(
        `${config.studioUrl}/mask`,
        { text: localRes.maskedText },
        { headers: this.getHeaders(), timeout: 4000 }
      );
      const studioMapping = (res.data?.mapping || {}) as Record<string, string>;
      const combinedMapping = { ...localRes.mapping, ...studioMapping };
      const entities = Object.keys(combinedMapping).map(token => ({
        type: token.replace(/[<>\[\]{}()]/g, '').replace(/_\d+$/, ''),
        token,
      }));
      return {
        maskedText: res.data?.masked_text || localRes.maskedText,
        mapping: combinedMapping,
        entities,
        provider: 'studio',
      };
    } catch (err: any) {
      console.warn(`⚠️  [Guardrail] Studio unavailable (${err.message}); using local fallback.`);
      return this.fallback.mask(text);
    }
  }

  public async unmask(text: string, mapping: Record<string, string>): Promise<string> {
    return this.fallback.unmask(text, mapping);
  }
}
