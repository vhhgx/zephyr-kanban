// 路由决策日志：记录每次路由的决策过程、候选方案、置信度与耗时，供日志页查询与审计。
export const ROUTING_DECISIONS_MIGRATION = `
CREATE TABLE IF NOT EXISTS routing_decisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  card_id TEXT,
  trigger_id TEXT,
  purpose TEXT NOT NULL,
  difficulty TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('rule','agent','manual')),
  adapter TEXT NOT NULL,
  model TEXT,
  permission_mode TEXT,
  candidates_json TEXT,
  reason TEXT,
  confidence REAL,
  latency_ms INTEGER,
  overridden_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decisions_project_time
  ON routing_decisions(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_decisions_purpose
  ON routing_decisions(purpose);
CREATE INDEX IF NOT EXISTS idx_decisions_mode
  ON routing_decisions(mode);
CREATE INDEX IF NOT EXISTS idx_decisions_adapter
  ON routing_decisions(adapter);
CREATE INDEX IF NOT EXISTS idx_decisions_card
  ON routing_decisions(card_id);
CREATE INDEX IF NOT EXISTS idx_decisions_trigger
  ON routing_decisions(trigger_id);
CREATE INDEX IF NOT EXISTS idx_executions_started_at
  ON executions(started_at);
`
