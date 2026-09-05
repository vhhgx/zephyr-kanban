import { randomUUID } from 'node:crypto'
import type { MoveCardRequest, Transition } from '../contracts/board.js'
import { validateCardInput, type Card, type CreateCardInput } from '../domain/card.js'
import { DomainError } from '../domain/errors.js'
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

  create(input: CreateCardInput): Card {
    validateCardInput(input)
    const now = this.now()
    return this.repository.transaction(() => {
      if (this.repository.getProject(input.projectId) === null) {
        throw new DomainError('not_found', 'Project not found', { projectId: input.projectId })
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
        position: this.repository.nextCardPosition(input.projectId, columnKey),
        sessionId: null,
        contextSnapshot: null,
        reviewKind: input.reviewKind ?? null,
        sourceCardId: input.sourceCardId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      this.repository.touchProject(input.projectId, now)
      return card
    })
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
      if (this.repository.getColumn(card.projectId, request.toColumnKey) === null) {
        throw new DomainError('validation', 'Target column does not exist', { to: request.toColumnKey })
      }
      assertCanMoveCard(card, request.toColumnKey)
      const now = this.now()
      const moved = this.repository.updateCardColumn(
        card.id,
        request.toColumnKey,
        this.repository.nextCardPosition(card.projectId, request.toColumnKey),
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
      this.repository.touchProject(card.projectId, now)
      return { card: moved, transition, replayed: false }
    })
  }
}
