import axios from 'axios';
import { automationRepo, McpServerRecord } from '../db/repositories/automation_repo.js';
import { employeeRepo } from '../db/repositories/employee_repo.js';
import { financeEngine } from '../agents/engines/finance_engine.js';
import { systemsEngine } from '../agents/engines/systems_engine.js';

export function ensureBuiltinMcpServer() {
  const existing = automationRepo.listMcpServers().find(s => s.id === 'mcp-builtin-ops');
  if (existing) return existing;
  return automationRepo.upsertMcpServer({
    id: 'mcp-builtin-ops',
    name: 'Apex Operations MCP (Built-in Mock)',
    transport: 'builtin',
    endpoint: 'internal://apex-ops',
    description: 'Zero-setup simulated MCP server returning live org KPIs, SLA metrics, finance runway, and system telemetry.',
    enabled: true,
    discoveredTools: [
      { name: 'get_ops_snapshot', description: 'Live SLA uptime, open tickets, deployment velocity, and risk alerts.' },
      { name: 'get_executive_kpis', description: 'Combined treasury runway, headcount, and cluster telemetry.' },
    ],
    lastSyncedAt: new Date().toISOString(),
  });
}

export async function callMcpServer(
  serverId: string,
  toolName: string,
  args: Record<string, unknown> = {},
  caller = { id: 'emp-vishal-01', name: 'Vishal Prajapati' }
): Promise<{ ok: boolean; source: string; data: any }> {
  ensureBuiltinMcpServer();
  const t0 = Date.now();
  const server = automationRepo.listMcpServers().find(s => s.id === serverId);
  if (!server || !server.enabled) {
    automationRepo.logAudit({
      employeeId: caller.id,
      employeeName: caller.name,
      toolId: `mcp.${serverId}.${toolName}`,
      status: 'error',
      summary: 'MCP server not found or disabled',
      latencyMs: Date.now() - t0,
    });
    return { ok: false, source: serverId, data: { error: 'MCP server unavailable' } };
  }

  // Built-in zero-setup mock MCP data (derived from real live VirtualDesk repos!)
  if (server.transport === 'builtin') {
    const fin = financeEngine.generateDocket();
    const sys = systemsEngine.generateDocket();
    const employees = employeeRepo.listAll();
    const data =
      toolName === 'get_executive_kpis'
        ? {
            cashBalance: fin.formattedCashBalance,
            monthlyBurn: fin.formattedBurnRate,
            runwayMonths: fin.runwayMonths,
            activeVirtualEmployees: employees.length,
            clusterStatus: sys.clusterStatus,
            memoryUsedPct: sys.usedMemoryPct,
            openCapEx: fin.capexRequests.filter(c => c.status === 'PENDING').length,
          }
        : {
            slaUptimePct: 99.94,
            openIncidents: 0,
            p99LatencyMs: 14.2,
            deploysThisWeek: 11,
            openSupportTickets: 6,
            topRisk: 'Peak demo latency until CAPEX-2026-08 GPU upgrade ships',
            generatedAt: new Date().toISOString(),
          };
    automationRepo.logAudit({
      employeeId: caller.id,
      employeeName: caller.name,
      toolId: `mcp.${server.id}.${toolName}`,
      status: 'success',
      summary: `Fetched ${toolName} from ${server.name}`,
      latencyMs: Date.now() - t0,
    });
    return { ok: true, source: server.name, data };
  }

  // Custom Webhook / HTTP MCP Endpoint (works with webhook.site, n8n, or any REST tool!)
  try {
    const res = await axios.post(
      server.endpoint,
      { tool: toolName, arguments: args, caller: caller.name, timestamp: new Date().toISOString() },
      { timeout: 8000 }
    );
    automationRepo.logAudit({
      employeeId: caller.id,
      employeeName: caller.name,
      toolId: `mcp.${server.id}.${toolName}`,
      status: 'success',
      summary: `Called HTTP/Webhook MCP ${server.name}`,
      latencyMs: Date.now() - t0,
    });
    return { ok: true, source: server.name, data: res.data };
  } catch (err: any) {
    automationRepo.logAudit({
      employeeId: caller.id,
      employeeName: caller.name,
      toolId: `mcp.${server.id}.${toolName}`,
      status: 'error',
      summary: `HTTP MCP error: ${err.message}`,
      latencyMs: Date.now() - t0,
    });
    return { ok: false, source: server.name, data: { error: err.message } };
  }
}

export function registerMcpServer(input: {
  id?: string;
  name: string;
  transport: McpServerRecord['transport'];
  endpoint: string;
  description?: string;
  tools?: Array<{ name: string; description: string }>;
}): McpServerRecord {
  const id = input.id || `mcp-${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  return automationRepo.upsertMcpServer({
    id,
    name: input.name,
    transport: input.transport,
    endpoint: input.endpoint,
    description: input.description || '',
    enabled: true,
    discoveredTools: input.tools || [{ name: 'invoke', description: 'Invoke remote webhook/MCP endpoint.' }],
    lastSyncedAt: new Date().toISOString(),
  });
}
