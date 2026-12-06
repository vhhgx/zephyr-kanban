export const DOCUMENT_REVIEW_KIND_MIGRATION = `
ALTER TABLE cards ADD COLUMN review_type TEXT;
UPDATE cards SET review_type = review_kind WHERE review_kind IS NOT NULL;
`
