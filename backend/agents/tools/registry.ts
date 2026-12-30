import { employeeRepo } from '../../db/repositories/employee_repo.js';
import { kbRepo } from '../../db/repositories/kb_repo.js';
import { meetingRepo } from '../../db/repositories/meeting_repo.js';
import { memoryManager } from '../../memory/memory_manager.js';
import { EmployeeRecord, FinanceDocketPayload, SystemsDocketPayload, ToolCallTrace } from '../../types/domain.js';
import { financeEngine } from '../engines/finance_engine.js';
import { systemsEngine } from '../engines/systems_engine.js';

export interface ToolDefinition {
  id: string;
  label: string;
  description: string;
  minClearance: number;
  keywords: RegExp;
  execute: (emp: EmployeeRecord, query: string, ctx?: { roomId?: string }) => Promise<{
    summary: string;
    data: unknown;
    financeDocket?: FinanceDocketPayload;
    systemsDocket?: SystemsDocketPayload;
    kbDocs?: Array<{ id: string; title: string; deptScope: string; minClearanceLevel: number; content: string }>;
    deniedScopes?: string[];
    memoryCount?: number;
  }>;
}

export const TOOL_REGISTRY: Record<string, ToolDefinition> = {
  'treasury.read': {
    id: 'treasury.read',
    label: 'Treasury Ledger',
    description: 'Read live cash balance, burn rate, runway, and pending CapEx items.',
    minClearance: 4,
    keywords: /\b(cash|runway|burn|budget|treasury|capex|opex|afford|cost|spend|gpu|financial|fiscal|balance|payroll|money|fund|65k|\$)\b/i,
    execute: async () => {
      const docket = financeEngine.generateDocket();
      const pending = docket.capexRequests.filter(c => c.status === 'PENDING');
      return {
        summary: `Cash ${docket.formattedCashBalance}, burn ${docket.formattedBurnRate}, runway ${docket.runwayMonths} mo (${pending.length} pending CapEx).`,
        data: docket,
        financeDocket: docket,
      };
    },
  },
  'capex.approve': {
    id: 'capex.approve',
    label: 'CapEx Authorization',
    description: 'Authorize pending CapEx requisitions under CFO limit.',
    minClearance: 4,
    keywords: /\b(approve\s+capex|authorize\s+capex|release\s+budget)\b/i,
    execute: async (emp, query) => {
      const m = query.match(/capex-\d{4}-\d+/i);
      const res = financeEngine.approveCapEx(m ? m[0].toUpperCase() : undefined, `${emp.name} (${emp.role})`);
      return {
        summary: res.message,
        data: res,
        financeDocket: financeEngine.generateDocket(res.message),
      };
    },
  },
  'hr.directory': {
    id: 'hr.directory',
    label: 'Org Directory',
    description: 'Inspect live employee roster, roles, and department breakdown.',
    minClearance: 2,
    keywords: /\b(team|roster|employee|employees|headcount|staff|who|org|hiring|hire|candidate|role|department|salary|onboarding)\b/i,
    execute: async () => {
      const all = employeeRepo.listAll();
      const newlyHired = employeeRepo.getNewlyHired();
      return {
        summary: `${all.length} active virtual employees (${newlyHired.length} newly hired); 142 total org headcount.`,
        data: { count: all.length, names: all.map(e => `${e.name} (${e.role})`) },
      };
    },
  },
  'systems.diagnostics': {
    id: 'systems.diagnostics',
    label: 'Cluster Diagnostics',
    description: 'Read live CPU, RAM, uptime, guardrail mode, and model telemetry.',
    minClearance: 3,
    keywords: /\b(cluster|gpu|latency|speed|memory|ram|cpu|uptime|health|telemetry|diagnostics|system|infra|infrastructure|server|node|onnx|model|performance|capex|upgrade|65k)\b/i,
    execute: async () => {
      const docket = systemsEngine.generateDocket();
      return {
        summary: `${docket.clusterStatus} on ${docket.nodeHostname}: ${docket.cpuCores} cores, ${docket.usedMemoryPct}% RAM, uptime ${docket.uptimeHours}h.`,
        data: docket,
        systemsDocket: docket,
      };
    },
  },
  'compliance.check': {
    id: 'compliance.check',
    label: 'Compliance & Privacy Gate',
    description: 'Verify DPDP, GDPR, NDA, local-processing, and breach SLA rules.',
    minClearance: 3,
    keywords: /\b(legal|compliance|dpdp|gdpr|hipaa|nda|privacy|risk|breach|audit|policy|sovereignty|local|gpu|cluster|boundary|license|revenue|20m|data)\b/i,
    execute: async emp => {
      const res = kbRepo.searchForEmployee(emp, 'legal gdpr dpdp nda privacy compliance local', 2);
      return {
        summary: `Checked ${res.docs.length} statutory compliance rules: sovereign local boundary required, 6-hour breach SLA.`,
        data: res.docs.map(d => ({ title: d.title, content: d.content })),
        kbDocs: res.docs,
      };
    },
  },
  'kb.search': {
    id: 'kb.search',
    label: 'Department Knowledge Base',
    description: 'Search knowledge base documents scoped to employee clearance & departments.',
    minClearance: 1,
    keywords: /.+/s,
    execute: async (emp, query) => {
      const res = kbRepo.searchForEmployee(emp, query, 3);
      return {
        summary: res.docs.length > 0
          ? `Found ${res.docs.length} KB doc(s): ${res.docs.map(d => d.title).join(', ')}.`
          : 'No matching authorized KB docs.',
        data: res.docs.map(d => ({ title: d.title, content: d.content })),
        kbDocs: res.docs,
        deniedScopes: res.deniedScopes,
      };
    },
  },
  'memory.recall': {
    id: 'memory.recall',
    label: 'Encrypted Memory Vault',
    description: 'Recall AES-256-GCM encrypted episodic/team/public memories.',
    minClearance: 1,
    keywords: /.+/s,
    execute: async (emp, query) => {
      const hits = await memoryManager
        .recallMemories({
          query,
          employeeId: emp.id,
          teamId: emp.deptId,
          topK: 3,
          minScore: 0.2,
        })
        .catch(() => []);
      return {
        summary: hits.length > 0 ? `Recalled ${hits.length} encrypted memory item(s).` : 'No relevant past memories.',
        data: hits.map(h => h.memory.content),
        memoryCount: hits.length,
      };
    },
  },
  'meeting.action_item': {
    id: 'meeting.action_item',
    label: 'Action Item Tracker',
    description: 'Persist an owner action item into the active meeting recap.',
    minClearance: 1,
    keywords: /\b(action\s+item|assign|follow\s*up|todo|task|wrap\s*up|commit)\b/i,
    execute: async (emp, query, ctx) => {
      if (!ctx?.roomId) {
        return { summary: 'No active meeting room ID to persist action item.', data: null };
      }
      const id = meetingRepo.createActionItem({
        roomId: ctx.roomId,
        assignedTo: emp.id,
        taskTitle: `${emp.name.split(' ')[0]}: ${query.slice(0, 80)}`,
        taskDescription: query,
        priority: 'medium',
        status: 'pending',
      });
      return { summary: `Saved action item ${id} for ${emp.name}.`, data: { id } };
    },
  },
};

export function listAllTools() {
  return Object.values(TOOL_REGISTRY).map(t => ({
    id: t.id,
    label: t.label,
    description: t.description,
    minClearance: t.minClearance,
  }));
}

export function canEmployeeUseTool(emp: EmployeeRecord, toolId: string): { allowed: boolean; reason?: string } {
  const def = TOOL_REGISTRY[toolId];
  if (!def) return { allowed: false, reason: 'Unknown tool' };
  if (!(emp.tools || []).includes(toolId)) {
    return { allowed: false, reason: `Tool "${toolId}" is not assigned to ${emp.name}.` };
  }
  if (emp.clearanceLevel < def.minClearance) {
    return {
      allowed: false,
      reason: `Requires Tier-${def.minClearance} clearance (${emp.name} is Tier-${emp.clearanceLevel}).`,
    };
  }
  return { allowed: true };
}

export async function runAuthorizedToolsForQuery(
  emp: EmployeeRecord,
  query: string,
  ctx?: { roomId?: string }
): Promise<{
  traces: ToolCallTrace[];
  contextLines: string[];
  kbSources: Array<{ id: string; title: string; deptScope: string; minClearanceLevel: number }>;
  deniedScopes: string[];
  memoryCount: number;
  financeDocket?: FinanceDocketPayload;
  systemsDocket?: SystemsDocketPayload;
}> {
  const traces: ToolCallTrace[] = [];
  const contextLines: string[] = [];
  const kbMap = new Map<string, { id: string; title: string; deptScope: string; minClearanceLevel: number }>();
  const deniedSet = new Set<string>();
  let memoryCount = 0;
  let financeDocket: FinanceDocketPayload | undefined;
  let systemsDocket: SystemsDocketPayload | undefined;

  const candidates = Object.values(TOOL_REGISTRY).filter(def => {
    if (!def.keywords.test(query)) return false;
    if (def.id === 'capex.approve' || def.id === 'meeting.action_item') return false;
    return true;
  });

  // Execute all authorized tools in parallel for real-time speed
  await Promise.all(
    candidates.map(async def => {
      const perm = canEmployeeUseTool(emp, def.id);
      if (!perm.allowed) {
        if (['treasury.read', 'systems.diagnostics', 'compliance.check'].includes(def.id)) {
          traces.push({ toolId: def.id, allowed: false, summary: 'Access restricted', latencyMs: 0, reason: perm.reason });
        }
        return;
      }

      const t0 = Date.now();
      const out = await def.execute(emp, query, ctx);
      traces.push({ toolId: def.id, allowed: true, summary: out.summary, latencyMs: Date.now() - t0 });

      if (out.financeDocket) financeDocket = out.financeDocket;
      if (out.systemsDocket) systemsDocket = out.systemsDocket;
      if (out.memoryCount) memoryCount += out.memoryCount;
      if (out.deniedScopes) out.deniedScopes.forEach(s => deniedSet.add(s));
      if (out.kbDocs) {
        for (const d of out.kbDocs) {
          kbMap.set(d.id, { id: d.id, title: d.title, deptScope: d.deptScope, minClearanceLevel: d.minClearanceLevel });
          contextLines.push(`[KB:${d.title}] ${d.content}`);
        }
      }
      if (def.id === 'treasury.read' || def.id === 'systems.diagnostics' || def.id === 'hr.directory') {
        contextLines.push(`[TOOL:${def.id}] ${out.summary}`);
      }
      if (def.id === 'memory.recall' && Array.isArray(out.data) && out.data.length > 0) {
        contextLines.push(`[MEMORY] ${(out.data as string[]).slice(0, 2).join(' | ')}`);
      }
    })
  );

  return {
    traces,
    contextLines,
    kbSources: Array.from(kbMap.values()),
    deniedScopes: Array.from(deniedSet),
    memoryCount,
    financeDocket,
    systemsDocket,
  };
}
