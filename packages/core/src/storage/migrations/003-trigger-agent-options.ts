export const TRIGGER_AGENT_OPTIONS_MIGRATION = `
ALTER TABLE triggers ADD COLUMN adapter_type TEXT;
ALTER TABLE triggers ADD COLUMN permission_mode TEXT;
`
