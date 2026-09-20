import { computed, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { RuntimeAdapter, RuntimeInfo } from './api/client.ts'
import { adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from './agent-options.ts'

export interface AgentSelectionOptions {
  /**
   * 切换 CLI 后是否把不兼容的权限档位回落到该角色推荐值。默认开启，
   * 与多数调用点原有行为一致；`RetryWithAdapterDialog` 原本没有这个回落，传 false。
   */
  readonly repickPermissionOnAdapterChange?: boolean
}

export interface AgentSelection {
  readonly adapterType: Ref<string>
  readonly permissionMode: Ref<string>
  readonly adapter: ComputedRef<RuntimeAdapter | null>
  readonly adapterOptions: ComputedRef<ReturnType<typeof adapterSelectOptions>>
  readonly permissionOptions: ComputedRef<ReturnType<typeof permissionSelectOptions>>
}

/**
 * 「选 CLI + 选权限档」的接线。
 *
 * 抽的是接线而不是标记：各调用点的排版差异很大（下拉表单、卡片列表、内联紧凑排布、
 * 设置里的默认值），但「两个 ref + 三个 computed + CLI 变化时回落权限档」这段被
 * 逐字节复制了六份。
 */
export function useAgentSelection(
  runtime: Ref<RuntimeInfo | null>,
  role: 'review' | 'write',
  options: AgentSelectionOptions = {},
): AgentSelection {
  const adapterType = ref('')
  const permissionMode = ref('')
  const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
  const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
  const permissionOptions = computed(() => permissionSelectOptions(adapter.value))

  if (options.repickPermissionOnAdapterChange !== false) {
    watch(adapter, value => {
      if (value === null) return
      if (!value.permissionModes.includes(permissionMode.value)) {
        permissionMode.value = preferredPermissionMode(value, role)
      }
    })
  }

  return { adapterType, permissionMode, adapter, adapterOptions, permissionOptions }
}
