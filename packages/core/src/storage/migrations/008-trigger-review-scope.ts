export const TRIGGER_REVIEW_SCOPE_MIGRATION = `
ALTER TABLE triggers ADD COLUMN review_scope_json TEXT NOT NULL DEFAULT '[]';
`
