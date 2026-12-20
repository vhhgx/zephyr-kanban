import { canRecheckFinding } from '@zephyr-kanban/core/domain/state-machine'
import type { BoardMode, Card, Column, ColumnKey, Project } from '@zephyr-kanban/core'

export type ProjectAction =
  | 'review'
  | 'toggle-status'
  | 'archive'
  | 'git'
  | 'launcher'
  | 'overview'
  | 'filter'
  | 'settings'
  | 'repos'
  | 'collaboration'

export const workStages: Record<ColumnKey, string> = {
  project: '项目',
  backlog: '工作池',
  review: '工作文档审阅',
  ready: 'Todo 待办',
  dev: '执行中',
  test: '成果检查',
  release: '工作交付',
  done: '已完成',
  archive: '归档',
}

export function columnsForMode(columns: readonly Column[], mode: BoardMode) {
  return mode === 'work'
    ? columns.map((column) => ({ ...column, name: workStages[column.key], hasTrigger: false, triggerAction: null }))
    : columns
}

export function inMode(card: Card, mode: BoardMode): boolean {
  return card.type === 'project' || (card.mode ?? 'development') === mode
}

export function canRecheck(card: Card, cards: readonly Card[]): boolean {
  return (
    !!card.sourceCardId &&
    card.type === 'bug' &&
    canRecheckFinding(
      card,
      cards.find((source) => source.id === card.sourceCardId),
    )
  )
}

export function workTypeName(card: Card): string {
  return card.type === 'requirement' ? '工作目标' : card.type === 'memo' ? '备忘' : 'Todo'
}

/** A scoped card executes in the repository that owns its module. */
export function cardRepository(projects: readonly Project[], card: Card) {
  const project = projects.find((p) => p.id === card.projectId)
  const module = project?.moduleOptions?.find((m) => m.id === card.repoScope?.[0])
  if (!project || !module) return project
  return { ...project, repoId: module.repoId, path: module.path, devBranch: module.devBranch }
}

export function moduleFilters(card: Card, project?: string) {
  const prefix = project ? project + ' / ' : ''
  return (card.modules ?? []).flatMap((m) => [
    { value: 'repo:' + m.repoId, label: '仓库 · ' + prefix + m.repo },
    { value: 'module:' + m.id, label: '模块 · ' + prefix + m.repo + ' / ' + m.name },
    { value: 'role:' + m.role, label: '角色 · ' + m.role },
    ...m.owners.map((owner) => ({ value: 'owner:' + owner, label: '负责人 · ' + owner })),
  ])
}

export function reviewFixRestriction(card: Card, anchor?: Card): string {
  if (card.reviewFixCheck?.reason) return card.reviewFixCheck.reason
  if (card.gitBranch || card.worktreePath) return '已绑定 ' + (card.gitBranch || card.worktreePath)
  if (card.phase) return '已有协同任务，请单独处理'
  if (anchor && (card.versionCardId !== anchor.versionCardId ||
    JSON.stringify(card.repoScope ?? []) !== JSON.stringify(anchor.repoScope ?? []))) return '不同模块或版本'
  return ''
}
