import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { DomainError, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

interface ProjectParams {
  id: string
}

interface CreateProjectBody {
  name?: unknown
  path?: unknown
}

export function registerProjectRoutes(server: FastifyInstance, core: KanbanCore): void {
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
    core.workflow.reviewProject(project.id)
    return reply.status(201).send({ project })
  })

  server.post<{ Params: ProjectParams; Body: { requestId?: unknown } }>('/api/v1/projects/:id/review', async request => ({
    trigger: core.workflow.reviewProject(
      request.params.id,
      typeof request.body?.requestId === 'string' ? request.body.requestId : undefined,
    ),
  }))
}
