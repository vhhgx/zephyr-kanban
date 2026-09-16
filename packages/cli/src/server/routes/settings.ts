import type { KanbanCore, UpdateSettingsInput } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

export function registerSettingsRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/settings', async () => ({ settings: core.settings.get() }))

  server.put<{ Body: UpdateSettingsInput }>('/api/v1/settings', async request => ({
    settings: core.settings.update(request.body ?? {}),
  }))
}
