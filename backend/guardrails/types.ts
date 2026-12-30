export interface MaskResult {
  maskedText: string;
  mapping: Record<string, string>;
  entities: Array<{ type: string; token: string }>;
  provider: 'local' | 'studio' | 'off';
}

export interface GuardrailProvider {
  readonly mode: 'local' | 'studio' | 'off';
  mask(text: string): Promise<MaskResult>;
  unmask(text: string, mapping: Record<string, string>): Promise<string>;
}
