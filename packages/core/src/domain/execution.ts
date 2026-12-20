import type { AgentAdapterType, ProjectReviewScope } from './agent.js'

export type ExecutionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export interface Execution {
  readonly repoId?:string | null
  readonly moduleId?:string | null
  readonly id: string
  readonly cardId: string
  readonly triggerId: string | null
  readonly sessionId: string | null
  readonly adapterType: AgentAdapterType
  /** 多模型审查：同批次的 audit / arbiter 执行共享同一个 batch id。 */
  readonly reviewBatchId: string | null
  readonly reviewRole: 'audit' | 'arbiter' | null
  /** 编排执行组：master/worker/synth 共享同一个 group id（与 reviewBatchId 双写兼容）。 */
  readonly runGroupId: string | null
  readonly runRole: 'master' | 'worker' | 'synth' | 'audit' | 'arbiter' | null
  /** 实际使用的模型：用于日志查询与 token 统计。 */
  readonly model: string | null
  readonly status: ExecutionStatus
  readonly promptSnapshot: string
  readonly resultSummary: string | null
  readonly exitCode: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly cacheReadTokens?: number | null
  readonly cacheWriteTokens?: number | null
  readonly firstTokenAt?: number | null
  readonly durationApiMs?: number | null
  readonly changedFiles?: readonly string[]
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
  readonly gitIsolation: 'none' | 'worktree' | null
  /** 工作树基线，或直接执行时确认的当前分支。 */
  readonly gitBase: string | null
  /** 多模型审查配置：随触发器持久化，排队/恢复执行时仍按批次编排。 */
  readonly reviewAdapters: { readonly adapterTypes: readonly string[]; readonly arbiterAdapter: string | null } | null
  /** 路由解析结果：L1 规则 / L2 主 agent 决策后写入，执行时使用。 */
  readonly resolvedAdapter: string | null
  readonly resolvedModel: string | null
  readonly routingState: 'pending_route' | 'done' | 'failed'
  readonly decisionId: string | null
  readonly runPlan: RunPlan | null
  /**
   * 写入类别（路由阶段算出，随 trigger 冻结）。
   * `null` 表示本次不是 agent 动作（如 create_acceptance）。
   */
  readonly writeClass: 'read-only' | 'doc-write' | 'code-write' | null
  readonly status: TriggerStatus
  readonly attemptCount: number
  readonly leaseUntil: number | null
  readonly lastError: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface RunPlan {
  readonly goal: string
  readonly workers: readonly RunWorker[]
  readonly synthesis: string
}

export interface RunWorker {
  readonly key: string
  readonly title: string
  readonly instruction: string
  readonly adapter: string
  readonly model?: string
  /**
   * 权限档。省略时执行侧按该 CLI 自己声明的只读档解析 ——
   * `read-only` 只有 codex 认，claude 传它会报参数非法，因此不能在这里写死。
   */
  readonly permissionMode?: string
  readonly gitIsolation: 'worktree' | 'none'
  readonly dependsOn: readonly string[]
  readonly acceptanceCriteria: string
  /**
   * 写入类别。由用途派生（可被计划覆盖），决定该 worker 能否与其他 worker 并行：
   * `code-write` 会被引擎强制串行，即使计划声称可以并行。
   */
  readonly writeClass?: 'read-only' | 'doc-write' | 'code-write'
  /**
   * 写入范围（仅 `doc-write` 需要）：实际修改必须落在这些路径内。
   * 越界在引擎侧判失败，不依赖 agent 遵守指令。
   */
  readonly scope?: readonly string[]
}
