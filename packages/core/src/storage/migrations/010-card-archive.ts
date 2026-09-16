export const CARD_ARCHIVE_MIGRATION = `
ALTER TABLE cards ADD COLUMN archived_at INTEGER;
CREATE INDEX cards_active_board ON cards(archived_at, parent_card_id, column_key, position);
`
