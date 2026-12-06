export const TOKEN_SCOPES = ['read', 'write', 'approve', 'terminal', 'admin', 'setup'] as const
export type TokenScope = (typeof TOKEN_SCOPES)[number]

export interface AccessTokenRecord {
  readonly id: string
  readonly tokenHash: string
  readonly scopes: readonly TokenScope[]
  readonly label: string
  readonly createdAt: number
  readonly lastUsedAt: number | null
  readonly revokedAt: number | null
}

export interface AuthPrincipal {
  readonly tokenId: string
  readonly scopes: readonly TokenScope[]
  readonly label: string
}

export interface IssuedToken {
  readonly id: string
  readonly token: string
  readonly scopes: readonly TokenScope[]
  readonly label: string
  readonly createdAt: number
}

export interface AuthCredential {
  readonly passwordHash: string
  readonly hashVersion: number
  readonly updatedAt: number
}
