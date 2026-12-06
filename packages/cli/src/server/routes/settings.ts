import { DomainError, type KanbanCore, type UpdateSettingsInput } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { isPrivilegedRequest } from '../permissions.js'

export function registerSettingsRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/settings', async () => ({ settings: core.settings.get() }))

  // 设置更新同时受 scope（write）与「危险档特权」两道约束：把 bypassPermissions /
  // danger-full-access / yolo 写成默认值，等价于让后续每一次执行都无沙箱运行，
  // 因此和单次请求一样只允许回环或 admin scope 写入。
  server.put<{ Body: UpdateSettingsInput }>('/api/v1/settings', async request => {
    if (request.body === null || request.body === undefined || typeof request.body !== 'object' || Array.isArray(request.body)) {
      throw new DomainError('validation', 'Settings payload must be an object')
    }
    return {
      settings: core.settings.update(request.body, {
        allowDangerousPermissionModes: isPrivilegedRequest(request),
      }),
    }
  })
}
