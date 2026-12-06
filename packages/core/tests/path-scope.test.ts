import { describe, expect, it } from 'vitest'
import {
  matchesAny,
  normalizePath,
  outOfScope,
  parseGitStatusPaths,
  scopesOverlap,
} from '../src/application/path-scope.js'

describe('path-scope', () => {
  it('normalizes separators and prefixes', () => {
    expect(normalizePath('.\\docs\\a.md')).toBe('docs/a.md')
    expect(normalizePath('./docs/a.md')).toBe('docs/a.md')
    expect(normalizePath('docs/')).toBe('docs')
  })

  it('treats a bare directory as a prefix', () => {
    expect(matchesAny('docs/a.md', ['docs'])).toBe(true)
    expect(matchesAny('docs/nested/b.md', ['docs'])).toBe(true)
    expect(matchesAny('src/a.ts', ['docs'])).toBe(false)
  })

  it('supports ** and * globs', () => {
    expect(matchesAny('docs/a.md', ['docs/**'])).toBe(true)
    expect(matchesAny('docs/x/y/b.md', ['docs/**'])).toBe(true)
    expect(matchesAny('README.md', ['*.md'])).toBe(true)
    expect(matchesAny('docs/README.md', ['*.md'])).toBe(false)
    expect(matchesAny('src/a.ts', ['docs/**', '*.md'])).toBe(false)
  })

  it('reports out-of-scope declarations', () => {
    expect(outOfScope(['docs/a.md', 'src/b.ts'], ['docs/**'])).toEqual(['src/b.ts'])
    expect(outOfScope(['docs/a.md'], ['docs/**'])).toEqual([])
  })

  it('detects overlapping write scopes', () => {
    // 同一文件 → 冲突
    expect(scopesOverlap(['docs/a.md'], ['docs/a.md'])).toBe(true)
    // 不同文件 → 可并行
    expect(scopesOverlap(['docs/a.md'], ['docs/b.md'])).toBe(false)
    // 目录区域覆盖具体文件 → 冲突
    expect(scopesOverlap(['docs/**'], ['docs/api/x.md'])).toBe(true)
    // 目录与外层文件 → 不冲突
    expect(scopesOverlap(['docs/**'], ['README.md'])).toBe(false)
    // 两个互不包含的子目录 → 可并行
    expect(scopesOverlap(['docs/api/**'], ['docs/web/**'])).toBe(false)
    // 同目录下的裸目录名 → 冲突
    expect(scopesOverlap(['docs'], ['docs/api'])).toBe(true)
    // 根通配与任何子目录区域冲突
    expect(scopesOverlap(['**'], ['docs/**'])).toBe(true)
    expect(scopesOverlap(['*.md'], ['docs/**'])).toBe(true)
  })

  it('rejects path traversal and absolute paths', () => {
    expect(matchesAny('docs/../src/secret.ts', ['docs/**'])).toBe(false)
    expect(matchesAny('docs/../src/secret.ts', ['docs'])).toBe(false)
    expect(matchesAny('/etc/passwd', ['**'])).toBe(false)
    expect(matchesAny('C:\\Windows\\win.ini', ['**'])).toBe(false)
  })

  it('parses git status porcelain output', () => {
    const porcelain = [
      ' M docs/a.md',
      '?? docs/new.md',
      'R  docs/old.md -> docs/renamed.md',
      '',
    ].join('\n')
    expect(parseGitStatusPaths(porcelain)).toEqual(['docs/a.md', 'docs/new.md', 'docs/old.md', 'docs/renamed.md'])
  })
})
