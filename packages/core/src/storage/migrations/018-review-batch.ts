// 多模型交叉审查：同一批次内的执行共享 batch id，并标注 audit / arbiter 角色。
export const REVIEW_BATCH_MIGRATION = `
ALTER TABLE executions ADD COLUMN review_batch_id TEXT;
ALTER TABLE executions ADD COLUMN review_role TEXT;
`
