import {
  CARD_TYPES,
  COLUMN_KEYS,
  DomainError,
  type CardType,
  type ColumnKey,
  type KanbanCore,
  type ReviewKind,
  type TransitionActor,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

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
}

interface MoveCardBody {
  toColumnKey?: unknown
  requestId?: unknown
  triggeredBy?: unknown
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
  server.get<{ Params: CardParams }>('/api/v1/cards/:id', async request => {
    const card = core.repository.getCard(request.params.id)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.id })
    return {
      card,
      comments: core.comments.list(card.id),
      executions: core.workflow.executions(card.id),
    }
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
    if (rawReviewKind !== undefined && rawReviewKind !== 'knowledge_change') {
      throw new DomainError('validation', 'Review kind is invalid', { reviewKind: rawReviewKind })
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
      ...(rawReviewKind === 'knowledge_change' ? { reviewKind: rawReviewKind as ReviewKind } : {}),
      ...(typeof request.body.sourceCardId === 'string' ? { sourceCardId: request.body.sourceCardId } : {}),
    })
    return reply.status(201).send({ card })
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
      return await core.workflow.move(request.params.id, {
        toColumnKey,
        requestId,
        ...(typeof rawActor === 'string' ? { triggeredBy: rawActor as TransitionActor } : {}),
      })
    },
  )

  server.post<{ Params: CardParams; Body: { body?: unknown } }>('/api/v1/cards/:id/comments', async (request, reply) => {
    const body = requiredString(request.body?.body, 'body')
    return reply.status(201).send({ comment: core.comments.add(request.params.id, body) })
  })

  server.post<{ Params: CardParams; Body: { requestId?: unknown } }>('/api/v1/cards/:id/approve', async request => (
    core.workflow.approve(request.params.id, requiredString(request.body?.requestId, 'requestId'))
  ))

  server.post<{ Params: CardParams; Body: { requestId?: unknown; feedback?: unknown } }>('/api/v1/cards/:id/reject', async request => (
    core.workflow.reject(
      request.params.id,
      requiredString(request.body?.requestId, 'requestId'),
      requiredString(request.body?.feedback, 'feedback'),
    )
  ))

  server.post<{ Params: CardParams; Body: { requestId?: unknown } }>('/api/v1/cards/:id/continue', async request => ({
    trigger: core.workflow.continue(request.params.id, requiredString(request.body?.requestId, 'requestId')),
  }))

  server.post<{ Params: CardParams }>('/api/v1/cards/:id/stop', async request => {
    await core.workflow.stop(request.params.id)
    return { ok: true }
  })
}
