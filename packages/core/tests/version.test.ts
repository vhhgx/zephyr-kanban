import { describe, expect, it } from 'vitest'
import {
  DomainError,
  bumpVersion,
  compareVersions,
  latestVersion,
  normalizeVersion,
  suggestNextVersion,
} from '../src/index.js'

function expectInvalid(raw: string): void {
  try {
    normalizeVersion(raw)
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError)
    expect((error as DomainError).code).toBe('validation')
    expect((error as Error).message).toContain('版本号格式不正确')
    return
  }
  throw new Error(`normalizeVersion(${JSON.stringify(raw)}) should have thrown`)
}

describe('normalizeVersion', () => {
  it('strips the v prefix and pads to three segments', () => {
    expect(normalizeVersion('1.6')).toBe('1.6.0')
    expect(normalizeVersion('v1.6')).toBe('1.6.0')
    expect(normalizeVersion('V1.6.2')).toBe('1.6.2')
    expect(normalizeVersion(' 10.20.30 ')).toBe('10.20.30')
    expect(normalizeVersion('v2')).toBe('2.0.0')
  })

  it('rejects anything that is not dotted numbers', () => {
    for (const raw of ['', ' ', 'one', '1..6', '1.6.0-beta', '1.6.0.1', '-1.6.0']) {
      expectInvalid(raw)
    }
  })
})

describe('bumpVersion', () => {
  it('advances the requested segment and zeroes the rest', () => {
    expect(bumpVersion('1.6.0', 'major')).toBe('2.0.0')
    expect(bumpVersion('1.6.0', 'minor')).toBe('1.7.0')
    expect(bumpVersion('1.6.0', 'patch')).toBe('1.6.1')
  })

  it('rejects non-normalized input', () => {
    expect(() => bumpVersion('1.6', 'minor')).toThrowError(DomainError)
    expect(() => bumpVersion('v1.6.0', 'patch')).toThrowError(DomainError)
  })
})

describe('compareVersions', () => {
  it('orders semantically, not lexicographically', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0', '10.0.0')).toBeLessThan(0)
    expect(compareVersions('1.6.0', '1.6.0')).toBe(0)
  })
})

describe('latestVersion / suggestNextVersion', () => {
  it('falls back to 0.1.0 without any version card', () => {
    expect(latestVersion([])).toBeNull()
    expect(suggestNextVersion([])).toBe('0.1.0')
  })

  it('prefers the newest released version, then the newest pending one', () => {
    expect(latestVersion([
      { version: '1.5.0', released: true },
      { version: '1.9.0', released: false },
      { version: '1.6.0', released: true },
    ])).toBe('1.6.0')
    expect(latestVersion([
      { version: '1.5.0', released: false },
      { version: '1.9.0', released: false },
    ])).toBe('1.9.0')
    expect(suggestNextVersion([{ version: '1.6.0', released: true }])).toBe('1.7.0')
  })

  it('ignores malformed titles', () => {
    expect(latestVersion([{ version: 'beta', released: true }])).toBeNull()
    expect(suggestNextVersion([{ version: 'beta', released: false }])).toBe('0.1.0')
  })
})
