import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { afterEach, it, expect } from 'vitest'
import { createKanbanCore, git } from '../src/index.js'
import { regressionAction, regressionGate } from '../src/application/regression-evidence.js'
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0)) close()
})
function png(red: number, level: number) {
  const chunk = (type: string, body: Buffer) => {
    const n = Buffer.alloc(4),
      sum = Buffer.alloc(4)
    n.writeUInt32BE(body.length)
    const data = Buffer.concat([Buffer.from(type), body])
    sum.writeUInt32BE(crc32(data))
    return Buffer.concat([n, data, sum])
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 2, 8, 2, 0, 0, 0])),
    chunk('IDAT', deflateSync(Buffer.from([0, 1, 1, 1, 2, red, 0, 0]), { level })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
function fixture() {
  const path = mkdtempSync(join(tmpdir(), 'zk-regression-'))
  const core = createKanbanCore(':memory:')
  cleanup.push(() => {
    core.close()
    rmSync(path, { recursive: true, force: true })
  })
  git(path, 'init', '-b', 'main')
  const project = core.projects.create({ name: 'Test', path })
  const mod = core.system.modules(project.id)[0]!
  const run = (action: string, file = 'report.json', input: Record<string, unknown> = {}) =>
    regressionAction(core, project.id, action, { moduleId: mod.id, file, passed: true, ...input })
  const report = {
    roles: [
      { role: 'admin', menus: ['orders'], buttons: ['edit'], requests: [{ endpoint: 'PUT /orders/1', status: 200 }] },
      { role: 'viewer', menus: ['orders'], buttons: [], requests: [{ endpoint: 'PUT /orders/1', status: 403 }] },
    ],
  }
  const write = (name: string, data: string | Buffer) => writeFileSync(join(path, name), data)
  write('report.json', JSON.stringify(report))
  return { core, project, mod, path, report, run, write }
}
it('compares exported SQL roles, static test fixtures and JSON results without executing input', async () => {
  const { run, report, write } = fixture()
  write(
    'seed.sql',
    `INSERT INTO permissions (role, menu, button, endpoint, status) VALUES
 ('admin','orders','edit','PUT /orders/1',200), ('viewer','orders',NULL,'PUT /orders/1',403);`,
  )
  await run('baseline', 'seed.sql')
  write('report.ts', 'export const regressionEvidence = ' + JSON.stringify(report) + ' as const;')
  expect((await run('compare', 'report.ts')).result?.passed).toBe(true)
  report.roles[1]!.menus.push('settings')
  report.roles[1]!.buttons.push('edit')
  report.roles[1]!.requests[0]!.status = 200
  write('report.json', JSON.stringify(report))
  const { result } = await run('compare')
  expect(result?.passed).toBe(false)
  expect(result?.changes).toEqual(
    expect.arrayContaining(['viewer 菜单新增 settings', 'viewer 按钮新增 edit', 'viewer PUT /orders/1 403 → 200']),
  )
  await expect(run('baseline')).rejects.toThrow('403')
  write('seed.sql', 'SELECT 1;')
  await expect(run('baseline', 'seed.sql')).rejects.toThrow('INSERT')
  write('report.ts', 'export const regressionEvidence = getReport()')
  await expect(run('baseline', 'report.ts')).rejects.toThrow('JSON')
})
it('compares decoded screenshot rows independently of PNG compression and detects missing screenshots', async () => {
  const { run, report, write } = fixture()
  write('report.json', JSON.stringify({ ...report, screenshots: ['orders.png'] }))
  write('orders.png', png(1, 0))
  const state = await run('baseline')
  expect(state.baseline?.screenshots[0]).not.toHaveProperty('rows')
  write('orders.png', png(1, 9))
  expect((await run('compare')).result?.passed).toBe(true)
  write('orders.png', png(3, 9))
  expect((await run('compare')).result?.changes).toContain('orders.png 像素变化 1 / 2 行')
  write('report.json', JSON.stringify(report))
  expect((await run('compare')).result?.changes).toContain('orders.png 截图缺失')
})
it('rejects incomplete, unconfirmed and out-of-module evidence', async () => {
  const { run, write, report, path } = fixture()
  await expect(run('baseline', 'report.json', { passed: false })).rejects.toThrow()
  await expect(run('baseline', '../report.json')).rejects.toThrow()
  symlinkSync(join(path, 'report.json'), join(path, 'symlink.json'))
  await expect(run('baseline', 'symlink.json')).rejects.toThrow('软链接')
  write('report.json', JSON.stringify({ roles: report.roles.slice(0, 1) }))
  await expect(run('baseline')).rejects.toThrow('角色')
  write('report.json', JSON.stringify({ ...report, screenshots: ['../data.png'] }))
  await expect(run('baseline')).rejects.toThrow('相对路径')
})
it('only gates opted-in migration cards, checks the actual worktree, and fails closed on missing reports', async () => {
  const { core, project, mod, run, path, report } = fixture()
  const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Migration', repoScope: [mod.id] })
  const safety = core.cards.create({ projectId: project.id, type: 'task', title: 'Safety net', repoScope: [mod.id] })
  core.repository.setSetting(
    'refactor.v1:' + project.id,
    JSON.stringify([
      {
        id: 'epic',
        batches: [
          { kind: 'sample', tasks: [task.id] },
          { kind: 'safety', tasks: [safety.id] },
        ],
      },
    ]),
  )
  const workspace = mkdtempSync(join(path, 'working-'))
  const { baseline } = await run('baseline')
  expect(regressionGate(core, task, workspace)).toBeNull()
  await expect(run('freeze', 'report.json', { baselineId: 'stale' })).rejects.toThrow()
  await run('freeze', 'report.json', { baselineId: baseline!.id })
  await expect(run('baseline')).rejects.toThrow('冻结')
  expect(regressionGate(core, safety, workspace)).toBeNull()
  expect(regressionGate(core, task, workspace)).toContain('报告无效')
  writeFileSync(join(workspace, 'report.json'), JSON.stringify(report))
  expect(regressionGate(core, task, workspace)).toBeNull()
  report.roles[1]!.requests[0]!.status = 200
  writeFileSync(join(workspace, 'report.json'), JSON.stringify(report))
  expect(regressionGate(core, task, workspace)).toContain('403')
  expect(core.workflow.collaboration.store.latest(task.id, 'regression')).toMatchObject({
    passed: false,
    baselineId: baseline!.id,
  })
})

it('retains a frozen baseline until the affected migration has finished', async () => {
  const { core, mod, project, run } = fixture()
  const { baseline } = await run('baseline')
  const ref = { baselineId: baseline!.id, reason: 'migration completed' }
  await run('freeze', 'report.json', ref)
  const projectKey = 'refactor.v1:' + project.id
  core.repository.setSetting(projectKey, JSON.stringify([{ targets: [{ moduleId: mod.id }], finalized: false }]))
  await expect(run('retire', 'report.json', ref)).rejects.toThrow('尚未完成')
  core.repository.setSetting(projectKey, JSON.stringify([{ targets: [{ moduleId: mod.id }], finalized: true }]))
  await run('retire', 'report.json', ref)
  expect(await run('state')).toMatchObject({ frozen: false, baseline: null })
})
