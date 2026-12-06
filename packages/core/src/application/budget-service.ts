/**
 * @deprecated 预算与统计的**实际实现**已合并进 `RoutingService.checkDailyBudget()`
 * 与仓储的 `sumTokensSince()`：那两处直接读 executions 表，是执行链路真正会调用的路径。
 *
 * 这里保留类型定义（设置页与新配置字段共用），但不再提供独立的服务类 ——
 * 曾经的空壳 `BudgetService` 只有 `getTokenUsage` / `getCostAnalysis` 两个永远返回
 * 空结果的占位方法，留着会让人误以为成本统计已经生效。
 */

/** 预算相关配置（与 GlobalSettings 中的同名字段一一对应）。 */
export interface BudgetConfig {
  /** 日 token 上限；null 表示不设限。 */
  readonly dailyTokenLimit: number | null
  /** 超限行为：reject 拒绝新编排 / warn 仅告警。 */
  readonly overLimitBehavior: 'reject' | 'warn'
  /** 决策日志保留天数。 */
  readonly decisionRetentionDays: number
}

/** 某一天的 token 用量汇总。 */
export interface TokenUsageStats {
  readonly date: string
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly totalTokens: number
  readonly executionCount: number
  readonly byAdapter: Readonly<Record<string, {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly count: number
  }>>
}
