import { createHash, randomBytes, randomUUID } from 'node:crypto'
import argon2 from 'argon2'
import { TOKEN_SCOPES, type AuthPrincipal, type IssuedToken, type TokenScope } from '../domain/auth.js'
import { DomainError, invariant } from '../domain/errors.js'
import type { KanbanRepository } from '../storage/repositories.js'

const PASSWORD_HASH_VERSION = 1
const TOKEN_BYTES = 32

export interface AuthDependencies {
  readonly id?: () => string
  readonly now?: () => number
  readonly randomToken?: () => string
}

export function hashAccessToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function validScopes(scopes: readonly TokenScope[]): readonly TokenScope[] {
  const unique = [...new Set(scopes)]
  invariant(unique.length > 0, 'validation', 'At least one token scope is required')
  invariant(unique.every(scope => TOKEN_SCOPES.includes(scope)), 'validation', 'Token scope is invalid')
  return unique
}

export class AuthService {
  private readonly id: () => string
  private readonly now: () => number
  private readonly randomToken: () => string

  constructor(private readonly repository: KanbanRepository, dependencies: AuthDependencies = {}) {
    this.id = dependencies.id ?? randomUUID
    this.now = dependencies.now ?? Date.now
    this.randomToken = dependencies.randomToken ?? (() => randomBytes(TOKEN_BYTES).toString('base64url'))
  }

  isConfigured(): boolean {
    return this.repository.getCredential() !== null
  }

  createSetupToken(): IssuedToken {
    if (this.isConfigured()) throw new DomainError('conflict', 'Authentication is already configured')
    const now = this.now()
    for (const token of this.repository.listTokens()) {
      if (token.revokedAt === null && token.scopes.includes('setup')) this.repository.revokeToken(token.id, now)
    }
    return this.issue(['setup'], 'one-time setup')
  }

  async setInitialPassword(setupToken: string, password: string): Promise<IssuedToken> {
    if (this.isConfigured()) throw new DomainError('conflict', 'Authentication is already configured')
    const principal = this.authenticate(setupToken, 'setup')
    this.validatePassword(password)
    const now = this.now()
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id })
    this.repository.transaction(() => {
      this.repository.setCredential(passwordHash, PASSWORD_HASH_VERSION, now)
      this.repository.revokeToken(principal.tokenId, now)
    })
    return this.issue(['read', 'write', 'approve', 'terminal', 'admin'], 'browser')
  }

  async login(password: string, label = 'browser'): Promise<IssuedToken> {
    const credential = this.repository.getCredential()
    if (credential === null || !await argon2.verify(credential.passwordHash, password)) {
      throw new DomainError('unauthorized', 'Invalid access password')
    }
    return this.issue(['read', 'write', 'approve', 'terminal', 'admin'], label)
  }

  issue(scopes: readonly TokenScope[], label: string): IssuedToken {
    const normalizedScopes = validScopes(scopes)
    invariant(label.trim().length > 0 && label.length <= 120, 'validation', 'Token label is invalid')
    const token = this.randomToken()
    const createdAt = this.now()
    const record = this.repository.insertToken({
      id: this.id(),
      tokenHash: hashAccessToken(token),
      scopes: normalizedScopes,
      label: label.trim(),
      createdAt,
      lastUsedAt: null,
      revokedAt: null,
    })
    return { id: record.id, token, scopes: record.scopes, label: record.label, createdAt }
  }

  authenticate(token: string, requiredScope?: TokenScope): AuthPrincipal {
    if (token.length < 20) throw new DomainError('unauthorized', 'Access token is invalid')
    const record = this.repository.getTokenByHash(hashAccessToken(token))
    if (record === null || record.revokedAt !== null) throw new DomainError('unauthorized', 'Access token is invalid')
    if (requiredScope !== undefined && !record.scopes.includes(requiredScope) && !record.scopes.includes('admin')) {
      throw new DomainError('forbidden', `Token does not include the ${requiredScope} scope`)
    }
    this.repository.touchToken(record.id, this.now())
    return { tokenId: record.id, scopes: record.scopes, label: record.label }
  }

  list() {
    return this.repository.listTokens().map(({ tokenHash: _tokenHash, ...record }) => record)
  }

  revoke(tokenId: string): void {
    const token = this.repository.listTokens().find(item => item.id === tokenId)
    if (token === undefined) throw new DomainError('not_found', 'Token not found', { tokenId })
    this.repository.revokeToken(tokenId, this.now())
  }

  rotate(tokenId: string): IssuedToken {
    const token = this.repository.listTokens().find(item => item.id === tokenId)
    if (token === undefined || token.revokedAt !== null) throw new DomainError('not_found', 'ActiveToken not found', { tokenId })
    const replacement = this.issue(token.scopes, token.label)
    this.repository.revokeToken(tokenId, this.now())
    return replacement
  }

  private validatePassword(password: string): void {
    invariant(password.length >= 10, 'validation', 'Access password must contain at least 10 characters')
    invariant(password.length <= 256, 'validation', 'Access password must not exceed 256 characters')
  }
}
