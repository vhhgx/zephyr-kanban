import { DomainError, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new DomainError('validation', `${field} is required`)
  return value
}

export function registerDocumentRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get<{ Params: { id: string } }>('/api/v1/projects/:id/document-roots', async request => ({
    roots: core.documents.roots(request.params.id),
    files: core.documents.files(request.params.id),
  }))

  server.post<{ Params: { id: string }; Body: { label?: unknown; path?: unknown; create?: unknown } }>(
    '/api/v1/projects/:id/document-roots',
    async (request, reply) => reply.status(201).send({
      root: core.documents.addRoot(
        request.params.id,
        requiredString(request.body?.label, 'label'),
        requiredString(request.body?.path, 'path'),
        { create: request.body?.create === true },
      ),
    }),
  )

  server.delete<{ Params: { id: string; rootId: string } }>('/api/v1/projects/:id/document-roots/:rootId', async request => {
    core.documents.removeRoot(request.params.id, request.params.rootId)
    return { ok: true }
  })

  server.post<{ Params: { id: string }; Body: { filePath?: unknown } }>(
    '/api/v1/projects/:id/document-reviews',
    async (request, reply) => reply.status(201).send(core.documents.startReview(
      request.params.id,
      requiredString(request.body?.filePath, 'filePath'),
    )),
  )

  server.post<{ Params: { id: string }; Body: { url?: unknown; title?: unknown } }>(
    '/api/v1/projects/:id/document-reviews/remote', async (request, reply) => {
      const url = requiredString(request.body?.url, 'url')
      let parsed: URL
      try { parsed = new URL(url) } catch { throw new DomainError('validation', 'Document URL is invalid') }
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new DomainError('validation', 'Only plain HTTP(S) document URLs are allowed')
      const response = await fetch(parsed, { redirect: 'error' })
      if (!response.ok) throw new DomainError('unavailable', `Document fetch failed: HTTP ${response.status}`)
      const content = await response.text()
      if (content.length > 1_000_000) throw new DomainError('validation', 'Document is too large')
      return reply.status(201).send(core.documents.startReviewFromContent(request.params.id, typeof request.body?.title === 'string' ? request.body.title : parsed.pathname.split('/').pop() || '远程文档', content))
    },
  )

  server.get<{ Params: { reviewId: string } }>('/api/v1/document-reviews/:reviewId', async request => (
    core.documents.detail(request.params.reviewId)
  ))

  server.post<{ Params: { reviewId: string } }>('/api/v1/document-reviews/:reviewId/refresh', async request => (
    core.documents.refresh(request.params.reviewId)
  ))

  server.post<{
    Params: { reviewId: string }
    Body: { startOffset?: unknown; endOffset?: unknown; quote?: unknown; sourceText?: unknown; comment?: unknown }
  }>('/api/v1/document-reviews/:reviewId/annotations', async (request, reply) => {
    if (typeof request.body?.startOffset !== 'number' || typeof request.body.endOffset !== 'number') {
      throw new DomainError('validation', 'Annotation offsets are required')
    }
    return reply.status(201).send({ annotation: core.documents.annotate(request.params.reviewId, {
      startOffset: request.body.startOffset,
      endOffset: request.body.endOffset,
      quote: requiredString(request.body.quote, 'quote'),
      sourceText: requiredString(request.body.sourceText, 'sourceText'),
      comment: requiredString(request.body.comment, 'comment'),
    }) })
  })

  server.patch<{
    Params: { reviewId: string; annotationId: string }
    Body: { resolved?: unknown }
  }>('/api/v1/document-reviews/:reviewId/annotations/:annotationId', async request => {
    if (typeof request.body?.resolved !== 'boolean') throw new DomainError('validation', 'resolved must be a boolean')
    return { annotation: core.documents.resolveAnnotation(
      request.params.reviewId,
      request.params.annotationId,
      request.body.resolved,
    ) }
  })
}
