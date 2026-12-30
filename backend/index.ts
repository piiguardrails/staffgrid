import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { db, runSeed } from './db/index.js';
import { memoryManager } from './memory/memory_manager.js';
import { localSlm } from './llm/local_slm.js';
import { authRouter, extractToken, requireAuth, verifySessionToken } from './routes/auth.js';
import { orgRouter } from './routes/org.js';
import { chatRouter } from './routes/chat.js';
import { meetingsRouter } from './routes/meetings.js';
import { memoryRouter } from './routes/memory.js';
import { departmentsRouter } from './routes/departments.js';
import { voiceRouter } from './routes/voice.js';
import { modelsRouter } from './routes/models.js';
import { kbRouter } from './routes/kb.js';
import { automationRouter } from './routes/automation.js';
import { guardrailsRouter } from './routes/guardrails.js';
import { getGuardrailStatus } from './guardrails/index.js';
import { ensureBuiltinMcpServer } from './mcp/mcp_hub.js';
import { startCommitmentScheduler, stopCommitmentScheduler } from './agents/commitments.js';
import { getLocalPiperStatus, prewarmLocalPiper, shutdownLocalPiper } from './voice/piper_local.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const publicPath = fs.existsSync(path.resolve(__dirname, '../frontend/public'))
  ? path.resolve(__dirname, '../frontend/public')
  : path.resolve(process.cwd(), 'frontend/public');

const app = express();
const allowedCorsOrigins = config.corsOrigins;
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow same-origin / CLI requests (no Origin header)
      if (!origin) return callback(null, true);
      // Explicit allowlist when CORS_ORIGINS is configured
      if (allowedCorsOrigins.length > 0) {
        return callback(null, allowedCorsOrigins.includes(origin));
      }
      // Local-dev default: localhost / 127.0.0.1 only (tighter than wildcard '*')
      const isLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
      return callback(null, isLocal);
    },
  })
);
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ limit: '25mb', extended: true }));

// Public & health routes
app.use(modelsRouter);
app.use('/api/auth', authRouter);

// Authenticated API routers (open when AUTH_ENABLED=false)
app.use('/api/org', requireAuth, orgRouter);
app.use('/api', requireAuth, chatRouter);
app.use('/api/meetings', requireAuth, meetingsRouter);
app.use('/api/memory', requireAuth, memoryRouter);
app.use('/api', requireAuth, departmentsRouter);
app.use('/api', requireAuth, voiceRouter);
app.use('/api', requireAuth, kbRouter);
app.use('/api', requireAuth, automationRouter);
app.use('/api', requireAuth, guardrailsRouter);

// Page guards
function sendGuardedPage(res: express.Response, req: express.Request, filename: string) {
  if (config.authEnabled && !verifySessionToken(extractToken(req))) {
    return res.sendFile(path.join(publicPath, 'login.html'));
  }
  return res.sendFile(path.join(publicPath, filename));
}

app.get(['/', '/index.html', '/huddle'], (req, res) => sendGuardedPage(res, req, 'index.html'));
app.get(['/builder', '/builder.html', '/agent-builder.html'], (req, res) =>
  sendGuardedPage(res, req, 'builder.html')
);
app.get('/login', (_req, res) => res.sendFile(path.join(publicPath, 'login.html')));

app.use(express.static(publicPath, { index: false }));

async function bootstrap() {
  console.log('======================================================');
  console.log('  StaffGrid — Agentic AI Employees & Virtual IT Company ');
  console.log('======================================================');

  await db.initialize();
  runSeed();
  ensureBuiltinMcpServer();
  await memoryManager.initialize();
  startCommitmentScheduler(5000);

  if (config.enableLocalSlm) {
    localSlm.init().catch(err => console.warn('⚠️  [LocalSLM]', err.message));
  }

  // Non-blocking warm-up of MIT local Piper CPU workers (zero API key, ~400ms-1.2s per new sentence!)
  if (getLocalPiperStatus().ready) {
    const p = prewarmLocalPiper();
    console.log(`⚡ [Piper-Local] Warmed ${p.warmed.length} public-domain English voices (MIT engine).`);
  }

  // Non-blocking PII Guardrail Studio handshake when configured
  if (config.guardrailMode === 'studio' && config.studioUrl) {
    getGuardrailStatus(true)
      .then(st => {
        if (st.studio?.connected) {
          console.log(`🛡️  [Guardrail Studio] Connected (${st.studio.latencyMs}ms)${st.studio.activeProfiles?.length ? ` · profiles: ${st.studio.activeProfiles.join(', ')}` : ''}`);
        } else {
          console.warn(`⚠️  [Guardrail Studio] Unreachable at ${config.studioUrl} (${st.studio?.status}); falling back to local masker.`);
        }
      })
      .catch(() => {});
  }

  const server = app.listen(config.port, () => {
    console.log(`🚀 Huddle Room:  http://localhost:${config.port}/`);
    console.log(`🧩 Org Studio:   http://localhost:${config.port}/builder`);
    console.log(`🛡️  Guardrails:   ${config.guardrailMode}`);
    console.log(`🔐 Auth Gate:    ${config.authEnabled ? 'enabled' : 'disabled (local dev)'}`);
    console.log('======================================================\n');
  });

  const shutdown = async () => {
    console.log('\n🛑 Shutting down StaffGrid...');
    stopCommitmentScheduler();
    shutdownLocalPiper();
    await db.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch(err => {
  console.error('❌ Fatal bootstrap error:', err);
  process.exit(1);
});
