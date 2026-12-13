import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, it, expect } from 'vitest'
import { createKanbanCore, git } from '../src/index.js'
import {
  conventionAction,
  conventionGate,
  conventionPrompt,
  conventionReview,
  conventionState,
  type Policy,
} from '../src/application/conventions.js'

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((f) => f()))
const policy: Policy = {
  quote: 'single',
  indent: 2,
  semi: false,
  rules: [{ title: '不得直连', forbidden: 'rawClient(', level: 'hard', example: 'page.ts' }],
}
const path = '.zephyr/conventions/'
function project(root: string) {
  const core = createKanbanCore(':memory:')
  cleanup.unshift(() => core.close())
  const id = core.projects.create({ name: 'Example', path: root }).id
  const mod = core.system.modules(id)[0]!
  const run = (action: string, input: Record<string, unknown> = {}): any =>
    conventionAction(core, id, action, { moduleId: mod.id, ...input })
  const state = () => conventionState(core, id).approved[0]!
  const approve = (value = policy) => {
    const trial = run('trial', { policy: value })
    const card = run('propose', { policy: value, revision: trial.revision })
    expect(conventionReview(core, card, true)).toBe(true)
  }
  const install = (target: string) => run('install', { target, confirmed: true, version: state().version })
  return { run, state, core, mod, approve, install }
}
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'zk-rules-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const write = (name: string, body: string) => writeFileSync(join(root, name), body)
  const read = (name: string) => readFileSync(join(root, name), 'utf8')
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Tests')
  git(root, 'config', 'user.email', 'test@example.com')
  write('page.ts', "const text = 'ok'\n")
  write('old.ts', 'const bad = "old";\n')
  const commit = () => {
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'test rules')
  }
  commit()
  return { ...project(root), root, read, write, commit }
}
it('previews a formatting plan without touching source or hook files and emits Java examples', () => {
  const { root, read, write, approve, run } = setup()
  write('pom.xml', '<project/>')
  write('build.gradle', '// project')
  approve()
  expect(read(path + 'generated/checkstyle.xml')).toContain('basicOffset" value="2')
  expect(read(path + 'generated/spotless.gradle')).toContain('indentWithSpaces(2)')
  expect(read(path + 'generated/spotless-maven.xml')).toContain('spacesPerTab>2')
  expect(read('pom.xml')).toBe('<project/>')
  const before = git(root, 'status', '--porcelain')
  const plan = run('plan')
  expect(plan.commands[1]).toContain('old.ts')
  expect(plan.steps.join(' ')).toContain('.git-blame-ignore-revs')
  expect(git(root, 'status', '--porcelain')).toBe(before)
  expect(existsSync(join(root, '.git/hooks/pre-commit'))).toBe(false)
})
it('imports a committed source in a new checkout, preserves its ceiling and flags source edits', () => {
  const { root, approve, commit } = setup()
  approve()
  commit()
  const peer = join(root, 'peer')
  git(root, 'clone', '.', peer)
  const { core, state, mod } = project(peer)
  expect(state().conflicts).toEqual([])
  expect(conventionPrompt(core, mod)).toContain('不得直连')
  writeFileSync(join(peer, 'page.ts'), 'rawClient()\n')
  expect(conventionGate(core, mod, peer, false)).toContain('违规增加')
  writeFileSync(join(peer, path + 'policy.json'), '{}')
  expect(state().conflicts).toContain(path + 'policy.json')
  expect(conventionGate(core, mod, peer, false)).toContain('来源已修改')
})
it('checks the staged contents and ratchets against the last committed source', () => {
  const { root, approve, commit, install, write } = setup()
  approve()
  expect(() => install('pre-commit')).toThrow('提交到 Git')
  commit()
  install('pre-commit')
  const hook = () => spawnSync(join(root, '.git/hooks/pre-commit'), [], { cwd: root, encoding: 'utf8' })
  write('page.ts', 'rawClient()\n')
  git(root, 'add', 'page.ts')
  write('page.ts', "const text = 'ok'\n")
  expect(hook().stderr).toContain('page.ts')
  expect(hook().status).toBe(1)
  write('old.ts', "const text = 'good'\n")
  commit()
  write('old.ts', 'const bad = "old";\n')
  git(root, 'add', 'old.ts')
  expect(hook().stderr).toContain('0 → 2')
})
it('never replaces an existing hook or workflow, even when the user confirms', () => {
  const { root, approve, commit, install, write, read } = setup()
  approve()
  commit()
  write('.git/hooks/pre-commit', 'existing hook')
  chmodSync(join(root, '.git/hooks/pre-commit'), 0o755)
  expect(() => install('pre-commit')).toThrow('已有 pre-commit')
  expect(read('.git/hooks/pre-commit')).toBe('existing hook')
  mkdirSync(join(root, '.github/workflows'), { recursive: true })
  write('.github/workflows/zephyr-conventions.yml', 'existing CI')
  expect(() => install('ci')).toThrow('已有文件')
  expect(read('.github/workflows/zephyr-conventions.yml')).toBe('existing CI')
  expect(existsSync(join(root, path + 'check.cjs'))).toBe(false)
})
it('executes the opt-in standalone CI check against the index and shows template field differences', () => {
  const { root, approve, run, install, commit, write } = setup()
  approve()
  run('template', { name: 'frontend', stack: 'Vue' })
  approve({ ...policy, indent: 4, rules: [] })
  const compared = run('compare', { name: 'frontend', stack: 'Vue' })
  expect(compared.changes).toEqual([
    { key: 'indent', before: 4, after: 2 },
    { key: '不得直连', before: null, after: policy.rules[0] },
  ])
  install('ci')
  commit()
  const check = () => spawnSync(process.execPath, [path + 'check.cjs'], { cwd: root, encoding: 'utf8' })
  expect(check().status).toBe(0)
  write('page.ts', 'const changed = "bad";\n')
  git(root, 'add', 'page.ts')
  expect(check().status).toBe(1)
  expect(check().stderr).toContain('page.ts')
})

it('requires reconfirmation after Git updates and never accepts an uncommitted policy', () => {
  const { run, state, approve, write, commit } = setup()
  approve()
  commit()
  write(path + 'policy.json', JSON.stringify({ ...policy, indent: 4 }))
  expect(() => run('sync')).toThrow('未提交')
  commit()
  const proposal = run('sync')
  expect(state().policy.indent).toBe(2)
  expect(proposal.policy.indent).toBe(4)
  expect(() => run('sync', { confirmed: true, revision: 'stale' })).toThrow('重新核对')
  run('sync', { confirmed: true, revision: proposal.revision })
  expect(state().policy.indent).toBe(4)
})
it('prevents baseline inflation by re-proposing the same policy', () => {
  const { run, approve, write } = setup()
  approve()
  write('other.ts', 'const other = "new";\n')
  const trial = run('trial', { policy })
  expect(() => run('propose', { policy, revision: trial.revision })).toThrow('违规基线不得上调')
})
