import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import {
  assertGitIdle,
  ATTACHMENTS_SUBDIR,
  attachmentsDirectoryFor,
  DomainError,
  GitService,
  gitTrees,
  PROJECT_REVIEW_SCOPES,
  PROJECT_STATUSES,
  ZEPHYR_DIR,
  type GitInfo,
  type KanbanCore,
  type ProjectReviewScope,
  type ProjectStatus,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { gitTarget, registerGitRoutes } from './git.js'
import { assertPermissionModeAllowed } from '../permissions.js'
import { decodeImageUpload } from './session-images.js'

interface ProjectParams {
  id: string
}

interface CreateProjectBody {
  name?: unknown
  path?: unknown
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new DomainError('validation', `${field} is required`)
  return value.trim()
}

function reviewScope(value: unknown): readonly ProjectReviewScope[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0
    || !value.every(scope => typeof scope === 'string' && PROJECT_REVIEW_SCOPES.includes(scope as ProjectReviewScope))) {
    throw new DomainError('validation', 'Project review scope is invalid')
  }
  return value as ProjectReviewScope[]
}


/** 多模型审查：2~3 个去重后的 adapter，仲裁模型可缺省（默认第一个成功的）。 */
function reviewAdapters(types: unknown, arbiter: unknown): { adapterTypes?: readonly string[]; arbiterAdapter?: string } {
  if (types === undefined) return {}
  if (!Array.isArray(types) || types.length < 2 || types.length > 3
    || !types.every(item => typeof item === 'string' && item.trim() !== '')) {
    throw new DomainError('validation', 'adapterTypes must contain 2 to 3 adapter type names')
  }
  const unique = [...new Set(types.map(item => (item as string).trim()))]
  if (unique.length !== types.length) throw new DomainError('validation', 'adapterTypes must not contain duplicates')
  if (arbiter !== undefined && (typeof arbiter !== 'string' || !unique.includes(arbiter.trim()))) {
    throw new DomainError('validation', 'arbiterAdapter must be one of adapterTypes')
  }
  return {
    adapterTypes: unique,
    ...(typeof arbiter === 'string' ? { arbiterAdapter: arbiter.trim() } : {}),
  }
}

export function registerProjectRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/board', async () => ({ ...core.projects.globalBoard(), recentMemos: core.memos.recent() }))

  server.get('/api/v1/projects', async () => ({ projects: core.projects.list() }))

  // git 探测结果是启动期的环境事实，做 30s 内存缓存避免看板轮询反复 spawn git。
  const git = new GitService()
  const gitInfoCache = new Map<string, { at: number; info: GitInfo }>()
  registerGitRoutes(server, core, path => gitInfoCache.delete(path))
  server.get<{ Params: ProjectParams; Querystring: { repoId?: string; cardId?: string } }>('/api/v1/projects/:id/git-info', async request => {
    const project = gitTarget(core, request.params.id, request.query.repoId)
    const card = request.query.cardId ? core.repository.getCard(request.query.cardId) : null
    const cached = gitInfoCache.get(project.path)
    // 启动弹窗需要此刻检出的分支，不能使用上次探测或其他卡片的结果。
    if (!card && cached && cached.info.devBranch === project.devBranch && Date.now() - cached.at < 30_000) return cached.info
    const isRepo = git.isRepo(project.path)
    const currentBranch = isRepo ? git.currentBranch(project.path) : null
    const unborn = currentBranch && !git.branchExists(project.path, currentBranch)
    const info: GitInfo = {
      isRepo,
      currentBranch,
      ...(unborn ? { unborn: true } : {}),
      // 项目设定了开发主分支时优先，否则回退自动探测。
      defaultBase: isRepo && !unborn ? project.devBranch ?? git.defaultBase(project.path) : null,
      devBranch: project.devBranch,
    }
    gitInfoCache.set(project.path, { at: Date.now(), info })
    // 淘汰已不存在项目的条目并限制总量，避免长期运行后缓存只增不减。
    if (gitInfoCache.size > 64) {
      const live = new Set(core.projects.list().flatMap(item => [item.path, ...item.moduleOptions?.map(m => m.path) ?? []]))
      for (const key of gitInfoCache.keys()) if (!live.has(key)) gitInfoCache.delete(key)
      while (gitInfoCache.size > 64) {
        const oldest = [...gitInfoCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]?.[0]
        if (oldest === undefined) break
        gitInfoCache.delete(oldest)
      }
    }
    if (card && card.projectId === request.params.id && core.system.plan(card)) return { ...info, systemPlan: true }
    return info
  })

  server.get<{ Params: ProjectParams }>('/api/v1/projects/:id/board', async request => (
    core.projects.board(request.params.id)
  ))

  // 分支清单与新建：项目 Git 面板使用；新建分支不切换当前工作区。
  server.get<{ Params: ProjectParams }>('/api/v1/projects/:id/git-branches', async request => {
    const project = core.repository.getProject(request.params.id)
    if (project === null) throw new DomainError('not_found', 'Project not found', { projectId: request.params.id })
    if (!git.isRepo(project.path)) return { branches: [], devBranch: project.devBranch }
    return { branches: git.listBranches(project.path), devBranch: project.devBranch }
  })

  server.post<{ Params: ProjectParams; Body: { name?: unknown; base?: unknown } }>('/api/v1/projects/:id/git-branches', async (request, reply) => {
    const project = core.repository.getProject(request.params.id)
    if (project === null) throw new DomainError('not_found', 'Project not found', { projectId: request.params.id })
    const name = requiredText(request.body?.name, 'name')
    git.createBranch(project.path, name, typeof request.body?.base === 'string' ? request.body.base : undefined)
    return reply.status(201).send({ branches: git.listBranches(project.path) })
  })

  server.put<{ Params: ProjectParams; Body: { devBranch?: unknown } }>('/api/v1/projects/:id/dev-branch', async request => {
    const value = request.body?.devBranch
    if (value !== null && typeof value !== 'string') throw new DomainError('validation', 'devBranch must be a string or null')
    const existing = core.repository.getProject(request.params.id)
    if (existing) assertGitIdle(existing.path)
    const project = core.projects.setDevBranch(request.params.id, typeof value === 'string' ? value : null)
    gitInfoCache.delete(project.path)
    if (project.devBranch !== null && !git.branchExists(project.path, project.devBranch)) {
      // 允许设置尚不存在的分支名（如尚未创建的 release 分支），但提示调用方。
      return { project, warning: `本地不存在分支 ${project.devBranch}` }
    }
    return { project }
  })

  // 已开启的工作树清单：供卡片「使用现有工作树」入口复用（按分支去重）。
  server.get<{ Params: ProjectParams; Querystring: { cardId?: string } }>('/api/v1/projects/:id/worktrees', async request => {
    const { cardId } = request.query
    const card = cardId === undefined ? null : core.repository.getCard(cardId)
    if (cardId !== undefined && card?.projectId !== request.params.id) throw new DomainError('not_found', '找不到项目卡片')
    const project = card ? core.repository.projectForCard(card) : gitTarget(core, request.params.id)
    const trees = git.isRepo(project.path) ? await gitTrees(project.path) : []
    const cards = core.repository.listProjectGitCards(project.id).filter(c => core.repository.projectForCard(c)?.path === project.path)
    const byBranch = new Map(cards.map(c => [c.gitBranch!, c]))
    const worktrees = []
    for (const tree of trees) {
      if (!tree.managed || !tree.branch) continue
      const card = byBranch.get(tree.branch)
      worktrees.push({
        cardId: card?.id ?? null, cardTitle: card?.title ?? '项目工作树',
        branch: tree.branch, worktreePath: tree.path, available: !tree.locked && tree.dirty !== null,
      })
      byBranch.delete(tree.branch)
    }
    for (const [branch, card] of byBranch) {
      worktrees.push({
        cardId: card.id, cardTitle: card.title, branch, worktreePath: card.worktreePath,
        available: card.worktreePath !== null && git.worktreeExists(card.worktreePath),
      })
    }
    return { worktrees }
  })

  // 项目 Diff 查看：支持 working（未提交改动）与 branch（相对开发主分支），传 file 时返回单文件 unified patch。
  server.get<{
    Params: ProjectParams
    Querystring: { scope?: string; base?: string; file?: string; repoId?: string }
  }>('/api/v1/projects/:id/git-diff', async request => {
    const project = gitTarget(core, request.params.id, request.query.repoId)
    const scope = request.query.scope === 'branch' ? 'branch' : 'working'
    const base = request.query.base?.trim() || project.devBranch || null
    const file = request.query.file?.trim()
    if (file) {
      return { file: git.diffFile(project.path, file, { scope, base }) }
    }
    return {
      cwd: project.path,
      summary: git.diffSummary(project.path, { scope, base }),
    }
  })

  server.post<{ Body: CreateProjectBody }>('/api/v1/projects', async (request, reply) => {
    const name = typeof request.body?.name === 'string' ? request.body.name : ''
    const suppliedPath = typeof request.body?.path === 'string' ? request.body.path : ''
    if (suppliedPath.trim().length === 0) throw new DomainError('validation', 'Project path is required')
    const projectPath = resolve(suppliedPath)
    try {
      if (!statSync(projectPath).isDirectory()) throw new Error('not-directory')
    } catch {
      throw new DomainError('validation', 'Project path must be an existing directory', { path: projectPath })
    }
    const project = core.projects.create({ name, path: projectPath })
    core.knowledge.initialize(project.id)
    return reply.status(201).send({ project })
  })

  server.post<{ Params: ProjectParams; Body: { requestId?: unknown; adapterType?: unknown; adapterTypes?: unknown; arbiterAdapter?: unknown; permissionMode?: unknown; reviewScope?: unknown; customReviewInstruction?: unknown } }>('/api/v1/projects/:id/review', async request => {
    assertPermissionModeAllowed(request, request.body?.permissionMode, request.body?.adapterType)
    if (Array.isArray(request.body?.adapterTypes)) {
      for (const adapter of request.body.adapterTypes) {
        assertPermissionModeAllowed(request, request.body?.permissionMode, adapter)
      }
    }
    if (request.body?.arbiterAdapter !== undefined) {
      assertPermissionModeAllowed(request, request.body?.permissionMode, request.body.arbiterAdapter)
    }
    const scope = reviewScope(request.body?.reviewScope)
    const customReviewInstruction = typeof request.body?.customReviewInstruction === 'string'
      ? request.body.customReviewInstruction.trim().slice(0, 16_000)
      : ''
    return { trigger: core.workflow.reviewProject(
      request.params.id,
      typeof request.body?.requestId === 'string' ? request.body.requestId : undefined,
      {
        ...(typeof request.body?.adapterType === 'string' ? { adapterType: request.body.adapterType } : {}),
        ...(typeof request.body?.permissionMode === 'string' ? { permissionMode: request.body.permissionMode } : {}),
        ...(scope === undefined ? {} : { reviewScope: scope }),
        ...(customReviewInstruction !== '' ? { customReviewInstruction } : {}),
        ...reviewAdapters(request.body?.adapterTypes, request.body?.arbiterAdapter),
      },
    ) }
  })

  server.post<{ Params: ProjectParams; Body: { status?: unknown } }>('/api/v1/projects/:id/status', async request => {
    const status = request.body?.status
    if (typeof status !== 'string' || !PROJECT_STATUSES.includes(status as ProjectStatus)) {
      throw new DomainError('validation', 'Project status is invalid', { status })
    }
    return { project: core.projects.setStatus(request.params.id, status as ProjectStatus) }
  })

  server.post<{ Params: ProjectParams; Body: { requestId?: unknown; version?: unknown } }>('/api/v1/projects/:id/release', async request => {
    const requestId = typeof request.body?.requestId === 'string' && request.body.requestId.trim() !== ''
      ? request.body.requestId
      : crypto.randomUUID()
    return { cards: core.workflow.releaseProject(request.params.id, requestId, typeof request.body?.version === 'string' ? request.body.version : undefined) }
  })

  const EXT_IMAGE_MIME: Readonly<Record<string, string>> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  }
  const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/

  function ensureAttachmentsIgnored(projectPath: string): void {
    const gitignorePath = join(projectPath, '.gitignore')
    if (!existsSync(join(projectPath, '.git')) && !existsSync(gitignorePath)) return
    const entry = `${ZEPHYR_DIR}/${ATTACHMENTS_SUBDIR}/`
    const covering = new Set([entry, `${ZEPHYR_DIR}/${ATTACHMENTS_SUBDIR}`, ZEPHYR_DIR, `${ZEPHYR_DIR}/`])
    try {
      const existing = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : ''
      const lines = existing.split(/\r?\n/).map(line => line.trim())
      if (lines.some(line => covering.has(line))) return
      const prefix = existing === '' || existing.endsWith('\n') ? '' : '\n'
      writeFileSync(gitignorePath, `${existing}${prefix}${entry}\n`, 'utf8')
    } catch {
      // 忽略 .gitignore 写入失败，不阻断图片上传。
    }
  }

  server.post<{ Params: ProjectParams; Body: { filename?: unknown; mimeType?: unknown; dataBase64?: unknown } }>(
    '/api/v1/projects/:id/attachments',
    async (request, reply) => {
      const project = core.repository.getProject(request.params.id)
      if (project === null) throw new DomainError('not_found', 'Project not found', { projectId: request.params.id })
      const { mimeType, ext, buffer, rawName } = decodeImageUpload(request.body)
      const stem = rawName
        .replace(/\.[^.]+$/, '')
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'image'
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const storedName = `${stamp}-${stem}-${randomBytes(3).toString('hex')}${ext}`
      const dir = attachmentsDirectoryFor(project.path)
      mkdirSync(dir, { recursive: true })
      ensureAttachmentsIgnored(project.path)
      const fullPath = resolve(dir, storedName)
      writeFileSync(fullPath, buffer)
      return reply.status(201).send({
        attachment: {
          filename: storedName,
          originalName: rawName || storedName,
          mimeType,
          size: buffer.length,
          path: fullPath,
          relativePath: `${ZEPHYR_DIR}/${ATTACHMENTS_SUBDIR}/${storedName}`,
          url: `/api/v1/projects/${encodeURIComponent(project.id)}/attachments/${encodeURIComponent(storedName)}`,
        },
      })
    },
  )

  server.get<{ Params: ProjectParams & { filename: string } }>(
    '/api/v1/projects/:id/attachments/:filename',
    async (request, reply) => {
      const project = core.repository.getProject(request.params.id)
      if (project === null) throw new DomainError('not_found', 'Project not found', { projectId: request.params.id })
      const filename = request.params.filename
      if (!SAFE_FILENAME_RE.test(filename) || filename.includes('..')) {
        throw new DomainError('validation', 'Invalid attachment filename')
      }
      const dir = resolve(attachmentsDirectoryFor(project.path))
      const fullPath = resolve(dir, filename)
      if (!fullPath.startsWith(dir) || !existsSync(fullPath)) {
        throw new DomainError('not_found', 'Attachment not found', { filename })
      }
      const contentType = EXT_IMAGE_MIME[extname(filename).toLowerCase()] ?? 'application/octet-stream'
      return reply
        .header('content-type', contentType)
        .header('cache-control', 'private, max-age=3600')
        .send(readFileSync(fullPath))
    },
  )
}
