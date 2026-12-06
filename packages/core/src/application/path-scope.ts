/**
 * 路径范围校验：限定文档写入 agent 只能改允许的目录/文件。
 *
 * 纯函数，不碰文件系统 —— 便于单测，也便于在「执行前声明校验」与
 * 「执行后 git 实际改动核对」两处复用同一套判断。
 */

/** 把 glob 转成正则：支持 `**`（任意层级）、`*`（单层内任意）、`?`。 */
function globToRegExp(pattern: string): RegExp {
  let source = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        // `**` 跨层级：吞掉可选的后续分隔符，避免 `docs/**` 匹配不到 `docs/x`
        index += 1
        if (pattern[index + 1] === '/') {
          index += 1
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
      continue
    }
    if (char === undefined) break
    if (char === '?') {
      source += '[^/]'
      continue
    }
    source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/** 归一化：统一分隔符、去掉任意前导 `./`、折叠重复 `/`、去掉结尾 `/`。 */
export function normalizePath(input: string): string {
  return input
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/+$/, '')
}

/** 路径是否包含逃逸语义（`..` 段、前导 `/` 或 Windows 盘符）。 */
function hasEscapeSegment(normalized: string): boolean {
  if (normalized === '' || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return true
  return normalized.split('/').some(segment => segment === '..' || segment === '.')
}

/** 路径是否落在任一条允许规则内。 */
export function matchesAny(filePath: string, patterns: readonly string[]): boolean {
  const normalized = normalizePath(filePath)
  if (hasEscapeSegment(normalized)) return false
  return patterns.some(pattern => {
    const clean = normalizePath(pattern)
    if (clean === '' || hasEscapeSegment(clean)) return false
    // 目录前缀写法（`docs`）等价于 `docs/**`：用户配目录比配通配更自然。
    if (!clean.includes('*') && !clean.includes('?')) {
      return normalized === clean || normalized.startsWith(`${clean}/`)
    }
    return globToRegExp(clean).test(normalized)
  })
}

/** 一组声明路径里，越界的那些。 */
export function outOfScope(declared: readonly string[], allowed: readonly string[]): readonly string[] {
  return declared.filter(item => !matchesAny(item, allowed))
}

/**
 * 两组路径是否可能重叠。
 *
 * 用于校验并行文档写入的 worker 之间不互相踩。判定：
 * - 任一方含通配符 → 取通配前的目录前缀作为关键区域
 * - 双方都是具体文件 → 只有**同一个文件**才算重叠（`docs/a.md` 与 `docs/b.md` 不冲突）
 * - 具体文件 vs 目录/通配 → 看文件是否落在该区域内
 */
export function scopesOverlap(left: readonly string[], right: readonly string[]): boolean {
  type Region = { kind: 'file'; path: string } | { kind: 'area'; prefix: string }
  const regions = (patterns: readonly string[]): Region[] =>
    patterns.map(pattern => {
      const clean = normalizePath(pattern)
      if (!clean.includes('*') && !clean.includes('?')) {
        // 无通配：带扩展名视作具体文件，否则视作目录区域。
        const lastSegment = clean.slice(clean.lastIndexOf('/') + 1)
        return lastSegment.includes('.')
          ? { kind: 'file' as const, path: clean }
          : { kind: 'area' as const, prefix: clean }
      }
      const wildcard = clean.search(/[*?]/)
      const base = clean.slice(0, wildcard).replace(/\/+$/, '')
      return { kind: 'area' as const, prefix: base }
    })

  const overlaps = (a: Region, b: Region): boolean => {
    if (a.kind === 'file' && b.kind === 'file') return a.path === b.path
    const inArea = (file: string, prefix: string): boolean =>
      prefix === '' ? true : file === prefix || file.startsWith(`${prefix}/`)
    if (a.kind === 'file') return b.kind === 'area' ? inArea(a.path, b.prefix) : false
    if (b.kind === 'file') return inArea(b.path, a.prefix)
    // 两个区域：任一为根区域（prefix === ''）或一个是另一个的前缀即重叠。
    if (a.prefix === '' || b.prefix === '') return true
    return a.prefix === b.prefix || a.prefix.startsWith(`${b.prefix}/`) || b.prefix.startsWith(`${a.prefix}/`)
  }

  const leftRegions = regions(left)
  const rightRegions = regions(right)
  return leftRegions.some(a => rightRegions.some(b => overlaps(a, b)))
}

/** 解析 git status --porcelain 输出里被改动的文件路径。 */
export function parseGitStatusPaths(porcelain: string): readonly string[] {
  const paths: string[] = []
  for (const line of porcelain.split('\n')) {
    if (line.trim() === '') continue
    // 格式：XY <path>，其中 XY 为两列状态码。重命名形如 `R  old -> new`，源和目标均受改动影响。
    const body = line.slice(2).trim()
    if (body === '') continue
    const arrow = body.lastIndexOf(' -> ')
    if (arrow === -1) {
      paths.push(normalizePath(body.replace(/^"|"$/g, '')))
    } else {
      const source = normalizePath(body.slice(0, arrow).trim().replace(/^"|"$/g, ''))
      const target = normalizePath(body.slice(arrow + 4).trim().replace(/^"|"$/g, ''))
      if (source !== '') paths.push(source)
      if (target !== '' && target !== source) paths.push(target)
    }
  }
  return paths
}
