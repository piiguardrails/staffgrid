import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { config } from '../config.js';
import { automationRepo, OutboxEmailRecord } from '../db/repositories/automation_repo.js';

const OUTBOX_DIR = path.resolve(process.cwd(), 'data/outbox');

function ensureDir() {
  if (!fs.existsSync(OUTBOX_DIR)) fs.mkdirSync(OUTBOX_DIR, { recursive: true });
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildEmailHtml(subject: string, bodyText: string, fromName: string): string {
  const paragraphs = bodyText
    .split(/\n{2,}/)
    .map(p => `<p style="margin:0 0 12px;line-height:1.55;">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('');

  return `<!DOCTYPE html>
<html><body style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#f3f5f9;padding:24px;color:#0f172a;">
  <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="background:#2563eb;color:#ffffff;padding:16px 22px;">
      <div style="font-size:12px;opacity:0.85;">VirtualDesk · Automated Brief</div>
      <h2 style="margin:4px 0 0;font-size:18px;">${escapeHtml(subject)}</h2>
    </div>
    <div style="padding:22px;font-size:14px;">${paragraphs}</div>
    <div style="padding:12px 22px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
      Prepared by <strong>${escapeHtml(fromName)}</strong> via VirtualDesk
    </div>
  </div>
</body></html>`;
}

export function saveEmailDraft(opts: {
  taskId?: string | null;
  fromEmployeeId: string;
  fromName: string;
  toEmail: string;
  subject: string;
  bodyText: string;
  reportId?: string | null;
}): OutboxEmailRecord {
  ensureDir();
  const bodyHtml = buildEmailHtml(opts.subject, opts.bodyText, opts.fromName);
  const record = automationRepo.createEmail({
    taskId: opts.taskId || null,
    fromEmployeeId: opts.fromEmployeeId,
    fromName: opts.fromName,
    toEmail: opts.toEmail || config.defaultRecipientEmail,
    subject: opts.subject,
    bodyText: opts.bodyText,
    bodyHtml,
    reportId: opts.reportId || null,
    status: 'draft',
    deliveryMode: config.emailWebhookUrl ? 'webhook_ready' : 'local_outbox',
  });

  // Save a browsable HTML preview file on disk too
  fs.writeFileSync(path.join(OUTBOX_DIR, `${record.id}.html`), bodyHtml, 'utf-8');
  return record;
}

/**
 * Approve & deliver an outbox email.
 * - If EMAIL_WEBHOOK_URL is configured, sends a real HTTP POST payload.
 * - Otherwise marks as delivered inside Local Outbox mode (zero setup prototyping!).
 */
export async function dispatchEmail(emailId: string): Promise<OutboxEmailRecord | null> {
  const email = automationRepo.getEmail(emailId);
  if (!email) return null;

  const t0 = Date.now();
  if (config.emailWebhookUrl) {
    try {
      await axios.post(
        config.emailWebhookUrl,
        {
          event: 'virtualdesk.email.send',
          id: email.id,
          from: `${email.fromName} <${config.smtpFrom}>`,
          to: email.toEmail,
          subject: email.subject,
          text: email.bodyText,
          html: email.bodyHtml,
          reportId: email.reportId,
          sentAt: new Date().toISOString(),
        },
        { timeout: 10000 }
      );
      const updated = automationRepo.updateEmailStatus(email.id, 'webhook_sent', 'webhook');
      automationRepo.logAudit({
        employeeId: email.fromEmployeeId,
        employeeName: email.fromName,
        toolId: 'email.send',
        status: 'success',
        summary: `Webhook email sent to ${email.toEmail}: "${email.subject}"`,
        latencyMs: Date.now() - t0,
      });
      return updated;
    } catch (err: any) {
      automationRepo.updateEmailStatus(email.id, 'failed', 'webhook');
      automationRepo.logAudit({
        employeeId: email.fromEmployeeId,
        employeeName: email.fromName,
        toolId: 'email.send',
        status: 'error',
        summary: `Webhook delivery failed: ${err.message}`,
        latencyMs: Date.now() - t0,
      });
      return automationRepo.getEmail(email.id);
    }
  }

  // Safe local mockup delivery (writes JSON + HTML copy in data/outbox/)
  ensureDir();
  fs.writeFileSync(
    path.join(OUTBOX_DIR, `${email.id}.sent.json`),
    JSON.stringify({ ...email, deliveredVia: 'local_outbox', sentAt: new Date().toISOString() }, null, 2),
    'utf-8'
  );
  const updated = automationRepo.updateEmailStatus(email.id, 'sent', 'local_outbox');
  automationRepo.logAudit({
    employeeId: email.fromEmployeeId,
    employeeName: email.fromName,
    toolId: 'email.send',
    status: 'success',
    summary: `Local outbox sent to ${email.toEmail}: "${email.subject}"`,
    latencyMs: Date.now() - t0,
  });
  return updated;
}
