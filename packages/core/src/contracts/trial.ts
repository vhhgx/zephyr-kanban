import type { AcceptanceTrial } from '../application/git/delivery.js'
import type { LaunchStatus, LaunchWorkspace } from './launcher.js'

export type TrialInput = { version: string } & (
  | { method: 'launcher'; workspaceId: string; serviceId: string; startedAt: number }
  | { method: 'external'; note: string }
)

/** Shared by the board and the server. A different checkout of the same project
 * or an old integration containing an earlier source must never count. */
export function matchesTrial(trial: AcceptanceTrial, workspace?: LaunchWorkspace): boolean {
  if (!workspace || workspace.blocked || workspace.stale) return false
  const same = workspace.branch === trial.branch && workspace.head === trial.head
  if (trial.mode !== 'branch') return same && workspace.kind === (trial.mode === 'direct' ? 'primary' : 'worktree') &&
    workspace.path === trial.path && workspace.fingerprint === trial.fingerprint
  if (!trial.head || workspace.dirty) return false
  if (workspace.kind !== 'preview') return same
  const selection = workspace.selection
  if (!workspace.managed || !selection) return false
  if (selection.sources.length === 0)
    return selection.target.name === trial.branch && selection.target.oid === trial.head && workspace.head === trial.head
  return selection.target.name === trial.target && (!trial.targetOid || selection.target.oid === trial.targetOid) &&
    selection.sources.some(source => source.name === trial.branch && source.oid === trial.head)
}

export function runningTrial(status: LaunchStatus) {
  return status.serviceId !== '@install' && !status.buildOnly && status.phase === 'running' && status.endedAt === null
}
