export const KNOWLEDGE_FILES = [
  'OVERVIEW.md',
  'UI-SPEC.md',
  'CONVENTIONS.md',
  'DECISIONS.md',
  'INDEX.md',
] as const

export type KnowledgeFile = (typeof KNOWLEDGE_FILES)[number]
export type MemoryEntryType = 'decision' | 'convention' | 'finding'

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
