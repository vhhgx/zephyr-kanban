import { DomainError, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

const MAX_DOCUMENT_BYTES = 1_000_000

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new DomainError('validation', `${field} is required`)
  return value
}

/**
 * 拒绝回环、私网与云元数据地址：远程文档导入只允许公网 HTTP(S)，
 * 防止 SSRF 打到本机服务或内网端点（审计 AUD-02）。
 */
function assertPublicHost(parsed: URL): void {
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const privateHost = host === 'localhost'
    || host.endsWith('.localhost')
    || host === '::1'
    || host === '0.0.0.0'
    || host === 'metadata.google.internal'
    || host === '100.100.100.200'
    || /^127\./.test(host)
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^169\.254\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^fc[0-9a-f]{2}:/.test(host)
    || /^fd[0-9a-f]{2}:/.test(host)
    || /^fe80:/.test(host)
  if (privateHost) {
    throw new DomainError('forbidden', 'Remote document host must be a public address', { host })
  }
}

/** 流式读取并限制总量，避免 1MB 限制在整段读入之后才生效。 */
async function readLimited(response: Response): Promise<string> {
  const body = response.body
  if (body === null) return await response.text()
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_DOCUMENT_BYTES) {
      await reader.cancel()
      throw new DomainError('validation', 'Document is too large')
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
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
      assertPublicHost(parsed)
      const response = await fetch(parsed, { redirect: 'error' })
      if (!response.ok) throw new DomainError('unavailable', `Document fetch failed: HTTP ${response.status}`)
      const content = await readLimited(response)
      if (content.length > MAX_DOCUMENT_BYTES) throw new DomainError('validation', 'Document is too large')
      const title = typeof request.body?.title === 'string' ? request.body.title : parsed.pathname.split('/').pop() || '远程文档'
      return reply.status(201).send(core.documents.startReviewFromContent(request.params.id, title, content, parsed.toString()))
    },
  )

  server.get<{ Params: { reviewId: string } }>('/api/v1/document-reviews/:reviewId', async request => (
    core.documents.detail(request.params.reviewId)
  ))

  server.post<{ Params: { reviewId: string } }>('/api/v1/document-reviews/:reviewId/refresh', async request => {
    const detail = core.documents.detail(request.params.reviewId)
    const sourceUrl = detail.review.sourceUrl
    if (sourceUrl === null) return core.documents.refresh(request.params.reviewId)
    // 远程文档：重新抓取源内容（本地文件与 card 型仍走 refresh 自身逻辑）。
    let parsed: URL
    try { parsed = new URL(sourceUrl) } catch { throw new DomainError('validation', 'Document URL is invalid') }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new DomainError('validation', 'Only plain HTTP(S) document URLs are allowed')
    assertPublicHost(parsed)
    const response = await fetch(parsed, { redirect: 'error' })
    if (!response.ok) throw new DomainError('unavailable', `Document fetch failed: HTTP ${response.status}`)
    const content = await readLimited(response)
    return core.documents.refreshWithContent(request.params.reviewId, content)
  })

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
