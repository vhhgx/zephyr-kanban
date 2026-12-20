import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults, snapshot, verify, type Evidence } from '../src/index.js'
import { prismaGenerator, testMigrationSchema, validateTestFixtures, withTestFixtures } from '../src/application/test-fixtures.js'
import * as mysql from '../src/application/test-mysql.js'

const dirs: string[] = []
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'zephyr-fixtures-'))
  dirs.push(dir)
  execFileSync('git', ['init', '--quiet'], { cwd: dir })
  writeFileSync(join(dir, '.gitignore'), 'samples*.json\n')
  return dir
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const path of dirs.splice(0)) rmSync(path, { force: true, recursive: true })
})

it('scopes the database to a private loopback port, keeps credentials out of arguments and cleans up on any exit', async () => {
  vi.stubEnv('DOCKER_HOST', 'unix:///var/run/docker.sock')
  for (const mode of ['success','abort','throw','bad-address']) {
    const controller = new AbortController()
    const commands: string[][] = []
    const container = 'a'.repeat(64)
    let password = ''
    const cli = async (args: string[], env?: NodeJS.ProcessEnv) => {
      commands.push(args)
      if (args[2] === 'run') {
        password = env!.MYSQL_PASSWORD!
        expect(args).toEqual(expect.arrayContaining(['--pull=never', '--rm', '--tmpfs', '127.0.0.1::3306', 'mysql:8.0']))
        expect(env?.MYSQL_ROOT_PASSWORD).not.toEqual(password)
        return container
      }
      if (args[2] === 'port') return mode === 'bad-address' ? '0.0.0.0:3344' : '127.0.0.1:3344'
      if (args[2] === 'exec') {
        expect(env?.MYSQL_PWD).toBe(password)
        if (mode === 'abort') controller.abort()
        return '1'
      }
      return ''
    }
    const run = vi.fn(async (url: string) => {
      expect(url).toBe('mysql://zephyr_check:' + password + '@127.0.0.1:3344/zephyr_test')
      if (mode === 'throw') throw new Error('test failed')
      return true
    })
    const result = mysql.withTestMysql(controller.signal, run, cli)
    if (mode === 'success') expect(await result).toBe(true)
    else await expect(result).rejects.toThrow()
    expect(run).toHaveBeenCalledTimes(['success','throw'].includes(mode) ? 1 : 0)
    expect(commands.at(-1)?.slice(2)).toEqual(['rm', '--force', container])
    expect(commands.flat().join(' ')).not.toContain(password)
  }
})

it('does not target a remote Docker host or run tests after a startup error', async () => {
  const cli = vi.fn(async () => { throw new Error('docker offline') })
  const run = vi.fn(async () => {})
  vi.stubEnv('DOCKER_HOST', 'tcp://example.invalid:1234')
  await expect(mysql.withTestMysql(new AbortController().signal, run, cli)).rejects.toThrow('本机 Docker')
  expect(cli).not.toHaveBeenCalled()
  vi.stubEnv('DOCKER_HOST', 'unix:///var/run/docker.sock')
  await expect(mysql.withTestMysql(new AbortController().signal, run, cli)).rejects.toThrow('启动失败')
  expect(run).not.toHaveBeenCalled()
})

it('copies only explicit ignored JSON fixtures, never overwriting existing files or following symlinks', async () => {
  const root = repo(), cwd = repo()
  for (const file of ['../private.json', 'config.json', 'private.key', '.env', 'src/data.json', 'package.json']) {
    expect(() => validateTestFixtures([file])).toThrow()
  }
  const name = 'samples.json'
  const source = join(root, name)
  const path = join(cwd, name)
  writeFileSync(source, 'ok')
  await expect(withTestFixtures(root, cwd, [name], async () => {
    expect(readFileSync(path, 'utf8')).toBe('ok')
    writeFileSync(path, 'temporary')
    throw new Error('test')
  })).rejects.toThrow('test')
  expect(existsSync(path)).toBe(false)
  expect(readFileSync(source, 'utf8')).toBe('ok')
  await expect(withTestFixtures(root, cwd, [name, 'samples-missing.json'], async () => {})).rejects.toThrow('测试样本')
  expect(existsSync(path)).toBe(false)
  symlinkSync(source, join(root, 'samples-link.json'))
  await expect(withTestFixtures(root, cwd, ['samples-link.json'], async () => {})).rejects.toThrow('普通文件')
  writeFileSync(join(root, 'data.json'), 'untracked')
  await expect(withTestFixtures(root, cwd, ['data.json'], async () => {})).rejects.toThrow('已被 Git 忽略')
  writeFileSync(path, 'local')
  await expect(withTestFixtures(root, cwd, [name], async () => {})).rejects.toThrow('同名文件')
  expect(readFileSync(path, 'utf8')).toEqual('local')
})

it('allows only an unambiguous generator command without migration and install hooks', () => {
  const scripts = { 'backend:generate': 'prisma generate --schema src/backend/prisma/schema.prisma' }
  expect(prismaGenerator(scripts)).toBe('backend:generate')
  for (const cmd of ['prisma migrate reset', 'prisma generate && npm run seed', 'prisma generate --schema=../external.prisma']) {
    expect(() => prismaGenerator({ build: cmd })).toThrow()
  }
  expect(() => prismaGenerator({ ...scripts, pretest: 'x', 'postbackend:generate': 'npm run seed' })).toThrow()
  expect(() => prismaGenerator({ ...scripts, other: 'prisma generate' })).toThrow()
})

it('rejects migration checks with external, dynamic or ambiguous data sources', () => {
  const dir = repo()
  const schema = join(dir, 'schema.prisma')
  const source = 'datasource db {\nprovider = "mysql"\nurl = env("DATABASE_URL")\n}'
  const read = () => testMigrationSchema(dir, 'prisma generate --schema ./schema.prisma')
  expect(() => testMigrationSchema(dir, 'prisma generate')).toThrow('--schema')
  expect(read).toThrow('schema')
  for (const text of [source.replace('DATABASE_URL', 'DEV_DATABASE_URL'), source + '\n' + source,
    source.replace('}', 'directUrl = env("DIRECT_URL")\n}'), source.replace('mysql', 'postgresql')]) {
    writeFileSync(schema, text)
    expect(read).toThrow('数据源')
  }
  writeFileSync(schema, source)
  expect(read()).toBe('./schema.prisma')
  const config = join(dir, '.config')
  symlinkSync(repo(), config, 'junction')
  expect(read).toThrow('动态配置')
  rmSync(config)
  writeFileSync(join(dir, 'prisma.config.ts'), 'export default {}')
  expect(read).toThrow('动态配置')
})

it.each(['ok', 'pending', 'failed test', 'changed source', 'project', 'existing'] as const)(
  'reports migration status only after tests on the same disposable database (%s)', async variant => {
    const dir = repo()
    const pass = 'temporarySecret1234567'
    const url = 'mysql://test:' + pass + '@127.0.0.1:12345/zephyr_test'
    const provision = vi.spyOn(mysql, 'withTestMysql').mockImplementation(async (_, run) => run(url))
    const schema = 'src/schema.prisma'
    const bin = join(dir, 'node_modules/.bin')
    mkdirSync(bin, { recursive: true })
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, schema), 'datasource db {\n  provider = "mysql"\n  url = env("DATABASE_URL")\n}\n')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({scripts:{
      generate: 'prisma generate --schema='+schema, test: 'node tests.cjs',
    }}))
    const cli = join(bin, 'prisma')
    writeFileSync(cli, [
      '#!/usr/bin/env node',
      'const fs=require("fs"),args=process.argv.slice(2).join(" "),db=process.env.DATABASE_URL',
      'if(args==="generate --schema=src/schema.prisma") fs.writeFileSync("generated",db)',
      'else if(args!=="migrate status --schema src/schema.prisma" || fs.readFileSync("tested","utf8")!==db) process.exit(2)',
      'else { console.log(db,new URL(db).password); process.exit('+(variant === 'pending' ? '1' : '0')+') }',
    ].join('\n'), { mode: 0o755 })
    if (process.platform === 'win32') writeFileSync(cli+'.cmd','@node "%~dp0prisma" %*')
    writeFileSync(join(dir, 'tests.cjs'), [
      'const fs=require("fs"), db=process.env.TEST_DATABASE_URL',
      'if(db!==fs.readFileSync("generated","utf8"))process.exit(2)',
      'fs.writeFileSync("tested",db)',
      variant === 'failed test' ? 'process.exit(1)' : '',
      variant === 'changed source' ? 'fs.appendFileSync("src/schema.prisma","datasource secondary { }")' : '',
    ].join('\n'))
    const results: Evidence[] = []
    const work = verify(dir, snapshot(dir), 'L2', [], [], { ...defaults,
      testEnvironment: variant === 'project' ? 'project' : 'mysql8',
      testSetup: variant === 'existing' ? 'prisma' : 'prisma-status',
    }, new AbortController().signal, value => results.push(value))
    if (variant === 'project' || variant === 'changed source') {
      await expect(work).rejects.toThrow(variant === 'project' ? '临时 MySQL' : '数据源')
    } else if (variant === 'pending') expect(await work).toContain('migrate status')
    else if (variant === 'failed test') expect(await work).toContain('npm run test')
    else expect(await work).toBeNull()
    expect(provision).toHaveBeenCalledTimes(variant === 'project' ? 0 : 1)
    const status = variant === 'ok' || variant === 'pending'
    expect(results).toHaveLength(variant === 'project' ? 0 : status ? 3 : 2)
    if (status) {
      expect(results[2]?.command).toMatch(/prisma(?:\.cmd)? migrate status --schema src\/schema\.prisma$/)
      expect(results[2]?.fragment).toContain('[测试库连接]')
    }
    expect(JSON.stringify(results)).not.toContain(pass)
  })

it('prepares a single fresh database for setup and tests but no database for ordinary lint checks', async () => {
  const dir = repo(), source = repo()
  const password = 'disposableSecret1234'
  const url = 'mysql://test:' + password + '@127.0.0.1:12345/zephyr_test'
  vi.stubEnv('TEST_DATABASE_URL', 'mysql://other')
  const create = vi.spyOn(mysql, 'withTestMysql').mockImplementation(async (_, run) => run(url))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: {
    lint: 'node -v', 'test:setup': 'node seed.cjs', test: 'node test.cjs',
  } }))
  writeFileSync(join(source, 'samples.json'), 'fixture')
  writeFileSync(join(dir, 'seed.cjs'), 'require("fs").writeFileSync(process.env.TMPDIR+"/seed",process.env.DATABASE_URL)')
  writeFileSync(join(dir, 'test.cjs'), [
    'const db=process.env.TEST_DATABASE_URL, fs=require("fs")',
    'if(db!==process.env.DATABASE_URL || db!==fs.readFileSync(process.env.TMPDIR+"/seed","utf8") || !db.includes("zephyr_test"))process.exit(1)',
    'if(fs.readFileSync("samples.json","utf8")!=="fixture")process.exit(2)',
    'console.log(db,new URL(db).password)',
  ].join('\n'))
  const evidence: Evidence[] = []
  const run = (level: 'L1'|'L2') => verify(dir, snapshot(dir), level, [], [],
    { ...defaults, testEnvironment: 'mysql8', testSetup: 'script', testFixtures: ['samples.json'] },
    new AbortController().signal, result => evidence.push(result), new Set(), undefined, source)
  expect(await run('L1')).toBeNull()
  expect(create).not.toHaveBeenCalled()
  expect(await run('L2')).toBeNull()
  expect(create).toHaveBeenCalledTimes(1)
  expect(evidence.map(e => e.command)).toEqual(['npm run lint','npm run test:setup','npm run test'])
  expect(evidence.at(-1)?.fragment).toContain('[测试库连接]')
  expect(JSON.stringify(evidence)).not.toContain(password)
  expect(existsSync(join(dir, 'samples.json'))).toBe(false)
})
