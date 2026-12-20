import { cancelIntegrations } from './application/integration.js'
import { SystemService } from './application/system-service.js'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
export * from './application/collaboration-config.js'
export * from './application/collaboration-store.js'
export * from './application/collaboration-engine.js'
export * from './application/verification.js'
export * from './application/card-service.js'
export * from './application/auth-service.js'
export * from './application/auth-middleware.js'
export * from './application/comment-service.js'
export * from './application/document-review-service.js'
export * from './application/environment-probe.js'
export * from './application/execution-output-service.js'
export * from './application/git-service.js'
export * from './application/git/manager.js'
export * from './application/git/overview.js'
export { installArgs } from './application/verification-policy.js'
export type { DeliveryPlan, MergeChoice, AcceptanceTrial, TrialReceipt } from './application/git/delivery.js'
export * from './application/knowledge-service.js'
export * from './application/project-layout.js'
export * from './application/project-migration.js'
export * from './application/project-service.js'
export * from './application/settings-service.js'
export * from './application/workflow-engine.js'
export * from './application/requirement-session-service.js'
export * from './application/routing-service.js'
export * from './application/orchestration-service.js'
export * from './application/path-scope.js'
export * from './contracts/board.js'
export * from './contracts/launcher.js'
export * from './contracts/trial.js'
export { localEditsFingerprint } from './application/acceptance-trial.js'
export * from './domain/card.js'
export * from './domain/memo.js'
export * from './application/memo-service.js'
export * from './domain/agent.js'
export * from './domain/auth.js'
export * from './domain/column.js'
export * from './domain/errors.js'
export * from './domain/document.js'
export * from './domain/execution.js'
export * from './domain/git.js'
export * from './domain/git-manager.js'
export * from './domain/knowledge.js'
export * from './domain/project.js'
export * from './domain/system.js'
export * from './domain/state-machine.js'
export * from './domain/requirement-session.js'
export * from './domain/routing.js'
export * from './domain/orchestration.js'
export * from './domain/version.js'
export * from './storage/database.js'
export * from './storage/repositories.js'

import { CardService } from './application/card-service.js'
import { MemoService } from './application/memo-service.js'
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
import { RoutingService } from './application/routing-service.js'
import { OrchestrationService } from './application/orchestration-service.js'
import { openDatabase, type KanbanDatabase } from './storage/database.js'
import { SqliteKanbanRepository } from './storage/repositories.js'

export interface KanbanCore {
  readonly system:SystemService
  readonly database: KanbanDatabase
  readonly repository: SqliteKanbanRepository
  readonly projects: ProjectService
  readonly cards: CardService
  readonly memos: MemoService
  readonly comments: CommentService
  readonly knowledge: KnowledgeService
  readonly documents: DocumentReviewService
  readonly auth: AuthService
  readonly authMiddleware: AuthMiddleware
  readonly settings: SettingsService
  readonly executionOutput: ExecutionOutputService
  readonly workflow: WorkflowEngine
  readonly requirementSessions: RequirementSessionService
  /** 路由服务：用途/难度档解析与决策日志（已注入 workflow）。 */
  readonly routing: RoutingService
  /** 编排服务：计划解析与运行组状态。 */
  readonly orchestration: OrchestrationService
  readonly close: () => void
}

export interface CreateKanbanCoreDependencies extends ServiceDependencies, AuthDependencies, WorkflowDependencies {}

export function createKanbanCore(filename: string, dependencies: CreateKanbanCoreDependencies = {}): KanbanCore {
  const database = openDatabase(filename)
  const repository = new SqliteKanbanRepository(database)
  const now = dependencies.now ?? Date.now
  const newId = (dependencies.id ?? randomUUID) as () => string
  const cards = new CardService(repository, dependencies)
  const comments = new CommentService(repository, dependencies)
  const knowledge = new KnowledgeService(repository, cards, dependencies)
  const documents = new DocumentReviewService(repository, cards, comments, dependencies)
  const auth = new AuthService(repository, dependencies)
  const requirementSessions = new RequirementSessionService(repository, now, newId)
  // 执行输出落盘目录与数据库同级的 outputs/（:memory: 等无目录场景退到系统临时目录）。
  const outputDirectory = filename === ':memory:' || filename === ''
    ? join(tmpdir(), 'zephyr-kanban-outputs')
    : join(dirname(resolve(filename)), 'outputs')
  const executionOutput = new ExecutionOutputService(outputDirectory)
  // 老项目的一次性目录迁移：幂等、失败只记录不阻断启动。
  const report = migrateProjectLayout(repository, new GitService(), now)
  for (const entry of report.skipped) console.warn(`[zephyr-kanban] 目录迁移跳过 ${entry}`)
  // 路由服务必须先于 workflow 的首次执行注入，否则 pending_route 不会被消费。
  const routing = new RoutingService(repository, now, newId)
  const workflow = new WorkflowEngine(repository, cards, comments, knowledge, documents, database, filename === ':memory:' ? null : dirname(resolve(filename)), { ...dependencies, executionOutput })
  workflow.attachRoutingService(routing)
  // 编排服务需要引擎作为执行器（launchWorker）——双向引用用 setter 断开构造环。
  // 权限档清单用 getter 惰性读取：适配器是后续 registerAdapter 注册的，构造期还拿不到。
  const orchestration = new OrchestrationService(
    repository,
    now,
    newId,
    workflow,
    routing,
    () => Object.fromEntries(
      workflow.adapterConfigurations().map(item => [item.type, item.permissionModes]),
    ),
  )
  workflow.attachOrchestrationService(orchestration)
  const system = new SystemService(()=>core,dirname(outputDirectory))
  const core:KanbanCore = {
    system,
    database,
    repository,
    projects: new ProjectService(repository, dependencies),
    memos: new MemoService(database, cards, now, newId),
    cards,
    comments,
    knowledge,
    documents,
    auth,
    authMiddleware: new AuthMiddleware(auth),
    settings: new SettingsService(repository),
    executionOutput,
    workflow,
    requirementSessions,
    routing,
    orchestration,
    close: () => { cancelIntegrations(core); workflow.collaboration.close(); database.close() },
  }
  workflow.systemHooks = system
  return core
}
