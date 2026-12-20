// NULL 保留旧触发器按协同配置选择隔离策略的语义。
export const TRIGGER_GIT_ISOLATION_MIGRATION = `
ALTER TABLE triggers ADD COLUMN git_isolation TEXT CHECK (git_isolation IN ('none', 'worktree'));
`
