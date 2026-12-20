import { DomainError, invariant } from '../../domain/errors.js'
import type { GitAction, GitSnapshot } from '../../domain/git-manager.js'
import { branchAction, merge } from './branches.js'
import { local } from './guards.js'
import { git, withGitLock } from './runner.js'
import { rootOf, snapshot, type GitContext } from './snapshot.js'
import { editRemote, sync } from './sync.js'
import { workspace } from './workspace.js'

export { gitSummary, snapshot as gitSnapshot, worktrees as gitTrees, patchContext as gitPatchContext } from './snapshot.js'
export { compare as gitCompare, history as gitHistory, inspectPatch as gitPatch, stagedPatch } from './inspect.js'
export { assertGitIdle, pinLaunchDirectory } from './runner.js'
export { launchWorkspaces, launchWorkspace, createLaunchPreview, removeLaunchPreview } from './launch.js'
export { rehearseIntegration, previewStash } from './rehearsal.js'

export interface GitProjectContext {
  read(): GitContext
  setDev(name: string | null): void
  clearTree(name: string): void
}

export async function initializeGitRepository(path: string, project: GitProjectContext) {
  return withGitLock(path, async () => {
    invariant(!await rootOf(path), 'conflict', '仓库已存在，请重新读取')
    invariant(!project.read().active, 'conflict', '此目录有 Agent 正在执行任务，请在执行结束后重试')
    await git(path, ['init', '--initial-branch=main'])
  })
}

/** 服务端重新解析仓库和项目上下文；请求中不接受 cwd 或任意命令。 */
export async function executeGitAction(path: string, project: GitProjectContext, version: string, action: GitAction, signal?: AbortSignal) {
  return withGitLock(path, async () => {
    const context = project.read()
    invariant(!context.active, 'conflict', '此仓库中有 Agent 正在执行任务，请在执行结束后重试')
    const state = await snapshot(path, context)
    invariant(state, 'validation', '项目不是 Git 仓库')
    invariant(state.version === version, 'conflict', '仓库已变化，请刷新并重新确认操作')
    invariant(!project.read().active, 'conflict', '此仓库中有 Agent 正在执行任务，请在执行结束后重试')
    invariant(action && typeof action.type === 'string', 'validation', '缺少 Git 操作')
    if (state.operation || state.files.some(f => f.conflict)) {
      invariant(['stage', 'continue', 'abort'].includes(action.type), 'conflict', '请先解决冲突并完成当前操作')
    }
    await dispatch(state, action, project, signal)
  })
}

async function dispatch(state: GitSnapshot, action: GitAction, project: GitProjectContext, signal?: AbortSignal) {
  switch (action.type) {
    case 'dev':
      if (action.name !== null) local(state, action.name)
      return project.setDev(action.name)
    case 'remove-worktree':
      invariant(!state.cards.some(c => c.branch === action.name && c.collaboration), 'conflict', '协同工作树由验收流程管理')
      await branchAction(state, action)
      return project.clearTree(action.name)
    case 'worktree':
    case 'create':
    case 'switch':
    case 'rename':
    case 'delete':
    case 'upstream':
      return branchAction(state, action)
    case 'merge':
      return merge(state, action)
    case 'pull':
    case 'fetch':
    case 'push':
    case 'push-tag':
    case 'delete-remote-branch':
      return sync(state, action, signal)
    case 'add-remote':
    case 'edit-remote':
    case 'remove-remote':
      return editRemote(state, action)
    case 'stage':
    case 'unstage':
    case 'discard':
    case 'commit':
    case 'stash':
    case 'pop':
    case 'apply':
    case 'drop':
    case 'tag':
    case 'delete-tag':
    case 'continue':
    case 'abort':
      return workspace(state, action)
    default: throw new DomainError('validation', '不支持的 Git 操作')
  }
}
