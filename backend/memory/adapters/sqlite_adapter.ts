import { db } from '../../db/client.js';
import {
  MemoryQueryFilter,
  MemoryRecord,
  MemoryScope,
  ScoredMemoryRecord,
} from '../../types/domain.js';

export interface IMemoryStorageAdapter {
  readonly dbType: 'sqlite' | 'postgres';
  initialize(): Promise<void>;
  store(memory: MemoryRecord): Promise<void>;
  query(filter: MemoryQueryFilter): Promise<MemoryRecord[]>;
  searchVector(embedding: number[], filter: MemoryQueryFilter, topK: number): Promise<ScoredMemoryRecord[]>;
  updateAccess(memoryId: string, newAccessCount: number, lastAccessedAt: Date): Promise<void>;
  delete(memoryId: string): Promise<boolean>;
  getStats(): Promise<{
    totalMemories: number;
    byScope: Record<MemoryScope, number>;
    byEmployee: Record<string, number>;
  }>;
  getAllRawRecords(): Promise<MemoryRecord[]>;
  close(): Promise<void>;
}

function encodeEmbedding(embedding?: number[]): Buffer | null {
  if (!embedding || embedding.length === 0) return null;
  const f32 = new Float32Array(embedding);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

function decodeEmbedding(buffer?: Buffer | Uint8Array | null): number[] | undefined {
  if (!buffer || buffer.byteLength === 0) return undefined;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const f32 = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / Float32Array.BYTES_PER_ELEMENT);
  return Array.from(f32);
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class SqliteMemoryAdapter implements IMemoryStorageAdapter {
  public readonly dbType = 'sqlite' as const;

  public async initialize(): Promise<void> {
    // Table is already created by schema.sqlite.sql during db.initialize()
    db.getSqlite().exec(
      `CREATE TABLE IF NOT EXISTS employee_memories (
        memory_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        memory_type TEXT NOT NULL,
        ciphertext BLOB NOT NULL,
        iv BLOB NOT NULL,
        auth_tag BLOB NOT NULL,
        key_version INTEGER NOT NULL DEFAULT 1,
        embedding BLOB,
        importance_score REAL NOT NULL DEFAULT 0.5,
        access_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_accessed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );`
    );
  }

  public async store(memory: MemoryRecord): Promise<void> {
    db.getSqlite()
      .prepare(
        `INSERT OR REPLACE INTO employee_memories (
          memory_id, owner_id, team_id, scope, memory_type,
          ciphertext, iv, auth_tag, key_version,
          embedding, importance_score, access_count,
          created_at, last_accessed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        memory.memoryId,
        memory.ownerId,
        memory.teamId,
        memory.scope,
        memory.memoryType,
        memory.ciphertext,
        memory.iv,
        memory.authTag,
        memory.keyVersion,
        encodeEmbedding(memory.embedding),
        memory.importanceScore,
        memory.accessCount,
        memory.createdAt.toISOString(),
        memory.lastAccessedAt.toISOString()
      );
  }

  public async query(filter: MemoryQueryFilter): Promise<MemoryRecord[]> {
    const conditions: string[] = [];
    const params: any[] = [];
    const scopeClauses: string[] = [];

    if (!filter.scopes || filter.scopes.includes('public')) {
      scopeClauses.push("scope = 'public'");
    }
    if (!filter.scopes || filter.scopes.includes('team')) {
      scopeClauses.push("(scope = 'team' AND team_id = ?)");
      params.push(filter.teamId);
    }
    if (!filter.scopes || filter.scopes.includes('private')) {
      scopeClauses.push("(scope = 'private' AND owner_id = ?)");
      params.push(filter.employeeId);
    }
    if (scopeClauses.length > 0) conditions.push(`(${scopeClauses.join(' OR ')})`);
    if (filter.memoryType) {
      conditions.push('memory_type = ?');
      params.push(filter.memoryType);
    }
    if (filter.minImportance !== undefined) {
      conditions.push('importance_score >= ?');
      params.push(filter.minImportance);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(filter.limit || 50);

    const rows = db
      .getSqlite()
      .prepare(`SELECT * FROM employee_memories ${where} ORDER BY last_accessed_at DESC LIMIT ?;`)
      .all(...params) as any[];
    return rows.map(this.mapRow);
  }

  public async searchVector(
    queryEmbedding: number[],
    filter: MemoryQueryFilter,
    topK = 5
  ): Promise<ScoredMemoryRecord[]> {
    const records = await this.query({ ...filter, limit: 1000 });
    const now = Date.now();
    const scored: ScoredMemoryRecord[] = [];

    for (const record of records) {
      if (!record.embedding || record.embedding.length === 0) continue;
      const sim = cosineSimilarity(queryEmbedding, record.embedding);
      const daysSinceAccess = Math.max(0, (now - record.lastAccessedAt.getTime()) / (1000 * 3600 * 24));
      const decay = Math.exp(-0.05 * daysSinceAccess);
      const effectiveScore = 0.75 * sim + 0.25 * (record.importanceScore * decay);
      scored.push({ record, similarityScore: sim, effectiveScore });
    }

    scored.sort((a, b) => b.effectiveScore - a.effectiveScore);
    return scored.slice(0, topK);
  }

  public async updateAccess(memoryId: string, newAccessCount: number, lastAccessedAt: Date): Promise<void> {
    db.getSqlite()
      .prepare('UPDATE employee_memories SET access_count = ?, last_accessed_at = ? WHERE memory_id = ?;')
      .run(newAccessCount, lastAccessedAt.toISOString(), memoryId);
  }

  public async delete(memoryId: string): Promise<boolean> {
    const res = db.getSqlite().prepare('DELETE FROM employee_memories WHERE memory_id = ?;').run(memoryId);
    return Number(res?.changes ?? 0) > 0;
  }

  public async getStats(): Promise<{
    totalMemories: number;
    byScope: Record<MemoryScope, number>;
    byEmployee: Record<string, number>;
  }> {
    const sqlite = db.getSqlite();
    const countRow = sqlite.prepare('SELECT COUNT(*) as count FROM employee_memories;').get() as any;
    const byScopeRows = sqlite
      .prepare('SELECT scope, COUNT(*) as count FROM employee_memories GROUP BY scope;')
      .all() as any[];
    const byScope: Record<MemoryScope, number> = { private: 0, team: 0, public: 0 };
    for (const r of byScopeRows) {
      if (r.scope in byScope) byScope[r.scope as MemoryScope] = Number(r.count);
    }
    const byEmpRows = sqlite
      .prepare('SELECT owner_id, COUNT(*) as count FROM employee_memories GROUP BY owner_id;')
      .all() as any[];
    const byEmployee: Record<string, number> = {};
    for (const r of byEmpRows) byEmployee[r.owner_id] = Number(r.count);

    return { totalMemories: Number(countRow?.count ?? 0), byScope, byEmployee };
  }

  public async getAllRawRecords(): Promise<MemoryRecord[]> {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM employee_memories ORDER BY created_at ASC;')
      .all() as any[];
    return rows.map(this.mapRow);
  }

  public async close(): Promise<void> {
    // Lifecycle managed by unified DatabaseClient
  }

  private mapRow(r: any): MemoryRecord {
    return {
      memoryId: r.memory_id,
      ownerId: r.owner_id,
      teamId: r.team_id,
      scope: r.scope as MemoryScope,
      memoryType: r.memory_type,
      ciphertext: Buffer.isBuffer(r.ciphertext) ? r.ciphertext : Buffer.from(r.ciphertext),
      iv: Buffer.isBuffer(r.iv) ? r.iv : Buffer.from(r.iv),
      authTag: Buffer.isBuffer(r.auth_tag) ? r.auth_tag : Buffer.from(r.auth_tag),
      keyVersion: Number(r.key_version || 1),
      embedding: decodeEmbedding(r.embedding),
      importanceScore: Number(r.importance_score),
      accessCount: Number(r.access_count || 0),
      createdAt: new Date(r.created_at),
      lastAccessedAt: new Date(r.last_accessed_at),
    };
  }
}
