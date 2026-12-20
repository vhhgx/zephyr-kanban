/** 旧记录只作为原始历史保留，评论、执行记录和旧链接仍能通过原 ID 访问。 */
export const MEMOS_MIGRATION = `
CREATE TABLE IF NOT EXISTS memos (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  analysis TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER,
  legacy_card_id TEXT UNIQUE REFERENCES cards(id) ON DELETE SET NULL,
  converted_card_id TEXT UNIQUE REFERENCES cards(id) ON DELETE SET NULL,
  request_id TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS memos_order ON memos (archived_at, pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS memos_created ON memos (created_at DESC) WHERE archived_at IS NULL;

INSERT INTO memos (id, project_id, title, body, checklist_json, analysis,
                   created_at, updated_at, archived_at, legacy_card_id)
SELECT c.id, c.project_id, c.title, c.body,
  (SELECT json_group_array(json_object('title', i.title, 'completed',
    json(CASE WHEN i.completed THEN 'true' ELSE 'false' END), 'status', i.status))
   FROM (SELECT title, completed, status FROM checklist_items WHERE card_id = c.id ORDER BY position, created_at, id) i),
  c.memo_analysis, c.created_at, c.updated_at, c.archived_at, c.id
FROM cards c
WHERE c.type = 'memo' AND NOT EXISTS (SELECT 1 FROM memos WHERE legacy_card_id = c.id);
`
