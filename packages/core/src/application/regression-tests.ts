import { parse } from '@babel/parser'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { testFile } from './verification.js'

/** 只把明确要求增改测试的验收项当作依据。单独要求运行测试不扩大写入范围。 */
export function needsTests(criteria: string) {
  return criteria.split(/[。；;\n]/).some(part => {
    if (/(?:无需|不必|不要|禁止|不得|不允许).{0,16}(?:测试|用例)|(?:do not|don't|no need to) .{0,40}tests?\b/i.test(part)) return false
    return /(?:新增|补充|增加|添加|覆盖|编写|保留|更新|完善|修改|调整)[^，,]{0,60}(?:测试|用例)|(?:add|write|update) .{0,40}tests?\b/i.test(part) ||
      /测试(?:凭据|用例|代码|数据|脚本|文件|配置|环境变量)(?:也|需|必须|应|统一|要)*(?:改为|改用|改成|替换|迁移|移除|更新|调整)/.test(part)
  })
}

// 只匹配同目录或镜像测试目录下的同名测试，保留 monorepo 所属包路径。
export function namedTest(scope: readonly string[], path: string) {
  if (!testFile(path)) return false
  if (/\.(?:kt|java|cs)$/.test(path)) {
    const source = path.replace(/(?:Test|Tests|Spec)(\.\w+)$/, '$1').replace(/(^|\/)src\/(?:test|androidTest)\//, '$1src/main/')
    return path !== source && scope.includes(source)
  }
  const web = /\.[cm]?[jt]sx?$/.test(path)
  if (!web && !/\.(?:py|go|rs)$/.test(path)) return false
  const test = path.replace(/(?:\.(?:spec|test)|_test)?\.[^.]+$/, '').replace(/(^|\/)(?:tests?|__tests__)\//, '$1')
    .replace(/(^|\/)test_([^/]+)$/, '$1$2')
  return scope.some(file => {
    if (web ? !/\.(?:vue|[cm]?[jt]sx?)$/.test(file) : posix.extname(file) !== posix.extname(path)) return false
    const base = file.replace(/\.[^.]+$/, '')
    return base === test || base.replace(/(^|\/)src\//, '$1') === test
  })
}

// 只读取语法中的字面量导入。注释、字符串、类型引用和运行时拼接路径不能用来扩展范围。
function imports(source: string, path: string) {
  const { program } = parse(source, {
    sourceType: 'unambiguous', createImportExpressions: true, attachComment: false,
    plugins: path.endsWith('tsx') ? ['typescript', 'jsx'] : path.endsWith('ts') ? ['typescript'] : ['jsx'],
  })
  const paths: string[] = []
  for (const node of program.body) {
    if (node.type === 'ImportDeclaration' && node.importKind !== 'type' && (!node.specifiers.length || node.specifiers.some(
      item => item.type !== 'ImportSpecifier' || item.importKind !== 'type',
    ))) paths.push(node.source.value)
    if (node.type !== 'VariableDeclaration') continue
    for (const { init } of node.declarations) {
      const value = init?.type === 'AwaitExpression' ? init.argument : init
      if (value?.type === 'ImportExpression' && value.source.type === 'StringLiteral') paths.push(value.source.value)
      if (value?.type === 'CallExpression' && value.callee.type === 'Identifier' && value.callee.name === 'require' &&
          value.arguments.length === 1 && value.arguments[0]?.type === 'StringLiteral') paths.push(value.arguments[0].value)
    }
  }
  return paths
}

/** 在执行前查找同包内的直接导入和按模块命名的集成测试，不加载被测代码。 */
export function linkedRegressionTests(root: string, tests: string[], scope: string[]) {
  const matches = new Map<string, string[]>()
  const targets = new Set(scope.filter(file => !testFile(file) && /^(?:[\w-]+\/)*[\w.-]+\.(?:vue|[cm]?[jt]sx?)$/.test(file)))
  if (!targets.size) return matches
  const packages = new Map<string, string>()
  const packageDir = (dir: string): string => {
    const cached = packages.get(dir)
    if (cached) return cached
    const owner = dir === '.' || existsSync(join(root, dir, 'package.json')) ? dir : packageDir(posix.dirname(dir))
    packages.set(dir, owner)
    return owner
  }
  const roots = new Set([...targets].map(file => packageDir(posix.dirname(file))))
  const targetsByStem = new Set([...targets].map(file => file.slice(0, -posix.extname(file).length)))
  const names = [...targets].map(file => posix.basename(file, posix.extname(file)))
  for (const test of tests) {
    if (!/^(?:[\w-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(test)) continue
    const dir = posix.dirname(test)
    if (!roots.has(packageDir(dir))) continue
    try {
      const path = join(root, test)
      const info = lstatSync(path)
      if (!info.isFile() || info.size > 512 * 1024) continue
      const sources = new Set<string>()
      // 集成测试常只导入应用入口。模块目录、测试主名和源码目录都必须匹配。
      const moduleName = posix.basename(test).match(/^([\w-]+)\.integration\.(?:test|spec)\.[cm]?[jt]sx?$/)?.[1]
      if (moduleName && moduleName === posix.basename(dir) && /(?:^|\/)(?:modules|features)\//.test(dir)) {
        for (const target of targets) if (posix.dirname(target) === dir) sources.add(target)
      }
      const source = readFileSync(path, 'utf8')
      if (!sources.size && !names.some(name => source.includes(name))) continue
      for (const specifier of imports(source, test)) {
        if (!/^\.\.?\//.test(specifier)) continue
        let file = posix.join(dir, specifier)
        if (!targets.has(file)) {
          // 省略扩展名或 TS 源码使用 JS 导入后缀时，只有一个实际候选才可推断。
          const stem = file.replace(/\.[cm]?js$/, '')
          if (!targetsByStem.has(stem) || existsSync(join(root, file))) continue
          const extensions = file === stem ? ['js', 'ts', 'mjs', 'mts', 'cjs', 'cts', 'jsx', 'tsx']
            : file.endsWith('.js') ? ['ts', 'tsx'] : [file.endsWith('.mjs') ? 'mts' : 'cts']
          const candidates = extensions.map(ext => stem + '.' + ext)
            .filter(candidate => existsSync(join(root, candidate)))
          if (candidates.length !== 1) continue
          file = candidates[0]!
        }
        if (targets.has(file) && packageDir(posix.dirname(file)) === packageDir(dir)) sources.add(file)
      }
      if (sources.size) matches.set(test, [...sources])
    } catch {
      // 无法确定导入关系时仍走原来的范围检查。
    }
  }
  return matches
}
