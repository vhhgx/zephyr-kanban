export * from './application/card-service.js'
export * from './application/auth-service.js'
export * from './application/auth-middleware.js'
export * from './application/comment-service.js'
export * from './application/knowledge-service.js'
export * from './application/project-service.js'
export * from './application/workflow-engine.js'
export * from './contracts/board.js'
export * from './domain/card.js'
export * from './domain/agent.js'
export * from './domain/auth.js'
export * from './domain/column.js'
export * from './domain/errors.js'
export * from './domain/execution.js'
export * from './domain/knowledge.js'
export * from './domain/project.js'
export * from './domain/state-machine.js'
export * from './storage/database.js'
export * from './storage/repositories.js'

import { CardService } from './application/card-service.js'
import { AuthService, type AuthDependencies } from './application/auth-service.js'
import { AuthMiddleware } from './application/auth-middleware.js'
import { CommentService } from './application/comment-service.js'
import { KnowledgeService } from './application/knowledge-service.js'
import { ProjectService, type ServiceDependencies } from './application/project-service.js'
import { WorkflowEngine, type WorkflowDependencies } from './application/workflow-engine.js'
import { openDatabase, type KanbanDatabase } from './storage/database.js'
import { SqliteKanbanRepository } from './storage/repositories.js'

export interface KanbanCore {
  readonly database: KanbanDatabase
  readonly repository: SqliteKanbanRepository
  readonly projects: ProjectService
  readonly cards: CardService
  readonly comments: CommentService
  readonly knowledge: KnowledgeService
  readonly auth: AuthService
  readonly authMiddleware: AuthMiddleware
  readonly workflow: WorkflowEngine
  readonly close: () => void
}

export interface CreateKanbanCoreDependencies extends ServiceDependencies, AuthDependencies, WorkflowDependencies {}

export function createKanbanCore(filename: string, dependencies: CreateKanbanCoreDependencies = {}): KanbanCore {
  const database = openDatabase(filename)
  const repository = new SqliteKanbanRepository(database)
  const cards = new CardService(repository, dependencies)
  const comments = new CommentService(repository, dependencies)
  const knowledge = new KnowledgeService(repository, cards, dependencies)
  const auth = new AuthService(repository, dependencies)
  return {
    database,
    repository,
    projects: new ProjectService(repository, dependencies),
    cards,
    comments,
    knowledge,
    auth,
    authMiddleware: new AuthMiddleware(auth),
    workflow: new WorkflowEngine(repository, cards, comments, knowledge, dependencies),
    close: () => database.close(),
  }
}
