import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { KanbanCore } from '../../index.js'
import type { LaunchWorkspace } from '../../contracts/launcher.js'
import type { Project } from '../../domain/project.js'
import type { IntegrationSelection } from '../../domain/git-manager.js'
import { invariant } from '../../domain/errors.js'
import { assertGitIdle, assertNoLaunch, git } from './runner.js'
import { checkVersions, integrationTip } from './rehearsal.js'
import { parseStatus, rootOf, sameWorktreeRepo, statusArgs, worktrees } from './snapshot.js'

export function workspaceId(path: string) {
  return 'tree-' + createHash('sha256').update(resolve(path)).digest('hex').slice(0, 24)
}
const key = (id: string) => 'launch-preview:' + id
type Repo = Project & { repoId: string }
type Slot = ReturnType<KanbanCore['workflow']['collaboration']['pool']['list']>[number]

export function previewLabel(core: KanbanCore, id: string) {
  const saved = core.repository.getSetting(key(id))
  return saved ? describe(JSON.parse(saved) as IntegrationSelection) : ''
}

function describe(selection: IntegrationSelection) {
  return selection.sources.length ? '联合验收 · ' + selection.target.name + ' + ' + selection.sources.length + ' 个分支'
    : selection.target.name + ' · 独立检出'
}

async function inspect(core: KanbanCore, path: string, slot?: Slot): Promise<LaunchWorkspace> {
  const { head, current: branch, files } = parseStatus(await git(path, statusArgs))
  const id = workspaceId(path)
  const preview = slot?.state === 'preview'
  const managed = preview && !slot.card_id
  const result: LaunchWorkspace = {
    id, path, branch, head, kind: preview ? 'preview' : 'worktree',
    dirty: files.some(f => !(f.unstaged === '?' && f.path.startsWith('.zephyr/'))),
    label: preview ? '验收检出 · ' + (slot.branch ?? 'HEAD') : branch || '游离工作树',
  }
  if (files.some(f => f.conflict)) result.blocked = '请先处理工作树中的冲突'
  if (slot && !preview) result.blocked = '协同工作树可能被回收，请从卡片创建独立验收版'
  if (managed) {
    const saved = core.repository.getSetting(key(id))
    if (!saved || head !== slot.branch || branch !== null) result.blocked = '验收工作树已经变化，请核对目录后重新检出'
    else {
      result.managed = true
      const selection = JSON.parse(saved) as IntegrationSelection
      result.selection = selection
      result.label = describe(selection)
      try { await checkVersions(path, selection) } catch { result.stale = true }
    }
  }
  return result
}

async function primaryWorkspace(path: string): Promise<LaunchWorkspace> {
  const primary: LaunchWorkspace = { id:'primary', kind:'primary', path, branch:null, head:null, label:'主目录' }
  if (existsSync(join(path, '.git'))) {
    const { head, current, files } = parseStatus(await git(path, statusArgs))
    primary.branch = current
    primary.head = head
    primary.dirty = files.some(f => !(f.unstaged === '?' && f.path.startsWith('.zephyr/')))
    if (files.some(f => f.conflict)) primary.blocked = '请先处理主目录中的冲突'
  }
  return primary
}

/** Accept opaque IDs only. A stale registration must never start code in an
 * unrelated directory, even when the replacement is another Git repository. */
export async function launchWorkspaces(core: KanbanCore, repo: Repo, only?: string) {
  if (only !== undefined)
    invariant(typeof only === 'string' && /^(primary|tree-[0-9a-f]{24})$/.test(only), 'validation', '无效工作树标识')
  const list: LaunchWorkspace[] = []
  if (!only || only === 'primary') list.push(await primaryWorkspace(repo.path))
  if (only === 'primary' || !existsSync(join(repo.path, '.git'))) return list
  const root = await rootOf(repo.path)
  if (!root) return list
  const common = await git(root, ['rev-parse','--path-format=absolute','--git-common-dir'])
  const slots = core.workflow.collaboration.pool.list(repo.id)
  for (const tree of await worktrees(root, false)) {
    if (tree.main || (only && workspaceId(tree.path) !== only)) continue
    try {
      if (!await sameWorktreeRepo(tree.path, common) || await rootOf(tree.path) !== tree.path) continue
      const info = await inspect(core, tree.path, slots.find(s => resolve(s.path) === tree.path))
      if (tree.locked) info.blocked = '工作树已锁定，请先在 Git 管理中核对'
      list.push(info)
    } catch { /* Missing registrations are never launch targets. */ }
  }
  return list
}

export async function launchWorkspace(core: KanbanCore, repo: Repo, id = 'primary') {
  const [info] = await launchWorkspaces(core, repo, id)
  invariant(info, 'not_found', '工作树已移除、迁移或不属于此仓库')
  return info
}

const pending = new Set<string>()

export async function createLaunchPreview(core: KanbanCore, repo: Repo, value: IntegrationSelection) {
  invariant(repo.status !== 'archived', 'conflict', '归档项目不能创建验收工作树')
  const root = await rootOf(repo.path)
  invariant(root, 'validation', '尚未初始化 Git 仓库')
  invariant(!pending.has(root), 'conflict', '正在准备验收工作树，请稍后重试')
  pending.add(root)
  try {
    const selection = await checkVersions(root, value)
    const previous = (await launchWorkspaces(core, repo)).find(w => w.managed && !w.blocked && !w.dirty &&
      JSON.stringify(w.selection) === JSON.stringify(selection))
    if (previous) return previous
    const { tip } = await integrationTip(root, selection)
    assertGitIdle(root)
    const path = core.workflow.collaboration.pool.detached({ ...repo, path:root }, tip, null)
    const id = workspaceId(path)
    core.repository.setSetting(key(id), JSON.stringify(selection))
    return launchWorkspace(core, repo, id)
  } finally { pending.delete(root) }
}

export async function removeLaunchPreview(core: KanbanCore, repo: Repo, id: string, expected: string) {
  const info = await launchWorkspace(core, repo, id)
  invariant(info.managed && !info.blocked && !info.dirty && info.head === expected && info.branch === null,
    'conflict', '只能移除没有改动且版本未变化的独立验收工作树')
  const { pool, store } = core.workflow.collaboration
  const path = info.path
  invariant(pool.list(repo.id).some(s => s.path === path && s.state === 'preview' && !s.card_id && s.branch === expected)
    && realpathSync(path) === path, 'conflict', '验收工作树记录已变化，请刷新')
  assertNoLaunch(path)
  pool.git.removeWorktree(repo.path, path)
  store.db.prepare('DELETE FROM collaboration_slots WHERE path=? AND project_id=?').run(path, repo.id)
  store.db.prepare('DELETE FROM settings WHERE key IN (?,?)').run(key(id), 'launcher:' + repo.repoId + ':' + id)
}
