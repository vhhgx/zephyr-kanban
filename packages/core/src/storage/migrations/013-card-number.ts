export const CARD_NUMBER_MIGRATION = `
ALTER TABLE cards ADD COLUMN card_number INTEGER;
UPDATE cards SET card_number = (
  SELECT COUNT(*)
  FROM cards earlier
  WHERE earlier.project_id = cards.project_id
    AND (earlier.created_at < cards.created_at
      OR (earlier.created_at = cards.created_at AND earlier.id <= cards.id))
) WHERE card_number IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_project_number ON cards(project_id, card_number);
`;
