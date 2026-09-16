import { randomUUID } from 'node:crypto'
import { DomainError, invariant } from '../domain/errors.js'
import type { Comment } from '../domain/execution.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { ServiceDependencies } from './project-service.js'

export class CommentService {
  private readonly id: () => string
  private readonly now: () => number

  constructor(private readonly repository: KanbanRepository, dependencies: ServiceDependencies = {}) {
    this.id = dependencies.id ?? randomUUID
    this.now = dependencies.now ?? Date.now
  }

  add(cardId: string, body: string, author = 'human'): Comment {
    if (this.repository.getCard(cardId) === null) throw new DomainError('not_found', 'Card not found', { cardId })
    invariant(body.trim().length > 0, 'validation', 'Comment body is required')
    invariant(body.length <= 262_144, 'validation', 'Comment body must not exceed 262144 characters')
    invariant(author.trim().length > 0 && author.length <= 120, 'validation', 'Comment author is invalid')
    return this.repository.insertComment({
      id: this.id(),
      cardId,
      body: body.trim(),
      author: author.trim(),
      createdAt: this.now(),
    })
  }

  list(cardId: string): readonly Comment[] {
    if (this.repository.getCard(cardId) === null) throw new DomainError('not_found', 'Card not found', { cardId })
    return this.repository.listComments(cardId)
  }
}
