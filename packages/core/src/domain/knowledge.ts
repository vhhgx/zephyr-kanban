export const KNOWLEDGE_FILES = [
  'OVERVIEW.md',
  'UI-SPEC.md',
  'CONVENTIONS.md',
  'DECISIONS.md',
  'INDEX.md',
] as const

export type KnowledgeFile = (typeof KNOWLEDGE_FILES)[number]
export type MemoryEntryType = 'decision' | 'convention' | 'finding'

/** 早期正文转清单会删除空行，并给整份提案加复选框。仅在差异与正文一致时恢复显示和审批文本。 */
export function knowledgeProposalText(raw: string): string {
  const box = /^- \[[ xX]\] /
  if (!box.test(raw)) return raw
  const lines = raw.trimEnd().split(/\r?\n/)
  if (!lines.every(line => box.test(line))) return raw
  const text = lines.map(line => line.replace(box, ''))
  const target = text[0]?.match(/^Target: ([\w.-]+\.md)$/)?.[1]
  const end = text.indexOf('```')
  if (!target || !text[1]?.startsWith('Memory type: ') || text[2] !== 'Review diff:' ||
      text[3] !== '```diff' || !text[4]?.startsWith('--- a/') || !text[4].endsWith('/' + target) ||
      text[5] !== '+++ b/' + text[4].slice(6) || !text[6]?.startsWith('@@ ') ||
      end < 8 || text[end + 1] !== 'Proposed addition:') return raw
  const diff = text.slice(7, end)
  if (!diff.every(line => line.startsWith('+'))) return raw
  const added = diff.map(line => line.slice(1))
  if (added.filter(Boolean).join('\n') !== text.slice(end + 2).filter(Boolean).join('\n')) return raw
  return [...text.slice(0, 2), '', ...text.slice(2, end + 1), '', 'Proposed addition:', ...added].join('\n')
}

export interface KnowledgeEntry {
  readonly id: string
  readonly projectId: string
  readonly filePath: string
  readonly type: string
  readonly summary: string
  readonly wordCount: number
  readonly injected: boolean
  readonly updatedAt: number
}

export interface MemoryWriteRequest {
  readonly type: MemoryEntryType
  readonly title: string
  readonly content: string
  readonly targetFile: KnowledgeFile
}

export type MemoryWriteResult =
  | { readonly status: 'appended'; readonly file: KnowledgeFile }
  | { readonly status: 'duplicate'; readonly file: KnowledgeFile }
  | { readonly status: 'proposed'; readonly file: KnowledgeFile; readonly reviewCardId: string }

export interface ContextPackage {
  readonly stablePrefix: string
  readonly dynamicSuffix: string
  readonly prompt: string
  readonly injectedFiles?: readonly string[]
}
