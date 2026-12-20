import { invariant } from '../../domain/errors.js'
import type { GitAction, GitSnapshot } from '../../domain/git-manager.js'
import { checkName, clean, requireText } from './guards.js'
import { resolveCommit } from './inspect.js'
import { git } from './runner.js'

type WorkspaceAction = Extract<GitAction, { type: 'stage' | 'unstage' | 'discard' | 'commit' | 'stash' | 'apply' | 'pop' | 'drop' | 'tag' | 'delete-tag' | 'continue' | 'abort' }>

export async function workspace(state: GitSnapshot, a: WorkspaceAction) {
  const { root, files, operation } = state
  switch (a.type) {
    case 'stage':
    case 'unstage': {
      const stage = a.type === 'stage'
      const selected = files.filter(f => (a.path === null || f.path === a.path) && (stage ? f.unstaged || f.conflict : f.staged && !f.conflict))
      invariant(selected.length, 'conflict', '文件状态已经改变，请刷新')
      const input = selected.map(f => f.path).join('\0') + '\0'
      const args = stage ? ['add', '-A'] : state.head ? ['restore', '--staged'] : ['rm', '--cached', '-f']
      return git(root, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input })
    }
    case 'discard': {
      const file = files.find(item => item.path === a.path)
      invariant(file?.unstaged && !file.conflict && file.unstaged !== '?', 'validation', '只允许丢弃已跟踪文件的未暂存改动')
      return git(root, ['restore', '--worktree', '--', file.path])
    }
    case 'commit': {
      invariant(files.some(f => f.staged) || (a.amend === true && state.head), 'validation', '请先暂存要提交的文件')
      const message = requireText(a.message, '提交信息', 16_384)
      return git(root, ['commit', ...(a.amend === true ? ['--amend'] : []), '-F', '-'], { input: message })
    }
    case 'stash': {
      invariant(state.head && files.some(f => f.unstaged !== '?' || a.untracked === true), 'conflict', '没有可保存的修改')
      const note = a.message ? ['-m', requireText(a.message, '备注')] : []
      return git(root, ['stash', 'push', ...(a.untracked === true ? ['--include-untracked'] : []), ...note])
    }
    case 'apply':
    case 'pop':
    case 'drop': {
      const item = state.stashes.find(s => s.oid === a.oid)
      invariant(item, 'conflict', 'Stash 已变化，请刷新')
      if (a.type !== 'drop') clean(state)
      return git(root, ['stash', a.type, item.ref])
    }
    case 'tag': {
      await checkName(root, a.name, 'tags')
      const oid = await resolveCommit(root, a.base)
      return git(root, ['tag', ...(a.message ? ['-m', requireText(a.message, '标签说明', 4096)] : []), a.name, oid])
    }
    case 'delete-tag':
      invariant(state.refs.some(r => r.kind === 'tag' && r.name === a.name), 'not_found', '标签不存在')
      return git(root, ['tag', '-d', '--', a.name])
    case 'continue':
    case 'abort':
      invariant(operation, 'conflict', '没有待处理的 Git 操作')
      return git(root, [operation, '--' + a.type])
  }
}
