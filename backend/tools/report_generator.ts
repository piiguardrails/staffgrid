import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { automationRepo, GeneratedReportRecord } from '../db/repositories/automation_repo.js';

const REPORTS_DIR = path.resolve(process.cwd(), 'data/reports');

function ensureDir() {
  if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface ReportSection {
  heading: string;
  body: string;
  bullets?: string[];
}

export function createExecutiveReport(opts: {
  taskId?: string | null;
  roomId?: string | null;
  authorId: string;
  authorName: string;
  title: string;
  summary: string;
  sourceTools: string[];
  metrics?: Array<{ label: string; value: string }>;
  sections: ReportSection[];
}): GeneratedReportRecord {
  ensureDir();
  const t0 = Date.now();
  const id = `rpt_${crypto.randomUUID().slice(0, 8)}`;
  const dateLabel = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  const mdLines: string[] = [
    `# ${opts.title}`,
    `> Prepared by **${opts.authorName}** · ${dateLabel} IST`,
    `> Sources: ${opts.sourceTools.join(', ') || 'VirtualDesk Workspace'}`,
    '',
    '## Executive Summary',
    opts.summary,
    '',
  ];

  if (opts.metrics?.length) {
    mdLines.push('## Key Metrics', '| Metric | Value |', '| :--- | :--- |');
    for (const m of opts.metrics) mdLines.push(`| ${m.label} | **${m.value}** |`);
    mdLines.push('');
  }

  for (const sec of opts.sections) {
    mdLines.push(`## ${sec.heading}`, sec.body);
    if (sec.bullets?.length) {
      mdLines.push('');
      for (const b of sec.bullets) mdLines.push(`- ${b}`);
    }
    mdLines.push('');
  }

  const mdContent = mdLines.join('\n');
  const mdPath = path.join(REPORTS_DIR, `${id}.md`);
  const htmlPath = path.join(REPORTS_DIR, `${id}.html`);

  const metricCards = (opts.metrics || [])
    .map(
      m => `<div style="flex:1;min-width:140px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;">
        <div style="font-size:11px;color:#64748b;text-transform:uppercase;">${escapeHtml(m.label)}</div>
        <div style="font-size:20px;font-weight:700;margin-top:4px;color:#0f172a;">${escapeHtml(m.value)}</div>
      </div>`
    )
    .join('');

  const sectionHtml = opts.sections
    .map(
      s => `<section style="margin-top:22px;">
        <h3 style="margin:0 0 8px;font-size:15px;color:#0f172a;border-bottom:1px solid #e2e8f0;padding-bottom:6px;">${escapeHtml(s.heading)}</h3>
        <p style="margin:0 0 8px;font-size:13.5px;line-height:1.6;color:#334155;">${escapeHtml(s.body)}</p>
        ${
          s.bullets?.length
            ? `<ul style="margin:6px 0 0;padding-left:20px;font-size:13.5px;line-height:1.65;color:#334155;">${s.bullets
                .map(b => `<li>${escapeHtml(b)}</li>`)
                .join('')}</ul>`
            : ''
        }
      </section>`
    )
    .join('');

  const htmlContent = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"/><title>${escapeHtml(opts.title)}</title></head>
<body style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#eef2f7;margin:0;padding:28px;color:#0f172a;">
  <article style="max-width:780px;margin:0 auto;background:#ffffff;border:1px solid #dbe2ea;border-radius:14px;overflow:hidden;box-shadow:0 12px 32px rgba(15,23,42,0.08);">
    <header style="background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#ffffff;padding:26px 30px;">
      <div style="font-size:11px;letter-spacing:0.06em;text-transform:uppercase;opacity:0.8;">VirtualDesk Executive Report · ${escapeHtml(id)}</div>
      <h1 style="margin:6px 0 6px;font-size:22px;">${escapeHtml(opts.title)}</h1>
      <div style="font-size:12px;opacity:0.88;">Prepared by ${escapeHtml(opts.authorName)} · ${escapeHtml(dateLabel)} IST · Sources: ${escapeHtml(opts.sourceTools.join(', '))}</div>
    </header>
    <div style="padding:26px 30px;">
      <div style="background:#eff6ff;border-left:4px solid #2563eb;padding:12px 16px;border-radius:6px;font-size:14px;line-height:1.55;color:#1e293b;">
        <strong>Executive Summary:</strong> ${escapeHtml(opts.summary)}
      </div>
      ${metricCards ? `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:18px;">${metricCards}</div>` : ''}
      ${sectionHtml}
    </div>
  </article>
</body></html>`;

  fs.writeFileSync(mdPath, mdContent, 'utf-8');
  fs.writeFileSync(htmlPath, htmlContent, 'utf-8');

  const record = automationRepo.createReport({
    id,
    taskId: opts.taskId || null,
    roomId: opts.roomId || null,
    authorId: opts.authorId,
    authorName: opts.authorName,
    title: opts.title,
    summary: opts.summary,
    sourceTools: opts.sourceTools,
    markdownPath: mdPath,
    htmlPath: htmlPath,
  });

  automationRepo.logAudit({
    employeeId: opts.authorId,
    employeeName: opts.authorName,
    toolId: 'report.generate',
    status: 'success',
    summary: `Generated report "${opts.title}" (${id})`,
    latencyMs: Date.now() - t0,
  });

  return record;
}
