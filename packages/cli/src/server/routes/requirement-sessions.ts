import type { FastifyInstance } from 'fastify'
import { DomainError, type KanbanCore, type SessionFeatureInput, type SessionFeaturePreview } from '@zephyr-kanban/core'
import { assertPermissionModeAllowed } from '../permissions.js'
import { registerSessionImages } from './session-images.js'
import { sessionVisibility } from '../session-visibility.js'
import { featureDrafts } from '../feature-drafts.js'

export function registerRequirementSessionRoutes(server: FastifyInstance, core: KanbanCore, databaseFile: string): void {
  const sessionImages = registerSessionImages(server, core, databaseFile)
  const featurePath = '/api/v1/requirement-sessions/:id/messages/:messageId/features'
  type SourceParams = { id: string; messageId: string }
  server.get<{ Params: SourceParams }>(featurePath, async (request, reply): Promise<SessionFeaturePreview> => {
    reply.header('Cache-Control', 'private, no-store')
    const { content, revision, links } = core.workflow.featureSource(request.params.id, request.params.messageId)
    return { revision, links, features: featureDrafts(content) }
  })
  server.post<{ Params: SourceParams; Body: SessionFeatureInput }>(featurePath, async (request, reply) => {
    const result = core.workflow.createSessionFeatures(request.params.id, request.params.messageId, request.body)
    return reply.status(result.created.length ? 201 : 200).send(result)
  })
  server.get('/api/v1/requirement-sessions', async (request: any) => ({
    sessions: core.requirementSessions.list(typeof request.query?.projectId === 'string' ? request.query.projectId : undefined),
  }))

  server.post('/api/v1/requirement-sessions', async (request: any, reply) => reply.status(201).send({
    session: core.requirementSessions.create(
      typeof request.body?.projectId === 'string' ? request.body.projectId : null,
      typeof request.body?.title === 'string' ? request.body.title : '',
    ),
  }))

  server.get('/api/v1/requirement-sessions/:id', async (request, reply) => {
    const id = (request.params as { id: string }).id
    reply.header('Cache-Control', 'private, no-store')
    const view = sessionVisibility(request)
    const turn = view.snapshot(core.workflow.sessionSnapshot(id))
    const detail = core.requirementSessions.get(id)
    return {
      ...detail,
      messages: detail.messages.map(message => view.message(core.workflow.sessionActivity.decorate(message))),
      running: turn !== null,
      turn,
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
    const message = core.requirementSessions.updateMessage(request.params.id, request.params.messageId, request.body.content)
    core.workflow.sessionActivity.clear(request.params.id, request.params.messageId)
    return { message }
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
    sessionImages.clear(id)
    core.requirementSessions.delete(id)
    core.workflow.sessionActivity.clear(id)
    return { deleted: true }
  })

  server.post('/api/v1/requirement-sessions/:id/run', async (request: any, reply) => {
    const body = request.body
    if (body === null || typeof body !== 'object' || Array.isArray(body) || typeof body.content !== 'string') {
      throw new DomainError('validation', 'content must be a string')
    }
    if (body.reviewMessageId !== undefined && (typeof body.reviewMessageId !== 'string' || !body.reviewMessageId.trim())) {
      throw new DomainError('validation', '请选择一条审计回复')
    }
    if (body.boardMode !== undefined && !['development', 'work'].includes(body.boardMode)) {
      throw new DomainError('validation', '无效的看板模式')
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
    const id = (request.params as { id: string }).id
    const result = await core.workflow.runSessionTurn(id, {
      content: body.content,
      ...(body.reviewMessageId === undefined ? {} : { reviewMessageId: body.reviewMessageId }),
      ...(body.boardMode === undefined ? {} : { boardMode: body.boardMode }),
      ...(body.images === undefined ? {} : { images: sessionImages.resolve(id, projectId, body.images) }),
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
