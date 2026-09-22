import type { FastifyInstance } from 'fastify'
import type { KanbanCore } from '@zephyr-kanban/core'
export function registerRequirementSessionRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/requirement-sessions', async (request: any) => ({ sessions: core.requirementSessions.list(typeof request.query?.projectId === 'string' ? request.query.projectId : undefined) }))
  server.post('/api/v1/requirement-sessions', async (request: any, reply) => reply.status(201).send({ session: core.requirementSessions.create(typeof request.body?.projectId === 'string' ? request.body.projectId : null, typeof request.body?.title === 'string' ? request.body.title : '') }))
  server.get('/api/v1/requirement-sessions/:id', async request => core.requirementSessions.get((request.params as {id:string}).id))
  server.post('/api/v1/requirement-sessions/:id/messages', async (request: any, reply) => reply.status(201).send({ message: core.requirementSessions.addMessage(request.params.id, request.body?.role ?? 'user', request.body?.content ?? '', request.body?.channel === 'reasoning' ? 'reasoning' : request.body?.channel === 'answer' ? 'answer' : null) }))
  server.patch('/api/v1/requirement-sessions/:id/messages/:messageId', async (request: any) => ({ message: core.requirementSessions.updateMessage(request.params.id, request.params.messageId, typeof request.body?.content === 'string' ? request.body.content : '') }))
  server.patch('/api/v1/requirement-sessions/:id', async (request: any) => ({ session: core.requirementSessions.update(request.params.id, request.body?.status ?? 'active', request.body?.draftContent ?? '') }))
}
