import type { IntegrationSelection } from '../domain/git-manager.js'

export interface LaunchWorkspace {
  id: string
  kind: 'primary' | 'worktree' | 'preview'
  path: string
  branch: string | null
  head: string | null
  label: string
  selection?: IntegrationSelection
  stale?: boolean
  dirty?: boolean
  /** Local edits at service startup, for validating direct development. */
  fingerprint?: string
  managed?: boolean
  blocked?: string
}

/** Launch configuration deliberately contains no credentials or environment secrets. */
export interface LaunchService {
  id: string
  name: string
  directory: string
  command: string
  portMode: 'auto' | 'vite' | 'env' | 'project'
  port: number | null
}
export interface LaunchConfig {
  services: LaunchService[]
  suggestions: LaunchService[]
  custom: boolean
  workspace?: LaunchWorkspace
  install?: { directory: string; command: string }[]
  hint?: string
  buildOnly?: boolean
  host?: 'dsh-web'
  inherited?: boolean
  problem?: string
}
export type LaunchAction = 'start' | 'stop' | 'restart'
export type LaunchPhase = 'starting' | 'running' | 'stopping' | 'stopped' | 'failed' | 'exited'
export interface LaunchStatus {
  projectId: string
  repoId: string
  workspace?: LaunchWorkspace
  serviceId: string
  name: string
  buildOnly?: boolean
  phase: LaunchPhase
  startedAt: number
  endedAt: number | null
  exitCode: number | null
  pid: number | null
  port: number | null
  url: string | null
}
export interface LaunchLog {
  status: LaunchStatus | null
  cursor: number
  reset: boolean
  output: string
}
