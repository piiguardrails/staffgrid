import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
// @ts-ignore - node:sqlite is built-in on Node.js 22.5+/24
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface DatabaseStatus {
  mode: 'sqlite' | 'postgres';
  connected: boolean;
  pathOrHost: string;
  tables: string[];
  latencyMs: number;
  vectorExtension?: boolean;
  error?: string;
}

class DatabaseClient {
  private sqlite: any = null;
  private pgPool: pg.Pool | null = null;
  private connected = false;
  private lastStatus: DatabaseStatus | null = null;

  public getSqlite(): any {
    if (!this.sqlite) {
      throw new Error('SQLite database is not initialized.');
    }
    return this.sqlite;
  }

  public getPgPool(): pg.Pool | null {
    return this.pgPool;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public isPgActive(): boolean {
    return this.connected && config.dbMode === 'postgres' && this.pgPool !== null;
  }

  public async initialize(): Promise<DatabaseStatus> {
    const t0 = Date.now();

    // Always initialize local SQLite database for zero-friction local persistence
    const dbDir = path.dirname(config.sqliteDbPath);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }

    this.sqlite = new DatabaseSync(config.sqliteDbPath);
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    this.sqlite.exec('PRAGMA journal_mode = WAL;');

    const schemaCandidates = [
      path.resolve(__dirname, 'schema.sqlite.sql'),
      path.resolve(process.cwd(), 'backend/db/schema.sqlite.sql'),
    ];
    const schemaPath = schemaCandidates.find(p => fs.existsSync(p));
    if (!schemaPath) {
      throw new Error('Could not locate schema.sqlite.sql in dist/db or backend/db.');
    }
    const ddl = fs.readFileSync(schemaPath, 'utf-8');
    this.sqlite.exec(ddl);

    // Safe idempotent column migrations for existing local SQLite databases
    const empCols = (this.sqlite.prepare('PRAGMA table_info(employees);').all() as Array<{ name: string }>).map(c => c.name);
    if (!empCols.includes('tools_json')) {
      this.sqlite.exec("ALTER TABLE employees ADD COLUMN tools_json TEXT NOT NULL DEFAULT '[\"kb.search\",\"memory.recall\"]';");
    }
    if (!empCols.includes('kb_scopes_json')) {
      this.sqlite.exec("ALTER TABLE employees ADD COLUMN kb_scopes_json TEXT NOT NULL DEFAULT '[\"global\"]';");
    }

    const sqliteTables = (this.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")
      .all() as Array<{ name: string }>).map(r => r.name);

    this.connected = true;

    // Optional PostgreSQL + pgvector check when DB_MODE=postgres
    if (config.dbMode === 'postgres' && config.databaseUrl) {
      try {
        this.pgPool = new Pool({
          connectionString: config.databaseUrl,
          ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
          connectionTimeoutMillis: 10000,
          max: 15,
        });
        const client = await this.pgPool.connect();
        let vectorOk = false;
        try {
          await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";');
          await client.query('CREATE EXTENSION IF NOT EXISTS "vector";');
          vectorOk = true;
          const pgCandidates = [
            path.resolve(__dirname, 'schema.postgres.sql'),
            path.resolve(process.cwd(), 'backend/db/schema.postgres.sql'),
          ];
          const pgSchemaPath = pgCandidates.find(p => fs.existsSync(p));
          if (pgSchemaPath) {
            await client.query(fs.readFileSync(pgSchemaPath, 'utf-8'));
          }
          const res = await client.query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;"
          );
          const tables = res.rows.map((r: any) => r.table_name);
          this.lastStatus = {
            mode: 'postgres',
            connected: true,
            pathOrHost: this.pgPool.options.host || 'postgres',
            tables,
            vectorExtension: vectorOk,
            latencyMs: Date.now() - t0,
          };
          console.log(`🐘 [DB] PostgreSQL + pgvector ready (${this.lastStatus.latencyMs}ms)`);
          return this.lastStatus;
        } finally {
          client.release();
        }
      } catch (err: any) {
        console.warn(`⚠️  [DB] PostgreSQL unavailable (${err.message}). Continuing with local SQLite.`);
        this.pgPool = null;
      }
    }

    this.lastStatus = {
      mode: 'sqlite',
      connected: true,
      pathOrHost: config.sqliteDbPath,
      tables: sqliteTables,
      vectorExtension: false,
      latencyMs: Date.now() - t0,
    };
    console.log(`💾 [DB] SQLite ready at ${config.sqliteDbPath} (${sqliteTables.length} tables, ${this.lastStatus.latencyMs}ms)`);
    return this.lastStatus;
  }

  public getStatus(): DatabaseStatus {
    return this.lastStatus || {
      mode: config.dbMode,
      connected: false,
      pathOrHost: config.sqliteDbPath,
      tables: [],
      latencyMs: 0,
      error: 'Not initialized',
    };
  }

  public async close(): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.end();
      this.pgPool = null;
    }
    if (this.sqlite) {
      this.sqlite.close();
      this.sqlite = null;
    }
    this.connected = false;
  }
}

export const db = new DatabaseClient();
