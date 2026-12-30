import { employeeRepo } from '../db/repositories/employee_repo.js';
import { EmployeeRecord } from '../types/domain.js';

/**
 * Live persona resolver backed directly by the canonical EmployeeRepository.
 * Newly hired or edited employees become immediately addressable, summonable,
 * and routable without restarting or syncing duplicate maps.
 */
export function getRoster(): EmployeeRecord[] {
  return employeeRepo.listAll();
}

export function getOfficer(id: string): EmployeeRecord | undefined {
  return employeeRepo.getById(id) || undefined;
}

export function getAllowedNames(): string[] {
  const names = new Set<string>(['operator', 'team', 'everyone', 'all', 'there', 'colleague', 'folks']);
  for (const emp of getRoster()) {
    const first = emp.name.split(/\s+/)[0]?.toLowerCase();
    if (first) names.add(first);
  }
  return Array.from(names);
}

export function buildLeadershipDirectoryText(): string {
  const roster = getRoster();
  return roster
    .map(e => `• ${e.role}: ${e.name} (${e.dept})`)
    .join('\n');
}

export function buildSystemPrompt(
  officer: EmployeeRecord,
  memoriesBlock = '',
  extraInstructions = ''
): string {
  let prompt = `${officer.systemPrompt}\n`;
  prompt += `Clearance: ${officer.clearanceLabel} (Tier-${officer.clearanceLevel}).\n`;
  prompt += `\n[ORGANIZATION LEADERSHIP DIRECTORY]:\n${buildLeadershipDirectoryText()}\n`;
  if (officer.publicKnowledge) {
    prompt += `\n[PUBLIC KNOWLEDGE]:\n${officer.publicKnowledge}\n`;
  }
  if (officer.privateKnowledge) {
    prompt += `\n[DEPARTMENT CLASSIFIED KNOWLEDGE]:\n${officer.privateKnowledge}\n`;
  }
  if (memoriesBlock) {
    prompt += `\n${memoriesBlock}\n`;
  }
  if (extraInstructions) {
    prompt += `\n${extraInstructions}\n`;
  }
  return prompt.trim();
}
