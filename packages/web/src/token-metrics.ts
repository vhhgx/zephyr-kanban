import type { Execution } from '@zephyr-kanban/core'

export interface TokenMetricsInput {
  readonly inputTokens?: number | null
  readonly outputTokens?: number | null
  readonly cacheReadTokens?: number | null
  readonly cacheWriteTokens?: number | null
  readonly tokenEstimated?: boolean
  readonly startedAt?: number | null
  readonly firstTokenAt?: number | null
  readonly endedAt?: number | null
  readonly durationApiMs?: number | null
}

export interface TokenMetricsSummary {
  readonly hasTokens: boolean
  readonly estimated: boolean
  readonly inputLabel: string | null
  readonly outputLabel: string | null
  readonly cacheLabel: string | null
  readonly speedLabel: string | null
  readonly compactLine: string
}

export function formatTokenCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`
  if (count >= 10_000) return `${(count / 1_000).toFixed(1)}k`
  if (count >= 1_000) return `${(count / 1_000).toFixed(2)}k`
  return String(Math.round(count))
}

/**
 * 计算输入 / 输出 / 缓存命中与输出速度（tok/s）：
 * - 优先使用 CLI 上报的 `durationApiMs` 或 `(endedAt - firstTokenAt)` 计算生成速率；
 * - 缺少真实 Token 时标注 `~` 估算前缀，不误导用户。
 */
export function computeTokenMetrics(input: TokenMetricsInput, now = Date.now()): TokenMetricsSummary {
  const inTok = input.inputTokens ?? 0
  const outTok = input.outputTokens ?? 0
  const cacheRead = input.cacheReadTokens ?? 0
  const cacheWrite = input.cacheWriteTokens ?? 0
  const estimated = input.tokenEstimated === true
  const prefix = estimated ? '~' : ''
  const hasTokens = inTok > 0 || outTok > 0 || cacheRead > 0 || cacheWrite > 0

  const inputLabel = inTok > 0 ? `输入 ${prefix}${formatTokenCount(inTok)}` : null
  const outputLabel = outTok > 0 ? `输出 ${prefix}${formatTokenCount(outTok)}` : null

  let cacheLabel: string | null = null
  if (cacheRead > 0) {
    const totalInput = inTok + cacheRead
    const hitRate = totalInput > 0 ? Math.round((cacheRead / totalInput) * 100) : 0
    cacheLabel = hitRate > 0 ? `缓存 ${formatTokenCount(cacheRead)} (${hitRate}%)` : `缓存 ${formatTokenCount(cacheRead)}`
  } else if (cacheWrite > 0) {
    cacheLabel = `写缓存 ${formatTokenCount(cacheWrite)}`
  }

  let speedLabel: string | null = null
  if (outTok > 0) {
    const end = input.endedAt ?? now
    const spanMs = input.durationApiMs && input.durationApiMs > 0
      ? input.durationApiMs
      : input.firstTokenAt && end > input.firstTokenAt
        ? end - input.firstTokenAt
        : input.startedAt && end > input.startedAt
          ? end - input.startedAt
          : 0
    if (spanMs >= 200) {
      const tps = outTok / (spanMs / 1000)
      if (Number.isFinite(tps) && tps > 0 && tps < 10_000) {
        speedLabel = `${prefix}${tps >= 100 ? Math.round(tps) : tps.toFixed(1)} tok/s`
      }
    }
  }

  const parts = [inputLabel, cacheLabel, outputLabel, speedLabel].filter((item): item is string => item !== null)
  return {
    hasTokens,
    estimated,
    inputLabel,
    outputLabel,
    cacheLabel,
    speedLabel,
    compactLine: parts.join(' · '),
  }
}

export function executionTokenMetrics(execution: Execution): TokenMetricsSummary {
  return computeTokenMetrics(execution)
}
