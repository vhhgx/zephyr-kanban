export const CARD_DETAILS_MIGRATION = `
ALTER TABLE cards ADD COLUMN parent_card_id TEXT REFERENCES cards(id) ON DELETE CASCADE;
ALTER TABLE cards ADD COLUMN priority TEXT NOT NULL DEFAULT 'none' CHECK (priority IN ('none', 'low', 'medium', 'high'));
ALTER TABLE cards ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE cards ADD COLUMN due_at INTEGER;

CREATE INDEX cards_parent_order ON cards(parent_card_id, position, created_at);

CREATE TABLE checklist_items (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  position REAL NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX checklist_card_order ON checklist_items(card_id, position, created_at);
`
