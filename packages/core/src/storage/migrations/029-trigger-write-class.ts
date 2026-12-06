// 写入类别：路由阶段算出并随 trigger 冻结，执行期据此决定串行/并行调度。
// 与难度档无关 —— 难度档只影响权限与超时。
export const TRIGGER_WRITE_CLASS_MIGRATION = `
ALTER TABLE triggers ADD COLUMN write_class TEXT CHECK (write_class IN ('read-only','doc-write','code-write'));
`
