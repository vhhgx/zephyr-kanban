/**
 * 写入类别：决定编排能否并行执行。
 *
 * - `read-only`：纯读取（审查、调研、读文档）。任意多个可并发，无副作用。
 * - `doc-write`：只改文档。可并发，但每个 worker 必须声明互不重叠的路径范围。
 * - `code-write`：改代码。**同一时刻只允许一个执行者**——同目录并发写必然互相覆盖。
 *
 * 判定来自用途（可配置覆盖），不来自难度档：难度档只影响权限与超时。
 */
export type WriteClass = 'read-only' | 'doc-write' | 'code-write'

/**
 * 路由决策模式：规则路由 / 主agent决策 / 人工覆盖
 */
export type RoutingMode = 'rule' | 'agent' | 'manual'

/**
 * 用途类型：从动作派生的语义用途
 */
export type Purpose =
  | 'development'
  | 'rework'
  | 'document-edit'
  | 'requirement-draft'
  | 'task-split'
  | 'project-audit'
  | 'audit-arbiter'
  | 'memo-digest'
  /** 编排角色（master/worker）：adapter 由主 agent 的计划分派，不经用途映射。 */
  | 'orchestration'
  /** 编排汇总角色（synth）。 */
  | 'orchestration-synth'

/**
 * 难度档位
 */
export type Difficulty = 'light' | 'standard' | 'heavy'

/**
 * 路由决策候选方案
 */
export interface RoutingCandidate {
  readonly adapter: string
  readonly model?: string
  readonly reason: string
  readonly score?: number
}

/**
 * 路由决策记录
 */
export interface RoutingDecision {
  readonly id: string
  readonly projectId: string
  readonly cardId: string | null
  readonly triggerId: string | null
  readonly purpose: Purpose
  readonly difficulty: Difficulty | null
  readonly mode: RoutingMode
  readonly adapter: string
  readonly model: string | null
  readonly permissionMode: string | null
  readonly candidates: readonly RoutingCandidate[] | null
  readonly reason: string | null
  readonly confidence: number | null
  readonly latencyMs: number | null
  readonly overriddenBy: string | null
  readonly createdAt: number
}
