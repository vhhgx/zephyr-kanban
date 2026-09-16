import type { CardType } from './card.js'

export type AgentAdapterType = 'claude' | 'codex' | 'harness' | (string & {})

export const PROJECT_REVIEW_SCOPES = ['architecture', 'bugs', 'dependencies', 'tests'] as const
export type ProjectReviewScope = (typeof PROJECT_REVIEW_SCOPES)[number]

export interface AgentTask {
  readonly cardId: string
  readonly type: CardType
  readonly title: string
  readonly instruction: string
  readonly acceptanceCriteria: string
  readonly permissionMode?: string
}

export interface AgentRunOptions {
  readonly adapterType?: string
  readonly permissionMode?: string
  readonly reviewScope?: readonly ProjectReviewScope[]
  readonly conversationOnly?: boolean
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
  readonly type: AgentAdapterType
  readonly permissionModes?: readonly string[]
  readonly defaultPermissionMode?: string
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
  stop(sessionId?: string): Promise<void>
}
