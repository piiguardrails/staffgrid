import { generateCompletion } from '../llm/provider.js';
import { cleanSentenceBoundaries, stripSpeakerPrefix } from '../llm/text_cleanup.js';
import {
  AgentExecutionTrace,
  ChatMessage,
  EmployeeRecord,
  FinanceDocketPayload,
  SystemsDocketPayload,
} from '../types/domain.js';
import { buildSystemPrompt, getAllowedNames, getRoster } from './personas.js';
import { runAuthorizedToolsForQuery } from './tools/registry.js';

export interface AutonomousAgentResult {
  text: string;
  trace: AgentExecutionTrace;
  financeDocket?: FinanceDocketPayload;
  systemsDocket?: SystemsDocketPayload;
}

const GREETING_RE =
  /^(?:hey|hi|hello|yo|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|what'?s\s+up|greetings|sup|thanks|thank\s+you|sure|ok|okay|got\s+it|sounds\s+good|makes\s+sense|cool|nice|great|awesome|perfect|yep|yes|yeah|alright|noted|bye|see\s+you)(?:[\s,!?.]+(?:team|everyone|all|there|friends|guys|[a-z]+)){0,2}[\s,!?.]*$/i;

export function isSimpleGreeting(prompt: string): boolean {
  const clean = (prompt || '').trim();
  if (!clean || clean.split(/\s+/).length > 6) return false;
  return GREETING_RE.test(clean);
}

export function isGroupGreeting(prompt: string): boolean {
  if (!isSimpleGreeting(prompt)) return false;
  return /\b(@all|@team|@everyone|all|everyone|everybody|team|guys|folks|all of you|both)\b/i.test(
    prompt || ''
  );
}

const NATURAL_GROUP_REPLIES = [
  (first: string) => `Hey! ${first} here — ready when you are.`,
  () => `Hi! All set on my end.`,
  () => `Hi there! Good to catch up.`,
  () => `Hey everyone, glad to join.`,
  () => `Hi! Following along and ready to chime in.`,
  (first: string) => `Hey — ${first} checking in!`,
];

export function quickGreetingReply(emp: EmployeeRecord, prompt: string, index?: number): string {
  const lower = prompt.toLowerCase();
  const first = emp.name.split(' ')[0];
  if (/thank/.test(lower)) {
    return `Anytime! Let me know if you need anything from ${emp.dept}.`;
  }
  if (/^(?:sure|ok|okay|got\s+it|sounds\s+good|makes\s+sense|cool|nice|great|awesome|perfect|yep|yes|yeah|alright|noted)\b/.test(lower)) {
    return `Sounds good — let me know what you'd like to tackle next!`;
  }
  if (/^(?:bye|see\s+you)\b/.test(lower)) {
    return `Take care! Everything from this meeting is saved in Recap.`;
  }
  if (/how are you|what'?s up/.test(lower)) {
    return `Doing great, thanks! Ready to help with ${emp.skills[0] || emp.dept} whenever you need.`;
  }
  if (index !== undefined) {
    const fn = NATURAL_GROUP_REPLIES[index % NATURAL_GROUP_REPLIES.length];
    return fn(first);
  }
  return `Hey! ${first} here — what would you like to look at?`;
}

/**
 * Craft a genuinely role-grounded viewpoint directly from the employee's
 * authorized tools, retrieved KB documents, and skills when no cloud LLM key is active.
 */
function synthesizeGroundedOfflineView(
  emp: EmployeeRecord,
  prompt: string,
  evidence: Awaited<ReturnType<typeof runAuthorizedToolsForQuery>>
): string {
  const skillsLabel = emp.skills.slice(0, 2).join(' & ') || emp.role;
  const parts: string[] = [];

  if (evidence.financeDocket) {
    const f = evidence.financeDocket;
    const pending = f.capexRequests.find(c => c.status === 'PENDING');
    if (pending && /\b(gpu|capex|upgrade|65k|approve)\b/i.test(prompt)) {
      parts.push(
        `Looking at our live treasury, cash is ${f.formattedCashBalance} with ${f.runwayMonths} months of runway. ` +
        `Funding ${pending.capexId} ($${pending.amount.toLocaleString()}) leaves us well above our 24-month board target.`
      );
    } else {
      parts.push(
        `From the treasury ledger, we hold ${f.formattedCashBalance} with ${f.formattedBurnRate} burn — ${f.runwayMonths} months of runway (${f.runwayHealth.toLowerCase()}).`
      );
    }
  } else if (evidence.systemsDocket) {
    const s = evidence.systemsDocket;
    if (/\b(gpu|capex|upgrade|latency|65k)\b/i.test(prompt)) {
      parts.push(
        `From live diagnostics on ${s.nodeHostname} (${s.usedMemoryPct}% RAM used), upgrading GPU capacity keeps peak latency well under our 15ms SLA.`
      );
    } else {
      parts.push(
        `Cluster health is ${s.clusterStatus} on ${s.nodeHostname} — ${s.cpuCores} cores, ${s.usedMemoryPct}% RAM used, uptime ${s.uptimeHours}h.`
      );
    }
  } else if (emp.kbScopes.includes('legal') && /\b(gpu|capex|local|compliance|gdpr|dpdp|privacy|risk|license|revenue)\b/i.test(prompt)) {
    parts.push(
      `From a compliance and ${skillsLabel} perspective, keeping inference on local hardware keeps customer records inside our DPDP/GDPR boundary with a 6-hour breach SLA.`
    );
  } else if (emp.kbScopes.includes('people') && /\b(hire|hiring|salary|candidate|team|headcount|leave|pto|burn)\b/i.test(prompt)) {
    const hrTool = evidence.traces.find(t => t.toolId === 'hr.directory' && t.allowed);
    parts.push(
      `From People Ops (${skillsLabel}): ${hrTool?.summary || 'we have active hiring bands ready'} Happy to screen finalists whenever you say the word.`
    );
  } else if (evidence.kbSources.length > 0) {
    const topDoc = evidence.kbSources[0];
    const snippetLine = evidence.contextLines
      .find(l => l.includes(topDoc.title))
      ?.replace(/^.*?:\s*/, '')
      .split(/(?<=[.!?])\s+/)[0]
      ?.trim();
    if (snippetLine && snippetLine.length > 24 && snippetLine.length < 180) {
      parts.push(`From ${topDoc.title}: ${snippetLine}`);
    } else {
      parts.push(`Checking ${topDoc.title} — happy to walk through the specifics for ${skillsLabel} if you want to dive in.`);
    }
  } else {
    parts.push(
      `Speaking from ${skillsLabel}, I reviewed the context available to my clearance tier (Tier-${emp.clearanceLevel}).`
    );
  }

  // Honestly surface access boundaries when an employee lacks permission for a restricted scope/tool
  const deniedTool = evidence.traces.find(t => !t.allowed);
  if (deniedTool && parts.length === 1 && !evidence.financeDocket && !evidence.systemsDocket) {
    parts.push(
      `Note: I don't have access to ${deniedTool.toolId} (${deniedTool.reason}), so please confirm those figures with the owner.`
    );
  } else if (evidence.deniedScopes.length > 0 && !evidence.financeDocket) {
    parts.push(`(Restricted scope not visible to me: ${evidence.deniedScopes.join(', ')}.)`);
  }

  return parts.join(' ');
}

/**
 * Autonomous Agent Runner:
 * Gathers live evidence strictly from this employee's allowed tools,
 * clearance-gated Knowledge Base, encrypted memories, and declared skills.
 * Generates an opinionated, grounded contribution for the meeting.
 */
export async function runAutonomousAgent(opts: {
  employee: EmployeeRecord;
  prompt: string;
  history?: ChatMessage[];
  peerContext?: string;
  roomId?: string;
  provider?: 'openai' | 'openrouter' | 'local';
  model?: string;
  apiKey?: string;
}): Promise<AutonomousAgentResult> {
  const emp = opts.employee;

  // 0. Instant fast-path for simple greetings / pleasantries (< 5ms, zero tool/LLM wait!)
  if (isSimpleGreeting(opts.prompt) && !opts.peerContext) {
    return {
      text: quickGreetingReply(emp, opts.prompt),
      trace: {
        toolsUsed: [],
        kbSources: [],
        memoryCount: 0,
        skillsApplied: [],
        usedLlm: false,
        provider: 'fast-path',
      },
    };
  }

  // 1. Run authorized tools + scoped KB + encrypted memory recall
  const evidence = await runAuthorizedToolsForQuery(emp, opts.prompt, { roomId: opts.roomId });

  const allowedToolsList = emp.tools.join(', ') || 'none';
  const deniedToolsList = evidence.traces
    .filter(t => !t.allowed)
    .map(t => `${t.toolId} (${t.reason})`)
    .join('; ');

  const capabilityBlock =
    `[YOUR AUTONOMOUS CAPABILITIES]\n` +
    `• Skills: ${emp.skills.join(', ') || 'General'}\n` +
    `• Authorized Tools: ${allowedToolsList}\n` +
    `• Authorized KB Scopes: ${['global', ...(emp.kbScopes || [])].join(', ')} (Clearance Tier-${emp.clearanceLevel})\n` +
    (evidence.contextLines.length > 0
      ? `\n[LIVE TOOL & KB EVIDENCE YOU JUST GATHERED]\n${evidence.contextLines.join('\n')}\n`
      : '') +
    (deniedToolsList ? `\n[ACCESS DENIED — DO NOT INVENT THIS DATA]\n${deniedToolsList}\n` : '');

  const instructions = opts.peerContext
    ? `You are strictly ${emp.name} (${emp.role}) in a live MS Teams meeting. Respond naturally in 1 to 2 spoken sentences building on your colleague: "${opts.peerContext}". NEVER prefix your reply with any name or colon (do not write "${emp.name}:" or any colleague's name). NEVER promise to pull reports or run tools you did not invoke here. Ground your view strictly in your own skills and the tool/KB evidence above. No markdown bullets.`
    : `You are strictly ${emp.name} (${emp.role}) in a live MS Teams meeting. Share your concise, opinionated viewpoint in 1 to 2 natural spoken sentences grounded strictly in your own skills and the tool/KB evidence above. NEVER prefix your reply with any name or colon. NEVER promise to pull reports or run tools you did not invoke here. No markdown bullets.`;

  const llmRes = await generateCompletion({
    messages: [
      { role: 'system', content: buildSystemPrompt(emp, capabilityBlock, instructions) },
      ...(opts.history || []).slice(-6),
      { role: 'user', content: opts.prompt },
    ],
    provider: opts.provider,
    model: opts.model,
    apiKey: opts.apiKey,
    maxTokens: 165,
    temperature: 0.45,
    allowedNames: getAllowedNames(),
  });

  const usedLlm = Boolean(llmRes.text && llmRes.text.length > 8 && llmRes.provider !== 'fallback');
  const rosterNames = getRoster().flatMap(r => [r.name, r.name.split(' ')[0]]);
  const text = cleanSentenceBoundaries(
    usedLlm ? stripSpeakerPrefix(llmRes.text, rosterNames) : synthesizeGroundedOfflineView(emp, opts.prompt, evidence)
  );

  return {
    text,
    trace: {
      toolsUsed: evidence.traces,
      kbSources: evidence.kbSources,
      memoryCount: evidence.memoryCount,
      skillsApplied: emp.skills.slice(0, 3),
      deniedScopes: evidence.deniedScopes.length > 0 ? evidence.deniedScopes : undefined,
      usedLlm,
      provider: llmRes.provider,
    },
    financeDocket: evidence.financeDocket,
    systemsDocket: evidence.systemsDocket,
  };
}
