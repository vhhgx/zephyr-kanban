import { TOKEN_SCOPES, type KanbanCore, type TokenScope } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

function parseScopes(value: unknown): readonly TokenScope[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  if (!value.every(scope => typeof scope === 'string' && TOKEN_SCOPES.includes(scope as TokenScope))) return null
  return [...new Set(value as TokenScope[])]
}

export function registerTokenRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/tokens', async () => ({ tokens: core.auth.list() }))

  server.post<{ Body: { scopes?: unknown; label?: unknown } }>('/api/v1/tokens', async (request, reply) => {
    const scopes = parseScopes(request.body?.scopes)
    const label = typeof request.body?.label === 'string' ? request.body.label : ''
    if (scopes === null || label.trim() === '') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Valid scopes and label are required' } })
    }
    return reply.status(201).send({ token: core.auth.issue(scopes, label) })
  })

  server.post<{ Params: { id: string } }>('/api/v1/tokens/:id/revoke', async request => {
    core.auth.revoke(request.params.id)
    return { ok: true }
  })

  server.post<{ Params: { id: string } }>('/api/v1/tokens/:id/rotate', async request => ({
    token: core.auth.rotate(request.params.id),
  }))
}
