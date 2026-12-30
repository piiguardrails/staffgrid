import { db } from '../client.js';
import { CandidateProfile, JobRequisition } from '../../types/domain.js';

function mapRow(r: any): JobRequisition {
  return {
    reqId: r.req_id,
    roleTitle: r.role_title,
    department: r.department,
    minExperienceYears: Number(r.min_experience_years),
    targetSalaryRange: r.target_salary_range,
    budgetStatus: r.budget_status,
    skillsRequired: JSON.parse(r.skills_json || '[]'),
    status: r.status,
    candidates: JSON.parse(r.candidates_json || '[]') as CandidateProfile[],
    hiredCandidate: r.hired_candidate_json ? (JSON.parse(r.hired_candidate_json) as CandidateProfile) : undefined,
    createdAt: Number(r.created_at),
  };
}

export class HrRepository {
  public save(req: JobRequisition): JobRequisition {
    db.getSqlite()
      .prepare(
        `INSERT INTO hr_requisitions (
          req_id, role_title, department, min_experience_years,
          target_salary_range, budget_status, skills_json,
          status, candidates_json, hired_candidate_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(req_id) DO UPDATE SET
          status = excluded.status,
          candidates_json = excluded.candidates_json,
          hired_candidate_json = excluded.hired_candidate_json;`
      )
      .run(
        req.reqId,
        req.roleTitle,
        req.department,
        req.minExperienceYears,
        req.targetSalaryRange,
        req.budgetStatus,
        JSON.stringify(req.skillsRequired),
        req.status,
        JSON.stringify(req.candidates),
        req.hiredCandidate ? JSON.stringify(req.hiredCandidate) : null,
        req.createdAt
      );
    return req;
  }

  public getById(reqId: string): JobRequisition | null {
    const r = db.getSqlite().prepare('SELECT * FROM hr_requisitions WHERE req_id = ?;').get(reqId) as any;
    return r ? mapRow(r) : null;
  }

  public listAll(): JobRequisition[] {
    const rows = db.getSqlite().prepare('SELECT * FROM hr_requisitions ORDER BY created_at DESC;').all() as any[];
    return rows.map(mapRow);
  }

  public count(): number {
    const r = db.getSqlite().prepare('SELECT COUNT(*) as count FROM hr_requisitions;').get() as any;
    return Number(r?.count ?? 0);
  }
}

export const hrRepo = new HrRepository();
