-- VirtualDesk Unified Local Schema (SQLite via Node 24 node:sqlite)

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  dept TEXT NOT NULL,
  dept_id TEXT NOT NULL DEFAULT 'general',
  reports_to TEXT,
  clearance_level INTEGER NOT NULL DEFAULT 3,
  clearance_label TEXT NOT NULL DEFAULT 'Tier-3 Confidential',
  accent_color TEXT NOT NULL DEFAULT '#38bdf8',
  thumb TEXT NOT NULL DEFAULT '🤖',
  gender TEXT NOT NULL DEFAULT 'male',
  voice TEXT NOT NULL DEFAULT 'am_michael',
  voice_pitch REAL NOT NULL DEFAULT 1.0,
  voice_rate REAL NOT NULL DEFAULT 1.0,
  photo_url TEXT NOT NULL DEFAULT '/assets/bot_avatar_male.png',
  custom_photo TEXT,
  greeting TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  public_knowledge TEXT NOT NULL DEFAULT '',
  private_knowledge TEXT NOT NULL DEFAULT '',
  skills_json TEXT NOT NULL DEFAULT '[]',
  tools_json TEXT NOT NULL DEFAULT '["kb.search","memory.recall"]',
  kb_scopes_json TEXT NOT NULL DEFAULT '["global"]',
  starter_questions_json TEXT NOT NULL DEFAULT '[]',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  annual_salary INTEGER,
  pos_x REAL NOT NULL DEFAULT 600,
  pos_y REAL NOT NULL DEFAULT 200,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_seeded INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_employees_dept ON employees(dept_id);
CREATE INDEX IF NOT EXISTS idx_employees_reports_to ON employees(reports_to);

CREATE TABLE IF NOT EXISTS meeting_rooms (
  id TEXT PRIMARY KEY,
  room_type TEXT NOT NULL DEFAULT 'conf_call',
  title TEXT NOT NULL,
  agenda TEXT NOT NULL DEFAULT '',
  host_id TEXT,
  participant_ids_json TEXT NOT NULL DEFAULT '[]',
  active_speaker_id TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  min_clearance_required INTEGER NOT NULL DEFAULT 1,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  concluded_at TEXT
);

CREATE TABLE IF NOT EXISTS meeting_transcripts (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  speaker_id TEXT NOT NULL,
  speaker_name TEXT NOT NULL,
  turn_index INTEGER NOT NULL,
  raw_content TEXT NOT NULL,
  redacted_content TEXT NOT NULL,
  pii_entities_json TEXT NOT NULL DEFAULT '[]',
  sentiment TEXT NOT NULL DEFAULT 'neutral',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (room_id) REFERENCES meeting_rooms(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_transcripts_room ON meeting_transcripts(room_id, turn_index);

CREATE TABLE IF NOT EXISTS meeting_action_items (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  assigned_to TEXT,
  task_title TEXT NOT NULL,
  task_description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  FOREIGN KEY (room_id) REFERENCES meeting_rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS hr_requisitions (
  req_id TEXT PRIMARY KEY,
  role_title TEXT NOT NULL,
  department TEXT NOT NULL,
  min_experience_years REAL NOT NULL DEFAULT 0,
  target_salary_range TEXT NOT NULL,
  budget_status TEXT NOT NULL DEFAULT 'APPROVED',
  skills_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'OPEN',
  candidates_json TEXT NOT NULL DEFAULT '[]',
  hired_candidate_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  base_cash_balance REAL NOT NULL,
  base_monthly_burn REAL NOT NULL,
  fiscal_quarter TEXT NOT NULL DEFAULT 'Q4 2026',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS finance_capex (
  capex_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  dept TEXT NOT NULL,
  amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  justification TEXT NOT NULL DEFAULT '',
  requested_by TEXT NOT NULL,
  approved_at INTEGER,
  approved_by TEXT
);

CREATE TABLE IF NOT EXISTS finance_transactions (
  id TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  amount REAL NOT NULL,
  dept TEXT NOT NULL,
  tx_date TEXT NOT NULL,
  tx_type TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employee_memories (
  memory_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  memory_type TEXT NOT NULL,
  ciphertext BLOB NOT NULL,
  iv BLOB NOT NULL,
  auth_tag BLOB NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  embedding BLOB,
  importance_score REAL NOT NULL DEFAULT 0.5,
  access_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_accessed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_memories_scope ON employee_memories(scope, team_id, owner_id);
CREATE INDEX IF NOT EXISTS idx_memories_created ON employee_memories(created_at);

CREATE TABLE IF NOT EXISTS kb_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  dept_scope TEXT NOT NULL DEFAULT 'global',
  min_clearance_level INTEGER NOT NULL DEFAULT 1,
  tags_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_kb_scope ON kb_documents(dept_scope, min_clearance_level);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id TEXT PRIMARY KEY,
  room_id TEXT,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  task_type TEXT NOT NULL,          -- 'email_summary' | 'email_report' | 'mcp_report'
  title TEXT NOT NULL,
  instruction TEXT NOT NULL,
  recipient TEXT,
  missing_fields_json TEXT NOT NULL DEFAULT '[]',
  trigger_type TEXT NOT NULL,       -- 'post_meeting' | 'scheduled' | 'immediate' | 'needs_clarification'
  status TEXT NOT NULL,             -- 'awaiting_clarification' | 'waiting_for_meeting_end' | 'scheduled' | 'running' | 'awaiting_approval' | 'completed' | 'cancelled' | 'failed'
  run_at TEXT,                      -- ISO timestamp for scheduled tasks
  result_summary TEXT,
  report_id TEXT,
  outbox_id TEXT,
  auto_send INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_status ON scheduled_tasks(status, run_at);
CREATE INDEX IF NOT EXISTS idx_tasks_room ON scheduled_tasks(room_id, status);

CREATE TABLE IF NOT EXISTS outbox_emails (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  from_employee_id TEXT NOT NULL,
  from_name TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT NOT NULL,
  report_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft',  -- 'draft' | 'sent' | 'webhook_sent' | 'failed' | 'cancelled'
  delivery_mode TEXT NOT NULL DEFAULT 'local_outbox',
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS generated_reports (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  room_id TEXT,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  source_tools_json TEXT NOT NULL DEFAULT '[]',
  markdown_path TEXT NOT NULL,
  html_path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'builtin', -- 'builtin' | 'webhook' | 'stdio' | 'http'
  endpoint TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  discovered_tools_json TEXT NOT NULL DEFAULT '[]',
  last_synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tool_audit_log (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  tool_id TEXT NOT NULL,
  status TEXT NOT NULL,   -- 'success' | 'queued' | 'denied' | 'error' | 'approval_required'
  summary TEXT NOT NULL,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON tool_audit_log(created_at DESC);
