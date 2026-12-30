import {
  ChatMessage,
  EmployeeRecord,
  ExecutiveDecisionSummary,
  FinanceDocketPayload,
  HrDocketPayload,
  HuddleTurnItem,
  SystemsDocketPayload,
} from '../types/domain.js';
import { isLlmConfigured, runAgentLoop } from './agent_loop.js';
import { isGroupGreeting, quickGreetingReply, runAutonomousAgent } from './autonomous_agent.js';
import { handleCommitmentMessage, onMeetingEnded } from './commitments.js';
import { meetingRepo } from '../db/repositories/meeting_repo.js';
import { automationRepo } from '../db/repositories/automation_repo.js';
import { config } from '../config.js';
import { stripSpeakerPrefix } from '../llm/text_cleanup.js';
import { financeEngine } from './engines/finance_engine.js';
import { hrEngine } from './engines/hr_engine.js';
import {
  detectDirectAddress,
  detectMeetingSummon,
  detectMultiAgentDebate,
  resolveDomainOfficer,
  unmaskText,
} from './intent_router.js';
import { getOfficer, getRoster } from './personas.js';

export interface HuddleTurnResult {
  turns: HuddleTurnItem[];
  activeParticipants: EmployeeRecord[];
  isA2A: boolean;
  decisionSummary?: ExecutiveDecisionSummary;
  summonedOfficer?: EmployeeRecord;
  latencies: { totalMs: number };
}

function makeTurn(officer: EmployeeRecord, text: string, extra?: Partial<HuddleTurnItem>): HuddleTurnItem {
  const rosterNames = getRoster().flatMap(r => [r.name, r.name.split(' ')[0]]);
  const safeText = stripSpeakerPrefix(text, rosterNames) || text;
  return {
    speakerId: officer.id,
    speakerName: officer.name,
    speakerRole: officer.role,
    speakerAvatar: officer.customPhoto || officer.photoUrl,
    speakerAccentColor: officer.accentColor,
    voice: officer.voice,
    text: safeText,
    ...extra,
  };
}

export interface HuddleTurnOptions {
  prompt: string;
  activeParticipantIds: string[];
  defaultSpeakerId?: string;
  history?: ChatMessage[];
  mapping?: Record<string, string>;
  roomId?: string;
  provider?: 'openai' | 'openrouter' | 'local';
  model?: string;
  apiKey?: string;
  onTurn?: (turn: HuddleTurnItem) => void;
}

export async function executeHuddleTurn(opts: HuddleTurnOptions): Promise<HuddleTurnResult> {
  const tStart = Date.now();
  const roster = getRoster();
  const prompt = (opts.prompt || '').trim();
  const activeIds = Array.from(
    new Set(opts.activeParticipantIds.length > 0 ? opts.activeParticipantIds : ['emp-vishal-01', 'emp-cfo-01'])
  );
  const activeParticipants = activeIds
    .map(id => getOfficer(id))
    .filter((e): e is EmployeeRecord => Boolean(e));

  const turns: HuddleTurnItem[] = [];
  const emit = (t: HuddleTurnItem) => {
    turns.push(t);
    // Persist meeting transcript turns automatically so post-meeting summaries capture everything!
    if (opts.roomId) {
      try {
        meetingRepo.appendTranscript({
          roomId: opts.roomId,
          speakerId: t.speakerId,
          speakerName: t.speakerName,
          turnIndex: meetingRepo.getTranscripts(opts.roomId).length,
          rawContent: t.text,
          redactedContent: t.text,
        });
      } catch {}
    }
    opts.onTurn?.(t);
  };
  let isA2A = false;
  let decisionSummary: ExecutiveDecisionSummary | undefined;
  let summonedOfficer: EmployeeRecord | undefined;

  // Record user prompt into meeting transcript too (after grabbing last speaker for conversational continuity!)
  let lastSpeakerId: string | undefined;
  if (opts.roomId) {
    try {
      const prevTurns = meetingRepo.getTranscripts(opts.roomId);
      for (let i = prevTurns.length - 1; i >= 0; i--) {
        if (prevTurns[i].speakerId && prevTurns[i].speakerId !== 'user') {
          lastSpeakerId = prevTurns[i].speakerId;
          break;
        }
      }
    } catch {}
  }
  const effectiveDefaultSpeakerId = opts.defaultSpeakerId || lastSpeakerId;
  const resolveLastSpeaker = () =>
    effectiveDefaultSpeakerId && activeIds.includes(effectiveDefaultSpeakerId)
      ? getOfficer(effectiveDefaultSpeakerId)
      : effectiveDefaultSpeakerId
      ? getOfficer(effectiveDefaultSpeakerId)
      : undefined;

  if (opts.roomId && prompt) {
    try {
      meetingRepo.appendTranscript({
        roomId: opts.roomId,
        speakerId: 'user',
        speakerName: 'You',
        turnIndex: meetingRepo.getTranscripts(opts.roomId).length,
        rawContent: prompt,
        redactedContent: prompt,
      });
    } catch {}
  }

  // -1. Natural verbal "end the meeting" triggers all post-meeting commitments!
  if (/\b(end\s+(?:the\s+|this\s+)?meeting|close\s+(?:the\s+|this\s+)?meeting|meeting\s+(?:is\s+)?over)\b/i.test(prompt)) {
    const fired = await onMeetingEnded(opts.roomId);
    const closer = getOfficer('emp-vishal-01') || getOfficer('emp-ceo-01') || roster[0];
    if (fired.length > 0) {
      for (const f of fired) {
        const owner = getOfficer(f.task.ownerId) || closer;
        emit(
          makeTurn(
            owner,
            `Meeting ended — I fulfilled "${f.task.title}"${f.email ? ` and drafted the email to ${f.email.toEmail}` : ''}.`,
            {
              commitmentTask: f.task,
              emailDraft: f.email,
              reportArtifact: f.report,
              reaction: { employeeId: owner.id, emoji: '📬' },
              recapNote: f.task.resultSummary || `Fulfilled post-meeting task: ${f.task.title}`,
            }
          )
        );
      }
    } else {
      emit(makeTurn(closer, 'Meeting wrapped up! Everything is saved in Recap.'));
    }
    return { turns, activeParticipants, isA2A: false, latencies: { totalMs: Date.now() - tStart } };
  }

  const pickPeer = (excludeId: string) =>
    activeParticipants.find(p => p.id !== excludeId) || roster.find(p => p.id !== excludeId);

  // 0. Group greeting ("Hello All", "Hi team", "Good morning everyone") — everyone waves & chimes in naturally!
  if (isGroupGreeting(prompt) && activeParticipants.length >= 2) {
    isA2A = true;
    const greeters = activeParticipants.slice(0, 6);
    greeters.forEach((officer, idx) => {
      emit(
        makeTurn(officer, quickGreetingReply(officer, prompt, idx), {
          isA2A: idx > 0,
          reaction: { employeeId: officer.id, emoji: '👋' },
        })
      );
    });
    return { turns, activeParticipants, isA2A, latencies: { totalMs: Date.now() - tStart } };
  }

  // 0b. Simple single-person greeting / acknowledgement fast-path (< 5ms, saves LLM quota)
  const addressedEarly = detectDirectAddress(prompt, opts.mapping);
  const { isSimpleGreeting } = await import('./autonomous_agent.js');
  if (isSimpleGreeting(prompt)) {
    const greeter =
      (addressedEarly.isAddressed && addressedEarly.targetOfficer) ||
      resolveLastSpeaker() ||
      activeParticipants[0] ||
      roster[0];
    emit(makeTurn(greeter, quickGreetingReply(greeter, prompt)));
    return { turns, activeParticipants, isA2A: false, latencies: { totalMs: Date.now() - tStart } };
  }

  // 0c. PRIMARY AGENTIC BRAIN (ReAct Tool-Calling Loop with Memory, Commitments & Dynamic A2A)
  const debateCheck = detectMultiAgentDebate(prompt, activeIds);
  const summonCheck = detectMeetingSummon(prompt);
  const directHireCheck = hrEngine.detectDirectHireCommand(prompt);
  if (
    isLlmConfigured() &&
    !summonCheck.isMeetingSummon &&
    !directHireCheck.isHireCommand &&
    !(debateCheck.isDebate && debateCheck.participants.length >= 2)
  ) {
    const target =
      (addressedEarly.isAddressed && addressedEarly.targetOfficer) ||
      resolveDomainOfficer(prompt, activeIds) ||
      resolveLastSpeaker() ||
      activeParticipants[0] ||
      roster[0];

    const loopRes = await runAgentLoop({
      employee: target,
      prompt,
      history: opts.history || [],
      mapping: opts.mapping,
      roomId: opts.roomId,
      activeParticipantIds: activeIds,
      provider: opts.provider,
      model: opts.model,
      apiKey: opts.apiKey,
    });

    if (loopRes.usedAgentLoop) {
      const consulted = loopRes.trace.consultedColleagues;
      emit(
        makeTurn(target, loopRes.text, {
          isA2A: Boolean(consulted && consulted.length > 0),
          addressedTo: consulted?.[0]?.id,
          raisedHands: loopRes.raiseHandFor ? [loopRes.raiseHandFor] : undefined,
          reaction: loopRes.reactionEmoji
            ? { employeeId: target.id, emoji: loopRes.reactionEmoji }
            : consulted?.[0]
            ? { employeeId: consulted[0].id, emoji: '👍' }
            : undefined,
          recapNote: loopRes.recapNote,
          agentTrace: loopRes.trace,
          commitmentTask: loopRes.commitmentTask,
          emailDraft: loopRes.emailDraft,
          reportArtifact: loopRes.reportArtifact,
          financeDocket: loopRes.financeDocket,
          systemsDocket: loopRes.systemsDocket,
          hiringDocket: loopRes.hiringDocket,
          newEmployee: loopRes.newEmployee,
        })
      );
      return {
        turns,
        activeParticipants,
        isA2A: Boolean(consulted && consulted.length > 0),
        latencies: { totalMs: Date.now() - tStart },
      };
    }
  }

  // Fallback path (offline / no API key): Check pending clarification or new commitment via rules
  // Note: restore real email ONLY for local SQLite recipient field — never sent to LLM!
  const commit = await handleCommitmentMessage({
    prompt,
    roomId: opts.roomId,
    activeParticipantIds: activeIds,
    defaultOwnerId: opts.defaultSpeakerId,
  });
  if (commit.handled && commit.owner && commit.reply) {
    // Unmask any Studio/local PII token locally in SQLite recipient/email fields (LLM never saw raw email!)
    if (opts.mapping && Object.keys(opts.mapping).length > 0) {
      const realFromPrompt = (() => {
        const unm = unmaskText(prompt, opts.mapping);
        const m = unm.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
        return m ? m[0] : null;
      })();
      if (commit.task) {
        const nextRecipient = unmaskText(commit.task.recipient || '', opts.mapping);
        const fixedRecipient =
          nextRecipient && !/[X]{2,}/.test(nextRecipient) && !nextRecipient.includes('<EMAIL_')
            ? nextRecipient
            : realFromPrompt || config.defaultRecipientEmail;
        if (fixedRecipient && fixedRecipient !== commit.task.recipient) {
          commit.task = automationRepo.updateTask(commit.task.id, { recipient: fixedRecipient }) || commit.task;
        }
      }
      if (commit.email) {
        const fixedTo =
          realFromPrompt && (/[X]{2,}/.test(commit.email.toEmail) || commit.email.toEmail.includes('<EMAIL_') || commit.email.toEmail === 'me@virtualdesk.local')
            ? realFromPrompt
            : unmaskText(commit.email.toEmail, opts.mapping);
        const fixedBody = unmaskText(commit.email.bodyText, opts.mapping);
        commit.email.toEmail = fixedTo;
        commit.email.bodyText = fixedBody;
        automationRepo.updateOutboxEmail(commit.email.id, { toEmail: fixedTo, bodyText: fixedBody });
      }
      commit.reply = unmaskText(commit.reply, opts.mapping);
    }
    emit(
      makeTurn(commit.owner, commit.reply, {
        commitmentTask: commit.task,
        emailDraft: commit.email,
        reportArtifact: commit.report,
        reaction: {
          employeeId: commit.owner.id,
          emoji: commit.task?.status === 'awaiting_clarification' ? '❓' : commit.email ? '📬' : '📝',
        },
        recapNote: commit.task ? `${commit.owner.name.split(' ')[0]}: ${commit.task.title} (${commit.task.status.replace(/_/g, ' ')})` : undefined,
      })
    );
    return { turns, activeParticipants, isA2A: false, latencies: { totalMs: Date.now() - tStart } };
  }

  // 1. Meeting summon ("invite Sarah", "loop in the CEO")
  const summon = detectMeetingSummon(prompt);
  if (summon.isMeetingSummon && summon.targetOfficer) {
    summonedOfficer = summon.targetOfficer;
    if (!activeIds.includes(summonedOfficer.id)) {
      activeIds.push(summonedOfficer.id);
      activeParticipants.push(summonedOfficer);
    }
    const greeter = pickPeer(summonedOfficer.id);
    emit(
      makeTurn(
        summonedOfficer,
        `${summonedOfficer.name} joined the meeting. ${summonedOfficer.greeting || 'Happy to jump in — what are we reviewing?'}`,
        {
          reaction: greeter ? { employeeId: greeter.id, emoji: '👋' } : undefined,
          recapNote: `${summonedOfficer.name} joined the call`,
        }
      )
    );
    return { turns, activeParticipants, isA2A: false, summonedOfficer, latencies: { totalMs: Date.now() - tStart } };
  }

  // 2. Direct HR Hire command ("Hire Priya Sharma")
  const directHire = hrEngine.detectDirectHireCommand(prompt);
  if (directHire.isHireCommand) {
    const hired = hrEngine.hireCandidate(directHire.candidateId || directHire.candidateName);
    const hrOfficer = getOfficer('emp-hr-01') || roster[0];
    const cfoOfficer = getOfficer('emp-cfo-01');
    const hiringDocket: HrDocketPayload = hrEngine.generateDocket(hired.requisition!);
    const financeDocket: FinanceDocketPayload = financeEngine.generateDocket(
      `Payroll updated for ${hired.employee!.name} (${hired.candidate!.salaryExpectation}/yr).`
    );

    emit(
      makeTurn(
        hrOfficer,
        `Offer finalized! ${hired.employee!.name} is now onboarded into ${hired.employee!.dept} and live in the org chart.`,
        {
          hiringDocket,
          newEmployee: hired.employee,
          raisedHands: cfoOfficer ? [cfoOfficer.id] : undefined,
          reaction: { employeeId: hrOfficer.id, emoji: '🎉' },
          recapNote: `Hired ${hired.employee!.name} (${hired.employee!.role})`,
        }
      )
    );
    if (cfoOfficer) {
      isA2A = true;
      emit(
        makeTurn(
          cfoOfficer,
          `Confirmed — payroll updated. New burn rate is ${financeDocket.formattedBurnRate} with ${financeDocket.runwayMonths} months of runway.`,
          {
            isA2A: true,
            addressedTo: hrOfficer.id,
            financeDocket,
            reaction: { employeeId: hrOfficer.id, emoji: '👏' },
            recapNote: `Payroll updated: ${financeDocket.formattedBurnRate} burn (${financeDocket.runwayMonths} mo runway)`,
          }
        )
      );
      decisionSummary = {
        topic: `Onboarding ${hired.employee!.name}`,
        status: 'RESOLVED',
        agreedOutcome: `${hired.employee!.name} hired as ${hired.employee!.role}; org chart & treasury runway updated.`,
        signOffs: [hrOfficer, cfoOfficer].map(o => ({
          officerId: o.id,
          officerName: o.name,
          officerRole: o.role,
          color: o.accentColor,
          thumb: o.thumb,
        })),
        suggestedNextAction: 'Upload a real photo for them right on their video tile or in Org Studio.',
      };
    }
    return { turns, activeParticipants, isA2A, decisionSummary, latencies: { totalMs: Date.now() - tStart } };
  }

  // 3. New HR Requisition ("Marcus, hire a Full Stack Developer with 4 years experience")
  const hireReq = hrEngine.detectHiringRequest(prompt);
  if (hireReq.isHiringRequest) {
    const req = hrEngine.createRequisitionAndScreen({
      roleTitle: hireReq.roleTitle,
      minExperienceYears: hireReq.experienceYears,
    });
    const hrOfficer = getOfficer('emp-hr-01') || roster[0];
    const hiringDocket = hrEngine.generateDocket(req);
    const top = req.candidates[0];
    const peer = pickPeer(hrOfficer.id);
    emit(
      makeTurn(
        hrOfficer,
        `Opened requisition ${req.reqId} for ${req.roleTitle} and shortlisted ${req.candidates.length} candidates. Top match is ${top.name} (${top.matchScore}%).`,
        {
          hiringDocket,
          reaction: peer ? { employeeId: peer.id, emoji: '👍' } : undefined,
          recapNote: `Shortlist ready for ${req.roleTitle} (${req.reqId})`,
        }
      )
    );
    return { turns, activeParticipants, isA2A: false, latencies: { totalMs: Date.now() - tStart } };
  }

  // 4. CapEx Approval command ("Sarah, approve CAPEX-2026-08")
  const capexCmd = financeEngine.detectCapExApprovalRequest(prompt);
  if (capexCmd.isApprovalCommand) {
    const res = financeEngine.approveCapEx(capexCmd.capexId);
    const cfo = getOfficer('emp-cfo-01') || roster[0];
    const financeDocket = financeEngine.generateDocket(res.message);
    const peer = pickPeer(cfo.id);
    emit(
      makeTurn(cfo, res.message, {
        financeDocket,
        reaction: peer ? { employeeId: peer.id, emoji: '🎉' } : undefined,
        recapNote: res.message,
      })
    );
    return { turns, activeParticipants, isA2A: false, latencies: { totalMs: Date.now() - tStart } };
  }

  // 4b. Wrap-up / Action items request ("wrap up", "action items", "recap")
  if (/\b(wrap\s*up|action\s+items|summarize\s+(?:the\s+)?meeting|meeting\s+recap|next\s+steps)\b/i.test(prompt)) {
    isA2A = true;
    const speakers = activeParticipants.slice(0, 3);
    for (let i = 0; i < speakers.length; i++) {
      const o = speakers[i];
      const nextHand = i + 1 < speakers.length ? [speakers[i + 1].id] : undefined;
      const line =
        o.id === 'emp-cfo-01'
          ? `I'll lock in the Q4 forecast and keep runway tracking updated (${financeEngine.generateDocket().runwayMonths} months left).`
          : o.id === 'emp-hr-01'
          ? `I'll follow up on open requisitions and send onboarding checklists to new hires.`
          : o.id === 'emp-arch-01'
          ? `I'll keep monitoring cluster health and finalize the latency rollout checklist.`
          : `I'll coordinate next steps with the team and share the recap right after this call.`;
      emit(
        makeTurn(o, line, {
          isA2A: i > 0,
          addressedTo: i > 0 ? speakers[i - 1].id : undefined,
          raisedHands: nextHand,
          reaction: i > 0 ? { employeeId: speakers[i - 1].id, emoji: '👍' } : undefined,
          recapNote: `${o.name}: ${line}`,
        })
      );
    }
    decisionSummary = {
      topic: 'Meeting Wrap-Up & Owners',
      status: 'ALIGNED',
      agreedOutcome: `${speakers.map(s => s.name.split(' ')[0]).join(', ')} confirmed their action items for this sprint.`,
      signOffs: speakers.map(o => ({
        officerId: o.id,
        officerName: o.name,
        officerRole: o.role,
        color: o.accentColor,
        thumb: o.thumb,
      })),
    };
    return { turns, activeParticipants, isA2A, decisionSummary, latencies: { totalMs: Date.now() - tStart } };
  }

  // 5. Multi-agent debate / alignment ("both", "@all", "Sarah and Alex discuss...")
  const debate = detectMultiAgentDebate(prompt, activeIds);
  if (debate.isDebate && debate.participants.length >= 2) {
    isA2A = true;
    const participants = debate.participants.slice(0, 3);
    let previousText = '';
    let previousName = '';
    for (let i = 0; i < participants.length; i++) {
      const officer = participants[i];
      let turnText = '';
      let turnTrace: HuddleTurnItem['agentTrace'];
      let financeDocket: FinanceDocketPayload | undefined;
      let systemsDocket: SystemsDocketPayload | undefined;

      if (isLlmConfigured()) {
        const turnPrompt =
          i > 0
            ? `[Live meeting discussion on: "${prompt}"]\n${previousName} just said: "${previousText}"\nRespond briefly as yourself (${officer.name}) in 1-2 spoken sentences building on ${previousName}'s point. Only use tools if actually needed right now.`
            : `[Live meeting question to the team: "${prompt}"]\nGive your concise 1-2 sentence perspective strictly as yourself (${officer.name}). Only use tools if actually needed right now.`;
        const loopOut = await runAgentLoop({
          employee: officer,
          prompt: turnPrompt,
          history: opts.history || [],
          mapping: opts.mapping,
          roomId: opts.roomId,
          activeParticipantIds: activeIds,
          maxSteps: 2,
          depth: 1,
          provider: opts.provider,
          model: opts.model,
          apiKey: opts.apiKey,
        });
        if (loopOut.usedAgentLoop) {
          turnText = loopOut.text;
          turnTrace = loopOut.trace;
          financeDocket = loopOut.financeDocket;
          systemsDocket = loopOut.systemsDocket;
        }
      }

      if (!turnText) {
        const out = await runAutonomousAgent({
          employee: officer,
          prompt,
          history: opts.history || [],
          peerContext: i > 0 ? previousText : undefined,
          roomId: opts.roomId,
          provider: opts.provider,
          model: opts.model,
          apiKey: opts.apiKey,
        });
        turnText = out.text;
        turnTrace = out.trace;
        financeDocket = out.financeDocket;
        systemsDocket = out.systemsDocket;
      }

      previousText = turnText;
      previousName = officer.name.split(' ')[0];
      emit(
        makeTurn(officer, turnText, {
          isA2A: i > 0,
          addressedTo: i > 0 ? participants[i - 1].id : undefined,
          raisedHands: i + 1 < participants.length ? [participants[i + 1].id] : undefined,
          reaction: i > 0 ? { employeeId: participants[i - 1].id, emoji: i === participants.length - 1 ? '👏' : '👍' } : undefined,
          recapNote: `${officer.name.split(' ')[0]}: ${turnText.slice(0, 96)}${turnText.length > 96 ? '…' : ''}`,
          agentTrace: turnTrace,
          financeDocket,
          systemsDocket,
        })
      );
    }
    decisionSummary = {
      topic: prompt.length > 80 ? `${prompt.slice(0, 77)}...` : prompt,
      status: 'ALIGNED',
      agreedOutcome: `${participants.map(p => p.name.split(' ')[0]).join(' & ')} aligned on next steps based on live tool & KB evidence.`,
      signOffs: participants.map(o => ({
        officerId: o.id,
        officerName: o.name,
        officerRole: o.role,
        color: o.accentColor,
        thumb: o.thumb,
      })),
    };
    return { turns, activeParticipants, isA2A, decisionSummary, latencies: { totalMs: Date.now() - tStart } };
  }

  // 6. Single-speaker routing (direct address → domain routing → last active speaker → first participant)
  const addressed = detectDirectAddress(prompt, opts.mapping);
  const target =
    (addressed.isAddressed && addressed.targetOfficer) ||
    resolveDomainOfficer(prompt, activeIds) ||
    resolveLastSpeaker() ||
    activeParticipants[0] ||
    roster[0];

  const out = await runAutonomousAgent({
    employee: target,
    prompt: addressed.cleanedPrompt || prompt,
    history: opts.history || [],
    roomId: opts.roomId,
    provider: opts.provider,
    model: opts.model,
    apiKey: opts.apiKey,
  });

  const peer = pickPeer(target.id);
  emit(
    makeTurn(target, out.text, {
      reaction: peer ? { employeeId: peer.id, emoji: '👍' } : undefined,
      agentTrace: out.trace,
      financeDocket: out.financeDocket,
      systemsDocket: out.systemsDocket,
      recapNote: out.financeDocket
        ? `Treasury: ${out.financeDocket.formattedCashBalance} cash · ${out.financeDocket.runwayMonths} mo runway`
        : out.systemsDocket
        ? `Cluster ${out.systemsDocket.clusterStatus}: ${out.systemsDocket.usedMemoryPct}% RAM used`
        : undefined,
    })
  );
  return { turns, activeParticipants, isA2A: false, latencies: { totalMs: Date.now() - tStart } };
}
