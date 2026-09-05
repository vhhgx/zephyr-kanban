import { randomBytes } from 'node:crypto'
import type { AuthPrincipal, KanbanCore, TokenScope } from '@zephyr-kanban/core'
import type { FastifyInstance, FastifyRequest } from 'fastify'

declare module 'fastify' {
  interface FastifyRequest {
    zephyrPrincipal: AuthPrincipal | null
    zephyrAuthKind: 'loopback' | 'token' | 'cookie' | null
  }
}

const SESSION_COOKIE = 'zephyr_session'
const CSRF_COOKIE = 'zephyr_csrf'

function bearerToken(request: FastifyRequest): string | undefined {
  const value = request.headers.authorization
  if (value !== undefined) return /^Bearer\s+(.+)$/i.exec(value)?.[1]
  const protocols = request.headers['sec-websocket-protocol']
  const protocol = typeof protocols === 'string'
    ? protocols.split(',').map(item => item.trim()).find(item => item.startsWith('bearer.'))
    : undefined
  return protocol?.slice('bearer.'.length)
}

function requiredScope(request: FastifyRequest): TokenScope {
  if (request.url.startsWith('/api/v1/tokens')) return 'admin'
  if (request.url.includes('/approve') || request.url.includes('/reject')) return 'approve'
  if (request.url.startsWith('/ws/terminal')) return 'terminal'
  return ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? 'read' : 'write'
}

function publicApi(path: string): boolean {
  return path === '/api/v1/health'
    || path === '/api/v1/auth/status'
    || path === '/api/v1/auth/login'
    || path === '/api/v1/auth/setup'
}

function clientAddress(request: FastifyRequest): string {
  const forwarded = request.headers['x-forwarded-for']
  if (forwarded === undefined) return request.ip
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim()
  if (first === undefined || first === '' || first === '127.0.0.1' || first === '::1') return 'proxied-client'
  return first
}

function cookieOptions(request: FastifyRequest, httpOnly: boolean) {
  return {
    httpOnly,
    sameSite: 'strict' as const,
    secure: request.protocol === 'https',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  }
}

export function installAuth(server: FastifyInstance, core: KanbanCore): void {
  server.decorateRequest('zephyrPrincipal', null)
  server.decorateRequest('zephyrAuthKind', null)

  server.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/') && !request.url.startsWith('/ws/')) return
    if (publicApi(request.url.split('?')[0]!)) return
    const bearer = bearerToken(request)
    const result = core.authMiddleware.authorize({
      remoteAddress: clientAddress(request),
      requiredScope: requiredScope(request),
      method: request.method,
      ...(bearer === undefined ? {} : { bearerToken: bearer }),
      ...(request.cookies[SESSION_COOKIE] === undefined ? {} : { cookieToken: request.cookies[SESSION_COOKIE] }),
      ...(typeof request.headers['x-csrf-token'] === 'string' ? { csrfHeader: request.headers['x-csrf-token'] } : {}),
      ...(request.cookies[CSRF_COOKIE] === undefined ? {} : { csrfCookie: request.cookies[CSRF_COOKIE] }),
    })
    request.zephyrAuthKind = result.kind
    request.zephyrPrincipal = result.principal
  })

  server.get('/api/v1/auth/status', async request => {
    const address = clientAddress(request)
    const loopback = address === '127.0.0.1' || address === '::1' || address.startsWith('::ffff:127.')
    const token = bearerToken(request) ?? request.cookies[SESSION_COOKIE]
    let authenticated = loopback
    if (!authenticated && token !== undefined) {
      try {
        core.auth.authenticate(token, 'read')
        authenticated = true
      } catch {
        authenticated = false
      }
    }
    return { configured: core.auth.isConfigured(), loopback, authenticated }
  })

  server.post<{ Body: { setupToken?: unknown; password?: unknown } }>('/api/v1/auth/setup', async (request, reply) => {
    if (typeof request.body?.setupToken !== 'string' || typeof request.body.password !== 'string') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Setup token and password are required' } })
    }
    const issued = await core.auth.setInitialPassword(request.body.setupToken, request.body.password)
    const csrf = randomBytes(24).toString('base64url')
    reply.setCookie(SESSION_COOKIE, issued.token, cookieOptions(request, true))
    reply.setCookie(CSRF_COOKIE, csrf, cookieOptions(request, false))
    return { token: issued.token, csrfToken: csrf, scopes: issued.scopes }
  })

  server.post<{ Body: { password?: unknown } }>('/api/v1/auth/login', async (request, reply) => {
    if (typeof request.body?.password !== 'string') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Password is required' } })
    }
    const issued = await core.auth.login(request.body.password)
    const csrf = randomBytes(24).toString('base64url')
    reply.setCookie(SESSION_COOKIE, issued.token, cookieOptions(request, true))
    reply.setCookie(CSRF_COOKIE, csrf, cookieOptions(request, false))
    return { token: issued.token, csrfToken: csrf, scopes: issued.scopes }
  })

  server.post('/api/v1/auth/logout', async (request, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    reply.clearCookie(CSRF_COOKIE, { path: '/' })
    return { ok: true }
  })
}

export { CSRF_COOKIE, SESSION_COOKIE }
