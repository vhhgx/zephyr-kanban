export const MODULE_ROLES = [
  'frontend',
  'fullstack',
  'mobile',
  'miniprogram',
  'shared-lib',
  'mf-host',
  'mf-remote',
  'backend',
  'service',
  'gateway',
  'bff',
  'docs',
] as const

export interface SystemRepo {
  id: string
  projectId: string
  name: string
  path: string
  devBranch: string | null
  isPrimary: boolean
  pool?: { poolSize: number; maxSize: number; worktree: 'auto' | 'off' | 'confirm' }
}
export interface SystemModule {
  id: string
  projectId: string
  repoId: string
  name: string
  path: string
  subPath: string
  devBranch: string | null
  role: (typeof MODULE_ROLES)[number]
  owners: string[]
  adapter?: string
  model?: string
}
export interface SystemState {
  modules: SystemModule[]
  repos: SystemRepo[]
  directory: string
  location: string
  roles: readonly string[]
  plans: SystemPlan[]
}
export interface SystemPlan {
  featureId: string
  cardIds: string[]
  modules: string[]
  releaseOrder: string[]
}
