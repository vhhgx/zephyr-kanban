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
  /** Modules explicitly selected to receive write tasks. */
  modules: string[]
  /** Includes verification-only dependents. Older plans used modules for both. */
  affectedModules?: string[]
  releaseOrder: string[]
}

/** A test reference or a manual procedure maps a business point. Neither
 * implies that the test was actually run or that the point passed. */
export function inventoryMapping(points: readonly { tests: readonly string[]; manual: string }[]) {
  const automated = points.filter(p => p.tests.some(test => test.trim())).length
  const manualOnly = points.filter(p => !p.tests.some(test => test.trim()) && p.manual.trim()).length
  const mapped = automated + manualOnly
  return {
    automated, manualOnly, missing: points.length - mapped,
    percent: points.length ? Math.floor(100 * mapped / points.length) : 0,
  }
}
