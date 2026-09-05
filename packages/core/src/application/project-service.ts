import { isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { BoardSnapshot } from '../contracts/board.js'
import { DEFAULT_COLUMNS } from '../domain/column.js'
import { DomainError, invariant } from '../domain/errors.js'
import { validateProjectInput, type CreateProjectInput, type Project } from '../domain/project.js'
import type { KanbanRepository } from '../storage/repositories.js'

export interface ServiceDependencies {
  readonly id?: () => string
  readonly now?: () => number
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
    const createdAt = this.now()
    const projectId = this.id()
    try {
      return this.repository.transaction(() => {
        const project = this.repository.insertProject({
          id: projectId,
          name: input.name.trim(),
          path: input.path,
          knowledgeDirectory: input.knowledgeDirectory ?? join(input.path, '.kanflow'),
          status: 'active',
          createdAt,
          updatedAt: createdAt,
        })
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
          contextSnapshot: null,
          reviewKind: null,
          sourceCardId: null,
          createdAt,
          updatedAt: createdAt,
        })
        return project
      })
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

  board(projectId: string): BoardSnapshot {
    const board = this.repository.getBoard(projectId)
    if (board === null) throw new DomainError('not_found', 'Project not found', { projectId })
    return board
  }
}
