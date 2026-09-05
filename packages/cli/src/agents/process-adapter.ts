import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  AgentAdapter,
  AgentContext,
  AgentEventHandler,
  AgentResult,
  AgentSessionHandle,
  AgentTask,
} from '@zephyr-kanban/core'

interface CommandInvocation {
  readonly command: string
  readonly args: readonly string[]
}

export abstract class ProcessAgentAdapter implements AgentAdapter {
  abstract readonly type: string
  private readonly processes = new Map<string, ChildProcess>()

  protected abstract runInvocation(task: AgentTask, context: AgentContext): CommandInvocation
  protected abstract resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext): CommandInvocation
  protected abstract parseSessionId(line: string): string | null

  async run(
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
  ): Promise<AgentSessionHandle> {
    return this.launch(this.runInvocation(task, context), cwd, context, onEvent)
  }

  async resume(
    sessionId: string,
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
  ): Promise<AgentSessionHandle> {
    return this.launch(this.resumeInvocation(sessionId, task, context), cwd, context, onEvent, sessionId)
  }

  async stop(sessionId?: string): Promise<void> {
    const targets = sessionId === undefined
      ? [...new Set(this.processes.values())]
      : [this.processes.get(sessionId)].filter((value): value is ChildProcess => value !== undefined)
    for (const child of targets) {
      if (child.exitCode !== null || child.killed) continue
      child.kill('SIGTERM')
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL')
      }, 3_000)
      timer.unref()
    }
  }

  private launch(
    invocation: CommandInvocation,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
    resumedSessionId?: string,
  ): AgentSessionHandle {
    const fallbackSessionId = resumedSessionId ?? `${this.type}-local-${randomUUID()}`
    let currentSessionId = fallbackSessionId
    const child = spawn(invocation.command, [...invocation.args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.processes.set(fallbackSessionId, child)
    onEvent({ type: 'session', sessionId: fallbackSessionId })
    onEvent({ type: 'status', status: 'running' })

    const stdout: string[] = []
    const stderr: string[] = []
    const semanticOutput: string[] = []
    let lineBuffer = ''
    const capture = (target: string[], text: string): void => {
      target.push(text)
      while (target.reduce((sum, item) => sum + item.length, 0) > 262_144) target.shift()
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      capture(stdout, chunk)
      onEvent({ type: 'stdout', text: chunk })
      lineBuffer += chunk
      const lines = lineBuffer.split(/\r?\n/)
      lineBuffer = lines.pop() ?? ''
      for (const line of lines) {
        for (const text of jsonTextFragments(line)) capture(semanticOutput, text)
        const discovered = this.parseSessionId(line)
        if (discovered === null || discovered === currentSessionId) continue
        currentSessionId = discovered
        this.processes.set(discovered, child)
        onEvent({ type: 'session', sessionId: discovered })
      }
    })
    child.stderr.on('data', (chunk: string) => {
      capture(stderr, chunk)
      onEvent({ type: 'stderr', text: chunk })
    })

    const completed = new Promise<AgentResult>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => {
        for (const [key, value] of this.processes) if (value === child) this.processes.delete(key)
        if (lineBuffer !== '') for (const text of jsonTextFragments(lineBuffer)) capture(semanticOutput, text)
        const output = (semanticOutput.length > 0 ? semanticOutput.join('\n') : stdout.join('')).trim()
        const errorOutput = stderr.join('').trim()
        const summary = output || errorOutput || (signal === null ? 'Agent process finished without output' : `Agent stopped by ${signal}`)
        const exitCode = code
        onEvent({ type: 'status', status: code === 0 ? 'completed' : signal === null ? 'failed' : 'cancelled' })
        resolve({
          summary,
          exitCode,
          inputTokens: Math.ceil(context.prompt.length / 4),
          outputTokens: Math.ceil(summary.length / 4),
          tokenEstimated: true,
        })
      })
    })

    return {
      get sessionId() { return currentSessionId },
      completed,
    }
  }
}

function jsonTextFragments(line: string): readonly string[] {
  try {
    const value = JSON.parse(line) as unknown
    const found: string[] = []
    const visit = (candidate: unknown, key = ''): void => {
      if (typeof candidate === 'string') {
        if (['text', 'output_text', 'result'].includes(key) && candidate.trim() !== '') found.push(candidate)
        return
      }
      if (Array.isArray(candidate)) {
        for (const item of candidate) visit(item, key)
        return
      }
      if (typeof candidate !== 'object' || candidate === null) return
      for (const [childKey, child] of Object.entries(candidate)) visit(child, childKey)
    }
    visit(value)
    return found
  } catch {
    return []
  }
}

export function jsonSessionId(line: string): string | null {
  try {
    const value = JSON.parse(line) as Record<string, unknown>
    for (const key of ['session_id', 'sessionId', 'thread_id', 'threadId']) {
      if (typeof value[key] === 'string' && value[key] !== '') return value[key]
    }
    const nested = value.session ?? value.thread
    if (typeof nested === 'object' && nested !== null) {
      const id = (nested as Record<string, unknown>).id
      if (typeof id === 'string' && id !== '') return id
    }
  } catch {
    return null
  }
  return null
}
