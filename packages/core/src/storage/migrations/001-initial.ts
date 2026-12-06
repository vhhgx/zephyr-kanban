export const INITIAL_MIGRATION = `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  knowledge_directory TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'archived')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE columns (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  has_trigger INTEGER NOT NULL DEFAULT 0 CHECK (has_trigger IN (0, 1)),
  trigger_action_json TEXT,
  UNIQUE (project_id, key),
  UNIQUE (project_id, position)
);

CREATE TABLE cards (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('project', 'requirement', 'feature', 'bug', 'task', 'acceptance')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  column_key TEXT NOT NULL,
  position REAL NOT NULL,
  session_id TEXT,
  context_snapshot TEXT,
  review_kind TEXT CHECK (review_kind IS NULL OR review_kind IN ('knowledge_change')),
  source_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (project_id, column_key) REFERENCES columns(project_id, key),
  CHECK ((type = 'project' AND column_key = 'project') OR type <> 'project')
);

CREATE UNIQUE INDEX cards_one_project_card
  ON cards(project_id, type)
  WHERE type = 'project';
CREATE INDEX cards_board_order ON cards(project_id, column_key, position, created_at);

CREATE TABLE transitions (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  from_column_key TEXT NOT NULL,
  to_column_key TEXT NOT NULL,
  triggered_by TEXT NOT NULL CHECK (triggered_by IN ('drag', 'automatic', 'manual')),
  request_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX transitions_card_time ON transitions(card_id, created_at DESC);

CREATE TABLE executions (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  session_id TEXT,
  adapter_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
  prompt_snapshot TEXT NOT NULL,
  result_summary TEXT,
  exit_code INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  token_estimated INTEGER NOT NULL DEFAULT 1 CHECK (token_estimated IN (0, 1)),
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX executions_card_recent ON executions(card_id, started_at DESC);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT 'human',
  created_at INTEGER NOT NULL
);
CREATE INDEX comments_card_time ON comments(card_id, created_at, id);

CREATE TABLE triggers (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  transition_id TEXT REFERENCES transitions(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  action_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'succeeded', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX triggers_claim ON triggers(status, lease_until, created_at);

CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE knowledge_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  type TEXT NOT NULL,
  summary TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, file_path)
);

CREATE TABLE auth_credentials (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL,
  hash_version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`
