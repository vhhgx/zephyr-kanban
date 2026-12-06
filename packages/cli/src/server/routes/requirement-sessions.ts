import type { FastifyInstance } from 'fastify'
import { DomainError, type KanbanCore } from '@zephyr-kanban/core'
import { assertPermissionModeAllowed } from '../permissions.js'

export function registerRequirementSessionRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/requirement-sessions', async (request: any) => ({
    sessions: core.requirementSessions.list(typeof request.query?.projectId === 'string' ? request.query.projectId : undefined),
  }))

  server.post('/api/v1/requirement-sessions', async (request: any, reply) => reply.status(201).send({
    session: core.requirementSessions.create(
      typeof request.body?.projectId === 'string' ? request.body.projectId : null,
      typeof request.body?.title === 'string' ? request.body.title : '',
    ),
  }))

  server.get('/api/v1/requirement-sessions/:id', async request => {
    const id = (request.params as { id: string }).id
    return {
      ...core.requirementSessions.get(id),
      running: core.workflow.isSessionRunning(id),
    }
  })

  server.post('/api/v1/requirement-sessions/:id/messages', async (request: any, reply) => {
    if (typeof request.body?.content !== 'string') {
      throw new DomainError('validation', 'content must be a string')
    }
    return reply.status(201).send({
      message: core.requirementSessions.addMessage(
        request.params.id,
        request.body?.role ?? 'user',
        request.body.content,
        request.body?.channel === 'reasoning' ? 'reasoning' : request.body?.channel === 'answer' ? 'answer' : null,
      ),
    })
  })

  server.patch('/api/v1/requirement-sessions/:id/messages/:messageId', async (request: any) => {
    if (typeof request.body?.content !== 'string') {
      throw new DomainError('validation', 'content must be a string')
    }
    return {
      message: core.requirementSessions.updateMessage(request.params.id, request.params.messageId, request.body.content),
    }
  })

  server.patch('/api/v1/requirement-sessions/:id', async (request: any) => {
    const body = request.body
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new DomainError('validation', 'Session update payload must be an object')
    }
    if (body.draftContent !== undefined && typeof body.draftContent !== 'string') {
      throw new DomainError('validation', 'draftContent must be a string')
    }
    if (body.title !== undefined && typeof body.title !== 'string') {
      throw new DomainError('validation', 'title must be a string')
    }
    if (body.projectId !== undefined && body.projectId !== null && typeof body.projectId !== 'string') {
      throw new DomainError('validation', 'projectId must be a string or null')
    }
    const id = (request.params as { id: string }).id
    let session = core.requirementSessions.get(id).session
    if (body.title !== undefined || body.projectId !== undefined) {
      session = core.requirementSessions.updateMeta(id, {
        ...(body.title === undefined ? {} : { title: body.title }),
        ...(body.projectId === undefined ? {} : { projectId: body.projectId }),
      })
    }
    if (body.status !== undefined || body.draftContent !== undefined) {
      session = core.requirementSessions.update(
        id,
        body.status ?? session.status,
        body.draftContent ?? session.draftContent,
      )
    }
    return { session }
  })

  server.delete('/api/v1/requirement-sessions/:id', async request => {
    const id = (request.params as { id: string }).id
    await core.workflow.stopSessionTurn(id)
    core.requirementSessions.delete(id)
    return { deleted: true }
  })

  server.post('/api/v1/requirement-sessions/:id/run', async (request: any, reply) => {
    const body = request.body
    if (body === null || typeof body !== 'object' || Array.isArray(body) || typeof body.content !== 'string') {
      throw new DomainError('validation', 'content must be a string')
    }
    const adapterType = typeof body.adapterType === 'string' && body.adapterType.trim() !== '' ? body.adapterType.trim() : undefined
    const permissionMode = typeof body.permissionMode === 'string' && body.permissionMode.trim() !== '' ? body.permissionMode.trim() : undefined
    assertPermissionModeAllowed(request, permissionMode, adapterType)
    const projectId = body.projectId === null ? null : typeof body.projectId === 'string' ? body.projectId : undefined
    const attachedCardIds = Array.isArray(body.attachedCardIds)
      ? body.attachedCardIds.filter((item: unknown): item is string => typeof item === 'string' && item.trim() !== '').slice(0, 5)
      : undefined
    const attachedDocumentPaths = Array.isArray(body.attachedDocumentPaths)
      ? body.attachedDocumentPaths.filter((item: unknown): item is string => typeof item === 'string' && item.trim() !== '').slice(0, 5)
      : undefined
    const result = await core.workflow.runSessionTurn((request.params as { id: string }).id, {
      content: body.content,
      ...(adapterType === undefined ? {} : { adapterType }),
      ...(permissionMode === undefined ? {} : { permissionMode }),
      ...(projectId === undefined ? {} : { projectId }),
      ...(attachedCardIds === undefined ? {} : { attachedCardIds }),
      ...(attachedDocumentPaths === undefined ? {} : { attachedDocumentPaths }),
    })
    return reply.status(202).send(result)
  })

  server.post('/api/v1/requirement-sessions/:id/stop', async request => {
    return core.workflow.stopSessionTurn((request.params as { id: string }).id)
  })
}
