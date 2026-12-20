import type { OverviewCard, OverviewRepository, OverviewWorkspace } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import { phaseLabel } from '../../collaboration.ts'

export type Group = { card: OverviewCard; children: OverviewCard[]; workspace: OverviewWorkspace }
export type GuideDraft = { target: string; sources: string[]; cleaned?: string[] }
export type DetailFocus = {
  tab: 'cards' | 'workspace' | 'trees' | 'merge' | 'guide'
  cardId?: string
  source?: string
  target?: string
}
export const slotNames = { leased: '使用中', idle: '空闲', preview: '验收检出', broken: '不可用', dirty: '有改动' }
const stages: Record<string, string> = { dev: '开发中', ready: '待开发', test: '待测试', release: '待发布' }

export function attention(c: OverviewCard) {
  return c.manualChecks || ['blocked', 'interrupted', 'awaiting_answer', 'awaiting_approval'].includes(c.phase ?? '')
}
export function cardState(c: OverviewCard) {
  if (c.running) return '执行中'
  if (c.manualChecks) return '待补验'
  if (c.acceptanceId) return '待验收'
  return c.phase ? phaseLabel(c) : stages[c.columnKey] ?? '查看卡片'
}
export function workspaceName(w: OverviewWorkspace, repo: OverviewRepository) {
  if (repo.git === 'plain') return '未初始化 Git'
  if (w.branch) return w.branch
  return w.head ? 'HEAD · ' + w.head.slice(0, 8) : w.issue || '无分支'
}
export function files(w: OverviewWorkspace) {
  const c = w.changes
  if (!c) return w.issue ?? ''
  const counts = [c.staged && '已暂存 ' + c.staged, c.unstaged && '未暂存 ' + c.unstaged,
    c.untracked && '未跟踪 ' + c.untracked, c.conflicts && '冲突 ' + c.conflicts].filter(Boolean)
  return counts.join(' · ') || '工作区干净'
}
export function mergeFocus(w: OverviewWorkspace): DetailFocus {
  return w.branch && w.base && w.committed !== null
    ? { tab: 'merge', source: w.branch, target: w.base }
    : { tab: 'merge' }
}
export function deliveryLabel({ card }: Group) {
  if (card.phase === 'awaiting_merge') return '合并分支'
  if (card.acceptanceId) return '试运行与验收'
  return cardState(card)
}
export function needsSave(card: OverviewCard, primary: OverviewWorkspace) {
  const c = primary.changes
  return !!(card.target && !card.directBranch && (card.acceptanceId || card.phase === 'awaiting_merge') &&
    (card.inPlace || primary.branch === card.target) && c && (c.staged || c.unstaged || c.conflicts || (card.inPlace && c.untracked)))
}
export function matchCard(c: OverviewCard, query: string) {
  return !!query && (cardCode(c) + ' ' + c.title).toLowerCase().includes(query)
}
export function cardIssue({ card, workspace }: Group) {
  if (card.phase !== 'in_acceptance' && card.phase !== 'awaiting_merge') return ''
  if (card.directBranch && workspace.kind !== 'primary') return '主目录已切换，请先切回 ' + card.directBranch
  if (card.target && card.verifiedHead && workspace.head !== card.verifiedHead) return '源分支已变化，请重新检查验收版本'
  return ''
}
function rank(g: Group) {
  const c = g.card
  if (c.phase === 'awaiting_merge') return 0
  if (c.acceptanceId && g.children.length) return 1
  if (c.acceptanceId) return 2
  if (attention(c)) return 3
  if (c.running || c.phase === 'merging') return 4
  return 5
}

/** Group by immutable card id across the repository, even if a task used a different worktree. */
export function groupCards(workspaces: OverviewWorkspace[]): Group[] {
  const all = workspaces.flatMap(workspace => workspace.cards.map(card => ({ workspace, card })))
  const ids = new Set(all.map(({ card }) => card.id))
  const children = new Map<string, OverviewCard[]>()
  const groups: Group[] = []
  for (const { workspace, card } of all) {
    if (card.parentId && ids.has(card.parentId)) {
      const list = children.get(card.parentId) ?? []
      list.push(card)
      children.set(card.parentId, list)
    } else groups.push({ workspace, card, children: [] })
  }
  for (const item of groups) {
    const phase = item.card.phase
    item.children = (children.get(item.card.id) ?? []).map(c => c.phase === 'in_acceptance' &&
      (phase === 'awaiting_merge' || phase === 'merging') ? { ...c, phase, manualChecks: false } : c)
  }
  return groups.sort((a,b) => rank(a) - rank(b) || a.card.cardNumber - b.card.cardNumber)
}

export function deliveryAdvice(group: Group, primary: OverviewWorkspace, workspaces: OverviewWorkspace[] = []) {
  const { card, workspace: w } = group
  if (w.issue || cardIssue(group)) return w.issue || cardIssue(group)
  if (card.directBranch) return '在 ' + card.directBranch + ' 直接开发，无需合并。'
  if (card.phase === 'merged') return '已合并，可在待发布列继续。'
  if (!w.branch || !w.base) return ''
  if (w.ahead === null || w.behind === null) return '无法比较分支，请在 Git 管理中检查来源和目标。'
  if (w.ahead === 0) return '目标分支已包含这些提交，无需重复合并。'
  if (card.phase === 'merging') return '正在检查和合并，请等待结果。'
  if (card.target && (card.acceptanceId || card.phase === 'awaiting_merge')) {
    if (!primary.branch) return '主目录处于游离 HEAD，请先切回本地分支。'
    if (workspaces.some(item => item.kind === 'worktree' && item.branch === card.target))
      return '目标分支已在其他工作树检出，请先在该工作树保存改动并切换分支。'
    if (w.kind === 'worktree') return '源分支正在其他工作树使用，请先保存改动并释放该分支。'
    if (primary.branch === w.branch && !card.inPlace) return '主目录正在使用源分支，请先切回其他分支再合并。'
    const temporary = !card.inPlace && primary.branch && primary.branch !== card.target
    if (needsSave(card, primary))
      return card.acceptanceId ? '主目录有改动，可先验收，提交或 Stash 后再合并。' : '请先提交主目录改动或用 Stash 保存，再合并。'
    if (temporary) return (w.behind ? '分支已分叉。' : '可快进。') + '在临时工作树合并，主目录保留在 ' + primary.branch + '。'
    if (w.behind) return '分支已分叉，请先比较差异，再决定合并方式。'
    return card.acceptanceId ? '可快进。验收时可选择立即合并或稍后处理。' : '可快进。确认后将复验并合并到本地目标分支。'
  }
  return w.changes?.total ? '请先处理工作树中的未提交改动。' : '在 Git 管理中对比差异后决定是否合并。'
}
