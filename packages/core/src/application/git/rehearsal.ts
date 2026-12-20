import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  BranchVersion, GitMergeImpact, GitRestoreCheck, IntegrationPlan, IntegrationSelection, IntegrationStep,
} from '../../domain/git-manager.js'
import { invariant } from '../../domain/errors.js'
import { git, runGit } from './runner.js'
import { parseStatus, rootOf, stashList, statusArgs } from './snapshot.js'

const identity = {
  GIT_AUTHOR_NAME: 'Zephyr Preview', GIT_AUTHOR_EMAIL: 'preview@localhost',
  GIT_COMMITTER_NAME: 'Zephyr Preview', GIT_COMMITTER_EMAIL: 'preview@localhost',
}
type Plumbing = { env: NodeJS.ProcessEnv; signal?: AbortSignal | undefined }

// A dry run may hash the user's uncommitted work. Never put these blobs in the
// real repository, refresh its index, move a ref, invoke hooks or create a stash.
async function isolated<T>(root: string, signal: AbortSignal | undefined, run: (options: Plumbing) => Promise<T>) {
  const objects = await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], { signal })
  const temp = await mkdtemp(join(tmpdir(), 'zephyr-preflight-'))
  try {
    const store = join(temp, 'objects')
    await mkdir(store)
    return await run({ signal, env: {
      ...identity, GIT_INDEX_FILE: join(temp, 'index'), GIT_OBJECT_DIRECTORY: store,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects),
      GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: join(temp, 'noop'),
      GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'false',
      GIT_CONFIG_KEY_2: 'core.splitIndex', GIT_CONFIG_VALUE_2: 'false',
    } })
  } finally { await rm(temp, { recursive: true, force: true }) }
}

async function virtualCommit(root: string, tree: string, parents: string[], options: Plumbing) {
  return git(root, ['commit-tree', tree, ...parents.flatMap(oid => ['-p', oid]), '-m', 'Zephyr local integration preview'], options)
}

async function mergeTrees(root: string, left: string, right: string, options: Plumbing) {
  const result = await runGit(root, ['merge-tree', '--write-tree', '--name-only', '-z', left, right], { ...options, accept: [0, 1] })
  const [tree, ...paths] = result.out.split('\0\0')[0]!.split('\0')
  const conflicts = result.code ? paths.filter(Boolean) : []
  if (result.code && !conflicts.length) conflicts.push('Git 无法自动合并这两个版本')
  invariant(tree && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree), 'conflict', 'Git 未返回预检结果')
  return { tree, conflicts }
}

async function changed(root: string, from: string, to: string, options: Plumbing) {
  const result = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', from, to, '--'], options)
  return result.split('\0').filter(Boolean)
}

/** Check directory/file collisions too (e.g. local foo vs incoming foo/bar). */
function intersections(local: string[], incoming: string[]) {
  const exact = new Set(incoming)
  const ancestors = new Set<string>()
  function parents(file: string, visit: (parent: string) => void) {
    for (let pos = file.indexOf('/'); pos > 0; pos = file.indexOf('/', pos + 1)) visit(file.slice(0, pos))
  }
  for (const file of incoming) parents(file, dir => ancestors.add(dir))
  return local.filter(file => {
    let hit = exact.has(file) || ancestors.has(file)
    parents(file, dir => { if (exact.has(dir)) hit = true })
    return hit
  })
}

// stash apply uses the original HEAD as the base, not the tip of the branch
// after integration. Give both synthetic tips exactly that common parent.
async function checkRestore(root: string, base: string, mergedTree: string, savedTree: string, options: Plumbing) {
  const local = await changed(root, base, savedTree, options)
  const overlap = intersections(local, await changed(root, base, mergedTree, options))
  const left = await virtualCommit(root, mergedTree, [base], options)
  const right = await virtualCommit(root, savedTree, [base], options)
  const { conflicts } = await mergeTrees(root, left, right, options)
  return { files: local.length, overlap, conflicts }
}

async function localImpact(root: string, target: BranchVersion, mergedTree: string | null, options: Plumbing): Promise<GitMergeImpact | undefined> {
  const impact: GitMergeImpact = { collisions: [], checks: [] }
  const { signal } = options
  try {
    // Read the actual index here. All simulated writes below use a private copy.
    const { current, head, files } = parseStatus(await git(root, statusArgs, { signal }))
    if (current !== target.name) return
    if (head !== target.oid) return { ...impact, warning: '目标分支已变化，请刷新后重试' }
    const tracked = files.filter(f => f.unstaged !== '?')
    const saved = (await stashList(root)).filter(s => s.subject.endsWith('Zephyr · ' + target.name + ' · 合并前保存'))
    if (!mergedTree || files.some(f => f.conflict)) {
      if (tracked.length || saved.length || files.some(f => !f.path.startsWith('.zephyr/')))
        impact.warning = '请先处理当前冲突，再检查本地改动能否恢复'
      return impact
    }
    const incoming = await changed(root, head, mergedTree, options)
    impact.collisions = intersections(files.filter(f => f.unstaged === '?').map(f => f.path), incoming)
    if (tracked.length) {
      const check: GitRestoreCheck = { files: tracked.length, overlap: intersections(tracked.map(f => f.path), incoming), conflicts: [] }
      impact.checks.push(check)
      try {
        const index = await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], { signal })
        await copyFile(index, options.env.GIT_INDEX_FILE!)
        await git(root, ['add', '-u', '--'], options)
        const tree = await git(root, ['write-tree'], options)
        const result = await checkRestore(root, head, mergedTree, tree, options)
        Object.assign(check, result, { files: tracked.length })
        if (result.files !== tracked.length) check.error = '部分改动只在暂存区，请单独核对暂存和工作区版本'
      } catch {
        signal?.throwIfAborted()
        check.error = '无法完整模拟恢复，请先备份并核对本地改动'
      }
    }
    // Show only explicitly marked saves for this target. An unrelated personal
    // stash must not be inferred to be part of this merge.
    for (const { ref, oid } of saved.slice(0, 3)) {
      const base = await git(root, ['rev-parse', oid + '^1'], options)
      const tree = await git(root, ['rev-parse', oid + '^{tree}'], options)
      impact.checks.push({ stash: { ref, oid }, ...await checkRestore(root, base, mergedTree, tree, options) })
    }
    if (saved.length > 3) impact.warning = '仅检查最近 3 条合并前保存记录，其余请在 Stash 中逐条检查'
  } catch {
    signal?.throwIfAborted()
    impact.warning = '未能检查本地改动的恢复风险，请先检查 Git 工作区'
  }
  return impact
}

export async function mergePreflight(root: string, source: string, target: BranchVersion, signal?: AbortSignal) {
  return isolated(root, signal, async options => {
    const { tree, conflicts } = await mergeTrees(root, target.oid, source, options)
    const impact = await localImpact(root, target, conflicts.length ? null : tree, options)
    return { conflicts, ...(impact ? { impact } : {}) }
  })
}

/** Recheck the selected stash against the actual HEAD after the merge. */
export async function previewStash(root: string, id: string, signal?: AbortSignal): Promise<GitMergeImpact> {
  const stash = (await stashList(root)).find(item => item.oid === id)
  invariant(stash, 'conflict', 'Stash 已改变，请刷新')
  const { head, files } = parseStatus(await git(root, statusArgs, { signal }))
  invariant(head, 'conflict', '当前没有可恢复到的提交')
  return isolated(root, signal, async options => {
    const base = await git(root, ['rev-parse', stash.oid + '^1'], options)
    const tree = await git(root, ['rev-parse', head + '^{tree}'], options)
    const savedTree = await git(root, ['rev-parse', stash.oid + '^{tree}'], options)
    const result = await checkRestore(root, base, tree, savedTree, options)
    const paths = await changed(root, base, stash.oid, options)
    const extra = await runGit(root, ['rev-parse','--quiet','--verify',stash.oid + '^3'], { ...options, accept:[0,1] })
    if (!extra.code) {
      const untracked = await git(root, ['ls-tree','-r','--name-only','-z',extra.out.trim()], options)
      const restored = untracked.split('\0').filter(Boolean)
      paths.push(...restored)
      result.files += restored.length
      const tracked = await git(root, ['ls-tree','-r','--name-only','-z',head], options)
      result.conflicts.push(...intersections(restored, tracked.split('\0').filter(Boolean)))
    }
    const check = { ...result, stash:{ oid:stash.oid, ref:stash.ref } }
    return { checks:[check], collisions:intersections(files.filter(f => f.unstaged === '?').map(f => f.path), paths),
      ...(files.some(f => f.unstaged !== '?') ? { warning:'按当前提交预检。请先保存工作区改动后再恢复。' } : {}) }
  })
}

export async function checkVersions(root: string, selection: IntegrationSelection, signal?: AbortSignal) {
  invariant(selection && Array.isArray(selection.sources) && selection.sources.length <= 32,
    'validation', '一次最多可选择 32 个来源分支')
  const seen = new Set<string>()
  const checked: BranchVersion[] = []
  for (const entry of [selection.target, ...selection.sources]) {
    invariant(entry && typeof entry.name === 'string' && entry.name && entry.name.length < 1024 &&
      !entry.name.includes('\0') && !seen.has(entry.name), 'validation', '请选择不重复的本地分支')
    const name = entry.name
    seen.add(name)
    const ref = 'refs/heads/' + name
    await git(root, ['check-ref-format', ref], { signal })
    const { code, out } = await runGit(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref], { signal, accept: [0, 1] })
    invariant(!code && out.trim() === entry.oid, 'conflict', '分支 ' + name + ' 已变化，请刷新后重新预检')
    checked.push({ name, oid: out.trim() })
  }
  return { target: checked[0]!, sources: checked.slice(1) }
}

async function combine(root: string, selection: IntegrationSelection, options: Plumbing) {
  let tip = selection.target.oid
  let blocked = false
  const steps: IntegrationStep[] = []
  for (const source of selection.sources) {
    const step: IntegrationStep = { ...source, state: 'skipped', conflicts: [], fastForward: false }
    steps.push(step)
    if (blocked) continue
    const counts = await git(root, ['rev-list', '--count', '--left-right', tip + '...' + source.oid, '--'], options)
    const [behind, ahead] = counts.split(/\s+/).map(Number)
    if (!ahead) {
      // The cumulative preview may contain this commit only through another
      // selected branch. Count it as integrated only once the real target does.
      const included = tip === selection.target.oid || !(await runGit(root,
        ['merge-base', '--is-ancestor', source.oid, selection.target.oid], { ...options, accept: [0, 1] })).code
      step.state = included ? 'included' : 'covered'
      continue
    }
    if (!behind) {
      step.fastForward = true
      step.state = 'ready'
      tip = source.oid
      continue
    }
    const { tree, conflicts } = await mergeTrees(root, tip, source.oid, options)
    if (conflicts.length) {
      step.conflicts = conflicts
      step.state = 'conflict'
      blocked = true
    } else {
      step.state = 'ready'
      tip = await virtualCommit(root, tree, [tip, source.oid], options)
    }
  }
  return { steps, tip, blocked }
}

export async function rehearseIntegration(path: string, value: IntegrationSelection, signal?: AbortSignal): Promise<IntegrationPlan> {
  const root = await rootOf(path, signal)
  invariant(root, 'validation', '当前目录不是 Git 仓库')
  const selection = await checkVersions(root, value, signal)
  return isolated(root, signal, async options => {
    const { steps, tip, blocked } = await combine(root, selection, options)
    const tree = blocked ? null : await git(root, ['rev-parse', tip + '^{tree}'], options)
    const impact = await localImpact(root, selection.target, tree, options)
    await checkVersions(root, selection, signal)
    return { target: selection.target, steps, ...(impact ? { impact } : {}) }
  })
}

/** Only an explicit preview checkout needs Git objects in the real object store.
 * This never writes a local branch, and never includes uncommitted files. */
export async function integrationTip(root: string, value: IntegrationSelection) {
  const selection = await checkVersions(root, value)
  const { tip, blocked } = await combine(root, selection, { env: identity })
  invariant(!blocked, 'conflict', '所选分支存在冲突，请先查看合并引导')
  await checkVersions(root, selection)
  return { ...selection, tip }
}
