export const FEATURE_CARD_MIGRATION = `
CREATE TABLE IF NOT EXISTS requirement_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','formed','converted','archived')),
  draft_content TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS requirement_session_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES requirement_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS requirement_session_messages_order ON requirement_session_messages(session_id, created_at, id);
`;
