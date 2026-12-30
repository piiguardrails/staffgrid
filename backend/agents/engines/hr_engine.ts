import { employeeRepo } from '../../db/repositories/employee_repo.js';
import { hrRepo } from '../../db/repositories/hr_repo.js';
import {
  CandidateProfile,
  EmployeeRecord,
  HrDocketPayload,
  JobRequisition,
} from '../../types/domain.js';

export class HrEngine {
  public detectHiringRequest(query: string): {
    isHiringRequest: boolean;
    roleTitle: string;
    experienceYears: number;
  } {
    const q = (query || '').toLowerCase().trim();
    const isOpinion =
      /\b(do you think|should we|would you recommend|what do you think|can we afford|can we hire|why should we|opinion on|just asking|before hiring)\b/i.test(
        q
      );
    if (isOpinion || this.detectDirectHireCommand(query).isHireCommand) {
      return { isHiringRequest: false, roleTitle: '', experienceYears: 0 };
    }

    const isExplicit =
      /\b(?:start\s+(?:the\s+)?hiring|open\s+(?:a\s+)?(?:job\s+)?requisition|open\s+(?:a\s+)?(?:role|position)|create\s+(?:a\s+)?requisition|find\s+candidates|source\s+candidates|screen\s+candidates|look\s+for\s+candidates|post\s+(?:a\s+)?job|need\s+to\s+(?:hire|recruit)|let's\s+(?:hire|recruit)\s+(?:a|an)\b|please\s+(?:hire|recruit)\s+(?:a|an)\b)\b/i.test(
        q
      ) ||
      (/\b(?:marcus|hr|people\s+ops)\b/i.test(q) && /\b(?:hire|recruit|source|bring\s+in)\s+(?:a|an)\b/i.test(q)) ||
      /^hire\s+(?:a|an)\s+[a-z]+/i.test(q);

    if (!isExplicit) return { isHiringRequest: false, roleTitle: '', experienceYears: 0 };

    let roleTitle = 'Full Stack Developer';
    let experienceYears = 4;
    const expMatch = q.match(/(\d+)\s*(?:\+|-|\s*to\s*\d+)?\s*(?:years?|yrs?)/i);
    if (expMatch) experienceYears = parseInt(expMatch[1], 10) || 4;

    if (/\b(?:intern|internship)\b/i.test(q)) {
      roleTitle = 'Engineering Intern';
      experienceYears = 0;
    } else if (/\b(?:full\s*stack|fullstack)\b/i.test(q)) {
      roleTitle = 'Full Stack Developer';
    } else if (/\b(?:backend|back-end)\b/i.test(q)) {
      roleTitle = 'Senior Backend Engineer';
    } else if (/\b(?:frontend|front-end)\b/i.test(q)) {
      roleTitle = 'Senior Frontend Engineer';
    } else if (/\b(?:secops|security|devops)\b/i.test(q)) {
      roleTitle = 'SecOps Security Engineer';
    } else if (/\b(?:ai|machine learning|ml|inference)\b/i.test(q)) {
      roleTitle = 'AI Inference Engineer';
    } else {
      const m = q.match(/\b(?:hire|recruit|onboard)\s+(?:a|an)\s+([a-z\s]+?)(?:\s+with|\s+for|\s+in|\s+under|[.!?]|$)/i);
      if (m?.[1] && m[1].trim().length > 2) {
        roleTitle = m[1].trim().replace(/\b\w/g, l => l.toUpperCase());
      }
    }

    return { isHiringRequest: true, roleTitle, experienceYears };
  }

  public detectDirectHireCommand(query: string): {
    isHireCommand: boolean;
    candidateName: string;
    candidateId?: string;
  } {
    const q = (query || '').toLowerCase().trim();
    if (/\b(should we|do you think|would you|what about|opinion|can we|why should we|minutes|notes|summary)\b/i.test(q)) {
      return { isHireCommand: false, candidateName: '' };
    }
    if (/^(?:can|could|will|would|did|is|are|does)\s+/i.test(q) || /\?\s*$/.test(q)) {
      return { isHireCommand: false, candidateName: '' };
    }
    const approvalVerb = /\b(hire|select|choose|onboard|proceed with|approve offer|make an offer|offer|sign)\b/i.test(q);
    if (!approvalVerb) return { isHireCommand: false, candidateName: '' };

    const activeReq = this.getLatestOpenRequisition();
    if (activeReq?.candidates) {
      for (const cand of activeReq.candidates) {
        const first = cand.name.split(' ')[0].toLowerCase();
        if (q.includes(cand.name.toLowerCase()) || q.includes(first)) {
          return { isHireCommand: true, candidateName: cand.name, candidateId: cand.candidateId };
        }
      }
    }

    if (/\bpriya\b/i.test(q)) return { isHireCommand: true, candidateName: 'Priya Sharma', candidateId: 'cand-priya-01' };
    if (/\bliam\b/i.test(q)) return { isHireCommand: true, candidateName: "Liam O'Connor", candidateId: 'cand-liam-02' };
    if (/\bdaniel\b/i.test(q)) return { isHireCommand: true, candidateName: 'Daniel Kim', candidateId: 'cand-daniel-03' };

    return { isHireCommand: false, candidateName: '' };
  }

  public createRequisitionAndScreen(params: {
    roleTitle?: string;
    minExperienceYears?: number;
    department?: string;
  }): JobRequisition {
    const reqNum = hrRepo.count() + 4;
    const reqId = `REQ-2026-${String(reqNum).padStart(2, '0')}`;
    const roleTitle = params.roleTitle || 'Full Stack Developer';
    const minExperienceYears = params.minExperienceYears ?? 4;
    const department = params.department || 'Engineering & SecOps';
    const isIntern = roleTitle.toLowerCase().includes('intern') || minExperienceYears === 0;

    const candidates: CandidateProfile[] = isIntern
      ? [
          {
            candidateId: 'cand-aarav-01',
            name: 'Aarav Patel',
            title: 'Software Engineering Intern',
            experienceYears: 0.5,
            matchScore: 95,
            skills: ['React 19', 'TypeScript', 'Python', 'Zero-Trust Security', 'FastAPI'],
            salaryExpectation: '$45,000',
            annualSalary: 45000,
            summary: 'CS Junior with top honors focused on secure enclaves and edge inference.',
            gender: 'male',
            voice: 'am_michael',
            thumb: '👨‍🎓',
            status: 'SHORTLISTED',
          },
          {
            candidateId: 'cand-maya-02',
            name: 'Maya Lin',
            title: 'Systems & Cloud Intern',
            experienceYears: 0.3,
            matchScore: 91,
            skills: ['Node.js', 'Go', 'Docker', 'Linux', 'Microservices'],
            salaryExpectation: '$48,000',
            annualSalary: 48000,
            summary: 'Undergraduate researcher in distributed systems and async benchmarks.',
            gender: 'female',
            voice: 'af_bella',
            thumb: '👩‍🎓',
            status: 'SHORTLISTED',
          },
        ]
      : [
          {
            candidateId: 'cand-priya-01',
            name: 'Priya Sharma',
            title: 'Senior Full Stack Engineer',
            experienceYears: 4.2,
            matchScore: 96,
            skills: ['React 19', 'TypeScript', 'Node.js', 'PostgreSQL', 'Docker', 'Zero-Trust mTLS'],
            salaryExpectation: '$135,000',
            annualSalary: 135000,
            summary: 'Ex-Lead at FinScale. Built high-throughput Node.js microservices and zero-trust web portals.',
            gender: 'female',
            voice: 'af_bella',
            thumb: '👩‍💻',
            status: 'SHORTLISTED',
          },
          {
            candidateId: 'cand-liam-02',
            name: "Liam O'Connor",
            title: 'Full Stack Systems Engineer',
            experienceYears: 4.0,
            matchScore: 91,
            skills: ['Node.js', 'Python', 'Vue.js', 'AWS', 'Redis', 'Kubernetes'],
            salaryExpectation: '$130,000',
            annualSalary: 130000,
            summary: 'Core contributor to distributed streaming platforms and container orchestration.',
            gender: 'male',
            voice: 'am_michael',
            thumb: '👨‍💻',
            status: 'SHORTLISTED',
          },
          {
            candidateId: 'cand-daniel-03',
            name: 'Daniel Kim',
            title: 'Web & API Engineer',
            experienceYears: 3.8,
            matchScore: 87,
            skills: ['TypeScript', 'Next.js', 'Go', 'Docker', 'GraphQL'],
            salaryExpectation: '$128,000',
            annualSalary: 128000,
            summary: 'Specialist in frontend optimization and high-performance Go microservices.',
            gender: 'male',
            voice: 'am_puck',
            thumb: '💻',
            status: 'SHORTLISTED',
          },
        ];

    const requisition: JobRequisition = {
      reqId,
      roleTitle,
      department,
      minExperienceYears,
      targetSalaryRange: isIntern ? '$40,000 – $52,000' : '$125,000 – $140,000',
      budgetStatus: 'APPROVED',
      skillsRequired: isIntern
        ? ['React', 'TypeScript', 'Python', 'Zero-Trust Fundamentals']
        : ['React', 'TypeScript', 'Node.js', 'Zero-Trust Security'],
      status: 'CANDIDATES_PRESENTED',
      candidates,
      createdAt: Date.now(),
    };

    return hrRepo.save(requisition);
  }

  public hireCandidate(
    candidateIdOrName: string,
    reqId?: string
  ): {
    success: boolean;
    employee?: EmployeeRecord;
    candidate?: CandidateProfile;
    requisition?: JobRequisition;
  } {
    let targetReq: JobRequisition | undefined;
    let targetCand: CandidateProfile | undefined;

    const search = (req: JobRequisition) =>
      req.candidates.find(
        c =>
          c.candidateId === candidateIdOrName ||
          c.name.toLowerCase().includes(candidateIdOrName.toLowerCase())
      );

    if (reqId) {
      const r = hrRepo.getById(reqId);
      if (r) {
        targetReq = r;
        targetCand = search(r);
      }
    } else {
      for (const r of hrRepo.listAll()) {
        const found = search(r);
        if (found) {
          targetReq = r;
          targetCand = found;
          break;
        }
      }
    }

    if (!targetReq || !targetCand) {
      targetReq = this.createRequisitionAndScreen({ roleTitle: 'Full Stack Developer', minExperienceYears: 4 });
      targetCand = targetReq.candidates[0];
    }

    targetCand.status = 'HIRED';
    targetReq.status = 'HIRED';
    targetReq.hiredCandidate = targetCand;
    hrRepo.save(targetReq);

    const slug = targetCand.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const newEmpId = `emp-hire-${slug}`;
    const existingCount = employeeRepo.getNewlyHired().length;
    const reportsTo = employeeRepo.getById('emp-vishal-01') ? 'emp-vishal-01' : 'emp-arch-01';

    const employee = employeeRepo.upsert({
      id: newEmpId,
      name: targetCand.name,
      role: targetCand.title,
      dept: targetReq.department,
      deptId: 'engineering',
      reportsTo,
      clearanceLevel: 3,
      clearanceLabel: 'Tier-3 Engineering Governance',
      accentColor: '#06b6d4',
      thumb: targetCand.thumb,
      gender: targetCand.gender,
      voice: targetCand.voice,
      voicePitch: targetCand.gender === 'female' ? 1.05 : 0.98,
      voiceRate: 1.08,
      photoUrl: targetCand.gender === 'female' ? '/assets/bot_avatar_female.png' : '/assets/bot_avatar_male.png',
      greeting: `Hello! I am ${targetCand.name}, ${targetCand.title}. Excited to join ${targetReq.department}!`,
      systemPrompt: `You are ${targetCand.name}, ${targetCand.title} at Apex Global Technologies. Hired under ${targetReq.reqId}. Skilled in ${targetCand.skills.join(', ')}.`,
      publicKnowledge: `Engineering Platform: React 19, TypeScript, Node.js, mTLS, zero-trust architecture.`,
      privateKnowledge: `Onboarding: Requisition ${targetReq.reqId}, ${targetCand.experienceYears} yrs experience, annual salary ${targetCand.salaryExpectation}.`,
      skills: targetCand.skills,
      starterQuestions: [
        'What projects are you working on in Engineering?',
        'How do you apply zero-trust principles in web apps?',
      ],
      annualSalary: targetCand.annualSalary,
      isActive: true,
      isSeeded: false,
      x: 1120 + (existingCount % 3) * 320,
      y: 780,
      metadata: { hiredFromReq: targetReq.reqId, candidateId: targetCand.candidateId },
    });

    return { success: true, employee, candidate: targetCand, requisition: targetReq };
  }

  public getLatestOpenRequisition(): JobRequisition | undefined {
    const list = hrRepo.listAll();
    return list.find(r => r.status === 'CANDIDATES_PRESENTED' || r.status === 'OPEN') || list[0];
  }

  public listRequisitions(): JobRequisition[] {
    return hrRepo.listAll();
  }

  public generateDocket(req: JobRequisition): HrDocketPayload {
    const top = [...req.candidates].sort((a, b) => b.matchScore - a.matchScore)[0];
    return {
      reqId: req.reqId,
      roleTitle: req.roleTitle,
      department: req.department,
      minExperienceYears: req.minExperienceYears,
      targetSalaryRange: req.targetSalaryRange,
      budgetApproved: req.budgetStatus === 'APPROVED',
      status: req.status,
      candidates: req.candidates,
      hiredCandidate: req.hiredCandidate,
      recommendationNote: req.hiredCandidate
        ? `${req.hiredCandidate.name} has been hired and added to the live org chart and payroll.`
        : `Top match: ${top?.name || 'Candidate'} (${top?.matchScore || 90}% match, ${top?.salaryExpectation || '$130k'}). Budget approved.`,
    };
  }
}

export const hrEngine = new HrEngine();
