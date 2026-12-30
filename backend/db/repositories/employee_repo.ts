import { db } from '../client.js';
import { EmployeeRecord } from '../../types/domain.js';
import { enforceEnglishKokoroVoice } from '../../voice/kokoro_guard.js';

function safeParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return (raw as T) ?? fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildDefaultAliases(name: string, role: string, dept: string): string[] {
  const aliases = new Set<string>();
  const cleanName = name.toLowerCase().trim();
  if (cleanName) {
    aliases.add(cleanName);
    const first = cleanName.split(/\s+/)[0];
    if (first && first.length >= 2) aliases.add(first);
  }
  const cleanRole = role.toLowerCase().trim();
  if (cleanRole) aliases.add(cleanRole);
  const cleanDept = dept.toLowerCase().trim();
  if (cleanDept && cleanDept.length <= 20) aliases.add(cleanDept);
  return Array.from(aliases);
}

function mapRow(row: any): EmployeeRecord {
  const gender = (row.gender === 'female' || row.gender === 'nonbinary' ? row.gender : 'male') as EmployeeRecord['gender'];
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    dept: row.dept,
    deptId: row.dept_id || 'general',
    reportsTo: row.reports_to || null,
    clearanceLevel: Number(row.clearance_level ?? 3),
    clearanceLabel: row.clearance_label || 'Tier-3 Confidential',
    accentColor: row.accent_color || '#38bdf8',
    thumb: row.thumb || '🤖',
    gender,
    voice: enforceEnglishKokoroVoice(row.voice, gender),
    voicePitch: Number(row.voice_pitch ?? 1.0),
    voiceRate: Number(row.voice_rate ?? 1.0),
    photoUrl: row.photo_url || (gender === 'female' ? '/assets/bot_avatar_female.png' : '/assets/bot_avatar_male.png'),
    customPhoto: row.custom_photo || null,
    greeting: row.greeting || '',
    systemPrompt: row.system_prompt || '',
    publicKnowledge: row.public_knowledge || '',
    privateKnowledge: row.private_knowledge || '',
    skills: safeParse<string[]>(row.skills_json, []),
    tools: safeParse<string[]>(row.tools_json, ['kb.search', 'memory.recall']),
    kbScopes: safeParse<string[]>(row.kb_scopes_json, ['global']),
    starterQuestions: safeParse<string[]>(row.starter_questions_json, []),
    aliases: safeParse<string[]>(row.aliases_json, buildDefaultAliases(row.name, row.role, row.dept)),
    annualSalary: row.annual_salary != null ? Number(row.annual_salary) : undefined,
    isActive: Boolean(row.is_active),
    isSeeded: Boolean(row.is_seeded),
    x: Number(row.pos_x ?? 600),
    y: Number(row.pos_y ?? 200),
    metadata: safeParse<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class EmployeeRepository {
  public count(): number {
    const row = db.getSqlite().prepare('SELECT COUNT(*) as count FROM employees;').get() as any;
    return Number(row?.count ?? 0);
  }

  public listAll(includeInactive = false): EmployeeRecord[] {
    const sql = includeInactive
      ? 'SELECT * FROM employees ORDER BY clearance_level DESC, name ASC;'
      : 'SELECT * FROM employees WHERE is_active = 1 ORDER BY clearance_level DESC, name ASC;';
    const rows = db.getSqlite().prepare(sql).all() as any[];
    return rows.map(mapRow);
  }

  public getMap(): Record<string, EmployeeRecord> {
    const map: Record<string, EmployeeRecord> = {};
    for (const emp of this.listAll()) {
      map[emp.id] = emp;
    }
    return map;
  }

  public getById(id: string): EmployeeRecord | null {
    const row = db.getSqlite().prepare('SELECT * FROM employees WHERE id = ?;').get(id) as any;
    return row ? mapRow(row) : null;
  }

  public upsert(input: Partial<EmployeeRecord> & { id: string; name: string }): EmployeeRecord {
    const existing = this.getById(input.id);
    const gender = (input.gender || existing?.gender || 'male') as EmployeeRecord['gender'];
    const name = input.name.trim();
    const role = input.role || existing?.role || 'Enterprise Agent';
    const dept = input.dept || existing?.dept || 'Engineering';
    const deptId =
      input.deptId ||
      existing?.deptId ||
      dept.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') ||
      'general';

    const clearanceLevel = Math.min(5, Math.max(1, Number(input.clearanceLevel ?? existing?.clearanceLevel ?? 3)));
    const clearanceLabel =
      (input as any).clearance ||
      input.clearanceLabel ||
      existing?.clearanceLabel ||
      `Tier-${clearanceLevel} Confidential`;

    const voice = enforceEnglishKokoroVoice(input.voice || existing?.voice, gender);
    const aliases =
      Array.isArray(input.aliases) && input.aliases.length > 0
        ? Array.from(new Set(input.aliases.map(a => a.toLowerCase().trim()).filter(Boolean)))
        : existing?.aliases?.length
        ? existing.aliases
        : buildDefaultAliases(name, role, dept);

    const record: EmployeeRecord = {
      id: input.id,
      name,
      role,
      dept,
      deptId,
      reportsTo: input.reportsTo !== undefined ? input.reportsTo : (existing?.reportsTo ?? null),
      clearanceLevel,
      clearanceLabel,
      accentColor: input.accentColor || existing?.accentColor || '#38bdf8',
      thumb: input.thumb || existing?.thumb || (gender === 'female' ? '👩‍💼' : '🤖'),
      gender,
      voice,
      voicePitch: Number(input.voicePitch ?? existing?.voicePitch ?? 1.0),
      voiceRate: Number(input.voiceRate ?? existing?.voiceRate ?? 1.0),
      photoUrl:
        input.photoUrl ||
        existing?.photoUrl ||
        (gender === 'female' ? '/assets/bot_avatar_female.png' : '/assets/bot_avatar_male.png'),
      customPhoto: input.customPhoto !== undefined ? input.customPhoto : (existing?.customPhoto ?? null),
      greeting: input.greeting ?? existing?.greeting ?? `Hello, I am ${name}, ${role}.`,
      systemPrompt:
        input.systemPrompt ??
        existing?.systemPrompt ??
        `You are ${name}, ${role} at Apex Global Technologies. Answer accurately and concisely.`,
      publicKnowledge: input.publicKnowledge ?? existing?.publicKnowledge ?? '',
      privateKnowledge: input.privateKnowledge ?? existing?.privateKnowledge ?? '',
      skills: Array.isArray(input.skills) ? input.skills : (existing?.skills ?? []),
      tools: Array.isArray(input.tools) ? input.tools : (existing?.tools ?? ['kb.search', 'memory.recall']),
      kbScopes: Array.isArray(input.kbScopes) ? input.kbScopes : (existing?.kbScopes ?? ['global', deptId]),
      starterQuestions: Array.isArray(input.starterQuestions)
        ? input.starterQuestions
        : (existing?.starterQuestions ?? []),
      aliases,
      annualSalary: input.annualSalary !== undefined ? input.annualSalary : existing?.annualSalary,
      isActive: input.isActive !== undefined ? input.isActive : (existing?.isActive ?? true),
      isSeeded: input.isSeeded !== undefined ? input.isSeeded : (existing?.isSeeded ?? false),
      x: Number(input.x ?? existing?.x ?? 600),
      y: Number(input.y ?? existing?.y ?? 240),
      metadata: input.metadata ?? existing?.metadata ?? {},
    };

    const now = new Date().toISOString();
    db.getSqlite()
      .prepare(
        `INSERT INTO employees (
          id, name, role, dept, dept_id, reports_to, clearance_level, clearance_label,
          accent_color, thumb, gender, voice, voice_pitch, voice_rate,
          photo_url, custom_photo, greeting, system_prompt,
          public_knowledge, private_knowledge, skills_json, tools_json, kb_scopes_json, starter_questions_json,
          aliases_json, annual_salary, pos_x, pos_y, is_active, is_seeded, metadata_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          role = excluded.role,
          dept = excluded.dept,
          dept_id = excluded.dept_id,
          reports_to = excluded.reports_to,
          clearance_level = excluded.clearance_level,
          clearance_label = excluded.clearance_label,
          accent_color = excluded.accent_color,
          thumb = excluded.thumb,
          gender = excluded.gender,
          voice = excluded.voice,
          voice_pitch = excluded.voice_pitch,
          voice_rate = excluded.voice_rate,
          photo_url = excluded.photo_url,
          custom_photo = excluded.custom_photo,
          greeting = excluded.greeting,
          system_prompt = excluded.system_prompt,
          public_knowledge = excluded.public_knowledge,
          private_knowledge = excluded.private_knowledge,
          skills_json = excluded.skills_json,
          tools_json = excluded.tools_json,
          kb_scopes_json = excluded.kb_scopes_json,
          starter_questions_json = excluded.starter_questions_json,
          aliases_json = excluded.aliases_json,
          annual_salary = excluded.annual_salary,
          pos_x = excluded.pos_x,
          pos_y = excluded.pos_y,
          is_active = excluded.is_active,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at;`
      )
      .run(
        record.id,
        record.name,
        record.role,
        record.dept,
        record.deptId,
        record.reportsTo,
        record.clearanceLevel,
        record.clearanceLabel,
        record.accentColor,
        record.thumb,
        record.gender,
        record.voice,
        record.voicePitch,
        record.voiceRate,
        record.photoUrl,
        record.customPhoto,
        record.greeting,
        record.systemPrompt,
        record.publicKnowledge,
        record.privateKnowledge,
        JSON.stringify(record.skills),
        JSON.stringify(record.tools),
        JSON.stringify(record.kbScopes),
        JSON.stringify(record.starterQuestions),
        JSON.stringify(record.aliases),
        record.annualSalary ?? null,
        record.x,
        record.y,
        record.isActive ? 1 : 0,
        record.isSeeded ? 1 : 0,
        JSON.stringify(record.metadata),
        now
      );

    return this.getById(record.id)!;
  }

  public delete(id: string): boolean {
    // Re-parent direct reports to null before removing
    db.getSqlite().prepare('UPDATE employees SET reports_to = NULL WHERE reports_to = ?;').run(id);
    const res = db.getSqlite().prepare('DELETE FROM employees WHERE id = ?;').run(id);
    return Number(res?.changes ?? 0) > 0;
  }

  public getNewlyHired(): EmployeeRecord[] {
    return this.listAll().filter(e => !e.isSeeded && (e.annualSalary ?? 0) > 0);
  }

  public getHierarchy(rootId = 'emp-ceo-01'): Array<{
    id: string;
    name: string;
    role: string;
    dept: string;
    reports_to: string | null;
    clearance_level: number;
    depth: number;
  }> {
    const sql = `
      WITH RECURSIVE org_tree AS (
        SELECT id, name, role, dept, reports_to, clearance_level, 0 AS depth
        FROM employees
        WHERE id = ?
        UNION ALL
        SELECT e.id, e.name, e.role, e.dept, e.reports_to, e.clearance_level, ot.depth + 1
        FROM employees e
        INNER JOIN org_tree ot ON e.reports_to = ot.id
      )
      SELECT * FROM org_tree ORDER BY depth ASC, name ASC;
    `;
    const rows = db.getSqlite().prepare(sql).all(rootId) as any[];
    if (rows.length > 0) return rows;
    return this.listAll().map(e => ({
      id: e.id,
      name: e.name,
      role: e.role,
      dept: e.dept,
      reports_to: e.reportsTo,
      clearance_level: e.clearanceLevel,
      depth: e.reportsTo ? 1 : 0,
    }));
  }
}

export const employeeRepo = new EmployeeRepository();
