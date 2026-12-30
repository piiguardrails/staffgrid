import axios, { AxiosInstance } from 'axios';
import http from 'http';
import https from 'https';
import { config } from '../config.js';
import { LocalGuardrailProvider } from './local_guardrail.js';
import { GuardrailProvider, MaskResult, StudioConfig, StudioConnectionStatus } from './types.js';

export class GuardrailUnavailableError extends Error {
  public readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'GuardrailUnavailableError';
  }
}

interface StudioMaskResponse {
  masked_text: string;
  mapping: Record<string, string>;
  interception_counts?: Record<string, number>;
  highlighted_html?: string;
}

interface StudioUnmaskResponse {
  unmasked_text: string;
}

/**
 * Full-fidelity adapter for Enterprise PII Guardrail Studio.
 * Matches the PII Guardrail Studio HTTP API contract:
 *   - GET  /health       -> handshake + latency
 *   - GET  /api/config   -> ACTIVE_PROFILES, AVAILABLE_ENTITIES, MAX_PAYLOAD_LENGTH
 *   - POST /mask         -> { text } -> { masked_text, mapping, interception_counts, highlighted_html }
 *   - POST /unmask       -> { text, mapping } -> { unmasked_text } (with bracket expansion + local sweep)
 * Uses keepAlive: false and retries once on transient socket resets; falls back cleanly to local masker.
 */
export class StudioGuardrailProvider implements GuardrailProvider {
  public readonly mode = 'studio' as const;
  private fallback = new LocalGuardrailProvider();
  private studioUrl: string;
  private studioApiKey?: string;
  private timeoutMs: number;
  public lastFallbackUsed = false;

  constructor(studioUrl = '', studioApiKey?: string, timeoutMs = 8000) {
    this.studioUrl = (studioUrl || '').trim().replace(/\/+$/, '');
    this.studioApiKey = studioApiKey || undefined;
    this.timeoutMs = timeoutMs;
  }

  public configure(studioUrl: string, studioApiKey?: string) {
    this.studioUrl = (studioUrl || '').trim().replace(/\/+$/, '');
    this.studioApiKey = studioApiKey !== undefined ? (studioApiKey.trim() || undefined) : this.studioApiKey;
  }

  public getUrl(): string {
    return this.studioUrl;
  }

  public hasApiKey(): boolean {
    return Boolean(this.studioApiKey);
  }

  private createHttpClient(timeout = this.timeoutMs): AxiosInstance {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.studioApiKey) {
      headers['x-api-key'] = this.studioApiKey;
      headers['Authorization'] = `Bearer ${this.studioApiKey}`;
    }
    return axios.create({
      baseURL: this.studioUrl,
      headers,
      timeout,
      httpAgent: new http.Agent({ keepAlive: false }),
      httpsAgent: new https.Agent({ keepAlive: false }),
    });
  }

  public async testConnection(timeoutMs = 3000): Promise<StudioConnectionStatus> {
    if (!this.studioUrl) {
      return {
        configured: false,
        url: '',
        connected: false,
        status: 'STUDIO_URL not configured',
        latencyMs: 0,
      };
    }
    const t0 = Date.now();
    const client = this.createHttpClient(timeoutMs);
    try {
      const res = await client.get('/health');
      const latencyMs = Date.now() - t0;
      const connected = res.status >= 200 && res.status < 300;
      let studioCfg: StudioConfig | null = null;
      if (connected) {
        try {
          const cfgRes = await client.get<StudioConfig>('/api/config');
          studioCfg = cfgRes.data || null;
        } catch {}
      }
      return {
        configured: true,
        url: this.studioUrl,
        connected,
        status: res.data?.status || (connected ? 'ok' : `HTTP ${res.status}`),
        latencyMs,
        appName: studioCfg?.APP_NAME,
        activeProfiles: studioCfg?.ACTIVE_PROFILES,
        availableEntities: studioCfg?.AVAILABLE_ENTITIES,
      };
    } catch (err: any) {
      return {
        configured: true,
        url: this.studioUrl,
        connected: false,
        status: err?.message || 'Connection failed',
        latencyMs: Date.now() - t0,
      };
    }
  }

  private expandMapping(mapping: Record<string, string>): Record<string, string> {
    const expanded: Record<string, string> = {};
    for (const [key, val] of Object.entries(mapping || {})) {
      expanded[key] = val;
      const inner = key.replace(/^[<\[{(]+|[>\]})]+$/g, '');
      if (inner) {
        expanded[`<${inner}>`] = val;
        expanded[`[${inner}]`] = val;
        expanded[`{${inner}}`] = val;
        expanded[`(${inner})`] = val;
      }
    }
    return expanded;
  }

  public async mask(text: string): Promise<MaskResult> {
    const t0 = Date.now();
    this.lastFallbackUsed = false;
    if (!this.studioUrl) {
      if (config.studioFailClosed) {
        throw new GuardrailUnavailableError('PII Guardrail Studio is not configured and STUDIO_FAIL_CLOSED=true.');
      }
      this.lastFallbackUsed = true;
      const localRes = await this.fallback.mask(text);
      return { ...localRes, latencyMs: Date.now() - t0 };
    }

    const client = this.createHttpClient();
    const callMask = () => client.post<StudioMaskResponse>('/mask', { text });
    try {
      let res;
      try {
        res = await callMask();
      } catch (err: any) {
        if (err.code === 'ECONNRESET' || err.message?.includes('socket hang up') || err.message?.includes('ECONNABORTED')) {
          console.warn('🔄 [Guardrail] Transient Studio reset on /mask, retrying...');
          res = await callMask();
        } else {
          throw err;
        }
      }

      const data = res.data || ({} as StudioMaskResponse);
      const studioMasked = data.masked_text ?? text;
      const studioMapping = data.mapping || {};

      // Secondary local safety sweep ONLY on plain-text segments outside existing Studio tokens
      // (Studio can emit partial-preview tokens like <EMAIL_1:pXXXX.XXXX@XXXXXXe.com> that must NOT be double-masked!)
      const tokenRe = /(<[A-Z][A-Z0-9_]*(?::[^<>]*)?>)/g;
      const segments = studioMasked.split(tokenRe);
      const sweepMapping: Record<string, string> = {};
      const sweepEntities: Array<{ type: string; token: string }> = [];
      let secretIdx = 0;

      const rebuilt = await Promise.all(
        segments.map(async (seg) => {
          if (!seg) return '';
          if (seg.startsWith('<') && seg.endsWith('>') && /^<[A-Z][A-Z0-9_]*(?::[^<>]*)?>$/.test(seg)) {
            return seg; // Already protected by Studio!
          }
          const swept = await this.fallback.mask(seg);
          let outSeg = swept.maskedText;
          for (const ent of swept.entities) {
            const origVal = swept.mapping[ent.token];
            if (!origVal) continue;
            secretIdx++;
            const uniqueTok = `<${ent.type}_L${secretIdx}>`;
            outSeg = outSeg.split(ent.token).join(uniqueTok);
            sweepMapping[uniqueTok] = origVal;
            sweepEntities.push({ type: ent.type, token: uniqueTok });
          }
          return outSeg;
        })
      );

      const finalMasked = rebuilt.join('');
      const combinedMapping = { ...studioMapping, ...sweepMapping };

      // Normalize clean entity type names (e.g. "<PERSON_1:PXXXX Nair>" -> "PERSON")
      const normalizeType = (token: string) =>
        token
          .replace(/^[<\[{(]+|[>\]})]+$/g, '')
          .split(':')[0]
          .replace(/_L?\d+$/, '')
          .toUpperCase();

      const entities = Object.keys(combinedMapping).map(token => ({
        type: normalizeType(token),
        token,
      }));
      const interceptionCounts: Record<string, number> = { ...(data.interception_counts || {}) };
      for (const ent of sweepEntities) {
        interceptionCounts[ent.type] = (interceptionCounts[ent.type] || 0) + 1;
      }

      return {
        maskedText: finalMasked,
        mapping: combinedMapping,
        entities,
        interceptionCounts,
        highlightedHtml: data.highlighted_html,
        provider: 'studio',
        latencyMs: Date.now() - t0,
      };
    } catch (err: any) {
      if (config.studioFailClosed) {
        throw new GuardrailUnavailableError(`PII Guardrail Studio unreachable (${err.message}); blocking LLM call because STUDIO_FAIL_CLOSED=true.`);
      }
      this.lastFallbackUsed = true;
      console.warn(`⚠️  [Guardrail] Studio unavailable (${err.message}); using local fallback.`);
      const localRes = await this.fallback.mask(text);
      return { ...localRes, latencyMs: Date.now() - t0 };
    }
  }

  public async unmask(text: string, mapping: Record<string, string>): Promise<string> {
    if (!text || !mapping || Object.keys(mapping).length === 0) return text;
    let resultText = text;
    const expanded = this.expandMapping(mapping);

    if (this.studioUrl) {
      const client = this.createHttpClient(5000);
      try {
        const res = await client.post<StudioUnmaskResponse>('/unmask', { text, mapping: expanded });
        if (res.data?.unmasked_text) resultText = res.data.unmasked_text;
      } catch (err: any) {
        if (err.code === 'ECONNRESET' || err.message?.includes('socket hang up')) {
          try {
            const retry = await client.post<StudioUnmaskResponse>('/unmask', { text, mapping: expanded });
            if (retry.data?.unmasked_text) resultText = retry.data.unmasked_text;
          } catch {}
        }
      }
    }

    // Final bracket-agnostic safety sweep (never leave raw tokens visible to the user)
    return this.fallback.unmask(resultText, mapping);
  }
}
