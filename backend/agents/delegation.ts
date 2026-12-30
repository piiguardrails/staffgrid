import { generateCompletion } from '../llm/provider.js';
import { cleanSentenceBoundaries, stripReasoningAndMeta } from '../llm/text_cleanup.js';
import { memoryManager } from '../memory/memory_manager.js';
import { EmployeeRecord, RelayTraceStep } from '../types/domain.js';
import { buildSystemPrompt, getAllowedNames, getOfficer, getRoster } from './personas.js';
import { financeEngine } from './engines/finance_engine.js';
import { systemsEngine } from './engines/systems_engine.js';

export interface DelegationResult {
  isDelegated: true;
  sourceOfficer: { id: string; name: string; role: string };
  targetOfficer: { id: string; name: string; role: string; accentColor: string; thumb: string };
  inquiry: string;
  dispatchMessage: string;
  targetOfficerReply: string;
  relayTrace: RelayTraceStep[];
  synthesizedBriefing: string;
  memoriesSyncedCount: number;
  latencies: { colleagueMs: number; synthesisMs: number; totalMs: number };
}

function deterministicColleagueReply(target: EmployeeRecord, inquiry: string): string {
  const q = inquiry.toLowerCase();
  if (target.id === 'emp-cfo-01') {
    const fin = financeEngine.generateDocket();
    return `Current cash balance is ${fin.formattedCashBalance} with ${fin.formattedBurnRate} burn rate and ${fin.runwayMonths} months of runway.`;
  }
  if (target.id === 'emp-arch-01') {
    const sys = systemsEngine.generateDocket();
    return `Cluster status is ${sys.clusterStatus}: ${sys.cpuCores} cores, ${sys.usedMemoryPct}% memory used, and Kubernetes migration is at 85%.`;
  }
  if (target.id === 'emp-hr-01') {
    const headcount = getRoster().length;
    if (/\b(employee|staff|roster|list|headcount|team|who)\b/i.test(q)) {
      const names = getRoster().map(e => e.name).join(', ');
      return `Our live org roster currently tracks ${headcount} virtual employees (${names}) overseeing the 142-person Apex organization.`;
    }
    return `People Operations confirms 25 annual PTO days, 16 weeks parental leave, and active hiring capacity across Engineering and SecOps.`;
  }
  if (target.id === 'emp-clo-01') {
    return `Zero-trust data sovereignty under DPDP and GDPR is active, with a 6-hour breach notification SLA under our bilateral NDA.`;
  }
  return `${target.name} reviewed "${inquiry}". ${target.publicKnowledge || 'All systems are within governance parameters.'}`;
}

export async function executeDelegation(opts: {
  sourceOfficerId: string;
  targetOfficerId: string;
  inquiry: string;
  userText: string;
  provider?: 'openai' | 'openrouter' | 'local';
  model?: string;
  apiKey?: string;
}): Promise<DelegationResult> {
  const tStart = Date.now();
  const roster = getRoster();
  const source = getOfficer(opts.sourceOfficerId) || roster[0];
  const target = getOfficer(opts.targetOfficerId) || roster[1] || roster[0];
  const inquiry = (opts.inquiry || opts.userText).trim();

  // Stage 1: Officer A dispatches to Officer B
  const tDisp0 = Date.now();
  const dispatchMessage = `Hi ${target.name.split(' ')[0]}, ${source.name.split(' ')[0]} here. Regarding "${inquiry}", could you share the verified details from your department?`;
  const dispatchMs = Math.max(1, Date.now() - tDisp0);

  let memBlock = '';
  try {
    const recalled = await memoryManager.recallMemories({
      query: inquiry,
      employeeId: target.id,
      teamId: target.deptId,
      topK: 3,
    });
    if (recalled.length > 0) {
      memBlock =
        '[RECALLED MEMORIES]:\n' +
        recalled.map(m => `• [${m.memory.scope.toUpperCase()}] ${m.memory.content}`).join('\n');
    }
  } catch {}

  const tCol0 = Date.now();
  const targetPrompt = buildSystemPrompt(
    target,
    memBlock,
    `You are answering an internal inter-agent inquiry from ${source.name} (${source.role}). Reply directly in 1 to 2 spoken sentences with verified facts. No markdown bullets.`
  );

  const colRes = await generateCompletion({
    messages: [
      { role: 'system', content: targetPrompt },
      { role: 'user', content: dispatchMessage },
    ],
    provider: opts.provider,
    model: opts.model,
    apiKey: opts.apiKey,
    maxTokens: 140,
    temperature: 0.45,
    allowedNames: getAllowedNames(),
  });

  const targetReply = cleanSentenceBoundaries(
    colRes.text && colRes.text.length > 8
      ? colRes.text
      : deterministicColleagueReply(target, inquiry)
  );
  const colleagueMs = Date.now() - tCol0;

  // Stage 2: Officer A synthesizes concise executive briefing
  const tSynth0 = Date.now();
  const synthRes = await generateCompletion({
    messages: [
      {
        role: 'system',
        content: `${source.systemPrompt}\nYou collaborated with ${target.name} (${target.role}) on: "${opts.userText}". Their verified report: "${targetReply}". Deliver a crisp 1-2 sentence spoken briefing to the user. No planning or markdown.`,
      },
      { role: 'user', content: 'Deliver the executive briefing now.' },
    ],
    provider: opts.provider,
    model: opts.model,
    apiKey: opts.apiKey,
    maxTokens: 110,
    temperature: 0.4,
    allowedNames: getAllowedNames(),
  });

  const cleanedSynth = stripReasoningAndMeta(synthRes.text || '');
  const synthesizedBriefing =
    cleanedSynth && cleanedSynth.length > 10
      ? cleanedSynth
      : `I checked with ${target.name}. ${targetReply}`;
  const synthesisMs = Date.now() - tSynth0;

  // Stage 3: Cross-agent encrypted memory sync (best-effort async)
  let memoriesSyncedCount = 0;
  try {
    await Promise.all([
      memoryManager.storeMemory({
        text: `Collaborated with ${target.name} (${target.role}) on "${inquiry}". Report: "${targetReply}"`,
        employeeId: source.id,
        teamId: source.deptId,
        scope: 'team',
        memoryType: 'episodic',
        importance: 0.85,
      }),
      memoryManager.storeMemory({
        text: `Answered ${source.name} (${source.role}) regarding "${inquiry}": "${targetReply}"`,
        employeeId: target.id,
        teamId: target.deptId,
        scope: 'team',
        memoryType: 'episodic',
        importance: 0.85,
      }),
    ]);
    memoriesSyncedCount = 2;
  } catch (err: any) {
    console.warn(`⚠️  [Delegation] Memory sync notice: ${err.message}`);
  }

  const relayTrace: RelayTraceStep[] = [
    {
      step: 1,
      from: source.name,
      to: target.name,
      role: 'dispatch',
      message: dispatchMessage,
      timestamp: new Date(tDisp0).toISOString(),
      latencyMs: dispatchMs,
    },
    {
      step: 2,
      from: target.name,
      to: source.name,
      role: 'colleague_reply',
      message: targetReply,
      timestamp: new Date(tCol0).toISOString(),
      latencyMs: colleagueMs,
    },
  ];

  return {
    isDelegated: true,
    sourceOfficer: { id: source.id, name: source.name, role: source.role },
    targetOfficer: {
      id: target.id,
      name: target.name,
      role: target.role,
      accentColor: target.accentColor,
      thumb: target.thumb,
    },
    inquiry,
    dispatchMessage,
    targetOfficerReply: targetReply,
    relayTrace,
    synthesizedBriefing,
    memoriesSyncedCount,
    latencies: { colleagueMs, synthesisMs, totalMs: Date.now() - tStart },
  };
}
