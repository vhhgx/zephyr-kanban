import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DomainError, invariant } from '../../domain/errors.js'
import type { GitFileChange, GitRef, GitSnapshot, GitTree, GitPatchQuery } from '../../domain/git-manager.js'
import { worktreeSlug } from '../../domain/git.js'
import { worktreesDirectoryFor } from '../project-layout.js'
import { git, redact, runGit } from './runner.js'

export interface GitContext {
  devBranch: string | null
  cards: GitSnapshot['cards']
  active: number
  slots?: { path: string; state: NonNullable<GitTree['slot']> }[]
}

export const statusArgs = ['status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=all']

export function parseStatus(output: string) {
  const files: GitFileChange[] = []
  let current: string | null = null
  let head: string | null = null
  for (const item of output.split('\0')) {
    if (item.startsWith('# branch.head ')) {
      const branch = item.slice(14)
      if (branch !== '(detached)') current = branch
    } else if (item.startsWith('# branch.oid ')) {
      const oid = item.slice(13)
      if (oid !== '(initial)') head = oid
    } else if (item.startsWith('? ')) {
      files.push({ path: item.slice(2), staged: '', unstaged: '?', conflict: false })
    } else if (item.startsWith('1 ') || item.startsWith('u ')) {
      const conflict = item[0] === 'u'
      const path = item.split(' ').slice(conflict ? 10 : 8).join(' ')
      const staged = item.charAt(2).replace('.', '')
      const unstaged = item.charAt(3).replace('.', '')
      files.push({ path, staged, unstaged, conflict })
    }
  }
  return { current, head, files }
}

// 项目预览只读本地分支和工作区，不枚举历史、远端或文件内容。
export async function gitSummary(path: string, signal?: AbortSignal) {
  if (!existsSync(join(path, '.git'))) return null
  const { out, truncated } = await runGit(path, statusArgs, { signal, limit: 1024 * 1024 })
  const { current, head, files } = parseStatus(out)
  return { branch: current ?? head?.slice(0, 8) ?? null, changes: files.length, truncated }
}

async function listRefs(root: string) {
  const format = '%(refname)%09%(objectname)%09%(symref)%09%(upstream)%09%(upstream:track,nobracket)%09%(*objectname)%09%(creatordate:unix)%09%(subject)'
  const output = await git(root, ['for-each-ref', '--sort=-creatordate', '--format=' + format, 'refs/heads', 'refs/remotes', 'refs/tags'])
  const refs: GitRef[] = []
  const symbolic = new Map<string, string>()
  for (const row of output.split('\n')) {
    const [ref, oid, symref, upstream, track = '', peeled, date, ...subject] = row.split('\t')
    if (!ref || !oid) continue
    if (symref) { symbolic.set(ref, symref); continue }
    const kind = ref.startsWith('refs/heads/') ? 'local' : ref.startsWith('refs/remotes/') ? 'remote' : 'tag'
    refs.push({
      ref, name: ref.replace(/^refs\/(heads|remotes|tags)\//, ''), kind, oid, ...(peeled ? { commitOid: peeled } : {}),
      subject: subject.join(' '), date: Number(date) * 1000 || 0, upstream: upstream || null,
      ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
      behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0), gone: track === 'gone',
    })
  }
  return { refs, symbolic }
}

async function remoteInfo(root: string) {
  const names = (await git(root, ['remote'])).split('\n').filter(Boolean)
  return Promise.all(names.map(async name => {
    const url = await git(root, ['remote', 'get-url', '--', name])
    const pushUrl = await git(root, ['remote', 'get-url', '--push', '--all', '--', name])
    return { name, url: redact(url), pushUrl: redact(pushUrl) }
  }))
}

export async function stashList(root: string): Promise<GitSnapshot['stashes']> {
  const rows = await git(root, ['stash', 'list', '--format=%gd%x09%H%x09%ct%x09%gs'])
  return rows.split('\n').flatMap(row => {
    const [ref, oid, date, ...subject] = row.split('\t')
    return ref && oid ? [{ ref, oid, date: Number(date) * 1000, subject: subject.join(' ') }] : []
  })
}

/** Never walk a replacement repository at a stale worktree registration. */
export async function sameWorktreeRepo(path: string, registered: string, signal?: AbortSignal) {
  return existsSync(join(path, '.git')) && realpathSync(path) === resolve(path) &&
    realpathSync(await git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { signal })) === realpathSync(registered)
}

export async function worktrees(root: string, inspect = true, signal?: AbortSignal): Promise<GitTree[]> {
  const output = await git(root, ['worktree', 'list', '--porcelain', '-z'], { signal })
  const trees: GitTree[] = []
  let registered: string | undefined
  for (const item of output.split('\0\0')) {
    if (!item.startsWith('worktree ')) continue
    const [line, ...attrs] = item.split('\0')
    const path = line!.slice(9)
    const branch = attrs.find(a => a.startsWith('branch refs/heads/'))?.slice(18) ?? null
    const main = resolve(path) === root
    const managed = !main && !!branch && resolve(path) === join(worktreesDirectoryFor(root), worktreeSlug(branch))
    const locked = attrs.some(a => a.startsWith('locked') || a.startsWith('prunable'))
    let dirty: boolean | null = null
    if (inspect && !main) {
      try {
        registered ??= await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { signal })
        if (await sameWorktreeRepo(path, registered, signal))
          dirty = (await git(path, ['--no-optional-locks', 'status', '--porcelain', '-z'], { signal })) !== ''
      } catch { signal?.throwIfAborted() }
    }
    trees.push({ path, branch, main, managed, locked, dirty, ahead: null })
  }
  return trees
}

function inProgress(dir: string): GitSnapshot['operation'] {
  if (existsSync(join(dir, 'rebase-merge')) || existsSync(join(dir, 'rebase-apply'))) return 'rebase'
  if (existsSync(join(dir, 'MERGE_HEAD'))) return 'merge'
  if (existsSync(join(dir, 'CHERRY_PICK_HEAD'))) return 'cherry-pick'
  if (existsSync(join(dir, 'REVERT_HEAD'))) return 'revert'
  return null
}

export async function rootOf(path: string, signal?: AbortSignal): Promise<string | null> {
  let top: string
  try {
    top = await git(path, ['rev-parse', '--show-toplevel'], { signal })
  } catch (error) {
    // 权限错误、损坏的仓库和裸仓库同样可能返回 128，不能显示初始化入口。
    if (!(error instanceof DomainError && /^fatal: not a git repository \(or any /.test(error.message))) throw error
    invariant(!lstatSync(join(path, '.git'), { throwIfNoEntry: false }), 'conflict', '目录中已有 .git，但 Git 无法读取，请检查仓库状态')
    return null
  }
  const root = realpathSync(top)
  invariant(realpathSync(path) === root, 'validation', '此项目是仓库的子目录，请在仓库根目录的项目卡片中管理 Git')
  return root
}

// 打开一条提交或文件差异时，无需重新扫描所有工作树、分支和远程仓库。
export async function patchContext(path: string, query: GitPatchQuery) {
  const root = await rootOf(path)
  invariant(root, 'validation', '项目不是 Git 仓库')
  const files = query.kind === 'staged' || query.kind === 'unstaged' ? parseStatus(await git(root, statusArgs)).files : []
  const stashes = query.kind === 'stash' ? await stashList(root) : []
  return { root, files, stashes }
}

export async function snapshot(path: string, context: GitContext): Promise<GitSnapshot | null> {
  const root = await rootOf(path)
  if (!root) return null
  const [status, { refs, symbolic }, urls, stashes, trees, dir] = await Promise.all([
    git(root, statusArgs), listRefs(root), remoteInfo(root), stashList(root),
    worktrees(root), git(root, ['rev-parse', '--absolute-git-dir']),
  ])
  const { current, head, files } = parseStatus(status)
  for (const tree of trees) {
    if (tree.main) tree.dirty = !!files.length
    else {
      const slot = context.slots?.find(s => resolve(s.path) === resolve(tree.path))
      if (slot) tree.slot = slot.state
    }
  }
  const remotes = urls.map(remote => {
    const prefix = 'refs/remotes/' + remote.name + '/'
    return { ...remote, head: symbolic.get(prefix + 'HEAD')?.slice(prefix.length) ?? null }
  })
  const base = context.devBranch ?? remotes.find(r => r.name === 'origin')?.head
    ?? ['main', 'master'].find(name => refs.some(r => r.ref === 'refs/heads/' + name)) ?? current
  for (const tree of trees) {
    if (tree.main || !tree.branch) continue
    const branch = refs.find(r => r.kind === 'local' && r.name === tree.branch)
    const target = context.cards.find(c => c.branch === tree.branch && c.delivery)?.delivery?.target ?? base
    const baseRef = refs.find(r => r.kind === 'local' && r.name === target)
    if (branch && baseRef && branch !== baseRef)
      tree.ahead = Number(await git(root, ['rev-list', '--count', baseRef.oid + '..' + branch.oid, '--']))
  }
  const operation = inProgress(dir)
  const fetchedAt = statSync(join(dir, 'FETCH_HEAD'), { throwIfNoEntry: false })?.mtimeMs ?? null
  // 版本包含暂存区 blob 和未暂存文件的时间戳，避免拿旧弹窗确认新修改。
  const hash = createHash('sha256').update(status).update(JSON.stringify([refs, remotes, stashes, trees, base, context.devBranch, context.cards.map(c => [c.id, c.branch, c.collaboration]), operation]))
  for (const file of files) {
    if (!file.unstaged || file.unstaged === '?') continue
    const meta = lstatSync(join(root, file.path), { bigint: true, throwIfNoEntry: false })
    hash.update(String(meta?.mtimeNs) + '/' + String(meta?.size))
  }
  return { version: hash.digest('hex'), root, current, head, files, refs, remotes, base, operation,
    stashes, trees, fetchedAt, devBranch: context.devBranch, cards: context.cards, active: context.active }
}
