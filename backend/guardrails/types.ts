export type GuardrailMode = 'local' | 'studio' | 'off';

export interface MaskResult {
  maskedText: string;
  mapping: Record<string, string>;
  entities: Array<{ type: string; token: string }>;
  interceptionCounts?: Record<string, number>;
  highlightedHtml?: string;
  provider: GuardrailMode;
  latencyMs?: number;
}

export interface StudioConfig {
  APP_NAME?: string;
  ACTIVE_PROFILES?: string[];
  AVAILABLE_ENTITIES?: string[];
  MAX_PAYLOAD_LENGTH?: number;
}

export interface StudioConnectionStatus {
  configured: boolean;
  url: string;
  connected: boolean;
  status: string;
  latencyMs: number;
  activeProfiles?: string[];
  availableEntities?: string[];
  appName?: string;
}

export interface GuardrailTelemetry {
  totalRequests: number;
  totalEntitiesMasked: number;
  entityCounts: Record<string, number>;
  lastProvider: GuardrailMode;
  lastLatencyMs: number;
  lastMaskedAt: string | null;
  lastMaskedPreview: string | null; // NEVER stores raw PII — only masked output!
  studioFallbacks: number;
}

export interface GuardrailProvider {
  readonly mode: GuardrailMode;
  mask(text: string): Promise<MaskResult>;
  unmask(text: string, mapping: Record<string, string>): Promise<string>;
}
