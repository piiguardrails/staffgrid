import fs from 'fs';
import { Router } from 'express';
import { automationRepo } from '../db/repositories/automation_repo.js';
import { meetingRepo } from '../db/repositories/meeting_repo.js';
import { callMcpServer, ensureBuiltinMcpServer, registerMcpServer } from '../mcp/mcp_hub.js';
import { dispatchEmail } from '../tools/email_service.js';
import { executeCommitment, getLiveAlerts, onMeetingEnded } from '../agents/commitments.js';

export const automationRouter = Router();

/* -------- COMMITMENTS & SCHEDULER -------- */
automationRouter.get('/commitments', (_req, res) => {
  res.json({ success: true, tasks: automationRepo.listTasks(60) });
});

automationRouter.get('/commitments/alerts', (req, res) => {
  const since = typeof req.query.since === 'string' ? req.query.since : undefined;
  res.json({ success: true, alerts: getLiveAlerts(since) });
});

automationRouter.post('/commitments/:id/run', async (req, res) => {
  const task = automationRepo.getTask(req.params.id);
  if (!task) return res.status(404).json({ success: false, error: 'Task not found.' });
  const result = await executeCommitment(task);
  res.json({ success: true, ...result });
});

automationRouter.post('/commitments/:id/cancel', (req, res) => {
  const updated = automationRepo.updateTask(req.params.id, { status: 'cancelled' });
  if (!updated) return res.status(404).json({ success: false, error: 'Task not found.' });
  res.json({ success: true, task: updated });
});

/* -------- END MEETING EVENT (triggers post-meeting commitments!) -------- */
automationRouter.post('/meetings/:id/end', async (req, res) => {
  const roomId = req.params.id;
  meetingRepo.updateRoom(roomId, { status: 'concluded' });
  const executed = await onMeetingEnded(roomId);
  res.json({
    success: true,
    roomId,
    triggeredCount: executed.length,
    executed,
  });
});

/* -------- EMAIL OUTBOX -------- */
automationRouter.get('/outbox', (_req, res) => {
  res.json({ success: true, emails: automationRepo.listEmails(50) });
});

automationRouter.post('/outbox/:id/send', async (req, res) => {
  const sent = await dispatchEmail(req.params.id);
  if (!sent) return res.status(404).json({ success: false, error: 'Email not found.' });
  res.json({ success: true, email: sent });
});

automationRouter.post('/outbox/:id/cancel', (req, res) => {
  const updated = automationRepo.updateEmailStatus(req.params.id, 'cancelled');
  if (!updated) return res.status(404).json({ success: false, error: 'Email not found.' });
  res.json({ success: true, email: updated });
});

/* -------- GENERATED REPORTS -------- */
automationRouter.get('/reports', (_req, res) => {
  res.json({ success: true, reports: automationRepo.listReports(40) });
});

automationRouter.get('/reports/:id/download', (req, res) => {
  const report = automationRepo.getReport(req.params.id);
  if (!report) return res.status(404).json({ success: false, error: 'Report not found.' });
  const format = req.query.format === 'md' ? 'md' : 'html';
  const filePath = format === 'md' ? report.markdownPath : report.htmlPath;
  if (!fs.existsSync(filePath)) return res.status(404).json({ success: false, error: 'Report file missing.' });
  if (format === 'html') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.sendFile(filePath);
  }
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${report.id}.md"`);
  return res.sendFile(filePath);
});

/* -------- MCP / WEBHOOK HUB -------- */
automationRouter.get('/mcp/servers', (_req, res) => {
  ensureBuiltinMcpServer();
  res.json({ success: true, servers: automationRepo.listMcpServers() });
});

automationRouter.post('/mcp/servers', (req, res) => {
  const { name, transport = 'webhook', endpoint, description, tools } = req.body || {};
  if (!name || !endpoint) {
    return res.status(400).json({ success: false, error: 'Fields "name" and "endpoint" are required.' });
  }
  const server = registerMcpServer({ name, transport, endpoint, description, tools });
  res.json({ success: true, server });
});

automationRouter.delete('/mcp/servers/:id', (req, res) => {
  const deleted = automationRepo.deleteMcpServer(req.params.id);
  res.json({ success: deleted });
});

automationRouter.post('/mcp/call', async (req, res) => {
  const { serverId = 'mcp-builtin-ops', toolName = 'get_ops_snapshot', args = {} } = req.body || {};
  const out = await callMcpServer(serverId, toolName, args);
  res.json({ success: out.ok, ...out });
});

/* -------- AUDIT LOG -------- */
automationRouter.get('/audit', (_req, res) => {
  res.json({ success: true, logs: automationRepo.listAuditLogs(80) });
});
