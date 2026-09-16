import { describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError, isLoopbackAddress } from '../src/index.js'

describe('authentication', () => {
  it('recognizes every supported loopback address without trusting remote hosts', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('127.10.20.30')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('[::1]')).toBe(true)
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('localhost')).toBe(true)
    expect(isLoopbackAddress('192.168.1.8')).toBe(false)
    expect(isLoopbackAddress('::ffff:192.168.1.8')).toBe(false)
  })

  it('exempts loopback and enforces bearer scopes', () => {
    let id = 0
    const core = createKanbanCore(':memory:', {
      id: () => `id-${++id}`,
      now: () => 1_000,
      randomToken: () => `token-${'x'.repeat(40)}-${id}`,
    })
    const mobile = core.auth.issue(['read', 'approve'], 'mobile')

    expect(core.authMiddleware.authorize({ remoteAddress: '127.0.0.1', requiredScope: 'admin', method: 'POST' }))
      .toEqual({ kind: 'loopback', principal: null })
    expect(core.authMiddleware.authorize({
      remoteAddress: '192.168.1.8',
      requiredScope: 'approve',
      method: 'POST',
      bearerToken: mobile.token,
    }).kind).toBe('token')
    expect(() => core.authMiddleware.authorize({
      remoteAddress: '192.168.1.8',
      requiredScope: 'terminal',
      method: 'GET',
      bearerToken: mobile.token,
    })).toThrowError(DomainError)
    core.close()
  })

  it('requires matching CSRF evidence for cookie mutations', () => {
    const core = createKanbanCore(':memory:', { randomToken: () => `token-${'y'.repeat(40)}` })
    const browser = core.auth.issue(['write'], 'browser')

    expect(() => core.authMiddleware.authorize({
      remoteAddress: '10.0.0.4',
      requiredScope: 'write',
      method: 'POST',
      cookieToken: browser.token,
      csrfCookie: 'first',
      csrfHeader: 'second',
    })).toThrowError(DomainError)
    expect(core.authMiddleware.authorize({
      remoteAddress: '10.0.0.4',
      requiredScope: 'write',
      method: 'POST',
      cookieToken: browser.token,
      csrfCookie: 'same-value',
      csrfHeader: 'same-value',
    }).kind).toBe('cookie')
    core.close()
  })

  it('allows read-only cookie requests and rejects missing credentials', () => {
    const core = createKanbanCore(':memory:', { randomToken: () => `token-${'r'.repeat(40)}` })
    const browser = core.auth.issue(['read'], 'browser')

    expect(core.authMiddleware.authorize({
      remoteAddress: '10.0.0.4',
      requiredScope: 'read',
      method: 'GET',
      cookieToken: browser.token,
    }).kind).toBe('cookie')
    expect(() => core.authMiddleware.authorize({
      remoteAddress: '10.0.0.4',
      requiredScope: 'read',
      method: 'GET',
    })).toThrowError(DomainError)
    core.close()
  })

  it('exchanges a one-time setup token for an Argon2 password credential', async () => {
    let sequence = 0
    const core = createKanbanCore(':memory:', { randomToken: () => `token-${'z'.repeat(38)}-${++sequence}` })
    const setup = core.auth.createSetupToken()
    const browser = await core.auth.setInitialPassword(setup.token, 'correct horse battery staple')

    expect(core.auth.isConfigured()).toBe(true)
    expect(core.repository.getCredential()?.passwordHash).toMatch(/^\$argon2id\$/)
    expect(core.auth.authenticate(browser.token, 'admin').label).toBe('browser')
    await expect(core.auth.login('wrong password')).rejects.toMatchObject({ code: 'unauthorized' })
    core.close()
  })

  it('revokes earlier setup tokens when a new setup session is created', () => {
    let sequence = 0
    const core = createKanbanCore(':memory:', { randomToken: () => `token-${'n'.repeat(38)}-${++sequence}` })
    const first = core.auth.createSetupToken()
    const second = core.auth.createSetupToken()

    expect(() => core.auth.authenticate(first.token, 'setup')).toThrowError(DomainError)
    expect(core.auth.authenticate(second.token, 'setup').tokenId).toBe(second.id)
    core.close()
  })

  it('validates token metadata and password boundaries', async () => {
    const core = createKanbanCore(':memory:', { randomToken: () => `token-${'v'.repeat(40)}` })

    expect(() => core.auth.issue([], 'empty')).toThrowError(DomainError)
    expect(() => core.auth.issue(['read'], '   ')).toThrowError(DomainError)
    expect(() => core.auth.issue(['unknown' as 'read'], 'invalid')).toThrowError(DomainError)
    expect(() => core.auth.authenticate('short')).toThrowError(DomainError)

    const setup = core.auth.createSetupToken()
    await expect(core.auth.setInitialPassword(setup.token, 'too-short')).rejects.toMatchObject({ code: 'validation' })
    await expect(core.auth.setInitialPassword(setup.token, 'x'.repeat(257))).rejects.toMatchObject({ code: 'validation' })
    core.close()
  })

  it('lists, rotates and revokes scoped tokens without exposing their hashes', () => {
    let sequence = 0
    const core = createKanbanCore(':memory:', {
      id: () => `id-${++sequence}`,
      now: () => 2_000 + sequence,
      randomToken: () => `token-${'t'.repeat(36)}-${sequence}`,
    })
    const issued = core.auth.issue(['read', 'read', 'approve'], ' mobile ')

    expect(issued).toMatchObject({ scopes: ['read', 'approve'], label: 'mobile' })
    expect(core.auth.list()[0]).not.toHaveProperty('tokenHash')
    const replacement = core.auth.rotate(issued.id)
    expect(replacement.scopes).toEqual(['read', 'approve'])
    expect(() => core.auth.authenticate(issued.token)).toThrowError(DomainError)
    expect(core.auth.authenticate(replacement.token, 'read').tokenId).toBe(replacement.id)

    core.auth.revoke(replacement.id)
    expect(() => core.auth.rotate(replacement.id)).toThrowError(DomainError)
    expect(() => core.auth.revoke('missing-token')).toThrowError(DomainError)
    core.close()
  })

  it('prevents setup from being repeated after credentials exist', async () => {
    let sequence = 0
    const core = createKanbanCore(':memory:', { randomToken: () => `token-${'s'.repeat(38)}-${++sequence}` })
    const setup = core.auth.createSetupToken()
    await core.auth.setInitialPassword(setup.token, 'correct horse battery staple')

    expect(() => core.auth.createSetupToken()).toThrowError(DomainError)
    await expect(core.auth.setInitialPassword(setup.token, 'another secure password')).rejects.toMatchObject({ code: 'conflict' })
    core.close()
  })
})
