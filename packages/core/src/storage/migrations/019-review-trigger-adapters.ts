// 多模型审查的批次配置必须随触发器持久化，否则排队/恢复执行时会退化成单模型。
export const REVIEW_TRIGGER_ADAPTERS_MIGRATION = `
ALTER TABLE triggers ADD COLUMN review_adapters_json TEXT;
`
