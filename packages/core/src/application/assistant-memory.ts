import { totalmem } from 'node:os'
import type { AgentAdapter, AgentContext } from '../domain/agent.js'
import { invariant } from '../domain/errors.js'
import type { KanbanRepository } from '../storage/repositories.js'

export interface AssistantMemorySettings {
  readonly enabled: boolean
  readonly reserveMB: number
  readonly maxMB: number
}

export function parseAssistantMemory(value: unknown): AssistantMemorySettings {
  invariant(value && typeof value === 'object' && !Array.isArray(value), 'validation', 'AI 助手内存设置无效')
  const { enabled, reserveMB, maxMB } = value as AssistantMemorySettings
  invariant(typeof enabled === 'boolean', 'validation', '内存保护开关无效')
  invariant(Number.isInteger(reserveMB) && reserveMB >= 256 && reserveMB <= 1048576,
    'validation', '系统预留内存应为 256 至 1048576 MiB 的整数')
  invariant(Number.isInteger(maxMB) && maxMB >= 512 && maxMB <= 1048576,
    'validation', '每轮内存上限应为 512 至 1048576 MiB 的整数')
  return { enabled, reserveMB, maxMB }
}

export function assistantMemorySettings(repository: Pick<KanbanRepository, 'getSetting'>): AssistantMemorySettings {
  const raw = repository.getSetting('assistantMemory')
  if (raw) return parseAssistantMemory(JSON.parse(raw))
  const total = Math.min(totalmem(), process.constrainedMemory?.() || Infinity)
  const reserveMB = Math.max(256, Math.min(3072, Math.floor(total / 2 ** 30) * 256))
  return { enabled: true, reserveMB, maxMB: 6144 }
}

/** Only local process adapters can measure and enforce a budget on the host. */
export function planAssistantMemory(settings: AssistantMemorySettings, adapter: AgentAdapter): number | undefined {
  if (!settings.enabled || !adapter.assistantMemory) return
  const { availableMB, reservedMB } = adapter.assistantMemory()
  const budget = Math.min(settings.maxMB, availableMB - reservedMB - settings.reserveMB)
  const reserved = reservedMB ? '，其他助手已预留 ' + reservedMB + ' MiB' : ''
  invariant(budget >= 512, 'conflict',
    '内存不足，暂未启动助手。当前可用 ' + availableMB + ' MiB' + reserved +
    '，系统需保留 ' + settings.reserveMB + ' MiB，本轮至少需要 512 MiB。请先关闭闲置的程序，或等构建完成后重试。')
  return budget
}

export function assistantContext(context: AgentContext, limitMB: number | undefined, writable: boolean): AgentContext {
  if (limitMB === undefined) return context
  const hint = '本轮助手及其子进程共用 ' + limitMB + ' MiB 内存预算。请串行执行构建和模拟器测试，先释放本轮的临时进程。' +
    '使用 Gradle 时优先 --no-daemon --max-workers=2 -Pkotlin.compiler.execution.strategy=in-process，按预算限制 JVM 堆。不要停止其他任务或用户的程序。'
  return { ...context, assistantMemoryLimitMB: limitMB, prompt: writable ? hint + '\n\n' + context.prompt : context.prompt }
}
