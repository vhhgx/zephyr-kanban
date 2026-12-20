import { spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { freemem } from 'node:os'
import type { CommandInvocation } from './process-adapter.js'

const MiB = 1024 * 1024
const runner = '/usr/bin/systemd-run'
const ctl = '/usr/bin/systemctl'
const scopes = new Map<ChildProcess, { name: string; limitMB: number }>()

// --scope keeps the caller's working directory, pipes and environment. Never let
// systemd expand dollar expressions in a prompt or record it as the unit title.
function options(limitMB: number): string[] {
  return [
    '--user', '--scope', '--quiet', '--no-ask-password', '--expand-environment=no',
    '--description=Zephyr AI assistant', '-p', 'TimeoutStopSec=3s', '-p', 'OOMPolicy=kill',
    '-p', 'MemorySwapMax=0', '-p', 'MemoryHigh=' + Math.floor(limitMB * 0.95) + 'M',
    '-p', 'MemoryMax=' + limitMB + 'M',
  ]
}

// A successful systemd-run alone doesn't prove the user manager has been
// delegated the memory controller. Read the effective limits inside the scope.
const probe = `
  const read = path => require('node:fs').readFileSync(path, 'utf8').trim()
  const group = read('/proc/self/cgroup').match(/^0::(\\/.*)$/m)[1]
  const value = name => read('/sys/fs/cgroup' + group + '/memory.' + name)
  if (value('max') !== '134217728' || value('swap.max') !== '0' || value('oom.group') !== '1') process.exit(1)
`
let supported = false
let retryAfter = 0
export function assistantMemoryIsolation(): boolean {
  if (supported || Date.now() < retryAfter) return supported
  retryAfter = Date.now() + 60_000
  supported = process.platform === 'linux' && existsSync('/sys/fs/cgroup/cgroup.controllers') &&
    existsSync(ctl) && existsSync(runner) &&
    spawnSync(runner, [...options(128), '--', process.execPath, '--input-type=commonjs', '-e', probe], {
      timeout: 1500, stdio: 'ignore',
    }).status === 0
  return supported
}

/** Keep the unspent part of concurrent turns' allowances out of the next
 * allocation. Anonymous and shared memory already reduce MemAvailable. */
export function assistantMemoryHeadroom() {
  let reservedMB = 0
  for (const [child, scope] of scopes) {
    let usedMB = 0
    try {
      const group = readFileSync('/proc/' + child.pid + '/cgroup', 'utf8').match(/^0::(\/.*)$/m)?.[1]
      if (group?.endsWith('/' + scope.name)) {
        const stat = readFileSync('/sys/fs/cgroup' + group + '/memory.stat', 'utf8')
        const bytes = Number(stat.match(/^anon (\d+)$/m)?.[1] ?? 0) + Number(stat.match(/^shmem (\d+)$/m)?.[1] ?? 0)
        usedMB = Math.floor(bytes / MiB)
      }
    } catch { /* The child may still be joining the scope. Reserve the entire allowance. */ }
    reservedMB += Math.max(0, scope.limitMB - usedMB)
  }
  return { availableMB: Math.floor((process.availableMemory?.() ?? freemem()) / MiB), reservedMB }
}

export function assistantScope(invocation: CommandInvocation, limitMB: number | undefined) {
  if (limitMB === undefined || !assistantMemoryIsolation()) return
  const name = 'zephyr-assistant-' + randomUUID() + '.scope'
  return {
    invocation: {
      ...invocation, command: runner,
      args: [...options(limitMB), '--unit=' + name, '--', invocation.command, ...invocation.args],
    },
    track(child: ChildProcess) { scopes.set(child, { name, limitMB }) },
  }
}

// Only stop a scope created for this turn. Never signal the server's cgroup
// or a shared Gradle/adb daemon that predates the assistant.
export function stopAssistantScope(child: ChildProcess): void {
  const scope = scopes.get(child)
  if (scope) spawnSync(ctl, ['--user', '--no-block', 'stop', scope.name], { stdio: 'ignore', timeout: 1000 })
}

export function releaseAssistantScope(child: ChildProcess, signal?: NodeJS.Signals | null): Error | undefined {
  const scope = scopes.get(child)
  if (!scope) return
  scopes.delete(child)
  if (signal !== 'SIGKILL') return
  const result = spawnSync(ctl, ['--user', 'show', '--property=Result', '--value', scope.name], {
    encoding: 'utf8', timeout: 1000,
  })
  if (result.stdout?.trim() !== 'oom-kill') return
  spawnSync(ctl, ['--user', 'reset-failed', scope.name], { stdio: 'ignore', timeout: 1000 })
  return new Error('本轮助手及子进程达到 ' + scope.limitMB + ' MiB 内存上限，已停止本轮。请检查已写入的文件，分开执行构建和模拟器测试后重试。')
}
