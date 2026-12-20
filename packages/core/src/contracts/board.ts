import type { Card, CardType, CreateCardInput } from '../domain/card.js'
import type { Column, ColumnKey } from '../domain/column.js'
import type { CreateProjectInput, Project } from '../domain/project.js'
import type { AgentRunOptions } from '../domain/agent.js'

export type TransitionActor = 'drag' | 'automatic' | 'manual'

export interface Transition {
  readonly id: string
  readonly cardId: string
  readonly fromColumnKey: ColumnKey
  readonly toColumnKey: ColumnKey
  readonly triggeredBy: TransitionActor
  readonly requestId: string
  readonly createdAt: number
}

export interface BoardSnapshot {
  readonly project: Project
  readonly columns: readonly Column[]
  readonly cards: readonly Card[]
  readonly allowedTransitions: Readonly<Record<ColumnKey, readonly ColumnKey[]>>
  readonly revision: number
}

export interface CardActivity {
  readonly running: boolean
  readonly queued: boolean
  /** 项目内排队序号（1 起），未排队为 null。 */
  readonly queuePosition: number | null
  readonly failed: boolean
  /** 最近一次执行因服务重启等原因被中断，需要重新触发。 */
  readonly interrupted?: boolean
}

export interface GlobalBoardSnapshot {
  readonly recentMemos?: readonly import('../domain/memo.js').MemoNotice[]
  readonly projects: readonly Project[]
  /** 包含未单独展示在看板上的子任务。 */
  readonly pendingAnswers?: readonly Card[]
  readonly pendingPlans?: readonly Card[]
  readonly columns: readonly Column[]
  readonly cards: readonly Card[]
  readonly allowedTransitions: Readonly<Record<ColumnKey, readonly ColumnKey[]>>
  readonly cardActivity: Readonly<Record<string, CardActivity>>
  readonly revision: number
}

export interface CreateProjectRequest extends CreateProjectInput {}

export interface CreateCardRequest extends CreateCardInput {}

export interface MoveCardRequest extends AgentRunOptions {
  readonly toColumnKey: ColumnKey
  readonly beforeCardId?: string
  readonly requestId: string
  readonly triggeredBy?: TransitionActor
}

export interface ReorderCardRequest {
  readonly beforeCardId?: string
}

export interface ApiErrorBody {
  readonly error: {
    readonly code: string
    readonly message: string
    readonly details?: Readonly<Record<string, unknown>>
  }
}

export { type Card, type CardType, type Column, type ColumnKey, type Project }
