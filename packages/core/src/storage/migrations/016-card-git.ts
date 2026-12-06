// 卡片级 Git 隔离：分支名与工作树路径归属卡片，返工/继续会话复用同一工作树。
export const CARD_GIT_MIGRATION = `
ALTER TABLE cards ADD COLUMN git_branch TEXT;
ALTER TABLE cards ADD COLUMN worktree_path TEXT;
`
