import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { ProcessAgentAdapter } from '../src/agents/process-adapter.js'
import type { AgentTask } from '@zephyr-kanban/core'

const supported = process.platform === 'linux' && spawnSync('/usr/bin/systemd-run', [
  '--user', '--scope', '--quiet', '--expand-environment=no', '-p', 'MemoryMax=128M',
  '-p', 'MemorySwapMax=0', '-p', 'OOMPolicy=kill', '--', '/usr/bin/true',
], { timeout: 2000 }).status === 0

const task: AgentTask = { cardId: 'session:guard-test', type: 'requirement', title: '', instruction: '', acceptanceCriteria: '' }
const context = { prompt: '', frozenContext: '', assistantMemoryLimitMB: 128 }
class LocalAdapter extends ProcessAgentAdapter {
  readonly type = 'fixture'
  constructor(private readonly script: string) { super() }
  protected runInvocation() {
    return { command: process.execPath, args: ['-e', this.script, '$HOME two words'], stdin: 'input' }
  }
  protected resumeInvocation() { return this.runInvocation() }
  protected parseSessionId(line: string) { return line.match(/^session=(.*)$/)?.[1] ?? null }
}

it('does not retain an exited process when the session id arrives without a final newline', async () => {
  const adapter = new LocalAdapter("process.stderr.write('session=no-newline')")
  const handle = await adapter.run(task, process.cwd(), { prompt: '', frozenContext: '' }, () => {})
  await handle.completed
  expect(handle.sessionId).toBe('no-newline')
  expect(adapter['processes'].size).toBe(0)
})

describe.skipIf(!supported)('assistant process tree on Linux', () => {
  it('limits a child of the CLI, preserves stdin and literal arguments, and releases the reservation', async () => {
    const adapter = new LocalAdapter(`
      const fs = require('fs')
      const group = require('child_process').execFileSync('/usr/bin/cat', ['/proc/self/cgroup'], {encoding:'utf8'}).trim().split(':').pop()
      const read = name => fs.readFileSync('/sys/fs/cgroup'+group+'/'+name,'utf8').trim()
      console.log([read('memory.max'),read('memory.swap.max'),read('memory.oom.group'),process.argv[1],fs.readFileSync(0,'utf8')].join('|'))
    `)
    for (const resume of [false, true]) {
      const handle = resume ? await adapter.resume('x', task, process.cwd(), context, () => {})
        : await adapter.run(task, process.cwd(), context, () => {})
      expect(adapter.assistantMemory().reservedMB).toBeGreaterThan(0)
      expect(await handle.completed).toMatchObject({ exitCode: 0, summary: '134217728|0|1|$HOME two words|input' })
      expect(adapter.assistantMemory().reservedMB).toBe(0)
    }
  })

  it('stops a detached child on cancellation and returns the allowance', async () => {
    const adapter = new LocalAdapter(`
      const child = require('node:child_process').spawn(process.execPath, ['-e','setTimeout(()=>{}, 8000)'], {detached:true,stdio:'ignore'})
      console.log(require('node:fs').readFileSync('/proc/'+child.pid+'/cgroup','utf8').trim().split(':').pop())
      setTimeout(()=>{}, 8000)
    `)
    let group = ''
    const handle = await adapter.run(task, process.cwd(), context, e => {
      if (e.type === 'stdout') group = e.text.trim()
    })
    try {
      await vi.waitFor(() => expect(group).toMatch(/\/zephyr-assistant-[a-f0-9-]+\.scope$/), { timeout: 3000 })
    } finally { await adapter.stop(handle.sessionId) }
    await handle.completed
    await vi.waitFor(() => expect(existsSync('/sys/fs/cgroup' + group)).toBe(false), { timeout: 5000 })
    expect(adapter.assistantMemory().reservedMB).toBe(0)
  }, 12_000)

  it('reports a scoped memory kill even if the assistant already started answering', async () => {
    const adapter = new LocalAdapter(`
      const fs = require('fs')
      const group = fs.readFileSync('/proc/self/cgroup','utf8').trim().split(':').pop()
      if (!group.includes('/zephyr-assistant-') || fs.readFileSync('/sys/fs/cgroup'+group+'/memory.max','utf8').trim() !== '134217728') process.exit(12)
      console.log('partial response')
      require('node:child_process').execFileSync(process.execPath, ['-e','Buffer.alloc(140 * 1024 * 1024, 1)'])
    `)
    const handle = await adapter.run(task, process.cwd(), context, () => {})
    await expect(handle.completed).rejects.toThrow(/128 MiB.*内存/)
    expect(adapter.assistantMemory().reservedMB).toBe(0)
  }, 20_000)
})
