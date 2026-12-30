import { config } from '../config.js';
import { LocalGuardrailProvider } from './local_guardrail.js';
import { StudioGuardrailProvider } from './studio_guardrail.js';
import {
  GuardrailMode,
  GuardrailProvider,
  GuardrailTelemetry,
  MaskResult,
  StudioConnectionStatus,
} from './types.js';

class NoopGuardrailProvider implements GuardrailProvider {
  public readonly mode = 'off' as const;
  public async mask(text: string): Promise<MaskResult> {
    return { maskedText: text, mapping: {}, entities: [], provider: 'off', latencyMs: 0 };
  }
  public async unmask(text: string): Promise<string> {
    return text;
  }
}

const localProvider = new LocalGuardrailProvider();
const studioProvider = new StudioGuardrailProvider(config.studioUrl || '', config.studioApiKey);
const noopProvider = new NoopGuardrailProvider();

let activeMode: GuardrailMode = config.guardrailMode;
let lastStudioStatus: StudioConnectionStatus | null = null;

// Privacy-safe telemetry: tracks counts, types, latency, and MASKED previews only (never raw PII!)
const telemetry: GuardrailTelemetry = {
  totalRequests: 0,
  totalEntitiesMasked: 0,
  entityCounts: {},
  lastProvider: activeMode,
  lastLatencyMs: 0,
  lastMaskedAt: null,
  lastMaskedPreview: null,
  studioFallbacks: 0,
};

function getActiveProvider(): GuardrailProvider {
  if (activeMode === 'studio') return studioProvider;
  if (activeMode === 'off') return noopProvider;
  return localProvider;
}

function recordTelemetry(res: MaskResult, usedFallback: boolean) {
  telemetry.totalRequests++;
  telemetry.totalEntitiesMasked += res.entities.length;
  telemetry.lastProvider = res.provider;
  telemetry.lastLatencyMs = res.latencyMs ?? 0;
  telemetry.lastMaskedAt = new Date().toISOString();
  if (res.entities.length > 0) {
    telemetry.lastMaskedPreview = res.maskedText.slice(0, 180);
  }
  if (usedFallback) telemetry.studioFallbacks++;
  for (const e of res.entities) {
    const t = e.type.toUpperCase();
    telemetry.entityCounts[t] = (telemetry.entityCounts[t] || 0) + 1;
  }
}

/**
 * Dynamic Guardrail Facade: supports live mode switching (`local` / `studio` / `off`)
 * and Studio URL/API key reconfiguration without restarting StaffGrid.
 */
export const guardrail: GuardrailProvider = {
  get mode(): GuardrailMode {
    return activeMode;
  },
  async mask(text: string): Promise<MaskResult> {
    const t0 = Date.now();
    const provider = getActiveProvider();
    const res = await provider.mask(text);
    const enriched: MaskResult = {
      ...res,
      latencyMs: res.latencyMs ?? Date.now() - t0,
      interceptionCounts:
        res.interceptionCounts ||
        res.entities.reduce<Record<string, number>>((acc, e) => {
          acc[e.type] = (acc[e.type] || 0) + 1;
          return acc;
        }, {}),
    };
    recordTelemetry(enriched, activeMode === 'studio' && studioProvider.lastFallbackUsed);
    if (activeMode === 'studio' && studioProvider.getUrl()) {
      const ok = !studioProvider.lastFallbackUsed;
      lastStudioStatus = {
        ...(lastStudioStatus || { configured: true, url: studioProvider.getUrl(), activeProfiles: undefined, availableEntities: undefined }),
        configured: true,
        url: studioProvider.getUrl(),
        connected: ok,
        status: ok ? 'ok' : (lastStudioStatus?.status || 'Studio unreachable'),
        latencyMs: enriched.latencyMs ?? lastStudioStatus?.latencyMs ?? 0,
      };
    }
    return enriched;
  },
  async unmask(text: string, mapping: Record<string, string>): Promise<string> {
    return getActiveProvider().unmask(text, mapping);
  },
};

export function configureGuardrails(opts: {
  mode?: GuardrailMode;
  studioUrl?: string;
  studioApiKey?: string;
}) {
  if (opts.mode && ['local', 'studio', 'off'].includes(opts.mode)) {
    activeMode = opts.mode;
  }
  if (opts.studioUrl !== undefined || opts.studioApiKey !== undefined) {
    lastStudioStatus = null;
    studioProvider.configure(
      opts.studioUrl !== undefined ? opts.studioUrl : studioProvider.getUrl(),
      opts.studioApiKey
    );
  }
}

export function getGuardrailTelemetry(): GuardrailTelemetry {
  return { ...telemetry, entityCounts: { ...telemetry.entityCounts } };
}

export async function getGuardrailStatus(checkStudio = true): Promise<{
  mode: GuardrailMode;
  studioUrl: string;
  studioHasApiKey: boolean;
  studio: StudioConnectionStatus | null;
  telemetry: GuardrailTelemetry;
}> {
  if (checkStudio && (activeMode === 'studio' || studioProvider.getUrl())) {
    lastStudioStatus = await studioProvider.testConnection(2500);
  }
  const studio = activeMode === 'studio' || studioProvider.getUrl() ? lastStudioStatus : null;
  return {
    mode: activeMode,
    studioUrl: studioProvider.getUrl(),
    studioHasApiKey: studioProvider.hasApiKey(),
    studio,
    telemetry: getGuardrailTelemetry(),
  };
}

export async function testStudioConnection(): Promise<StudioConnectionStatus> {
  lastStudioStatus = await studioProvider.testConnection(3000);
  return lastStudioStatus;
}

export type { GuardrailMode, GuardrailProvider, MaskResult, StudioConnectionStatus } from './types.js';
