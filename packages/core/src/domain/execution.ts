import type { AgentAdapterType, ProjectReviewScope } from './agent.js'

export type ExecutionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export interface Execution {
  readonly id: string
  readonly cardId: string
  readonly triggerId: string | null
  readonly sessionId: string | null
  readonly adapterType: AgentAdapterType
  /** 多模型审查：同批次的 audit / arbiter 执行共享同一个 batch id。 */
  readonly reviewBatchId: string | null
  readonly reviewRole: 'audit' | 'arbiter' | null
  readonly status: ExecutionStatus
  readonly promptSnapshot: string
  readonly resultSummary: string | null
  readonly exitCode: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly tokenEstimated: boolean
  readonly startedAt: number
  readonly endedAt: number | null
}

export interface Comment {
  readonly id: string
  readonly cardId: string
  readonly body: string
  readonly author: string
  readonly createdAt: number
}

export type TriggerStatus = 'pending' | 'claimed' | 'succeeded' | 'failed' | 'cancelled'

export interface WorkflowTrigger {
  readonly id: string
  readonly cardId: string
  readonly transitionId: string | null
  readonly action: string
  readonly idempotencyKey: string
  readonly actionFingerprint: string
  readonly adapterType: string | null
  readonly permissionMode: string | null
  readonly reviewScope: readonly ProjectReviewScope[]
  /** 工作树基线分支：随触发器持久化，排队/恢复执行后不再丢失显式指定的基线。 */
  readonly gitBase: string | null
  /** 多模型审查配置：随触发器持久化，排队/恢复执行时仍按批次编排。 */
  readonly reviewAdapters: { readonly adapterTypes: readonly string[]; readonly arbiterAdapter: string | null } | null
  readonly status: TriggerStatus
  readonly attemptCount: number
  readonly leaseUntil: number | null
  readonly lastError: string | null
  readonly createdAt: number
  readonly updatedAt: number
}
