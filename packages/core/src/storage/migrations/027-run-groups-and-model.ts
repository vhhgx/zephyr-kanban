// 执行组与模型：支持 master/worker/synth 编排，补齐 model 维度，增强 trigger 路由。
// 双写兼容：run_group_id 与 review_batch_id 共存，run_role 与 review_role 共存。
export const RUN_GROUPS_AND_MODEL_MIGRATION = `
ALTER TABLE executions ADD COLUMN run_group_id TEXT;
ALTER TABLE executions ADD COLUMN run_role TEXT CHECK (run_role IN ('master','worker','synth','audit','arbiter'));
ALTER TABLE executions ADD COLUMN model TEXT;
ALTER TABLE triggers ADD COLUMN resolved_adapter TEXT;
ALTER TABLE triggers ADD COLUMN resolved_model TEXT;
ALTER TABLE triggers ADD COLUMN routing_state TEXT NOT NULL DEFAULT 'done' CHECK (routing_state IN ('pending_route','done','failed'));
ALTER TABLE triggers ADD COLUMN decision_id TEXT;
ALTER TABLE triggers ADD COLUMN run_plan_json TEXT;
CREATE INDEX IF NOT EXISTS idx_executions_run_group ON executions(run_group_id);
`
