// 成员顺序同时决定共享工作区的修复顺序。保留原始清单用于重放及追溯。
export const REVIEW_FIXES_MIGRATION = `
CREATE TABLE IF NOT EXISTS review_fixes (
  feature_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('direct','shared','independent')),
  member_ids TEXT NOT NULL
);
`
