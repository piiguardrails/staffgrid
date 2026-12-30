import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const CACHE_DIR = path.resolve(process.cwd(), 'data/tts_cache');
const MAX_MEMORY_ENTRIES = 120;

interface CacheEntry {
  buffer: Buffer;
  contentType: string;
}

const memCache = new Map<string, CacheEntry>();

function ensureDir() {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

export function buildTtsCacheKey(engine: string, voice: string, speed: number, text: string): string {
  const normalized = `${engine}|${voice}|${Number(speed || 1).toFixed(2)}|${text.trim()}`;
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

export function getCachedTts(key: string, ext: 'wav' | 'mp3' = 'wav'): CacheEntry | null {
  const hit = memCache.get(key);
  if (hit) {
    // Refresh LRU order
    memCache.delete(key);
    memCache.set(key, hit);
    return hit;
  }
  const filePath = path.join(CACHE_DIR, `${key}.${ext}`);
  if (fs.existsSync(filePath)) {
    try {
      const buffer = fs.readFileSync(filePath);
      const entry: CacheEntry = {
        buffer,
        contentType: ext === 'mp3' ? 'audio/mpeg' : 'audio/wav',
      };
      setMem(key, entry);
      return entry;
    } catch {}
  }
  return null;
}

function setMem(key: string, entry: CacheEntry) {
  if (memCache.size >= MAX_MEMORY_ENTRIES) {
    const oldest = memCache.keys().next().value;
    if (oldest) memCache.delete(oldest);
  }
  memCache.set(key, entry);
}

export function putCachedTts(key: string, buffer: Buffer, ext: 'wav' | 'mp3' = 'wav'): void {
  if (!buffer || buffer.length < 44) return;
  const entry: CacheEntry = {
    buffer,
    contentType: ext === 'mp3' ? 'audio/mpeg' : 'audio/wav',
  };
  setMem(key, entry);
  try {
    ensureDir();
    fs.writeFileSync(path.join(CACHE_DIR, `${key}.${ext}`), buffer);
  } catch {}
}

export function getTtsCacheStats() {
  let diskFiles = 0;
  try {
    if (fs.existsSync(CACHE_DIR)) {
      diskFiles = fs.readdirSync(CACHE_DIR).filter(f => f.endsWith('.wav') || f.endsWith('.mp3')).length;
    }
  } catch {}
  return { memoryEntries: memCache.size, diskFiles, cacheDir: CACHE_DIR };
}
