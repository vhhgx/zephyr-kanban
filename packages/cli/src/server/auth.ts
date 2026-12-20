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

function normalizeRequestPath(rawUrl: string): string {
  const rawPath = rawUrl.split('?')[0] ?? '/'
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    throw new DomainError('validation', 'Invalid URL encoding')
  }
  return decoded.replace(/\/+/g, '/')
}

function requiredScope(path: string, method: string): TokenScope {
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(method)
  // 登出只是终止自己的会话，不应要求写权限（审计 AUD-19）。
  if (path === '/api/v1/auth/logout') return 'read'
  if (path.startsWith('/api/v1/tokens')) return 'admin'
  if (path.startsWith('/api/v1/admin/')) return 'admin'
  if (path.startsWith('/api/v1/internal/adapters/')) return 'admin'
  if (method === 'POST' && path === '/api/v1/projects') return 'admin'
  if (!readOnly && /^\/api\/v1\/projects\/[^/]+\/document-roots(?:\/|$)/.test(path)) return 'admin'
  if (path.startsWith('/api/v1/collaboration/') && !readOnly) return 'write'
  if (/\/(approve|reject)(?:\/|$)/.test(path)) return 'approve'
  if (path.startsWith('/ws/terminal') || /^\/api\/v1\/launcher(?:\/|$)/.test(path)) return 'terminal'
  return readOnly ? 'read' : 'write'
}

function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined || hostHeader.trim() === '') return true
  const value = hostHeader.trim().toLowerCase()
  const rawHost = value.startsWith('[')
    ? value.slice(0, value.indexOf(']') + 1)
    : value.split(':')[0] ?? ''
  const hostname = rawHost.endsWith('.') ? rawHost.slice(0, -1) : rawHost
  if (hostname === 'localhost' || hostname === '[::1]') return true
  if (hostname.startsWith('[::ffff:127.') && hostname.endsWith(']')) return true
  return /^127(?:\.\d{1,3}){1,3}$/.test(hostname)
}

function isConfiguredPublicHost(hostHeader: string | undefined): boolean {
  const configured = process.env.ZEPHYR_PUBLIC_HOST
  if (configured === undefined || configured.trim() === '' || hostHeader === undefined) return false
  const target = hostHeader.trim().toLowerCase()
  return configured
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(item => item !== '')
    .includes(target)
}

function hasProxyForwardHeaders(request: FastifyRequest): boolean {
  return request.headers['x-forwarded-for'] !== undefined
    || request.headers['x-real-ip'] !== undefined
    || request.headers.forwarded !== undefined
}

function trustedBrowserOrigin(
  origin: string | undefined,
  hostOrLocalPort?: string | number,
  localPort?: number,
): boolean {
  if (origin === undefined) return true
  const host = typeof hostOrLocalPort === 'string' ? hostOrLocalPort : undefined
  const port = typeof hostOrLocalPort === 'number' ? hostOrLocalPort : localPort
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (origin === 'capacitor://localhost') return true
  const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:'
  if (!isHttp) return false
  const isLocalHost = parsed.hostname === 'localhost'
    || parsed.hostname === '[::1]'
    || /^127(?:\.\d{1,3}){3}$/.test(parsed.hostname)
  if (isLocalHost) {
    if (port === undefined) return true
    const effectivePort = parsed.port !== '' ? parsed.port : (parsed.protocol === 'https:' ? '443' : '80')
    return effectivePort === String(port)
  }
  if (host !== undefined && parsed.host === host) return true
  return false
}

function isWebSocketPath(path: string): boolean {
  return path.startsWith('/ws/')
}

function publicApi(path: string): boolean {
  return path === '/api/v1/health'
    || path === '/api/v1/auth/status'
    || path === '/api/v1/auth/login'
    || path === '/api/v1/auth/setup'
}

function clientAddress(request: FastifyRequest): string {
  // The server does not have a trusted-proxy configuration. Treating
  // X-Forwarded-For as authoritative would let any direct client spoof a
  // loopback address and bypass authentication. Conversely, if a loopback
  // connection carries proxy forwarding headers (e.g. same-host Nginx/Caddy),
  // it represents a remote client and must NOT inherit loopback exemption.
  if (isLoopbackAddress(request.ip) && hasProxyForwardHeaders(request)) {
    return 'proxied-remote'
  }
  return request.ip
}

function cookieOptions(request: FastifyRequest, httpOnly: boolean) {
  const forwardedProto = Array.isArray(request.headers['x-forwarded-proto'])
    ? request.headers['x-forwarded-proto'][0]
    : request.headers['x-forwarded-proto']
  const isHttps = request.protocol === 'https'
    || forwardedProto?.split(',')[0]?.trim().toLowerCase() === 'https'
  return {
    httpOnly,
    sameSite: 'strict' as const,
    secure: isHttps,
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  }
}

interface AuthAttemptState {
  count: number
  lockedUntil: number
  lastAttemptAt: number
}

const AUTH_RATE_LIMIT_THRESHOLD = 5
const AUTH_RATE_LIMIT_MAX_BACKOFF_MS = 15 * 60 * 1000
const AUTH_RATE_LIMIT_TTL_MS = 30 * 60 * 1000

export function installAuth(server: FastifyInstance, core: KanbanCore, localPort?: number): void {
  server.decorateRequest('zephyrPrincipal', null)
  server.decorateRequest('zephyrAuthKind', null)

  const authFailures = new Map<string, AuthAttemptState>()

  function authRateKey(request: FastifyRequest, endpoint: 'login' | 'setup'): string {
    // Only trust X-Forwarded-For when the socket itself is loopback (same-host reverse proxy);
    // direct remote clients must be keyed strictly by request.ip to prevent XFF spoofing bypass.
    const forwarded = Array.isArray(request.headers['x-forwarded-for'])
      ? request.headers['x-forwarded-for'][0]
      : request.headers['x-forwarded-for']
    const source = isLoopbackAddress(request.ip) && hasProxyForwardHeaders(request) && typeof forwarded === 'string' && forwarded.trim() !== ''
      ? forwarded.split(',')[0]!.trim()
      : request.ip
    return `${endpoint}:${source}`
  }

  function checkAuthRateLimit(key: string): number | null {
    const now = Date.now()
    const entry = authFailures.get(key)
    if (entry === undefined) return null
    if (now - entry.lastAttemptAt > AUTH_RATE_LIMIT_TTL_MS) {
      authFailures.delete(key)
      return null
    }
    if (entry.lockedUntil > now) {
      return Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000))
    }
    return null
  }

  function recordAuthFailure(key: string): void {
    const now = Date.now()
    if (authFailures.size >= 1000) {
      for (const [k, v] of authFailures) {
        if (now - v.lastAttemptAt > AUTH_RATE_LIMIT_TTL_MS) authFailures.delete(k)
      }
      while (authFailures.size >= 1000) {
        const oldest = authFailures.keys().next().value
        if (oldest === undefined) break
        authFailures.delete(oldest)
      }
    }
    const prev = authFailures.get(key)
    const count = (prev && now - prev.lastAttemptAt <= AUTH_RATE_LIMIT_TTL_MS ? prev.count : 0) + 1
    const lockedUntil = count >= AUTH_RATE_LIMIT_THRESHOLD
      ? now + Math.min(AUTH_RATE_LIMIT_MAX_BACKOFF_MS, 1000 * (2 ** (count - AUTH_RATE_LIMIT_THRESHOLD + 1)))
      : 0
    authFailures.set(key, { count, lockedUntil, lastAttemptAt: now })
  }

  server.addHook('onRequest', async (request) => {
    const path = normalizeRequestPath(request.url)
    const routeUrl = request.routeOptions?.url
    const isProtected = path.startsWith('/api/')
      || path.startsWith('/ws/')
      || routeUrl?.startsWith('/api/') === true
      || routeUrl?.startsWith('/ws/') === true
    if (!isProtected) return

    // Defense against DNS rebinding: direct loopback connections must carry a
    // loopback Host header (or an explicitly configured ZEPHYR_PUBLIC_HOST).
    const hostHeader = Array.isArray(request.headers.host) ? request.headers.host[0] : request.headers.host
    const effectiveAddress = clientAddress(request)
    if (isLoopbackAddress(effectiveAddress) && !isLoopbackHostHeader(hostHeader) && !isConfiguredPublicHost(hostHeader)) {
      throw new DomainError('forbidden', 'Untrusted Host header for loopback request')
    }

    if (publicApi(path)) return
    const origin = Array.isArray(request.headers.origin) ? request.headers.origin[0] : request.headers.origin
    if (isWebSocketPath(path) && !trustedBrowserOrigin(origin, hostHeader, localPort)) {
      throw new DomainError('forbidden', 'Untrusted WebSocket origin')
    }
    const bearer = bearerToken(request)
    const result = core.authMiddleware.authorize({
      remoteAddress: effectiveAddress,
      requiredScope: requiredScope(path, request.method),
      method: request.method,
      ...(bearer === undefined ? {} : { bearerToken: bearer }),
      ...(request.cookies[SESSION_COOKIE] === undefined ? {} : { cookieToken: request.cookies[SESSION_COOKIE] }),
      ...(typeof request.headers['x-csrf-token'] === 'string' ? { csrfHeader: request.headers['x-csrf-token'] } : {}),
      ...(request.cookies[CSRF_COOKIE] === undefined ? {} : { csrfCookie: request.cookies[CSRF_COOKIE] }),
    })
    const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    if (!readOnly && result.kind === 'loopback') {
      const secFetchSite = Array.isArray(request.headers['sec-fetch-site'])
        ? request.headers['sec-fetch-site'][0]
        : request.headers['sec-fetch-site']
      if (origin !== undefined) {
        if (!trustedBrowserOrigin(origin, hostHeader, localPort)) {
          throw new DomainError('forbidden', 'Untrusted request origin')
        }
      } else if (secFetchSite === 'cross-site') {
        throw new DomainError('forbidden', 'Cross-site request rejected')
      }
    }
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
    const rateKey = authRateKey(request, 'setup')
    const retryAfter = checkAuthRateLimit(rateKey)
    if (retryAfter !== null) {
      reply.header('Retry-After', String(retryAfter))
      return reply.status(429).send({ error: { code: 'rate_limited', message: `Too many setup attempts, retry after ${retryAfter}s` } })
    }
    if (typeof request.body?.setupToken !== 'string' || typeof request.body.password !== 'string') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Setup token and password are required' } })
    }
    try {
      const issued = await core.auth.setInitialPassword(request.body.setupToken, request.body.password)
      authFailures.delete(rateKey)
      const csrf = randomBytes(24).toString('base64url')
      reply.setCookie(SESSION_COOKIE, issued.token, cookieOptions(request, true))
      reply.setCookie(CSRF_COOKIE, csrf, cookieOptions(request, false))
      return { token: issued.token, csrfToken: csrf, scopes: issued.scopes }
    } catch (cause) {
      recordAuthFailure(rateKey)
      throw cause
    }
  })

  server.post<{ Body: { password?: unknown } }>('/api/v1/auth/login', async (request, reply) => {
    const rateKey = authRateKey(request, 'login')
    const retryAfter = checkAuthRateLimit(rateKey)
    if (retryAfter !== null) {
      reply.header('Retry-After', String(retryAfter))
      return reply.status(429).send({ error: { code: 'rate_limited', message: `Too many login attempts, retry after ${retryAfter}s` } })
    }
    if (typeof request.body?.password !== 'string') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Password is required' } })
    }
    try {
      const issued = await core.auth.login(request.body.password)
      authFailures.delete(rateKey)
      const csrf = randomBytes(24).toString('base64url')
      reply.setCookie(SESSION_COOKIE, issued.token, cookieOptions(request, true))
      reply.setCookie(CSRF_COOKIE, csrf, cookieOptions(request, false))
      return { token: issued.token, csrfToken: csrf, scopes: issued.scopes }
    } catch (cause) {
      recordAuthFailure(rateKey)
      throw cause
    }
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
