import crypto from 'crypto';
import { db } from '../client.js';

export type TaskStatus =
  | 'awaiting_clarification'
  | 'waiting_for_meeting_end'
  | 'scheduled'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type TaskTrigger = 'post_meeting' | 'scheduled' | 'immediate' | 'needs_clarification';
export type TaskType = 'email_summary' | 'email_report' | 'mcp_report';

export interface ScheduledTaskRecord {
  id: string;
  roomId: string | null;
  ownerId: string;
  ownerName: string;
  taskType: TaskType;
  title: string;
  instruction: string;
  recipient: string | null;
  missingFields: string[];
  triggerType: TaskTrigger;
  status: TaskStatus;
  runAt: string | null;
  resultSummary: string | null;
  reportId: string | null;
  outboxId: string | null;
  autoSend: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface OutboxEmailRecord {
  id: string;
  taskId: string | null;
  fromEmployeeId: string;
  fromName: string;
  toEmail: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  reportId: string | null;
  status: 'draft' | 'sent' | 'webhook_sent' | 'failed' | 'cancelled';
  deliveryMode: string;
  sentAt: string | null;
  createdAt: string;
}

export interface GeneratedReportRecord {
  id: string;
  taskId: string | null;
  roomId: string | null;
  authorId: string;
  authorName: string;
  title: string;
  summary: string;
  sourceTools: string[];
  markdownPath: string;
  htmlPath: string;
  createdAt: string;
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: 'builtin' | 'webhook' | 'stdio' | 'http';
  endpoint: string;
  description: string;
  enabled: boolean;
  discoveredTools: Array<{ name: string; description: string }>;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  toolId: string;
  status: 'success' | 'queued' | 'denied' | 'error' | 'approval_required';
  summary: string;
  latencyMs: number;
  createdAt: string;
}

function mapTask(r: any): ScheduledTaskRecord {
  return {
    id: r.id,
    roomId: r.room_id,
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    taskType: r.task_type,
    title: r.title,
    instruction: r.instruction,
    recipient: r.recipient,
    missingFields: JSON.parse(r.missing_fields_json || '[]'),
    triggerType: r.trigger_type,
    status: r.status,
    runAt: r.run_at,
    resultSummary: r.result_summary,
    reportId: r.report_id,
    outboxId: r.outbox_id,
    autoSend: Boolean(r.auto_send),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    completedAt: r.completed_at,
  };
}

function mapEmail(r: any): OutboxEmailRecord {
  return {
    id: r.id,
    taskId: r.task_id,
    fromEmployeeId: r.from_employee_id,
    fromName: r.from_name,
    toEmail: r.to_email,
    subject: r.subject,
    bodyText: r.body_text,
    bodyHtml: r.body_html,
    reportId: r.report_id,
    status: r.status,
    deliveryMode: r.delivery_mode,
    sentAt: r.sent_at,
    createdAt: r.created_at,
  };
}

function mapReport(r: any): GeneratedReportRecord {
  return {
    id: r.id,
    taskId: r.task_id,
    roomId: r.room_id,
    authorId: r.author_id,
    authorName: r.author_name,
    title: r.title,
    summary: r.summary,
    sourceTools: JSON.parse(r.source_tools_json || '[]'),
    markdownPath: r.markdown_path,
    htmlPath: r.html_path,
    createdAt: r.created_at,
  };
}

function mapMcp(r: any): McpServerRecord {
  return {
    id: r.id,
    name: r.name,
    transport: r.transport,
    endpoint: r.endpoint,
    description: r.description,
    enabled: Boolean(r.enabled),
    discoveredTools: JSON.parse(r.discovered_tools_json || '[]'),
    lastSyncedAt: r.last_synced_at,
    createdAt: r.created_at,
  };
}

export class AutomationRepository {
  /* -------- SCHEDULED TASKS / COMMITMENTS -------- */
  public createTask(input: Omit<ScheduledTaskRecord, 'id' | 'createdAt' | 'updatedAt' | 'completedAt' | 'resultSummary' | 'reportId' | 'outboxId'> & { id?: string }): ScheduledTaskRecord {
    const id = input.id || `tsk_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.getSqlite()
      .prepare(
        `INSERT INTO scheduled_tasks (
          id, room_id, owner_id, owner_name, task_type, title, instruction, recipient,
          missing_fields_json, trigger_type, status, run_at, auto_send, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.roomId,
        input.ownerId,
        input.ownerName,
        input.taskType,
        input.title,
        input.instruction,
        input.recipient,
        JSON.stringify(input.missingFields || []),
        input.triggerType,
        input.status,
        input.runAt,
        input.autoSend ? 1 : 0,
        now,
        now
      );
    return this.getTask(id)!;
  }

  public getTask(id: string): ScheduledTaskRecord | null {
    const r = db.getSqlite().prepare('SELECT * FROM scheduled_tasks WHERE id = ?;').get(id) as any;
    return r ? mapTask(r) : null;
  }

  public listTasks(limit = 50): ScheduledTaskRecord[] {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC LIMIT ?;')
      .all(limit) as any[];
    return rows.map(mapTask);
  }

  public findLatestAwaitingClarification(roomId?: string | null): ScheduledTaskRecord | null {
    const r = (roomId
      ? db
          .getSqlite()
          .prepare(
            "SELECT * FROM scheduled_tasks WHERE status = 'awaiting_clarification' AND (room_id = ? OR room_id IS NULL) ORDER BY created_at DESC LIMIT 1;"
          )
          .get(roomId)
      : db
          .getSqlite()
          .prepare("SELECT * FROM scheduled_tasks WHERE status = 'awaiting_clarification' ORDER BY created_at DESC LIMIT 1;")
          .get()) as any;
    return r ? mapTask(r) : null;
  }

  public listWaitingForMeetingEnd(roomId?: string | null): ScheduledTaskRecord[] {
    const rows = (roomId
      ? db
          .getSqlite()
          .prepare(
            "SELECT * FROM scheduled_tasks WHERE status = 'waiting_for_meeting_end' AND (room_id = ? OR room_id IS NULL) ORDER BY created_at ASC;"
          )
          .all(roomId)
      : db
          .getSqlite()
          .prepare("SELECT * FROM scheduled_tasks WHERE status = 'waiting_for_meeting_end' ORDER BY created_at ASC;")
          .all()) as any[];
    return rows.map(mapTask);
  }

  public listDueScheduled(nowIso = new Date().toISOString()): ScheduledTaskRecord[] {
    const rows = db
      .getSqlite()
      .prepare(
        "SELECT * FROM scheduled_tasks WHERE status = 'scheduled' AND run_at IS NOT NULL AND run_at <= ? ORDER BY run_at ASC;"
      )
      .all(nowIso) as any[];
    return rows.map(mapTask);
  }

  public updateTask(id: string, patch: Partial<ScheduledTaskRecord>): ScheduledTaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    const m = { ...existing, ...patch };
    const now = new Date().toISOString();
    db.getSqlite()
      .prepare(
        `UPDATE scheduled_tasks SET
          recipient = ?, missing_fields_json = ?, trigger_type = ?, status = ?,
          run_at = ?, result_summary = ?, report_id = ?, outbox_id = ?,
          auto_send = ?, updated_at = ?, completed_at = ?
         WHERE id = ?;`
      )
      .run(
        m.recipient,
        JSON.stringify(m.missingFields || []),
        m.triggerType,
        m.status,
        m.runAt,
        m.resultSummary,
        m.reportId,
        m.outboxId,
        m.autoSend ? 1 : 0,
        now,
        m.completedAt,
        id
      );
    return this.getTask(id);
  }

  /* -------- OUTBOX EMAILS -------- */
  public createEmail(input: Omit<OutboxEmailRecord, 'id' | 'createdAt' | 'sentAt'>): OutboxEmailRecord {
    const id = `eml_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.getSqlite()
      .prepare(
        `INSERT INTO outbox_emails (
          id, task_id, from_employee_id, from_name, to_email, subject,
          body_text, body_html, report_id, status, delivery_mode, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.taskId,
        input.fromEmployeeId,
        input.fromName,
        input.toEmail,
        input.subject,
        input.bodyText,
        input.bodyHtml,
        input.reportId,
        input.status,
        input.deliveryMode,
        now
      );
    return this.getEmail(id)!;
  }

  public getEmail(id: string): OutboxEmailRecord | null {
    const r = db.getSqlite().prepare('SELECT * FROM outbox_emails WHERE id = ?;').get(id) as any;
    return r ? mapEmail(r) : null;
  }

  public listEmails(limit = 40): OutboxEmailRecord[] {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM outbox_emails ORDER BY created_at DESC LIMIT ?;')
      .all(limit) as any[];
    return rows.map(mapEmail);
  }

  public updateOutboxEmail(id: string, patch: { toEmail?: string; subject?: string; bodyText?: string }): OutboxEmailRecord | null {
    const existing = this.getEmail(id);
    if (!existing) return null;
    const m = { ...existing, ...patch };
    db.getSqlite()
      .prepare('UPDATE outbox_emails SET to_email = ?, subject = ?, body_text = ? WHERE id = ?;')
      .run(m.toEmail, m.subject, m.bodyText, id);
    return this.getEmail(id);
  }

  public updateEmailStatus(id: string, status: OutboxEmailRecord['status'], deliveryMode?: string): OutboxEmailRecord | null {
    const existing = this.getEmail(id);
    if (!existing) return null;
    const sentAt = status === 'sent' || status === 'webhook_sent' ? new Date().toISOString() : existing.sentAt;
    db.getSqlite()
      .prepare('UPDATE outbox_emails SET status = ?, delivery_mode = ?, sent_at = ? WHERE id = ?;')
      .run(status, deliveryMode || existing.deliveryMode, sentAt, id);
    return this.getEmail(id);
  }

  /* -------- GENERATED REPORTS -------- */
  public createReport(input: Omit<GeneratedReportRecord, 'id' | 'createdAt'> & { id?: string }): GeneratedReportRecord {
    const id = input.id || `rpt_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.getSqlite()
      .prepare(
        `INSERT INTO generated_reports (
          id, task_id, room_id, author_id, author_name, title, summary,
          source_tools_json, markdown_path, html_path, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.taskId,
        input.roomId,
        input.authorId,
        input.authorName,
        input.title,
        input.summary,
        JSON.stringify(input.sourceTools || []),
        input.markdownPath,
        input.htmlPath,
        now
      );
    return this.getReport(id)!;
  }

  public getReport(id: string): GeneratedReportRecord | null {
    const r = db.getSqlite().prepare('SELECT * FROM generated_reports WHERE id = ?;').get(id) as any;
    return r ? mapReport(r) : null;
  }

  public listReports(limit = 30): GeneratedReportRecord[] {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM generated_reports ORDER BY created_at DESC LIMIT ?;')
      .all(limit) as any[];
    return rows.map(mapReport);
  }

  /* -------- MCP SERVERS -------- */
  public upsertMcpServer(server: Omit<McpServerRecord, 'createdAt'>): McpServerRecord {
    const now = new Date().toISOString();
    db.getSqlite()
      .prepare(
        `INSERT INTO mcp_servers (
          id, name, transport, endpoint, description, enabled, discovered_tools_json, last_synced_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          transport = excluded.transport,
          endpoint = excluded.endpoint,
          description = excluded.description,
          enabled = excluded.enabled,
          discovered_tools_json = excluded.discovered_tools_json,
          last_synced_at = excluded.last_synced_at;`
      )
      .run(
        server.id,
        server.name,
        server.transport,
        server.endpoint,
        server.description,
        server.enabled ? 1 : 0,
        JSON.stringify(server.discoveredTools || []),
        server.lastSyncedAt,
        now
      );
    const r = db.getSqlite().prepare('SELECT * FROM mcp_servers WHERE id = ?;').get(server.id) as any;
    return mapMcp(r);
  }

  public listMcpServers(): McpServerRecord[] {
    const rows = db.getSqlite().prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC;').all() as any[];
    return rows.map(mapMcp);
  }

  public deleteMcpServer(id: string): boolean {
    const res = db.getSqlite().prepare('DELETE FROM mcp_servers WHERE id = ?;').run(id);
    return Number(res?.changes ?? 0) > 0;
  }

  /* -------- AUDIT LOG -------- */
  public logAudit(entry: Omit<AuditLogRecord, 'id' | 'createdAt'>): void {
    db.getSqlite()
      .prepare(
        `INSERT INTO tool_audit_log (id, employee_id, employee_name, tool_id, status, summary, latency_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        `aud_${crypto.randomUUID().slice(0, 8)}`,
        entry.employeeId,
        entry.employeeName,
        entry.toolId,
        entry.status,
        entry.summary,
        entry.latencyMs,
        new Date().toISOString()
      );
  }

  public listAuditLogs(limit = 50): AuditLogRecord[] {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM tool_audit_log ORDER BY created_at DESC LIMIT ?;')
      .all(limit) as any[];
    return rows.map(r => ({
      id: r.id,
      employeeId: r.employee_id,
      employeeName: r.employee_name,
      toolId: r.tool_id,
      status: r.status,
      summary: r.summary,
      latencyMs: Number(r.latency_ms),
      createdAt: r.created_at,
    }));
  }
}

export const automationRepo = new AutomationRepository();
