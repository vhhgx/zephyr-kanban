import { randomUUID } from 'node:crypto'
import type {
  AgentAdapter,
  AgentContext,
  AgentEvent,
  AgentEventHandler,
  AgentResult,
  AgentSessionHandle,
  AgentTask,
} from '@zephyr-kanban/core'

interface BridgeEventMessage {
  readonly kind: 'event'
  readonly event: AgentEvent
}

interface BridgeResultMessage {
  readonly kind: 'result'
  readonly result: AgentResult
}

interface BridgeErrorMessage {
  readonly kind: 'error'
  readonly message: string
}

type BridgeMessage = BridgeEventMessage | BridgeResultMessage | BridgeErrorMessage

export interface HarnessBridgeAdapterOptions {
  readonly bridgeUrl: string
  readonly token: string
  readonly registrationId: string
  readonly fetch?: typeof fetch
  readonly admissionTimeoutMs?: number
}

function isAgentEvent(value: unknown): value is AgentEvent {
  if (typeof value !== 'object' || value === null) return false
  const event = value as Partial<AgentEvent>
  if (event.type === 'session') return typeof event.sessionId === 'string' && event.sessionId !== ''
  if (event.type === 'stdout' || event.type === 'stderr') return typeof event.text === 'string'
  return event.type === 'status' && ['running', 'completed', 'failed', 'cancelled'].includes(String(event.status))
}

function bridgeMessage(line: string): BridgeMessage {
  const value = JSON.parse(line) as Record<string, unknown>
  if (value.kind === 'event' && isAgentEvent(value.event)) return { kind: 'event', event: value.event }
  if (value.kind === 'result' && typeof value.result === 'object' && value.result !== null) {
    const result = value.result as Partial<AgentResult>
    if (typeof result.summary === 'string'
      && (typeof result.exitCode === 'number' || result.exitCode === null)
      && typeof result.inputTokens === 'number'
      && typeof result.outputTokens === 'number'
      && typeof result.tokenEstimated === 'boolean') {
      return { kind: 'result', result: result as AgentResult }
    }
  }
  if (value.kind === 'error' && typeof value.message === 'string') return { kind: 'error', message: value.message }
  throw new Error('Harness bridge returned an invalid event')
}

const MAX_STREAM_BUFFER_CHARS = 4 * 1024 * 1024

export class HarnessBridgeAdapter implements AgentAdapter {
  readonly type = 'harness'
  readonly permissionModes = ['default'] as const
  readonly defaultPermissionMode = 'default'
  readonly registrationId: string
  private readonly bridgeUrl: string
  private readonly token: string
  private readonly fetcher: typeof fetch
  private readonly admissionTimeoutMs: number
  private readonly active = new Map<string, AbortController>()

  constructor(options: HarnessBridgeAdapterOptions) {
    this.bridgeUrl = options.bridgeUrl.replace(/\/+$/, '')
    this.token = options.token
    this.registrationId = options.registrationId
    this.fetcher = options.fetch ?? fetch
    this.admissionTimeoutMs = options.admissionTimeoutMs ?? 10_000
  }

  matchesRegistration(bridgeUrl: string, token: string): boolean {
    return this.bridgeUrl === bridgeUrl.replace(/\/+$/, '') && this.token === token
  }

  async health(): Promise<void> {
    const response = await this.fetcher(`${this.bridgeUrl}/health`, {
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(3_000),
    })
    if (!response.ok) throw new Error(`Harness bridge health check failed (${response.status})`)
    const body = await response.json() as { service?: unknown; adapterType?: unknown }
    if (body.service !== 'zephyr-kanban-harness-bridge' || body.adapterType !== this.type) {
      throw new Error('Harness bridge identity is invalid')
    }
  }

  async run(task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    return await this.launch('run', task, cwd, context, onEvent)
  }

  async resume(sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    return await this.launch('resume', task, cwd, context, onEvent, sessionId)
  }

  async stop(sessionId: string): Promise<void> {
    await this.requestStop([sessionId], { sessionId })
  }

  async stopAll(): Promise<void> {
    await this.requestStop([...this.active.keys()], { all: true })
  }

  private async requestStop(sessionIds: readonly string[], body: Record<string, unknown>): Promise<void> {
    const targets = sessionIds
      .map(id => this.active.get(id))
      .filter((value): value is AbortController => value !== undefined)
    try {
      const response = await this.fetcher(`${this.bridgeUrl}/stop`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok) throw new Error(`Harness bridge stop failed (${response.status})`)
    } finally {
      for (const controller of targets) controller.abort(new Error('Harness bridge execution stopped'))
    }
  }

  private async launch(
    operation: 'run' | 'resume',
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
    resumeSessionId?: string,
  ): Promise<AgentSessionHandle> {
    const pendingId = resumeSessionId ?? `harness-bridge-pending-${randomUUID()}`
    let currentSessionId = resumeSessionId ?? ''
    let sessionSettled = false
    let resolveSession!: (sessionId: string) => void
    let rejectSession!: (error: unknown) => void
    const sessionReady = new Promise<string>((resolve, reject) => {
      resolveSession = resolve
      rejectSession = reject
    })
    const controller = new AbortController()
    this.active.set(pendingId, controller)
    const admissionTimer = setTimeout(() => {
      controller.abort(new Error('Harness bridge session admission timed out'))
    }, this.admissionTimeoutMs)
    admissionTimer.unref?.()

    const response = await this.fetcher(`${this.bridgeUrl}/execute`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ operation, ...(resumeSessionId === undefined ? {} : { sessionId: resumeSessionId }), task, cwd, context }),
      signal: controller.signal,
    }).catch(error => {
      clearTimeout(admissionTimer)
      this.active.delete(pendingId)
      throw error
    })
    if (!response.ok || response.body === null) {
      clearTimeout(admissionTimer)
      this.active.delete(pendingId)
      throw new Error(`Harness bridge execution failed (${response.status})`)
    }

    const completed = (async (): Promise<AgentResult> => {
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let result: AgentResult | undefined
      const consume = (line: string): void => {
        if (line.trim() === '') return
        const message = bridgeMessage(line)
        if (message.kind === 'error') throw new Error(message.message)
        if (message.kind === 'result') {
          result = message.result
          return
        }
        if (message.event.type === 'session') {
          currentSessionId = message.event.sessionId
          this.active.delete(pendingId)
          this.active.set(currentSessionId, controller)
          if (!sessionSettled) {
            sessionSettled = true
            clearTimeout(admissionTimer)
            resolveSession(currentSessionId)
          }
        }
        onEvent(message.event)
      }
      try {
        while (true) {
          const chunk = await reader.read()
          buffer += decoder.decode(chunk.value, { stream: !chunk.done })
          if (buffer.length > MAX_STREAM_BUFFER_CHARS) {
            const error = new Error('Harness bridge stream buffer exceeded limit')
            controller.abort(error)
            throw error
          }
          const lines = buffer.split(/\r?\n/)
          buffer = lines.pop() ?? ''
          for (const line of lines) consume(line)
          if (chunk.done) break
        }
        if (buffer !== '') consume(buffer)
        if (result === undefined) throw new Error('Harness bridge closed before returning a result')
        if (!sessionSettled) throw new Error('Harness bridge returned no session identity')
        return result
      } catch (error) {
        if (!sessionSettled) {
          sessionSettled = true
          clearTimeout(admissionTimer)
          rejectSession(error)
        }
        throw error
      } finally {
        clearTimeout(admissionTimer)
        this.active.delete(pendingId)
        if (currentSessionId !== '') this.active.delete(currentSessionId)
        reader.releaseLock()
      }
    })()
    void completed.catch(() => undefined)
    currentSessionId = await sessionReady
    return {
      get sessionId() { return currentSessionId },
      completed,
    }
  }
}
