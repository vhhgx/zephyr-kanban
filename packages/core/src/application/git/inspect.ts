import { devNull } from 'node:os'
import { isAbsolute, sep } from 'node:path'
import { DomainError, invariant } from '../../domain/errors.js'
import type { GitComparison, GitHistory, GitPatch, GitPatchFile, GitPatchQuery, GitPatchRevision, GitSnapshot } from '../../domain/git-manager.js'
import { git, runGit } from './runner.js'
import { mergePreflight } from './rehearsal.js'

const fullOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const patchFlags = ['--no-ext-diff', '--no-textconv', '--no-color']
const patchLimit = 256 * 1024

/** 接受由选择器返回的完整引用或提交哈希，不接受任意 revspec。 */
export async function resolveCommit(root: string, ref: string): Promise<string> {
  invariant(typeof ref === 'string' && !!ref && !ref.includes('\0') && ref.length < 1024, 'validation', '请选择有效的提交或分支')
  if (!fullOid.test(ref)) {
    invariant(/^refs\/(heads|tags|remotes)\//.test(ref), 'validation', '引用类型无效')
    await git(root, ['check-ref-format', ref])
  }
  return git(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
}

export async function history(root: string, options: {
  ref?: string; exclude?: string; author?: string; search?: string; offset?: number
}): Promise<GitHistory> {
  const { ref, exclude, author, search, offset = 0 } = options
  invariant(Number.isSafeInteger(offset) && offset >= 0, 'validation', '无效的分页位置')
  const args = ['log', '--format=%H%x09%P%x09%ct%x09%an%x09%s', '--date-order', '--max-count=51',
    '--skip=' + offset, '--fixed-strings', '--regexp-ignore-case']
  for (const [flag, value] of [['--author=', author], ['--grep=', search]] as const) {
    if (!value) continue
    invariant(typeof value === 'string' && value.length < 256 && !value.includes('\0'), 'validation', '查询内容无效')
    args.push(flag + value)
  }
  if (ref) args.push(await resolveCommit(root, ref))
  else args.push('--branches', '--remotes', '--tags')
  if (exclude) args.push('^' + await resolveCommit(root, exclude))
  const log = await git(root, [...args, '--'])
  const rows = log.split('\n').filter(Boolean)
  return { more: rows.length > 50, commits: rows.slice(0, 50).map(line => {
    const [oid, parents, date, writer, ...subject] = line.split('\t')
    return { oid: oid!, parents: parents ? parents.split(' ') : [], date: Number(date) * 1000, author: writer ?? '', subject: subject.join(' ') }
  }) }
}

async function patch(root: string, args: string[], limit = patchLimit): Promise<GitPatch> {
  const { out, truncated } = await runGit(root, args, { limit, accept: args.includes('--no-index') ? [0, 1] : [0] })
  return { patch: out, truncated }
}

export async function stagedPatch(root: string): Promise<GitPatch> {
  return patch(root, ['diff', '--cached', ...patchFlags, '--'], 24_000)
}

// --numstat -z uses a separate pair of NUL-delimited paths for renames. Filenames
// themselves may contain tabs, newlines or Git pathspec metacharacters.
async function changeList(root: string, args: string[], signal?: AbortSignal): Promise<GitPatchFile[]> {
  const stats = await git(root, [...args, ...patchFlags, '--find-renames', '--numstat', '-z', '--'], { signal })
  const records = stats.split('\0')
  const files: GitPatchFile[] = []
  for (let i = 0; i < records.length - 1; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i]!)
    invariant(match, 'conflict', '无法读取 Git 文件清单')
    const previousPath = match[3] ? undefined : records[++i]
    const path = match[3] || records[++i]
    invariant(path, 'conflict', 'Git 文件清单缺少路径')
    files.push({ path, ...(previousPath ? { previousPath } : {}),
      additions: match[1] === '-' ? null : Number(match[1]),
      deletions: match[2] === '-' ? null : Number(match[2]) })
  }
  return files
}

type RevisionQuery = Extract<GitPatchQuery, GitPatchRevision>

function literalPath(path: string) {
  invariant(typeof path === 'string' && path && !path.includes('\0') && !isAbsolute(path) &&
    !(sep === '\\' ? path.split(/[\\/]/) : path.split('/')).some(part => !part || part === '.' || part === '..'),
  'validation', '请选择有效的仓库文件')
  return path
}

async function preview(root: string, args: string[], query: RevisionQuery, signal?: AbortSignal): Promise<GitPatch> {
  const offset = query.offset ?? '0'
  invariant(typeof offset === 'string' && /^\d{1,15}$/.test(offset), 'validation', '差异位置无效')
  const paths = query.path === undefined ? [] : [literalPath(query.path)]
  if (query.previousPath !== undefined) {
    invariant(query.path, 'validation', '缺少重命名后的文件路径')
    paths.unshift(literalPath(query.previousPath))
  }
  const { out, truncated, nextOffset } = await runGit(root,
    [...args, ...patchFlags, '--find-renames', '--', ...paths],
    { limit: patchLimit, pageOffset: Number(offset), signal })
  return { patch: out, truncated, ...(nextOffset !== undefined ? { nextOffset } : {}) }
}

export async function inspectPatch(state: Pick<GitSnapshot, 'root' | 'files' | 'stashes'>, query: GitPatchQuery, signal?: AbortSignal): Promise<GitPatch> {
  const root = state.root
  switch (query.kind) {
    case 'commit': {
      invariant(typeof query.oid === 'string' && fullOid.test(query.oid), 'validation', '无效提交')
      const args = ['show', '--first-parent', query.oid]
      const [page, fileList] = await Promise.all([
        preview(root, [...args, query.path ? '--format=' : '--format=fuller', '-p'], query, signal),
        query.path === undefined && !query.offset ? changeList(root, [...args, '--format='], signal) : undefined,
      ])
      return fileList ? { ...page, fileList } : page
    }
    case 'compare': {
      invariant(typeof query.sourceOid === 'string' && fullOid.test(query.sourceOid) &&
        typeof query.targetOid === 'string' && fullOid.test(query.targetOid), 'validation', '请选择有效的比较版本')
      return preview(root, ['diff', query.targetOid + '...' + query.sourceOid], query, signal)
    }
    case 'stash': {
      const item = state.stashes.find(s => s.oid === query.oid)
      invariant(item, 'not_found', 'Stash 已改变，请刷新')
      return patch(root, ['stash', 'show', '-u', '-p', ...patchFlags, item.ref])
    }
    case 'staged':
    case 'unstaged': {
      const file = state.files.find(f => f.path === query.path)
      invariant(file && file[query.kind], 'not_found', '文件状态已变化，请刷新')
      if (file.unstaged === '?' && query.kind === 'unstaged') {
        return patch(root, ['diff', '--no-index', ...patchFlags, '--', devNull, file.path])
      }
      return patch(root, ['diff', ...patchFlags, ...(query.kind === 'staged' ? ['--cached'] : []), '--', file.path])
    }
    default: throw new DomainError('validation', '不支持的差异类型')
  }
}

export async function mergeCheck(root: string, sourceOid: string, targetOid: string) {
  const result = await runGit(root, ['merge-tree', '--write-tree', '--name-only', '-z', targetOid, sourceOid], { accept: [0, 1] })
  if (!result.code) return []
  const paths = result.out.split('\0\0')[0]!.split('\0').slice(1).filter(Boolean)
  return paths.length ? paths : ['Git 无法自动合并这两个版本']
}

export async function compare(root: string, source: string, target: string, signal?: AbortSignal): Promise<GitComparison> {
  const [sourceOid, targetOid] = await Promise.all([resolveCommit(root, source), resolveCommit(root, target)])
  const range = targetOid + '...' + sourceOid
  const [counts, checks, fileList, changes, log] = await Promise.all([
    git(root, ['rev-list', '--count', '--left-right', range, '--']),
    mergePreflight(root, sourceOid, { name: target.replace(/^refs\/heads\//, ''), oid: targetOid }, signal),
    changeList(root, ['diff', range], signal),
    preview(root, ['diff', range], { kind: 'compare', sourceOid, targetOid }, signal),
    history(root, { ref: sourceOid, exclude: targetOid }),
  ])
  const [behind, ahead] = counts.split(/\s+/)
  let additions = 0
  let deletions = 0
  for (const file of fileList) {
    additions += file.additions ?? 0
    deletions += file.deletions ?? 0
  }
  return { sourceOid, targetOid, count: Number(ahead), fastForward: behind === '0', ...checks,
    additions, deletions, files: fileList.length, fileList, commits: log.commits, ...changes }
}
