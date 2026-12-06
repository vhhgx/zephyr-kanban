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
  }>('/api/v1/cards/:id/orchestrate', async request => {
    if (request.body?.goal !== undefined && typeof request.body.goal !== 'string') {
      throw new DomainError('validation', 'goal must be a string')
    }
    if (request.body?.requestId !== undefined && typeof request.body.requestId !== 'string') {
      throw new DomainError('validation', 'requestId must be a string')
    }
    const outcome = await core.workflow.orchestrate(request.params.id, {
      planOnly: request.body?.planOnly === true,
      ...(typeof request.body?.requestId === 'string' ? { requestId: request.body.requestId } : {}),
      ...(typeof request.body?.goal === 'string' ? { goal: request.body.goal } : {}),
    })
    return {
      groupId: outcome.groupId,
      plan: outcome.plan,
      planOnly: outcome.planOnly,
      workers: outcome.workers,
      synthesis: outcome.synthesis,
      verdict: outcome.verdict ?? null,
    }
  })

  server.get<{ Params: { id: string } }>('/api/v1/run-groups/:id', async request => {
    return { runGroup: core.workflow.runGroup(request.params.id) }
  })

  // 组级停止：无请求体。
  // Fastify 对 POST 强制要求 Content-Type，缺失时直接 415（实测 curl 不带 -H 就会踩到）。
  // 「停止」天然可以无 body，因此为它单独注册一个空体解析器；不影响其它路由。
  server.post<{ Params: { id: string } }>(
    '/api/v1/run-groups/:id/stop',
    async request => await core.workflow.stopRunGroup(request.params.id),
  )
}
