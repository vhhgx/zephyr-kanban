import type { Card, KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

export interface ApprovalNotification {
  readonly id: string
  readonly projectId: string
  readonly projectName: string
  readonly card: Card
  readonly kind: 'review' | 'acceptance' | 'plan'
}

export function pendingApprovals(core: KanbanCore): readonly ApprovalNotification[] {
  // 已归档项目不再进入全局待确认列表，避免历史项目持续占据通知角标。
  const projects = core.projects.list()
  const names = new Map(projects.map(project => [project.id, project.name]))
  const plans = core.repository.listPendingPlans().map(card => ({
    id: 'plan:' + card.id, projectId: card.projectId!, projectName: names.get(card.projectId!)!, card, kind: 'plan' as const,
  }))
  const reviews = projects
    .filter(project => project.status !== 'archived')
    .flatMap(project => core.projects.board(project.id).cards.flatMap<ApprovalNotification>(card => {
      if (card.mode === 'work' || card.inactiveAcceptance) return []
      const kind = card.columnKey === 'review'
        ? 'review'
        : card.type === 'acceptance' && card.columnKey === 'test'
          ? 'acceptance'
          : null
      return kind === null ? [] : [{ id: `${kind}:${card.id}`, projectId: project.id, projectName: project.name, card, kind }]
    }))
  return [...plans, ...reviews]
}

export function registerNotificationRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/notifications', async () => ({ notifications: pendingApprovals(core) }))
}
