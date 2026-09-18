import { randomBytes } from 'node:crypto'
import { DomainError, isLoopbackAddress, type AuthPrincipal, type KanbanCore, type TokenScope } from '@zephyr-kanban/core'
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
  const path = request.url.split('?')[0]!
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(request.method)
  // 登出只是终止自己的会话，不应要求写权限（审计 AUD-19）。
  if (path === '/api/v1/auth/logout') return 'read'
  if (path.startsWith('/api/v1/tokens')) return 'admin'
  if (path.startsWith('/api/v1/admin/')) return 'admin'
  if (path.startsWith('/api/v1/internal/adapters/')) return 'admin'
  if (request.method === 'POST' && path === '/api/v1/projects') return 'admin'
  if (!readOnly && /^\/api\/v1\/projects\/[^/]+\/document-roots(?:\/|$)/.test(path)) return 'admin'
  if (path.includes('/approve') || path.includes('/reject')) return 'approve'
  if (path.startsWith('/ws/terminal')) return 'terminal'
  return readOnly ? 'read' : 'write'
}

function trustedBrowserOrigin(origin: string | undefined, host?: string): boolean {
  if (origin === undefined) return true
  try {
    const parsed = new URL(origin)
    if (host !== undefined && parsed.host === host) return true
  } catch { return false }
  return /^(capacitor|https?):\/\/localhost(?::\d+)?$/.test(origin)
    || /^https?:\/\/127\.\d+\.\d+\.\d+(?::\d+)?$/.test(origin)
    || /^https?:\/\/127\.0\.0\.1(?::\d+)?$/.test(origin)
    || /^https?:\/\/\[::1\](?::\d+)?$/.test(origin)
}

function isWebSocketRequest(request: FastifyRequest): boolean {
  return request.url.startsWith('/ws/')
}

function publicApi(path: string): boolean {
  return path === '/api/v1/health'
    || path === '/api/v1/auth/status'
    || path === '/api/v1/auth/login'
    || path === '/api/v1/auth/setup'
}

function clientAddress(request: FastifyRequest): string {
  // The server does not have a trusted-proxy configuration.  Treating
  // X-Forwarded-For as authoritative would let any direct client spoof a
  // loopback address and bypass authentication.
  return request.ip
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
    if (isWebSocketRequest(request) && !trustedBrowserOrigin(
      Array.isArray(request.headers.origin) ? request.headers.origin[0] : request.headers.origin,
      request.headers.host,
    )) {
      throw new DomainError('forbidden', 'Untrusted WebSocket origin')
    }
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
    const loopback = isLoopbackAddress(address)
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
    if (request.zephyrAuthKind === 'cookie' && request.zephyrPrincipal !== null) {
      core.auth.revoke(request.zephyrPrincipal.tokenId)
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    reply.clearCookie(CSRF_COOKIE, { path: '/' })
    return { ok: true }
  })
}

export { CSRF_COOKIE, SESSION_COOKIE, trustedBrowserOrigin }
