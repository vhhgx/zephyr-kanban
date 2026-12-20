import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GitService, executeGitAction, gitCompare, gitHistory, gitPatch, gitSnapshot, initializeGitRepository, previewStash, rehearseIntegration,
  type GitAction, type GitProjectContext, type GitSnapshot,
} from '../src/index.js'
import { withGitLock } from '../src/application/git/runner.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function run(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function configure(path: string) {
  run(path, 'config', 'user.name', 'Zephyr Test')
  run(path, 'config', 'user.email', 'zephyr@example.org')
  run(path, 'config', 'commit.gpgSign', 'false')
}

function commit(cwd: string, path: string, value: string) {
  writeFileSync(join(cwd, path), value)
  run(cwd, 'add', '--', path)
  run(cwd, 'commit', '-m', 'change ' + path)
}

function fixture(empty = false) {
  const dir = mkdtempSync(join(tmpdir(), 'git-manager-'))
  dirs.push(dir)
  const root = join(dir, 'repo')
  run(dir, 'init', '-b', 'main', root)
  configure(root)
  if (!empty) commit(root, 'notes', 'initial\n')
  const info: ReturnType<GitProjectContext['read']> = { cards: [], active: 0, devBranch: null }
  const project: GitProjectContext = {
    read: () => info,
    setDev: name => { info.devBranch = name },
    clearTree: name => { info.cards = info.cards.filter(c => c.branch !== name) },
  }
  const state = async () => (await gitSnapshot(root, info))!
  const apply = async (action: GitAction, before?: GitSnapshot) => {
    await executeGitAction(root, project, (before ?? await state()).version, action)
  }
  const remote = () => {
    const bare = join(dir, 'remote')
    run(dir, 'init', '--bare', '-b', 'main', bare)
    run(root, 'remote', 'add', 'origin', bare)
    run(root, 'push', '-u', 'origin', 'main')
    const other = join(dir, 'other')
    run(dir, 'clone', bare, other)
    configure(other)
    return { other, bare }
  }
  return { dir, root, info, state, apply, remote, project }
}

const newBranch = (name: string, mode: 'branch' | 'switch' | 'worktree' = 'branch'): GitAction =>
  ({ type: 'create', base: 'refs/heads/main', mode, name, track: false })

describe('project Git manager', () => {
  it('distinguishes restoration conflicts from branch conflicts without writing the index, objects, refs or stashes', async () => {
    const { root, apply } = fixture()
    commit(root, 'overlap', 'old\n2\n3\n4\n5\n6\n7\n8\n9\n10\n')
    run(root, 'switch', '-c', 'fix')
    commit(root, 'notes', 'change on fix\n')
    commit(root, 'overlap', 'fixed\n2\n3\n4\n5\n6\n7\n8\n9\n10\n')
    commit(root, 'new file', 'included\n')
    run(root, 'switch', 'main')
    writeFileSync(join(root, 'notes'), 'local staged\n')
    run(root, 'add', 'notes')
    writeFileSync(join(root, 'notes'), 'local edited again\n')
    writeFileSync(join(root, 'overlap'), 'old\n2\n3\n4\n5\n6\n7\n8\n9\nlocal\n')
    writeFileSync(join(root, 'new file'), 'my untracked file\n')
    const before = () => [run(root, 'show-ref'), run(root, 'ls-files', '-s'), run(root, 'diff'),
      run(root, 'count-objects'), run(root, 'stash', 'list'), readFileSync(join(root, '.git/index'))]
    const original = before()
    const preview = () => gitCompare(root, 'refs/heads/fix', 'refs/heads/main')
    const first = await preview()
    expect(first.conflicts).toEqual([])
    expect(first.impact).toEqual({ collisions:['new file'], checks:[
      { files: 2, overlap: ['notes','overlap'], conflicts:['notes'] },
    ] })
    expect(before()).toEqual(original)
    await apply({ type:'stash', message:'Zephyr · main · 合并前保存', untracked:false })
    const saved = await preview()
    expect(saved.impact?.checks[0]).toMatchObject({ conflicts:['notes'], stash:{ oid:run(root, 'rev-parse','refs/stash') } })
    expect(saved.impact?.collisions).toEqual(['new file'])
    expect(readFileSync(join(root, 'new file'),'utf8')).toBe('my untracked file\n')
    rmSync(join(root,'new file'))
    run(root,'merge','--ff-only','fix')
    const oid = run(root,'rev-parse','refs/stash')
    const after = before()
    const check = await previewStash(root, oid)
    expect(check.checks[0]).toMatchObject({ conflicts:['notes'], files:2, overlap:['notes','overlap'] })
    expect(before()).toEqual(after)
    expect(() => run(root,'stash','apply','stash@{0}')).toThrow()
    expect(run(root,'diff','--name-only','--diff-filter=U')).toBe(check.checks[0]!.conflicts.join('\n'))
    expect(run(root,'rev-parse','refs/stash')).toBe(oid)
  })

  it('checks saved untracked files against both the current worktree and the new target', async () => {
    const { root } = fixture()
    writeFileSync(join(root,'incoming'),'x')
    writeFileSync(join(root,'existing'),'y')
    run(root,'stash','push','--include-untracked')
    const oid = run(root,'rev-parse','refs/stash')
    expect((await previewStash(root,oid)).checks[0]).toMatchObject({files:2,conflicts:[]})
    commit(root,'incoming','on main')
    writeFileSync(join(root,'existing'),'locally recreated')
    const check = await previewStash(root,oid)
    expect(check.checks[0]?.conflicts).toEqual(['incoming'])
    expect(check.collisions).toEqual(['existing'])
    expect(readFileSync(join(root,'existing'),'utf8')).toBe('locally recreated')
    run(root,'stash','drop')
    await expect(previewStash(root,oid)).rejects.toThrow('Stash 已改变')
  })

  it('does not count a commit carried by an earlier selected branch as already integrated', async () => {
    const { root } = fixture()
    const version = (name: string) => ({ name, oid:run(root,'rev-parse','refs/heads/' + name) })
    const target = version('main')
    run(root,'switch','-c','first')
    commit(root,'one','1')
    run(root,'switch','-c','both')
    commit(root,'two','2')
    run(root,'switch','main')
    const sources = [version('both'), version('first')]
    const res = await rehearseIntegration(root,{target,sources})
    expect(res.steps.map(s => s.state)).toEqual(['ready','covered'])
    run(root,'merge','--ff-only','both')
    const done = await rehearseIntegration(root,{target:version('main'),sources})
    expect(done.steps.map(s => s.state)).toEqual(['included','included'])
  })

  it('checks the cumulative result in source order, rejects moved refs and stops at the first conflict', async () => {
    const { root } = fixture()
    const version = (name: string) => ({ name, oid:run(root,'rev-parse','refs/heads/' + name) })
    const target = version('main')
    for (const name of ['a','b','c','d']) {
      run(root,'switch','-c',name,'main')
      commit(root, name === 'b' || name === 'c' ? 'shared' : name, name + '\n')
    }
    run(root,'switch','main')
    const before = run(root,'count-objects')
    const sources = ['a','b','c','d'].map(version)
    const res = await rehearseIntegration(root, { target, sources })
    expect(res.steps.map(s => s.state)).toEqual(['ready','ready','conflict','skipped'])
    expect(res.steps[2]?.conflicts).toEqual(['shared'])
    expect(run(root,'count-objects')).toBe(before)
    expect(run(root,'worktree','list','--porcelain').match(/worktree /g)).toHaveLength(1)
    expect(version('main')).toEqual(target)
    await expect(rehearseIntegration(root, { target, sources:[target] })).rejects.toThrow('不重复')
    await expect(rehearseIntegration(root, { target, sources:[{ name:'main~1', oid:target.oid }] })).rejects.toThrow()
    run(root,'merge','--ff-only','a')
    await expect(rehearseIntegration(root, { target, sources })).rejects.toThrow('刷新')
    const updated = await rehearseIntegration(root, { target:version('main'), sources:sources.slice(0,2) })
    expect(updated.steps.map(s => s.state)).toEqual(['included','ready'])
  })

  it('rejects initialization in nested, active or damaged repositories', async () => {
    const { dir, root, info, project } = fixture()
    const child = join(root, 'child')
    mkdirSync(child)
    await expect(initializeGitRepository(child, project)).rejects.toThrow('子目录')
    info.active = 1
    await expect(initializeGitRepository(dir, project)).rejects.toThrow('Agent')
    info.active = 0
    mkdirSync(join(dir, '.git'))
    await expect(gitSnapshot(dir, info)).rejects.toThrow('已有 .git')
    await expect(initializeGitRepository(dir, project)).rejects.toThrow('已有 .git')
  })

  it('separates HEAD, base, upstream and worktree ownership, and locks shared repositories', async () => {
    const { dir, root, info, apply, state } = fixture()
    expect(await gitSnapshot(dir, info)).toBeNull()
    await apply(newBranch('dev', 'switch'))
    expect(await state()).toMatchObject({ current: 'dev', base: 'main', devBranch: null })
    await apply({ type: 'dev', name: 'dev' })
    await apply({ type: 'switch', name: 'main' })
    expect(await state()).toMatchObject({ current: 'main', base: 'dev', devBranch: 'dev' })
    await expect(apply({ type: 'delete', name: 'dev', confirmation: 'dev' })).rejects.toThrow('受保护')
    await apply({ type: 'dev', name: null })
    await apply({ type: 'rename', name: 'dev', next: 'feature/test' })
    await apply({ type: 'worktree', name: 'feature/test' })
    const tree = (await state()).trees.find(t => t.managed)!
    expect(tree).toMatchObject({ branch: 'feature/test', dirty: false })
    expect(run(root, 'status', '--porcelain')).toBe('')
    await withGitLock(root, async () => {
      expect(() => new GitService().commitAll(tree.path, 'fail')).toThrow('正在执行')
      await expect(apply({ type: 'switch', name: 'main' })).rejects.toThrow('正在执行')
    })
    await expect(apply({ type: 'switch', name: 'feature/test' })).rejects.toThrow('其他工作树')
    writeFileSync(join(tree.path, 'untracked'), 'keep me')
    await expect(apply({ type: 'remove-worktree', name: 'feature/test' })).rejects.toThrow('没有改动')
    rmSync(join(tree.path, 'untracked'))
    info.cards.push({ branch: 'feature/test', id: 'x', title: '', number: 1, running: false })
    await expect(apply({ type: 'delete', name: 'feature/test' })).rejects.toThrow('卡片')
    await apply({ type: 'remove-worktree', name: 'feature/test' })
    expect(info.cards).toEqual([])
    await apply({ type: 'delete', name: 'feature/test' })
    expect((await state()).refs.map(r => r.name)).toEqual(['main'])
  })

  it('supports unborn branches, literal paths, partial staging and only discards unstaged edits', async () => {
    const { root, apply, state } = fixture(true)
    const path = '测试 [a] file.txt'
    writeFileSync(join(root, path), 'first\n')
    writeFileSync(join(root, '测试 a file.txt'), 'not included')
    expect(await state()).toMatchObject({ current: 'main', head: null })
    expect((await gitPatch(await state(), { kind: 'unstaged', path })).patch).toContain('+first')
    await apply({ type: 'stage', path })
    expect((await state()).files.filter(f => !!f.staged)).toHaveLength(1)
    await apply({ type: 'unstage', path })
    await apply({ type: 'stage', path: null })
    await apply({ type: 'commit', message: 'start', amend: false })
    writeFileSync(join(root, path), 'second\n')
    await apply({ type: 'stage', path })
    writeFileSync(join(root, path), 'third\n')
    const before = await state()
    expect(before.files[0]).toMatchObject({ staged: 'M', unstaged: 'M' })
    expect((await gitPatch(before, { kind: 'staged', path })).patch).toContain('+second')
    expect((await gitPatch(before, { kind: 'unstaged', path })).patch).toContain('+third')
    await apply({ type: 'discard', path }, before)
    expect(readFileSync(join(root, path), 'utf8')).toBe('second\n')
    await apply({ type: 'unstage', path: null })
    await apply({ type: 'stage', path: null })
    await apply({ type: 'commit', message: 'new title', amend: true })
    const { commits } = await gitHistory(root, { ref: 'refs/heads/main', search: 'title', author: 'zephyr' })
    expect(commits).toHaveLength(1)
    expect((await gitPatch(await state(), { kind: 'commit', oid: commits[0]!.oid })).patch).toContain('+second')
    await expect(apply({ type: 'stage', path: '../outside' })).rejects.toThrow('状态')
  })

  it('saves, inspects and restores stashes, creates annotated tags and branches from tags', async () => {
    const { root, state, apply } = fixture()
    writeFileSync(join(root, 'new'), 'data')
    await apply({ type: 'stash', message: 'test', untracked: true })
    const item = (await state()).stashes[0]!
    expect((await gitPatch(await state(), { kind: 'stash', oid: item.oid })).patch).toContain('+data')
    await apply({ type: 'apply', oid: item.oid })
    await apply({ type: 'drop', oid: item.oid })
    await apply({ type: 'stash', message: '', untracked: true })
    await apply({ type: 'pop', oid: (await state()).stashes[0]!.oid })
    expect((await state()).stashes).toEqual([])
    await apply({ type: 'tag', name: 'v1.0', message: 'test tag', base: 'refs/heads/main' })
    const tagged = (await state()).refs.find(r => r.ref === 'refs/tags/v1.0')
    expect(tagged?.commitOid).toBe(run(root, 'rev-parse', 'main'))
    expect(tagged?.oid).not.toBe(tagged?.commitOid)
    await apply({ type: 'create', name: 'release', base: 'refs/tags/v1.0', mode: 'branch', track: false })
    await apply({ type: 'delete-tag', name: 'v1.0' })
    expect(run(root, 'rev-parse', 'release')).toBe(run(root, 'rev-parse', 'main'))
  })

  it('lists all 41 paths even when the third diff fills the preview, and pages the original revision without data loss', async () => {
    const { root, state } = fixture()
    run(root, 'checkout', '-b', 'topic')
    const paths = Array.from({ length: 41 }, (_, i) => i === 2 ? '02.js.map' : String(i).padStart(2, '0') + '.txt')
    const huge = '中文🙂a'.repeat(62_000)
    for (const path of paths) writeFileSync(join(root, path), (path === '02.js.map' ? huge : path) + '\n')
    run(root, 'add', '.')
    run(root, 'commit', '-m', 'many files')
    const diff = await gitCompare(root, 'refs/heads/topic', 'refs/heads/main')
    expect(diff).toMatchObject({ files: 41, additions: 41, deletions: 0, truncated: true })
    expect(diff.fileList.map(f => f.path)).toEqual(paths)
    expect(diff.patch.match(/^diff --git /gm)).toHaveLength(3)
    const { sourceOid, targetOid } = diff
    const comparison = { kind: 'compare', sourceOid, targetOid } as const
    const revision = { kind: 'commit', oid: sourceOid } as const
    commit(root, '40.txt', 'new branch tip\n')
    const snapshot = await state()
    const history = await gitPatch(snapshot, revision)
    expect(history.fileList).toEqual(diff.fileList)
    for (const query of [comparison, revision]) {
      const last = await gitPatch(snapshot, { ...query, path: '40.txt' })
      expect(last.patch).toContain('+40.txt')
      expect(last.patch).not.toContain('new branch tip')
      expect(last.patch).not.toContain('02.js.map')
      expect(last.truncated).toBe(false)
    }
    for (const path of ['', '02.js.map']) {
      const query = path ? { ...comparison, path } : comparison
      let page = path ? await gitPatch(snapshot, query) : diff
      let text = page.patch
      expect(page.truncated).toBe(true)
      while (page.truncated) {
        expect(page.nextOffset).toBe(Buffer.byteLength(text))
        expect(page.patch.length).toBeGreaterThan(0)
        page = await gitPatch(snapshot, { ...query, offset: String(page.nextOffset) })
        text += page.patch
      }
      const raw = execFileSync('git', ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames',
        targetOid + '...' + sourceOid, '--', ...(path ? [path] : [])], { cwd: root, encoding: 'utf8' })
      expect(text === raw).toBe(true)
    }
  })

  it('keeps renames, binary changes and literal paths in sync with the Git file list', async () => {
    const { root, state } = fixture()
    run(root, 'config', 'diff.renames', 'false')
    run(root, 'checkout', '-b', 'topic')
    const name = process.platform === 'win32' ? '改名 文件' : '改名 文件\t第二列\n末行'
    run(root, 'mv', 'notes', name)
    writeFileSync(join(root, 'bin'), Buffer.from([0, 1, 2]))
    writeFileSync(join(root, '[a].txt'), 'literal\n')
    writeFileSync(join(root, 'a.txt'), 'pattern\n')
    run(root, 'add', '.')
    run(root, 'commit', '-m', 'change paths')
    const diff = await gitCompare(root, 'refs/heads/topic', 'refs/heads/main')
    expect(diff).toMatchObject({ files: 4, additions: 2, deletions: 0 })
    expect(diff.fileList).toContainEqual({ path: name, previousPath: 'notes', additions: 0, deletions: 0 })
    expect(diff.fileList).toContainEqual({ path: 'bin', additions: null, deletions: null })
    const snapshot = await state()
    for (const query of [{ kind: 'compare', sourceOid: diff.sourceOid, targetOid: diff.targetOid },
      { kind: 'commit', oid: diff.sourceOid }] as const) {
      const moved = await gitPatch(snapshot, { ...query, path: name, previousPath: 'notes' })
      expect(moved.patch).toContain('rename from notes')
      const file = await gitPatch(snapshot, { ...query, path: '[a].txt' })
      expect(file.patch).toContain('+literal')
      expect(file.patch).not.toContain('+pattern')
    }
  })

  it.each(['ff-only', 'no-ff', 'squash'] as const)('previews a %s merge and keeps the original checkout', async strategy => {
    const { root, state, apply } = fixture()
    await apply(newBranch('feature', 'switch'))
    commit(root, 'new', 'first\nsecond\n')
    if (strategy === 'squash') await apply({ type: 'switch', name: 'main' })
    const before = await state()
    const source = 'refs/heads/feature'
    const diff = await gitCompare(root, source, 'refs/heads/main')
    expect(diff).toMatchObject({ files: 1, additions: 2, count: 1, fastForward: true, conflicts: [] })
    expect(diff.patch).toContain('+second')
    await apply({ type: 'merge', source, target: 'main', sourceOid: diff.sourceOid, targetOid: diff.targetOid, strategy })
    expect((await state()).current).toBe(before.current)
    expect((await state()).trees).toHaveLength(1)
    const { commits } = await gitHistory(root, { ref: 'refs/heads/main' })
    expect(commits[0]?.parents).toEqual(strategy === 'no-ff' ? [diff.targetOid, diff.sourceOid] : [diff.targetOid])
    expect(commits.at(-1)?.parents).toEqual([])
    expect(run(root, 'show', 'main:new')).toBe('first\nsecond')
    expect(run(root, 'rev-list', '--count', 'main')).toBe(strategy === 'no-ff' ? '3' : '2')
  })

  it('rejects conflicts before checkout, stale previews, invalid revisions and active agents', async () => {
    const { root, info, state, apply } = fixture()
    const before = await state()
    await apply(newBranch('feature', 'switch'))
    commit(root, 'notes', 'left\n')
    await apply({ type: 'switch', name: 'main' })
    commit(root, 'notes', 'right\n')
    const source = 'refs/heads/feature'
    const diff = await gitCompare(root, source, 'refs/heads/main')
    expect(diff.conflicts).toEqual(['notes'])
    await expect(apply({ type: 'merge', source, target: 'main', sourceOid: diff.sourceOid, targetOid: diff.targetOid, strategy: 'no-ff' })).rejects.toThrow('notes')
    expect(run(root, 'status', '--porcelain')).toBe('')
    await expect(apply({ type: 'switch', name: 'feature' }, before)).rejects.toThrow('仓库已变化')
    await expect(apply(newBranch('--bad'))).rejects.toThrow('名称')
    await expect(gitHistory(root, { ref: '--all' })).rejects.toThrow('引用')
    info.active = 1
    await expect(apply(newBranch('busy'))).rejects.toThrow('Agent')
  })

  it('fetches all, tracks remote-only branches, pulls, publishes, and deletes with a lease', async () => {
    const { root, state, apply, remote } = fixture()
    const { other, bare } = remote()
    run(other, 'switch', '-c', 'topic')
    commit(other, 'feature', 'topic')
    run(other, 'push', '-u', 'origin', 'topic')
    await apply({ type: 'fetch', remote: null })
    const ref = 'refs/remotes/origin/topic'
    await apply({ type: 'create', name: 'topic', base: ref, mode: 'switch', track: true })
    const topic = async () => (await state()).refs.find(r => r.ref === 'refs/heads/topic')
    expect(await topic()).toMatchObject({ upstream: ref, behind: 0 })
    commit(other, 'feature', 'more')
    run(other, 'push')
    await apply({ type: 'fetch', remote: 'origin' })
    expect((await topic())?.behind).toBe(1)
    await apply({ type: 'pull', strategy: 'ff-only', remote: 'origin', branch: 'topic', track: true })
    expect(readFileSync(join(root, 'feature'), 'utf8')).toBe('more')
    await apply({ type: 'upstream', name: 'topic', upstream: null })
    expect((await topic())?.upstream).toBeNull()
    await apply({ type: 'upstream', name: 'topic', upstream: ref })
    commit(root, 'another', 'local')
    expect((await topic())?.ahead).toBe(1)
    await apply({ type: 'push', remote: 'origin', branch: 'published', name: 'topic', track: true })
    expect(run(bare, 'rev-parse', 'published')).toBe(run(root, 'rev-parse', 'HEAD'))
    await apply({ type: 'tag', name: 'v1', base: 'refs/heads/topic', message: '' })
    await apply({ type: 'push-tag', name: 'v1', remote: 'origin' })
    expect(run(bare, 'rev-parse', 'v1')).toBe(run(root, 'rev-parse', 'HEAD'))
    const del = { type: 'delete-remote-branch', ref: 'refs/remotes/origin/published' } as const
    await expect(apply({ ...del, confirmation: '' })).rejects.toThrow('确认')
    await apply({ ...del, confirmation: 'origin/published' })
    expect(run(bare, 'branch', '--list', 'published')).toBe('')
    await expect(apply({ type: 'fetch', remote: '--all' })).rejects.toThrow('远程')
  })

  it.each(['merge', 'rebase'] as const)('rejects divergent fast-forward then pulls with %s', async strategy => {
    const { root, apply, remote } = fixture()
    const { other } = remote()
    commit(other, 'new_remote', 'from remote')
    run(other, 'push')
    commit(root, 'new_local', 'from local')
    const pull = { type: 'pull', remote: 'origin', branch: 'main', track: false } as const
    await expect(apply({ ...pull, strategy: 'ff-only' })).rejects.toThrow()
    await apply({ ...pull, strategy })
    expect(run(root, 'rev-list', '--count', 'HEAD')).toBe(strategy === 'merge' ? '4' : '3')
  })

  it('manages remote configuration without embedded credentials or transport helpers', async () => {
    const { apply, state } = fixture()
    for (const url of ['https://user:secret@example.org/a', 'ext::cmd', 'file:///tmp/a', '-invalid']) {
      await expect(apply({ type: 'add-remote', name: 'upstream', url })).rejects.toThrow('地址')
    }
    await apply({ type: 'add-remote', name: 'upstream', url: 'git@example.org:org/project.git' })
    await apply({ type: 'edit-remote', name: 'upstream', url: 'https://example.org/project.git' })
    expect((await state()).remotes[0]?.url).toBe('https://example.org/project.git')
    await apply({ type: 'remove-remote', name: 'upstream' })
    expect((await state()).remotes).toEqual([])
  })

  it('allows a conflicted pull rebase to be aborted or continued from the manager', async () => {
    const { root, remote, state, apply } = fixture()
    const { other } = remote()
    commit(other, 'notes', 'remote\n')
    run(other, 'push')
    commit(root, 'notes', 'local\n')
    const before = await state()
    const pull = { type: 'pull', remote: 'origin', branch: 'main', strategy: 'rebase', track: true } as const
    await expect(apply(pull)).rejects.toThrow()
    expect(await state()).toMatchObject({ operation: 'rebase', files: [{ conflict: true, path: 'notes' }] })
    await expect(apply({ type: 'discard', path: 'notes' })).rejects.toThrow('冲突')
    await apply({ type: 'abort' })
    expect(await state()).toMatchObject({ head: before.head, current: 'main', files: [], operation: null })
    expect(readFileSync(join(root, 'notes'), 'utf8')).toBe('local\n')
    await expect(apply(pull)).rejects.toThrow()
    writeFileSync(join(root, 'notes'), 'resolved\n')
    await apply({ type: 'stage', path: 'notes' })
    await apply({ type: 'continue' })
    expect(await state()).toMatchObject({ current: 'main', files: [], operation: null })
    expect(run(root, 'show', 'HEAD:notes')).toBe('resolved')
  })

  it('refuses colliding worktree paths without creating an orphan branch', async () => {
    const { root, state, apply } = fixture()
    await apply(newBranch('task/one', 'worktree'))
    await expect(apply(newBranch('task-one', 'worktree'))).rejects.toThrow('重名')
    expect(run(root, 'branch', '--list', 'task-one')).toBe('')
    expect((await state()).trees).toHaveLength(2)
  })

  it('does not discard edits made after the dialog opened, or overwrite ignored files on checkout', async () => {
    const { root, state, apply } = fixture()
    await apply(newBranch('target', 'switch'))
    commit(root, 'local.conf', 'tracked')
    await apply({ type: 'switch', name: 'main' })
    writeFileSync(join(root, '.gitignore'), 'local.conf\n')
    writeFileSync(join(root, 'local.conf'), 'ignored')
    await expect(apply({ type: 'switch', name: 'target' })).rejects.toThrow()
    expect(readFileSync(join(root, 'local.conf'), 'utf8')).toBe('ignored')
    writeFileSync(join(root, 'notes'), 'edit')
    const before = await state()
    writeFileSync(join(root, 'notes'), 'edited a second time')
    await expect(apply({ type: 'discard', path: 'notes' }, before)).rejects.toThrow('仓库已变化')
    expect(readFileSync(join(root, 'notes'), 'utf8')).toBe('edited a second time')
  })
})
