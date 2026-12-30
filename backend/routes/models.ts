import { Router } from 'express';
import { config } from '../config.js';
import { db } from '../db/client.js';
import { employeeRepo } from '../db/repositories/employee_repo.js';
import { getProviderStatus } from '../llm/provider.js';
import { guardrail } from '../guardrails/index.js';

export const modelsRouter = Router();

modelsRouter.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'virtualdesk',
    uptimeSec: Math.round(process.uptime()),
    db: db.getStatus(),
    guardrailMode: guardrail.mode,
    employeeCount: employeeRepo.count(),
    llm: getProviderStatus(),
  });
});

modelsRouter.get('/api/db/status', (_req, res) => {
  res.json({ success: true, ...db.getStatus() });
});

modelsRouter.get('/api/models', (_req, res) => {
  res.json({
    success: true,
    ...getProviderStatus(),
    port: config.port,
    guardrailMode: guardrail.mode,
  });
});
