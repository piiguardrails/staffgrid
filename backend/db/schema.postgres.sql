-- VirtualDesk Optional PostgreSQL + pgvector Schema

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "vector";

CREATE TABLE IF NOT EXISTS employees (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  role VARCHAR(128) NOT NULL,
  dept VARCHAR(128) NOT NULL,
  dept_id VARCHAR(64) NOT NULL DEFAULT 'general',
  reports_to VARCHAR(64) REFERENCES employees(id) ON DELETE SET NULL,
  clearance_level INTEGER NOT NULL DEFAULT 3 CHECK (clearance_level BETWEEN 1 AND 5),
  clearance_label VARCHAR(64) NOT NULL DEFAULT 'Tier-3 Confidential',
  accent_color VARCHAR(32) NOT NULL DEFAULT '#38bdf8',
  thumb VARCHAR(16) NOT NULL DEFAULT '🤖',
  gender VARCHAR(16) NOT NULL DEFAULT 'male' CHECK (gender IN ('male', 'female', 'nonbinary')),
  voice VARCHAR(64) NOT NULL DEFAULT 'am_michael',
  voice_pitch REAL NOT NULL DEFAULT 1.0,
  voice_rate REAL NOT NULL DEFAULT 1.0,
  photo_url TEXT NOT NULL DEFAULT '/assets/bot_avatar_male.png',
  custom_photo TEXT,
  greeting TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  public_knowledge TEXT NOT NULL DEFAULT '',
  private_knowledge TEXT NOT NULL DEFAULT '',
  skills_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  starter_questions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  aliases_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  annual_salary INTEGER,
  pos_x REAL NOT NULL DEFAULT 600,
  pos_y REAL NOT NULL DEFAULT 200,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_seeded BOOLEAN NOT NULL DEFAULT FALSE,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS employee_memories (
  memory_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner_id VARCHAR(64) NOT NULL,
  team_id VARCHAR(64) NOT NULL,
  scope VARCHAR(16) NOT NULL CHECK (scope IN ('private', 'team', 'public')),
  memory_type VARCHAR(32) NOT NULL,
  ciphertext BYTEA NOT NULL,
  iv BYTEA NOT NULL,
  auth_tag BYTEA NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  embedding vector(384),
  importance_score REAL NOT NULL DEFAULT 0.5,
  access_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_memories_embedding_hnsw
ON employee_memories USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_memories_scope_lookup
ON employee_memories (scope, team_id, owner_id);

CREATE TABLE IF NOT EXISTS meeting_rooms (
  id VARCHAR(64) PRIMARY KEY,
  room_type VARCHAR(32) NOT NULL DEFAULT 'conf_call',
  title VARCHAR(256) NOT NULL,
  agenda TEXT NOT NULL DEFAULT '',
  host_id VARCHAR(64) REFERENCES employees(id) ON DELETE SET NULL,
  participant_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  active_speaker_id VARCHAR(64) REFERENCES employees(id) ON DELETE SET NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'idle',
  min_clearance_required INTEGER NOT NULL DEFAULT 1,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  concluded_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS meeting_transcripts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  room_id VARCHAR(64) NOT NULL REFERENCES meeting_rooms(id) ON DELETE CASCADE,
  speaker_id VARCHAR(64) NOT NULL,
  speaker_name VARCHAR(128) NOT NULL,
  turn_index INTEGER NOT NULL,
  raw_content TEXT NOT NULL,
  redacted_content TEXT NOT NULL,
  pii_entities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sentiment VARCHAR(32) NOT NULL DEFAULT 'neutral',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS meeting_action_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  room_id VARCHAR(64) NOT NULL REFERENCES meeting_rooms(id) ON DELETE CASCADE,
  assigned_to VARCHAR(64),
  task_title VARCHAR(256) NOT NULL,
  task_description TEXT NOT NULL DEFAULT '',
  priority VARCHAR(16) NOT NULL DEFAULT 'medium',
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
