import type { Card, KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

export interface ApprovalNotification {
  readonly id: string
  readonly projectId: string
  readonly projectName: string
  readonly card: Card
  readonly kind: 'review' | 'acceptance'
}

export function pendingApprovals(core: KanbanCore): readonly ApprovalNotification[] {
  // 已归档项目不再进入全局待确认列表，避免历史项目持续占据通知角标。
  return core.projects.list()
    .filter(project => project.status !== 'archived')
    .flatMap(project => core.projects.board(project.id).cards.flatMap(card => {
      const kind = card.columnKey === 'review'
        ? 'review'
        : card.type === 'acceptance' && card.columnKey === 'test'
          ? 'acceptance'
          : null
      return kind === null ? [] : [{ id: `${kind}:${card.id}`, projectId: project.id, projectName: project.name, card, kind }]
    }))
}

export function registerNotificationRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/notifications', async () => ({ notifications: pendingApprovals(core) }))
}
