import { timingSafeEqual } from 'node:crypto'
import type { AuthPrincipal, TokenScope } from '../domain/auth.js'
import { DomainError } from '../domain/errors.js'
import type { AuthService } from './auth-service.js'

export interface AuthorizationInput {
  readonly remoteAddress: string
  readonly requiredScope: TokenScope
  readonly method: string
  readonly bearerToken?: string
  readonly cookieToken?: string
  readonly csrfHeader?: string
  readonly csrfCookie?: string
}

export type AuthorizedClient =
  | { readonly kind: 'loopback'; readonly principal: null }
  | { readonly kind: 'token' | 'cookie'; readonly principal: AuthPrincipal }

export function isLoopbackAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === '::1'
    || normalized === 'localhost'
    || normalized.startsWith('127.')
    || normalized.startsWith('::ffff:127.')
}

function equalCsrf(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export class AuthMiddleware {
  constructor(private readonly auth: AuthService) {}

  authorize(input: AuthorizationInput): AuthorizedClient {
    if (isLoopbackAddress(input.remoteAddress)) return { kind: 'loopback', principal: null }
    const token = input.bearerToken ?? input.cookieToken
    if (token === undefined) throw new DomainError('unauthorized', 'Authentication is required')
    const principal = this.auth.authenticate(token, input.requiredScope)
    if (input.bearerToken !== undefined) return { kind: 'token', principal }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(input.method.toUpperCase())) {
      if (input.csrfHeader === undefined || input.csrfCookie === undefined || !equalCsrf(input.csrfHeader, input.csrfCookie)) {
        throw new DomainError('forbidden', 'A valid CSRF token is required')
      }
    }
    return { kind: 'cookie', principal }
  }
}
