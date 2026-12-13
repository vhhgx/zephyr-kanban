import {
  CARD_TYPES,
  CARD_PRIORITIES,
  COLUMN_KEYS,
  DomainError,
  GitService,
  type CardType,
  type ColumnKey,
  type KanbanCore,
  type ReviewKind,
  type CardPriority,
  type TransitionActor,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { assertPermissionModeAllowed } from '../permissions.js'

interface CardParams {
  id: string
}

interface CreateCardBody {
  projectId?: unknown
  type?: unknown
  title?: unknown
  body?: unknown
  acceptanceCriteria?: unknown
  columnKey?: unknown
  reviewKind?: unknown
  sourceCardId?: unknown
  parentCardId?: unknown
  reviewBatchId?: unknown
  versionCardId?: unknown
  repoScope?:string[]
  priority?: unknown
  tags?: unknown
  dueAt?: unknown
  sessionId?: unknown
  sessionAdapterType?: unknown
}

interface UpdateCardBody {
  title?: unknown
  body?: unknown
  acceptanceCriteria?: unknown
  priority?: unknown
  tags?: unknown
  dueAt?: unknown
  versionCardId?: unknown
  repoScope?:string[]
}

interface MoveCardBody {
  toColumnKey?: unknown
  beforeCardId?: unknown
  requestId?: unknown
  triggeredBy?: unknown
  adapterType?: unknown
  permissionMode?: unknown
  gitIsolation?: unknown
  gitBranch?: unknown
  gitBase?: unknown
}

interface AgentRunBody {
  requestId?: unknown
  adapterType?: unknown
  permissionMode?: unknown
  conversationOnly?: unknown
  gitIsolation?: unknown
  gitBranch?: unknown
  gitBase?: unknown
}

function gitOptions(body: { gitIsolation?: unknown; gitBranch?: unknown; gitBase?: unknown; gitGranularity?: unknown }): {
  gitIsolation?: 'none' | 'worktree'
  gitBranch?: string
  gitBase?: string
  gitGranularity?: 'task' | 'feature' | 'document'
} {
  if (body.gitIsolation === undefined && body.gitGranularity === undefined) return {}
  if (body.gitIsolation !== undefined && body.gitIsolation !== 'none' && body.gitIsolation !== 'worktree') {
    throw new DomainError('validation', 'gitIsolation must be none or worktree')
  }
  if (body.gitGranularity !== undefined
    && body.gitGranularity !== 'task' && body.gitGranularity !== 'feature' && body.gitGranularity !== 'document') {
    throw new DomainError('validation', 'gitGranularity must be task, feature or document')
  }
  // 分支名与基线格式在此前置校验：非法名称不得进入卡片，也不能被当成 argv 交给 git
  // （`-` 开头的基线会被 git 解析成选项）。
  const gitBranch = typeof body.gitBranch === 'string' && body.gitBranch.trim() !== '' ? body.gitBranch.trim() : undefined
  if (gitBranch !== undefined) new GitService().assertValidBranch(gitBranch)
  const gitBase = typeof body.gitBase === 'string' && body.gitBase.trim() !== '' ? body.gitBase.trim() : undefined
  if (gitBase !== undefined) new GitService().assertValidBranch(gitBase)
  return {
    ...(body.gitIsolation === undefined ? {} : { gitIsolation: body.gitIsolation }),
    ...(gitBranch === undefined ? {} : { gitBranch }),
    ...(gitBase === undefined ? {} : { gitBase }),
    ...(body.gitGranularity === undefined ? {} : { gitGranularity: body.gitGranularity }),
  }
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DomainError('validation', `${field} is required`)
  }
  return value
}

function isCardType(value: string): value is Exclude<CardType, 'project'> {
  return value !== 'project' && (CARD_TYPES as readonly string[]).includes(value)
}

function isColumnKey(value: string): value is ColumnKey {
  return (COLUMN_KEYS as readonly string[]).includes(value)
}

export function registerCardRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get<{ Querystring: { projectId?: string } }>('/api/v1/cards/archived', async request => ({
    cards: core.repository.listArchivedCards(request.query.projectId?.trim() || undefined),
  }))

  server.get<{ Params: CardParams }>('/api/v1/cards/:id', async request => {
    const card = core.repository.getCard(request.params.id)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.id })
    const review = card.reviewKind === 'document' ? core.repository.getDocumentReviewByCard(card.id) : null
    return {
      card,
      ...(card.repoScope?.length ? {moduleProgress:core.system.summary(card)} : {}),
      comments: core.comments.list(card.id),
      executions: core.workflow.executions(card.id),
      checklist: core.cards.checklist(card.id),
      subtasks: core.cards.tree(card.id).subtasks,
      changes: core.repository.listCardChanges(card.id),
      transitions: core.repository.listTransitions(card.id),
      documentReview: review === null ? null : {
        ...review,
        annotations: core.repository.listDocumentAnnotations(review.id),
      },
    }
  })

  server.get<{ Params: CardParams }>('/api/v1/cards/:id/context', async request => {
    const card = core.repository.getCard(request.params.id)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.id })
    return core.knowledge.context(card.id)
  })

  server.post<{ Body: CreateCardBody }>('/api/v1/cards', async (request, reply) => {
    const projectId = requiredString(request.body?.projectId, 'projectId')
    const type = requiredString(request.body?.type, 'type')
    const title = requiredString(request.body?.title, 'title')
    if (!isCardType(type)) throw new DomainError('validation', 'Card type is invalid', { type })
    const rawColumn = request.body.columnKey
    if (rawColumn !== undefined && (typeof rawColumn !== 'string' || !isColumnKey(rawColumn))) {
      throw new DomainError('validation', 'Column key is invalid', { columnKey: rawColumn })
    }
    const rawReviewKind = request.body.reviewKind
    if (rawReviewKind !== undefined && rawReviewKind !== 'knowledge_change' && rawReviewKind !== 'document') {
      throw new DomainError('validation', 'Review kind is invalid', { reviewKind: rawReviewKind })
    }
    const rawSessionId = request.body.sessionId
    if (rawSessionId !== undefined) {
      if (typeof rawSessionId !== 'string' || rawSessionId.trim() === '' || rawSessionId.length > 256 || rawSessionId.startsWith('-')) {
        throw new DomainError('validation', 'sessionId is invalid')
      }
    }
    const card = core.cards.create({
      projectId,
      type,
      title,
      ...(typeof request.body.body === 'string' ? { body: request.body.body } : {}),
      ...(typeof request.body.acceptanceCriteria === 'string'
        ? { acceptanceCriteria: request.body.acceptanceCriteria }
        : {}),
      ...(typeof rawColumn === 'string' && isColumnKey(rawColumn) ? { columnKey: rawColumn } : {}),
      ...(rawReviewKind === 'knowledge_change' || rawReviewKind === 'document'
        ? { reviewKind: rawReviewKind as ReviewKind }
        : {}),
      ...(typeof request.body.sourceCardId === 'string' ? { sourceCardId: request.body.sourceCardId } : {}),
      ...(typeof request.body.parentCardId === 'string' ? { parentCardId: request.body.parentCardId } : {}),
      ...(request.body.repoScope === undefined ? {} : {repoScope:request.body.repoScope}),
      ...(typeof request.body.versionCardId === 'string' ? { versionCardId: request.body.versionCardId } : {}),
      ...(typeof request.body.priority === 'string' && CARD_PRIORITIES.includes(request.body.priority as CardPriority)
        ? { priority: request.body.priority as CardPriority }
        : {}),
      ...(Array.isArray(request.body.tags) && request.body.tags.every(tag => typeof tag === 'string')
        ? { tags: request.body.tags as string[] }
        : {}),
      ...(request.body.dueAt === null || typeof request.body.dueAt === 'number' ? { dueAt: request.body.dueAt } : {}),
      ...(typeof rawSessionId === 'string' ? { sessionId: rawSessionId } : {}),
      ...(typeof request.body.sessionAdapterType === 'string' ? { sessionAdapterType: request.body.sessionAdapterType } : {}),
    })
    return reply.status(201).send({ card })
  })

  server.patch<{ Params: CardParams; Body: UpdateCardBody }>('/api/v1/cards/:id', async request => {
    const priority = request.body?.priority
    if (priority !== undefined && (typeof priority !== 'string' || !CARD_PRIORITIES.includes(priority as CardPriority))) {
      throw new DomainError('validation', 'Card priority is invalid', { priority })
    }
    const tags = request.body?.tags
    if (tags !== undefined && (!Array.isArray(tags) || !tags.every(tag => typeof tag === 'string'))) {
      throw new DomainError('validation', 'Card tags are invalid')
    }
    const dueAt = request.body?.dueAt
    if (dueAt !== undefined && dueAt !== null && typeof dueAt !== 'number') {
      throw new DomainError('validation', 'Card due date is invalid')
    }
    const versionCardId = request.body?.versionCardId
    if (versionCardId !== undefined && versionCardId !== null && typeof versionCardId !== 'string') {
      throw new DomainError('validation', 'Card version link is invalid')
    }
    return { card: core.cards.update(request.params.id, {
      ...(typeof request.body?.title === 'string' ? { title: request.body.title } : {}),
      ...(typeof request.body?.body === 'string' ? { body: request.body.body } : {}),
      ...(typeof request.body?.acceptanceCriteria === 'string' ? { acceptanceCriteria: request.body.acceptanceCriteria } : {}),
      ...(typeof priority === 'string' ? { priority: priority as CardPriority } : {}),
      ...(Array.isArray(tags) ? { tags: tags as string[] } : {}),
      ...(dueAt === null || typeof dueAt === 'number' ? { dueAt } : {}),
      ...(request.body.repoScope === undefined ? {} : {repoScope:request.body.repoScope}),
      ...(versionCardId === null || typeof versionCardId === 'string' ? { versionCardId } : {}),
    }) }
  })

  server.post<{ Params: CardParams; Body: { title?: unknown } }>('/api/v1/cards/:id/subtasks', async (request, reply) => {
    const parent = core.repository.getCard(request.params.id)
    if (parent === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.id })
    const title = requiredString(request.body?.title, 'title')
    const card = core.cards.create({
      projectId: parent.projectId,
      type: 'task',
      title,
      parentCardId: parent.id,
      columnKey: parent.columnKey === 'project' || parent.columnKey === 'archive' ? 'backlog' : parent.columnKey,
      priority: parent.priority,
      tags: parent.tags,
    })
    return reply.status(201).send({ card })
  })

  server.post<{ Params: CardParams; Body: { title?: unknown } }>('/api/v1/cards/:id/checklist', async (request, reply) => (
    reply.status(201).send({ item: core.cards.addChecklistItem(request.params.id, requiredString(request.body?.title, 'title')) })
  ))

  server.patch<{ Params: CardParams & { itemId: string }; Body: { title?: unknown; completed?: unknown; status?: unknown } }>(
    '/api/v1/cards/:id/checklist/:itemId',
    async request => ({
      item: core.cards.updateChecklistItem(request.params.id, request.params.itemId, {
        ...(typeof request.body?.title === 'string' ? { title: request.body.title } : {}),
        ...(typeof request.body?.completed === 'boolean' ? { completed: request.body.completed } : {}),
        ...(typeof request.body?.status === 'string' && ['pending','passed','failed','na'].includes(request.body.status) ? { status: request.body.status as 'pending'|'passed'|'failed'|'na' } : {}),
      }),
    }),
  )

  server.delete<{ Params: CardParams & { itemId: string } }>('/api/v1/cards/:id/checklist/:itemId', async request => {
    core.cards.deleteChecklistItem(request.params.id, request.params.itemId)
    return { ok: true }
  })

  server.post<{ Params: CardParams; Body: MoveCardBody }>(
    '/api/v1/cards/:id/transitions',
    async request => {
      const toColumnKey = requiredString(request.body?.toColumnKey, 'toColumnKey')
      const requestId = requiredString(request.body?.requestId, 'requestId')
      if (!isColumnKey(toColumnKey)) {
        throw new DomainError('validation', 'Target column is invalid', { toColumnKey })
      }
      const rawActor = request.body.triggeredBy
      const actors: readonly TransitionActor[] = ['drag', 'automatic', 'manual']
      if (rawActor !== undefined && (typeof rawActor !== 'string' || !actors.includes(rawActor as TransitionActor))) {
        throw new DomainError('validation', 'Transition actor is invalid', { triggeredBy: rawActor })
      }
      assertPermissionModeAllowed(request, request.body.permissionMode, request.body.adapterType)
      return await core.workflow.move(request.params.id, {
        toColumnKey,
        ...(typeof request.body.beforeCardId === 'string' ? { beforeCardId: request.body.beforeCardId } : {}),
        requestId,
        ...(typeof rawActor === 'string' ? { triggeredBy: rawActor as TransitionActor } : {}),
        ...(typeof request.body.adapterType === 'string' ? { adapterType: request.body.adapterType } : {}),
        ...(typeof request.body.permissionMode === 'string' ? { permissionMode: request.body.permissionMode } : {}),
        ...gitOptions(request.body),
      })
    },
  )

  server.post<{ Params: CardParams; Body: { branch?: unknown } }>('/api/v1/cards/:id/git-attach', async request => {
    const card = core.repository.getCard(request.params.id)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.id })
    if (card.archivedAt !== null) throw new DomainError('conflict', 'Archived cards cannot join a worktree')
    if (card.gitBranch !== null) throw new DomainError('conflict', 'Card already belongs to a worktree', { branch: card.gitBranch })
    const branch = requiredString(request.body?.branch, 'branch')
    new GitService().assertValidBranch(branch)
    return { card: core.repository.setCardGitBranch(card.id, branch, Date.now()) }
  })

  server.post<{ Params: CardParams; Body: { beforeCardId?: unknown } }>('/api/v1/cards/:id/reorder', async request => ({
    card: core.cards.reorder(request.params.id, {
      ...(typeof request.body?.beforeCardId === 'string' ? { beforeCardId: request.body.beforeCardId } : {}),
    }),
  }))

  // 按版本容器发布：版本卡与归入它的待发布卡一起进已上线，项目卡记录这次发布。
  server.post<{ Params: CardParams; Body: { requestId?: unknown } }>('/api/v1/cards/:id/release', async request => ({
    cards: core.workflow.releaseVersion(request.params.id, requiredString(request.body?.requestId, 'requestId')),
  }))

  server.post<{ Params: CardParams }>('/api/v1/cards/:id/archive', async request => ({
    card: core.cards.archive(request.params.id),
  }))

  server.post<{ Params: CardParams }>('/api/v1/cards/:id/restore', async request => ({
    card: core.cards.restore(request.params.id),
  }))

  server.post<{ Params: CardParams; Body: { body?: unknown } }>('/api/v1/cards/:id/comments', async (request, reply) => {
    const body = requiredString(request.body?.body, 'body')
    return reply.status(201).send({ comment: core.comments.add(request.params.id, body) })
  })

  server.post<{ Params: CardParams; Body: { requestId?: unknown } }>('/api/v1/cards/:id/approve', async request => {
    const card = core.repository.getCard(request.params.id)
    const scopes = request.zephyrPrincipal?.scopes ?? []
    if (request.zephyrAuthKind !== 'loopback' && !scopes.includes('admin')) {
      if (card && (card.tags.includes('team-conventions') || JSON.parse(core.repository.getSetting('convention-proposal:'+card.id) ?? 'null'))) throw new DomainError('forbidden','团队规范审批需要管理权限')
      if (card?.type === 'acceptance' && !scopes.includes('write')) throw new DomainError('forbidden','验收合并需要写权限')
    }
    return core.workflow.approve(request.params.id, requiredString(request.body?.requestId, 'requestId'))
  })

  server.post<{ Params: CardParams; Body: { requestId?: unknown } }>('/api/v1/cards/:id/convert-document', async request => ({
    result: core.workflow.convertRequirementToDocument(request.params.id, requiredString(request.body?.requestId, 'requestId')),
  }))

  server.post<{ Params: CardParams; Body: { requestId?: unknown } }>('/api/v1/cards/:id/digest-memo', async request => (
    core.workflow.digestMemo(request.params.id, requiredString(request.body?.requestId, 'requestId'))
  ))

  server.post<{ Params: CardParams; Body: { requestId?: unknown; feedback?: unknown } }>('/api/v1/cards/:id/reject', async request => (
    core.workflow.reject(
      request.params.id,
      requiredString(request.body?.requestId, 'requestId'),
      requiredString(request.body?.feedback, 'feedback'),
      {
        resumeDevelopment: request.zephyrAuthKind === 'loopback'
          || request.zephyrPrincipal?.scopes.includes('write') === true
          || request.zephyrPrincipal?.scopes.includes('admin') === true,
      },
    )
  ))

  server.post<{ Params: CardParams; Body: AgentRunBody }>('/api/v1/cards/:id/continue', async request => {
    if (request.body === undefined || request.body === null || typeof request.body !== 'object' || Array.isArray(request.body)) {
      throw new DomainError('validation', 'Request body is required')
    }
    const requestId = requiredString(request.body.requestId, 'requestId')
    assertPermissionModeAllowed(request, request.body.permissionMode, request.body.adapterType)
    return {
      trigger: core.workflow.continue(request.params.id, requestId, {
        ...(typeof request.body.adapterType === 'string' ? { adapterType: request.body.adapterType } : {}),
        ...(typeof request.body.permissionMode === 'string' ? { permissionMode: request.body.permissionMode } : {}),
        ...(request.body.conversationOnly === true ? { conversationOnly: true } : {}),
        ...gitOptions(request.body),
      }),
    }
  })

  server.post<{ Params: CardParams }>('/api/v1/cards/:id/stop', async request => {
    await core.workflow.stop(request.params.id)
    return { ok: true }
  })

  server.post<{ Params: CardParams }>('/api/v1/cards/:id/cancel-queued', async request => ({
    cancelled: core.workflow.cancelQueued(request.params.id),
  }))
}
