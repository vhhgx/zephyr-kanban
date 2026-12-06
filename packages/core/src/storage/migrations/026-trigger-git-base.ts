// 触发器的 Git 基线：gitBase 决定工作树从哪个分支切出，必须随触发器持久化。
// 否则排队/恢复后的执行只剩「项目开发主分支」，显式指定的基线在排队期间丢失。
export const TRIGGER_GIT_BASE_MIGRATION = `
ALTER TABLE triggers ADD COLUMN git_base TEXT;
`
