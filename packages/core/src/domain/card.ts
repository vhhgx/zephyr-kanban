import type { ColumnKey } from './column.js'
import { invariant } from './errors.js'

export const CARD_TYPES = ['project', 'requirement', 'feature', 'bug', 'task', 'acceptance', 'memo', 'version', 'refactor', 'contract', 'integration', 'decision'] as const
export type CardType = (typeof CARD_TYPES)[number]
export type ReviewKind = 'knowledge_change' | 'document'
export const CARD_PRIORITIES = ['none', 'low', 'medium', 'high'] as const
export type CardPriority = (typeof CARD_PRIORITIES)[number]

export type BoardMode = 'development' | 'work'

export type BoardAction = 'draft' | 'split' | 'checklist' | 'recheck'

export interface BoardActionResult {
  readonly card: Card
  readonly message: string
  readonly todos?: readonly Card[]
}

export type ReviewFixMode = 'direct' | 'shared' | 'independent'

export interface ReviewRevision {
  branch: string | null
  head: string | null
  dirty: boolean
}

export interface ReviewFixRequest {
  readonly startFrom?: 'target' | 'review'
  readonly requestId: string
  readonly members: readonly { id: string; updatedAt: number }[]
  readonly mode: ReviewFixMode
  readonly adapterType: string
  readonly permissionMode?: string
  readonly currentBranch?: string
  readonly gitBase?: string
}

export interface ReviewFixBatch {
  readonly mode: ReviewFixMode
  readonly memberIds: readonly string[]
}

export interface Card {
  readonly reviewFix?: { mode: ReviewFixMode; members: readonly Card[] }
  /** 待开发审查缺陷的批量修复预检，提交时仍须在事务中复查。 */
  readonly reviewFixCheck?: { readonly subtaskCount: number; readonly reason?: string; readonly review?: ReviewRevision }
  readonly mode?: BoardMode
  readonly modules?: readonly {id:string;name:string;role:string;repoId:string;repo:string;owners:string[]}[]
  readonly repoScope?: readonly string[]
  readonly id: string
  readonly projectId: string | null
  readonly type: CardType
  readonly title: string
  readonly body: string
  readonly acceptanceCriteria: string
  readonly columnKey: ColumnKey
  readonly position: number
  readonly sessionId: string | null
  readonly sessionAdapterType: string | null
  readonly contextSnapshot: string | null
  readonly reviewKind: ReviewKind | null
  readonly sourceCardId: string | null
  /** 关联来源已离开待测试，仅用于展示历史验收卡，不写回数据库。 */
  readonly inactiveAcceptance?: true
  readonly parentCardId: string | null
  readonly priority: CardPriority
  readonly tags: readonly string[]
  readonly cardNumber: number
  readonly memoAnalysis: string | null
  readonly memoFormat: 'text' | 'checklist' | null
  readonly dueAt: number | null
  readonly archivedAt: number | null
  /** 卡片关联的 Git 分支与工作树（工作树隔离开发时写入，返工复用）。 */
  readonly gitBranch: string | null
  readonly worktreePath: string | null
  /** 交叉审查批次：缺陷卡记录自己来自哪次审查（复审/追溯用）。 */
  readonly reviewBatchId: string | null
  /** 版本容器归属：普通卡归入某张版本卡（type = 'version'）时记录其 id；版本卡自身为 null。 */
  readonly versionCardId: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly phaseNote?: string
  readonly manualChecks?: boolean
  /** This run used the named branch directly and has no separate branch to merge. */
  readonly directBranch?: string
  readonly canRecheckBlocked?: boolean
  readonly phase?: import('../application/collaboration-store.js').Phase
  readonly dependencyNumbers?: readonly number[]
  readonly taskProgress?: { readonly total: number; readonly completed: number; readonly testing: number; readonly percent: number }
}

export type DevelopmentCard = Card & { readonly projectId: string }

export function requireDevelopmentCard(card: Card): asserts card is DevelopmentCard {
  invariant(card.mode !== 'work', 'validation', '工作卡不执行开发操作')
  invariant(card.projectId !== null, 'validation', '请先为卡片指定项目')
}

export function cardProjectId(card: Card): string {
  requireDevelopmentCard(card)
  return card.projectId
}

export interface CreateCardInput {
  readonly mode?: BoardMode
  readonly repoScope?: readonly string[]
  readonly projectId: string | null
  readonly type: Exclude<CardType, 'project'>
  readonly title: string
  readonly body?: string
  readonly acceptanceCriteria?: string
  readonly columnKey?: ColumnKey
  readonly reviewKind?: ReviewKind
  readonly sourceCardId?: string
  readonly parentCardId?: string
  readonly reviewBatchId?: string | null
  readonly versionCardId?: string | null
  readonly priority?: CardPriority
  readonly tags?: readonly string[]
  readonly dueAt?: number | null
  readonly sessionId?: string | null
  readonly sessionAdapterType?: string | null
}

export interface UpdateCardInput {
  readonly repoScope?: readonly string[]
  readonly title?: string
  readonly body?: string
  readonly acceptanceCriteria?: string
  readonly priority?: CardPriority
  readonly tags?: readonly string[]
  readonly dueAt?: number | null
  /** 归入 / 移出版本容器：传卡片 id 归入，传 null 移出；不传保持不变。 */
  readonly versionCardId?: string | null
}

export interface ChecklistItem {
  readonly id: string
  readonly cardId: string
  readonly title: string
  readonly completed: boolean
  readonly status: 'pending' | 'passed' | 'failed' | 'na'
  readonly position: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CardTreeNode extends Card {
  readonly checklist: readonly ChecklistItem[]
  readonly subtasks: readonly CardTreeNode[]
}

export type CardChangeActor = 'human' | 'agent' | 'system'

export interface CardChange {
  readonly id: string
  readonly projectId: string | null
  readonly cardId: string
  readonly actor: CardChangeActor
  readonly action: string
  readonly before: Readonly<Record<string, unknown>> | null
  readonly after: Readonly<Record<string, unknown>> | null
  readonly createdAt: number
}

export function validateCardInput(input: CreateCardInput): void {
  invariant(input.title.trim().length > 0, 'validation', 'Card title is required')
  invariant(input.title.trim().length <= 240, 'validation', 'Card title must not exceed 240 characters')
  invariant((input.body?.length ?? 0) <= 65_536, 'validation', 'Card body must not exceed 65536 characters')
  invariant(
    (input.acceptanceCriteria?.length ?? 0) <= 65_536,
    'validation',
    'Acceptance criteria must not exceed 65536 characters',
  )
  if (input.tags !== undefined) {
    invariant(input.tags.length <= 20, 'validation', 'A card cannot have more than 20 tags')
    invariant(input.tags.every(tag => tag.trim().length > 0 && tag.trim().length <= 40), 'validation', 'Card tags are invalid')
  }
}
