import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Card } from '../domain/card.js'
import { invariant } from '../domain/errors.js'
import type { Project } from '../domain/project.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { Flow } from './collaboration-store.js'
import type { AcceptanceTrial, TrialReceipt } from './git/delivery.js'
import type { GitService } from './git-service.js'
import { acceptancePolicy } from './settings-service.js'
import { git as runGit, head } from './verification.js'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const generated = new Set(['.git', '.zephyr', 'node_modules', '.venv', '__pycache__', 'coverage', '.next', 'dist', 'out', 'target', 'build', '.cache'])

/** Without a Git index, watch file identities and timestamps, skipping dependencies,
 * runtime logs and build output. Do not follow symlinks or read file contents. */
function directoryFingerprint(root: string) {
  const hash = createHash('sha256')
  function visit(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!generated.has(entry.name)) visit(path)
      } else if ((entry.isFile() || entry.isSymbolicLink()) && !entry.name.endsWith('.log')) {
        const info = lstatSync(path, { bigint:true, throwIfNoEntry:false })
        if (info) hash.update(JSON.stringify([path, String(info.size), String(info.mtimeNs), String(info.ctimeNs)]))
      }
    }
  }
  visit(root)
  return hash.digest('hex')
}

/** Include staged, unstaged and untracked files in a direct run. Never expose their contents. */
export function localEditsFingerprint(git: GitService, path: string) {
  if (!git.worktreeExists(path)) return directoryFingerprint(path)
  const paths = git.changedPaths(path)
  invariant(paths, 'conflict', '无法读取当前改动，请检查 Git 工作区后刷新验收卡')
  return digest([...git.snapshotDirtyFingerprints(path, paths)].sort(([a], [b]) => a.localeCompare(b)))
}

function checkWorktree(root: string, path: string) {
  try {
    const common = (dir: string) => realpathSync(runGit(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
    return realpathSync(path) === path && common(root) === common(path)
  } catch {
    return false
  }
}

export function trialFor(repository: KanbanRepository, git: GitService, project: Project, card: Card,
  source: Card, owner: Card, flow: Flow | null | undefined): AcceptanceTrial {
  const branch = (flow ? flow.branch ?? flow.directBranch : owner.gitBranch) ??
    (git.worktreeExists(project.path) ? git.currentBranch(project.path) : null)
  const tree = !flow && owner.worktreePath && git.worktreeExists(owner.worktreePath)
    ? owner.worktreePath : null
  if (tree) invariant(git.isWorktreeInRepo(project.path, tree) && checkWorktree(project.path, tree),
    'conflict', '原验收目录已变化，请在 Git 管理中核对工作树')
  const mode = tree ? 'worktree' : (flow ? flow.branch : owner.gitBranch) ? 'branch' : 'direct'
  const path = tree ?? project.path
  const target = flow?.target ?? project.devBranch
  const ref = mode === 'branch' ? 'refs/heads/' + branch : 'HEAD'
  let oid: string | null = null
  const tracked = git.worktreeExists(path)
  if (tracked) {
    try { oid = head(path, ref) } catch {
      invariant(mode === 'direct' && !git.branchExists(path, branch ?? ''), 'conflict', '验收分支不存在，请先核对运行版本')
    }
  }
  if (mode === 'branch') {
    invariant(oid && (!flow || oid === flow.head), 'conflict', '来源分支已更新，请重新发起验收')
  } else {
    invariant((tracked ? git.currentBranch(path) : null) === branch, 'conflict', '请先切回 ' + branch + ' 再验收')
  }
  const local = mode === 'branch' ? {} : { path, fingerprint: localEditsFingerprint(git, path) }
  const items = repository.listChecklistItems(card.id)
  const checks = items.length ? items.map(i => i.title) : [card.acceptanceCriteria || source.acceptanceCriteria || source.title]
  // A returned card can reuse its original ID. Its new test round must not
  // inherit the previous run, even if its Git tip is unchanged.
  const version = digest([
    card.id, source.id, repository.listTransitions(card.id)[0]?.id,
    repository.listTransitions(source.id)[0]?.id, flow?.since, project.repoId ?? project.id,
    project.path, mode, branch, oid, local, source.acceptanceCriteria, card.acceptanceCriteria, checks,
    items.map(item => [item.id, item.title]),
  ])
  const policy = acceptancePolicy(repository)
  const recorded = repository.listCardChanges(card.id, 'acceptance.tried')[0]?.after as TrialReceipt | null
  const receipt = recorded?.version === version && (policy === 'guided' || recorded.method === 'launcher') ? recorded : null
  return { version, mode, policy, branch, head: oid, checks, ...local, ...(target ? { target } : {}), ...(receipt ? { receipt } : {}) }
}
