import { db } from '../client.js';
import { CapExItem, FinancialTransaction } from '../../types/domain.js';

export interface FinanceState {
  baseCashBalance: number;
  baseMonthlyBurn: number;
  fiscalQuarter: string;
}

export class FinanceRepository {
  public isInitialized(): boolean {
    const row = db.getSqlite().prepare('SELECT COUNT(*) as count FROM finance_state;').get() as any;
    return Number(row?.count ?? 0) > 0;
  }

  public initializeFromSeed(
    treasury: {
      baseCashBalance: number;
      baseMonthlyBurn: number;
      capexRequests: CapExItem[];
      transactions: FinancialTransaction[];
    },
    fiscalQuarter: string
  ): void {
    const sqlite = db.getSqlite();
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO finance_state (id, base_cash_balance, base_monthly_burn, fiscal_quarter, updated_at)
         VALUES (1, ?, ?, ?, ?);`
      )
      .run(treasury.baseCashBalance, treasury.baseMonthlyBurn, fiscalQuarter, new Date().toISOString());

    for (const item of treasury.capexRequests) {
      this.upsertCapEx(item);
    }
    for (const tx of treasury.transactions) {
      this.addTransaction(tx);
    }
  }

  public getState(): FinanceState {
    const row = db.getSqlite().prepare('SELECT * FROM finance_state WHERE id = 1;').get() as any;
    if (!row) {
      return { baseCashBalance: 4200000, baseMonthlyBurn: 150000, fiscalQuarter: 'Q4 2026' };
    }
    return {
      baseCashBalance: Number(row.base_cash_balance),
      baseMonthlyBurn: Number(row.base_monthly_burn),
      fiscalQuarter: row.fiscal_quarter || 'Q4 2026',
    };
  }

  public updateCashBalance(newBalance: number): void {
    db.getSqlite()
      .prepare('UPDATE finance_state SET base_cash_balance = ?, updated_at = ? WHERE id = 1;')
      .run(newBalance, new Date().toISOString());
  }

  public listCapEx(): CapExItem[] {
    const rows = db.getSqlite().prepare('SELECT * FROM finance_capex ORDER BY capex_id DESC;').all() as any[];
    return rows.map(r => ({
      capexId: r.capex_id,
      title: r.title,
      dept: r.dept,
      amount: Number(r.amount),
      status: r.status,
      justification: r.justification,
      requestedBy: r.requested_by,
      approvedAt: r.approved_at != null ? Number(r.approved_at) : undefined,
      approvedBy: r.approved_by || undefined,
    }));
  }

  public upsertCapEx(item: CapExItem): void {
    db.getSqlite()
      .prepare(
        `INSERT INTO finance_capex (
          capex_id, title, dept, amount, status, justification, requested_by, approved_at, approved_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(capex_id) DO UPDATE SET
          status = excluded.status,
          approved_at = excluded.approved_at,
          approved_by = excluded.approved_by;`
      )
      .run(
        item.capexId,
        item.title,
        item.dept,
        item.amount,
        item.status,
        item.justification,
        item.requestedBy,
        item.approvedAt ?? null,
        item.approvedBy ?? null
      );
  }

  public listTransactions(limit = 20): FinancialTransaction[] {
    const rows = db
      .getSqlite()
      .prepare('SELECT * FROM finance_transactions ORDER BY rowid DESC LIMIT ?;')
      .all(limit) as any[];
    return rows.map(r => ({
      id: r.id,
      desc: r.description,
      amount: Number(r.amount),
      dept: r.dept,
      date: r.tx_date,
      type: r.tx_type,
    }));
  }

  public addTransaction(tx: FinancialTransaction): void {
    db.getSqlite()
      .prepare(
        `INSERT OR REPLACE INTO finance_transactions (id, description, amount, dept, tx_date, tx_type)
         VALUES (?, ?, ?, ?, ?, ?);`
      )
      .run(tx.id, tx.desc, tx.amount, tx.dept, tx.date, tx.type);
  }
}

export const financeRepo = new FinanceRepository();
