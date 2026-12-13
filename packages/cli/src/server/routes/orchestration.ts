import { DomainError, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

/**
 * 编排相关路由（文档 §7）。
 *
 * - POST /api/v1/cards/:id/orchestrate  启动一次编排；planOnly 只出计划
 * - GET  /api/v1/run-groups/:id         组详情：plan + 执行列表 + 进度
 * - POST /api/v1/run-groups/:id/stop    组级停止（取消未启动 + 停止运行中）
 */
export function registerOrchestrationRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.post<{
    Params: { id: string }
    Body: {
      requestId?: unknown
      planOnly?: unknown
      goal?: unknown
    }
  }>('/api/v1/cards/:id/orchestrate', async (request, reply) => {
    if (request.body?.planOnly !== undefined && typeof request.body.planOnly !== 'boolean') {
      throw new DomainError('validation', 'planOnly must be a boolean')
    }
    if (request.body?.goal !== undefined && typeof request.body.goal !== 'string') {
      throw new DomainError('validation', 'goal must be a string')
    }
    if (request.body?.requestId !== undefined && typeof request.body.requestId !== 'string') {
      throw new DomainError('validation', 'requestId must be a string')
    }
    const outcome = core.workflow.startOrchestration(request.params.id, {
      planOnly: request.body?.planOnly === true,
      ...(typeof request.body?.requestId === 'string' ? { requestId: request.body.requestId } : {}),
      ...(typeof request.body?.goal === 'string' ? { goal: request.body.goal } : {}),
    })
    return reply.code(202).send({ groupId: outcome.groupId })
  })

  server.get<{ Params: { id: string } }>('/api/v1/run-groups/:id', async request => {
    return { runGroup: core.workflow.runGroup(request.params.id) }
  })

  // 组级停止：无请求体。

  server.post<{ Params: { id: string } }>(
    '/api/v1/run-groups/:id/stop',
    async request => await core.workflow.stopRunGroup(request.params.id),
  )
}
