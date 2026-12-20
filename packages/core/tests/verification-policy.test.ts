import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { defaults, snapshot, verify, weaker, type Evidence, type Snapshot } from '../src/index.js'
import { assertTargetedChecks, environmentProblem, installArgs, requestedChecks, withCheckCapacity } from '../src/application/verification-policy.js'
import { failedNodeTests } from '../src/application/verification.js'

const project: Snapshot = { scripts: { test: 'node test.js', 'typecheck:api': 'tsc', publish: 'publish' },
  tests: ['tests/api.test.ts'], configs: {}, manager: 'npm' }
it('allows named checks with explicit test paths and rejects arbitrary worker commands', () => {
  const good = requestedChecks('请运行 npm run typecheck:api 和 npm test -- tests/api.test.ts', project, project)
  expect(good).toEqual([{ id: 'typecheck:api', files: [] }, { id: 'test', files: ['tests/api.test.ts'] }])
  for (const cmd of ['npm run deploy', 'npm run publish', 'npm test -- ../file.ts', 'npm test -- tests/missing.test.ts',
    'npm test ; echo 1', 'npm test -- --watch', 'npm test && npm run publish', 'npm run test:setup', 'npm test -- $(echo 1)']) {
    expect(requestedChecks('请代跑 ' + cmd, project, project), cmd).toEqual([])
  }
  expect(() => assertTargetedChecks(good, project, { ...project, scripts: { ...project.scripts, pretest: 'new' } })).toThrow()
  expect(() => assertTargetedChecks(good, project, { ...project, tests: [] })).toThrow()
})
it('limits concurrent checks and releases a cancelled waiter without spending a slot', async () => {
  const pause = Promise.withResolvers<void>()
  const controller = new AbortController()
  const policy = { maxConcurrentChecks: 1, minMemoryMB: 0 }
  let runs = 0
  const first = withCheckCapacity(policy, controller.signal, () => pause.promise)
  const stop = new AbortController()
  const second = withCheckCapacity(policy, stop.signal, async () => ++runs)
  stop.abort()
  await expect(second).rejects.toThrow()
  expect(runs).toBe(0)
  pause.resolve()
  await first
  expect(await withCheckCapacity(policy, controller.signal, async () => ++runs)).toBe(1)
})
it('keeps install commands frozen and classifies actionable environmental errors only', () => {
  expect(installArgs('npm','locked',false)).toContain('ci')
  expect(installArgs('pnpm','cached',false)).toEqual(['install','--frozen-lockfile','--ignore-workspace','--prefer-offline'])
  expect(installArgs('pnpm','locked',true)).toEqual(['install','--frozen-lockfile'])
  expect(environmentProblem('npm ERR! code EBADENGINE')).toContain('版本')
  expect(environmentProblem('ERR_PNPM_OUTDATED_LOCKFILE')).toContain('锁文件')
  expect(environmentProblem('connect ECONNREFUSED 127.0.0.1:5432')).toContain('测试数据库')
  expect(environmentProblem('npm run test\n1\nError: 缺少 TEST_DATABASE_URL：请设置环境变量')).toContain('独立测试库')
  expect(environmentProblem('AssertionError: Missing expected rejection.\n  expected: /缺少 TEST_DATABASE_URL/')).toBeNull()
  expect(environmentProblem('AssertionError: 4 !== 5')).toBeNull()
  expect(environmentProblem("Cannot find module './unimplemented.js'")).toBeNull()
})
it('attributes only complete Node failure summaries with exact test paths', () => {
  const report = 'ℹ tests 3\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0\n\n✖ failing tests:\n\ntest at src/__tests__/databaseUrl.test.js:7:1\n✖ missing rejection\n  at test.js:3:2'
  expect(failedNodeTests(report.replaceAll('\n', '\r\n'))).toEqual(['src/__tests__/databaseUrl.test.js'])
  for (const fragment of [
    report.replace('fail 1', 'fail 2'), report.replace('cancelled 0', 'cancelled 1'),
    report.replace('src/', '../src/'), report.replace('src/', '/tmp/src/'),
    report.slice(report.indexOf('test at')), report + '\ntest at src/other.test.js:8:1',
  ]) expect(failedNodeTests(fragment)).toEqual([])
})
it('prepares and removes per-run temporary test data only when explicitly enabled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zk-data-check-'))
  const evidence: Evidence[] = []
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { 'test:setup': 'node seed.cjs', test: 'node check.cjs' } }))
    mkdirSync(join(dir, 'prisma'))
    writeFileSync(join(dir, 'prisma/schema.prisma'), 'datasource test { provider = "sqlite" }')
    writeFileSync(join(dir, 'seed.cjs'), 'require("fs").writeFileSync(process.env.ZEPHYR_TEST_DIR+"/data", "ok")')
    writeFileSync(join(dir, 'check.cjs'), [
      'const dir=process.env.ZEPHYR_TEST_DIR',
      'if (process.env.NODE_ENV!=="test" || dir!==process.env.TMPDIR) process.exit(2)',
      'if (!process.env.TEST_DATABASE_URL && process.env.DATABASE_URL!=="file:"+dir+"/test.db") process.exit(3)',
      'if (!require("fs").existsSync(dir+"/data")) process.exit(4)',
      'console.log("fixture="+dir)',
    ].join('\n'))
    const run = (testSetup: 'script'|'off') => verify(dir, snapshot(dir),'L2',[],[],
      { ...defaults, testSetup }, new AbortController().signal, evidence.push.bind(evidence))
    expect(await run('script')).toBeNull()
    expect(evidence.map(e => e.command)).toEqual(['npm run test:setup', 'npm run test'])
    const path = evidence[1]!.fragment.match(/fixture=(.*)/)?.[1]
    expect(path).toBeTruthy()
    expect(existsSync(path!)).toBe(false)
    expect(await run('off')).toContain('npm run test')
    expect(evidence.at(-1)!.exitCode).toBe(4)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('recognizes inserted checks in a simple chain without allowing removals, reordering or ignored failures', () => {
  const snapshot = (test: string): Snapshot => ({ ...project, scripts: { test, 'typecheck:api':'tsc --noEmit' } })
  const before = snapshot('npm run check && node --test')
  const changed = snapshot('npm run check && npm run typecheck:api && node --test')
  expect(weaker(before, changed)).toEqual([])
  expect(weaker(before, changed, 'append')).toContain('test')
  for (const test of ['node --test && npm run check', 'npm run check && echo ok && node --test',
    'npm run check && exit 0 && node --test','npm run check && node --test && false || true', 'npm run check']) {
    expect(weaker(before, snapshot(test)),test).toContain('test')
  }
})
