import type { AgentAdapterType, ProjectReviewScope } from './agent.js'

export type ExecutionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export interface Execution {
  readonly id: string
  readonly cardId: string
  readonly triggerId: string | null
  readonly sessionId: string | null
  readonly adapterType: AgentAdapterType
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
  readonly status: TriggerStatus
  readonly attemptCount: number
  readonly leaseUntil: number | null
  readonly lastError: string | null
  readonly createdAt: number
  readonly updatedAt: number
}
