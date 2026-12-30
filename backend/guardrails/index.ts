import { config } from '../config.js';
import { LocalGuardrailProvider } from './local_guardrail.js';
import { StudioGuardrailProvider } from './studio_guardrail.js';
import { GuardrailProvider, MaskResult } from './types.js';

class NoopGuardrailProvider implements GuardrailProvider {
  public readonly mode = 'off' as const;
  public async mask(text: string): Promise<MaskResult> {
    return { maskedText: text, mapping: {}, entities: [], provider: 'off' };
  }
  public async unmask(text: string): Promise<string> {
    return text;
  }
}

export const guardrail: GuardrailProvider =
  config.guardrailMode === 'studio'
    ? new StudioGuardrailProvider()
    : config.guardrailMode === 'off'
    ? new NoopGuardrailProvider()
    : new LocalGuardrailProvider();

export type { GuardrailProvider, MaskResult } from './types.js';
