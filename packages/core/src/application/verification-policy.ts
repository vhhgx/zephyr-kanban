import { freemem } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Config } from './collaboration-config.js'
import type { Snapshot } from './verification.js'

export interface TargetedCheck {
  id: string
  files: string[]
}

const checkName = /^(?:typecheck|check|lint|test)(?::[\w-]+)*$/
const fileName = /^(?:[\w-]+\/)*[\w.-]+\.[cm]?[jt]sx?$/

export function runsAllNodeTests(script: string) {
  return /^node --test(?: --test-(?:concurrency=\d+|reporter=spec))*$/.test(script.trim())
}

// 旧协议会把「未自测」写进 unfinished。只将能由既定整卡测试覆盖的纯交接说明归位。
// 文本不生成任何新命令，最终结果仍取自验收器，额外的未完成事项照常返工。
export function pendingSuiteNote(note: string, before: Snapshot, changed: string[]) {
  const script = before.scripts.test
  if (!script || !changed.length) return false
  const match = /^(?:(?:按(?:本步骤)?要求)?未自测[，,。]\s*)?(?:待|交由|由)验收器(?:执行|运行)\s*(.+?)[。.]?$/.exec(note.trim())
  if (!match) return false
  const check = match[1]!.replace(/^`([^`]+)`$/, '$1')
  if (check === '项目检查' || check === '测试' || check === before.manager + ' run test' || check === before.manager + ' test') return true
  if (!runsAllNodeTests(script)) return false
  const path = /^node --test (?:\.\/)?((?:[\w-]+\/)*[\w.-]+\.test\.[cm]?js)$/.exec(check)?.[1]
  return !!path && !path.split('/').includes('node_modules') && changed.includes(path)
}

// 问题中的文本只用于选择已有脚本和测试文件，永远不作为 shell 命令。
export function requestedChecks(question: string, baseline: Snapshot, available: Snapshot): TargetedCheck[] {
  if (!/(?:代跑|运行|验收器|无法自测|无终端|没有终端|执行命令|定向验收|run (?:the )?(?:tests|checks)|no terminal)/i.test(question) ||
      /[;&|<>$\\\r]|(?:删|写入|越界|修改范围|是否需要|迁移|安装)/.test(question)) return []
  const tasks: TargetedCheck[] = []
  const text = question.replaceAll('\x60', '')
  for (const match of text.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.@/-]+)((?:[ \t]+[\w./-]+)*)/g)) {
    const id = match[1]!
    if (!checkName.test(id) || id === 'test:setup' || !Object.hasOwn(baseline.scripts, id)) return []
    const args = (match[2] ?? '').trim().split(/\s+/).filter(Boolean)
    if (args[0] === '--') args.shift()
    if (args.length && (!id.startsWith('test') || args.length > 12)) return []
    const files = args.map(path => path.replace(/^\.\//, ''))
    if (!files.every(path => fileName.test(path) && !path.startsWith('-') && !path.includes('..') && available.tests.includes(path))) return []
    if (tasks.some(task => task.id === id) || tasks.length >= 4) return []
    tasks.push({ id, files })
  }
  return tasks
}

export function assertTargetedChecks(tasks: TargetedCheck[], before: Snapshot, after: Snapshot) {
  for (const { id, files } of tasks) {
    if (!checkName.test(id) || id === 'test:setup' || !Object.hasOwn(before.scripts, id) ||
        ['pre' + id, id, 'post' + id].some(key => before.scripts[key] !== after.scripts[key]) ||
        !files.every(path => fileName.test(path) && !path.startsWith('-') && !path.includes('..') && after.tests.includes(path))) {
      throw new Error('定向验收脚本或测试文件发生变化，请核对后重试')
    }
  }
}

// 不同项目共用同一台主机。正在执行的项目中，按最小并发上限控制新任务。
const running = new Map<symbol, number>()
export async function withCheckCapacity<T>(cfg: Pick<Config, 'maxConcurrentChecks'|'minMemoryMB'>,
  signal: AbortSignal, run: () => Promise<T>) {
  const id = Symbol()
  let lowSince = 0
  while (true) {
    signal.throwIfAborted()
    const available = Math.floor((process.availableMemory?.() ?? freemem()) / 1048576)
    if (running.size < Math.min(cfg.maxConcurrentChecks, ...running.values()) && available >= cfg.minMemoryMB) break
    if (!running.size && available < cfg.minMemoryMB) {
      lowSince ||= Date.now()
      if (Date.now() - lowSince > 15_000)
        throw new Error('可用内存仅 ' + available + ' MB，低于验收设置的 ' + cfg.minMemoryMB + ' MB。请释放内存后重试')
    } else lowSince = 0
    await sleep(200, undefined, { signal })
  }
  running.set(id, cfg.maxConcurrentChecks)
  try {
    return await run()
  } finally {
    running.delete(id)
  }
}

export function installArgs(manager: string, policy: Config['installPolicy'], workspace: boolean): string[] {
  const args = manager === 'npm' ? ['ci', '--no-audit', '--no-fund'] : ['install', '--frozen-lockfile']
  if (manager === 'pnpm' && !workspace) args.push('--ignore-workspace')
  if (policy === 'cached' && (manager === 'npm' || manager === 'pnpm')) args.push('--prefer-offline')
  return args
}

// 识别可操作的环境故障，普通断言失败仍交给对应的开发步骤返工。
export function environmentProblem(log: string) {
  if (/\b(?:ENOSPC|EDQUOT)\b/.test(log)) return '磁盘空间或配额不足，请清理磁盘后重试'
  if (/\b(?:EACCES|EPERM|EROFS)\b/.test(log)) return '文件无法读写，请检查工作目录和缓存目录的权限'
  if (/EBADENGINE|ERR_PNPM_UNSUPPORTED_ENGINE|Unsupported engine/i.test(log)) return '运行时版本不匹配，请按项目要求切换 Node 或包管理器版本'
  if (/ERR_PNPM_(?:OUTDATED_LOCKFILE|FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE)|npm ci.*(?:in sync|package-lock)|lockfile would have been modified/i.test(log))
    return '锁文件和依赖清单不一致，请用项目指定的包管理器更新并核对锁文件'
  if (/ENOTFOUND|EAI_AGAIN|ERR_PNPM_META_FETCH_FAIL|ETIMEDOUT|ECONNRESET|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE/i.test(log))
    return '依赖源或服务连接失败，请检查网络、代理和证书'
  if (/(?:^|\n)\s*(?:Error:\s*)?(?:(?:缺少\s*|Missing |Environment variable not found:\s*)TEST_DATABASE_URL\b|TEST_DATABASE_URL (?:is required|is not set))/i.test(log))
    return '缺少 TEST_DATABASE_URL。请为项目配置可清空的独立测试库。MySQL 项目也可在「测试环境」选择「临时 MySQL 8」后重试。请勿使用开发库或生产库。'
  if (/P100[01]\b|Environment variable not found:\s*DATABASE_URL|(?:ECONNREFUSED|connect failed).*(?:3306|5432|6379)|no such table:|relation .* does not exist/i.test(log))
    return '测试数据库不可用或缺少表，请配置独立测试库，并提供 test:setup 脚本准备数据'
  if (/Cannot find (?:module|package) ['"](?:@?[\w-]+\/)?[\w.-]+['"]|@prisma\/client did not initialize|(?:^|\s)(?:tsc|vite|vitest|jest|pnpm|npm): (?:command )?not found|spawn (?:npm|pnpm|yarn|bun) ENOENT/i.test(log))
    return '缺少项目依赖或工具，请检查锁文件、依赖安装记录和生成步骤'
  if (/JavaScript heap out of memory|Allocation failed - JavaScript heap/i.test(log))
    return '进程内存不足，请降低并发并检查 Node 内存设置'
  return null
}
