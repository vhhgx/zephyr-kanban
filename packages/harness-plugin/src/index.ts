import { Context, Service } from '@deepseek-ai/cordis'
import type {
  AgentAdapter,
  AgentContext,
  AgentEventHandler,
  AgentSessionHandle,
  AgentTask,
} from '@zephyr-kanban/core'

export interface Config {
  readonly serverUrl?: string
  readonly maxTitleBytes?: number
  readonly maxPromptBytes?: number
  readonly maxCommentBytes?: number
}

export interface HarnessSessionGateway {
  create(request: { sessionId: string; cwd: string }): Promise<{ sessionId: string }>
  prompt(request: { sessionId: string; requestId: string; text: string }): Promise<void>
  cancel(request: { sessionId: string }): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    zephyrKanbanHost: ZephyrKanbanHostService
  }
}

export class HarnessAgentAdapter implements AgentAdapter {
  readonly type = 'harness'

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

  async stop(sessionId?: string): Promise<void> {
    if (sessionId !== undefined) await this.gateway.cancel({ sessionId })
  }

  private async prompt(sessionId: string, _task: AgentTask, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    if (new TextEncoder().encode(context.prompt).byteLength > this.maxPromptBytes) {
      throw new Error(`Harness prompt exceeds ${this.maxPromptBytes} bytes`)
    }
    onEvent({ type: 'session', sessionId })
    onEvent({ type: 'status', status: 'running' })
    await this.gateway.prompt({ sessionId, requestId: `zephyr-${crypto.randomUUID()}`, text: context.prompt })
    onEvent({ type: 'status', status: 'completed' })
    return {
      sessionId,
      completed: Promise.resolve({
        summary: 'Prompt accepted by DeepSeek Harness; completion remains owned by the Harness session',
        exitCode: null,
        inputTokens: Math.ceil(context.prompt.length / 4),
        outputTokens: 0,
        tokenEstimated: true,
      }),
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
}

export class ZephyrKanbanHostService extends Service {
  static inject = ['apiProxy']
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
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const plugin = ctx.plugin(ZephyrKanbanHostService, config)
  await plugin.await()
  ctx.effect(() => plugin.dispose, 'zephyr-kanban: host service')
}
