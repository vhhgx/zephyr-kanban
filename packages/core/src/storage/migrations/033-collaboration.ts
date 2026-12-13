export const COLLABORATION_MIGRATION = `
CREATE TABLE IF NOT EXISTS collaboration_runs (
  id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  request_id TEXT, fingerprint TEXT NOT NULL, trigger_id TEXT,
  status TEXT NOT NULL, plan TEXT, outcome TEXT, error TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER, UNIQUE(card_id, request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_group ON collaboration_runs(card_id) WHERE ended_at IS NULL;
CREATE TABLE IF NOT EXISTS collaboration_cards (
  card_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  state TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS collaboration_artifacts (
  id INTEGER PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  group_id TEXT, execution_id TEXT, kind TEXT NOT NULL, schema_version INTEGER NOT NULL,
  payload TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS artifacts_by_card ON collaboration_artifacts(card_id,kind,id);
CREATE TABLE IF NOT EXISTS card_dependencies (
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  dependency_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  PRIMARY KEY(card_id, dependency_id), CHECK(card_id != dependency_id)
);
CREATE TABLE IF NOT EXISTS collaboration_requests (
  request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, response TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prompt_versions (
  scope TEXT NOT NULL, name TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY(scope,name,version)
);
CREATE TABLE IF NOT EXISTS collaboration_slots (
  path TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  state TEXT NOT NULL, branch TEXT, card_id TEXT, heartbeat INTEGER, lock_hash TEXT, pooled INTEGER NOT NULL
);
`
