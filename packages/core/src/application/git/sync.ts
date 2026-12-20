import { invariant } from '../../domain/errors.js'
import type { GitAction, GitSnapshot } from '../../domain/git-manager.js'
import { checkName, clean, local, remoteRef, requireText } from './guards.js'
import { mergeCheck } from './inspect.js'
import { git } from './runner.js'

function remote(state: GitSnapshot, name: string, push = false) {
  const item = state.remotes.find(r => r.name === name)
  invariant(item && !name.startsWith('-') && !name.includes(':'), 'validation', '远程仓库不存在或名称不合法')
  invariant(!push || !item.pushUrl.includes('\n'), 'conflict', '此远程有多个推送地址，请在终端中确认推送范围')
  return item
}

export async function editRemote(state: GitSnapshot, a: Extract<GitAction, { type: 'add-remote' | 'edit-remote' | 'remove-remote' }>) {
  const name = requireText(a.name, '远程名称')
  invariant(/^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(name) && !name.includes('..'), 'validation', '远程名称不合法')
  if (a.type !== 'add-remote') remote(state, name)
  if (a.type === 'remove-remote') return git(state.root, ['remote', 'remove', name])
  const url = requireText(a.url, '远程地址', 2048)
  const scp = /^[\w.-]+@[\w.-]+:[^:]+$/.test(url)
  let valid = scp
  if (URL.canParse(url)) {
    const parsed = new URL(url)
    valid = /^(https?|ssh):\/\//.test(url) && !!parsed.hostname &&
      !parsed.password && (!parsed.username || parsed.protocol === 'ssh:') && !parsed.search && !parsed.hash
  }
  invariant(valid && !/[\s\\]/.test(url), 'validation', '请使用 HTTPS、HTTP 或 SSH 仓库地址，凭据请保存在本机')
  return git(state.root, ['remote', a.type === 'add-remote' ? 'add' : 'set-url', name, url])
}

type Sync = Extract<GitAction, { type: 'fetch' | 'pull' | 'push' | 'push-tag' | 'delete-remote-branch' }>

export async function sync(state: GitSnapshot, a: Sync, signal?: AbortSignal) {
  const { root } = state
  const network = { network: true, signal }
  const fetchArgs = ['fetch', '--no-recurse-submodules']
  const pushArgs = ['-c', 'push.followTags=false', 'push', '--no-recurse-submodules']
  if (a.type === 'fetch') {
    invariant(state.remotes.length > 0, 'validation', '请先添加远程仓库')
    if (a.remote !== null) remote(state, a.remote)
    return git(root, [...fetchArgs, a.remote ?? '--all'], network)
  }
  if (a.type === 'delete-remote-branch') {
    const item = remoteRef(state, a.ref)
    const name = item.name.split('/')[0]!
    const repo = remote(state, name, true)
    const branch = item.name.slice(name.length + 1)
    invariant(a.confirmation === item.name, 'validation', '请输入完整的远程分支名以确认删除')
    invariant(branch !== repo.head && branch !== state.base, 'conflict', '不可删除远程默认分支或开发主分支')
    const dest = 'refs/heads/' + branch
    // 仅当远端仍是用户看到的提交才可删除。
    return git(root, [...pushArgs, '--force-with-lease=' + dest + ':' + item.oid, name, ':' + dest], network)
  }
  remote(state, a.remote, a.type !== 'pull')
  if (a.type === 'push-tag') {
    const tag = state.refs.find(r => r.kind === 'tag' && r.name === a.name)
    invariant(tag, 'validation', '标签不存在')
    return git(root, [...pushArgs, a.remote, tag.ref + ':' + tag.ref], network)
  }
  await checkName(root, a.branch)
  const dest = 'refs/heads/' + a.branch
  if (a.type === 'push') {
    const branch = local(state, a.name)
    return git(root, [...pushArgs, ...(a.track === true ? ['--set-upstream'] : []), a.remote, branch.ref + ':' + dest], network)
  }
  clean(state)
  invariant(state.current && state.head, 'conflict', '请先检出一个本地分支')
  invariant(['ff-only', 'merge', 'rebase'].includes(a.strategy), 'validation', 'Pull 策略无效')
  const ref = 'refs/remotes/' + a.remote + '/' + a.branch
  // 分开获取与整合，网络等待期间用户仍可能在终端切换分支。
  await git(root, [...fetchArgs, a.remote, dest + ':' + ref], network)
  const head = await git(root, ['rev-parse', 'HEAD'])
  const branch = await git(root, ['symbolic-ref', '--short', 'HEAD'])
  invariant(head === state.head && branch === state.current, 'conflict', '当前分支已变化，仅完成了 Fetch')
  invariant(!(await git(root, ['status', '--porcelain', '-uno'])), 'conflict', '工作区已变化，仅完成了 Fetch')
  const oid = await git(root, ['rev-parse', '--verify', ref])
  if (a.strategy === 'rebase') {
    await git(root, ['rebase', '--no-autostash', '--no-update-refs', oid])
  } else {
    if (a.strategy === 'merge') {
      const conflicts = await mergeCheck(root, oid, head)
      invariant(!conflicts.length, 'conflict', '预计有冲突，已保留本地分支。冲突文件 ' + conflicts.join('、'))
    }
    await git(root, ['merge', '--no-edit', '--no-overwrite-ignore', '--no-autostash', a.strategy === 'ff-only' ? '--ff-only' : '--ff', oid])
  }
  if (a.track === true) return git(root, ['branch', '--set-upstream-to=' + ref, state.current])
  return undefined
}
