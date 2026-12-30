import { GuardrailProvider, MaskResult } from './types.js';

function shannonEntropy(input: string): number {
  if (!input) return 0;
  const counts = new Map<string, number>();
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Lightweight zero-dependency local PII masker.
 * Detects emails, SSNs, phone numbers, credit-card-like numbers, API keys, and high-entropy secrets.
 * Unmasking is bracket-agnostic so <EMAIL_1>, [EMAIL_1], {EMAIL_1}, or (EMAIL_1) all recover.
 */
export class LocalGuardrailProvider implements GuardrailProvider {
  public readonly mode = 'local' as const;

  public async mask(text: string): Promise<MaskResult> {
    if (!text) return { maskedText: '', mapping: {}, entities: [], provider: 'local' };

    let maskedText = text;
    const mapping: Record<string, string> = {};
    const entities: Array<{ type: string; token: string }> = [];
    const counters: Record<string, number> = {};

    const register = (type: string, value: string): string => {
      for (const [tok, orig] of Object.entries(mapping)) {
        if (orig === value) return tok;
      }
      counters[type] = (counters[type] || 0) + 1;
      const token = `<${type}_${counters[type]}>`;
      mapping[token] = value;
      entities.push({ type, token });
      return token;
    };

    // 1. Emails
    maskedText = maskedText.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, m =>
      register('EMAIL', m)
    );

    // 2. API keys / prefixed secrets
    maskedText = maskedText.replace(/\b(?:sk|pk|ghp|gho|xoxb|AIza)[-_A-Za-z0-9]{16,}\b/g, m =>
      register('SECRET', m)
    );

    // 3. SSN (XXX-XX-XXXX)
    maskedText = maskedText.replace(/\b\d{3}-\d{2}-\d{4}\b/g, m => register('SSN', m));

    // 4. Credit card-like 13-19 digits
    maskedText = maskedText.replace(/\b(?:\d{4}[-\s]?){3}\d{1,4}\b/g, m => register('CARD', m));

    // 5. Phone numbers (must have 10+ digits)
    maskedText = maskedText.replace(/(?<!\w)(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}(?!\w)/g, m =>
      register('PHONE', m)
    );

    // 6. High-entropy secret-like tokens (length >= 24, entropy >= 3.8, mixed classes)
    maskedText = maskedText.replace(/\b[A-Za-z0-9+/=_-]{24,}\b/g, m => {
      const hasUpper = /[A-Z]/.test(m);
      const hasLower = /[a-z]/.test(m);
      const hasDigit = /\d/.test(m);
      if (hasUpper && hasLower && hasDigit && shannonEntropy(m) >= 3.8) {
        return register('SECRET', m);
      }
      return m;
    });

    return { maskedText, mapping, entities, provider: 'local' };
  }

  public async unmask(text: string, mapping: Record<string, string>): Promise<string> {
    if (!text || !mapping || Object.keys(mapping).length === 0) return text;
    let out = text;
    for (const [token, original] of Object.entries(mapping)) {
      const core = token.replace(/^[<\[{(]+|[>\]})]+$/g, '');
      const escaped = core.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`[<\\[{(]\\s*${escaped}\\s*[>\\]})]`, 'gi');
      out = out.replace(regex, original);
    }
    return out;
  }
}
