import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DomainError,
  PROJECT_REVIEW_SCOPES,
  PROJECT_STATUSES,
  type KanbanCore,
  type ProjectReviewScope,
  type ProjectStatus,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

interface ProjectParams {
  id: string
}

interface CreateProjectBody {
  name?: unknown
  path?: unknown
}

function reviewScope(value: unknown): readonly ProjectReviewScope[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0
    || !value.every(scope => typeof scope === 'string' && PROJECT_REVIEW_SCOPES.includes(scope as ProjectReviewScope))) {
    throw new DomainError('validation', 'Project review scope is invalid')
  }
  return value as ProjectReviewScope[]
}

export function registerProjectRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get('/api/v1/board', async () => core.projects.globalBoard())

  server.get('/api/v1/projects', async () => ({ projects: core.projects.list() }))

  server.get<{ Params: ProjectParams }>('/api/v1/projects/:id/board', async request => (
    core.projects.board(request.params.id)
  ))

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

  server.post<{ Params: ProjectParams; Body: { requestId?: unknown; adapterType?: unknown; permissionMode?: unknown; reviewScope?: unknown } }>('/api/v1/projects/:id/review', async request => {
    const scope = reviewScope(request.body?.reviewScope)
    return { trigger: core.workflow.reviewProject(
      request.params.id,
      typeof request.body?.requestId === 'string' ? request.body.requestId : undefined,
      {
        ...(typeof request.body?.adapterType === 'string' ? { adapterType: request.body.adapterType } : {}),
        ...(typeof request.body?.permissionMode === 'string' ? { permissionMode: request.body.permissionMode } : {}),
        ...(scope === undefined ? {} : { reviewScope: scope }),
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
}
