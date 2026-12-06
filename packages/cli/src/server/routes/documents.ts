import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { DomainError, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

const MAX_DOCUMENT_BYTES = 1_000_000
const REMOTE_FETCH_TIMEOUT_MS = 15_000

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new DomainError('validation', `${field} is required`)
  return value
}

function parseIpv4(ip: string): readonly [number, number, number, number] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value < 0 || value > 255) return null
    octets.push(value)
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!]
}

function isPrivateOrReservedIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets
  return a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || a >= 224 // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved & broadcast
}

function parseIpv6(ip: string): readonly number[] | null {
  if (!ip.includes(':')) return null
  const halves = ip.split('::')
  if (halves.length > 2) return null

  const parseSegment = (segment: string, allowIpv4Tail: boolean): number[] | null => {
    if (segment === '') return []
    const parts = segment.split(':')
    const result: number[] = []
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!
      if (allowIpv4Tail && index === parts.length - 1 && part.includes('.')) {
        const ipv4 = parseIpv4(part)
        if (ipv4 === null) return null
        result.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3])
        continue
      }
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return null
      result.push(Number.parseInt(part, 16))
    }
    return result
  }

  if (halves.length === 1) {
    const groups = parseSegment(halves[0]!, true)
    return groups !== null && groups.length === 8 ? groups : null
  }
  const head = parseSegment(halves[0]!, false)
  const tail = parseSegment(halves[1]!, true)
  if (head === null || tail === null) return null
  const missing = 8 - head.length - tail.length
  if (missing < 0) return null
  return [...head, ...Array<number>(missing).fill(0), ...tail]
}

function isPrivateOrReservedIp(raw: string): boolean {
  const ip = raw.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!
  const ipv4 = parseIpv4(ip)
  if (ipv4 !== null) return isPrivateOrReservedIpv4(ipv4)
  const ipv6 = parseIpv6(ip)
  if (ipv6 !== null) {
    const [g0, g1, g2, g3, g4, g5] = ipv6 as [number, number, number, number, number, number, number, number]
    const isZeroPrefix96 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
    const isIpv4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff
    const isIpv4Translated = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0
    const isNat64 = g0 === 0x0064 && g1 === 0xff9b // 64:ff9b::/96 & 64:ff9b:1::/48
    const isDiscardOnly = g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0
    const isUniqueLocal = (g0 & 0xfe00) === 0xfc00 // fc00::/7
    const isLinkLocal = (g0 & 0xffc0) === 0xfe80 // fe80::/10
    const isMulticast = (g0 & 0xff00) === 0xff00 // ff00::/8
    return isZeroPrefix96
      || isIpv4Mapped
      || isIpv4Translated
      || isNat64
      || isDiscardOnly
      || isUniqueLocal
      || isLinkLocal
      || isMulticast
  }
  return false
}

/**
 * 拒绝回环、私网与云元数据地址：远程文档导入只允许公网 HTTP(S)，
 * 防止 SSRF 打到本机服务或内网端点（审计 AUD-02）。
 */
async function assertPublicHost(parsed: URL): Promise<void> {
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const privateHost = host === 'localhost'
    || host.endsWith('.localhost')
    || host === 'metadata.google.internal'
    || isPrivateOrReservedIp(host)
  if (privateHost) {
    throw new DomainError('forbidden', 'Remote document host must be a public address', { host })
  }
  if (isIP(host) !== 0) return
  let resolved: readonly { address: string }[]
  try {
    resolved = await lookup(host, { all: true })
  } catch {
    throw new DomainError('validation', 'Remote document host could not be resolved', { host })
  }
  if (resolved.length === 0 || resolved.some(entry => isPrivateOrReservedIp(entry.address))) {
    throw new DomainError('validation', 'Remote document host resolves to a non-public address', { host })
  }
}

/** 流式读取并限制总量，避免 1MB 限制在整段读入之后才生效。 */
async function readLimited(response: Response): Promise<string> {
  const body = response.body
  if (body === null) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_DOCUMENT_BYTES) {
      throw new DomainError('validation', 'Document is too large')
    }
    return text
  }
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

async function fetchRemoteDocument(parsed: URL): Promise<string> {
  await assertPublicHost(parsed)
  let response: Response
  try {
    response = await fetch(parsed, { redirect: 'error', signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS) })
  } catch (error) {
    if (error instanceof DomainError) throw error
    const name = error instanceof Error ? error.name : ''
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw new DomainError('unavailable', 'Remote document fetch timed out')
    }
    throw new DomainError('unavailable', 'Remote document fetch failed')
  }
  if (!response.ok) throw new DomainError('unavailable', `Document fetch failed: HTTP ${response.status}`)
  try {
    const content = await readLimited(response)
    if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) throw new DomainError('validation', 'Document is too large')
    return content
  } catch (error) {
    if (error instanceof DomainError) throw error
    const name = error instanceof Error ? error.name : ''
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw new DomainError('unavailable', 'Remote document fetch timed out')
    }
    throw new DomainError('unavailable', 'Remote document fetch failed')
  }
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

  server.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/v1/projects/:id/documents/content',
    async request => core.documents.readDocument(
      request.params.id,
      requiredString(request.query?.path, 'path'),
    ),
  )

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
      const content = await fetchRemoteDocument(parsed)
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
    const content = await fetchRemoteDocument(parsed)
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
