export const EXECUTION_RECOVERY_MIGRATION = `
ALTER TABLE cards ADD COLUMN session_adapter_type TEXT;

ALTER TABLE executions ADD COLUMN trigger_id TEXT REFERENCES triggers(id) ON DELETE SET NULL;
CREATE INDEX executions_trigger ON executions(trigger_id);

UPDATE cards
SET session_adapter_type = (
  SELECT executions.adapter_type
  FROM executions
  WHERE executions.card_id = cards.id
    AND executions.session_id = cards.session_id
  ORDER BY executions.started_at DESC, executions.id DESC
  LIMIT 1
)
WHERE session_id IS NOT NULL;
`
