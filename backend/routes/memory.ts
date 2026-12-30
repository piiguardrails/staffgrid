import { Router } from 'express';
import { memoryManager } from '../memory/memory_manager.js';

export const memoryRouter = Router();

memoryRouter.post('/store', async (req, res) => {
  try {
    const { text, employeeId = 'emp-ceo-01', teamId = 'executive', scope = 'private', memoryType = 'semantic', importance, maskPii } = req.body || {};
    const item = await memoryManager.storeMemory({ text, employeeId, teamId, scope, memoryType, importance, maskPii });
    res.json({ success: true, memory: item });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

memoryRouter.post('/recall', async (req, res) => {
  try {
    const { query, employeeId = 'emp-ceo-01', teamId = 'executive', scopes, memoryType, topK, minScore } = req.body || {};
    const results = await memoryManager.recallMemories({ query: query || '', employeeId, teamId, scopes, memoryType, topK, minScore });
    res.json({ success: true, count: results.length, memories: results });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

memoryRouter.delete('/:id', async (req, res) => {
  const deleted = await memoryManager.deleteMemory(req.params.id);
  res.json({ success: deleted });
});

memoryRouter.get('/stats', async (_req, res) => {
  res.json({ success: true, ...(await memoryManager.getStats()) });
});

memoryRouter.post('/migrate', async (req, res) => {
  const { connectionString } = req.body || {};
  if (!connectionString) {
    return res.status(400).json({ success: false, error: 'connectionString is required.' });
  }
  try {
    const result = await memoryManager.migrateToPostgres(connectionString);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
