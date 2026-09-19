import { randomUUID } from 'node:crypto'
import type { MoveCardRequest, ReorderCardRequest, Transition } from '../contracts/board.js'
import { CARD_PRIORITIES, validateCardInput, type Card, type CardChangeActor, type CardTreeNode, type ChecklistItem, type CreateCardInput, type UpdateCardInput } from '../domain/card.js'
import { DomainError, invariant } from '../domain/errors.js'
import { assertCanMoveCard } from '../domain/state-machine.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { ServiceDependencies } from './project-service.js'

export interface MoveCardResult {
  readonly card: Card
  readonly transition: Transition
  readonly replayed: boolean
}

export class CardService {
  private readonly id: () => string
  private readonly now: () => number

  constructor(
    private readonly repository: KanbanRepository,
    dependencies: ServiceDependencies = {},
  ) {
    this.id = dependencies.id ?? randomUUID
    this.now = dependencies.now ?? Date.now
  }

  create(input: CreateCardInput, actor: CardChangeActor = 'human'): Card {
    validateCardInput(input)
    const now = this.now()
    return this.repository.transaction(() => {
      if (this.repository.getProject(input.projectId) === null) {
        throw new DomainError('not_found', 'Project not found', { projectId: input.projectId })
      }
      if (input.parentCardId !== undefined) {
        const parent = this.repository.getCard(input.parentCardId)
        if (parent === null) throw new DomainError('not_found', 'Parent card not found', { parentCardId: input.parentCardId })
        invariant(parent.projectId === input.projectId, 'validation', 'Parent card must belong to the same project')
        invariant(parent.type !== 'project', 'validation', 'Project cards cannot contain subtasks')
        // A task tree is intentionally capped at three levels: card, child, grandchild.
        // Checklist items remain flat and are never treated as nested tasks.
        let depth = 2
        let ancestorId = parent.parentCardId
        const visited = new Set<string>([parent.id])
        while (ancestorId !== null) {
          if (visited.has(ancestorId)) throw new DomainError('conflict', 'Task parent cycle detected')
          visited.add(ancestorId)
          depth += 1
          const ancestor = this.repository.getCard(ancestorId)
          if (ancestor === null) throw new DomainError('not_found', 'Task ancestor not found', { ancestorId })
          ancestorId = ancestor.parentCardId
        }
        invariant(depth <= 3, 'validation', 'Subtasks can be nested up to three levels')
      }
      const columnKey = input.columnKey ?? (input.type === 'requirement' ? 'backlog' : input.type === 'acceptance' ? 'test' : 'ready')
      if (columnKey === 'project' || this.repository.getColumn(input.projectId, columnKey) === null) {
        throw new DomainError('validation', 'Card target column is invalid', { columnKey })
      }
      const card = this.repository.insertCard({
        id: this.id(),
        projectId: input.projectId,
        type: input.type,
        title: input.title.trim(),
        body: input.body ?? '',
        acceptanceCriteria: input.acceptanceCriteria ?? '',
        columnKey,
        position: this.repository.nextCardPosition(columnKey),
        sessionId: input.sessionId ?? null,
        sessionAdapterType: input.sessionAdapterType ?? null,
        contextSnapshot: null,
        reviewKind: input.reviewKind ?? null,
        sourceCardId: input.sourceCardId ?? null,
        parentCardId: input.parentCardId ?? null,
        reviewBatchId: input.reviewBatchId ?? null,
        priority: input.priority ?? 'none',
        tags: this.normalizeTags(input.tags ?? []),
        dueAt: input.dueAt ?? null,
        createdAt: now,
        updatedAt: now,
      })
      this.repository.touchProject(input.projectId, now)
      this.recordChange(card, actor, 'card.created', null, {
        title: card.title,
        type: card.type,
        parentCardId: card.parentCardId,
      }, now)
      return card
    })
  }

  update(cardId: string, input: UpdateCardInput, actor: CardChangeActor = 'human'): Card {
    const card = this.repository.getCard(cardId)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId })
    const title = input.title?.trim() ?? card.title
    invariant(title.length > 0 && title.length <= 240, 'validation', 'Card title is invalid')
    const body = input.body ?? card.body
    const acceptanceCriteria = input.acceptanceCriteria ?? card.acceptanceCriteria
    invariant(body.length <= 65_536, 'validation', 'Card body must not exceed 65536 characters')
    invariant(acceptanceCriteria.length <= 65_536, 'validation', 'Acceptance criteria must not exceed 65536 characters')
    const priority = input.priority ?? card.priority
    invariant(CARD_PRIORITIES.includes(priority), 'validation', 'Card priority is invalid')
    const tags = this.normalizeTags(input.tags ?? card.tags)
    const dueAt = input.dueAt === undefined ? card.dueAt : input.dueAt
    invariant(dueAt === null || (Number.isInteger(dueAt) && dueAt > 0), 'validation', 'Card due date is invalid')
    const now = this.now()
    const updated = this.repository.updateCardDetails(card.id, {
      title,
      body,
      acceptanceCriteria,
      priority,
      tags,
      dueAt,
    }, now)
    this.repository.touchProject(card.projectId, now)
    this.recordChange(card, actor, 'card.updated', {
      title: card.title,
      body: card.body,
      acceptanceCriteria: card.acceptanceCriteria,
      priority: card.priority,
      tags: card.tags,
      dueAt: card.dueAt,
    }, {
      title: updated.title,
      body: updated.body,
      acceptanceCriteria: updated.acceptanceCriteria,
      priority: updated.priority,
      tags: updated.tags,
      dueAt: updated.dueAt,
    }, now)
    return updated
  }

  subtasks(cardId: string): readonly Card[] {
    this.requireCard(cardId)
    return this.repository.listSubtasks(cardId)
  }

  tree(cardId: string): CardTreeNode {
    const card = this.requireCard(cardId)
    const build = (node: Card): CardTreeNode => ({
      ...node,
      checklist: this.repository.listChecklistItems(node.id),
      subtasks: this.repository.listSubtasks(node.id).map(build),
    })
    return build(card)
  }

  checklist(cardId: string): readonly ChecklistItem[] {
    this.requireCard(cardId)
    return this.repository.listChecklistItems(cardId)
  }

  /** 写入备忘的 AI 分析结果；checklist 模式且尚无清单时按条目生成清单项。 */
  applyMemoDigest(cardId: string, analysis: string, format: 'text' | 'checklist', items: readonly string[], actor: CardChangeActor = 'agent'): Card {
    const card = this.requireCard(cardId)
    invariant(card.type === 'memo', 'validation', 'Memo digest requires a memo card')
    const normalizedAnalysis = analysis.trim()
    invariant(normalizedAnalysis.length > 0 && normalizedAnalysis.length <= 65_536, 'validation', 'Memo analysis is invalid')
    const normalizedItems = items.map(item => item.trim()).filter(item => item.length > 0 && item.length <= 500).slice(0, 50)
    const now = this.now()
    return this.repository.transaction(() => {
      const updated = this.repository.updateMemoDigest(cardId, normalizedAnalysis, format, now)
      if (format === 'checklist' && normalizedItems.length > 0 && this.repository.listChecklistItems(cardId).length === 0) {
        for (const title of normalizedItems) {
          this.repository.insertChecklistItem({
            id: this.id(),
            cardId,
            title,
            completed: false,
            position: this.repository.nextChecklistPosition(cardId),
            createdAt: now,
            updatedAt: now,
          })
        }
      }
      this.repository.touchProject(card.projectId, now)
      this.recordChange(card, actor, 'card.updated', { memoAnalysis: card.memoAnalysis }, { memoAnalysis: normalizedAnalysis, memoFormat: format }, now)
      return updated
    })
  }

  addChecklistItem(cardId: string, title: string): ChecklistItem {
    const card = this.requireCard(cardId)
    const normalized = title.trim()
    invariant(normalized.length > 0 && normalized.length <= 500, 'validation', 'Checklist item title is invalid')
    const now = this.now()
    const item = this.repository.insertChecklistItem({
      id: this.id(),
      cardId,
      title: normalized,
      completed: false,
      position: this.repository.nextChecklistPosition(cardId),
      createdAt: now,
      updatedAt: now,
    })
    this.repository.touchProject(card.projectId, now)
    this.recordChange(card, 'human', 'checklist.added', null, { itemId: item.id, title: item.title }, now)
    return item
  }

  updateChecklistItem(cardId: string, itemId: string, patch: { title?: string; completed?: boolean; status?: 'pending'|'passed'|'failed'|'na' }): ChecklistItem {
    const card = this.requireCard(cardId)
    const existing = this.repository.listChecklistItems(cardId).find(item => item.id === itemId)
    if (existing === undefined) throw new DomainError('not_found', 'Checklist item not found', { itemId })
    const title = patch.title?.trim() ?? existing.title
    invariant(title.length > 0 && title.length <= 500, 'validation', 'Checklist item title is invalid')
    const now = this.now()
    const updated = this.repository.updateChecklistItem(itemId, title, patch.completed ?? existing.completed, now, patch.status)
    this.repository.touchProject(card.projectId, now)
    this.recordChange(card, 'human', 'checklist.updated', {
      itemId: existing.id,
      title: existing.title,
      completed: existing.completed,
    }, {
      itemId: updated.id,
      title: updated.title,
      completed: updated.completed,
    }, now)
    return updated
  }

  deleteChecklistItem(cardId: string, itemId: string): void {
    const card = this.requireCard(cardId)
    const existing = this.repository.listChecklistItems(cardId).find(item => item.id === itemId)
    if (existing === undefined) {
      throw new DomainError('not_found', 'Checklist item not found', { itemId })
    }
    this.repository.deleteChecklistItem(itemId)
    const now = this.now()
    this.repository.touchProject(card.projectId, now)
    this.recordChange(card, 'human', 'checklist.deleted', { itemId: existing.id, title: existing.title }, null, now)
  }

  move(cardId: string, request: MoveCardRequest): MoveCardResult {
    if (request.requestId.trim().length === 0) {
      throw new DomainError('validation', 'A request id is required')
    }
    return this.repository.transaction(() => {
      const replay = this.repository.getTransitionByRequestId(request.requestId)
      if (replay !== null) {
        if (replay.cardId !== cardId || replay.toColumnKey !== request.toColumnKey) {
          throw new DomainError('conflict', 'Request id was reused for a different transition', {
            requestId: request.requestId,
          })
        }
        const replayedCard = this.repository.getCard(cardId)
        if (replayedCard === null) throw new DomainError('not_found', 'Card not found', { cardId })
        return { card: replayedCard, transition: replay, replayed: true }
      }

      const card = this.repository.getCard(cardId)
      if (card === null) throw new DomainError('not_found', 'Card not found', { cardId })
      invariant(card.archivedAt === null, 'validation', 'Archived cards must be restored before moving')
      invariant(card.parentCardId === null, 'validation', 'Subtasks follow their parent card and cannot move independently')
      if (this.repository.getColumn(card.projectId, request.toColumnKey) === null) {
        throw new DomainError('validation', 'Target column does not exist', { to: request.toColumnKey })
      }
      assertCanMoveCard(card, request.toColumnKey)
      const now = this.now()
      const moved = this.repository.updateCardColumn(
        card.id,
        request.toColumnKey,
        this.repository.nextCardPosition(request.toColumnKey),
        now,
      )
      const transition = this.repository.insertTransition({
        id: this.id(),
        cardId: card.id,
        fromColumnKey: card.columnKey,
        toColumnKey: request.toColumnKey,
        triggeredBy: request.triggeredBy ?? 'drag',
        requestId: request.requestId,
        createdAt: now,
      })
      const placed = this.placeCard(moved, request.beforeCardId, now)
      this.syncDescendantColumns(card.id, request.toColumnKey, now)
      this.repository.touchProject(card.projectId, now)
      return { card: placed, transition, replayed: false }
    })
  }

  reorder(cardId: string, request: ReorderCardRequest): Card {
    return this.repository.transaction(() => {
      const card = this.requireCard(cardId)
      invariant(card.type !== 'project', 'validation', 'Project cards use project ordering')
      invariant(card.archivedAt === null, 'validation', 'Archived cards must be restored before reordering')
      invariant(card.parentCardId === null, 'validation', 'Nested tasks are ordered inside their parent')
      const before = request.beforeCardId === undefined ? null : this.requireCard(request.beforeCardId)
      if (before !== null) {
        invariant(before.id !== card.id, 'validation', 'A card cannot be ordered before itself')
        invariant(before.parentCardId === null && before.columnKey === card.columnKey, 'validation', 'Reorder anchor must be in the same column')
      }
      const now = this.now()
      const placed = this.placeCard(card, before?.id, now)
      this.repository.touchProject(card.projectId, now)
      this.recordChange(card, 'human', 'card.reordered', { position: card.position }, { position: placed.position }, now)
      return placed
    })
  }

  archive(cardId: string): Card {
    return this.repository.transaction(() => {
      const card = this.requireCard(cardId)
      invariant(card.type !== 'project', 'validation', 'Project cards are archived through project status')
      if (card.archivedAt !== null) return card
      // 用专用查询判断活跃执行：listExecutions 有 20 条上限，会漏检更早的执行。
      invariant(!this.repository.hasActiveExecution(card.id), 'conflict', 'Stop the active Agent execution before archiving the card')
      const now = this.now()
      const archived = this.repository.updateCardArchived(card.id, now, now)
      this.repository.touchProject(card.projectId, now)
      this.recordChange(card, 'human', 'card.archived', { archivedAt: null }, { archivedAt: now }, now)
      return archived
    })
  }

  restore(cardId: string): Card {
    return this.repository.transaction(() => {
      const card = this.requireCard(cardId)
      invariant(card.type !== 'project', 'validation', 'Project cards are restored through project status')
      if (card.archivedAt === null) return card
      const now = this.now()
      const restored = this.repository.updateCardArchived(card.id, null, now)
      this.repository.touchProject(card.projectId, now)
      this.recordChange(card, 'human', 'card.restored', { archivedAt: card.archivedAt }, { archivedAt: null }, now)
      return restored
    })
  }

  private placeCard(card: Card, beforeCardId: string | undefined, now: number): Card {
    // 位置坐标是「列内全局」的：全局看板允许跨项目卡片在同一列内排序，
    // 与 nextCardPosition 统一到同一坐标空间（审计 AUD-09）。
    const siblings = this.repository.listGlobalCards()
      .filter(item => item.type !== 'project'
        && item.parentCardId === null
        && item.columnKey === card.columnKey
        && item.id !== card.id)
    const insertAt = beforeCardId === undefined ? siblings.length : siblings.findIndex(item => item.id === beforeCardId)
    invariant(insertAt >= 0, 'validation', 'Card placement anchor is not in the target column', { beforeCardId })
    const ordered = [...siblings]
    ordered.splice(insertAt, 0, card)
    let placed = card
    const touchedProjects = new Set<string>()
    for (const [index, item] of ordered.entries()) {
      const position = (index + 1) * 1024
      if (item.position === position) continue
      const updated = this.repository.updateCardPosition(item.id, position, now)
      touchedProjects.add(item.projectId)
      if (item.id === card.id) placed = updated
    }
    for (const projectId of touchedProjects) {
      if (projectId !== card.projectId) this.repository.touchProject(projectId, now)
    }
    return placed
  }

  private normalizeTags(tags: readonly string[]): readonly string[] {
    const normalized = [...new Set(tags.map(tag => tag.trim()).filter(Boolean))]
    invariant(normalized.length <= 20, 'validation', 'A card cannot have more than 20 tags')
    invariant(normalized.every(tag => tag.length <= 40), 'validation', 'Card tags are invalid')
    return normalized
  }

  private syncDescendantColumns(parentCardId: string, columnKey: Card['columnKey'], now: number): void {
    for (const child of this.repository.listSubtasks(parentCardId)) {
      if (child.columnKey !== columnKey) {
        const updated = this.repository.updateCardColumn(child.id, columnKey, child.position, now)
        this.recordChange(child, 'system', 'subtask.followed_parent', { columnKey: child.columnKey }, { columnKey: updated.columnKey }, now)
      }
      this.syncDescendantColumns(child.id, columnKey, now)
    }
  }

  private requireCard(cardId: string): Card {
    const card = this.repository.getCard(cardId)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId })
    return card
  }

  private recordChange(
    card: Card,
    actor: CardChangeActor,
    action: string,
    before: Readonly<Record<string, unknown>> | null,
    after: Readonly<Record<string, unknown>> | null,
    createdAt: number,
  ): void {
    this.repository.insertCardChange({
      id: this.id(),
      projectId: card.projectId,
      cardId: card.id,
      actor,
      action,
      before,
      after,
      createdAt,
    })
  }
}
