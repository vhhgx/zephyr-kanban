export const KNOWLEDGE_INJECTED_MIGRATION = `
ALTER TABLE knowledge_entries ADD COLUMN injected INTEGER NOT NULL DEFAULT 1;
UPDATE knowledge_entries SET injected = 0 WHERE file_path = 'INDEX.md';
`;
