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

/** 工作树拆分维度：任务卡各自一树 / 功能卡共享一树 / 文档卡共享一树。 */
export type GitSplitGranularity = 'task' | 'feature' | 'document'

/** 工作树留存策略：验收后保留 / 干净合并到开发主分支并删除。 */
export type WorktreeRetention = 'keep' | 'merge-and-delete'
