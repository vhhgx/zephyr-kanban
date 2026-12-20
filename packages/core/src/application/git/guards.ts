import { invariant } from '../../domain/errors.js'
import type { GitSnapshot } from '../../domain/git-manager.js'
import { runGit } from './runner.js'

export function requireText(value: string, field: string, max = 512): string {
  invariant(typeof value === 'string' && !!value.trim() && value.length <= max && !value.includes('\0'), 'validation', field + '无效')
  return value.trim()
}

export async function checkName(root: string, name: string, kind: 'heads' | 'tags' = 'heads') {
  invariant(requireText(name, '名称') === name && !name.startsWith('-') && name !== 'HEAD', 'validation', '名称不合法')
  const check = await runGit(root, ['check-ref-format', 'refs/' + kind + '/' + name], { accept: [0, 1] })
  invariant(!check.code, 'validation', '名称不符合 Git 引用命名规则')
}

export function local(state: GitSnapshot, name: string) {
  const item = state.refs.find(ref => ref.kind === 'local' && ref.name === name)
  invariant(item && !item.name.startsWith('-'), 'validation', '本地分支不存在或名称无效')
  return item
}

export function remoteRef(state: GitSnapshot, ref: string) {
  const item = state.refs.find(r => r.kind === 'remote' && r.ref === ref)
  invariant(item, 'validation', '请先获取远程分支')
  return item
}

export function clean(state: GitSnapshot) {
  invariant(!state.files.some(f => f.unstaged !== '?'), 'conflict', '工作区有未提交的修改，请先提交或保存到 Stash')
}

export function available(state: GitSnapshot, name: string) {
  invariant(!state.trees.some(t => !t.main && t.branch === name), 'conflict', '该分支已在其他工作树中检出，请打开对应工作树')
}

export function unprotected(state: GitSnapshot, name: string) {
  invariant(state.base !== name, 'conflict', '开发主分支受保护，请先更改项目基线')
  invariant(!state.cards.some(c => c.branch === name), 'conflict', '分支仍关联任务卡片，请先处理关联工作树')
  available(state, name)
}
