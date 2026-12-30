import pg from 'pg';
import { config } from '../../config.js';
import {
  MemoryQueryFilter,
  MemoryRecord,
  MemoryScope,
  ScoredMemoryRecord,
} from '../../types/domain.js';
import type { IMemoryStorageAdapter } from './sqlite_adapter.js';

const { Pool } = pg;

export class PostgresMemoryAdapter implements IMemoryStorageAdapter {
  public readonly dbType = 'postgres' as const;
  private pool: pg.Pool | null = null;
  private connectionString: string;

  constructor(customConnectionString?: string) {
    this.connectionString =
      customConnectionString || config.databaseUrl || 'postgresql://postgres:postgres@localhost:5433/virtualdesk';
  }

  public async initialize(): Promise<void> {
    this.pool = new Pool({
      connectionString: this.connectionString,
      ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
    });
    await this.pool.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";');
    await this.pool.query('CREATE EXTENSION IF NOT EXISTS "vector";');
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS employee_memories (
        memory_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        owner_id VARCHAR(64) NOT NULL,
        team_id VARCHAR(64) NOT NULL,
        scope VARCHAR(16) NOT NULL CHECK (scope IN ('private', 'team', 'public')),
        memory_type VARCHAR(32) NOT NULL,
        ciphertext BYTEA NOT NULL,
        iv BYTEA NOT NULL,
        auth_tag BYTEA NOT NULL,
        key_version INTEGER NOT NULL DEFAULT 1,
        embedding vector(384),
        importance_score REAL NOT NULL DEFAULT 0.5,
        access_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_memories_embedding_hnsw
      ON employee_memories USING hnsw (embedding vector_cosine_ops);
    `);
  }

  public async store(memory: MemoryRecord): Promise<void> {
    const embStr = memory.embedding ? `[${memory.embedding.join(',')}]` : null;
    await this.pool!.query(
      `INSERT INTO employee_memories (
        memory_id, owner_id, team_id, scope, memory_type,
        ciphertext, iv, auth_tag, key_version,
        embedding, importance_score, access_count,
        created_at, last_accessed_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (memory_id) DO UPDATE SET
        access_count = EXCLUDED.access_count,
        last_accessed_at = EXCLUDED.last_accessed_at;`,
      [
        memory.memoryId,
        memory.ownerId,
        memory.teamId,
        memory.scope,
        memory.memoryType,
        memory.ciphertext,
        memory.iv,
        memory.authTag,
        memory.keyVersion,
        embStr,
        memory.importanceScore,
        memory.accessCount,
        memory.createdAt,
        memory.lastAccessedAt,
      ]
    );
  }

  public async query(filter: MemoryQueryFilter): Promise<MemoryRecord[]> {
    const { conditions, params } = this.buildWhere(filter);
    params.push(filter.limit || 50);
    const res = await this.pool!.query(
      `SELECT * FROM employee_memories WHERE ${conditions.join(' AND ')} ORDER BY last_accessed_at DESC LIMIT $${params.length};`,
      params
    );
    return res.rows.map(this.mapRow);
  }

  public async searchVector(
    queryEmbedding: number[],
    filter: MemoryQueryFilter,
    topK = 5
  ): Promise<ScoredMemoryRecord[]> {
    const { conditions, params } = this.buildWhere(filter);
    params.push(`[${queryEmbedding.join(',')}]`);
    const embIdx = params.length;
    params.push(topK);
    const res = await this.pool!.query(
      `SELECT *, 1 - (embedding <=> $${embIdx}::vector) AS similarity_score
       FROM employee_memories
       WHERE ${conditions.join(' AND ')} AND embedding IS NOT NULL
       ORDER BY embedding <=> $${embIdx}::vector ASC
       LIMIT $${params.length};`,
      params
    );
    const now = Date.now();
    return res.rows.map(r => {
      const record = this.mapRow(r);
      const sim = Number(r.similarity_score || 0);
      const days = Math.max(0, (now - record.lastAccessedAt.getTime()) / (1000 * 3600 * 24));
      const effectiveScore = 0.75 * sim + 0.25 * (record.importanceScore * Math.exp(-0.05 * days));
      return { record, similarityScore: sim, effectiveScore };
    });
  }

  public async updateAccess(memoryId: string, newAccessCount: number, lastAccessedAt: Date): Promise<void> {
    await this.pool!.query(
      'UPDATE employee_memories SET access_count = $1, last_accessed_at = $2 WHERE memory_id = $3;',
      [newAccessCount, lastAccessedAt, memoryId]
    );
  }

  public async delete(memoryId: string): Promise<boolean> {
    const res = await this.pool!.query('DELETE FROM employee_memories WHERE memory_id = $1;', [memoryId]);
    return (res.rowCount || 0) > 0;
  }

  public async getStats(): Promise<{
    totalMemories: number;
    byScope: Record<MemoryScope, number>;
    byEmployee: Record<string, number>;
  }> {
    const totalRes = await this.pool!.query('SELECT COUNT(*) as count FROM employee_memories;');
    const scopeRes = await this.pool!.query('SELECT scope, COUNT(*) as count FROM employee_memories GROUP BY scope;');
    const byScope: Record<MemoryScope, number> = { private: 0, team: 0, public: 0 };
    for (const r of scopeRes.rows) {
      if (r.scope in byScope) byScope[r.scope as MemoryScope] = Number(r.count);
    }
    const empRes = await this.pool!.query('SELECT owner_id, COUNT(*) as count FROM employee_memories GROUP BY owner_id;');
    const byEmployee: Record<string, number> = {};
    for (const r of empRes.rows) byEmployee[r.owner_id] = Number(r.count);
    return { totalMemories: Number(totalRes.rows[0]?.count || 0), byScope, byEmployee };
  }

  public async getAllRawRecords(): Promise<MemoryRecord[]> {
    const res = await this.pool!.query('SELECT * FROM employee_memories ORDER BY created_at ASC;');
    return res.rows.map(this.mapRow);
  }

  public async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  private buildWhere(filter: MemoryQueryFilter): { conditions: string[]; params: any[] } {
    const conditions: string[] = [];
    const params: any[] = [];
    const scopes: string[] = [];
    if (!filter.scopes || filter.scopes.includes('public')) scopes.push("scope = 'public'");
    if (!filter.scopes || filter.scopes.includes('team')) {
      params.push(filter.teamId);
      scopes.push(`(scope = 'team' AND team_id = $${params.length})`);
    }
    if (!filter.scopes || filter.scopes.includes('private')) {
      params.push(filter.employeeId);
      scopes.push(`(scope = 'private' AND owner_id = $${params.length})`);
    }
    conditions.push(scopes.length > 0 ? `(${scopes.join(' OR ')})` : '1=1');
    if (filter.memoryType) {
      params.push(filter.memoryType);
      conditions.push(`memory_type = $${params.length}`);
    }
    if (filter.minImportance !== undefined) {
      params.push(filter.minImportance);
      conditions.push(`importance_score >= $${params.length}`);
    }
    return { conditions, params };
  }

  private mapRow(r: any): MemoryRecord {
    let embedding: number[] | undefined;
    if (typeof r.embedding === 'string') {
      embedding = r.embedding.replace(/\[|\]/g, '').split(',').map(Number);
    } else if (Array.isArray(r.embedding)) {
      embedding = r.embedding;
    }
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
      embedding,
      importanceScore: Number(r.importance_score),
      accessCount: Number(r.access_count || 0),
      createdAt: new Date(r.created_at),
      lastAccessedAt: new Date(r.last_accessed_at),
    };
  }
}
