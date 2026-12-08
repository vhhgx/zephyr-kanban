/** 分支建议名：feat/ZK-<卡号>-<标题 slug>；标题无 ascii 片段时只用卡号。 */
export function suggestBranchName(card: { readonly cardNumber: number; readonly title: string }): string {
  const slug = card.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug === '' ? `feat/ZK-${card.cardNumber}` : `feat/ZK-${card.cardNumber}-${slug}`
}

/** 分支名 → 工作树目录名。 */
export function worktreeSlug(branch: string): string {
  return branch.replace(/[^A-Za-z0-9._-]+/g, '-')
}

/**
 * 分支/基线 ref 的格式判据（唯一权威定义）。
 *
 * 首字符必须是字母或数字，顺带挡掉 `-` 开头的值被 git 当成命令行选项；同时禁止 `..`
 * 与结尾 `/`。`GitService.assertValidBranch`、`ProjectService.setDevBranch`、路由层的
 * `gitBranch` / `gitBase` 校验都走这里，避免同一规则在两处写法不同（历史实现里
 * devBranch 允许 `..` 与结尾 `/`，与建树时的校验不一致）。
 */
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/

export function isValidRefName(value: string): boolean {
  const branch = value.trim()
  if (branch === '') return false
  if (!REF_PATTERN.test(branch)) return false
  if (branch.includes('..') || branch.endsWith('/')) return false
  return true
}

/** 工具私有目录：项目内承载知识库与 Git 工作树的统一隐藏目录。 */
export const ZEPHYR_DIR = '.zephyr'
/** 知识库/记忆子目录（内容为 OVERVIEW.md 等固定文件）。 */
export const KNOWLEDGE_SUBDIR = 'knowledge'
/** Git 工作树子目录。 */
export const WORKTREES_SUBDIR = 'worktrees'
/** 聊天/任务图片附件子目录。 */
export const ATTACHMENTS_SUBDIR = 'attachments'
/** 工作树的仓库内相对路径，仅供 UI 文案展示（带结尾斜杠）。 */
export const WORKTREES_DISPLAY = `${ZEPHYR_DIR}/${WORKTREES_SUBDIR}/`

/** 工作树拆分维度：任务卡各自一树 / 功能卡共享一树 / 文档卡共享一树。 */
export type GitSplitGranularity = 'task' | 'feature' | 'document'

/** 工作树留存策略：验收后保留 / 干净合并到开发主分支并删除。 */
export type WorktreeRetention = 'keep' | 'merge-and-delete'
