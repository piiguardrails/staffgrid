import { employeeRepo } from '../../db/repositories/employee_repo.js';
import { financeRepo } from '../../db/repositories/finance_repo.js';
import { CapExItem, DepartmentBudget, FinanceDocketPayload } from '../../types/domain.js';

export class FinanceEngine {
  public detectTreasuryRequest(query: string): boolean {
    return /\b(runway|burn\s*rate|cash|balance|treasury|budget|capex|opex|finances|financial|fiscal|p&l|expenditure|fund|capital|can\s+we\s+afford|money\s+left)\b/i.test(
      query || ''
    );
  }

  public detectCapExApprovalRequest(query: string): {
    isApprovalCommand: boolean;
    capexId?: string;
  } {
    const q = (query || '').toLowerCase();
    const isApprove = /\b(approve|authorized|authorise|sign\s*off|proceed\s+with|release\s+budget|confirm\s+budget)\b/i.test(q);
    const hasRef = /\b(capex|gpu|cluster|hardware|equipment|\$[0-9]+|[0-9]+\s*k|[0-9]+,000)\b/i.test(q);
    if (!isApprove || (!hasRef && !q.includes('sarah'))) {
      return { isApprovalCommand: false };
    }
    const idMatch = q.match(/capex-\d{4}-\d+/i);
    return {
      isApprovalCommand: true,
      capexId: idMatch ? idMatch[0].toUpperCase() : 'CAPEX-2026-08',
    };
  }

  public approveCapEx(
    capexId = 'CAPEX-2026-08',
    approver = 'Sarah Jenkins (CFO)'
  ): { success: boolean; item?: CapExItem; message: string } {
    const list = financeRepo.listCapEx();
    let item = list.find(c => c.capexId === capexId || c.capexId.includes(capexId));
    if (!item || item.status === 'APPROVED') {
      item = list.find(c => c.status === 'PENDING');
    }
    if (!item) {
      return { success: false, message: `No pending CapEx requisition matching ${capexId}.` };
    }

    item.status = 'APPROVED';
    item.approvedAt = Date.now();
    item.approvedBy = approver;
    financeRepo.upsertCapEx(item);

    const state = financeRepo.getState();
    financeRepo.updateCashBalance(Math.max(0, state.baseCashBalance - item.amount));
    financeRepo.addTransaction({
      id: `TXN-${Math.floor(1000 + Math.random() * 9000)}`,
      desc: item.title,
      amount: item.amount,
      dept: item.dept,
      date: new Date().toISOString().split('T')[0],
      type: 'CAPEX',
    });

    return {
      success: true,
      item,
      message: `CapEx ${item.capexId} approved: $${item.amount.toLocaleString()} allocated to ${item.dept}.`,
    };
  }

  public getPayrollAdjustment(): {
    additionalMonthlyCost: number;
    hiredEmployees: Array<{ name: string; salary: number; role: string }>;
  } {
    const hired = employeeRepo.getNewlyHired();
    let additionalMonthlyCost = 0;
    const hiredEmployees = hired.map(emp => {
      const salary = emp.annualSalary || 135000;
      additionalMonthlyCost += Math.round(salary / 12);
      return { name: emp.name, salary, role: emp.role };
    });
    return { additionalMonthlyCost, hiredEmployees };
  }

  public generateDocket(noteOverride?: string): FinanceDocketPayload {
    const state = financeRepo.getState();
    const payroll = this.getPayrollAdjustment();
    const monthlyBurnRate = state.baseMonthlyBurn + payroll.additionalMonthlyCost;
    const runwayMonths = Math.max(1, Math.floor(state.baseCashBalance / monthlyBurnRate));
    const runwayHealth: FinanceDocketPayload['runwayHealth'] =
      runwayMonths >= 24 ? 'HEALTHY' : runwayMonths >= 12 ? 'MODERATE' : 'CRITICAL';

    const engSpent = 1420000 + payroll.additionalMonthlyCost * 3;
    const departments: DepartmentBudget[] = [
      {
        deptId: 'eng',
        deptName: 'Engineering & SecOps',
        allocatedBudget: 1800000,
        spentBudget: engSpent,
        utilizationPct: Math.min(100, Math.round((engSpent / 1800000) * 100)),
        headcountCost: 1100000 + payroll.additionalMonthlyCost * 12,
        accentColor: '#38bdf8',
      },
      {
        deptId: 'ops',
        deptName: 'Operations & Cloud',
        allocatedBudget: 900000,
        spentBudget: 558000,
        utilizationPct: 62,
        headcountCost: 520000,
        accentColor: '#10b981',
      },
      {
        deptId: 'hr',
        deptName: 'People Operations',
        allocatedBudget: 450000,
        spentBudget: 247500,
        utilizationPct: 55,
        headcountCost: 280000,
        accentColor: '#f59e0b',
      },
      {
        deptId: 'legal',
        deptName: 'Legal & Statutory Enclave',
        allocatedBudget: 350000,
        spentBudget: 140000,
        utilizationPct: 40,
        headcountCost: 210000,
        accentColor: '#a855f7',
      },
    ];

    const lastHire = payroll.hiredEmployees[payroll.hiredEmployees.length - 1];
    return {
      docketId: 'FIN-2026-Q4',
      title: 'Executive Treasury & Fiscal Governance Docket',
      fiscalQuarter: state.fiscalQuarter,
      totalCashBalance: state.baseCashBalance,
      formattedCashBalance: `$${(state.baseCashBalance / 1_000_000).toFixed(2)}M`,
      monthlyBurnRate,
      formattedBurnRate: `$${(monthlyBurnRate / 1000).toFixed(1)}k / mo`,
      runwayMonths,
      runwayHealth,
      departments,
      capexRequests: financeRepo.listCapEx(),
      recentTransactions: financeRepo.listTransactions(15),
      recommendationNote:
        noteOverride ||
        `Runway stands at ${runwayMonths} months ($${(state.baseCashBalance / 1_000_000).toFixed(2)}M cash, $${(monthlyBurnRate / 1000).toFixed(1)}k/mo burn).`,
      newlyHiredImpact: lastHire
        ? {
            employeeName: lastHire.name,
            annualSalary: lastHire.salary,
            monthlyCost: Math.round(lastHire.salary / 12),
            newBurnRate: monthlyBurnRate,
            newRunwayMonths: runwayMonths,
          }
        : undefined,
    };
  }
}

export const financeEngine = new FinanceEngine();
