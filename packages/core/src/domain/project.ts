import { invariant } from './errors.js'

export const PROJECT_STATUSES = ['active', 'paused', 'archived'] as const
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

export interface Project {
  readonly repoId?:string
  readonly id: string
  readonly name: string
  readonly path: string
  readonly knowledgeDirectory: string
  readonly status: ProjectStatus
  readonly revision: number
  /** 开发主分支：工作树基线 / 验收后合并目标；null = 自动探测。 */
  readonly devBranch: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateProjectInput {
  readonly name: string
  readonly path: string
  readonly knowledgeDirectory?: string
}

export function validateProjectInput(input: CreateProjectInput): void {
  invariant(input.name.trim().length > 0, 'validation', 'Project name is required')
  invariant(input.name.trim().length <= 120, 'validation', 'Project name must not exceed 120 characters')
  invariant(input.path.trim().length > 0, 'validation', 'Project path is required')
}
