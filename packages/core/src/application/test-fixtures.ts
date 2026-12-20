import { execFileSync } from 'node:child_process'
import { constants, copyFileSync, lstatSync, readFileSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { join, sep } from 'node:path'
import { invariant } from '../domain/errors.js'

export function validateTestFixtures(files: string[]) {
  invariant(files.length <= 32 && new Set(files).size === files.length, 'validation', '最多配置 32 个不同的测试样本')
  for (const name of files) {
    invariant(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,149}\.json$/u.test(name) &&
      !/(?:^package(?:-lock)?|secret|credential|token|password|auth|key|config)\.json$/i.test(name),
    'validation', '测试样本仅支持项目根目录的 JSON 数据文件，请勿填写路径、配置或凭据')
  }
}

function assertIgnored(root: string, files: string[]) {
  let ignored: string[] = []
  try {
    ignored = execFileSync('git', ['check-ignore', '-z', '--stdin'], {
      cwd: root, input: files.join('\0') + '\0', encoding: 'utf8', timeout: 5000, stdio: 'pipe',
    }).split('\0')
  } catch { /* 非仓库、未忽略或 Git 失败均不复制 */ }
  const invalid = files.find(name => !ignored.includes(name))
  invariant(!invalid, 'validation', '只允许复制已被 Git 忽略的测试样本，请检查 ' + invalid)
}

/** 只把项目明确指定的非跟踪数据临时放入隔离工作树，既不覆盖已有文件，也不写入主目录。 */
export async function withTestFixtures<T>(root: string | undefined, cwd: string, files: string[], run: () => Promise<T>) {
  if (!files.length) return run()
  validateTestFixtures(files)
  invariant(root, 'validation', '缺少测试样本的项目目录')
  if (realpathSync(root) === realpathSync(cwd)) return run()
  assertIgnored(root, files)
  assertIgnored(cwd, files)
  const copies = []
  try {
    for (const name of files) {
      const source = join(root, name)
      const target = join(cwd, name)
      const info = lstatSync(source, { throwIfNoEntry: false })
      invariant(info?.isFile() && info.size <= 32 * 1024 * 1024, 'validation', '测试样本不存在、不是普通文件或大于 32 MB，请检查 ' + name)
      invariant(!lstatSync(target, { throwIfNoEntry: false }), 'conflict', '工作树已有同名文件，未覆盖测试样本 ' + name)
      copyFileSync(source, target, constants.COPYFILE_EXCL)
      copies.push({ target, info: lstatSync(target) })
    }
    return await run()
  } finally {
    for (const { target, info } of copies) {
      const current = lstatSync(target, { throwIfNoEntry: false })
      if (current && current.dev === info.dev && current.ino === info.ino) unlinkSync(target)
    }
  }
}

/** 只认初始脚本快照中的单条 prisma generate。禁止顺带运行迁移、重置或其它生命周期命令。 */
export function prismaGenerator(scripts: Record<string, string>) {
  const matches = Object.keys(scripts).filter(name =>
    /^[\w:.-]+$/.test(name) &&
    /^prisma\s+generate(?:\s+--schema(?:\s+|=)(?:\.\/)?(?:[\w-]+\/)*[\w-]+\.prisma)?$/.test(scripts[name]!.trim()) &&
    !Object.hasOwn(scripts, 'pre' + name) && !Object.hasOwn(scripts, 'post' + name))
  invariant(matches.length === 1, 'validation', '请在根 package.json 保留一条独立的 prisma generate 脚本，或更改测试数据准备方式')
  return matches[0]!
}

/** 仅支持明确使用临时库连接的单一 MySQL 数据源，不加载其他数据库或动态配置。 */
export function testMigrationSchema(cwd: string, generator: string) {
  const schema = generator.trim().match(/--schema(?:\s+|=)((?:\.\/)?(?:[\w-]+\/)*[\w-]+\.prisma)$/)?.[1]
  invariant(schema, 'validation', '检查迁移需要在 prisma generate 脚本中用 --schema 指明项目内的文件')
  const file = join(cwd, schema)
  invariant(lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
    realpathSync(file).startsWith(realpathSync(cwd) + sep), 'validation', '检查迁移需要项目内的 Prisma schema 文件')
  const dotConfig = join(cwd, '.config')
  const info = lstatSync(dotConfig, { throwIfNoEntry: false })
  const dynamic = readdirSync(cwd).some(name => /^prisma\.config\./i.test(name)) || info?.isSymbolicLink() ||
    (info?.isDirectory() && readdirSync(dotConfig).some(name => /^prisma\./i.test(name)))
  const text = readFileSync(file, 'utf8').replace(/\/\/.*$/gm, '')
  const body = text.match(/\bdatasource\s+\w+\s*\{([^{}]*)\}/)?.[1] ?? ''
  invariant(!dynamic && text.match(/\bdatasource\b/g)?.length === 1 && !/\b(?:directUrl|shadowDatabaseUrl)\b/.test(body) &&
    /^\s*provider\s*=\s*"mysql"\s*$/m.test(body) && /^\s*url\s*=\s*env\(\s*"DATABASE_URL"\s*\)\s*$/m.test(body),
    'validation', '迁移检查只支持使用 DATABASE_URL 的单一 MySQL 数据源且不能使用动态配置')
  return schema
}
