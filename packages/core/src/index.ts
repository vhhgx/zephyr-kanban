import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
export * from './application/card-service.js'
export * from './application/auth-service.js'
export * from './application/auth-middleware.js'
export * from './application/comment-service.js'
export * from './application/document-review-service.js'
export * from './application/execution-output-service.js'
export * from './application/git-service.js'
export * from './application/knowledge-service.js'
export * from './application/project-layout.js'
export * from './application/project-migration.js'
export * from './application/project-service.js'
export * from './application/settings-service.js'
export * from './application/workflow-engine.js'
export * from './application/requirement-session-service.js'
export * from './contracts/board.js'
export * from './domain/card.js'
export * from './domain/agent.js'
export type { AgentAdapter, AgentAdapterType, AgentContext, AgentEvent, AgentEventHandler, AgentResult, AgentRunOptions, AgentSessionHandle, AgentTask } from './domain/agent.js'
export * from './domain/auth.js'
export * from './domain/column.js'
export * from './domain/errors.js'
export * from './domain/document.js'
export * from './domain/execution.js'
export * from './domain/git.js'
export * from './domain/knowledge.js'
export * from './domain/project.js'
export * from './domain/state-machine.js'
export * from './domain/requirement-session.js'
export * from './domain/version.js'
export * from './storage/database.js'
export * from './storage/repositories.js'

import { CardService } from './application/card-service.js'
import { AuthService, type AuthDependencies } from './application/auth-service.js'
import { AuthMiddleware } from './application/auth-middleware.js'
import { CommentService } from './application/comment-service.js'
import { DocumentReviewService } from './application/document-review-service.js'
import { GitService } from './application/git-service.js'
import { KnowledgeService } from './application/knowledge-service.js'
import { migrateProjectLayout } from './application/project-migration.js'
import { ProjectService, type ServiceDependencies } from './application/project-service.js'
import { SettingsService } from './application/settings-service.js'
import { ExecutionOutputService } from './application/execution-output-service.js'
import { RequirementSessionService } from './application/requirement-session-service.js'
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
  readonly documents: DocumentReviewService
  readonly auth: AuthService
  readonly authMiddleware: AuthMiddleware
  readonly settings: SettingsService
  readonly executionOutput: ExecutionOutputService
  readonly workflow: WorkflowEngine
  readonly requirementSessions: RequirementSessionService
  readonly close: () => void
}

export interface CreateKanbanCoreDependencies extends ServiceDependencies, AuthDependencies, WorkflowDependencies {}

export function createKanbanCore(filename: string, dependencies: CreateKanbanCoreDependencies = {}): KanbanCore {
  const database = openDatabase(filename)
  const repository = new SqliteKanbanRepository(database)
  const cards = new CardService(repository, dependencies)
  const comments = new CommentService(repository, dependencies)
  const knowledge = new KnowledgeService(repository, cards, dependencies)
  const documents = new DocumentReviewService(repository, cards, comments, dependencies)
  const auth = new AuthService(repository, dependencies)
  const requirementSessions = new RequirementSessionService(repository, dependencies.now ?? Date.now, (dependencies.id ?? randomUUID) as () => string)
  // 执行输出落盘目录与数据库同级的 outputs/（:memory: 等无目录场景退到系统临时目录）。
  const outputDirectory = filename === ':memory:' || filename === ''
    ? join(tmpdir(), 'zephyr-kanban-outputs')
    : join(dirname(resolve(filename)), 'outputs')
  const executionOutput = new ExecutionOutputService(outputDirectory)
  // 老项目的一次性目录迁移：幂等、失败只记录不阻断启动。
  const report = migrateProjectLayout(repository, new GitService(), dependencies.now ?? Date.now)
  for (const entry of report.skipped) console.warn(`[zephyr-kanban] 目录迁移跳过 ${entry}`)
  return {
    database,
    repository,
    projects: new ProjectService(repository, dependencies),
    cards,
    comments,
    knowledge,
    documents,
    auth,
    authMiddleware: new AuthMiddleware(auth),
    settings: new SettingsService(repository),
    executionOutput,
    workflow: new WorkflowEngine(repository, cards, comments, knowledge, documents, { ...dependencies, executionOutput }),
    requirementSessions,
    close: () => database.close(),
  }
}
