import { resolve } from 'node:path'
import { invariant } from '../../domain/errors.js'
import type { GitMergeImpact } from '../../domain/git-manager.js'
import type { Flow } from '../collaboration-store.js'
import type { GitService } from '../git-service.js'
import { type AcceptancePolicy, type BranchMerge, parseBranchMerge } from '../settings-service.js'
import { git, head } from '../verification.js'
import { assertGitIdle, hasPendingOperation } from './runner.js'

export interface MergeChoice extends BranchMerge {
  source: string
  target: string
  sourceOid: string
  targetOid: string
}

export interface TrialReceipt {
  version: string
  method: 'launcher' | 'external'
  note: string
  at: number
  workspaceId?: string
  serviceId?: string
  runHead?: string | null
  startedAt?: number
  combined?: boolean
}

export interface AcceptanceTrial {
  version: string
  policy: AcceptancePolicy
  branch: string | null
  head: string | null
  target?: string
  targetOid?: string
  mode: 'direct' | 'branch' | 'worktree'
  /** Primary directory or an existing worktree with uncommitted changes. */
  path?: string
  fingerprint?: string
  checks: string[]
  receipt?: TrialReceipt
}

export type DeliveryPlan = {
  /** An acceptance card can inherit its repository from its source. */
  launch?: { id: string; repoId: string; name: string; path: string }
  trial?: AcceptanceTrial
} & (
  | { kind: 'direct'; branch: string | null; error: string | null; manualChecks?: boolean }
  | { kind: 'legacy'; branch: string; target: string | null; automatic: boolean; error?: string | null }
  | {
      kind: 'branch'
      choice: MergeChoice
      current: string | null
      inPlace?: boolean
      ahead: number
      behind: number
      files: number
      shared: number
      pending: number
      manualChecks?: boolean
      /** Only available if the new branch tip still includes the entire reviewed version. */
      previousOid?: string
      error: string | null
      hold: string | null
      conflicts: string[]
      impact?: GitMergeImpact
    }
)

/** Pin both local refs. The client never supplies a Git target or a revision to execute. */
export function readMergeRefs(path: string, service: GitService, flow: Flow) {
  const { branch: source, target } = flow
  invariant(source && target && source !== target, 'conflict', '缺少独立的源分支或目标分支')
  service.assertValidBranch(source)
  service.assertValidBranch(target)
  let sourceOid: string
  let targetOid: string
  try {
    sourceOid = head(path, 'refs/heads/' + source)
    targetOid = head(path, 'refs/heads/' + target)
  } catch {
    return null
  }
  return { source, target, sourceOid, targetOid }
}

export function checkMergeChoice(path: string, service: GitService, flow: Flow, value: unknown): MergeChoice {
  const settings = parseBranchMerge(value)
  const request = value as MergeChoice
  const refs = readMergeRefs(path, service, flow)
  invariant(refs && refs.sourceOid === flow.head && request.source === refs.source &&
    request.target === refs.target && request.sourceOid === refs.sourceOid && request.targetOid === refs.targetOid,
    'conflict', '分支或提交已变化，请刷新后重新检查合并')
  return { ...settings, ...refs }
}

/** Conditions a repair agent cannot fix. Never reset, stash or switch away from a user's edits. */
export function mergeHold(path: string, service: GitService, choice: MergeChoice, inPlace: boolean): string | null {
  try {
    assertGitIdle(path)
    const current = service.currentBranch(path)
    if (!current) return '主目录处于游离 HEAD，请先切回本地分支'
    const gitDir = git(path, 'rev-parse', '--absolute-git-dir')
    if (hasPendingOperation(gitDir)) return '请先完成主目录中进行的 Git 操作'
    if (inPlace || current === choice.target) {
      const status = git(path, '--no-optional-locks', 'status', '--porcelain', ...(inPlace ? [] : ['-uno']))
      if (status.split('\n').some(line => line && !/^\?\? \.zephyr(?:\/|$)/.test(line))) {
        return '主目录有未提交改动，请先提交或用 Stash 保存，再确认合并'
      }
    }
    const trees = git(path, 'worktree', 'list', '--porcelain', '-z')
    for (const tree of trees.split('\0\0')) {
      const [location, ...attrs] = tree.split('\0')
      if (!location) continue
      const directory = resolve(location.slice('worktree '.length))
      if (attrs.includes('branch refs/heads/' + choice.target) && directory !== resolve(path))
        return '目标分支已在其他工作树检出，请先在该工作树切换分支'
      if (attrs.includes('branch refs/heads/' + choice.source) &&
          !(inPlace && directory === resolve(path)))
        return '源分支正在其他工作树使用，请先释放该分支'
    }
    if (choice.method === 'ff-only' && git(path, 'rev-list', '--count', choice.sourceOid + '..' + choice.targetOid, '--') !== '0' &&
        git(path, 'rev-list', '--count', choice.targetOid + '..' + choice.sourceOid, '--') !== '0') {
      return '两个分支已分叉，无法仅快进。可以改用变基后合并，或先处理分叉'
    }
    return null
  } catch {
    return '暂时无法确认工作区状态，请检查 Git 操作并重试'
  }
}
