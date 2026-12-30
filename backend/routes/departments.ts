import { Router } from 'express';
import { hrEngine } from '../agents/engines/hr_engine.js';
import { financeEngine } from '../agents/engines/finance_engine.js';
import { systemsEngine } from '../agents/engines/systems_engine.js';

export const departmentsRouter = Router();

// HR & Talent Acquisition
departmentsRouter.get('/hr/docket', (_req, res) => {
  const latest =
    hrEngine.getLatestOpenRequisition() ||
    hrEngine.createRequisitionAndScreen({ roleTitle: 'Full Stack Developer', minExperienceYears: 4 });
  res.json({ success: true, docket: hrEngine.generateDocket(latest) });
});

departmentsRouter.get('/hr/requisitions', (_req, res) => {
  res.json({ success: true, requisitions: hrEngine.listRequisitions() });
});

departmentsRouter.post('/hr/requisition', (req, res) => {
  const { roleTitle, minExperienceYears, department } = req.body || {};
  const created = hrEngine.createRequisitionAndScreen({ roleTitle, minExperienceYears, department });
  res.json({ success: true, requisition: created, docket: hrEngine.generateDocket(created) });
});

departmentsRouter.post('/hr/hire', (req, res) => {
  const { candidateId, reqId } = req.body || {};
  if (!candidateId) return res.status(400).json({ success: false, error: 'candidateId is required.' });
  const result = hrEngine.hireCandidate(candidateId, reqId);
  const financeDocket = financeEngine.generateDocket(
    `Updated payroll after onboarding ${result.employee?.name}.`
  );
  res.json({
    ...result,
    hiringDocket: result.requisition ? hrEngine.generateDocket(result.requisition) : undefined,
    financeDocket,
  });
});

// Finance & Treasury
departmentsRouter.get('/finance/docket', (_req, res) => {
  res.json({ success: true, docket: financeEngine.generateDocket() });
});

departmentsRouter.post('/finance/approve-capex', (req, res) => {
  const { capexId, approver } = req.body || {};
  const result = financeEngine.approveCapEx(capexId, approver);
  res.json({ ...result, docket: financeEngine.generateDocket(result.message) });
});

// Systems & Telemetry
departmentsRouter.get('/systems/docket', (_req, res) => {
  res.json({ success: true, docket: systemsEngine.generateDocket() });
});
