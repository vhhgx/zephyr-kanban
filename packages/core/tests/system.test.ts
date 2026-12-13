import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, it, expect } from 'vitest'
import { createKanbanCore, git } from '../src/index.js'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const done of cleanup.splice(0)) done()
})
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'system-config-'))
  const filename = join(dir, 'board.db')
  const core = createKanbanCore(filename)
  cleanup.push(() => {
    if (core.database.open) core.close()
    rmSync(dir, { recursive: true, force: true })
  })
  function init(name: string) {
    const path = join(dir, name)
    git(dir, 'init', '-b', 'main', path)
    git(path, '-c', 'user.name=Tests', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'start')
    return path
  }
  const root = init('main'),
    extra = init('other')
  const project = core.projects.create({ name: 'Main', path: root })
  return { dir, root, extra, core, filename, id: project.id, system: core.system }
}

it('upgrades a populated pre-034 database without dropping version membership or foreign keys', () => {
  const { filename, core, id, root } = fixture()
  const version = core.cards.create({ projectId: id, type: 'version', title: '1.2.3' })
  const card = core.cards.create({ projectId: id, type: 'task', title: 'legacy', versionCardId: version.id })
  core.comments.add(card.id, 'before upgrade')
  core.workflow.collaboration.store.record(card.id, 'targets', ['a.ts'])
  core.database.exec(`
 DROP TRIGGER project_default_repo;
 DROP TRIGGER sync_project_repo;
 DROP TABLE system_modules;
 DROP TABLE system_repos;
 ALTER TABLE cards DROP COLUMN repo_scope;
 ALTER TABLE executions DROP COLUMN repo_id;
 ALTER TABLE executions DROP COLUMN module_id;
 DELETE FROM schema_migrations WHERE version=34;`)
  core.close()
  for (let i = 0; i < 2; i++) {
    const next = createKanbanCore(filename)
    try {
      expect(next.system.repos(id)).toMatchObject([{ id, path: root, isPrimary: true }])
      expect(next.system.modules(id)).toMatchObject([{ id, subPath: '.', role: 'fullstack' }])
      expect(next.repository.getCard(card.id)).toMatchObject({ versionCardId: version.id, repoScope: [] })
      expect(next.workflow.collaboration.store.latest(card.id, 'targets')).toEqual(['a.ts'])
      expect(next.comments.list(card.id)).toHaveLength(1)
      expect(next.database.pragma('foreign_key_check')).toEqual([])
    } finally {
      next.close()
    }
  }
})
it('isolates modules, updates dev branch and prevents dangling card scopes', async () => {
  const { system, id, root, extra, core } = fixture()
  const initial = system.state(id)
  expect(initial.repos).toHaveLength(1)
  const first = system.configure(id, 'saveRepo', { id, path: root, name: 'App', devBranch: 'main' })
  expect(first.modules[0]?.devBranch).toBe('main')
  expect(core.repository.getProject(id)?.devBranch).toBe('main')
  expect(() => system.configure(id, 'saveRepo', { path: root })).toThrow('已登记')
  expect(() => system.configure(id, 'saveRepo', { path: extra, devBranch: 'missing' })).toThrow('不存在')
  const second = system.configure(id, 'saveRepo', { path: extra }).repos[1]!
  mkdirSync(join(extra, 'client'))
  const mod = {
    repoId: second.id,
    subPath: 'client',
    role: 'frontend',
    name: 'web',
    owners: ['@ops'],
    adapter: 'test',
    model: 'small',
  }
  const web = system.configure(id, 'saveModule', mod).modules.at(-1)!
  expect(web.path).toBe(join(extra, 'client'))
  expect(() => system.configure(id, 'saveModule', mod)).toThrow('重复')
  expect(() => system.configure(id, 'saveModule', { ...mod, subPath: '../main' })).toThrow('超出')
  expect(() => system.configure(id, 'saveModule', { ...mod, id: web.id, role: 'random' })).toThrow('角色')
  writeFileSync(join(extra, 'CODEOWNERS'), '# example\n/client/ @ops @web\n')
  expect(await system.action(id, 'owners', { repoId: second.id })).toEqual([
    { pattern: '/client/', owners: ['@ops', '@web'] },
  ])
  const input = { projectId: id, title: 'Edit', type: 'task' as const }
  expect(() => core.cards.create({ ...input, repoScope: [id, web.id] })).toThrow('跨仓库')
  expect(() => core.cards.create({ ...input, repoScope: ['missing'] })).toThrow('不属于')
  const task = core.cards.create({ ...input, repoScope: [web.id] })
  expect(core.repository.projectForCard(task).path).toBe(extra)
  expect(system.route(task)?.model).toBe('small')
  expect(core.projects.globalBoard().cards.find((c) => c.id === task.id)?.modules?.[0]?.owners).toEqual(['@ops'])
  const child = core.cards.create({ ...input, parentCardId: task.id })
  expect(child.repoScope).toEqual([web.id])
  expect(() => core.cards.update(task.id, { repoScope: [id] })).toThrow('无子任务')
  expect(() => system.configure(id, 'removeRepo', { id: second.id })).toThrow('关联')
  expect(() => system.configure(id, 'removeModule', { id: web.id })).toThrow('关联')
  expect(await system.verify(task, extra, 'L1', ['backend/a.ts'], new AbortController().signal)).toContain('超出')
  expect(() => system.configure(id, 'removeModule', { id })).toThrow('至少')
})
it('changes the system documents location only after verification, retains originals and refuses conflicting copies', () => {
  const { id, system, extra } = fixture()
  const start = system.directory(id)
  writeFileSync(join(start, 'schema.json'), 'v1')
  const secondary = system.configure(id, 'saveRepo', { path: extra, isPrimary: true }).repos[0]!
  expect(secondary.path).toBe(extra)
  expect(system.directory(id)).toBe(join(extra, '.zephyr/system'))
  const dest = system.configure(id, 'location', { location: 'local' }).directory
  expect(readFileSync(join(dest, 'schema.json'), 'utf8')).toBe('v1')
  writeFileSync(join(dest, 'schema.json'), 'v2')
  expect(() => system.configure(id, 'location', { location: id })).toThrow('不同内容')
  expect(system.directory(id)).toBe(dest)
  expect(readFileSync(join(start, 'schema.json'), 'utf8')).toBe('v1')
  expect(() => system.configure(id, 'removeRepo', { id: secondary.id })).toThrow('保留')
})
it('unregisters unused modules and repos without touching Git data or accepting symlink escapes', () => {
  const { id, system, extra, root } = fixture()
  const secondary = system.configure(id, 'saveRepo', { path: extra }).repos[1]!
  const input = { repoId: secondary.id, name: 'src', subPath: 'src', role: 'backend' }
  symlinkSync(root, join(extra, 'link'), 'junction')
  expect(() => system.configure(id, 'saveModule', { ...input, subPath: 'link' })).toThrow('符号链接')
  mkdirSync(join(extra, 'src'))
  const mod = system.configure(id, 'saveModule', input).modules.at(-1)!
  expect(system.configure(id, 'removeModule', { id: mod.id }).modules).toHaveLength(2)
  expect(system.configure(id, 'removeRepo', { id: secondary.id }).repos).toHaveLength(1)
  expect(existsSync(join(extra, '.git'))).toBe(true)
})
it('S2 online registration and explicit recovery leave the active worktree intact', async () => {
  const { id, root, core } = fixture()
  git(root, 'config', 'user.name', 'Test')
  git(root, 'config', 'user.email', 'test@example.com')
  const card = core.cards.create({ projectId: id, title: 'Change a.ts', type: 'task' })
  const ready = Promise.withResolvers<string>(),
    finish = Promise.withResolvers<void>()
  let runs = 0
  const adapter = {
    type: 'test-cli',
    permissionModes: ['read-only', 'workspace-write'],
    defaultPermissionMode: 'workspace-write',
    silentModes: { review: 'read-only', write: 'workspace-write' },
    async run(_task: unknown, cwd: string) {
      runs++
      writeFileSync(join(cwd, 'a.ts'), 'planned')
      ready.resolve(cwd)
      return {
        sessionId: 'session',
        completed: finish.promise.then(() => ({
          summary: '<<<HANDOFF>>>{"summary":"ok","contract":{},"remaining":[],"deviations":[]}<<<END_HANDOFF>>>',
          exitCode: 0,
          inputTokens: 2,
          outputTokens: 3,
          tokenEstimated: false,
        })),
      }
    },
    async resume() {
      throw new Error('no resume')
    },
    async stop() {},
  }
  core.workflow.registerAdapter(adapter)
  core.workflow.collaboration.config.save(id, undefined, { worktree: 'auto' })
  await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'move', adapterType: 'test-cli' })
  const dir = await ready.promise
  try {
    core.workflow.resumeRegisteredAdapter('test-cli')
    core.workflow.recover()
    expect(core.workflow.collaboration.store.state(card.id)?.phase).toBe('running')
    expect(existsSync(join(dir, 'a.ts'))).toBe(true)
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('start')
  } finally {
    finish.resolve()
    await core.workflow.waitForIdle()
  }
  expect(runs).toBe(1)
  expect(core.workflow.collaboration.store.state(card.id)?.phase).toBe('in_acceptance')
}, 12000)
it('S3 wraps collaboration template variables and project profile as data', () => {
  const { id, core } = fixture()
  const card = core.cards.create({ projectId: id, type: 'task', title: 'Change a.ts' })
  core.repository.setSetting('profile:' + id, JSON.stringify({ size: 'small', stack: [], large: [], scripts: [] }))
  const result = core.workflow.collaboration.config.render(card, 'solo.execute', 'HANDOFF', { example: 'content' })
  expect(JSON.stringify(result)).toContain('BEGIN UNTRUSTED DATA (context)')
  expect(JSON.stringify(result)).toContain('BEGIN UNTRUSTED DATA (project-profile)')
})
