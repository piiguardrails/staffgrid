export interface EmployeeRecord {
  id: string;
  name: string;
  role: string;
  dept: string;
  deptId: string;
  reportsTo: string | null;
  clearanceLevel: number;
  clearanceLabel: string;
  accentColor: string;
  thumb: string;
  gender: 'male' | 'female' | 'nonbinary';
  voice: string;
  voicePitch: number;
  voiceRate: number;
  photoUrl: string;
  customPhoto?: string | null;
  greeting: string;
  systemPrompt: string;
  publicKnowledge: string;
  privateKnowledge: string;
  skills: string[];
  tools: string[];
  kbScopes: string[];
  starterQuestions: string[];
  aliases: string[];
  annualSalary?: number;
  isActive: boolean;
  isSeeded?: boolean;
  x: number;
  y: number;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface MeetingRoomRecord {
  id: string;
  roomType: 'conf_call' | 'brainstorm' | 'townhall' | 'war_room';
  title: string;
  agenda: string;
  hostId: string | null;
  participantIds: string[];
  activeSpeakerId: string | null;
  status: 'idle' | 'active' | 'paused' | 'concluded';
  minClearanceRequired: number;
  meetingMetadata?: Record<string, unknown>;
  createdAt?: string;
  concludedAt?: string | null;
}

export interface MeetingTranscriptRecord {
  id?: string;
  roomId: string;
  speakerId: string;
  speakerName: string;
  turnIndex: number;
  rawContent: string;
  redactedContent: string;
  piiEntitiesDetected?: Array<{ type: string; token: string }>;
  sentiment?: string;
  createdAt?: string;
}

export interface MeetingActionItemRecord {
  id?: string;
  roomId: string;
  assignedTo: string | null;
  taskTitle: string;
  taskDescription: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'pending' | 'in_progress' | 'completed' | 'blocked';
  createdAt?: string;
  completedAt?: string | null;
}

export interface CandidateProfile {
  candidateId: string;
  name: string;
  title: string;
  experienceYears: number;
  matchScore: number;
  skills: string[];
  salaryExpectation: string;
  annualSalary: number;
  summary: string;
  gender: 'female' | 'male';
  voice: string;
  thumb: string;
  status: 'SHORTLISTED' | 'HIRED' | 'PASSED';
}

export interface JobRequisition {
  reqId: string;
  roleTitle: string;
  department: string;
  minExperienceYears: number;
  targetSalaryRange: string;
  budgetStatus: 'APPROVED' | 'PENDING';
  skillsRequired: string[];
  status: 'OPEN' | 'CANDIDATES_PRESENTED' | 'HIRED';
  candidates: CandidateProfile[];
  hiredCandidate?: CandidateProfile;
  createdAt: number;
}

export interface HrDocketPayload {
  reqId: string;
  roleTitle: string;
  department: string;
  minExperienceYears: number;
  targetSalaryRange: string;
  budgetApproved: boolean;
  status: 'OPEN' | 'CANDIDATES_PRESENTED' | 'HIRED';
  candidates: CandidateProfile[];
  hiredCandidate?: CandidateProfile;
  recommendationNote: string;
}

export interface DepartmentBudget {
  deptId: string;
  deptName: string;
  allocatedBudget: number;
  spentBudget: number;
  utilizationPct: number;
  headcountCost: number;
  accentColor: string;
}

export interface CapExItem {
  capexId: string;
  title: string;
  dept: string;
  amount: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  justification: string;
  requestedBy: string;
  approvedAt?: number;
  approvedBy?: string;
}

export interface FinancialTransaction {
  id: string;
  desc: string;
  amount: number;
  dept: string;
  date: string;
  type: 'CAPEX' | 'OPEX' | 'PAYROLL';
}

export interface FinanceDocketPayload {
  docketId: string;
  title: string;
  fiscalQuarter: string;
  totalCashBalance: number;
  formattedCashBalance: string;
  monthlyBurnRate: number;
  formattedBurnRate: string;
  runwayMonths: number;
  runwayHealth: 'HEALTHY' | 'MODERATE' | 'CRITICAL';
  departments: DepartmentBudget[];
  capexRequests: CapExItem[];
  recentTransactions: FinancialTransaction[];
  recommendationNote: string;
  newlyHiredImpact?: {
    employeeName: string;
    annualSalary: number;
    monthlyCost: number;
    newBurnRate: number;
    newRunwayMonths: number;
  };
}

export interface ModelTelemetry {
  name: string;
  role: string;
  engine: string;
  device: string;
  latencyAvgMs: number;
  status: 'ONLINE' | 'STANDBY' | 'OPTIMAL';
}

export interface SystemsDocketPayload {
  docketId: string;
  title: string;
  nodeHostname: string;
  architecture: string;
  clusterStatus: 'OPTIMAL' | 'DEGRADED' | 'MAINTENANCE';
  cpuCores: number;
  totalMemoryMb: number;
  freeMemoryMb: number;
  usedMemoryPct: number;
  uptimeHours: number;
  tokenVaultStatus: string;
  p99LatencyMs: number;
  models: ModelTelemetry[];
  activeGuardrails: string[];
  recommendationNote: string;
}

export interface ExecutiveDecisionSummary {
  topic: string;
  status: 'ALIGNED' | 'RESOLVED' | 'PENDING_APPROVAL';
  agreedOutcome: string;
  signOffs: Array<{
    officerId: string;
    officerName: string;
    officerRole: string;
    color?: string;
    thumb?: string;
  }>;
  suggestedNextAction?: string;
  actionCommand?: string;
}

export interface KbDocument {
  id: string;
  title: string;
  deptScope: string;
  minClearanceLevel: number;
  tags: string[];
  content: string;
  updatedAt?: string;
}

export interface ToolCallTrace {
  toolId: string;
  allowed: boolean;
  summary: string;
  latencyMs: number;
  reason?: string;
}

export interface ReasoningStepTrace {
  step: number;
  thought: string;
  action: string;
  args?: Record<string, unknown>;
  observation: string;
  allowed?: boolean;
  latencyMs: number;
}

export interface AgentExecutionTrace {
  toolsUsed: ToolCallTrace[];
  kbSources: Array<{ id: string; title: string; deptScope: string; minClearanceLevel: number }>;
  memoryCount: number;
  skillsApplied: string[];
  deniedScopes?: string[];
  reasoningSteps?: ReasoningStepTrace[];
  consultedColleagues?: Array<{ id: string; name: string; question: string }>;
  usedLlm: boolean;
  provider?: string;
}

export interface HuddleTurnItem {
  speakerId: string;
  speakerName: string;
  speakerRole: string;
  speakerAvatar: string;
  speakerAccentColor: string;
  voice: string;
  text: string;
  isA2A?: boolean;
  addressedTo?: string;
  raisedHands?: string[];
  reaction?: { employeeId: string; emoji: string };
  recapNote?: string;
  agentTrace?: AgentExecutionTrace;
  audioDataUri?: string;
  hiringDocket?: HrDocketPayload;
  financeDocket?: FinanceDocketPayload;
  systemsDocket?: SystemsDocketPayload;
  commitmentTask?: unknown;
  emailDraft?: unknown;
  reportArtifact?: unknown;
  newEmployee?: EmployeeRecord;
  decisionSummary?: ExecutiveDecisionSummary;
}

export interface RelayTraceStep {
  step: number;
  from: string;
  to: string;
  role: 'dispatch' | 'colleague_reply';
  message: string;
  timestamp: string;
  latencyMs: number;
}

export type MemoryScope = 'private' | 'team' | 'public';
export type MemoryType = 'episodic' | 'semantic' | 'procedural';

export interface EncryptedMemoryPayload {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
}

export interface MemoryRecord {
  memoryId: string;
  ownerId: string;
  teamId: string;
  scope: MemoryScope;
  memoryType: MemoryType;
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
  embedding?: number[];
  importanceScore: number;
  accessCount: number;
  createdAt: Date;
  lastAccessedAt: Date;
}

export interface StoredMemoryItem {
  id: string;
  ownerId: string;
  teamId: string;
  scope: MemoryScope;
  memoryType: MemoryType;
  content: string;
  importanceScore: number;
  accessCount: number;
  createdAt: Date;
  lastAccessedAt: Date;
}

export interface MemoryQueryFilter {
  employeeId: string;
  teamId: string;
  scopes?: MemoryScope[];
  memoryType?: MemoryType;
  minImportance?: number;
  limit?: number;
}

export interface ScoredMemoryRecord {
  record: MemoryRecord;
  similarityScore: number;
  effectiveScore: number;
}

export interface ScoredDecryptedMemory {
  memory: StoredMemoryItem;
  similarityScore: number;
  effectiveScore: number;
}
