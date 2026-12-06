// 执行记录补充缓存 Token 与首字/生成耗时指标，支持精确 tok/s 速度与缓存命中率展示。
export const EXECUTION_TOKEN_METRICS_MIGRATION = `
ALTER TABLE executions ADD COLUMN cache_read_tokens INTEGER;
ALTER TABLE executions ADD COLUMN cache_write_tokens INTEGER;
ALTER TABLE executions ADD COLUMN first_token_at INTEGER;
ALTER TABLE executions ADD COLUMN duration_api_ms INTEGER;
`
