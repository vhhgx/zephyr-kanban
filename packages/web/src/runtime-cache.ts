import { ref, type Ref } from 'vue'
import { api, type RuntimeInfo } from './api/client.ts'
import type { GlobalSettings } from '@zephyr-kanban/core'

/**
 * 运行时的全局缓存。
 *
 * 为什么需要：`/api/v1/runtime` 要探测 6 个 CLI 的可用性与版本（逐个 spawn），
 * 冷启动可能耗时数秒。执行授权浮窗、设置抽屉、重试浮窗都会读它，
 * 每次打开都重新请求会让「CLI / 权限模式」下拉空白一段时间。
 *
 * 策略：
 * - 首次读取发起请求，后续调用复用同一个 Promise（并发去重）
 * - 读成功后缓存，此后同步返回
 * - 提供 `invalidate()` 供适配器变更（如设置里切换默认 CLI）时主动失效
 */
const runtimeCache = ref<RuntimeInfo | null>(null)
const settingsCache = ref<GlobalSettings | null>(null)
let runtimePending: Promise<RuntimeInfo> | null = null
let settingsPending: Promise<GlobalSettings> | null = null
let runtimeGeneration = 0
let settingsGeneration = 0

/** 预热的运行时信息；从未加载过时为 null（只读快照，供同步判断用）。 */
export const cachedRuntime: Ref<RuntimeInfo | null> = runtimeCache
export const cachedSettings: Ref<GlobalSettings | null> = settingsCache

/**
 * 取运行时信息（优先命中缓存）。
 * 并发调用共享同一个在飞请求，避免打开多个浮窗时重复探测 CLI。
 */
export function loadRuntime(): Promise<RuntimeInfo> {
  if (runtimeCache.value !== null) return Promise.resolve(runtimeCache.value)
  if (runtimePending !== null) return runtimePending
  const generation = runtimeGeneration
  const promise = api.runtime()
    .then(info => {
      if (generation === runtimeGeneration) runtimeCache.value = info
      return info
    })
    .finally(() => {
      if (runtimePending === promise) runtimePending = null
    })
  runtimePending = promise
  return promise
}

/** 切换服务商须经用户选择，不能对只读请求自动换用其他 CLI。 */
export function boardAnalysisOptions(runtime: RuntimeInfo) {
  const types = runtime.adapters
    .filter(a => a.available && (a.supportsBoardAnalysis ?? a.permissionModes.includes('read-only')))
    .map(a => a.type)
  return { types, preferred: types.includes(runtime.defaultAdapter) ? runtime.defaultAdapter : '' }
}

export function loadSettings(): Promise<GlobalSettings> {
  if (settingsCache.value !== null) return Promise.resolve(settingsCache.value)
  if (settingsPending !== null) return settingsPending
  const generation = settingsGeneration
  const promise = api.settings()
    .then(settings => {
      if (generation === settingsGeneration) settingsCache.value = settings
      return settings
    })
    .finally(() => {
      if (settingsPending === promise) settingsPending = null
    })
  settingsPending = promise
  return promise
}

/** 失效缓存：适配器/设置变更后调用，下一次读取会重新请求。 */
export function invalidateRuntime(): void {
  runtimeGeneration += 1
  runtimeCache.value = null
  runtimePending = null
}

export function invalidateSettings(settings?: GlobalSettings): void {
  settingsGeneration += 1
  settingsPending = null
  // 已知新值时直接写入，省一次往返；否则清空待下次重取。
  if (settings !== undefined) {
    settingsCache.value = settings
    return
  }
  settingsCache.value = null
}
