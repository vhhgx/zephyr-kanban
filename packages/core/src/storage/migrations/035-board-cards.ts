// A table rebuild is needed to change the CHECK on unassigned cards. Retain
// ids and self-references, and copy existing work cards with their original mode.
export function rebuildBoardCards(hasBoardMode: boolean, manualAcceptance: boolean): string {
  const acceptance = manualAcceptance ? " OR (type = 'requirement' AND column_key = 'test')" : ''
  const columns = `
  id, project_id, type, title, body, acceptance_criteria, column_key, position,
  session_id, session_adapter_type, context_snapshot, review_kind, review_type, source_card_id, parent_card_id,
  priority, tags_json, card_number, memo_analysis, memo_format, due_at, archived_at,
  git_branch, worktree_path, review_batch_id, version_card_id, created_at, updated_at, repo_scope
`
  return `
CREATE TABLE cards_new (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('project', 'requirement', 'feature', 'bug', 'task', 'acceptance', 'memo', 'version', 'refactor', 'contract', 'integration', 'decision')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  column_key TEXT NOT NULL,
  position REAL NOT NULL,
  session_id TEXT,
  session_adapter_type TEXT,
  context_snapshot TEXT,
  review_kind TEXT CHECK (review_kind IS NULL OR review_kind IN ('knowledge_change')),
  review_type TEXT,
  source_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
  parent_card_id TEXT REFERENCES cards(id) ON DELETE CASCADE,
  priority TEXT NOT NULL DEFAULT 'none' CHECK (priority IN ('none', 'low', 'medium', 'high')),
  tags_json TEXT NOT NULL DEFAULT '[]',
  card_number INTEGER,
  memo_analysis TEXT,
  memo_format TEXT,
  due_at INTEGER,
  archived_at INTEGER,
  git_branch TEXT,
  worktree_path TEXT,
  review_batch_id TEXT,
  version_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  repo_scope TEXT NOT NULL DEFAULT '[]',
  board_mode TEXT NOT NULL DEFAULT 'development' CHECK (board_mode IN ('development', 'work')),
  CHECK (project_id IS NOT NULL OR (type IN ('requirement','memo','task','bug','feature')
    AND (board_mode = 'work' OR column_key IN ('backlog','ready')${acceptance}))),
  FOREIGN KEY (project_id, column_key) REFERENCES columns(project_id, key),
  CHECK ((type = 'project' AND column_key = 'project') OR type <> 'project')
);
INSERT INTO cards_new (${columns}, board_mode)
SELECT ${columns}, ${hasBoardMode ? 'board_mode' : "'development'"} FROM cards;
DROP TABLE cards;
ALTER TABLE cards_new RENAME TO cards;
CREATE UNIQUE INDEX cards_one_project_card ON cards(project_id, type) WHERE type = 'project';
CREATE INDEX cards_board_order ON cards(project_id, column_key, position, created_at);
CREATE INDEX cards_parent_order ON cards(parent_card_id, position, created_at);
CREATE INDEX cards_active_board ON cards(archived_at, parent_card_id, column_key, position);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_project_number ON cards(project_id, card_number);
CREATE INDEX IF NOT EXISTS cards_version_order ON cards(version_card_id, position, created_at);

CREATE UNIQUE INDEX cards_board_number ON cards(card_number) WHERE project_id IS NULL;
`
}

export const BOARD_HISTORY_MIGRATION = `
CREATE TABLE card_changes_new (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  actor TEXT NOT NULL CHECK (actor IN ('human', 'agent', 'system')),
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at INTEGER NOT NULL
);
INSERT INTO card_changes_new SELECT id, project_id, card_id, actor, action, before_json, after_json, created_at FROM card_changes;
DROP TABLE card_changes;
ALTER TABLE card_changes_new RENAME TO card_changes;
CREATE INDEX card_changes_card_time ON card_changes(card_id, created_at DESC);
`

export const BOARD_CARDS_MIGRATION = rebuildBoardCards(false, false) + BOARD_HISTORY_MIGRATION
