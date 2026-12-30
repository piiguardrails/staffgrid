import crypto from 'crypto';
import { Router } from 'express';
import { kbRepo } from '../db/repositories/kb_repo.js';
import { employeeRepo } from '../db/repositories/employee_repo.js';
import { listAllTools } from '../agents/tools/registry.js';

export const kbRouter = Router();

kbRouter.get('/kb/docs', (_req, res) => {
  res.json({ success: true, docs: kbRepo.listAll() });
});

kbRouter.post('/kb/doc', (req, res) => {
  const b = req.body || {};
  if (!b.title || !b.content) {
    return res.status(400).json({ success: false, error: 'Fields "title" and "content" are required.' });
  }
  const doc = kbRepo.upsert({
    id: b.id || `kb-${crypto.randomUUID().slice(0, 8)}`,
    title: String(b.title).trim(),
    deptScope: String(b.deptScope || 'global').toLowerCase().trim(),
    minClearanceLevel: Number(b.minClearanceLevel ?? 1),
    tags: Array.isArray(b.tags)
      ? b.tags
      : String(b.tags || '')
          .split(',')
          .map((t: string) => t.trim())
          .filter(Boolean),
    content: String(b.content).trim(),
  });
  res.json({ success: true, doc });
});

kbRouter.delete('/kb/doc/:id', (req, res) => {
  const deleted = kbRepo.delete(req.params.id);
  res.json({ success: deleted });
});

kbRouter.post('/kb/search', (req, res) => {
  const { employeeId, query = '' } = req.body || {};
  const emp = employeeRepo.getById(employeeId);
  if (!emp) return res.status(404).json({ success: false, error: 'Employee not found.' });
  const result = kbRepo.searchForEmployee(emp, String(query), 5);
  res.json({ success: true, employee: emp.name, clearance: emp.clearanceLevel, ...result });
});

kbRouter.get('/tools', (_req, res) => {
  res.json({ success: true, tools: listAllTools() });
});
