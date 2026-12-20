import { existsSync, realpathSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

const MAX_FILES = 4
const MAX_TOTAL_CHARS = 14_000
const MAX_LINES_PER_FILE = 180
const CONTEXT_RADIUS = 45
const LARGE_FILE_BYTES = 40_000
const LARGE_FILE_LINES = 1_000
const MAX_SYMBOLS_PER_FILE = 60

const FILE_PATH_PATTERN = /(?:^|[\s`"'(\[（【：:])([a-zA-Z0-9._@-]+(?:\/[a-zA-Z0-9._@\[\]-]+)*\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|py|go|rs|java|kt|cs|rb|php|sql|prisma|json|ya?ml|toml|css|scss|html))(?=$|[\s`"'.,;:)\]}）】])/g

const SYMBOL_DEF_PATTERNS: readonly RegExp[] = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^\s*(?:router|app|server)\.(get|post|put|patch|delete|use|all)\s*\(\s*['"`]([^'"`]+)['"`]/i,
  /^\s*def\s+([A-Za-z_][\w]*)\s*\(/,
  /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)\s*\(/,
]

interface LineWindow {
  start: number
  end: number
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 来源文档默认仅供参考。只有验收明确要求更新、且能唯一确定仓库内的审计文档时才加入计划。 */
export function requestedAuditDocument(root: string, body: string, criteria: string): string | undefined {
  const update = /(?:更新|同步|修订|回填|标记)(?:该|本次|原)?审[查计](?:文档|报告|清单)/
  if (!root || !update.test(criteria) || /(?:不|勿|禁止|无需|仅供参考|只读)[^，,。；;\n]{0,24}审[查计](?:文档|报告|清单)/.test(criteria)) return
  const docs = new Set<string>()
  for (const [, path] of (body + '\n' + criteria).matchAll(/`((?:[\p{L}\p{N}_@-]+\/)*docs\/(?:[\p{L}\p{N}_@-]+\/)*[\p{L}\p{N}_.-]+\.md)`/gu)) {
    if (path && /审计|审查|audit|review/i.test(path)) docs.add(path)
  }
  const [path] = docs
  if (docs.size !== 1 || !path || path.split('/').includes('node_modules')) return
  try {
    const candidate = resolve(realpathSync(root), path)
    if (realpathSync(candidate) === candidate && statSync(candidate).isFile()) return path
  } catch { /* 缺失或不可读的文件不能作为写入目标。 */ }
  return undefined
}

/** 从卡片标题/正文/指令中提取仓库内真实存在的相对文件路径（去重、限流、防越界）。 */
export function extractReferencedFilePaths(repoRoot: string, text: string, limit = MAX_FILES): readonly string[] {
  if (!repoRoot || !text) return []
  const root = resolve(repoRoot)
  const found: string[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(FILE_PATH_PATTERN)) {
    const raw = (match[1] ?? '').replace(/^\.\//, '')
    if (raw === '' || raw.includes('..') || raw.startsWith('http')) continue
    const abs = resolve(root, raw)
    if (!isInsideRoot(root, abs)) continue
    const normalized = relative(root, abs).replace(/\\/g, '/')
    if (seen.has(normalized)) continue
    try {
      if (existsSync(abs) && isInsideRoot(realpathSync(root), realpathSync(abs)) && statSync(abs).isFile()) {
        seen.add(normalized)
        found.push(normalized)
        if (found.length >= limit) break
      }
    } catch {
      // ignore unreadable paths
    }
  }
  return found
}

function extractMentionedLines(text: string, maxLine: number): number[] {
  const lines = new Set<number>()
  const patterns = [
    /(?:第|line|行|L)\s*(\d{1,6})(?:\s*[-–~至]\s*(\d{1,6}))?/gi,
    /\.(?:ts|tsx|js|jsx|vue|py|go|rs|java):(\d{1,6})(?:-(\d{1,6}))?/gi,
  ]
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const a = Number(match[1])
      const b = match[2] !== undefined ? Number(match[2]) : a
      if (Number.isInteger(a) && a >= 1 && a <= maxLine) lines.add(a)
      if (Number.isInteger(b) && b >= 1 && b <= maxLine) lines.add(b)
    }
  }
  return [...lines].sort((x, y) => x - y)
}

function extractBacktickIdentifiers(text: string): string[] {
  const ids = new Set<string>()
  for (const match of text.matchAll(/`([A-Za-z_$][A-Za-z0-9_$]{3,60})`/g)) {
    const id = match[1]
    if (id !== undefined) ids.add(id)
    if (ids.size >= 16) break
  }
  return [...ids]
}

function mergeWindows(windows: LineWindow[]): LineWindow[] {
  if (windows.length <= 1) return windows
  const sorted = [...windows].sort((a, b) => a.start - b.start)
  const merged: LineWindow[] = [sorted[0]!]
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1]!
    const curr = sorted[i]!
    if (curr.start <= prev.end + 3) {
      prev.end = Math.max(prev.end, curr.end)
    } else {
      merged.push({ ...curr })
    }
  }
  return merged
}

function extractSymbolIndex(lines: readonly string[]): string[] {
  const entries: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    for (const pattern of SYMBOL_DEF_PATTERNS) {
      const match = pattern.exec(line)
      if (match === null) continue
      const label = match[2] !== undefined
        ? `${match[1]!.toUpperCase()} ${match[2]}`
        : match[1]!
      entries.push(`L${i + 1}: ${label}`)
      break
    }
    if (entries.length >= MAX_SYMBOLS_PER_FILE) break
  }
  return entries
}

/**
 * 零 LLM 耗时代码上下文预提取：
 * - 解析卡片提到的真实文件路径、行号与符号；
 * - 精准截取命中行号前后代码片段（带行号）；
 * - 若文件超过 40KB / 1000 行，附加精简符号与路由行号索引，避免 Agent 盲读超大单文件浪费 Token。
 */
export function extractCodeContextBrief(repoRoot: string, cardText: string): string {
  const files = extractReferencedFilePaths(repoRoot, cardText)
  if (files.length === 0) return ''

  const root = resolve(repoRoot)
  const identifiers = extractBacktickIdentifiers(cardText)
  const sections: string[] = []
  let totalChars = 0

  for (const relPath of files) {
    if (totalChars >= MAX_TOTAL_CHARS) break
    const abs = resolve(root, relPath)
    let raw: string
    let byteSize: number
    try {
      const stat = statSync(abs)
      byteSize = stat.size
      // 防止极端二进制/单行打包文件（> 2MB）阻塞内存
      if (byteSize > 2 * 1024 * 1024) continue
      raw = readFileSync(abs, 'utf8')
    } catch {
      continue
    }

    const lines = raw.split(/\r?\n/)
    const isLarge = byteSize >= LARGE_FILE_BYTES || lines.length >= LARGE_FILE_LINES
    const mentionedLines = extractMentionedLines(cardText, lines.length)

    const windows: LineWindow[] = []
    for (const lineNo of mentionedLines.slice(0, 6)) {
      windows.push({
        start: Math.max(1, lineNo - CONTEXT_RADIUS),
        end: Math.min(lines.length, lineNo + CONTEXT_RADIUS),
      })
    }

    // 若未提到具体行号或窗口很少，按反引号标识符定位首次命中行
    if (windows.length < 3 && identifiers.length > 0) {
      for (const id of identifiers) {
        const hitIdx = lines.findIndex(line => line.includes(id))
        if (hitIdx >= 0) {
          windows.push({
            start: Math.max(1, hitIdx + 1 - 25),
            end: Math.min(lines.length, hitIdx + 1 + 35),
          })
          if (windows.length >= 4) break
        }
      }
    }

    // 非大文件且无明确行号时，若整个文件较短（≤120 行），直接提供全文
    if (windows.length === 0 && !isLarge && lines.length <= 120) {
      windows.push({ start: 1, end: lines.length })
    }

    const merged = mergeWindows(windows)
    const parts: string[] = [
      `### ${relPath}（${lines.length} 行，${Math.round(byteSize / 1024)} KB${isLarge ? ' · 大文件' : ''}）`,
    ]

    if (isLarge) {
      const symbols = extractSymbolIndex(lines)
      if (symbols.length > 0) {
        parts.push(`符号/路由索引（共 ${symbols.length} 项）：\n${symbols.join(' | ')}`)
      }
    }

    let emittedLines = 0
    for (const win of merged) {
      if (emittedLines >= MAX_LINES_PER_FILE) break
      const cappedEnd = Math.min(win.end, win.start + (MAX_LINES_PER_FILE - emittedLines) - 1)
      const numbered: string[] = []
      for (let ln = win.start; ln <= cappedEnd; ln += 1) {
        numbered.push(`${String(ln).padStart(5, ' ')} | ${lines[ln - 1] ?? ''}`)
      }
      emittedLines += numbered.length
      parts.push(`片段 L${win.start}-L${cappedEnd}：\n\`\`\`\n${numbered.join('\n')}\n\`\`\``)
    }

    if (parts.length === 1) continue
    const block = parts.join('\n\n')
    if (totalChars + block.length > MAX_TOTAL_CHARS) {
      const remain = MAX_TOTAL_CHARS - totalChars
      if (remain > 400) sections.push(`${block.slice(0, remain)}\n...(已截断)`)
      break
    }
    sections.push(block)
    totalChars += block.length
  }

  if (sections.length === 0) return ''
  return [
    '# 预提取代码上下文（零耗时定位）',
    '> 以下关键代码片段与大文件符号行号已由系统零耗时预提取；除非确需查看其他行，否则禁止通读整个大文件。',
    '',
    ...sections,
  ].join('\n')
}
