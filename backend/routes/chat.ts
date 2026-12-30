import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { guardrail, MaskResult } from '../guardrails/index.js';
import { generateCompletion } from '../llm/provider.js';
import { cleanSentenceBoundaries } from '../llm/text_cleanup.js';
import { memoryManager } from '../memory/memory_manager.js';
import { executeDelegation } from '../agents/delegation.js';
import { executeHuddleTurn } from '../agents/huddle.js';
import { detectDelegation } from '../agents/intent_router.js';
import { buildSystemPrompt, getAllowedNames, getOfficer, getRoster } from '../agents/personas.js';
import { financeEngine } from '../agents/engines/finance_engine.js';
import { hrEngine } from '../agents/engines/hr_engine.js';
import { systemsEngine } from '../agents/engines/systems_engine.js';
import { cleanWisprText, synthesizeSpeech } from '../voice/voice_client.js';
import { ChatMessage } from '../types/domain.js';

export const chatRouter = Router();

/**
 * Mask the current user prompt AND recent chat history in ONE unified guardrail pass
 * so raw PII in `history` NEVER reaches the LLM and tokens stay consistent without
 * cross-message collisions (e.g. alice@a.com -> <EMAIL_1>, bob@b.com -> <EMAIL_2>).
 */
async function maskConversation(
  currentText: string,
  rawHistory: unknown
): Promise<{ maskedText: string; maskedHistory: ChatMessage[]; masked: MaskResult }> {
  const cleanHistory: ChatMessage[] = Array.isArray(rawHistory)
    ? (rawHistory as ChatMessage[])
        .slice(-8)
        .filter(m => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'system') && typeof m.content === 'string')
        .map(m => ({ role: m.role, content: m.content }))
    : [];

  if (cleanHistory.length === 0) {
    const masked = await guardrail.mask(currentText);
    return { maskedText: masked.maskedText, maskedHistory: [], masked };
  }

  const sep = `SGSEP${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const combined = [...cleanHistory.map(m => m.content), currentText].join(`\n${sep}\n`);
  const masked = await guardrail.mask(combined);
  const parts = masked.maskedText.split(new RegExp(`\\s*${sep}\\s*`));

  if (parts.length === cleanHistory.length + 1) {
    return {
      maskedText: parts[parts.length - 1].trim(),
      maskedHistory: cleanHistory.map((m, i) => ({ role: m.role, content: parts[i].trim() })),
      masked,
    };
  }

  // Fallback if an external Studio modified whitespace around the delimiter: mask each turn individually with unique prefixes
  const mergedMapping: Record<string, string> = {};
  const mergedEntities: Array<{ type: string; token: string }> = [];
  const maskedHistory: ChatMessage[] = [];
  for (let i = 0; i < cleanHistory.length; i++) {
    const hm = await guardrail.mask(cleanHistory[i].content);
    let content = hm.maskedText;
    for (const [tok, orig] of Object.entries(hm.mapping)) {
      const inner = tok.replace(/^[<\[{(]+|[>\]})]+$/g, '');
      const scopedTok = `<H${i}_${inner}>`;
      content = content.split(tok).join(scopedTok);
      mergedMapping[scopedTok] = orig;
    }
    mergedEntities.push(...hm.entities);
    maskedHistory.push({ role: cleanHistory[i].role, content });
  }
  const cur = await guardrail.mask(currentText);
  Object.assign(mergedMapping, cur.mapping);
  mergedEntities.push(...cur.entities);
  return {
    maskedText: cur.maskedText,
    maskedHistory,
    masked: { ...cur, mapping: mergedMapping, entities: mergedEntities },
  };
}

async function handleChat(req: Request, res: Response) {
  const tStart = Date.now();
  const {
    text = '',
    history = [],
    model,
    provider,
    apiKey,
    openrouterApiKey,
    employeeId,
    isHuddleMode = false,
    sessionParticipants = [],
    targetOfficerId,
    withTts = false,
  } = req.body || {};

  const rawText = String(text || '').trim();
  if (!rawText) {
    return res.status(400).json({ success: false, error: 'Field "text" is required.' });
  }

  const cleanedText = cleanWisprText(rawText);
  let maskedPrompt: string;
  let maskedHistory: ChatMessage[];
  let masked: MaskResult;
  try {
    const out = await maskConversation(cleanedText, history);
    maskedPrompt = out.maskedText;
    maskedHistory = out.maskedHistory;
    masked = out.masked;
  } catch (err: any) {
    return res.status(err?.statusCode || 503).json({
      success: false,
      error: err?.message || 'PII Guardrail unavailable; LLM call blocked.',
    });
  }
  const key = apiKey || openrouterApiKey || undefined;
  const resolvedProvider = provider === 'openrouter' || provider === 'local' ? provider : undefined;

  try {
    // Mode 1: Multi-agent Huddle Room
    if (isHuddleMode) {
      const result = await executeHuddleTurn({
        prompt: maskedPrompt,
        activeParticipantIds: Array.isArray(sessionParticipants) ? sessionParticipants : [],
        defaultSpeakerId: targetOfficerId || employeeId,
        history: maskedHistory,
        mapping: masked.mapping,
        roomId: req.body?.roomId,
        provider: resolvedProvider,
        model,
        apiKey: key,
      });

      // Unmask PII tokens and optionally synthesize speech for each turn
      for (const turn of result.turns) {
        turn.text = await guardrail.unmask(turn.text, masked.mapping);
        if (withTts) {
          const officer = getOfficer(turn.speakerId);
          const tts = await synthesizeSpeech({
            text: turn.text,
            voice: turn.voice,
            gender: officer?.gender || 'male',
            speed: officer?.voiceRate ?? 1.0,
          });
          if (tts) turn.audioDataUri = tts.audioDataUri;
        }
      }

      return res.json({
        success: true,
        mode: 'huddle',
        userOriginal: rawText,
        userMasked: masked.maskedText,
        piiDetectedCount: masked.entities.length,
        guardrailProvider: masked.provider,
        maskedEntities: masked.entities.map(e => e.type),
        interceptionCounts: masked.interceptionCounts || {},
        turns: result.turns,
        activeParticipants: result.activeParticipants,
        isA2A: result.isA2A,
        decisionSummary: result.decisionSummary,
        summonedOfficer: result.summonedOfficer,
        aiResponse: result.turns.map(t => t.text).join(' '),
        latencies: { totalMs: Date.now() - tStart },
      });
    }

    // Mode 2: Single-agent / Org Studio chat (with autonomous A2A delegation!)
    const roster = getRoster();
    const officer = getOfficer(employeeId || targetOfficerId) || roster[0];

    const delegation = detectDelegation(masked.maskedText, officer.id, masked.mapping);
    if (delegation.isDelegated && delegation.targetOfficer) {
      const delRes = await executeDelegation({
        sourceOfficerId: officer.id,
        targetOfficerId: delegation.targetOfficer.id,
        inquiry: delegation.inquiry || masked.maskedText,
        userText: masked.maskedText,
        provider: resolvedProvider,
        model,
        apiKey: key,
      });

      const finalText = await guardrail.unmask(delRes.synthesizedBriefing, masked.mapping);
      const tts = withTts
        ? await synthesizeSpeech({
            text: finalText,
            voice: officer.voice,
            gender: officer.gender,
            speed: officer.voiceRate,
          })
        : null;

      return res.json({
        success: true,
        mode: 'delegation',
        officer,
        userOriginal: rawText,
        userMasked: masked.maskedText,
        piiDetectedCount: masked.entities.length,
        guardrailProvider: masked.provider,
        maskedEntities: masked.entities.map(e => e.type),
        interceptionCounts: masked.interceptionCounts || {},
        aiResponse: finalText,
        audioDataUri: tts?.audioDataUri,
        delegation: delRes,
        latencies: { totalMs: Date.now() - tStart },
      });
    }

    // Direct departmental engine shortcuts in 1:1 chat too
    if (officer.id === 'emp-hr-01' && hrEngine.detectDirectHireCommand(rawText).isHireCommand) {
      const cmd = hrEngine.detectDirectHireCommand(rawText);
      const hired = hrEngine.hireCandidate(cmd.candidateId || cmd.candidateName);
      return res.json({
        success: true,
        mode: 'hr_hire',
        officer,
        aiResponse: `Offer accepted! ${hired.employee!.name} is now onboarded into ${hired.employee!.dept} and live on the org chart.`,
        hiringDocket: hrEngine.generateDocket(hired.requisition!),
        newEmployee: hired.employee,
        latencies: { totalMs: Date.now() - tStart },
      });
    }

    if (officer.id === 'emp-hr-01' && hrEngine.detectHiringRequest(rawText).isHiringRequest) {
      const reqInfo = hrEngine.detectHiringRequest(rawText);
      const reqDoc = hrEngine.createRequisitionAndScreen({
        roleTitle: reqInfo.roleTitle,
        minExperienceYears: reqInfo.experienceYears,
      });
      return res.json({
        success: true,
        mode: 'hr_requisition',
        officer,
        aiResponse: `Opened requisition ${reqDoc.reqId} for ${reqDoc.roleTitle} and shortlisted ${reqDoc.candidates.length} candidates.`,
        hiringDocket: hrEngine.generateDocket(reqDoc),
        latencies: { totalMs: Date.now() - tStart },
      });
    }

    if (officer.id === 'emp-cfo-01' && financeEngine.detectCapExApprovalRequest(rawText).isApprovalCommand) {
      const cmd = financeEngine.detectCapExApprovalRequest(rawText);
      const approval = financeEngine.approveCapEx(cmd.capexId);
      return res.json({
        success: true,
        mode: 'finance_capex',
        officer,
        aiResponse: approval.message,
        financeDocket: financeEngine.generateDocket(approval.message),
        latencies: { totalMs: Date.now() - tStart },
      });
    }

    // Standard single-agent inference with encrypted memory recall
    let memoriesBlock = '';
    const recalled = await memoryManager
      .recallMemories({
        query: masked.maskedText,
        employeeId: officer.id,
        teamId: officer.deptId,
        topK: 3,
      })
      .catch(() => []);
    if (recalled.length > 0) {
      const memMasked = await guardrail.mask(
        recalled.map(m => `• [${m.memory.scope.toUpperCase()}] ${m.memory.content}`).join('\n')
      );
      memoriesBlock = '[RECALLED MEMORIES]:\n' + memMasked.maskedText;
    }

    const llmRes = await generateCompletion({
      messages: [
        {
          role: 'system',
          content: buildSystemPrompt(
            officer,
            memoriesBlock,
            'Answer naturally, concisely, and accurately in 1 to 3 spoken sentences. Do not use markdown bullets.'
          ),
        },
        ...maskedHistory.slice(-6),
        { role: 'user', content: maskedPrompt },
      ],
      provider: resolvedProvider,
      model,
      apiKey: key,
      maxTokens: 180,
      temperature: 0.5,
      allowedNames: getAllowedNames(),
    });

    const rawReply =
      llmRes.text && llmRes.text.length > 4
        ? llmRes.text
        : officer.id === 'emp-cfo-01'
        ? (() => {
            const f = financeEngine.generateDocket();
            return `Our current cash balance is ${f.formattedCashBalance}, monthly burn is ${f.formattedBurnRate}, and runway stands at ${f.runwayMonths} months.`;
          })()
        : officer.id === 'emp-arch-01'
        ? (() => {
            const s = systemsEngine.generateDocket();
            return `Cluster status is ${s.clusterStatus} on ${s.nodeHostname} (${s.cpuCores} cores, ${s.usedMemoryPct}% RAM used).`;
          })()
        : `${officer.greeting} I received your message: "${cleanedText}". (Configure OPENAI_API_KEY or OPENROUTER_API_KEY in .env for full LLM responses.)`;

    const aiResponse = cleanSentenceBoundaries(await guardrail.unmask(rawReply, masked.mapping));

    // Store episodic interaction memory asynchronously
    memoryManager
      .storeMemory({
        text: `User asked ${officer.name}: "${masked.maskedText}". Reply: "${aiResponse.slice(0, 200)}"`,
        employeeId: officer.id,
        teamId: officer.deptId,
        scope: 'private',
        memoryType: 'episodic',
        importance: 0.55,
      })
      .catch(() => {});

    const tts = withTts
      ? await synthesizeSpeech({
          text: aiResponse,
          voice: officer.voice,
          gender: officer.gender,
          speed: officer.voiceRate,
        })
      : null;

    return res.json({
      success: true,
      mode: 'single',
      officer,
      userOriginal: rawText,
      userMasked: masked.maskedText,
      piiDetectedCount: masked.entities.length,
      vaultMapping: masked.mapping,
      recalledMemories: recalled.map(r => ({
        scope: r.memory.scope,
        content: r.memory.content,
        score: r.effectiveScore,
      })),
      aiResponse,
      modelUsed: llmRes.model,
      providerUsed: llmRes.provider,
      audioDataUri: tts?.audioDataUri,
      financeDocket:
        officer.id === 'emp-cfo-01' && financeEngine.detectTreasuryRequest(rawText)
          ? financeEngine.generateDocket()
          : undefined,
      systemsDocket:
        officer.id === 'emp-arch-01' && systemsEngine.detectSystemsRequest(rawText)
          ? systemsEngine.generateDocket()
          : undefined,
      latencies: { llmMs: llmRes.latencyMs, totalMs: Date.now() - tStart },
    });
  } catch (err: any) {
    console.error('❌ [Chat] Error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
}

chatRouter.post('/chat', handleChat);
chatRouter.post('/speech/chat', handleChat);

/**
 * Server-Sent Events streaming endpoint for live MS Teams-style meeting turns.
 * Streams each speaker's turn as soon as it completes, plus decision summary & completion.
 */
chatRouter.post('/chat/stream', async (req: Request, res: Response) => {
  const {
    text = '',
    history = [],
    model,
    provider,
    apiKey,
    openrouterApiKey,
    employeeId,
    sessionParticipants = [],
    targetOfficerId,
    roomId,
    withTts = false,
  } = req.body || {};

  const rawText = String(text || '').trim();
  if (!rawText) {
    return res.status(400).json({ success: false, error: 'Field "text" is required.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const cleaned = cleanWisprText(rawText);
    const { maskedText: maskedPrompt, maskedHistory, masked } = await maskConversation(cleaned, history);
    sendEvent('meta', {
      userOriginal: rawText,
      piiDetectedCount: masked.entities.length,
      guardrailProvider: masked.provider,
      maskedEntities: masked.entities.map(e => e.type),
      interceptionCounts: masked.interceptionCounts || {},
      roomId: roomId || null,
    });

    const key = apiKey || openrouterApiKey || undefined;
    const resolvedProvider = provider === 'openrouter' || provider === 'local' ? provider : undefined;

    let emitChain = Promise.resolve();

    const unmaskTurnPayload = async (turn: any) => {
      turn.text = await guardrail.unmask(turn.text, masked.mapping);
      if (turn.recapNote) turn.recapNote = await guardrail.unmask(turn.recapNote, masked.mapping);
      if (turn.commitmentTask?.recipient) {
        turn.commitmentTask.recipient = await guardrail.unmask(turn.commitmentTask.recipient, masked.mapping);
      }
      if (turn.emailDraft) {
        turn.emailDraft.toEmail = await guardrail.unmask(turn.emailDraft.toEmail, masked.mapping);
        turn.emailDraft.subject = await guardrail.unmask(turn.emailDraft.subject, masked.mapping);
        turn.emailDraft.bodyText = await guardrail.unmask(turn.emailDraft.bodyText, masked.mapping);
      }
      if (turn.reportArtifact?.summary) {
        turn.reportArtifact.summary = await guardrail.unmask(turn.reportArtifact.summary, masked.mapping);
      }
    };

    const emitTurn = async (turn: any) => {
      await unmaskTurnPayload(turn);
      if (withTts) {
        const officer = getOfficer(turn.speakerId);
        const tts = await synthesizeSpeech({
          text: turn.text,
          voice: turn.voice,
          gender: officer?.gender || 'male',
          speed: officer?.voiceRate ?? 1.0,
        });
        if (tts) turn.audioDataUri = tts.audioDataUri;
      }
      sendEvent('turn', turn);
    };

    const result = await executeHuddleTurn({
      prompt: maskedPrompt,
      activeParticipantIds: Array.isArray(sessionParticipants) ? sessionParticipants : [],
      defaultSpeakerId: targetOfficerId || employeeId,
      history: maskedHistory,
      mapping: masked.mapping,
      roomId: roomId || undefined,
      provider: resolvedProvider,
      model,
      apiKey: key,
      onTurn: (turn) => {
        emitChain = emitChain.then(() => emitTurn(turn));
      },
    });

    if (result.summonedOfficer) {
      sendEvent('summoned', { officer: result.summonedOfficer });
    }

    await emitChain;

    if (result.decisionSummary) {
      sendEvent('decision', result.decisionSummary);
    }

    sendEvent('done', {
      isA2A: result.isA2A,
      latencies: result.latencies,
      turnCount: result.turns.length,
    });
  } catch (err: any) {
    if (err?.statusCode === 503) {
      sendEvent('error', { message: err.message || 'PII Guardrail unavailable; LLM call blocked.' });
    } else {
      sendEvent('error', { message: err.message || 'Streaming error' });
    }
  } finally {
    res.end();
  }
});
