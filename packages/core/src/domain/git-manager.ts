/** 完整 ref 用于选择来源，避免同名的本地分支、标签与远程分支产生歧义。 */
export interface GitRef {
  ref: string
  name: string
  kind: 'local' | 'remote' | 'tag'
  oid: string
  commitOid?: string
  subject: string
  date: number
  upstream: string | null
  ahead: number
  behind: number
  gone: boolean
}

export interface GitFileChange {
  path: string
  staged: string
  unstaged: string
  conflict: boolean
}

export interface GitTree {
  path: string
  branch: string | null
  main: boolean
  managed: boolean
  locked: boolean
  dirty: boolean | null
  ahead: number | null
  slot?: 'idle' | 'preview' | 'dirty' | 'leased' | 'broken'
}

export interface GitCommit {
  parents?: string[]
  oid: string
  author: string
  date: number
  subject: string
}

export interface GitSnapshot {
  version: string
  root: string
  current: string | null
  head: string | null
  devBranch: string | null
  base: string | null
  operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null
  refs: GitRef[]
  remotes: { name: string; url: string; pushUrl: string; head: string | null }[]
  stashes: { ref: string; oid: string; subject: string; date: number }[]
  files: GitFileChange[]
  trees: GitTree[]
  cards: { id: string; title: string; number: number; branch: string; running: boolean; collaboration?: boolean
    delivery?: { cardId: string; action: 'accept' | 'merge'; target: string } }[]
  active: number
  fetchedAt: number | null
}

export interface GitHistory {
  commits: GitCommit[]
  more: boolean
}

export interface GitPatchFile {
  path: string
  previousPath?: string
  /** Git reports binary changes without a line count. */
  additions: number | null
  deletions: number | null
}

export interface GitPatch {
  patch: string
  truncated: boolean
  /** Independent of the byte limit on the preview. */
  fileList?: GitPatchFile[]
  nextOffset?: number
}

export interface GitComparison extends GitPatch {
  fileList: GitPatchFile[]
  count: number
  commits: GitCommit[]
  files: number
  additions: number
  deletions: number
  conflicts: string[]
  fastForward: boolean
  sourceOid: string
  targetOid: string
  impact?: GitMergeImpact
}

/** A comparison is always tied to the local tips the user actually saw. */
export type BranchVersion = Pick<GitRef, 'name' | 'oid'>
export interface IntegrationSelection {
  target: BranchVersion
  sources: BranchVersion[]
}
export interface GitRestoreCheck {
  stash?: { ref: string; oid: string }
  files: number
  overlap: string[]
  conflicts: string[]
  error?: string
}
export interface GitMergeImpact {
  /** Untracked files are not saved by the overview's tracked-only Stash. */
  collisions: string[]
  checks: GitRestoreCheck[]
  warning?: string
}
export interface IntegrationStep extends BranchVersion {
  state: 'included' | 'covered' | 'ready' | 'conflict' | 'skipped'
  conflicts: string[]
  fastForward: boolean
}
export interface IntegrationPlan {
  target: BranchVersion
  steps: IntegrationStep[]
  impact?: GitMergeImpact
}

export type GitPatchRevision =
  | { kind: 'commit'; oid: string }
  | { kind: 'compare'; sourceOid: string; targetOid: string }

export type GitPatchQuery =
  | { kind: 'staged' | 'unstaged'; path: string }
  | { kind: 'stash'; oid: string }
  | (GitPatchRevision & { path?: string; previousPath?: string; offset?: string })

export type GitAction =
  | { type: 'create'; name: string; base: string; mode: 'branch' | 'switch' | 'worktree'; track: boolean }
  | { type: 'switch' | 'worktree' | 'remove-worktree'; name: string }
  | { type: 'rename'; name: string; next: string }
  | { type: 'delete'; name: string; confirmation?: string }
  | { type: 'upstream'; name: string; upstream: string | null }
  | { type: 'dev'; name: string | null }
  | { type: 'fetch'; remote: string | null }
  | { type: 'pull'; remote: string; branch: string; strategy: 'ff-only' | 'merge' | 'rebase'; track: boolean }
  | { type: 'push'; name: string; remote: string; branch: string; track: boolean }
  | { type: 'delete-remote-branch'; ref: string; confirmation: string }
  | { type: 'merge'; source: string; target: string; sourceOid: string; targetOid: string; strategy: 'no-ff' | 'ff-only' | 'squash' }
  | { type: 'stage' | 'unstage'; path: string | null }
  | { type: 'discard'; path: string }
  | { type: 'commit'; message: string; amend: boolean }
  | { type: 'stash'; message: string; untracked: boolean }
  | { type: 'apply' | 'pop' | 'drop'; oid: string }
  | { type: 'tag'; name: string; base: string; message: string }
  | { type: 'delete-tag'; name: string }
  | { type: 'push-tag'; name: string; remote: string }
  | { type: 'add-remote' | 'edit-remote'; name: string; url: string }
  | { type: 'remove-remote'; name: string }
  | { type: 'continue' | 'abort' }
