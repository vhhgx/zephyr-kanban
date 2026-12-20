import type { CardType } from './card.js'
import type { GitSplitGranularity } from './git.js'

export type AgentAdapterType = 'claude' | 'codex' | 'harness' | (string & {})

export const PROJECT_REVIEW_SCOPES = ['architecture', 'bugs', 'dependencies', 'tests'] as const
export type ProjectReviewScope = (typeof PROJECT_REVIEW_SCOPES)[number]

export interface AgentTask {
  /** Server-resolved files for this turn only. Never infer these from chat history. */
  readonly imagePaths?: readonly string[]
  /** One-shot analysis never resumes a coding session or automatically attaches files. */
  readonly boardAnalysis?: 'work' | 'recheck' | 'session-review' | 'memo'
  readonly selfCheck?: 'none' | 'light' | 'full'
  readonly cardId: string
  readonly type: CardType
  readonly title: string
  readonly instruction: string
  readonly acceptanceCriteria: string
  readonly permissionMode?: string
  readonly model?: string
  readonly thinkingEffort?: string
}

export interface AgentRunOptions {
  readonly adapterType?: string
  readonly model?: string
  readonly thinkingEffort?: string
  readonly permissionMode?: string
  readonly reviewScope?: readonly ProjectReviewScope[]
  /** 项目审查自定义提示词（可选；为空时使用系统默认审查提示词）。 */
  readonly customReviewInstruction?: string
  readonly conversationOnly?: boolean
  /** none 在当前分支执行，worktree 使用隔离工作树。省略时沿用已有绑定和协同配置。 */
  readonly gitIsolation?: 'none' | 'worktree'
  readonly gitBranch?: string
  readonly gitBase?: string
  /** 工作树拆分维度：任务卡 / 功能卡 / 文档卡共享一树；省略时读全局设置。 */
  readonly gitGranularity?: GitSplitGranularity
  /** 多模型交叉审查：2~3 个 adapter 并行只读审计，再由 arbiterAdapter 综合。 */
  readonly adapterTypes?: readonly string[]
  readonly arbiterAdapter?: string
}

export interface AgentContext {
  /** Server-calculated budget for a single interactive assistant turn, including its children. */
  readonly assistantMemoryLimitMB?: number
  readonly prompt: string
  readonly frozenContext: string
  /** Only interactive chats subscribe to transient tool activity. */
  readonly streamActivity?: boolean
}

/** Typed, public tool metadata. Command previews are bounded and filtered by the adapter. */
export interface AgentActivity {
  readonly action: 'read' | 'search' | 'edit' | 'command' | 'test' | 'build' | 'tool' | 'workspace'
  readonly state: 'running' | 'done' | 'failed' | 'waiting'
  readonly id?: string
  readonly file?: string
  readonly command?: string
  readonly output?: string
  readonly exitCode?: number
  readonly truncated?: boolean
}

export type AgentEvent =
  | { readonly type: 'session'; readonly sessionId: string }
  | { readonly type: 'activity'; readonly activity: AgentActivity }
  | { readonly type: 'stdout' | 'stderr'; readonly text: string; readonly stream?: AgentStreamKind }
  | { readonly type: 'status'; readonly status: 'running' | 'completed' | 'failed' | 'cancelled' }
  | {
      readonly type: 'usage'
      readonly inputTokens?: number
      readonly outputTokens?: number
      readonly cacheReadTokens?: number
      readonly cacheWriteTokens?: number
      readonly durationApiMs?: number
      readonly estimated?: boolean
    }

/**
 * stdout 的频道。`answer` 是给用户看的正文，`reasoning` 是模型的思考过程
 * （Claude/Command Code 的 thinking 块、Kimi 的过程旁白）。省略时按 answer
 * 处理，因此旧适配器不改也能继续工作；只有显式标记 reasoning 的片段会被
 * 前端折叠进「思考」区块，并排除在执行摘要之外。
 */
export type AgentStreamKind = 'answer' | 'reasoning'

export interface AgentResult {
  readonly readFiles?: number
  readonly summary: string
  readonly exitCode: number | null
  readonly inputTokens: number
  readonly outputTokens: number
  readonly tokenEstimated: boolean
  readonly cacheReadTokens?: number | null
  readonly cacheWriteTokens?: number | null
  readonly firstTokenAt?: number | null
  readonly durationApiMs?: number | null
}

export interface AgentSessionHandle {
  readonly sessionId: string
  readonly completed: Promise<AgentResult>
}

export type AgentEventHandler = (event: AgentEvent) => void

export interface AdapterCapabilities {
  readonly level: 'A' | 'B' | 'C'
  readonly readOnly: string | null
  readonly tools: boolean
  readonly forbidCommands: boolean
  readonly resume: boolean
  readonly crossDirectoryResume: boolean | null
  readonly nonInteractive: boolean
  readonly structuredOutput: boolean
}

export function capabilitiesOf(adapter: AgentAdapter): AdapterCapabilities {
  if (adapter.capabilities) return adapter.capabilities
  const readOnly = adapter.permissionModes?.includes('read-only') ? 'read-only' : null
  const tools = ['claude', 'pi', 'opencode'].includes(adapter.type) && !!readOnly
  return {
    level: tools ? 'A' : readOnly ? 'B' : 'C', readOnly, tools,
    forbidCommands: tools || adapter.type === 'codex', resume: typeof adapter.resume === 'function',
    crossDirectoryResume: null, nonInteractive: true, structuredOutput: false,
  }
}

export interface AgentAdapter {
  /** Local CLI only. Reserved memory excludes resident bytes already charged to the OS. */
  assistantMemory?(): { availableMB: number; reservedMB: number }
  readonly type: AgentAdapterType
  readonly capabilities?: AdapterCapabilities
  readonly permissionModes?: readonly string[]
  readonly defaultPermissionMode?: string
  /**
   * 后台静默执行的档位预设：review 用于只读审查（应用层永不询问），
   * write 用于开发执行。缺失时回退 defaultPermissionMode。
   */
  readonly silentModes?: { readonly review: string; readonly write: string }
  /** 执行前准备（如向工作目录注入 CLI 权限白名单），失败时应抛出可读错误。 */
  prepare?(cwd: string): void
  run(
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
  ): Promise<AgentSessionHandle>
  resume(
    sessionId: string,
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
  ): Promise<AgentSessionHandle>
  /**
   * 停止指定会话的进程。必须给出目标 sessionId：停止是卡片级动作，
   * 不得因为拿不到 ID 就退化成「停掉该 CLI 的全部进程」而误伤其他卡片。
   * 实现应在返回前等待进程实际退出（有上限），调用方据此释放写入许可。
   */
  stop(sessionId: string): Promise<void>
  /** 关停整个 adapter 的全部进程，仅用于服务关闭与 adapter 卸载。 */
  stopAll?(): Promise<void>
}
