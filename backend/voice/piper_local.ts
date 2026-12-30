import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { config } from '../config.js';
import { buildTtsCacheKey, getCachedTts, putCachedTts } from './tts_cache.js';

/**
 * 100% Public-Domain English Piper voices (NO Lessac lineage, NO non-commercial restriction).
 * Engine: rhasspy/piper 2023.11.14-2 (MIT License).
 */
const EMPLOYEE_PIPER_VOICES: Record<string, { model: string; lengthScale?: number }> = {
  'emp-ceo-01': { model: 'en_US-norman-medium', lengthScale: 0.96 },
  'emp-arch-01': { model: 'en_US-john-medium', lengthScale: 0.98 },
  'emp-hr-01': { model: 'en_US-norman-medium', lengthScale: 0.90 },
  'emp-vishal-01': { model: 'en_US-john-medium', lengthScale: 0.90 },
  'emp-cfo-01': { model: 'en_US-kristin-medium', lengthScale: 0.96 },
  'emp-clo-01': { model: 'en_US-ljspeech-medium', lengthScale: 0.96 },
};

const AVAILABLE_MODELS = ['en_US-norman-medium', 'en_US-john-medium', 'en_US-kristin-medium', 'en_US-ljspeech-medium'];

function resolvePiperBin(): string {
  if (config.piperBinPath && fs.existsSync(config.piperBinPath)) return config.piperBinPath;
  const candidate = path.resolve(process.cwd(), '.cache/piper/piper/piper.exe');
  if (fs.existsSync(candidate)) return candidate;
  const posix = path.resolve(process.cwd(), '.cache/piper/piper/piper');
  if (fs.existsSync(posix)) return posix;
  return candidate;
}

function resolveVoicesDir(): string {
  if (config.piperVoicesDir && fs.existsSync(config.piperVoicesDir)) return config.piperVoicesDir;
  return path.resolve(process.cwd(), '.cache/piper/voices');
}

export function listInstalledPiperVoices(): string[] {
  const dir = resolveVoicesDir();
  if (!fs.existsSync(dir)) return [];
  return AVAILABLE_MODELS.filter(m => fs.existsSync(path.join(dir, `${m}.onnx`)));
}

export function resolvePiperVoice(employeeId?: string, gender?: string): { model: string; lengthScale: number } {
  const installed = listInstalledPiperVoices();
  const pick = EMPLOYEE_PIPER_VOICES[employeeId || ''];
  if (pick && installed.includes(pick.model)) {
    return { model: pick.model, lengthScale: pick.lengthScale ?? 0.96 };
  }
  const fallbackOrder =
    gender === 'female'
      ? ['en_US-kristin-medium', 'en_US-ljspeech-medium', 'en_US-norman-medium', 'en_US-john-medium']
      : ['en_US-norman-medium', 'en_US-john-medium', 'en_US-kristin-medium', 'en_US-ljspeech-medium'];
  const found = fallbackOrder.find(m => installed.includes(m)) || installed[0] || 'en_US-norman-medium';
  return { model: found, lengthScale: 0.96 };
}

export function getLocalPiperStatus() {
  const binPath = resolvePiperBin();
  const binExists = fs.existsSync(binPath);
  const installedVoices = listInstalledPiperVoices();
  return {
    enabled: config.enableLocalPiper,
    ready: Boolean(config.enableLocalPiper && binExists && installedVoices.length > 0),
    binPath,
    binExists,
    voicesDir: resolveVoicesDir(),
    installedVoices,
    license: 'MIT engine + Public-Domain voices (LibriVox / LJ Speech)',
  };
}

/**
 * Persistent warm Piper worker per voice model.
 * Keeps the 63MB ONNX model loaded in RAM so every new sentence synthesizes in ~250-600ms on CPU!
 */
interface WarmWorker {
  proc: ChildProcessWithoutNullStreams;
  model: string;
  queue: Array<{
    text: string;
    outFile: string;
    resolve: (ok: boolean) => void;
    timer: NodeJS.Timeout;
  }>;
  busy: boolean;
}

const workers = new Map<string, WarmWorker>();

function getOrSpawnWorker(model: string, lengthScale: number): WarmWorker | null {
  const existing = workers.get(model);
  if (existing && !existing.proc.killed && existing.proc.exitCode === null) {
    return existing;
  }
  const binPath = resolvePiperBin();
  const modelPath = path.join(resolveVoicesDir(), `${model}.onnx`);
  if (!fs.existsSync(binPath) || !fs.existsSync(modelPath)) return null;

  const args = [
    '--model', modelPath,
    '--json-input',
    '--length_scale', String(lengthScale),
    '--sentence_silence', '0.12',
  ];
  const proc = spawn(binPath, args, {
    cwd: path.dirname(binPath),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const worker: WarmWorker = { proc, model, queue: [], busy: false };

  let stdoutBuf = '';
  proc.stdout.on('data', chunk => {
    stdoutBuf += chunk.toString('utf8');
    // Piper prints the generated output WAV path followed by newline when each utterance completes!
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const head = worker.queue.shift();
      if (head) {
        clearTimeout(head.timer);
        worker.busy = false;
        head.resolve(fs.existsSync(head.outFile));
      }
    }
  });

  proc.on('close', () => {
    workers.delete(model);
    while (worker.queue.length > 0) {
      const item = worker.queue.shift()!;
      clearTimeout(item.timer);
      item.resolve(false);
    }
  });
  proc.on('error', () => {
    workers.delete(model);
  });

  workers.set(model, worker);
  return worker;
}

export async function synthesizeWithLocalPiper(opts: {
  text: string;
  employeeId?: string;
  gender?: string;
  speed?: number;
}): Promise<{ wavBuffer: Buffer; audioDataUri: string; engine: string; voiceUsed: string; cached: boolean; latencyMs: number } | null> {
  if (!config.enableLocalPiper) return null;
  const cleanText = String(opts.text || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) return null;

  const t0 = Date.now();
  const { model, lengthScale } = resolvePiperVoice(opts.employeeId, opts.gender);
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1.0;
  const cacheKey = buildTtsCacheKey('piper', model, speed, cleanText);

  const cached = getCachedTts(cacheKey, 'wav');
  if (cached) {
    return {
      wavBuffer: cached.buffer,
      audioDataUri: `data:audio/wav;base64,${cached.buffer.toString('base64')}`,
      engine: 'piper-local (cached 0ms)',
      voiceUsed: model,
      cached: true,
      latencyMs: Date.now() - t0,
    };
  }

  const effectiveLengthScale = Number((lengthScale / speed).toFixed(2));
  const worker = getOrSpawnWorker(model, effectiveLengthScale);
  if (!worker) return null;

  const tmpFile = path.join(os.tmpdir(), `vd-piper-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);

  const ok = await new Promise<boolean>(resolve => {
    const timer = setTimeout(() => {
      const idx = worker.queue.findIndex(q => q.outFile === tmpFile);
      if (idx !== -1) worker.queue.splice(idx, 1);
      resolve(false);
    }, 8000);

    worker.queue.push({ text: cleanText, outFile: tmpFile, resolve, timer });
    const payload = JSON.stringify({ text: cleanText, output_file: tmpFile }) + '\n';
    try {
      worker.proc.stdin.write(payload);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });

  if (!ok || !fs.existsSync(tmpFile)) {
    try { fs.unlinkSync(tmpFile); } catch {}
    return null;
  }

  try {
    const wavBuffer = fs.readFileSync(tmpFile);
    try { fs.unlinkSync(tmpFile); } catch {}
    if (wavBuffer.length < 44) return null;
    putCachedTts(cacheKey, wavBuffer, 'wav');
    return {
      wavBuffer,
      audioDataUri: `data:audio/wav;base64,${wavBuffer.toString('base64')}`,
      engine: 'piper-local (MIT CPU)',
      voiceUsed: model,
      cached: false,
      latencyMs: Date.now() - t0,
    };
  } catch {
    try { fs.unlinkSync(tmpFile); } catch {}
    return null;
  }
}

export function prewarmLocalPiper(): { warmed: string[]; ready: boolean } {
  const installed = listInstalledPiperVoices();
  const warmed: string[] = [];
  for (const m of installed) {
    if (getOrSpawnWorker(m, 0.96)) warmed.push(m);
  }
  return { warmed, ready: warmed.length > 0 };
}

export function shutdownLocalPiper(): void {
  for (const w of workers.values()) {
    try { w.proc.kill(); } catch {}
  }
  workers.clear();
}
