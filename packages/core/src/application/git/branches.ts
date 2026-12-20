import { existsSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { invariant } from '../../domain/errors.js'
import { isValidRefName, worktreeSlug } from '../../domain/git.js'
import type { GitAction, GitRef, GitSnapshot } from '../../domain/git-manager.js'
import { worktreesDirectoryFor } from '../project-layout.js'
import { available, checkName, clean, local, remoteRef, unprotected } from './guards.js'
import { mergeCheck, resolveCommit } from './inspect.js'
import { assertNoLaunch, git, runGit } from './runner.js'
import { worktrees } from './snapshot.js'

type BranchAction = Extract<GitAction, { type: 'create' | 'switch' | 'rename' | 'delete' | 'upstream' | 'worktree' | 'remove-worktree' }>

async function addTree(root: string, name: string, create?: { base: string; track: boolean }) {
  invariant(isValidRefName(name), 'validation', '工作树分支名需使用字母、数字、点、斜杠、下划线或连字符')
  const dir = worktreesDirectoryFor(root)
  const path = join(dir, worktreeSlug(name))
  invariant(!existsSync(path), 'conflict', '工作树目录已存在，请检查是否有分支目录重名')
  invariant(!existsSync(dirname(dir)) || await realpath(dirname(dir)) === dirname(dir), 'validation', '工作树父目录不能是符号链接')
  await mkdir(dir, { recursive: true })
  invariant(await realpath(dir) === dir, 'validation', '工作树目录不能经过符号链接')
  // 面板手动建树不改项目的 .gitignore，避免给主工作区带来待提交的修改。
  const ignored = await runGit(root, ['check-ignore', '--quiet', '--', path], { accept: [0, 1] })
  if (ignored.code) {
    const info = await git(root, ['rev-parse', '--git-path', 'info/exclude'])
    const file = resolve(root, info)
    await mkdir(resolve(file, '..'), { recursive: true })
    await appendFile(file, '\n/.zephyr/worktrees/\n')
  }
  const args = create ? [create.track ? '--track' : '--no-track', '-b', name, path, create.base] : [path, name]
  await git(root, ['worktree', 'add', ...args])
}

export async function branchAction(state: GitSnapshot, action: BranchAction) {
  const { root, current } = state
  const { name } = action
  if (action.type === 'create') {
    await checkName(root, name)
    invariant(['branch', 'switch', 'worktree'].includes(action.mode), 'validation', '请选择创建方式')
    invariant(!state.refs.some(r => r.kind === 'local' && r.name === name), 'conflict', '本地分支已存在')
    if (action.mode === 'switch') clean(state)
    const base = action.track === true ? remoteRef(state, action.base).ref : await resolveCommit(root, action.base)
    if (action.mode === 'worktree') return addTree(root, name, { base, track: action.track === true })
    const args = [action.track === true ? '--track' : '--no-track']
    if (action.mode === 'switch') {
      return git(root, ['switch', '--no-overwrite-ignore', ...args, '-c', name, base])
    }
    return git(root, ['branch', ...args, name, base])
  }
  local(state, name)
  switch (action.type) {
    case 'switch':
      clean(state)
      available(state, name)
      return git(root, ['switch', '--no-overwrite-ignore', '--no-guess', '--', name])
    case 'rename':
      unprotected(state, name)
      await checkName(root, action.next)
      return git(root, ['branch', '-m', name, action.next])
    case 'delete': {
      unprotected(state, name)
      invariant(current !== name, 'conflict', '不能删除当前分支')
      const force = action.confirmation === name
      return git(root, ['branch', force ? '-D' : '-d', '--', name])
    }
    case 'upstream':
      return git(root, ['branch', action.upstream === null ? '--unset-upstream' : '--set-upstream-to=' + remoteRef(state, action.upstream).ref, name])
    case 'worktree':
      available(state, name)
      invariant(current !== name, 'conflict', '当前分支已在主工作区检出')
      return addTree(root, name)
    case 'remove-worktree': {
      const tree = state.trees.find(t => t.branch === name && t.managed)
      invariant(tree && !tree.locked && tree.dirty === false, 'conflict', '只能清理未锁定且没有改动的项目工作树')
      assertNoLaunch(tree.path)
      return git(root, ['worktree', 'remove', tree.path])
    }
  }
}

export async function merge(state: GitSnapshot, action: Extract<GitAction, { type: 'merge' }>) {
  const { root } = state
  const target = local(state, action.target)
  const source = state.refs.find(r => r.ref === action.source && r.kind !== 'tag')
  invariant(source && source.ref !== target.ref, 'validation', '请选择两个不同的分支')
  invariant(source.oid === action.sourceOid && target.oid === action.targetOid, 'conflict', '分支已更新，请重新预览合并')
  invariant(['ff-only', 'no-ff', 'squash'].includes(action.strategy), 'validation', '合并策略无效')
  invariant(!state.cards.some(c => c.collaboration && (c.branch === target.name || (source.kind === 'local' && c.branch === source.name))),
    'conflict', '协同卡片必须通过验收后由引擎合并')
  available(state, target.name)
  if (source.kind === 'local') {
    const srcTree = state.trees.find(t => t.branch === source.name)
    if (srcTree?.main) clean(state)
    else if (srcTree) {
      invariant(!srcTree.locked && srcTree.dirty !== null && !srcTree.slot, 'conflict', '来源工作树被锁定、正在使用或不可读')
      invariant(!srcTree.dirty, 'conflict', '来源工作树有未提交改动，请先处理')
    }
  }
  if (state.current === target.name) clean(state)
  const conflicts = await mergeCheck(root, source.oid, target.oid)
  invariant(!conflicts.length, 'conflict', '存在合并冲突，请先处理 ' + conflicts.join('、'))
  return integrateRefs(root, source, target, action.strategy, state.current === target.name)
}

type PinnedRef = Pick<GitRef, 'name' | 'ref' | 'oid'>

/** Called after an interactive Git preview or a successful card verification. */
export async function integrateRefs(root: string, source: PinnedRef, target: PinnedRef,
  mode: Extract<GitAction, { type: 'merge' }>['strategy'], current: boolean, afterMerge?: (directory: string) => void) {
  const message = 'Merge ' + source.name + ' into ' + target.name
  async function integrate(cwd: string) {
    const strategy = mode === 'squash' ? ['--squash'] : ['--' + mode, '-m', message]
    await git(cwd, ['merge', '--no-edit', '--no-autostash', '--no-overwrite-ignore', ...strategy, source.oid])
    if (mode === 'squash') await git(cwd, ['commit', '-m', 'Squash ' + source.ref + ' into ' + target.name])
  }
  invariant(await git(root, ['rev-parse', '--verify', source.ref]) === source.oid, 'conflict', '来源分支已更新，请重新确认')
  if (current) {
    const head = await git(root, ['symbolic-ref', 'HEAD'])
    invariant(head === target.ref && await git(root, ['rev-parse', 'HEAD']) === target.oid, 'conflict', '合并目标已变化，请重新预览')
    await integrate(root)
    return afterMerge?.(root)
  }
  // 合并到非当前分支时，不在用户的工作区来回 checkout。最后使用旧 OID 原子地更新目标。
  const temp = await mkdtemp(join(tmpdir(), 'zephyr-merge-'))
  const path = join(temp, 'merge')
  try {
    await git(root, ['worktree', 'add', '--detach', path, target.oid])
    try {
      await integrate(path)
      const result = await git(path, ['rev-parse', 'HEAD'])
      invariant(!(await worktrees(root, false)).some(t => t.branch === target.name), 'conflict', '目标分支正在使用中，未更新')
      invariant(await git(root, ['rev-parse', '--verify', source.ref]) === source.oid, 'conflict', '来源分支已更新，请重新确认')
      await git(root, ['update-ref', '-m', message, target.ref, result, target.oid])
      afterMerge?.(path)
    } finally {
      await git(root, ['worktree', 'remove', '--force', path])
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
