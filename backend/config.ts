import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

export type DbMode = 'sqlite' | 'postgres';
export type GuardrailMode = 'local' | 'studio' | 'off';

export interface AppConfig {
  port: number;
  host: string;
  corsOrigins: string[];
  authEnabled: boolean;
  authUsername: string;
  authPassword: string;
  authSecret: string;
  dbMode: DbMode;
  sqliteDbPath: string;
  databaseUrl?: string;
  databaseSsl: boolean;
  memoryMasterKey: string;
  guardrailMode: GuardrailMode;
  studioUrl?: string;
  studioApiKey?: string;
  studioFailClosed: boolean;
  defaultProvider: 'openai' | 'openrouter' | 'local';
  defaultModel: string;
  openaiApiKey?: string;
  openaiBaseUrl: string;
  openrouterApiKey?: string;
  openrouterBaseUrl: string;
  requestTimeoutMs: number;
  enableLocalSlm: boolean;
  localSlmModelId: string;
  enableEmbeddings: boolean;
  enableWhisperStt: boolean;
  modelCacheDir: string;
  offlineMode: boolean;
  kokoroTtsUrl: string;
  enableLocalKokoro: boolean;
  kokoroDtype: 'fp32' | 'fp16' | 'q8' | 'q4';
  enableLocalPiper: boolean;
  piperBinPath?: string;
  piperVoicesDir?: string;
  openvoiceUrl: string;
  voiceProvider: 'auto' | 'elevenlabs' | 'openai' | 'piper' | 'kokoro' | 'fast';
  elevenlabsApiKey?: string;
  elevenlabsModel: string;
  elevenlabsBaseUrl: string;
  openaiTtsModel: string;
  defaultTimezone: string;
  defaultRecipientEmail: string;
  emailWebhookUrl?: string;
  smtpHost?: string;
  smtpPort: number;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom: string;
}

const rawDbMode = (process.env.DB_MODE || 'sqlite').toLowerCase();
const dbMode: DbMode = rawDbMode === 'postgres' || rawDbMode === 'postgresql' ? 'postgres' : 'sqlite';

const rawGuardrailMode = (process.env.GUARDRAIL_MODE || 'local').toLowerCase();
const guardrailMode: GuardrailMode =
  rawGuardrailMode === 'studio' || rawGuardrailMode === 'off' ? rawGuardrailMode : 'local';

const authEnabled = process.env.AUTH_ENABLED === 'true';
const ephemeralAuthSecret = crypto.randomBytes(32).toString('hex');

if (authEnabled && !process.env.AUTH_SECRET) {
  console.warn('⚠️  [Config] AUTH_ENABLED=true without AUTH_SECRET. Using an ephemeral session secret for this process.');
}
if (!process.env.MEMORY_MASTER_KEY) {
  console.warn('⚠️  [Config] MEMORY_MASTER_KEY not set. Using a local dev key (set MEMORY_MASTER_KEY in .env for persistent production encryption).');
}

export const config: AppConfig = {
  port: parseInt(process.env.PORT || '8090', 10),
  host: process.env.HOST || '127.0.0.1',
  corsOrigins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
  authEnabled,
  authUsername: process.env.AUTH_USERNAME || 'admin',
  authPassword: process.env.AUTH_PASSWORD || '',
  authSecret: process.env.AUTH_SECRET || ephemeralAuthSecret,
  dbMode,
  sqliteDbPath: path.resolve(process.cwd(), process.env.SQLITE_DB_PATH || 'data/virtualdesk.sqlite'),
  databaseUrl: process.env.DATABASE_URL || undefined,
  databaseSsl: process.env.DATABASE_SSL === 'true',
  memoryMasterKey: process.env.MEMORY_MASTER_KEY || 'virtualdesk-local-dev-key-change-in-production',
  guardrailMode,
  studioUrl: process.env.STUDIO_URL ? process.env.STUDIO_URL.trim().replace(/\/+$/, '') : undefined,
  studioApiKey: process.env.STUDIO_API_KEY || undefined,
  studioFailClosed: process.env.STUDIO_FAIL_CLOSED === 'true',
  defaultProvider: (['openai', 'openrouter', 'local'].includes((process.env.DEFAULT_PROVIDER || '').toLowerCase())
    ? (process.env.DEFAULT_PROVIDER || 'openai').toLowerCase()
    : 'openai') as 'openai' | 'openrouter' | 'local',
  defaultModel: process.env.DEFAULT_MODEL || 'gpt-4o-mini',
  openaiApiKey: process.env.OPENAI_API_KEY || undefined,
  openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  openrouterApiKey: process.env.OPENROUTER_API_KEY || undefined,
  openrouterBaseUrl: (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
  requestTimeoutMs: parseInt(process.env.REQUEST_TIMEOUT_MS || '45000', 10),
  enableLocalSlm: process.env.ENABLE_LOCAL_SLM === 'true',
  localSlmModelId: process.env.LOCAL_SLM_MODEL_ID || 'HuggingFaceTB/SmolLM2-360M-Instruct',
  enableEmbeddings: process.env.ENABLE_EMBEDDINGS === 'true',
  enableWhisperStt: process.env.ENABLE_WHISPER_STT === 'true',
  modelCacheDir: path.resolve(process.cwd(), process.env.MODEL_CACHE_DIR || '.cache/models'),
  offlineMode: process.env.OFFLINE_MODE === 'true',
  kokoroTtsUrl: (process.env.KOKORO_TTS_URL || 'http://localhost:8880').replace(/\/+$/, ''),
  enableLocalKokoro: process.env.ENABLE_LOCAL_KOKORO !== 'false',
  kokoroDtype: (['fp32', 'fp16', 'q8', 'q4'].includes(process.env.KOKORO_DTYPE || '')
    ? process.env.KOKORO_DTYPE
    : 'q4') as 'fp32' | 'fp16' | 'q8' | 'q4',
  enableLocalPiper: process.env.ENABLE_LOCAL_PIPER !== 'false',
  piperBinPath: process.env.PIPER_BIN_PATH || undefined,
  piperVoicesDir: process.env.PIPER_VOICES_DIR || undefined,
  openvoiceUrl: (process.env.OPENVOICE_URL || 'http://localhost:8890').replace(/\/+$/, ''),
  voiceProvider: (['auto', 'elevenlabs', 'openai', 'piper', 'kokoro', 'fast'].includes((process.env.VOICE_PROVIDER || '').toLowerCase())
    ? (process.env.VOICE_PROVIDER || 'auto').toLowerCase()
    : 'auto') as 'auto' | 'elevenlabs' | 'openai' | 'piper' | 'kokoro' | 'fast',
  elevenlabsApiKey: process.env.ELEVENLABS_API_KEY || undefined,
  elevenlabsModel: process.env.ELEVENLABS_MODEL || 'eleven_flash_v2_5',
  elevenlabsBaseUrl: (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io/v1').replace(/\/+$/, ''),
  openaiTtsModel: process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts',
  defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata',
  defaultRecipientEmail: process.env.DEFAULT_RECIPIENT_EMAIL || 'me@virtualdesk.local',
  emailWebhookUrl: process.env.EMAIL_WEBHOOK_URL || undefined,
  smtpHost: process.env.SMTP_HOST || undefined,
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpUser: process.env.SMTP_USER || undefined,
  smtpPass: process.env.SMTP_PASS || undefined,
  smtpFrom: process.env.SMTP_FROM || 'virtualdesk@apex.local',
};
