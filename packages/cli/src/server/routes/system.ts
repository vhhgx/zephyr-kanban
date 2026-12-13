import { invariant, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

export function registerSystemRoutes(server: FastifyInstance, core: KanbanCore) {
  // All system management operations (including local command trials) require admin.
  server.post<{ Params: { id: string; action: string }; Body: Record<string, unknown> }>(
    '/api/v1/admin/systems/:id/:action',
    async (request) => {
      const { id, action } = request.params
      invariant(
        request.zephyrAuthKind === 'loopback' || request.zephyrPrincipal?.scopes.includes('admin'),
        'forbidden',
        '需要管理员权限',
      )
      invariant(
        request.body && typeof request.body === 'object' && !Array.isArray(request.body),
        'validation',
        '请求体必须为对象',
      )
      return (await core.system.action(id, action, request.body)) ?? { ok: true }
    },
  )
}
