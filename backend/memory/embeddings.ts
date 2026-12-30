import crypto from 'crypto';
import { config } from '../config.js';

let embeddingPipeline: any = null;
let loadAttempted = false;

/**
 * Compute a normalized 384-dim embedding using Xenova/all-MiniLM-L6-v2 when enabled,
 * falling back deterministically to a fast token-hash projection offline.
 */
export async function computeEmbedding(text: string): Promise<number[]> {
  if (config.enableEmbeddings && !embeddingPipeline && !loadAttempted) {
    loadAttempted = true;
    try {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = config.modelCacheDir;
      if (config.offlineMode) env.allowRemoteModels = false;
      console.log('🧠 [Embeddings] Loading Xenova/all-MiniLM-L6-v2...');
      embeddingPipeline = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
        dtype: 'fp32',
      });
      console.log('✅ [Embeddings] 384-dim embedding model ready.');
    } catch (err: any) {
      console.warn(`⚠️  [Embeddings] Falling back to lexical hash vectors (${err.message}).`);
    }
  }

  if (embeddingPipeline) {
    try {
      const output = await embeddingPipeline(text, { pooling: 'mean', normalize: true });
      return Array.from(output.data);
    } catch (err: any) {
      console.warn(`⚠️  [Embeddings] Inference error, using fallback:`, err.message);
    }
  }

  // Deterministic bag-of-words hashed 384-dim unit vector (works offline & gives real lexical similarity)
  const vec = new Float32Array(384);
  const tokens = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2);

  if (tokens.length === 0) {
    const digest = crypto.createHash('sha256').update(text || '').digest();
    for (let i = 0; i < 384; i++) vec[i] = (digest[i % digest.length] - 128) / 128;
  } else {
    for (const token of tokens) {
      const hash = crypto.createHash('sha256').update(token).digest();
      for (let k = 0; k < 4; k++) {
        const idx = ((hash[k * 2] << 8) | hash[k * 2 + 1]) % 384;
        const sign = hash[k + 8] % 2 === 0 ? 1 : -1;
        vec[idx] += sign;
      }
    }
  }

  let norm = 0;
  for (let i = 0; i < 384; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  return Array.from(vec, v => v / norm);
}
