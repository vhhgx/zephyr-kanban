import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  HARNESS_BRIDGE_PREFIX,
  makeHarnessBridgeRoutes,
  registerWithStandalone,
  unregisterFromStandalone,
} from './bridge.js'

export interface Config {
  readonly serverUrl?: string
  readonly maxTitleBytes?: number
  readonly maxPromptBytes?: number
  readonly maxCommentBytes?: number
}

export type ZephyrCardType = 'project' | 'requirement' | 'bug' | 'task' | 'acceptance' | 'memo' | 'feature' | 'document' | 'version'

export interface AgentTask {
  readonly cardId: string
  readonly type: ZephyrCardType
  readonly title: string
  readonly instruction: string
  readonly acceptanceCriteria: string
  readonly permissionMode?: string
}

export interface AgentContext {
  readonly prompt: string
  readonly frozenContext: string
}

export type AgentEvent =
  | { readonly type: 'session'; readonly sessionId: string }
  | { readonly type: 'stdout' | 'stderr'; readonly text: string }
  | { readonly type: 'status'; readonly status: 'running' | 'completed' | 'failed' | 'cancelled' }

export interface AgentResult {
  readonly summary: string
  readonly exitCode: number | null
  readonly inputTokens: number
  readonly outputTokens: number
  readonly tokenEstimated: boolean
}

export interface AgentSessionHandle {
  readonly sessionId: string
  readonly completed: Promise<AgentResult>
}

export type AgentEventHandler = (event: AgentEvent) => void

export interface AgentAdapter {
  readonly type: string
  readonly permissionModes?: readonly string[]
  readonly defaultPermissionMode?: string
  run(task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle>
  resume(sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle>
  stop(sessionId?: string): Promise<void>
}

export interface HarnessSessionGateway {
  create(request: { sessionId: string; cwd: string }): Promise<{ sessionId: string }>
  prompt(request: { sessionId: string; requestId: string; text: string }): Promise<void>
  cancel(request: { sessionId: string }): Promise<void>
  completion(request: { sessionId: string; startedAt: number; signal: AbortSignal }): Promise<AgentResult>
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('Harness execution cancelled'))
    }
    if (signal.aborted) {
      abort()
      return
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function eventText(event: { type?: unknown; data?: unknown }): string {
  if (event.type === 'assistant/chunk') {
    const chunk = (event.data as { chunk?: { type?: unknown; text?: unknown } } | undefined)?.chunk
    return chunk?.type === 'text-delta' && typeof chunk.text === 'string' ? chunk.text : ''
  }
  if (event.type !== 'assistant/message') return ''
  const content = (event.data as { message?: { content?: unknown } } | undefined)?.message?.content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => typeof block === 'object' && block !== null
    && (block as { type?: unknown }).type === 'text'
    && typeof (block as { text?: unknown }).text === 'string'
    ? [(block as { text: string }).text]
    : []).join('\n')
}

export function summarizeHarnessEvents(events: readonly { type?: unknown; data?: unknown }[]): string {
  const messages = events
    .filter(event => event.type === 'assistant/message')
    .map(eventText)
    .filter(Boolean)
  if (messages.length > 0) return messages.at(-1)?.trim() ?? ''
  return events
    .filter(event => event.type === 'assistant/chunk')
    .map(eventText)
    .join('')
    .trim()
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    zephyrKanbanHost: ZephyrKanbanHostService
  }
}

export class HarnessAgentAdapter implements AgentAdapter {
  readonly type = 'harness'
  readonly permissionModes = ['default'] as const
  readonly defaultPermissionMode = 'default'
  private readonly active = new Map<string, AbortController>()

  constructor(
    private readonly gateway: HarnessSessionGateway,
    private readonly maxPromptBytes = 65_536,
  ) {}

  async run(task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    const requestedId = crypto.randomUUID()
    const created = await this.gateway.create({ sessionId: requestedId, cwd })
    return this.prompt(created.sessionId, task, context, onEvent)
  }

  async resume(sessionId: string, task: AgentTask, _cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    return this.prompt(sessionId, task, context, onEvent)
  }

  async stop(sessionId: string): Promise<void> {
    await this.cancelSessions([sessionId])
  }

  async stopAll(): Promise<void> {
    await this.cancelSessions([...this.active.keys()])
  }

  private async cancelSessions(sessionIds: readonly string[]): Promise<void> {
    await Promise.allSettled(sessionIds.map(async id => {
      this.active.get(id)?.abort(new Error('Harness execution cancelled'))
      await this.gateway.cancel({ sessionId: id })
    }))
  }

  private async prompt(sessionId: string, _task: AgentTask, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    if (new TextEncoder().encode(context.prompt).byteLength > this.maxPromptBytes) {
      throw new Error(`Harness prompt exceeds ${this.maxPromptBytes} bytes`)
    }
    onEvent({ type: 'session', sessionId })
    onEvent({ type: 'status', status: 'running' })
    const startedAt = Date.now()
    await this.gateway.prompt({ sessionId, requestId: `zephyr-${crypto.randomUUID()}`, text: context.prompt })
    const controller = new AbortController()
    this.active.set(sessionId, controller)
    const completed = this.gateway.completion({ sessionId, startedAt, signal: controller.signal })
      .then(result => {
        const settled = { ...result, inputTokens: result.inputTokens || Math.ceil(context.prompt.length / 4) }
        if (settled.summary) onEvent({ type: settled.exitCode === 0 ? 'stdout' : 'stderr', text: settled.summary })
        onEvent({ type: 'status', status: settled.exitCode === 0 ? 'completed' : settled.exitCode === null ? 'cancelled' : 'failed' })
        return settled
      })
      .finally(() => { if (this.active.get(sessionId) === controller) this.active.delete(sessionId) })
    return {
      sessionId,
      completed,
    }
  }
}

class ApiProxyGateway implements HarnessSessionGateway {
  constructor(private readonly ctx: Context) {}

  async create(request: { sessionId: string; cwd: string }): Promise<{ sessionId: string }> {
    const response = await (this.ctx as unknown as {
      apiProxy: { sessions: { create(input: unknown): Promise<{ result: { ok: boolean; value?: { sessionId: string }; error?: { message: string } } }> } }
    }).apiProxy.sessions.create({
      rpcId: `zephyr-${crypto.randomUUID()}`,
      payload: { sessionId: request.sessionId, cwd: request.cwd },
    })
    if (!response.result.ok || response.result.value === undefined) throw new Error(response.result.error?.message ?? 'Harness session creation failed')
    return response.result.value
  }

  async prompt(request: { sessionId: string; requestId: string; text: string }): Promise<void> {
    const response = await (this.ctx as unknown as {
      apiProxy: { sessions: { prompt(input: unknown): Promise<{ result: { ok: boolean; error?: { message: string } } }> } }
    }).apiProxy.sessions.prompt({
      rpcId: request.requestId,
      payload: { sessionId: request.sessionId, mode: 'queue', content: [{ type: 'text', text: request.text }] },
    })
    if (!response.result.ok) throw new Error(response.result.error?.message ?? 'Harness prompt admission failed')
  }

  async cancel(request: { sessionId: string }): Promise<void> {
    const response = await (this.ctx as unknown as {
      apiProxy: { sessions: { cancel(input: unknown): Promise<{ result: { ok: boolean; error?: { message: string } } }> } }
    }).apiProxy.sessions.cancel({
      rpcId: `zephyr-${crypto.randomUUID()}`,
      payload: { sessionId: request.sessionId },
    })
    if (!response.result.ok) throw new Error(response.result.error?.message ?? 'Harness cancellation failed')
  }

  private static readonly MAX_COMPLETION_WAIT_MS = 30 * 60 * 1_000

  async completion(request: { sessionId: string; startedAt: number; signal: AbortSignal }): Promise<AgentResult> {
    const deadline = Date.now() + ApiProxyGateway.MAX_COMPLETION_WAIT_MS
    while (true) {
      request.signal.throwIfAborted()
      if (Date.now() >= deadline) {
        throw new Error(`Harness session completion timed out after ${ApiProxyGateway.MAX_COMPLETION_WAIT_MS}ms`)
      }
      const response = await (this.ctx as unknown as {
        apiProxy: { sessions: { history(input: unknown): Promise<{ result: { ok: boolean; value?: { events: { event: { type?: unknown; time?: unknown; seq?: unknown; data?: unknown } }[] }; error?: { message: string } } }> } }
      }).apiProxy.sessions.history({
        rpcId: `zephyr-${crypto.randomUUID()}`,
        payload: { sessionId: request.sessionId, maxMessages: 200 },
      })
      if (!response.result.ok || response.result.value === undefined) {
        throw new Error(response.result.error?.message ?? 'Harness session history failed')
      }
      const events = response.result.value.events
        .map(entry => entry.event)
        .filter(event => typeof event.time !== 'number' || event.time >= request.startedAt)
        .sort((left, right) => Number(left.seq ?? 0) - Number(right.seq ?? 0))
      const end = events.find(event => event.type === 'turn/end')
      if (end !== undefined) {
        const reason = (end.data as { reason?: { kind?: unknown } } | undefined)?.reason?.kind
        const summary = summarizeHarnessEvents(events) || 'Harness Agent completed without text output'
        const exitCode = reason === 'error' ? 1 : reason === 'cancelled' || reason === 'abort' ? null : 0
        return {
          summary,
          exitCode,
          inputTokens: 0,
          outputTokens: Math.ceil(summary.length / 4),
          tokenEstimated: true,
        }
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error(`Harness session completion timed out after ${ApiProxyGateway.MAX_COMPLETION_WAIT_MS}ms`)
      }
      await delay(Math.min(1_000, remaining), request.signal)
    }
  }
}

export class ZephyrKanbanHostService extends Service {
  static inject = ['apiProxy', 'webServer']
  readonly adapter: HarnessAgentAdapter
  readonly config: Required<Config>

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'zephyrKanbanHost')
    this.config = {
      serverUrl: config.serverUrl ?? 'http://127.0.0.1:4178',
      maxTitleBytes: config.maxTitleBytes ?? 4096,
      maxPromptBytes: config.maxPromptBytes ?? 65536,
      maxCommentBytes: config.maxCommentBytes ?? 32768,
    }
    this.adapter = new HarnessAgentAdapter(new ApiProxyGateway(ctx), this.config.maxPromptBytes)
  }

  async mountBridge(): Promise<() => Promise<void>> {
    const registrationId = crypto.randomUUID()
    const tokenBytes = crypto.getRandomValues(new Uint8Array(32))
    const token = [...tokenBytes].map(value => value.toString(16).padStart(2, '0')).join('')
    const bridgeUrl = `http://127.0.0.1:${this.ctx.webServer.port}${HARNESS_BRIDGE_PREFIX}`
    const registration = { registrationId, bridgeUrl, token }
    const routeDisposers = makeHarnessBridgeRoutes(this.adapter, this.config, token)
      .map(route => this.ctx.webServer.register(route))
    let disposed = false
    let registered = false
    const heartbeat = async (): Promise<void> => {
      if (disposed) return
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3_000)
      try { registered = await registerWithStandalone(this.config.serverUrl, registration, controller.signal) }
      catch { registered = false }
      finally { clearTimeout(timer) }
    }
    await heartbeat()
    const interval = setInterval(() => { void heartbeat() }, 5_000)
    return async () => {
      disposed = true
      clearInterval(interval)
      if (registered) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 2_000)
        try { await unregisterFromStandalone(this.config.serverUrl, registrationId, controller.signal) }
        catch { /* standalone may already be stopped */ }
        finally { clearTimeout(timer) }
      }
      for (const dispose of routeDisposers.reverse()) dispose()
      await this.adapter.stopAll().catch(() => undefined)
    }
  }
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const plugin = ctx.plugin(ZephyrKanbanHostService, config)
  await plugin.await()
  ctx.effect(() => plugin.dispose, 'zephyr-kanban: host service')
  await ctx.effect(() => ctx.zephyrKanbanHost.mountBridge(), 'zephyr-kanban: Harness bridge')
}
