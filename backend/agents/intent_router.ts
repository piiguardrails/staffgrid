import { EmployeeRecord } from '../types/domain.js';
import { getRoster } from './personas.js';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function unmaskText(text: string, mapping?: Record<string, string>): string {
  if (!mapping) return text;
  let out = text;
  for (const [token, orig] of Object.entries(mapping)) {
    if (token && orig) out = out.split(token).join(orig);
  }
  return out;
}

export function detectDirectAddress(
  prompt: string,
  mapping?: Record<string, string>
): { isAddressed: boolean; targetOfficer?: EmployeeRecord; cleanedPrompt: string } {
  const clean = unmaskText(prompt || '', mapping).trim();
  if (!clean) return { isAddressed: false, cleanedPrompt: '' };

  for (const officer of getRoster()) {
    const aliases = [...officer.aliases].sort((a, b) => b.length - a.length);
    for (const alias of aliases) {
      const esc = escapeRegex(alias);
      const atRe = new RegExp(`@${esc}\\b`, 'i');
      if (atRe.test(clean)) {
        return {
          isAddressed: true,
          targetOfficer: officer,
          cleanedPrompt: clean.replace(atRe, '').trim().replace(/^[,:\s]+/, '') || clean,
        };
      }
      const leadRe = new RegExp(
        `^(?:(?:hey|hi|hello|dear)\\s+)?${esc}(?:\\s*[,.:!?-]|\\s+(?:can|could|would|will|please|do|is|what|how|why|check|tell|run|hire|approve)|\\s*$)`,
        'i'
      );
      if (leadRe.test(clean)) {
        const stripped = clean
          .replace(new RegExp(`^(?:(?:hey|hi|hello|dear)\\s+)?${esc}\\s*[,.:!?-]?\\s*`, 'i'), '')
          .trim();
        return { isAddressed: true, targetOfficer: officer, cleanedPrompt: stripped || clean };
      }
      const trailRe = new RegExp(`(?:,\\s*|\\s+)(?:hey\\s+)?${esc}\\s*[,.:!?-]?\\s*$`, 'i');
      if (trailRe.test(clean)) {
        return {
          isAddressed: true,
          targetOfficer: officer,
          cleanedPrompt: clean.replace(trailRe, '').trim() || clean,
        };
      }
    }
  }
  return { isAddressed: false, cleanedPrompt: clean };
}

export function resolveDomainOfficer(
  prompt: string,
  activeIds: string[]
): EmployeeRecord | undefined {
  if (!prompt || activeIds.length <= 1) return undefined;
  const q = prompt.toLowerCase();
  const find = (id: string) => (activeIds.includes(id) ? getRoster().find(e => e.id === id) : undefined);

  if (/\b(salary|salaries|compensation|pay|payroll|headcount|workforce|employee|employees|leave|pto|benefits|hire|hiring|recruit|candidate|intern|people ops|talent)\b/i.test(q)) {
    return find('emp-hr-01');
  }
  if (/\b(budget|runway|cash|balance|treasury|burn rate|spend|expense|cost|capex|opex|wire transfer|fiscal|financial)\b/i.test(q)) {
    return find('emp-cfo-01');
  }
  if (/\b(cluster|gpu|node|kubernetes|k8s|latency|throughput|onnx|telemetry|infrastructure|mtls|server|diagnostics)\b/i.test(q)) {
    return find('emp-arch-01');
  }
  if (/\b(legal|compliance|dpdp|gdpr|hipaa|ccpa|regulation|contract|msa|nda|liability|statutory|lawyer|counsel|audit)\b/i.test(q)) {
    return find('emp-clo-01');
  }
  if (/\b(vision|strategy|board|investors|roadmap|expansion|apac|strategic|mission)\b/i.test(q)) {
    return find('emp-ceo-01');
  }
  if (/\b(automation|secops|tls|pipeline|ci\/cd|cryptographic|hsm|enclave|deploy|deployment)\b/i.test(q)) {
    return find('emp-vishal-01');
  }
  return undefined;
}

export function detectMeetingSummon(prompt: string): {
  isMeetingSummon: boolean;
  targetOfficer?: EmployeeRecord;
  meetingTopic?: string;
} {
  const clean = (prompt || '').trim();
  const lower = clean.toLowerCase();
  const summonRe =
    /\b(?:(?:set(?:\s+up|\s+the|\s+a)?|schedule(?:\s+the|\s+a)?|arrange|organize|start(?:\s+the|\s+a)?)\s+meeting|meet(?:\s+with)?|meeting\s+with|invite|summon|bring\s+in|pull\s+in|loop\s+in|patch\s+in|call(?:\s+in)?|connect(?:\s+with)?)\b/i;
  if (!summonRe.test(lower)) return { isMeetingSummon: false };

  let best: EmployeeRecord | undefined;
  let bestLen = 0;
  for (const officer of getRoster()) {
    for (const alias of officer.aliases) {
      if (new RegExp(`\\b${escapeRegex(alias)}\\b`, 'i').test(lower) && alias.length > bestLen) {
        best = officer;
        bestLen = alias.length;
      }
    }
  }
  if (!best) return { isMeetingSummon: false };
  return { isMeetingSummon: true, targetOfficer: best, meetingTopic: clean };
}

export function detectMultiAgentDebate(
  prompt: string,
  activeIds: string[]
): { isDebate: boolean; participants: EmployeeRecord[]; topic: string } {
  const clean = (prompt || '').trim();
  const lower = clean.toLowerCase();
  const roster = getRoster();

  const hasGroupAddress =
    /\b(@all|@team|@everyone|all|both|you both|both of you|all of you|everyone|everybody|team|together|each other|you two|guys|folks)\b/i.test(
      lower
    );
  const hasDebateVerb =
    /\b(discuss|debate|align|agree|review together|confer|collaborate|sync|thoughts|opinions|viewpoints|converse|talk to each other)\b/i.test(
      lower
    );

  const mentioned: EmployeeRecord[] = [];
  for (const officer of roster) {
    if (officer.aliases.some(a => new RegExp(`\\b${escapeRegex(a)}\\b`, 'i').test(lower))) {
      if (!mentioned.some(m => m.id === officer.id)) mentioned.push(officer);
    }
  }

  const activeObjs = activeIds
    .map(id => roster.find(e => e.id === id))
    .filter((e): e is EmployeeRecord => Boolean(e));

  if (mentioned.length >= 2) {
    return { isDebate: true, participants: mentioned.slice(0, 3), topic: clean };
  }
  if ((hasGroupAddress || hasDebateVerb) && activeObjs.length >= 2) {
    return { isDebate: true, participants: activeObjs.slice(0, 3), topic: clean };
  }
  return { isDebate: false, participants: [], topic: clean };
}

export function detectDelegation(
  prompt: string,
  currentOfficerId: string,
  mapping?: Record<string, string>
): { isDelegated: boolean; targetOfficer?: EmployeeRecord; inquiry?: string; confidence: number } {
  const clean = unmaskText(prompt || '', mapping).trim();
  const lower = clean.toLowerCase();

  const verbRe =
    /\b(?:ask|tell|check(?:\s+in)?\s+with|talk\s+to|consult(?:\s+with)?|reach\s+out\s+to|confer\s+with|co-?ordinate\s+with|collaborate\s+with|speak\s+(?:to|with)|message|sync\s+with|delegate\s+to|ping|contact)\b/i;
  const verbMatch = lower.match(verbRe);
  const fromMatch = lower.match(/\b(?:get|fetch|obtain|pull|retrieve|request)\b.*?\bfrom\s+([a-z\s]+)/i);
  if (!verbMatch && !fromMatch) return { isDelegated: false, confidence: 0 };

  const scope =
    verbMatch && verbMatch.index !== undefined
      ? lower.slice(verbMatch.index + verbMatch[0].length)
      : fromMatch?.[1] || lower;

  const roster = getRoster();
  const current = roster.find(e => e.id === currentOfficerId);
  let target: EmployeeRecord | undefined;
  let longest = 0;

  for (const officer of roster) {
    if (officer.id === currentOfficerId) continue;
    if (current && officer.name.toLowerCase() === current.name.toLowerCase()) continue;
    for (const alias of officer.aliases) {
      if (new RegExp(`\\b${escapeRegex(alias)}\\b`, 'i').test(scope) && alias.length > longest) {
        target = officer;
        longest = alias.length;
      }
    }
  }

  if (!target) return { isDelegated: false, confidence: 0 };

  const aliasAlt = [...target.aliases]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|');
  const stripRe = new RegExp(
    `^.*?(?:${aliasAlt})\\s*(?:to|about|if|whether|for|regarding|on|that|:|and\\s+(?:ask|check|get|find|share|tell))?\\s*`,
    'i'
  );
  const stripped = clean.replace(stripRe, '').trim();
  return {
    isDelegated: true,
    targetOfficer: target,
    inquiry: stripped.length > 3 ? stripped : clean,
    confidence: 0.95,
  };
}
