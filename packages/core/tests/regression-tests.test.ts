import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { linkedRegressionTests, needsTests } from '../src/application/regression-tests.js'

it('limits test inference to explicit changes to tests, including test credentials', () => {
  expect(needsTests('增加允许与拒绝来源的响应头测试。')).toBe(true)
  expect(needsTests('启动即失败；测试凭据改为独立环境注入且不进入源码。')).toBe(true)
  expect(needsTests('update integration tests')).toBe(true)
  for (const text of ['运行已有测试', '修改接口，运行测试', '不要新增测试', '禁止修改测试文件', 'do not update tests']) {
    expect(needsTests(text), text).toBe(false)
  }
})

it('reads literal imports without executing tests or inferring paths from comments, types or other packages', () => {
  const root = mkdtempSync(join(tmpdir(), 'zk-scope-'))
  try {
    mkdirSync(join(root, 'tests'))
    mkdirSync(join(root, 'other'))
    writeFileSync(join(root, 'app.ts'), 'export const web = 1')
    writeFileSync(join(root, 'db.js'), 'export const database = 1')
    writeFileSync(join(root, 'other/package.json'), '{}')
    const fixtures = {
      'tests/requests.test.js': "const {database} = await import('../db.js')\nthrow Error('do not run')",
      'tests/service.spec.ts': "import {web} from '../app.js'",
      'tests/legacy.test.cjs': "const client = require('../db')",
      'tests/readme.test.ts': "/* import {web} from '../app.ts' */\nconst sample = `const db = require('../db.js')`",
      'tests/types.test.ts': "import type {Web} from '../app.ts'",
      'tests/example.test.ts': "import {type Web} from '../app.ts'",
      'tests/mixed.test.ts': "const app = await import('../' + file)",
      'tests/broken.test.ts': "import {db} from '../db.js",
      'tests/util.ts': "import {database} from '../db.js'",
      'other/requests.test.js': "import {web} from '../app.ts'",
    }
    for (const [file, contents] of Object.entries(fixtures)) writeFileSync(join(root, file), contents)
    const candidates = Object.keys(fixtures)
    if (process.platform !== 'win32') {
      symlinkSync(join(root, 'tests/requests.test.js'), join(root, 'tests/link.test.js'))
      candidates.push('tests/link.test.js')
    }
    const match = () => linkedRegressionTests(root, candidates, ['app.ts', 'db.js'])
    expect(Object.fromEntries(match())).toEqual({
      'tests/requests.test.js': ['db.js'], 'tests/service.spec.ts': ['app.ts'], 'tests/legacy.test.cjs': ['db.js'],
    })
    writeFileSync(join(root, 'app.js'), 'export const web = 2')
    writeFileSync(join(root, 'db.ts'), 'export const database = 2')
    expect(Object.fromEntries(match())).toEqual({ 'tests/requests.test.js': ['db.js'] })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('only links module integration suites by exact name and directory within the same package', () => {
  const root = mkdtempSync(join(tmpdir(), 'zk-module-tests-'))
  const dir = 'apps/api/src/modules/sync'
  const source = dir + '/service.ts'
  const suite = dir + '/sync.integration.test.ts'
  const candidates = [suite, dir + '/auth.integration.test.ts', dir + '/sync.test.ts',
    'apps/web/src/modules/sync/sync.integration.test.ts', 'src/src.integration.test.ts']
  try {
    for (const file of candidates) {
      mkdirSync(join(root, file, '..'), { recursive: true })
      writeFileSync(join(root, file), "const { createApp } = await import('../../app.js')")
    }
    writeFileSync(join(root, 'apps/api/package.json'), '{}')
    writeFileSync(join(root, 'apps/web/package.json'), '{}')
    writeFileSync(join(root, source), 'export const save = 1')
    const linked = linkedRegressionTests(root, candidates, [source, 'src/other.ts'])
    expect(Object.fromEntries(linked)).toEqual({ [suite]: [source] })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
