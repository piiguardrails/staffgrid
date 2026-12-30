export function cleanHallucinatedGreetings(
  text: string,
  allowedNames: string[] = [
    'david', 'sarah', 'elena', 'marcus', 'alex', 'vishal',
    'operator', 'team', 'everyone', 'all', 'there', 'colleague', 'folks',
  ]
): string {
  if (!text) return '';
  let cleaned = text.trim();
  const match = cleaned.match(/^(?:(?:hi|hello|hey|good\s+(?:morning|afternoon|evening))[,\s]+)([a-z]+)[,\s]*/i);
  if (match && match[1]) {
    const greeted = match[1].toLowerCase();
    const allowed = allowedNames.some(n => greeted === n.toLowerCase() || greeted.startsWith(n.toLowerCase()));
    if (!allowed) {
      cleaned = cleaned.replace(
        /^(?:(?:hi|hello|hey|good\s+(?:morning|afternoon|evening))[,\s]+[a-z]+[,\s]*)/i,
        'Hello, '
      );
    }
  }
  return cleaned.trim();
}

export function cleanSystemPromptEchoes(text: string): string {
  return (text || '')
    .replace(/Always answer in 1 to 2 complete.*?period\./gi, '')
    .replace(/Never cut off mid-thought or mid-sentence\./gi, '')
    .replace(/Always finish with a period\./gi, '')
    .replace(/Do not use markdown, bullets, or code blocks\./gi, '')
    .replace(/suitable for text-to-speech\./gi, '')
    .replace(/Never repeat phrases or sentences\./gi, '')
    .trim();
}

export function cleanRepetitiveLoops(text: string): string {
  if (!text) return '';
  let cleaned = text.trim();
  cleaned = cleaned.replace(/([^.!?]+[.!?])(?:\s*\1)+/gi, '$1');

  const sentences = cleaned.split(/(?<=[.!?])\s+/);
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const s of sentences) {
    const norm = s.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      deduped.push(s.trim());
    }
  }
  if (deduped.length > 0) cleaned = deduped.join(' ');
  cleaned = cleaned.replace(/\b(\w+(?:\s+\w+){1,4})\s+(?:\1\b\s*)+/gi, '$1 ');
  return cleaned.trim();
}

export function cleanSentenceBoundaries(text: string): string {
  const cleaned = cleanRepetitiveLoops(text).trim();
  if (!cleaned) return '';
  if (/[.!?]["']?$/.test(cleaned)) return cleaned;
  const lastPunct = Math.max(cleaned.lastIndexOf('.'), cleaned.lastIndexOf('!'), cleaned.lastIndexOf('?'));
  if (lastPunct > 20) return cleaned.slice(0, lastPunct + 1).trim();
  return `${cleaned}.`;
}

export function stripSpeakerPrefix(text: string, rosterNames: string[] = []): string {
  let out = (text || '').trim();
  if (!out) return '';
  // Strip any leading "Full Name:" or "FirstName:" matching a roster member (or speaker tag like "[David Vance]:")
  const escaped = rosterNames
    .map(n => n.trim())
    .filter(n => n.length >= 2)
    .sort((a, b) => b.length - a.length)
    .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length > 0) {
    const re = new RegExp(`^(?:\\[)?(?:${escaped.join('|')})(?:\\s*\\([^)]*\\))?(?:\\])?\\s*[:\\-–—]\\s+`, 'i');
    out = out.replace(re, '').trim();
  }
  return out;
}

export function stripReasoningAndMeta(text: string): string {
  let cleaned = (text || '').trim();
  if (!cleaned) return '';

  cleaned = cleaned
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .replace(/<scratchpad>[\s\S]*?<\/scratchpad>/gi, '')
    .replace(/```thinking[\s\S]*?```/gi, '')
    .trim();

  const finalMatch = cleaned.match(
    /(?:^|\n|\.\s+)(?:Final\s+Answer|Final\s+Response|Direct\s+Answer)\s*:\s*["']?([\s\S]+)$/i
  );
  if (finalMatch?.[1]?.trim().length > 5) {
    cleaned = finalMatch[1].trim();
  } else if (
    /^(?:\*\*|\*|#+)?\s*(?:Here(?:'s| is) a )?(?:thinking process|internal thoughts?|reasoning process|thought process|analysis)/i.test(
      cleaned
    )
  ) {
    const parts = cleaned.split(/\n\s*\n/).filter(p => {
      const t = p.trim();
      return (
        t.length > 5 &&
        !/^(?:(?:\*\*|\*|#+)?\s*(?:thinking process|internal thoughts?|reasoning process|thought process|analysis)|(?:\*|\d+\.)\s+\*\*(?:Analyze|Evaluate|Formulate|Check|Identify|Review|Step)|\*\s*User:|\*\s*Context:|\*\s*Constraints:)/i.test(
          t
        )
      );
    });
    cleaned = parts.length > 0 ? parts.join(' ').trim() : '';
  }

  if (/(?:User Safety:\s*(?:un)?safe|Safety Categories:|Response Safety:\s*(?:safe|unsafe))/i.test(cleaned)) {
    return '';
  }

  cleaned = cleaned
    .replace(/(?:That's|This is|This satisfies|This meets|This response)\s+one\s+sentence[\s\S]*$/i, '')
    .replace(/^["']|["']$/g, '')
    .trim();

  return cleanSentenceBoundaries(cleanSystemPromptEchoes(cleaned));
}
