import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { KanbanCore } from '../../index.js'
import type { ProjectStatus } from '../../domain/project.js'
import type { SqliteKanbanRepository } from '../../storage/repositories.js'
import { git, runGit } from './runner.js'
import { parseStatus, rootOf, sameWorktreeRepo, statusArgs, worktrees } from './snapshot.js'
import { previewLabel, workspaceId } from './launch.js'

type LinkedCard = ReturnType<SqliteKanbanRepository['overviewCards']>[number]
type Slot = ReturnType<KanbanCore['workflow']['collaboration']['pool']['list']>[number]
export type OverviewCard = Omit<LinkedCard, 'running' | 'manual' | 'repoId' | 'branch' | 'inPlace'> & {
  running: boolean
  inPlace?: boolean
  manualChecks: boolean
  mergedSource?: string
}
export interface FileCounts {
  total: number
  staged: number
  unstaged: number
  untracked: number
  internal: number
  conflicts: number
  truncated: boolean
}
export interface OverviewWorkspace {
  workspaceId?: string
  previewLabel?: string
  kind: 'primary' | 'worktree' | 'branch'
  path: string | null
  branch: string | null
  head: string | null
  locked: boolean
  slot: Slot['state'] | null
  changes: FileCounts | null
  base: string | null
  committed: number | null
  ahead: number | null
  behind: number | null
  cards: OverviewCard[]
  issue: string | null
}
export interface OverviewRepository {
  id: string
  name: string
  path: string
  isPrimary: boolean
  git: 'ready' | 'missing' | 'plain' | 'error'
  workspaces: OverviewWorkspace[]
}
export interface ProjectOverview {
  checkedAt: number
  projects: { id: string; name: string; status: ProjectStatus; repos: OverviewRepository[] }[]
}

function row(path: string | null, kind: OverviewWorkspace['kind'], branch: string | null = null): OverviewWorkspace {
  return { kind, path, branch, head: null, locked: false, slot: null, changes: null, base: null, committed: null,
    ahead: null, behind: null, cards: [], issue: null }
}

async function readChanges(workspace: OverviewWorkspace, signal: AbortSignal) {
  const { out, truncated } = await runGit(workspace.path!, statusArgs, { limit: 4 * 1024 * 1024, signal })
  // A path may be both staged and unstaged, or removed from the index and untracked.
  const { current, head, files: entries } = parseStatus(truncated ? out.slice(0, out.lastIndexOf('\0') + 1) : out)
  // Only untracked files in the board's private directory are counted separately.
  const files = entries.filter(f => !(f.unstaged === '?' && f.path.startsWith('.zephyr/')))
  workspace.branch = current
  workspace.head = head
  workspace.changes = {
    total: new Set(files.map(f => f.path)).size,
    staged: files.filter(f => !f.conflict && f.staged).length,
    unstaged: files.filter(f => !f.conflict && f.unstaged && f.unstaged !== '?').length,
    untracked: files.filter(f => f.unstaged === '?').length,
    internal: entries.length - files.length,
    conflicts: files.filter(f => f.conflict).length,
    truncated,
  }
}

function attach(workspace: OverviewWorkspace, cards: LinkedCard[]) {
  workspace.cards = cards.map(({ repoId, branch, running, manual, inPlace, ...card }) => ({
    ...card, running: !!running, manualChecks: !!manual, ...(inPlace ? { inPlace: true } : {}),
  }))
  workspace.base = cards.find(c => c.branch === workspace.branch && c.target && c.target !== workspace.branch)?.target ?? null
}

async function inspectRepo(repo: OverviewRepository, devBranch: string | null, cards: LinkedCard[], slots: Slot[], signal: AbortSignal) {
  const primary = row(repo.path, 'primary')
  repo.workspaces.push(primary)
  try {
    if (!statSync(repo.path, { throwIfNoEntry: false })?.isDirectory()) {
      repo.git = 'missing'
      primary.issue = '目录不存在'
      return
    }
    const root = await rootOf(repo.path, signal)
    if (!root) {
      repo.git = 'plain'
      return
    }
    await readChanges(primary, signal)
    const trees = await worktrees(root, false, signal)
    const refs = await git(root, ['for-each-ref', '--format=%(objectname)%09%(refname:strip=2)', 'refs/heads/'], { signal })
    const heads = new Map<string, string>()
    for (const entry of refs.split('\n')) {
      const [oid, name] = entry.split('\t')
      if (oid && name) heads.set(name, oid)
    }
    const base = devBranch ?? ['main', 'master'].find(b => heads.has(b)) ?? primary.branch
    const registered = await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { signal })
    for (const tree of trees) {
      if (tree.main) continue
      const item = row(tree.path, 'worktree', tree.branch)
      item.workspaceId = workspaceId(tree.path)
      item.slot = slots.find(slot => resolve(slot.path) === resolve(tree.path))?.state ?? null
      item.locked = tree.locked
      repo.workspaces.push(item)
      try {
        // A stale worktree registration must never cause a scan of a different repository.
        if (!await sameWorktreeRepo(tree.path, registered, signal)) {
          item.issue = '工作树已缺失或迁移'
          continue
        }
        await readChanges(item, signal)
      } catch {
        signal.throwIfAborted()
        item.issue = '无法读取工作树'
      }
    }

    // Keep review branches visible after a pooled worktree has been returned.
    const byBranch = new Map(repo.workspaces.filter(w => w.branch).map(w => [w.branch, w]))
    // Delivery may intentionally delete its source. Keep the release card visible
    // with the project without reporting a missing branch or reusing its old base.
    const currentCards = cards.map(c => c.phase === 'merged' && c.branch && !heads.has(c.branch)
      ? { ...c, mergedSource: c.branch, branch: null } : c)
    for (const { branch } of currentCards) {
      if (!branch || byBranch.has(branch)) continue
      const item = row(null, 'branch', branch)
      item.head = heads.get(branch) ?? null
      if (!item.head) item.issue = '本地分支不存在'
      byBranch.set(branch, item)
      repo.workspaces.push(item)
    }
    for (const item of repo.workspaces) {
      const owner = slots.find(slot => slot.path === item.path)?.card_id
      const linked = currentCards.filter(c => c.branch ? byBranch.get(c.branch) === item : owner === c.id ||
        (item === primary && !slots.some(s => s.card_id === c.id)))
      attach(item, linked)
      if (!item.branch && item.slot === 'idle' && !linked.length) continue
      if (item.slot === 'idle' && item.changes?.total) item.issue ??= '空闲工作树中有未提交的改动'
      if (!item.base && base !== item.branch) item.base = base
      const baseHead = item.base && heads.get(item.base)
      if (!baseHead && item.base && linked.some(c => c.target === item.base && c.phase !== 'merged')) {
        item.issue ??= '本地目标分支不存在，请在 Git 管理中检查 ' + item.base
      }
      if (!baseHead || !item.head) continue
      try {
        // Compare immutable Git object IDs only; a card title or user-entered ref is never an argv option.
        const { out } = await runGit(root, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', '--find-renames',
          baseHead + '...' + item.head, '--'], { signal })
        item.committed = out.split('\0').length - 1
        const counts = await git(root, ['rev-list', '--left-right', '--count', baseHead + '...' + item.head, '--'], { signal })
        const [behind = 0, ahead = 0] = counts.split(/\s+/).map(Number)
        item.ahead = ahead
        item.behind = behind
      } catch {
        signal.throwIfAborted()
        item.issue ??= '分支基线不可比较'
      }
    }
  } catch {
    signal.throwIfAborted()
    repo.git = 'error'
    primary.issue = '无法读取 Git，请检查目录和仓库权限'
  } finally {
    if (repo.git !== 'ready') attach(primary, cards)
  }
}

export async function projectOverview(core: KanbanCore, signal: AbortSignal): Promise<ProjectOverview> {
  const jobs: (() => Promise<void>)[] = []
  const projects = core.projects.list().map(({ id, name, status }) => {
    const cards = core.repository.overviewCards(id)
    const slots = core.workflow.collaboration.pool.list(id)
    const repos = core.system.repos(id).map(({ id: repoId, name: repoName, path, isPrimary, devBranch }) => {
      const repo: OverviewRepository = { id: repoId, name: repoName, path, isPrimary, git: 'ready', workspaces: [] }
      jobs.push(async () => {
        await inspectRepo(repo, devBranch, cards.filter(c => c.repoId === repoId), slots, signal)
        for (const w of repo.workspaces) {
          if (w.slot === 'preview' && w.workspaceId) w.previewLabel = previewLabel(core, w.workspaceId)
        }
      })
      return repo
    })
    return { id, name, status, repos }
  })
  // Bounded parallelism without holding a SQLite transaction across child processes.
  let index = 0
  async function next() {
    while (index < jobs.length && !signal.aborted) await jobs[index++]!()
  }
  await Promise.all(Array.from({ length: Math.min(jobs.length, 4) }, next))
  signal.throwIfAborted()
  return { projects, checkedAt: Date.now() }
}
