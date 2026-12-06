/**
 * 编排相关的领域类型定义（M2阶段）
 */

import type { RunPlan } from './execution.js'

export type RunRole = 'master' | 'worker' | 'synth' | 'audit' | 'arbiter'

// RunPlan和WorkerSpec已在execution.ts中定义，这里重新导出
export type { RunPlan, RunWorker as WorkerSpec } from './execution.js'

export interface RunGroup {
  readonly id: string
  readonly cardId: string
  readonly triggerId: string
  readonly plan: RunPlan
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  readonly createdAt: number
  readonly updatedAt: number
}

export interface WorkerResult {
  readonly key: string
  readonly executionId: string
  readonly status: 'succeeded' | 'failed' | 'skipped'
  readonly summary: string | null
  readonly exitCode: number | null
}

/**
 * 编排守护配置
 */
export interface OrchestrationConfig {
  /** 是否启用编排模式 */
  readonly enabled: boolean
  /** 主agent适配器类型 */
  readonly masterAdapter: string
  /** 主agent模型 */
  readonly masterModel?: string
  /** 允许的worker适配器白名单 */
  readonly workerAdapters: readonly string[]
  /** 单组worker数量上限 */
  readonly maxWorkers: number
  /** 组超时（分钟） */
  readonly timeoutMinutes: number
}

/**
 * 编排守护状态
 */
export interface OrchestrationDaemon {
  /** 按项目ID映射的主agent会话 */
  readonly sessions: Map<string, MasterSession>
  /** 心跳租约 */
  readonly leases: Map<string, number>
  /** 是否正在运行 */
  readonly running: boolean
}

export interface MasterSession {
  readonly projectId: string
  readonly sessionId: string
  readonly adapter: string
  readonly model?: string
  readonly createdAt: number
  readonly lastUsedAt: number
}
