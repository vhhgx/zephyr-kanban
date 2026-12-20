import type { BoardMode, Card, ChecklistItem } from './card.js'

export interface MemoItem {
  title: string
  completed: boolean
  status?: ChecklistItem['status']
}

/** 只有明确“转为需求”才会分配卡号。未分配项目表示全局备忘。 */
export interface MemoDraft {
  projectId: string | null
  title: string
  body: string
  checklist: MemoItem[]
  pinned: boolean
}

export interface Memo extends MemoDraft {
  id: string
  version: number
  createdAt: number
  updatedAt: number
  archivedAt: number | null
  analysis: string | null
  legacyCardId: string | null
  convertedCard: Pick<Card, 'id' | 'type' | 'cardNumber' | 'archivedAt' | 'projectId'> & { mode: BoardMode } | null
}

export type MemoNotice = Pick<Memo, 'id' | 'title' | 'createdAt'>
