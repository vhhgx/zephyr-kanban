import { isAbsolute, join, resolve, sep } from 'node:path'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { BoardSnapshot, CardActivity, GlobalBoardSnapshot } from '../contracts/board.js'
import { DEFAULT_COLUMNS } from '../domain/column.js'
import type { Card } from '../domain/card.js'
import { DomainError, invariant } from '../domain/errors.js'
import { isValidRefName } from '../domain/git.js'
import { PROJECT_STATUSES, validateProjectInput, type CreateProjectInput, type Project, type ProjectStatus } from '../domain/project.js'
import { transitionMatrix } from '../domain/state-machine.js'
import { inspectProject } from './verification.js'
import { knowledgeDirectoryFor } from './project-layout.js'
import type { KanbanRepository } from '../storage/repositories.js'

export interface ServiceDependencies {
  readonly id?: () => string
  readonly now?: () => number
  /**
   * 看板 API 的本机基地址（如 http://127.0.0.1:4178）：注入卡片上下文，
   * 让 agent 知道如何回写 checklist 勾选状态。缺省时上下文不携带调用指引。
   */
  readonly apiBaseUrl?: string
}

export class ProjectService {
  private readonly id: () => string
  private readonly now: () => number

  constructor(
    private readonly repository: KanbanRepository,
    dependencies: ServiceDependencies = {},
  ) {
    this.id = dependencies.id ?? randomUUID
    this.now = dependencies.now ?? Date.now
  }

  create(input: CreateProjectInput): Project {
    validateProjectInput(input)
    invariant(isAbsolute(input.path), 'validation', 'Project path must be absolute')
    // 知识目录必须严格位于项目目录内：等于项目根会把整个仓库当知识目录，initialize/memoryWrite 会对其 mkdirSync（审计 AUD-13）。
    if (input.knowledgeDirectory !== undefined) {
      const root = resolve(input.path)
      const knowledge = resolve(input.knowledgeDirectory)
      invariant(
        knowledge !== root && knowledge.startsWith(`${root}${sep}`),
        'validation',
        '知识库目录必须位于项目目录内，且不能等于项目根',
        { knowledgeDirectory: input.knowledgeDirectory },
      )
    }
    const createdAt = this.now()
    const projectId = this.id()
    // 项目文档默认位置就是仓库根的 docs/：不再有"全局文档库/项目文档"二选一。
    // FS 操作刻意留在事务之外：mkdirSync 失败（路径不能写、父路径是普通文件等）只意味着"这次不挂文档根"，
    // 绝不能因此回滚掉已经建好的项目 —— 事务里做 FS 还会让 SQLite 写锁的持有时间被磁盘 IO 拉长。
    // 只有项目目录已存在时才挂载：对不存在的路径 recursive mkdir 会把整条路径凭空造出来
    // （误输入的 /workspace/nope 会在根下建出目录树），那不是在"登记项目文档"，是在污染宿主文件系统。
    const docsRoot = join(input.path, 'docs')
    let docsRootReady = false
    try {
      if (statSync(input.path).isDirectory()) {
        mkdirSync(docsRoot, { recursive: true })
        docsRootReady = true
      }
    } catch {
      // 路径不存在、不是目录或建不出来：这次不挂文档根，绝不能因此让建项目失败。
    }
    try {
      const created = this.repository.transaction(() => {
        const project = this.repository.insertProject({
          id: projectId,
          name: input.name.trim(),
          path: input.path,
          knowledgeDirectory: input.knowledgeDirectory ?? knowledgeDirectoryFor(input.path),
          status: 'active',
          createdAt,
          updatedAt: createdAt,
        })
        if (docsRootReady) {
          this.repository.insertDocumentRoot({
            id: this.id(),
            projectId,
            label: '项目文档',
            path: docsRoot,
            createdAt,
          })
        }
        for (const column of DEFAULT_COLUMNS) {
          this.repository.insertColumn(projectId, this.id(), column)
        }
        this.repository.insertCard({
          id: this.id(),
          projectId,
          type: 'project',
          title: project.name,
          body: project.path,
          acceptanceCriteria: '',
          columnKey: 'project',
          position: 1024,
          sessionId: null,
          sessionAdapterType: null,
          contextSnapshot: null,
          reviewKind: null,
          sourceCardId: null,
          parentCardId: null,
          priority: 'none',
          tags: ['项目卡', project.name],
          dueAt: null,
          createdAt,
          updatedAt: createdAt,
        })
        return project
      })
      // 注册时只读扫描，显式重新评估时再导出团队共享文件。未初始化的目录延迟至第一次执行。
      if (docsRootReady && ['.git', 'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml'].some(name => existsSync(join(created.path, name)))) {
        try {
          this.repository.setSetting('profile:' + created.id, JSON.stringify(inspectProject(created.path)))
        } catch { /* 画像不可用不影响登记 */ }
      }
      return created
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        throw new DomainError('conflict', 'A project with this path already exists', { path: input.path })
      }
      throw error
    }
  }

  list(): readonly Project[] {
    return this.repository.listProjects()
  }

  setStatus(projectId: string, status: ProjectStatus): Project {
    invariant(PROJECT_STATUSES.includes(status), 'validation', 'Project status is invalid', { status })
    if (this.repository.getProject(projectId) === null) {
      throw new DomainError('not_found', 'Project not found', { projectId })
    }
    return this.repository.updateProjectStatus(projectId, status, this.now())
  }

  /** 设置开发主分支：空值表示回退自动探测（origin/HEAD → main → master）。 */
  setDevBranch(projectId: string, devBranch: string | null): Project {
    if (this.repository.getProject(projectId) === null) {
      throw new DomainError('not_found', 'Project not found', { projectId })
    }
    const value = devBranch?.trim() ?? ''
    // 与 GitService.assertValidBranch 用同一判据：该值会作为 argv 交给 git 的
    // merge / merge-tree / branch 命令，`..`、结尾 `/` 与 `-` 开头都必须挡住。
    invariant(value === '' || isValidRefName(value), 'validation', '开发主分支名不合法', { devBranch })
    return this.repository.updateProjectDevBranch(projectId, value === '' ? null : value, this.now())
  }

  board(projectId: string): BoardSnapshot {
    const board = this.repository.getBoard(projectId)
    if (board === null) throw new DomainError('not_found', 'Project not found', { projectId })
    return board
  }

  globalBoard(): GlobalBoardSnapshot {
    const projects = this.repository.listProjects()
    const cards = this.repository.listGlobalCards()
    return {
      projects,
      pendingAnswers: this.repository.listPendingAnswers(),
      pendingPlans: this.repository.listPendingPlans(),
      columns: DEFAULT_COLUMNS.filter(column => column.key !== 'archive').map(column => ({
        id: `global:${column.key}`,
        projectId: 'global',
        key: column.key,
        name: column.name,
        position: column.position,
        hasTrigger: column.triggerAction !== null,
        triggerAction: column.triggerAction,
      })),
      cards,
      allowedTransitions: transitionMatrix(),
      cardActivity: this.cardActivity(cards.flatMap(card => [card, ...card.reviewFix?.members ?? []])),
      revision: projects.reduce((sum, project) => sum + project.revision, Number(this.repository.getSetting('board:revision') ?? 0)),
    }
  }

  private cardActivity(cards: readonly Card[]): Readonly<Record<string, CardActivity>> {
    const projectByCard = new Map(cards.map(card => [card.id, card.projectId]))
    const running = new Set(this.repository.listOpenExecutions().map(execution => execution.cardId))
    const latestExecutions = this.repository.listLatestExecutions()
    const failed = new Set(
      latestExecutions
        .filter(execution => execution.status === 'failed')
        .map(execution => execution.cardId),
    )
    const interrupted = new Set(
      latestExecutions
        .filter(execution => execution.status === 'interrupted')
        .map(execution => execution.cardId),
    )
    // 排队序号按项目内 pending trigger 的创建顺序编号（1 起）。
    const queuePosition = new Map<string, number>()
    const perProject = new Map<string, number>()
    for (const trigger of this.repository.listPendingTriggers()) {
      const projectId = projectByCard.get(trigger.cardId)
      if (projectId == null) continue
      const next = (perProject.get(projectId) ?? 0) + 1
      perProject.set(projectId, next)
      queuePosition.set(trigger.cardId, next)
    }
    const activity: Record<string, CardActivity> = {}
    for (const cardId of new Set([...running, ...queuePosition.keys(), ...failed, ...interrupted])) {
      activity[cardId] = {
        running: running.has(cardId),
        queued: queuePosition.has(cardId),
        queuePosition: queuePosition.get(cardId) ?? null,
        failed: failed.has(cardId),
        ...(interrupted.has(cardId) ? { interrupted: true } : {}),
      }
    }
    return activity
  }
}
