export const SETTINGS_MIGRATION = `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE requirement_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','formed','converted','archived')),
  draft_content TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE requirement_session_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES requirement_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
ALTER TABLE checklist_items ADD COLUMN status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','passed','failed','na'));
`
