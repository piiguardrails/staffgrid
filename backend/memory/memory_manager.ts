import crypto from 'crypto';
import { db } from '../db/client.js';
import { guardrail } from '../guardrails/index.js';
import {
  MemoryRecord,
  MemoryScope,
  MemoryType,
  ScoredDecryptedMemory,
  StoredMemoryItem,
} from '../types/domain.js';
import { memoryCrypto } from './crypto.js';
import { computeEmbedding } from './embeddings.js';
import { IMemoryStorageAdapter, SqliteMemoryAdapter } from './adapters/sqlite_adapter.js';
import { PostgresMemoryAdapter } from './adapters/postgres_adapter.js';

export interface StoreMemoryOptions {
  text: string;
  employeeId: string;
  teamId: string;
  scope?: MemoryScope;
  memoryType?: MemoryType;
  importance?: number;
  maskPii?: boolean;
}

export interface RecallMemoriesOptions {
  query: string;
  employeeId: string;
  teamId: string;
  scopes?: MemoryScope[];
  memoryType?: MemoryType;
  topK?: number;
  minScore?: number;
}

export class MemoryManager {
  private adapter: IMemoryStorageAdapter | null = null;

  public async initialize(): Promise<void> {
    if (this.adapter) return;
    if (db.isPgActive()) {
      this.adapter = new PostgresMemoryAdapter();
    } else {
      this.adapter = new SqliteMemoryAdapter();
    }
    await this.adapter.initialize();
  }

  public async storeMemory(opts: StoreMemoryOptions): Promise<StoredMemoryItem> {
    if (!this.adapter) await this.initialize();
    let content = (opts.text || '').trim();
    if (!content) throw new Error('Memory content cannot be empty.');

    if (opts.maskPii !== false) {
      const masked = await guardrail.mask(content);
      content = masked.maskedText;
    }

    const embedding = await computeEmbedding(content);
    const scope = opts.scope || 'private';
    const enc = memoryCrypto.encrypt(content, scope, opts.employeeId, opts.teamId);
    const now = new Date();

    const record: MemoryRecord = {
      memoryId: crypto.randomUUID(),
      ownerId: opts.employeeId,
      teamId: opts.teamId,
      scope,
      memoryType: opts.memoryType || 'semantic',
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      keyVersion: enc.keyVersion,
      embedding,
      importanceScore: opts.importance ?? 0.7,
      accessCount: 1,
      createdAt: now,
      lastAccessedAt: now,
    };

    await this.adapter!.store(record);
    return {
      id: record.memoryId,
      ownerId: record.ownerId,
      teamId: record.teamId,
      scope: record.scope,
      memoryType: record.memoryType,
      content,
      importanceScore: record.importanceScore,
      accessCount: record.accessCount,
      createdAt: now,
      lastAccessedAt: now,
    };
  }

  public async recallMemories(opts: RecallMemoriesOptions): Promise<ScoredDecryptedMemory[]> {
    if (!this.adapter) await this.initialize();
    const queryEmbedding = await computeEmbedding(opts.query);
    const scored = await this.adapter!.searchVector(
      queryEmbedding,
      {
        employeeId: opts.employeeId,
        teamId: opts.teamId,
        scopes: opts.scopes,
        memoryType: opts.memoryType,
      },
      opts.topK || 5
    );

    const minScore = opts.minScore ?? 0.18;
    const now = new Date();
    const results: ScoredDecryptedMemory[] = [];

    for (const item of scored) {
      if (item.effectiveScore < minScore) continue;
      try {
        const content = memoryCrypto.decrypt(
          {
            ciphertext: item.record.ciphertext,
            iv: item.record.iv,
            authTag: item.record.authTag,
            keyVersion: item.record.keyVersion,
          },
          item.record.scope,
          item.record.ownerId,
          item.record.teamId
        );
        this.adapter!.updateAccess(item.record.memoryId, item.record.accessCount + 1, now).catch(() => {});
        results.push({
          memory: {
            id: item.record.memoryId,
            ownerId: item.record.ownerId,
            teamId: item.record.teamId,
            scope: item.record.scope,
            memoryType: item.record.memoryType,
            content,
            importanceScore: item.record.importanceScore,
            accessCount: item.record.accessCount + 1,
            createdAt: item.record.createdAt,
            lastAccessedAt: now,
          },
          similarityScore: Math.round(item.similarityScore * 1000) / 1000,
          effectiveScore: Math.round(item.effectiveScore * 1000) / 1000,
        });
      } catch (err: any) {
        console.warn(`⚠️  [Memory] Could not decrypt ${item.record.memoryId}:`, err.message);
      }
    }

    return results;
  }

  public async deleteMemory(memoryId: string): Promise<boolean> {
    if (!this.adapter) await this.initialize();
    return this.adapter!.delete(memoryId);
  }

  public async getStats() {
    if (!this.adapter) await this.initialize();
    const stats = await this.adapter!.getStats();
    return { storageEngine: this.adapter!.dbType, ...stats };
  }

  public async migrateToPostgres(pgConnectionString: string): Promise<{ migrated: number }> {
    if (!this.adapter) await this.initialize();
    const pgAdapter = new PostgresMemoryAdapter(pgConnectionString);
    await pgAdapter.initialize();
    const rows = await this.adapter!.getAllRawRecords();
    for (const r of rows) {
      await pgAdapter.store(r);
    }
    await pgAdapter.close();
    return { migrated: rows.length };
  }
}

export const memoryManager = new MemoryManager();
