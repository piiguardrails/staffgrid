import { config } from '../config.js';
import {
  automationRepo,
  GeneratedReportRecord,
  OutboxEmailRecord,
  ScheduledTaskRecord,
} from '../db/repositories/automation_repo.js';
import { employeeRepo } from '../db/repositories/employee_repo.js';
import { kbRepo } from '../db/repositories/kb_repo.js';
import { meetingRepo } from '../db/repositories/meeting_repo.js';
import { generateCompletion } from '../llm/provider.js';
import { cleanSentenceBoundaries, stripSpeakerPrefix } from '../llm/text_cleanup.js';
import { callMcpServer } from '../mcp/mcp_hub.js';
import { memoryManager } from '../memory/memory_manager.js';
import { saveEmailDraft } from '../tools/email_service.js';
import { createExecutiveReport } from '../tools/report_generator.js';
import {
  AgentExecutionTrace,
  ChatMessage,
  EmployeeRecord,
  FinanceDocketPayload,
  HrDocketPayload,
  ReasoningStepTrace,
  SystemsDocketPayload,
  ToolCallTrace,
} from '../types/domain.js';
import { executeCommitment, parseTiming } from './commitments.js';
import { financeEngine } from './engines/finance_engine.js';
import { hrEngine } from './engines/hr_engine.js';
import { systemsEngine } from './engines/systems_engine.js';
import { unmaskText } from './intent_router.js';
import { getAllowedNames, getOfficer, getRoster } from './personas.js';
import { canEmployeeUseTool } from './tools/registry.js';
import { guardrail } from '../guardrails/index.js';

export interface AgentLoopOptions {
  employee: EmployeeRecord;
  prompt: string;
  history?: ChatMessage[];
  mapping?: Record<string, string>;
  roomId?: string | null;
  activeParticipantIds?: string[];
  maxSteps?: number;
  depth?: number; // Prevents infinite A2A recursion (0 = primary, 1 = consulted colleague)
  provider?: 'openai' | 'openrouter' | 'local';
  model?: string;
  apiKey?: string;
}

export interface AgentLoopResult {
  usedAgentLoop: boolean;
  text: string;
  trace: AgentExecutionTrace;
  reactionEmoji?: string;
  raiseHandFor?: string | null;
  recapNote?: string;
  commitmentTask?: ScheduledTaskRecord;
  emailDraft?: OutboxEmailRecord;
  reportArtifact?: GeneratedReportRecord;
  financeDocket?: FinanceDocketPayload;
  systemsDocket?: SystemsDocketPayload;
  hiringDocket?: HrDocketPayload;
  newEmployee?: EmployeeRecord;
}

interface ParsedAction {
  thought: string;
  action: 'tool' | 'final';
  tool?: string;
  args?: Record<string, any>;
  reply?: string;
  reaction?: string;
  raiseHandFor?: string | null;
}

function buildToolCatalogText(emp: EmployeeRecord, allowAskColleague: boolean): string {
  const lines: string[] = [
    '- kb_search({query}): Search Knowledge Base docs allowed by your clearance & scopes.',
    '- memory_recall({query}): Recall encrypted private/team/public memories.',
    '- memory_store({text, scope: "private"|"team"|"public"}): Save an important fact, preference, or decision to persistent memory.',
    '- create_commitment({taskType: "email_summary"|"email_report"|"mcp_report", title, triggerType: "post_meeting"|"scheduled"|"awaiting_clarification"|"immediate", whenText, recipient, instruction}): Queue a promise. Use triggerType="post_meeting" when user wants it after the meeting ends. Use "awaiting_clarification" when user gave a vague date like "tomorrow" without a time. Use "immediate" ONLY if user explicitly wants it right now.',
    '- update_commitment({taskId, triggerType, whenText, recipient, status, note}): Modify, reschedule, or clarify an existing commitment by ID.',
    '- cancel_commitment({taskId}): Cancel an existing pending/scheduled commitment by ID.',
    '- add_action_item({text}): Save a concrete meeting action item or decision to Recap.',
    '- mcp_call({serverId, toolName}): Fetch live data from MCP servers (default serverId="mcp-builtin-ops", toolName="get_ops_snapshot" or "get_executive_kpis").',
    '- generate_report({title, includeMcp: boolean, includeMeeting: boolean}): Create a real downloadable HTML/MD report.',
    '- draft_email({to, subject, body, includeReportId}): Draft an email in Outbox for human approval (never silently sends).',
  ];

  if (canEmployeeUseTool(emp, 'treasury.read').allowed) {
    lines.push('- read_treasury({}): Read live cash balance, burn rate, runway, and CapEx requests.');
  }
  if (canEmployeeUseTool(emp, 'capex.approve').allowed) {
    lines.push('- approve_capex({capexId}): Approve a pending CapEx requisition (e.g. "CAPEX-2026-08").');
  }
  if (canEmployeeUseTool(emp, 'systems.diagnostics').allowed) {
    lines.push('- read_cluster_health({}): Read live CPU, RAM, uptime, and model status.');
  }
  if (canEmployeeUseTool(emp, 'hr.directory').allowed) {
    lines.push('- read_directory({}): Read the live employee roster & headcount.');
  }
  if (canEmployeeUseTool(emp, 'hr.requisition').allowed) {
    lines.push('- open_hiring_req({roleTitle, experienceYears}): Open a job requisition and screen candidates.');
  }
  if (canEmployeeUseTool(emp, 'hr.hire').allowed) {
    lines.push('- hire_candidate({candidateName}): Finalize hiring a shortlisted candidate onto the live org chart & payroll.');
  }
  if (allowAskColleague) {
    lines.push(
      '- ask_colleague({employeeId, question}): Autonomously consult another teammate when you need domain data or approval you lack access to (e.g. ask Sarah "emp-cfo-01" for treasury/runway, Alex "emp-arch-01" for cluster health, Marcus "emp-hr-01" for hiring, Elena "emp-clo-01" for compliance).'
    );
  }
  return lines.join('\n');
}

function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

const KNOWN_LOOP_TOOLS = new Set([
  'kb_search', 'memory_recall', 'memory_store',
  'create_commitment', 'update_commitment', 'cancel_commitment',
  'add_action_item', 'mcp_call', 'generate_report', 'draft_email',
  'read_treasury', 'approve_capex', 'read_cluster_health',
  'read_directory', 'open_hiring_req', 'hire_candidate', 'ask_colleague',
]);

function parseJsonAction(raw: string): ParsedAction | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  const jsonStr = extractFirstJsonObject(cleaned);
  if (!jsonStr) return null;
  try {
    const obj = JSON.parse(jsonStr);
    // Accept both {"action":"tool","tool":"name"} AND {"action":"name","tool":"name"}
    const toolName =
      typeof obj.tool === 'string' && KNOWN_LOOP_TOOLS.has(obj.tool.trim())
        ? obj.tool.trim()
        : typeof obj.action === 'string' && KNOWN_LOOP_TOOLS.has(obj.action.trim())
        ? obj.action.trim()
        : null;

    if (toolName && obj.action !== 'final') {
      return {
        thought: String(obj.thought || ''),
        action: 'tool',
        tool: toolName,
        args: obj.args && typeof obj.args === 'object' ? obj.args : {},
      };
    }
    if (obj.action === 'final' && typeof obj.reply === 'string') {
      return {
        thought: String(obj.thought || ''),
        action: 'final',
        reply: obj.reply.trim(),
        reaction: typeof obj.reaction === 'string' ? obj.reaction : undefined,
        raiseHandFor: typeof obj.raiseHandFor === 'string' ? obj.raiseHandFor : null,
      };
    }
  } catch {}
  return null;
}

export function isLlmConfigured(): boolean {
  return Boolean(config.openrouterApiKey || config.openaiApiKey);
}

/**
 * True Multi-Step ReAct Agentic Loop.
 * Employees reason with live time, meeting state, persistent commitments,
 * encrypted memory, authorized tools, scoped KB, and dynamic colleague consultation.
 */
export async function runAgentLoop(opts: AgentLoopOptions): Promise<AgentLoopResult> {
  const emp = opts.employee;
  const depth = opts.depth ?? 0;
  const maxSteps = opts.maxSteps ?? (depth === 0 ? 4 : 2);
  const allowAskColleague = depth === 0;

  const toolsUsed: ToolCallTrace[] = [];
  const reasoningSteps: ReasoningStepTrace[] = [];
  const kbMap = new Map<string, { id: string; title: string; deptScope: string; minClearanceLevel: number }>();
  const consultedColleagues: Array<{ id: string; name: string; question: string }> = [];
  const deniedScopes = new Set<string>();
  let memoryCount = 0;

  let commitmentTask: ScheduledTaskRecord | undefined;
  let emailDraft: OutboxEmailRecord | undefined;
  let reportArtifact: GeneratedReportRecord | undefined;
  let financeDocket: FinanceDocketPayload | undefined;
  let systemsDocket: SystemsDocketPayload | undefined;
  let hiringDocket: HrDocketPayload | undefined;
  let newEmployee: EmployeeRecord | undefined;
  let recapNote: string | undefined;

  // Gather live situational context for the employee's working memory
  const nowIst = new Date().toLocaleString('en-IN', {
    timeZone: config.defaultTimezone,
    dateStyle: 'full',
    timeStyle: 'short',
  });
  const activeCommitments = automationRepo
    .listTasks(12)
    .filter(t => !['cancelled', 'completed'].includes(t.status));
  const roster = getRoster();
  const teamDirectory = roster
    .map(e => `• ${e.id}: ${e.name} — ${e.role} (Tier-${e.clearanceLevel}, tools: ${e.tools.slice(0, 4).join(', ')})`)
    .join('\n');

  const memories = await memoryManager
    .recallMemories({
      query: opts.prompt,
      employeeId: emp.id,
      teamId: emp.deptId,
      topK: 3,
      minScore: 0.2,
    })
    .catch(() => []);
  memoryCount += memories.length;

  const redactInlineEmails = (s: string) =>
    String(s || '').replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<REDACTED_EMAIL>');

  const commitmentsText =
    activeCommitments.length > 0
      ? activeCommitments
          .map(
            t =>
              `• [${t.id}] "${redactInlineEmails(t.title)}" owner=${t.ownerName} status=${t.status} trigger=${t.triggerType} runAt=${t.runAt || 'n/a'} to=${t.recipient ? (t.recipient === config.defaultRecipientEmail ? t.recipient : '<REDACTED_EMAIL>') : 'n/a'}`
          )
          .join('\n')
      : '(none)';

  let memoriesBlock = '[RECALLED ENCRYPTED MEMORIES]: (none relevant)';
  if (memories.length > 0) {
    // Namespace any historical <TYPE_N> placeholders to <MEM_TYPE_N> so old memories can NEVER unmask to the current turn's mapping!
    const namespacedMem = memories
      .map(m => `• [${m.memory.scope}] ${m.memory.content.replace(/<([A-Z][A-Z0-9_]*(?::[^<>]*)?)>/g, '<MEM_$1>')}`)
      .join('\n');
    const safeMem = await guardrail.mask(namespacedMem);
    memoriesBlock = `[RECALLED ENCRYPTED MEMORIES]:\n${safeMem.maskedText}`;
  }

  const systemPrompt = [
    `You are ${emp.name}, ${emp.role} in ${emp.dept} at Apex Global Technologies.`,
    emp.systemPrompt,
    `Your skills: ${emp.skills.join(', ')}. Clearance: Tier-${emp.clearanceLevel}.`,
    `Current local time (${config.defaultTimezone}): ${nowIst}.`,
    `Meeting state: ${opts.roomId ? 'LIVE MEETING IN PROGRESS (do NOT claim the meeting ended unless explicitly told).' : 'Direct conversation.'}`,
    `Default user email: ${config.defaultRecipientEmail}.`,
    '',
    `[TEAM DIRECTORY]:\n${teamDirectory}`,
    '',
    `[ACTIVE COMMITMENTS & OPEN QUESTIONS]:\n${commitmentsText}`,
    '',
    memoriesBlock,
    '',
    `[YOUR AUTHORIZED TOOLS]:\n${buildToolCatalogText(emp, allowAskColleague)}`,
    '',
    `[CRITICAL AGENTIC PROTOCOL]:`,
    `You operate in a Thought → Action → Observation loop.`,
    `At every turn, respond with ONLY ONE valid JSON object (no markdown fences, no extra prose):`,
    `1. To use a tool:`,
    `   {"thought":"brief reasoning","action":"tool","tool":"<tool_name>","args":{...}}`,
    `2. When ready to speak naturally to the user/meeting (1-3 crisp spoken sentences, sound like a real colleague, NOT robotic):`,
    `   {"thought":"brief reasoning","action":"final","reply":"natural response","reaction":"👍|👏|📬|❓|🎉"}`,
    '',
    `[DECISION RULES]:`,
    `• If the user asks to email/send meeting minutes or a summary "post our meeting" / "after we finish" / "once done" while the meeting is ACTIVE → call create_commitment with triggerType="post_meeting", taskType="email_summary". Do NOT draft or send it early!`,
    `• If the user says "tomorrow" or "later" with NO specific clock time → call create_commitment with triggerType="awaiting_clarification", then ask naturally what time works best.`,
    `• If an active commitment is in "awaiting_clarification" and the user supplies a time/trigger → call update_commitment on that taskId.`,
    `• If the user asks to cancel/skip an existing commitment → call cancel_commitment on that taskId.`,
    `• If you need domain data you don't own (e.g. treasury numbers without read_treasury, or cluster health without read_cluster_health) → call ask_colleague instead of guessing or refusing helplessly.`,
    `• Never invent numbers, emails, or tool results — always check a tool or colleague first.`,
    `• NEVER prefix your reply with your name or a colleague's name and a colon (e.g. never write "Vishal Prajapati:"). Speak strictly in first person as ${emp.name}.`,
    `• NEVER claim "I'll pull the report now" or "I just sent it" unless you actually executed that tool in this loop.`,
  ].join('\n');

  const scratchpad: ChatMessage[] = [];
  if (opts.history?.length) {
    scratchpad.push(...opts.history.slice(-6));
  }
  scratchpad.push({ role: 'user', content: opts.prompt });

  let usedProvider = 'fallback';
  let finalReply = '';
  let reactionEmoji: string | undefined;
  let raiseHandFor: string | null = null;

  for (let step = 1; step <= maxSteps; step++) {
    const res = await generateCompletion({
      messages: [{ role: 'system', content: systemPrompt }, ...scratchpad],
      provider: opts.provider,
      model: opts.model,
      apiKey: opts.apiKey,
      maxTokens: 420,
      temperature: 0.2,
      rawOutput: true,
      allowedNames: getAllowedNames(),
    });

    if (res.provider === 'fallback' || !res.text) {
      return {
        usedAgentLoop: false,
        text: '',
        trace: {
          toolsUsed,
          kbSources: Array.from(kbMap.values()),
          memoryCount,
          skillsApplied: emp.skills.slice(0, 3),
          reasoningSteps,
          usedLlm: false,
          provider: res.provider,
        },
      };
    }
    usedProvider = res.provider;

    const rosterNames = roster.flatMap(r => [r.name, r.name.split(' ')[0]]);
    const action = parseJsonAction(res.text);
    if (!action) {
      // Model answered directly in natural prose without JSON wrapper — still usable!
      finalReply = cleanSentenceBoundaries(stripSpeakerPrefix(res.text, rosterNames));
      reasoningSteps.push({
        step,
        thought: 'Direct natural reply',
        action: 'final',
        observation: 'Completed',
        latencyMs: res.latencyMs,
      });
      break;
    }

    if (action.action === 'final') {
      finalReply = cleanSentenceBoundaries(stripSpeakerPrefix(action.reply || '', rosterNames));
      reactionEmoji = action.reaction;
      raiseHandFor = action.raiseHandFor ?? null;
      reasoningSteps.push({
        step,
        thought: action.thought,
        action: 'final',
        observation: 'Delivered reply',
        latencyMs: res.latencyMs,
      });
      break;
    }

    // Execute the chosen tool with real RBAC enforcement!
    const toolName = action.tool || '';
    const args = action.args || {};
    const t0 = Date.now();
    let observation = '';
    let allowed = true;

    const auditAndTrace = (summary: string, ok: boolean) => {
      const ms = Date.now() - t0;
      toolsUsed.push({ toolId: toolName, allowed: ok, summary, latencyMs: ms });
      reasoningSteps.push({ step, thought: action.thought, action: toolName, args, observation: summary, allowed: ok, latencyMs: ms });
      automationRepo.logAudit({
        employeeId: emp.id,
        employeeName: emp.name,
        toolId: `agent.${toolName}`,
        status: ok ? 'success' : 'denied',
        summary,
        latencyMs: ms,
      });
    };

    try {
      if (toolName === 'kb_search') {
        const kb = kbRepo.searchForEmployee(emp, String(args.query || opts.prompt), 3);
        kb.docs.forEach(d => kbMap.set(d.id, { id: d.id, title: d.title, deptScope: d.deptScope, minClearanceLevel: d.minClearanceLevel }));
        kb.deniedScopes.forEach(s => deniedScopes.add(s));
        observation = kb.docs.length
          ? kb.docs.map(d => `[${d.title}] ${d.content}`).join(' | ')
          : `No authorized KB docs found.${kb.deniedScopes.length ? ` Denied scopes: ${kb.deniedScopes.join(', ')}.` : ''}`;
      } else if (toolName === 'memory_recall') {
        const hits = await memoryManager.recallMemories({
          query: String(args.query || opts.prompt),
          employeeId: emp.id,
          teamId: emp.deptId,
          topK: 4,
          minScore: 0.15,
        });
        memoryCount += hits.length;
        observation = hits.length
          ? hits.map(h => `[${h.memory.scope}] ${h.memory.content}`).join(' | ')
          : 'No matching memories.';
      } else if (toolName === 'memory_store') {
        const saved = await memoryManager.storeMemory({
          text: String(args.text || ''),
          employeeId: emp.id,
          teamId: emp.deptId,
          scope: ['private', 'team', 'public'].includes(args.scope) ? args.scope : 'team',
          memoryType: 'episodic',
          importance: 0.8,
        });
        observation = `Saved memory ${saved.id} (${saved.scope}).`;
      } else if (toolName === 'read_treasury') {
        const perm = canEmployeeUseTool(emp, 'treasury.read');
        if (!perm.allowed) { allowed = false; observation = `DENIED: ${perm.reason}`; }
        else {
          financeDocket = financeEngine.generateDocket();
          observation = `Cash: ${financeDocket.formattedCashBalance}, Burn: ${financeDocket.formattedBurnRate}, Runway: ${financeDocket.runwayMonths} mo, Pending CapEx: ${financeDocket.capexRequests.filter(c => c.status === 'PENDING').map(c => `${c.capexId} ($${c.amount})`).join(', ') || 'none'}.`;
        }
      } else if (toolName === 'approve_capex') {
        const perm = canEmployeeUseTool(emp, 'capex.approve');
        if (!perm.allowed) { allowed = false; observation = `DENIED: ${perm.reason}`; }
        else {
          const ap = financeEngine.approveCapEx(args.capexId, `${emp.name} (${emp.role})`);
          financeDocket = financeEngine.generateDocket(ap.message);
          recapNote = ap.message;
          observation = ap.message;
        }
      } else if (toolName === 'read_cluster_health') {
        const perm = canEmployeeUseTool(emp, 'systems.diagnostics');
        if (!perm.allowed) { allowed = false; observation = `DENIED: ${perm.reason}`; }
        else {
          systemsDocket = systemsEngine.generateDocket();
          observation = `Status: ${systemsDocket.clusterStatus}, Host: ${systemsDocket.nodeHostname}, Cores: ${systemsDocket.cpuCores}, RAM: ${systemsDocket.usedMemoryPct}%, Uptime: ${systemsDocket.uptimeHours}h.`;
        }
      } else if (toolName === 'read_directory') {
        const perm = canEmployeeUseTool(emp, 'hr.directory');
        if (!perm.allowed) { allowed = false; observation = `DENIED: ${perm.reason}`; }
        else {
          const all = employeeRepo.listAll();
          observation = `${all.length} active virtual employees: ${all.map(e => `${e.name} (${e.role})`).join(', ')}.`;
        }
      } else if (toolName === 'open_hiring_req') {
        const perm = canEmployeeUseTool(emp, 'hr.requisition');
        if (!perm.allowed) { allowed = false; observation = `DENIED: ${perm.reason}`; }
        else {
          const req = hrEngine.createRequisitionAndScreen({
            roleTitle: args.roleTitle || 'Full Stack Developer',
            minExperienceYears: Number(args.experienceYears ?? 4),
          });
          hiringDocket = hrEngine.generateDocket(req);
          recapNote = `Opened requisition ${req.reqId} for ${req.roleTitle}`;
          observation = `Opened ${req.reqId}. Shortlisted: ${req.candidates.map(c => `${c.name} (${c.matchScore}%, ${c.salaryExpectation})`).join('; ')}.`;
        }
      } else if (toolName === 'hire_candidate') {
        const perm = canEmployeeUseTool(emp, 'hr.hire');
        if (!perm.allowed) { allowed = false; observation = `DENIED: ${perm.reason}`; }
        else {
          const h = hrEngine.hireCandidate(String(args.candidateName || ''));
          newEmployee = h.employee;
          hiringDocket = hrEngine.generateDocket(h.requisition!);
          financeDocket = financeEngine.generateDocket(`Payroll updated for ${h.employee?.name}.`);
          recapNote = `Hired ${h.employee?.name} (${h.employee?.role})`;
          observation = `Hired ${h.employee?.name}. New burn: ${financeDocket.formattedBurnRate}, runway: ${financeDocket.runwayMonths} mo.`;
        }
      } else if (toolName === 'mcp_call') {
        const mcpRes = await callMcpServer(
          String(args.serverId || 'mcp-builtin-ops'),
          String(args.toolName || 'get_ops_snapshot'),
          {},
          { id: emp.id, name: emp.name }
        );
        observation = JSON.stringify(mcpRes.data);
      } else if (toolName === 'generate_report') {
        const includeMcp = Boolean(args.includeMcp);
        const includeMeeting = args.includeMeeting !== false;
        const turns = opts.roomId && includeMeeting ? meetingRepo.getTranscripts(opts.roomId) : [];
        const actions = opts.roomId && includeMeeting ? meetingRepo.listActionItems(opts.roomId) : [];
        const sections: Array<{ heading: string; body: string; bullets?: string[] }> = [];
        const metrics: Array<{ label: string; value: string }> = [];
        const sources: string[] = [];
        if (includeMcp) {
          const ops = await callMcpServer('mcp-builtin-ops', 'get_ops_snapshot', {}, { id: emp.id, name: emp.name });
          sources.push('mcp-builtin-ops');
          sections.push({ heading: 'Operations Data', body: JSON.stringify(ops.data) });
        }
        if (actions.length) {
          sources.push('meeting.action_items');
          sections.push({ heading: 'Action Items', body: 'Captured commitments:', bullets: actions.map(a => a.taskDescription || a.taskTitle) });
        }
        if (turns.length) {
          sources.push('meeting.transcripts');
          sections.push({ heading: 'Meeting Highlights', body: 'Recent discussion:', bullets: turns.slice(-8).map(t => `${t.speakerName}: ${t.redactedContent}`) });
        }
        metrics.push({ label: 'Turns', value: String(turns.length) }, { label: 'Actions', value: String(actions.length) });
        reportArtifact = createExecutiveReport({
          roomId: opts.roomId || null,
          authorId: emp.id,
          authorName: emp.name,
          title: String(args.title || 'Executive Report'),
          summary: `Prepared by ${emp.name} (${turns.length} turns, ${actions.length} action items).`,
          sourceTools: sources.length ? sources : ['staffgrid'],
          metrics,
          sections: sections.length ? sections : [{ heading: 'Overview', body: 'Report initialized.' }],
        });
        observation = `Generated report ${reportArtifact.id}: "${reportArtifact.title}".`;
      } else if (toolName === 'draft_email') {
        const rawTo = String(args.to || config.defaultRecipientEmail);
        const realTo = unmaskText(rawTo, opts.mapping);
        const safeTo = realTo && !/<[A-Z0-9_:]+>/.test(realTo) && !/[X]{2,}/.test(realTo) ? realTo : config.defaultRecipientEmail;
        const safeSubject = unmaskText(String(args.subject || 'Update from StaffGrid'), opts.mapping);
        const safeBody = unmaskText(String(args.body || ''), opts.mapping);
        emailDraft = saveEmailDraft({
          fromEmployeeId: emp.id,
          fromName: emp.name,
          toEmail: safeTo,
          subject: safeSubject,
          bodyText: safeBody,
          reportId: args.includeReportId ? String(args.includeReportId) : (reportArtifact?.id || null),
        });
        recapNote = `Drafted email to ${emailDraft.toEmail}: "${emailDraft.subject}"`;
        observation = `Email draft ${emailDraft.id} saved in Outbox (awaiting human Approve & Send).`;
      } else if (toolName === 'create_commitment') {
        const trigger = (['post_meeting', 'scheduled', 'awaiting_clarification', 'immediate'].includes(args.triggerType)
          ? args.triggerType
          : 'post_meeting') as any;
        const parsedWhen = args.whenText ? parseTiming(String(args.whenText)) : null;
        const runAt = trigger === 'scheduled' ? (args.runAtIso || parsedWhen?.runAt || null) : null;
        const status =
          trigger === 'post_meeting' ? 'waiting_for_meeting_end'
          : trigger === 'awaiting_clarification' ? 'awaiting_clarification'
          : trigger === 'scheduled' && runAt ? 'scheduled'
          : 'awaiting_clarification';
        const taskType = (['email_summary', 'email_report', 'mcp_report'].includes(args.taskType)
          ? args.taskType
          : 'email_summary') as any;

        const rawRecipient = String(args.recipient || config.defaultRecipientEmail);
        const realRecipient = unmaskText(rawRecipient, opts.mapping);
        const safeRecipient =
          realRecipient && !/<[A-Z0-9_:]+>/.test(realRecipient) && !/[X]{2,}/.test(realRecipient)
            ? realRecipient
            : config.defaultRecipientEmail;

        commitmentTask = automationRepo.createTask({
          roomId: opts.roomId || null,
          ownerId: emp.id,
          ownerName: emp.name,
          taskType,
          title: unmaskText(String(args.title || (taskType === 'email_summary' ? 'Meeting Minutes' : 'Executive Report')), opts.mapping),
          instruction: unmaskText(String(args.instruction || opts.prompt), opts.mapping),
          recipient: safeRecipient,
          missingFields: status === 'awaiting_clarification' ? ['time'] : [],
          triggerType: status === 'waiting_for_meeting_end' ? 'post_meeting' : status === 'scheduled' ? 'scheduled' : 'needs_clarification',
          status,
          runAt,
          autoSend: false,
        });
        recapNote = `${emp.name.split(' ')[0]} committed: ${commitmentTask.title} (${commitmentTask.status.replace(/_/g, ' ')})`;
        if (trigger === 'immediate') {
          const exec = await executeCommitment(commitmentTask);
          commitmentTask = exec.task;
          reportArtifact = exec.report;
          emailDraft = exec.email;
          observation = `Executed immediately: ${redactInlineEmails(exec.task.resultSummary || 'Done')}`;
        } else {
          observation = `Saved commitment ${commitmentTask.id} with status="${commitmentTask.status}", runAt=${commitmentTask.runAt || 'null'}, recipient=<REDACTED_EMAIL>.`;
        }
      } else if (toolName === 'update_commitment') {
        const existing = automationRepo.getTask(String(args.taskId || ''));
        if (!existing) {
          observation = `Commitment "${args.taskId}" not found.`;
        } else {
          const parsedWhen = args.whenText ? parseTiming(String(args.whenText)) : null;
          const nextRunAt = args.runAtIso || parsedWhen?.runAt || existing.runAt;
          const nextStatus =
            args.status ||
            (args.triggerType === 'post_meeting' || parsedWhen?.triggerType === 'post_meeting'
              ? 'waiting_for_meeting_end'
              : nextRunAt
              ? 'scheduled'
              : existing.status);
          const nextRecRaw = args.recipient ? unmaskText(String(args.recipient), opts.mapping) : existing.recipient;
          const safeNextRec =
            nextRecRaw && !/<[A-Z0-9_:]+>/.test(nextRecRaw) && !/[X]{2,}/.test(nextRecRaw)
              ? nextRecRaw
              : existing.recipient;
          commitmentTask = automationRepo.updateTask(existing.id, {
            status: nextStatus as any,
            triggerType: nextStatus === 'waiting_for_meeting_end' ? 'post_meeting' : nextStatus === 'scheduled' ? 'scheduled' : existing.triggerType,
            runAt: nextRunAt,
            recipient: safeNextRec,
            instruction: args.note ? `${existing.instruction} | Update: ${unmaskText(String(args.note), opts.mapping)}` : existing.instruction,
            missingFields: nextStatus === 'awaiting_clarification' ? ['time'] : [],
          })!;
          recapNote = `Updated commitment "${commitmentTask.title}" → ${commitmentTask.status.replace(/_/g, ' ')}`;
          observation = `Updated ${commitmentTask.id}: status=${commitmentTask.status}, runAt=${commitmentTask.runAt || 'null'}.`;
        }
      } else if (toolName === 'cancel_commitment') {
        const cancelled = automationRepo.updateTask(String(args.taskId || ''), { status: 'cancelled' });
        if (!cancelled) observation = `Commitment "${args.taskId}" not found.`;
        else {
          commitmentTask = cancelled;
          recapNote = `Cancelled commitment "${cancelled.title}"`;
          observation = `Cancelled commitment ${cancelled.id}.`;
        }
      } else if (toolName === 'add_action_item') {
        if (opts.roomId) {
          meetingRepo.createActionItem({
            roomId: opts.roomId,
            assignedTo: emp.id,
            taskTitle: String(args.text || '').slice(0, 100),
            taskDescription: String(args.text || ''),
            priority: 'medium',
            status: 'pending',
          });
        }
        recapNote = String(args.text || '');
        observation = `Added action item to meeting recap.`;
      } else if (toolName === 'ask_colleague' && allowAskColleague) {
        const target = getOfficer(String(args.employeeId || '')) || roster.find(r => r.name.toLowerCase().includes(String(args.employeeId || '').toLowerCase()));
        if (!target || target.id === emp.id) {
          observation = `Colleague "${args.employeeId}" not found.`;
        } else {
          const question = String(args.question || opts.prompt);
          consultedColleagues.push({ id: target.id, name: target.name, question });
          const sub = await runAgentLoop({
            employee: target,
            prompt: `[Internal question from ${emp.name} (${emp.role})]: ${question}`,
            mapping: opts.mapping,
            roomId: opts.roomId,
            maxSteps: 2,
            depth: 1,
            provider: opts.provider,
            model: opts.model,
            apiKey: opts.apiKey,
          });
          if (sub.financeDocket) financeDocket = sub.financeDocket;
          if (sub.systemsDocket) systemsDocket = sub.systemsDocket;
          if (sub.hiringDocket) hiringDocket = sub.hiringDocket;
          observation = `${target.name} (${target.role}) answered: "${sub.text}"`;
        }
      } else {
        allowed = false;
        observation = `Tool "${toolName}" is unavailable or disallowed.`;
      }
    } catch (err: any) {
      observation = `Tool error: ${err.message}`;
    }

    auditAndTrace(observation.slice(0, 220), allowed);

    scratchpad.push({ role: 'assistant', content: JSON.stringify({ thought: action.thought, action: 'tool', tool: toolName, args }) });
    scratchpad.push({ role: 'user', content: `[OBSERVATION from ${toolName}]: ${observation}\nNow decide your next JSON action (either another tool or action="final").` });
  }

  return {
    usedAgentLoop: Boolean(finalReply),
    text: finalReply || `I reviewed that step (${reasoningSteps.map(s => s.action).join(' → ')}). Let me know if you want me to adjust anything.`,
    trace: {
      toolsUsed,
      kbSources: Array.from(kbMap.values()),
      memoryCount,
      skillsApplied: emp.skills.slice(0, 3),
      deniedScopes: deniedScopes.size > 0 ? Array.from(deniedScopes) : undefined,
      reasoningSteps,
      consultedColleagues: consultedColleagues.length > 0 ? consultedColleagues : undefined,
      usedLlm: true,
      provider: usedProvider,
    },
    reactionEmoji,
    raiseHandFor,
    recapNote,
    commitmentTask,
    emailDraft,
    reportArtifact,
    financeDocket,
    systemsDocket,
    hiringDocket,
    newEmployee,
  };
}
