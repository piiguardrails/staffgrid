import { db } from '../client.js';
import { EmployeeRecord, KbDocument } from '../../types/domain.js';

function mapRow(r: any): KbDocument {
  return {
    id: r.id,
    title: r.title,
    deptScope: r.dept_scope,
    minClearanceLevel: Number(r.min_clearance_level ?? 1),
    tags: JSON.parse(r.tags_json || '[]'),
    content: r.content,
    updatedAt: r.updated_at,
  };
}

export class KbRepository {
  public count(): number {
    const r = db.getSqlite().prepare('SELECT COUNT(*) as count FROM kb_documents;').get() as any;
    return Number(r?.count ?? 0);
  }

  public upsert(doc: KbDocument): KbDocument {
    const now = new Date().toISOString();
    db.getSqlite()
      .prepare(
        `INSERT INTO kb_documents (id, title, dept_scope, min_clearance_level, tags_json, content, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           dept_scope = excluded.dept_scope,
           min_clearance_level = excluded.min_clearance_level,
           tags_json = excluded.tags_json,
           content = excluded.content,
           updated_at = excluded.updated_at;`
      )
      .run(
        doc.id,
        doc.title,
        doc.deptScope,
        Math.min(5, Math.max(1, Number(doc.minClearanceLevel ?? 1))),
        JSON.stringify(doc.tags || []),
        doc.content,
        now
      );
    return this.getById(doc.id)!;
  }

  public getById(id: string): KbDocument | null {
    const r = db.getSqlite().prepare('SELECT * FROM kb_documents WHERE id = ?;').get(id) as any;
    return r ? mapRow(r) : null;
  }

  public listAll(): KbDocument[] {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM kb_documents ORDER BY dept_scope ASC, min_clearance_level ASC;')
      .all() as any[];
    return rows.map(mapRow);
  }

  public delete(id: string): boolean {
    const res = db.getSqlite().prepare('DELETE FROM kb_documents WHERE id = ?;').run(id);
    return Number(res?.changes ?? 0) > 0;
  }

  /**
   * Clearance- and scope-gated KB search for an autonomous employee.
   * Returns only authorized documents + any scope names that matched but were denied.
   */
  public searchForEmployee(
    emp: EmployeeRecord,
    query: string,
    limit = 3
  ): { docs: KbDocument[]; deniedScopes: string[] } {
    const allowedScopes = new Set(['global', ...(emp.kbScopes || [])]);
    const all = this.listAll();
    const tokens = (query || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(t => t.length >= 2);

    const scored: Array<{ doc: KbDocument; score: number }> = [];
    const denied = new Set<string>();

    for (const doc of all) {
      const hay = `${doc.title} ${doc.content} ${doc.tags.join(' ')} ${doc.deptScope}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (doc.tags.some(tag => tag.toLowerCase() === tok)) score += 3;
        else if (hay.includes(tok)) score += 1;
      }
      const inScope = allowedScopes.has(doc.deptScope);
      const hasClearance = emp.clearanceLevel >= doc.minClearanceLevel;
      if (!inScope || !hasClearance) {
        if (score >= 3) denied.add(doc.deptScope);
        continue;
      }
      // Small boost for the employee's own department scope
      if (doc.deptScope === emp.deptId) score += 1.5;
      if (score > 0 || tokens.length === 0) {
        scored.push({ doc, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return {
      docs: scored.slice(0, limit).map(s => s.doc),
      deniedScopes: Array.from(denied),
    };
  }
}

export const kbRepo = new KbRepository();
