import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Use an isolated temporary SQLite DB for verification so dev data stays clean
const tmpDb = path.join(os.tmpdir(), `virtualdesk-verify-${Date.now()}.sqlite`);
process.env.SQLITE_DB_PATH = tmpDb;
process.env.ENABLE_EMBEDDINGS = 'false';
process.env.ENABLE_LOCAL_SLM = 'false';
process.env.GUARDRAIL_MODE = 'local';

async function main() {
  const { db, runSeed, employeeRepo } = await import('../db/index.js');
  const { memoryManager } = await import('../memory/memory_manager.js');
  const { guardrail } = await import('../guardrails/index.js');
  const {
    detectDirectAddress,
    resolveDomainOfficer,
    detectMeetingSummon,
    detectMultiAgentDebate,
    detectDelegation,
  } = await import('../agents/intent_router.js');
  const { executeDelegation } = await import('../agents/delegation.js');
  const { executeHuddleTurn } = await import('../agents/huddle.js');
  const { hrEngine } = await import('../agents/engines/hr_engine.js');
  const { financeEngine } = await import('../agents/engines/finance_engine.js');
  const { systemsEngine } = await import('../agents/engines/systems_engine.js');
  const { enforceEnglishKokoroVoice, isEnglishKokoroVoice } = await import('../voice/kokoro_guard.js');

  console.log('1. Initializing SQLite + canonical seed...');
  const status = await db.initialize();
  assert.strictEqual(status.connected, true);
  runSeed();
  assert.strictEqual(employeeRepo.count(), 7, 'Expected 7 canonical seeded employees');
  const hierarchy = employeeRepo.getHierarchy('emp-ceo-01');
  assert.ok(hierarchy.length >= 6, 'Recursive org tree should return hierarchy');
  console.log('   OK: 7 employees seeded, hierarchy depth verified.');

  console.log('2. Testing Kokoro English voice guard...');
  assert.strictEqual(isEnglishKokoroVoice('af_bella'), true);
  assert.strictEqual(isEnglishKokoroVoice('im_nicola'), false);
  assert.strictEqual(isEnglishKokoroVoice('if_sara'), false);
  assert.strictEqual(enforceEnglishKokoroVoice('im_nicola', 'male'), 'am_michael');
  assert.strictEqual(enforceEnglishKokoroVoice('if_sara', 'female'), 'af_bella');
  console.log('   OK: Non-English voice IDs rejected and mapped cleanly.');

  console.log('3. Testing local guardrail mask & bracket-agnostic unmask...');
  const masked = await guardrail.mask('Email alice@acme.com and call 415-555-0199 with SSN 123-45-6789');
  assert.ok(!masked.maskedText.includes('alice@acme.com'));
  assert.ok(!masked.maskedText.includes('123-45-6789'));
  const altered = masked.maskedText.replace('<EMAIL_1>', '[EMAIL_1]').replace('<SSN_1>', '{SSN_1}');
  const unmasked = await guardrail.unmask(altered, masked.mapping);
  assert.ok(unmasked.includes('alice@acme.com') && unmasked.includes('123-45-6789'));
  console.log(`   OK: Masked ${masked.entities.length} entities and unmasked bracket-agnostically.`);

  console.log('4. Testing AES-256-GCM encrypted memory store & recall...');
  await memoryManager.initialize();
  await memoryManager.storeMemory({
    text: 'Quarterly edge cluster latency target is strictly under 12 milliseconds.',
    employeeId: 'emp-arch-01',
    teamId: 'infrastructure',
    scope: 'team',
    memoryType: 'semantic',
    importance: 0.9,
  });
  const recalled = await memoryManager.recallMemories({
    query: 'edge cluster latency target milliseconds',
    employeeId: 'emp-arch-01',
    teamId: 'infrastructure',
    topK: 3,
    minScore: 0.1,
  });
  assert.ok(recalled.length >= 1, 'Expected at least 1 recalled memory');
  assert.ok(recalled[0].memory.content.includes('12 milliseconds'));
  console.log(`   OK: Stored & decrypted memory (score: ${recalled[0].effectiveScore}).`);

  console.log('5. Testing intent router...');
  assert.strictEqual(detectDirectAddress('Hey Sarah, what is our runway?').targetOfficer?.id, 'emp-cfo-01');
  assert.strictEqual(resolveDomainOfficer('What is the salary band?', ['emp-cfo-01', 'emp-hr-01'])?.id, 'emp-hr-01');
  assert.strictEqual(detectMeetingSummon('Invite David Vance to the meeting').targetOfficer?.id, 'emp-ceo-01');
  assert.strictEqual(detectMultiAgentDebate('Both Sarah and Alex, discuss GPU CapEx', ['emp-cfo-01', 'emp-arch-01']).isDebate, true);
  assert.strictEqual(detectDelegation('Ask Sarah about our runway', 'emp-vishal-01').targetOfficer?.id, 'emp-cfo-01');
  console.log('   OK: All 5 routing detectors passed.');

  console.log('6. Testing 2-stage A2A delegation...');
  const del = await executeDelegation({
    sourceOfficerId: 'emp-vishal-01',
    targetOfficerId: 'emp-cfo-01',
    inquiry: 'our current cash balance and runway',
    userText: 'Ask Sarah about our current cash balance and runway',
  });
  assert.strictEqual(del.relayTrace.length, 2);
  assert.ok(/4\.2|runway|cash/i.test(del.targetOfficerReply), `Unexpected CFO reply: ${del.targetOfficerReply}`);
  assert.strictEqual(del.memoriesSyncedCount, 2);
  console.log('   OK: Dispatch -> CFO reply ($4.20M) -> Briefing -> Memory sync.');

  console.log('7. Testing HR -> Org -> Finance integration...');
  const baseFin = financeEngine.generateDocket();
  assert.strictEqual(baseFin.totalCashBalance, 4200000);
  const baseBurn = baseFin.monthlyBurnRate;

  const req = hrEngine.createRequisitionAndScreen({ roleTitle: 'Full Stack Developer', minExperienceYears: 4 });
  assert.ok(req.candidates.length >= 2);
  const hireTurn = await executeHuddleTurn({
    prompt: 'Hire Priya Sharma',
    activeParticipantIds: ['emp-hr-01', 'emp-cfo-01'],
  });
  assert.ok(hireTurn.turns.some(t => t.newEmployee?.name === 'Priya Sharma'));
  assert.strictEqual(employeeRepo.count(), 8, 'Newly hired employee must persist in SQLite');

  const afterHireFin = financeEngine.generateDocket();
  assert.ok(afterHireFin.monthlyBurnRate > baseBurn, 'Hiring must increase monthly burn rate dynamically');
  assert.strictEqual(afterHireFin.newlyHiredImpact?.employeeName, 'Priya Sharma');
  console.log(`   OK: Burn rate updated $${baseBurn}/mo -> $${afterHireFin.monthlyBurnRate}/mo after hiring Priya.`);

  console.log('8. Testing CapEx approval & Systems telemetry...');
  const capex = financeEngine.approveCapEx('CAPEX-2026-08');
  assert.strictEqual(capex.success, true);
  assert.strictEqual(financeEngine.generateDocket().totalCashBalance, 4200000 - 65000);
  const sys = systemsEngine.generateDocket();
  assert.ok(sys.cpuCores >= 1 && sys.totalMemoryMb > 0);
  console.log(`   OK: CapEx approved ($4.135M left), telemetry live on ${sys.nodeHostname}.`);

  console.log('9. Testing scoped KB, Tool RBAC, and Autonomous Agent Runner...');
  const { kbRepo } = await import('../db/repositories/kb_repo.js');
  const { canEmployeeUseTool } = await import('../agents/tools/registry.js');
  const { runAutonomousAgent } = await import('../agents/autonomous_agent.js');
  const { getLocalKokoroStatus } = await import('../voice/kokoro_local.js');

  assert.ok(kbRepo.count() >= 7, 'Expected 7 seeded KB documents');
  const sarah = employeeRepo.getById('emp-cfo-01')!;
  const marcus = employeeRepo.getById('emp-hr-01')!;
  const ceo = employeeRepo.getById('emp-ceo-01')!;

  // RBAC: Sarah CAN read treasury, Marcus CANNOT
  assert.strictEqual(canEmployeeUseTool(sarah, 'treasury.read').allowed, true);
  assert.strictEqual(canEmployeeUseTool(marcus, 'treasury.read').allowed, false);
  // KB Gating: CEO can see executive roadmap, Marcus cannot
  assert.ok(kbRepo.searchForEmployee(ceo, 'board runway apac expansion').docs.some(d => d.id === 'kb-exec-roadmap'));
  assert.ok(!kbRepo.searchForEmployee(marcus, 'board runway apac expansion').docs.some(d => d.id === 'kb-exec-roadmap'));

  const sarahView = await runAutonomousAgent({
    employee: sarah,
    prompt: 'What is our current cash runway and budget?',
  });
  assert.ok(sarahView.trace.toolsUsed.some(t => t.toolId === 'treasury.read' && t.allowed));
  assert.ok(sarahView.trace.kbSources.length >= 1);

  const marcusDenied = await runAutonomousAgent({
    employee: marcus,
    prompt: 'What is our current cash runway and budget?',
  });
  assert.ok(marcusDenied.trace.toolsUsed.some(t => t.toolId === 'treasury.read' && !t.allowed));
  assert.ok(
    /don'?t have access|do not have access|lack access|no access|restricted|permission|unable to access|not authorized|can'?t access|cannot access|cannot view|check with/i.test(marcusDenied.text),
    `Agent must honestly report denied access (got: ${marcusDenied.text})`
  );

  const kStatus = getLocalKokoroStatus();
  assert.strictEqual(kStatus.license, 'Apache-2.0');
  console.log('   OK: KB clearance, Tool RBAC, autonomous traces, and Apache-2.0 Kokoro verified.');

  console.log('10. Testing Commitments, Post-Meeting Trigger, Clarification, Reports & Outbox...');
  const { meetingRepo } = await import('../db/repositories/meeting_repo.js');
  const { automationRepo } = await import('../db/repositories/automation_repo.js');
  const { handleCommitmentMessage, onMeetingEnded } = await import('../agents/commitments.js');
  const { ensureBuiltinMcpServer } = await import('../mcp/mcp_hub.js');
  const { dispatchEmail } = await import('../tools/email_service.js');

  ensureBuiltinMcpServer();
  const room = meetingRepo.createRoom({
    id: 'room_verify_commit',
    roomType: 'conf_call',
    title: 'Verify Post-Meeting Sync',
    agenda: 'Test durable commitments',
    hostId: 'emp-vishal-01',
    participantIds: ['emp-vishal-01', 'emp-cfo-01'],
    activeSpeakerId: null,
    status: 'active',
    minClearanceRequired: 1,
  });

  // 10a. Post-meeting request MUST WAIT (not send immediately!)
  const pm = await handleCommitmentMessage({
    prompt: 'Vishal, email me the summary post meeting',
    roomId: room.id,
    activeParticipantIds: ['emp-vishal-01', 'emp-cfo-01'],
  });
  assert.strictEqual(pm.handled, true);
  assert.strictEqual(pm.task?.status, 'waiting_for_meeting_end');
  assert.strictEqual(pm.email, undefined, 'Must NOT send email before meeting ends!');

  // Add discussion turn after commitment
  meetingRepo.appendTranscript({
    roomId: room.id,
    speakerId: 'emp-cfo-01',
    speakerName: 'Sarah Jenkins',
    turnIndex: 0,
    rawContent: 'Approved $65k GPU upgrade with 27 months runway remaining.',
    redactedContent: 'Approved $65k GPU upgrade with 27 months runway remaining.',
  });

  // 10b. End meeting triggers queued post-meeting commitment with final transcript!
  const fired = await onMeetingEnded(room.id);
  assert.strictEqual(fired.length, 1);
  assert.ok(fired[0].email, 'Expected email draft created on meeting end');
  assert.ok(fired[0].report, 'Expected report generated on meeting end');
  assert.ok(/post-meeting summary|meeting minutes|summary/i.test(fired[0].email!.subject), `Unexpected subject: ${fired[0].email!.subject}`);
  assert.ok(/post-meeting|summary|minutes/i.test(fired[0].email!.bodyText), `Unexpected body: ${fired[0].email!.bodyText}`);
  const delivered = await dispatchEmail(fired[0].email!.id);
  assert.strictEqual(delivered?.status, 'sent');

  // 10c. "tomorrow" WITHOUT time MUST ask for clarification
  const askTomorrow = await handleCommitmentMessage({
    prompt: 'Vishal, email me the report tomorrow',
    roomId: room.id,
    activeParticipantIds: ['emp-vishal-01'],
  });
  assert.strictEqual(askTomorrow.task?.status, 'awaiting_clarification');
  assert.ok(askTomorrow.reply?.toLowerCase().includes('what time'));

  // 10d. User replies simply "9:30 AM" → resolves pending task & schedules it!
  const followUp = await handleCommitmentMessage({
    prompt: '9:30 AM',
    roomId: room.id,
    activeParticipantIds: ['emp-vishal-01'],
  });
  assert.strictEqual(followUp.handled, true);
  assert.strictEqual(followUp.task?.status, 'scheduled');
  assert.ok(followUp.task?.runAt, 'Expected exact runAt timestamp saved');

  // 10e. MCP report generation
  const mcpRpt = await handleCommitmentMessage({
    prompt: 'Vishal, pull details from MCP server and prepare a nice report',
    roomId: room.id,
    activeParticipantIds: ['emp-vishal-01'],
  });
  assert.ok(mcpRpt.report?.sourceTools.some(s => s.includes('mcp-builtin-ops')));
  assert.ok(fs.existsSync(mcpRpt.report!.htmlPath));
  assert.ok(fs.existsSync(mcpRpt.report!.markdownPath));
  assert.ok(automationRepo.listAuditLogs().length >= 3);

  // Clean up test report & outbox files created during verification
  for (const rpt of [fired[0].report, mcpRpt.report]) {
    if (rpt) {
      fs.rmSync(rpt.htmlPath, { force: true });
      fs.rmSync(rpt.markdownPath, { force: true });
    }
  }
  const outboxDir = path.resolve(process.cwd(), 'data/outbox');
  if (fired[0].email) {
    fs.rmSync(path.join(outboxDir, `${fired[0].email.id}.html`), { force: true });
    fs.rmSync(path.join(outboxDir, `${fired[0].email.id}.sent.json`), { force: true });
  }
  console.log('   OK: Post-meeting wait, End Meeting trigger, clarification memory, scheduled task, MCP report, outbox & audit log all verified.');

  console.log('11. Running permanent security regression checks...');
  const { config: appCfg } = await import('../config.js');
  const { extractEmailAddress } = await import('../agents/commitments.js');
  const { StudioGuardrailProvider, GuardrailUnavailableError } = await import('../guardrails/studio_guardrail.js');

  assert.strictEqual(appCfg.host, '127.0.0.1', 'Default HOST must bind to loopback 127.0.0.1');
  assert.strictEqual(extractEmailAddress('send to <EMAIL_1:vX@XXXXI.com>'), null, 'Must ignore Studio preview tokens');
  assert.strictEqual(extractEmailAddress('send to vX@XXXXI.com'), null, 'Must ignore masked preview hints');
  assert.strictEqual(extractEmailAddress('send to priya@acme.com'), 'priya@acme.com');

  // Verify unified multi-turn masking produces non-colliding tokens across turns
  const sep = 'SGVERIFYSEP99';
  const mt = await guardrail.mask(`Email alice@alpha.com\n${sep}\nCC bob@beta.com`);
  const mtParts = mt.maskedText.split(sep);
  assert.ok(!mtParts[0].includes('alice@alpha.com') && !mtParts[1].includes('bob@beta.com'), 'History & prompt must both mask');
  assert.notStrictEqual(
    mtParts[0].match(/<EMAIL_[^>]+>/)?.[0],
    mtParts[1].match(/<EMAIL_[^>]+>/)?.[0],
    'Cross-turn email tokens must not collide'
  );

  // Verify STUDIO_FAIL_CLOSED blocks LLM calls instead of silent fallback
  const prevFailClosed = appCfg.studioFailClosed;
  appCfg.studioFailClosed = true;
  const deadStudio = new StudioGuardrailProvider('http://127.0.0.1:1', 'dummy', 300);
  await assert.rejects(() => deadStudio.mask('alice@alpha.com'), GuardrailUnavailableError);
  appCfg.studioFailClosed = prevFailClosed;

  // Verify static security invariants
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'backend/index.ts'), 'utf8');
  assert.ok(!/app\.use\(\s*express\.urlencoded/.test(serverSrc), 'express.urlencoded middleware must stay removed');
  assert.ok(serverSrc.includes('sec-fetch-site'), 'CSRF Origin/Fetch-Metadata check must be present');

  const builderSrc = fs.readFileSync(path.resolve(process.cwd(), 'frontend/public/builder.html'), 'utf8');
  assert.ok(!builderSrc.includes('127.0.0.1:8080'), 'builder.html must not hardcode port 8080');
  assert.ok(!builderSrc.includes('${emp.thumb ||'), 'builder.html call chips must escape emp.thumb');

  const indexSrc = fs.readFileSync(path.resolve(process.cwd(), 'frontend/public/index.html'), 'utf8');
  assert.ok(!/onclick="[^"]*'\$\{esc\(/.test(indexSrc), 'index.html must not interpolate esc() into inline JS strings');
  assert.ok(indexSrc.includes('function safePhotoUrl('), 'index.html must define safePhotoUrl');

  // Verify expanded local PII patterns (AWS, PAN, Aadhaar, Indian phone, Amex, password)
  const { LocalGuardrailProvider } = await import('../guardrails/local_guardrail.js');
  const localG = new LocalGuardrailProvider();
  const rich = await localG.mask('AWS AKIAIOSFODNN7EXAMPLE PAN ABCDE1234F Aadhaar 2345 6789 0123 Phone +91-9876543210 Amex 378282246310005 password=SuperSecret123');
  assert.ok(!rich.maskedText.includes('AKIAIOSFODNN7EXAMPLE'), 'Must mask AWS key');
  assert.ok(!rich.maskedText.includes('ABCDE1234F'), 'Must mask PAN');
  assert.ok(!rich.maskedText.includes('2345 6789 0123'), 'Must mask Aadhaar');
  assert.ok(!rich.maskedText.includes('9876543210'), 'Must mask Indian phone');
  assert.ok(!rich.maskedText.includes('378282246310005'), 'Must mask Amex card');
  assert.ok(!rich.maskedText.includes('SuperSecret123'), 'Must mask password');

  // Verify "in 5 days" scheduling & non-hire question safety
  const { parseTiming } = await import('../agents/commitments.js');
  const in5Days = parseTiming('send me the report in 5 days');
  assert.strictEqual(in5Days.triggerType, 'scheduled', '"in 5 days" must schedule instead of running immediately');
  assert.strictEqual(hrEngine.detectDirectHireCommand('Can Priya take the minutes?').isHireCommand, false, 'Must not accidentally hire Priya on a question');
  assert.strictEqual(hrEngine.detectDirectHireCommand('Hire Priya Sharma').isHireCommand, true);

  console.log('   OK: Loopback bind, multi-turn masking, fail-closed Studio, CSRF, port, XSS, expanded PII, days scheduling, and hire guard all passed.');

  await db.close();
  fs.rmSync(tmpDb, { force: true });
  fs.rmSync(`${tmpDb}-wal`, { force: true });
  fs.rmSync(`${tmpDb}-shm`, { force: true });
  console.log('\nALL STAFFGRID VERIFICATION CHECKS PASSED!');
}

main().catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
