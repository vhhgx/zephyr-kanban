import { randomUUID } from 'node:crypto'
import type { MoveCardRequest, ReorderCardRequest, Transition } from '../contracts/board.js'
import { isColumnKey } from '../domain/column.js'
import { CARD_PRIORITIES, validateCardInput, type Card, type CardChangeActor, type CardTreeNode, type CardType, type ChecklistItem, type CreateCardInput, type UpdateCardInput } from '../domain/card.js'
import { DomainError, invariant } from '../domain/errors.js'
import { assertCanMoveCard, assertCanMoveCardByApproval, canMoveCard, canRecheckFinding } from '../domain/state-machine.js'
import { assertVersionCardColumn, normalizeVersion } from '../domain/version.js'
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
      const mode = input.mode ?? 'development'
      invariant(mode === 'development' || mode === 'work', 'validation', '无效的看板模式')
      if (input.projectId !== null && this.repository.getProject(input.projectId) === null) {
        throw new DomainError('not_found', 'Project not found', { projectId: input.projectId })
      }
      if (input.parentCardId !== undefined) {
        const parent = this.repository.getCard(input.parentCardId)
        if (parent === null) throw new DomainError('not_found', 'Parent card not found', { parentCardId: input.parentCardId })
        invariant((parent.mode ?? 'development') === mode && parent.projectId === input.projectId, 'validation', 'Parent card must belong to the same project')
        invariant(actor !== 'human' || (!this.repository.reviewFix(parent.id) &&
          !(parent.parentCardId && this.repository.reviewFix(parent.parentCardId))), 'conflict', '修复批次开始后不能追加子任务')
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
      // 来源卡与父卡同属卡片归属链：Git 锚点解析与缺陷去重都沿这条链跨卡取值，
      // 必须与父卡一样限定同项目且真实存在，否则会把执行目录/去重集串到别的项目。
      if (input.sourceCardId !== undefined && input.sourceCardId !== null) {
        const source = this.repository.getCard(input.sourceCardId)
        if (source === null) throw new DomainError('not_found', 'Source card not found', { sourceCardId: input.sourceCardId })
        invariant((source.mode ?? 'development') === mode && source.projectId === input.projectId, 'validation', 'Source card must belong to the same project')
      }
      const columnKey = input.columnKey ?? (input.type === 'requirement' || input.type === 'refactor' ? 'backlog' : input.type === 'acceptance' ? 'test' : input.type === 'version' ? 'release' : 'ready')
      if (input.projectId === null || mode === 'work') {
        invariant(!input.repoScope?.length && !input.versionCardId && !input.reviewKind && !input.reviewBatchId &&
          !input.sessionId && !input.sessionAdapterType, 'validation', '此卡片不能绑定开发资源')
        if (mode === 'work') {
          invariant((input.type === 'task' && columnKey === 'ready') ||
            (['requirement', 'memo'].includes(input.type) && columnKey === 'backlog'), 'validation', '工作目标和备忘放入工作池，Todo 放入待办')
        } else {
          invariant(['requirement', 'memo', 'task', 'feature', 'bug'].includes(input.type) &&
            ['backlog', 'ready'].includes(columnKey), 'validation', '此操作需要先选择项目')
        }
      }
      if (!isColumnKey(columnKey) || columnKey === 'project' || (input.projectId !== null && this.repository.getColumn(input.projectId, columnKey) === null)) {
        throw new DomainError('validation', 'Card target column is invalid', { columnKey })
      }
      // 版本容器卡：标题即版本号，服务端再归一化一次（去 v 前缀、补全三段），只能创建在待发布列。
      const title = input.type === 'version' ? normalizeVersion(input.title) : input.title.trim()
      if (input.type === 'version') assertVersionCardColumn(columnKey, 'pending')
      const versionCardId = this.resolveVersionLink(input.projectId, input.type, columnKey, input.versionCardId)
      const parent = input.parentCardId ? this.repository.getCard(input.parentCardId) : null
      const source = input.sourceCardId ? this.repository.getCard(input.sourceCardId) : null
      const repoScope = input.repoScope ?? parent?.repoScope ?? (source && ['acceptance','bug'].includes(input.type) ? source.repoScope : []) ?? []
      if (parent) invariant(JSON.stringify(repoScope)===JSON.stringify(parent.repoScope ?? []),'validation','子任务必须与父卡使用相同模块，跨仓库请使用系统拆卡')
      const card = this.repository.insertCard({
        mode,
        repoScope,
        id: this.id(),
        projectId: input.projectId,
        type: input.type,
        title,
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
        versionCardId,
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

  canSetScope(card: Card): boolean {
    if (card.archivedAt !== null || !card.projectId || card.mode === 'work' ||
        !['requirement', 'task', 'feature', 'bug'].includes(card.type) ||
        !['backlog', 'ready'].includes(card.columnKey) || card.parentCardId || card.sessionId ||
        card.gitBranch || card.worktreePath || this.repository.hasCardBindings(card.id)) return false
    const plans = JSON.parse(this.repository.getSetting('system.plans:' + card.projectId) ?? '[]') as import('../domain/system.js').SystemPlan[]
    return !plans.some(plan => plan.featureId === card.id || plan.cardIds.includes(card.id))
  }

  canAssign(card: Card): boolean {
    return card.archivedAt === null && ['requirement', 'memo', 'task', 'bug', 'feature'].includes(card.type)
        && ['backlog', 'ready'].includes(card.columnKey) && !card.parentCardId && !card.sourceCardId
        && !card.sessionId && !card.reviewKind && !card.versionCardId && !card.gitBranch && !card.worktreePath
        && !card.repoScope?.length && !this.repository.hasCardBindings(card.id)
  }

  assign(cardId: string, projectId: string | null, expectedUpdatedAt: number): Card {
    return this.repository.transaction(() => {
      const card = this.requireCard(cardId)
      invariant(card.updatedAt === expectedUpdatedAt, 'conflict', '卡片已变更，请刷新后重新分配')
      if (card.projectId === projectId) return card
      if (projectId !== null) {
        invariant(this.repository.getProject(projectId)?.status === 'active', 'validation', '请选择活跃项目')
      }
      invariant(this.canAssign(card),
        'conflict', '仅未进入执行且没有关联任务、会话或开发资源的卡片可更改归属')
      const now = Math.max(this.now(), card.updatedAt + 1)
      const updated = this.repository.assignCard(cardId, projectId, now)
      this.repository.touchProject(card.projectId, now)
      this.repository.touchProject(projectId, now)
      this.recordChange(updated, 'human', 'card.assigned',
        { projectId: card.projectId, cardNumber: card.cardNumber },
        { projectId, cardNumber: updated.cardNumber }, now)
      return updated
    })
  }

  update(cardId: string, input: UpdateCardInput, actor: CardChangeActor = 'human'): Card {
    return this.repository.transaction(() => {
      const card = this.repository.getCard(cardId)
      if (card === null) throw new DomainError('not_found', 'Card not found', { cardId })
      // 与 move / reorder 同一不变量：归档卡的字段改写必须先显式 restore，
      // 否则「已归档」的卡会被静默改写而看板上看不到。
      invariant(card.archivedAt === null, 'validation', 'Archived cards must be restored before editing')
      const rawTitle = input.title?.trim() ?? card.title
      const title = card.type === 'version' && input.title !== undefined
        ? normalizeVersion(rawTitle)
        : rawTitle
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
      const versionCardId = input.versionCardId === undefined
        ? undefined
        : this.resolveVersionLink(card.projectId, card.type, card.columnKey, input.versionCardId)
      const now = Math.max(this.now(), card.updatedAt + 1)
      if (card.mode === 'work' || card.projectId === null) {
        invariant(!input.repoScope?.length && !input.versionCardId, 'validation', '此卡片不能绑定开发资源')
      }
      if (input.repoScope !== undefined) {
        invariant(!this.repository.hasActiveExecution(card.id), 'conflict', '执行期间不能更改模块')
        const planned = JSON.parse(this.repository.getSetting('system.plans:'+card.projectId)??'[]') as import('../domain/system.js').SystemPlan[]
        invariant(!planned.some(plan=>plan.featureId===card.id || plan.cardIds.includes(card.id)),'conflict','已拆分功能的模块范围已锁定')
        invariant(!card.parentCardId && !card.gitBranch && !card.sessionId && (['ready','backlog'].includes(card.columnKey) || (card.type==='refactor' && card.columnKey==='review')) &&
          !this.repository.listSubtasks(card.id).length,'conflict','仅未执行且无子任务的卡片可修改模块')
      }
      const updated = this.repository.updateCardDetails(card.id, {
        ...(input.repoScope === undefined ? {} : {repoScope:input.repoScope}),
        title,
        body,
        acceptanceCriteria,
        priority,
        tags,
        dueAt,
        ...(versionCardId === undefined ? {} : { versionCardId }),
      }, now)
      this.repository.touchProject(card.projectId, now)
      this.recordChange(card, actor, 'card.updated', {
        title: card.title,
        body: card.body,
        acceptanceCriteria: card.acceptanceCriteria,
        priority: card.priority,
        tags: card.tags,
        dueAt: card.dueAt,
        ...(input.repoScope === undefined ? {} : { repoScope: card.repoScope ?? [] }),
        ...(versionCardId === undefined ? {} : { versionCardId: card.versionCardId }),
      }, {
        title: updated.title,
        body: updated.body,
        acceptanceCriteria: updated.acceptanceCriteria,
        priority: updated.priority,
        tags: updated.tags,
        dueAt: updated.dueAt,
        ...(input.repoScope === undefined ? {} : { repoScope: updated.repoScope ?? [] }),
        ...(versionCardId === undefined ? {} : { versionCardId: updated.versionCardId }),
      }, now)
      return updated
    })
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

  addChecklistItem(cardId: string, title: string, actor: CardChangeActor = 'human'): ChecklistItem {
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
    this.recordChange(card, actor, 'checklist.added', null, { itemId: item.id, title: item.title }, now)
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

  /**
   * 迁移卡片。`options.approvalExit` 只允许审批动作传入（`WorkflowEngine.approve`），
   * 用于走「待审阅 → 待开发 / 已上线」这两个携带必做副作用的出口；对外矩阵不暴露它们，
   * 因此拖拽与直连 `/transitions` 都无法绕过审批落副作用。
   * 
   * T-02: `options.afterMove` 允许在同一事务中执行 trigger 创建等后置操作，
   * 确保卡片迁移与 trigger 创建的原子性。
   */
  move(cardId: string, request: MoveCardRequest, options: { approvalExit?: boolean; reviewedFix?: boolean; afterMove?: (result: MoveCardResult) => void } = {}): MoveCardResult {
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
        const result = { card: replayedCard, transition: replay, replayed: true }
        options.afterMove?.(result)
        return result
      }

      const card = this.repository.getCard(cardId)
      if (card === null) throw new DomainError('not_found', 'Card not found', { cardId })
      invariant(card.archivedAt === null, 'validation', 'Archived cards must be restored before moving')
      invariant(card.parentCardId === null, 'validation', 'Subtasks follow their parent card and cannot move independently')
      // 版本容器卡不参与普通流转：只有「发布」把它从待发布带进已上线。
      if (card.type === 'version') {
        invariant(request.toColumnKey === 'done', 'validation', '版本卡只能通过「发布」进入已上线列', { cardId: card.id })
      }
      if (!isColumnKey(request.toColumnKey) || (card.projectId !== null && this.repository.getColumn(card.projectId, request.toColumnKey) === null)) {
        throw new DomainError('validation', 'Target column does not exist', { to: request.toColumnKey })
      }
      if (!card.projectId && card.mode !== 'work' && request.toColumnKey === 'test') {
        invariant(this.canAssign(card), 'conflict', '仅独立且未绑定执行资源的需求可手动送测')
      }
      if (options.reviewedFix) {
        const source = card.sourceCardId ? this.repository.getCard(card.sourceCardId) : null
        invariant(canRecheckFinding(card, source) && request.toColumnKey === 'test',
          'invalid_transition', '只有经复查确认已修复的审查缺陷可直接送测')
      } else if (options.approvalExit === true) assertCanMoveCardByApproval(card, request.toColumnKey)
      else assertCanMoveCard(card, request.toColumnKey)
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
      // 从待发布列回流到上游列（待测试等）时解除版本归属：容器只收留在待发布/已上线
      // 列的成员，回流卡挂在容器上会造成计数虚高。release → done 不清——发布（含随版本
      // 发布）是归属的最终落地，已上线列的容器要靠 versionCardId 收拢成员。
      let finalCard = placed
      if (card.versionCardId !== null && card.columnKey === 'release' && request.toColumnKey !== 'release' && request.toColumnKey !== 'done') {
        finalCard = this.repository.updateCardDetails(card.id, { ...placed, versionCardId: null }, now)
        this.recordChange(
          finalCard,
          'system',
          'version.detached',
          { versionCardId: card.versionCardId },
          { versionCardId: null },
          now,
        )
      }
      this.repository.touchProject(card.projectId, now)
      const result = { card: finalCard, transition, replayed: false }
      options.afterMove?.(result)
      return result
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
      invariant(!card.parentCardId || !this.repository.reviewFix(card.parentCardId), 'conflict', '批次成员请随收纳卡一起归档')
      invariant(card.columnKey === 'done' || !this.repository.reviewFix(card.id), 'conflict', '请先完成整批修复和发布')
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

  /**
   * 记录一条跨卡流转动态：把另一张卡上的动作写进本卡时间线，
   * 让读单卡即可看到完整链路（如验收卡的通过与驳回、版本容器的归入与取出）。
   */
  noteLinkedEvent(cardId: string, action: string, detail: Readonly<Record<string, unknown>>): Card {
    const card = this.requireCard(cardId)
    this.recordChange(card, 'system', action, null, detail, this.now())
    return card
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
    const touchedProjects = new Set<string | null>()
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

  /**
   * 解析版本容器归属：只有普通卡能归入版本，且目标必须是同项目、待发布列上的版本卡。
   * 卡自身不要求在待发布列——拆分时就会按文档声明的版本预先挂上归属，等卡流转到
   * 待发布列才真正计入容器（成员清单与发布批次都只收留在待发布列的卡）。
   * 传 null / undefined 表示不归属（创建时）或移出容器（更新时）。
   */
  private resolveVersionLink(
    projectId: string | null,
    cardType: CardType,
    columnKey: Card['columnKey'],
    versionCardId: string | null | undefined,
  ): string | null {
    if (versionCardId === undefined || versionCardId === null) return null
    invariant(cardType !== 'version' && cardType !== 'project', 'validation', '只有普通卡片可以归入版本容器')
    const target = this.repository.getCard(versionCardId)
    if (target === null) throw new DomainError('not_found', '版本容器卡不存在', { versionCardId })
    invariant(target.type === 'version', 'validation', 'versionCardId 必须指向版本容器卡', { versionCardId })
    invariant(target.projectId === projectId, 'validation', '版本容器卡必须属于同一项目', { versionCardId })
    assertVersionCardColumn(target.columnKey, versionCardId)
    return versionCardId
  }

  /**
   * 子卡跟随父卡：只跟随到状态机允许的目标列，并且离开待发布列时同步解除版本归属
   * （与父卡同口径）——否则会出现「卡在待测试、却仍算某个待发布版本的成员」的
   * 归属列与容器成员清单不一致。目标列对某张子卡非法时保留其原位，让它在看板上
   * 可见地停在不一致的列，而不是被强行推到非法状态。
   */
  private syncDescendantColumns(parentCardId: string, columnKey: Card['columnKey'], now: number): void {
    for (const child of this.repository.listSubtasks(parentCardId)) {
      if (child.columnKey !== columnKey && canMoveCard(child, columnKey)) {
        const updated = this.repository.updateCardColumn(child.id, columnKey, child.position, now)
        this.recordChange(child, 'system', 'subtask.followed_parent', { columnKey: child.columnKey }, { columnKey: updated.columnKey }, now)
        if (child.versionCardId !== null && child.columnKey === 'release' && columnKey !== 'done') {
          this.repository.updateCardDetails(child.id, { ...updated, versionCardId: null }, now)
          this.recordChange(updated, 'system', 'version.detached', { versionCardId: child.versionCardId }, { versionCardId: null }, now)
        }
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
