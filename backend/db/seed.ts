import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db } from './client.js';
import { employeeRepo } from './repositories/employee_repo.js';
import { financeRepo } from './repositories/finance_repo.js';
import { kbRepo } from './repositories/kb_repo.js';
import { KbDocument } from '../types/domain.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface SeedWorkforceFile {
  organization: {
    name: string;
    fiscalQuarter: string;
    workforceHeadcount: number;
    headcountBreakdown: Record<string, number>;
  };
  treasury: {
    baseCashBalance: number;
    baseMonthlyBurn: number;
    capexRequests: Array<{
      capexId: string;
      title: string;
      dept: string;
      amount: number;
      status: 'PENDING' | 'APPROVED' | 'REJECTED';
      justification: string;
      requestedBy: string;
      approvedBy?: string;
    }>;
    transactions: Array<{
      id: string;
      desc: string;
      amount: number;
      dept: string;
      date: string;
      type: 'CAPEX' | 'OPEX' | 'PAYROLL';
    }>;
  };
  employees: Array<Record<string, any>>;
}

let cachedSeed: SeedWorkforceFile | null = null;

export function loadSeedFile(): SeedWorkforceFile {
  if (cachedSeed) return cachedSeed;
  const candidates = [
    path.resolve(__dirname, '../data/seed_workforce.json'),
    path.resolve(process.cwd(), 'backend/data/seed_workforce.json'),
  ];
  const seedPath = candidates.find(p => fs.existsSync(p));
  if (!seedPath) {
    throw new Error('Could not locate seed_workforce.json in dist/data or backend/data.');
  }
  cachedSeed = JSON.parse(fs.readFileSync(seedPath, 'utf-8')) as SeedWorkforceFile;
  return cachedSeed;
}

export function runSeed(): void {
  if (!db.isConnected()) return;
  const seed = loadSeedFile();

  // Seed employees idempotently only if table is empty
  if (employeeRepo.count() === 0) {
    for (const emp of seed.employees) {
      employeeRepo.upsert(emp as any);
    }
    console.log(`🌱 [Seed] Seeded ${seed.employees.length} canonical employees.`);
  } else {
    // Backfill default tools/kbScopes onto seeded employees if they only have the SQL ALTER default
    for (const emp of seed.employees) {
      const existing = employeeRepo.getById(emp.id);
      if (existing && existing.tools.length <= 2 && Array.isArray(emp.tools) && emp.tools.length > 2) {
        employeeRepo.upsert({
          id: existing.id,
          name: existing.name,
          tools: emp.tools,
          kbScopes: emp.kbScopes,
        });
      }
    }
  }

  // Seed finance baseline only if not yet initialized
  if (!financeRepo.isInitialized()) {
    financeRepo.initializeFromSeed(seed.treasury, seed.organization.fiscalQuarter);
    console.log(
      `🌱 [Seed] Seeded treasury ($${(seed.treasury.baseCashBalance / 1_000_000).toFixed(2)}M cash, $${(seed.treasury.baseMonthlyBurn / 1000).toFixed(0)}k/mo burn).`
    );
  }

  // Seed departmental Knowledge Base idempotently
  if (kbRepo.count() === 0) {
    const kbCandidates = [
      path.resolve(__dirname, '../data/seed_kb.json'),
      path.resolve(process.cwd(), 'backend/data/seed_kb.json'),
    ];
    const kbPath = kbCandidates.find(p => fs.existsSync(p));
    if (kbPath) {
      const docs = JSON.parse(fs.readFileSync(kbPath, 'utf-8')) as KbDocument[];
      for (const doc of docs) kbRepo.upsert(doc);
      console.log(`🌱 [Seed] Seeded ${docs.length} scoped Knowledge Base documents.`);
    }
  }
}
