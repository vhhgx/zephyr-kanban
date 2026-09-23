// 版本容器卡：cards.type 白名单加入 'version'，并新增 version_card_id 归属列。
// SQLite 无法修改 CHECK：与 014 相同整体重建表，镜像 001/004/006/007/009/010/014
// 及 016/021 增量列的全部列、外键与约束，仅扩展 type 白名单并追加 version_card_id。
// 执行前 016/021 的列必须已补齐（INSERT ... SELECT 直接引用），
// 并在 migrateDatabase 中临时关闭 foreign_keys（先 DROP 被引用表所必需）。
export const VERSION_CARD_MIGRATION = `
CREATE TABLE cards_new (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('project', 'requirement', 'feature', 'bug', 'task', 'acceptance', 'memo', 'version')),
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
  FOREIGN KEY (project_id, column_key) REFERENCES columns(project_id, key),
  CHECK ((type = 'project' AND column_key = 'project') OR type <> 'project')
);
INSERT INTO cards_new (
  id, project_id, type, title, body, acceptance_criteria, column_key, position,
  session_id, session_adapter_type, context_snapshot, review_kind, review_type, source_card_id, parent_card_id,
  priority, tags_json, card_number, memo_analysis, memo_format, due_at, archived_at,
  git_branch, worktree_path, review_batch_id, version_card_id, created_at, updated_at
)
SELECT
  id, project_id, type, title, body, acceptance_criteria, column_key, position,
  session_id, session_adapter_type, context_snapshot, review_kind, review_type, source_card_id, parent_card_id,
  priority, tags_json, card_number, memo_analysis, memo_format, due_at, archived_at,
  git_branch, worktree_path, review_batch_id, NULL, created_at, updated_at
FROM cards;
DROP TABLE cards;
ALTER TABLE cards_new RENAME TO cards;
CREATE UNIQUE INDEX cards_one_project_card ON cards(project_id, type) WHERE type = 'project';
CREATE INDEX cards_board_order ON cards(project_id, column_key, position, created_at);
CREATE INDEX cards_parent_order ON cards(parent_card_id, position, created_at);
CREATE INDEX cards_active_board ON cards(archived_at, parent_card_id, column_key, position);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_project_number ON cards(project_id, card_number);
CREATE INDEX IF NOT EXISTS cards_version_order ON cards(version_card_id, position, created_at);
`;
