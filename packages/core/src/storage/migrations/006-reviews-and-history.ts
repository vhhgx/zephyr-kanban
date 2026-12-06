export const REVIEWS_AND_HISTORY_MIGRATION = `
CREATE TABLE card_changes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  actor TEXT NOT NULL CHECK (actor IN ('human', 'agent', 'system')),
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX card_changes_card_time ON card_changes(card_id, created_at DESC);

CREATE TABLE document_roots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(project_id, path)
);

CREATE TABLE document_reviews (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reviewing', 'changes_requested', 'approved')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX document_reviews_file_time ON document_reviews(project_id, file_path, created_at DESC);
CREATE UNIQUE INDEX document_reviews_card ON document_reviews(card_id);

CREATE TABLE document_annotations (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES document_reviews(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  quote TEXT NOT NULL,
  comment TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX document_annotations_review_time ON document_annotations(review_id, created_at ASC);
`
