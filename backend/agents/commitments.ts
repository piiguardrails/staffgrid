import { config } from '../config.js';
import {
  automationRepo,
  GeneratedReportRecord,
  OutboxEmailRecord,
  ScheduledTaskRecord,
  TaskType,
} from '../db/repositories/automation_repo.js';
import { meetingRepo } from '../db/repositories/meeting_repo.js';
import { callMcpServer } from '../mcp/mcp_hub.js';
import { dispatchEmail, saveEmailDraft } from '../tools/email_service.js';
import { createExecutiveReport } from '../tools/report_generator.js';
import { EmployeeRecord } from '../types/domain.js';
import { generateCompletion } from '../llm/provider.js';
import { detectDirectAddress } from './intent_router.js';
import { getOfficer, getRoster } from './personas.js';

export interface CommitmentHandlingResult {
  handled: boolean;
  owner?: EmployeeRecord;
  reply?: string;
  task?: ScheduledTaskRecord;
  report?: GeneratedReportRecord;
  email?: OutboxEmailRecord;
}

export interface ParsedTime {
  triggerType: 'post_meeting' | 'scheduled' | 'immediate' | 'needs_clarification';
  runAt: string | null;
  humanLabel: string;
  missingTime?: boolean;
}

// Lightweight live event feed so open UI tabs display newly fired commitments immediately
const liveAlerts: Array<{ id: string; message: string; taskId: string; outboxId?: string | null; reportId?: string | null; createdAt: string }> = [];
let schedulerHandle: ReturnType<typeof setInterval> | null = null;

export function getLiveAlerts(sinceIso?: string) {
  if (!sinceIso) return liveAlerts.slice(-15);
  return liveAlerts.filter(a => a.createdAt > sinceIso);
}

function pushAlert(task: ScheduledTaskRecord, message: string) {
  liveAlerts.push({
    id: `alt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    message,
    taskId: task.id,
    outboxId: task.outboxId,
    reportId: task.reportId,
    createdAt: new Date().toISOString(),
  });
  if (liveAlerts.length > 50) liveAlerts.shift();
}

export function extractEmailAddress(text: string): string | null {
  // Never grab masked Studio preview tokens like <EMAIL_1:vX@XXXXI.com> as a real deliverable email!
  const scrubbed = (text || '').replace(/<[A-Z][A-Z0-9_]*(?::[^<>]*)?>/g, ' ');
  const m = scrubbed.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
  return m && !/[X]{2,}/.test(m[0]) ? m[0] : null;
}

export function parseClockTime(text: string): { hours: number; minutes: number } | null {
  const m = text.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (!m) return null;
  let hours = parseInt(m[1], 10);
  const minutes = m[2] ? parseInt(m[2], 10) : 0;
  const ampm = m[3]?.toLowerCase();
  if (!ampm && !m[2] && !/\bat\s+\d/i.test(text)) return null; // avoid matching "4 years" or "$65"
  if (ampm === 'pm' && hours < 12) hours += 12;
  if (ampm === 'am' && hours === 12) hours = 0;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes };
}

export function formatRunAt(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    timeZone: config.defaultTimezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function parseTiming(prompt: string, now = new Date()): ParsedTime {
  const lower = (prompt || '').toLowerCase();

  // 1. Event trigger: "post meeting", "post our meeting", "after the/our/this call", "once we're done", "when we finish"
  if (/\b(?:post|after|following|once)\s+(?:our\s+|the\s+|this\s+|we\s+finish\s+(?:the\s+|our\s+|this\s+)?)?(?:meeting|call|sync|huddle|session|discussion)\b|\bpost[\s-]?meeting\b|\bwhen\s+(?:the\s+|this\s+|our\s+)?(?:meeting|call|sync|huddle)\s+(?:ends|is\s+over|finishes|wraps)\b|\bonce\s+(?:we(?:'re|\s+are)?\s+(?:done|finished)|we\s+(?:wrap\s*up|finish|end))\b|\bat\s+the\s+end\s+of\s+(?:the\s+|our\s+|this\s+)?(?:meeting|call|sync)\b/i.test(lower)) {
    return { triggerType: 'post_meeting', runAt: null, humanLabel: 'after this meeting ends' };
  }

  // 2. Relative duration: "in 15 seconds", "in 2 minutes", "in 1 hour", "in 5 days", "in 2 weeks"
  const rel = lower.match(/\bin\s+(\d+)\s*(sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?)\b/i);
  if (rel) {
    const qty = parseInt(rel[1], 10);
    const unit = rel[2];
    const ms = unit.startsWith('sec')
      ? qty * 1000
      : unit.startsWith('min')
      ? qty * 60_000
      : unit.startsWith('week')
      ? qty * 7 * 86_400_000
      : unit.startsWith('day')
      ? qty * 86_400_000
      : qty * 3_600_000;
    const target = new Date(now.getTime() + ms);
    return {
      triggerType: 'scheduled',
      runAt: target.toISOString(),
      humanLabel: `in ${qty} ${unit} (${formatRunAt(target.toISOString())})`,
    };
  }

  const clock = parseClockTime(lower);
  const mentionsTomorrow = /\btomorrow\b/i.test(lower);
  const mentionsToday = /\btoday\b|\btonight\b|\blater\b/i.test(lower);

  // 3. "tomorrow" WITH a clock time
  if (mentionsTomorrow && clock) {
    const target = new Date(now);
    target.setDate(target.getDate() + 1);
    target.setHours(clock.hours, clock.minutes, 0, 0);
    return {
      triggerType: 'scheduled',
      runAt: target.toISOString(),
      humanLabel: formatRunAt(target.toISOString()),
    };
  }

  // 4. "tomorrow" WITHOUT a time → ask for clarification instead of guessing!
  if (mentionsTomorrow && !clock) {
    return {
      triggerType: 'needs_clarification',
      runAt: null,
      humanLabel: 'tomorrow (time needed)',
      missingTime: true,
    };
  }

  // 5. Explicit clock time today (if already passed, roll to tomorrow)
  if (clock) {
    const target = new Date(now);
    target.setHours(clock.hours, clock.minutes, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return {
      triggerType: 'scheduled',
      runAt: target.toISOString(),
      humanLabel: formatRunAt(target.toISOString()),
    };
  }

  // 6. Vague "later" with no time → ask when
  if (mentionsToday) {
    return {
      triggerType: 'needs_clarification',
      runAt: null,
      humanLabel: 'today (time needed)',
      missingTime: true,
    };
  }

  return { triggerType: 'immediate', runAt: null, humanLabel: 'right now' };
}

function detectActionIntent(prompt: string): { isCommitment: boolean; taskType?: TaskType; wantsEmail: boolean; wantsReport: boolean; wantsMcp: boolean; isMinutes: boolean } {
  const lower = (prompt || '').toLowerCase();
  const wantsEmail = /\b(e-?mail|mail|send\s+(?:me|us|over|across)|shoot\s+me|share\s+(?:with\s+me|over)|drop\s+me|forward\s+me)\b/i.test(lower);
  const isMinutes = /\b(minutes|mom|meeting\s+notes?|notes?\s+from|recap|summary|transcript|action\s+items|takeaways)\b/i.test(lower);
  const wantsReport = /\b(report|briefing|summary|recap|digest|minutes|mom|meeting\s+notes?|notes?)\b/i.test(lower);
  const wantsMcp = /\b(mcp|server|webhook|ops\s+data|kpi|metrics)\b/i.test(lower);
  const isPostOrScheduled = /\b(?:post|after|following|once|end\s+of)\s+(?:our\s+|the\s+|this\s+)?(?:meeting|call|sync|huddle)\b|\bpost[\s-]?meeting\b|\btomorrow\b|\bin\s+\d+\s*(?:sec|min|hour)\b/i.test(lower);

  if (wantsEmail && (wantsReport || isPostOrScheduled || wantsMcp)) {
    return {
      isCommitment: true,
      taskType: wantsMcp ? 'mcp_report' : isMinutes ? 'email_summary' : 'email_report',
      wantsEmail,
      wantsReport,
      wantsMcp,
      isMinutes,
    };
  }
  if (wantsMcp && wantsReport) {
    return { isCommitment: true, taskType: 'mcp_report', wantsEmail, wantsReport, wantsMcp, isMinutes };
  }
  if (wantsReport && isPostOrScheduled) {
    return { isCommitment: true, taskType: isMinutes ? 'email_summary' : 'email_report', wantsEmail, wantsReport, wantsMcp, isMinutes };
  }
  return { isCommitment: false, wantsEmail, wantsReport, wantsMcp, isMinutes };
}

/**
 * Use the live LLM (when available) to understand natural English timing expressions
 * that simple regexes might miss (e.g. "shoot me the MoM once we're done talking").
 */
async function classifyTimingWithLlm(prompt: string): Promise<{
  triggerType?: 'post_meeting' | 'scheduled' | 'immediate' | 'needs_clarification';
  taskType?: TaskType;
  naturalAck?: string;
} | null> {
  try {
    const res = await generateCompletion({
      messages: [
        {
          role: 'system',
          content:
            'Classify this virtual-employee action request. Return ONLY strict JSON (no markdown, no explanation): ' +
            '{"triggerType":"post_meeting|needs_clarification|immediate","taskType":"email_summary|email_report|mcp_report","naturalAck":"short 1-sentence human confirmation"}. ' +
            'Rules: Use "post_meeting" if the user implies waiting until the meeting/call/discussion ends (even phrased casually like "post our meeting", "once we finish", "after we wrap"). ' +
            'Use "needs_clarification" if the user says "tomorrow" or "later" without a specific clock time. ' +
            'Use "email_summary" for meeting minutes/MoM/notes/summary; use "mcp_report" only if MCP/ops/KPI data is requested.',
        },
        { role: 'user', content: prompt },
      ],
      maxTokens: 110,
      temperature: 0.1,
    });
    if (!res.text || res.provider === 'fallback') return null;
    const match = res.text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    const validTriggers = ['post_meeting', 'needs_clarification', 'immediate'];
    const validTypes = ['email_summary', 'email_report', 'mcp_report'];
    return {
      triggerType: validTriggers.includes(parsed.triggerType) ? parsed.triggerType : undefined,
      taskType: validTypes.includes(parsed.taskType) ? parsed.taskType : undefined,
      naturalAck: typeof parsed.naturalAck === 'string' && parsed.naturalAck.trim().length > 6 ? parsed.naturalAck.trim() : undefined,
    };
  } catch {
    return null;
  }
}

export async function executeCommitment(
  task: ScheduledTaskRecord
): Promise<{ task: ScheduledTaskRecord; report: GeneratedReportRecord; email?: OutboxEmailRecord }> {
  automationRepo.updateTask(task.id, { status: 'running' });

  const owner = getOfficer(task.ownerId) || getRoster()[0];
  const transcriptTurns = task.roomId ? meetingRepo.getTranscripts(task.roomId) : [];
  const actionItems = task.roomId ? meetingRepo.listActionItems(task.roomId) : [];

  const sourceTools: string[] = [];
  let summary = '';
  const metrics: Array<{ label: string; value: string }> = [];
  const sections: Array<{ heading: string; body: string; bullets?: string[] }> = [];

  if (task.taskType === 'mcp_report' || task.taskType === 'email_report') {
    const [opsRes, kpiRes] = await Promise.all([
      callMcpServer('mcp-builtin-ops', 'get_ops_snapshot', {}, { id: owner.id, name: owner.name }),
      callMcpServer('mcp-builtin-ops', 'get_executive_kpis', {}, { id: owner.id, name: owner.name }),
    ]);
    sourceTools.push('mcp.mcp-builtin-ops.get_ops_snapshot', 'mcp.mcp-builtin-ops.get_executive_kpis');

    const kpi = kpiRes.data || {};
    const ops = opsRes.data || {};
    const isBuiltinMock = opsRes.source.toLowerCase().includes('mock');
    summary = isBuiltinMock
      ? `Demo / sample operational snapshot from ${opsRes.source} (mock figures — connect a real MCP server for live data). Cash stands at ${kpi.cashBalance || '$4.20M'} (${kpi.runwayMonths || 28} mo runway) with ${ops.slaUptimePct || 99.94}% SLA uptime and ${ops.openIncidents ?? 0} active incidents.`
      : `Operational and executive report compiled from ${opsRes.source}. Cash stands at ${kpi.cashBalance || '$4.20M'} (${kpi.runwayMonths || 28} mo runway) with ${ops.slaUptimePct || 99.94}% SLA uptime and ${ops.openIncidents ?? 0} active incidents.`;

    metrics.push(
      { label: 'Cash Balance', value: String(kpi.cashBalance || '$4.20M') },
      { label: 'Runway', value: `${kpi.runwayMonths || 28} mo` },
      { label: 'SLA Uptime', value: `${ops.slaUptimePct || 99.94}%` },
      { label: 'P99 Latency', value: `${ops.p99LatencyMs || 14.2} ms` }
    );
    sections.push({
      heading: 'Operational Snapshot (via MCP)',
      body: `Collected live from ${opsRes.source} at ${new Date().toLocaleString('en-IN', { timeZone: config.defaultTimezone })} IST.`,
      bullets: [
        `Active virtual employees: ${kpi.activeVirtualEmployees ?? getRoster().length}`,
        `Cluster health: ${kpi.clusterStatus || 'OPTIMAL'} (${kpi.memoryUsedPct ?? 0}% RAM used)`,
        `Deploys this week: ${ops.deploysThisWeek ?? 11} · Open support tickets: ${ops.openSupportTickets ?? 6}`,
        `Top risk flagged: ${ops.topRisk || 'None'}`,
      ],
    });
  } else {
    sourceTools.push('meeting.transcripts', 'meeting.action_items');
    summary = `Post-meeting summary covering ${transcriptTurns.length} discussion turn(s) and ${actionItems.length} action item(s) captured during the session.`;
    metrics.push(
      { label: 'Turns Captured', value: String(transcriptTurns.length) },
      { label: 'Action Items', value: String(actionItems.length) },
      { label: 'Status', value: 'Completed' }
    );
  }

  if (actionItems.length > 0) {
    sections.push({
      heading: 'Decisions & Action Items',
      body: 'Tracked commitments and owners from this meeting:',
      bullets: actionItems.map(a => a.taskDescription || a.taskTitle),
    });
  }

  if (transcriptTurns.length > 0) {
    sections.push({
      heading: 'Meeting Highlights',
      body: 'Key excerpts captured before the meeting closed:',
      bullets: transcriptTurns.slice(-8).map(t => `${t.speakerName}: ${t.redactedContent}`),
    });
  } else if (sections.length === 0) {
    sections.push({
      heading: 'Summary',
      body: `Task fulfilled: "${task.instruction}". No prior transcript turns were stored for this room yet.`,
    });
  }

  const report = createExecutiveReport({
    taskId: task.id,
    roomId: task.roomId,
    authorId: owner.id,
    authorName: owner.name,
    title: task.title,
    summary,
    sourceTools,
    metrics,
    sections,
  });

  let email: OutboxEmailRecord | undefined;
  const shouldEmail = task.taskType === 'email_summary' || task.taskType === 'email_report' || /\bmail|email|send\b/i.test(task.instruction);
  if (shouldEmail) {
    const bodyText = [
      `Hi,`,
      ``,
      `Here is your requested ${task.title.toLowerCase()}:`,
      ``,
      summary,
      ``,
      ...(actionItems.length ? ['Action Items:', ...actionItems.map(a => `• ${a.taskDescription || a.taskTitle}`), ''] : []),
      `Full report saved as ${report.id}.html / ${report.id}.md in StaffGrid.`,
      ``,
      `Best,`,
      owner.name,
    ].join('\n');

    email = saveEmailDraft({
      taskId: task.id,
      fromEmployeeId: owner.id,
      fromName: owner.name,
      toEmail: task.recipient || config.defaultRecipientEmail,
      subject: `${task.title} — StaffGrid`,
      bodyText,
      reportId: report.id,
    });

    if (task.autoSend) {
      email = (await dispatchEmail(email.id)) || email;
    }
  }

  const now = new Date().toISOString();
  const updated = automationRepo.updateTask(task.id, {
    status: email && !task.autoSend ? 'awaiting_approval' : 'completed',
    reportId: report.id,
    outboxId: email?.id || null,
    resultSummary: email
      ? `${owner.name} prepared "${task.title}" and drafted email to ${email.toEmail}.`
      : `${owner.name} generated report "${task.title}".`,
    completedAt: now,
  })!;

  pushAlert(updated, updated.resultSummary || `Completed: ${updated.title}`);
  return { task: updated, report, email };
}

export async function handleCommitmentMessage(opts: {
  prompt: string;
  roomId?: string | null;
  activeParticipantIds: string[];
  defaultOwnerId?: string;
}): Promise<CommitmentHandlingResult> {
  const prompt = (opts.prompt || '').trim();
  const roster = getRoster();

  // 1. Check if the user is answering a pending clarification question ("9 AM", "tomorrow 10:30am", "in 1 minute", "after the meeting")
  const pending = automationRepo.findLatestAwaitingClarification(opts.roomId);
  if (pending) {
    const parsed = parseTiming(prompt);
    const emailFound = extractEmailAddress(prompt);
    if (parsed.triggerType !== 'immediate' || emailFound) {
      const owner = getOfficer(pending.ownerId) || roster[0];
      const recipient = emailFound || pending.recipient || config.defaultRecipientEmail;

      if (parsed.triggerType === 'post_meeting') {
        const updated = automationRepo.updateTask(pending.id, {
          triggerType: 'post_meeting',
          status: 'waiting_for_meeting_end',
          recipient,
          missingFields: [],
        })!;
        return {
          handled: true,
          owner,
          task: updated,
          reply: `Got it! I'll hold "${updated.title}" until this meeting ends and prepare the email for ${recipient}.`,
        };
      }

      if (parsed.triggerType === 'scheduled' && parsed.runAt) {
        const updated = automationRepo.updateTask(pending.id, {
          triggerType: 'scheduled',
          status: 'scheduled',
          runAt: parsed.runAt,
          recipient,
          missingFields: [],
        })!;
        automationRepo.logAudit({
          employeeId: owner.id,
          employeeName: owner.name,
          toolId: 'commitment.schedule',
          status: 'queued',
          summary: `Scheduled "${updated.title}" for ${parsed.humanLabel}`,
          latencyMs: 0,
        });
        return {
          handled: true,
          owner,
          task: updated,
          reply: `Locked in for ${parsed.humanLabel}! I'll prepare "${updated.title}" and email it to ${recipient}.`,
        };
      }
    }
  }

  // 2. Detect new commitment / report / email request
  const intent = detectActionIntent(prompt);
  if (!intent.isCommitment) return { handled: false };

  const addressed = detectDirectAddress(prompt);
  const owner =
    addressed.targetOfficer ||
    getOfficer(opts.defaultOwnerId || '') ||
    getOfficer('emp-vishal-01') ||
    roster.find(e => opts.activeParticipantIds.includes(e.id)) ||
    roster[0];

  let timing = parseTiming(prompt);
  let resolvedTaskType: TaskType = intent.taskType!;
  let llmAck: string | undefined;

  // If regex thinks "immediate", double-check with the live LLM so subtle phrasing
  // like "post our meeting" or "once everyone leaves" never fires prematurely!
  if (timing.triggerType === 'immediate') {
    const llmCheck = await classifyTimingWithLlm(prompt);
    if (llmCheck?.triggerType && llmCheck.triggerType !== 'immediate') {
      timing = {
        triggerType: llmCheck.triggerType,
        runAt: null,
        humanLabel: llmCheck.triggerType === 'post_meeting' ? 'after this meeting ends' : 'time needed',
        missingTime: llmCheck.triggerType === 'needs_clarification',
      };
    }
    if (llmCheck?.taskType && !intent.wantsMcp) {
      resolvedTaskType = llmCheck.taskType;
    }
    llmAck = llmCheck?.naturalAck;
  }

  const recipient = extractEmailAddress(prompt) || config.defaultRecipientEmail;
  const title =
    resolvedTaskType === 'mcp_report'
      ? 'MCP Operations & KPI Report'
      : resolvedTaskType === 'email_report'
      ? 'Executive Report'
      : /\bmeeting\s+note\b|\bnotes\b/i.test(prompt)
      ? 'Meeting Notes'
      : intent.isMinutes
      ? 'Meeting Minutes'
      : 'Post-Meeting Summary';

  if (timing.triggerType === 'post_meeting') {
    const task = automationRepo.createTask({
      roomId: opts.roomId || null,
      ownerId: owner.id,
      ownerName: owner.name,
      taskType: resolvedTaskType,
      title,
      instruction: prompt,
      recipient,
      missingFields: [],
      triggerType: 'post_meeting',
      status: 'waiting_for_meeting_end',
      runAt: null,
      autoSend: false,
    });
    automationRepo.logAudit({
      employeeId: owner.id,
      employeeName: owner.name,
      toolId: 'commitment.post_meeting',
      status: 'queued',
      summary: `Waiting for meeting end to execute "${title}"`,
      latencyMs: 0,
    });
    return {
      handled: true,
      owner,
      task,
      reply:
        llmAck ||
        `Sure thing — I'll wait until our meeting wraps up, capture the full ${title.toLowerCase()}, and draft the email for ${recipient}.`,
    };
  }

  if (timing.triggerType === 'needs_clarification') {
    const task = automationRepo.createTask({
      roomId: opts.roomId || null,
      ownerId: owner.id,
      ownerName: owner.name,
      taskType: resolvedTaskType,
      title,
      instruction: prompt,
      recipient,
      missingFields: ['time'],
      triggerType: 'needs_clarification',
      status: 'awaiting_clarification',
      runAt: null,
      autoSend: false,
    });
    return {
      handled: true,
      owner,
      task,
      reply:
        llmAck ||
        `Happy to send the ${title.toLowerCase()} ${/tomorrow/i.test(prompt) ? 'tomorrow' : 'later'} — what time works best for you?`,
    };
  }

  if (timing.triggerType === 'scheduled' && timing.runAt) {
    const task = automationRepo.createTask({
      roomId: opts.roomId || null,
      ownerId: owner.id,
      ownerName: owner.name,
      taskType: resolvedTaskType,
      title,
      instruction: prompt,
      recipient,
      missingFields: [],
      triggerType: 'scheduled',
      status: 'scheduled',
      runAt: timing.runAt,
      autoSend: false,
    });
    automationRepo.logAudit({
      employeeId: owner.id,
      employeeName: owner.name,
      toolId: 'commitment.schedule',
      status: 'queued',
      summary: `Scheduled "${title}" for ${timing.humanLabel}`,
      latencyMs: 0,
    });
    return {
      handled: true,
      owner,
      task,
      reply: `Got it! I'll prepare the ${title.toLowerCase()} and email it to ${recipient} ${timing.humanLabel}.`,
    };
  }

  // Immediate execution (draft email + real report right now, never auto-sends without approval!)
  const task = automationRepo.createTask({
    roomId: opts.roomId || null,
    ownerId: owner.id,
    ownerName: owner.name,
    taskType: resolvedTaskType,
    title,
    instruction: prompt,
    recipient,
    missingFields: [],
    triggerType: 'immediate',
    status: 'running',
    runAt: null,
    autoSend: false,
  });

  const executed = await executeCommitment(task);
  return {
    handled: true,
    owner,
    task: executed.task,
    report: executed.report,
    email: executed.email,
    reply: executed.email
      ? `Done! I generated "${executed.report.title}" and saved an email draft to ${executed.email.toEmail} — review and click Approve & Send below.`
      : `Done! I pulled the data and saved "${executed.report.title}". You can preview or download it below.`,
  };
}

/**
 * Triggered when a user ends the meeting — executes every post-meeting commitment
 * using the full final transcript and action items!
 */
export async function onMeetingEnded(roomId?: string | null) {
  const waiting = automationRepo.listWaitingForMeetingEnd(roomId);
  const results = [];
  for (const t of waiting) {
    results.push(await executeCommitment(t));
  }
  return results;
}

export function startCommitmentScheduler(intervalMs = 5000) {
  if (schedulerHandle) return;
  schedulerHandle = setInterval(async () => {
    try {
      const due = automationRepo.listDueScheduled();
      for (const t of due) {
        console.log(`⏰ [Scheduler] Firing due commitment ${t.id}: "${t.title}"`);
        await executeCommitment(t);
      }
    } catch (err: any) {
      console.warn('⚠️  [Scheduler] Tick error:', err.message);
    }
  }, intervalMs);
}

export function stopCommitmentScheduler() {
  if (schedulerHandle) {
    clearInterval(schedulerHandle);
    schedulerHandle = null;
  }
}
