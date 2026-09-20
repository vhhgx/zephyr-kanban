import { nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { useAgentSelection } from '../src/agent-selection.ts'
import type { RuntimeAdapter, RuntimeInfo } from '../src/api/client.ts'

function adapter(overrides: Partial<RuntimeAdapter> & { type: string }): RuntimeAdapter {
  return {
    available: true,
    version: '1.0.0',
    permissionModes: ['default'],
    defaultPermissionMode: 'default',
    ...overrides,
  } as RuntimeAdapter
}

const claude = adapter({ type: 'claude', permissionModes: ['default', 'acceptEdits'], defaultPermissionMode: 'acceptEdits' })
const codex = adapter({ type: 'codex', permissionModes: ['read-only', 'workspace-write'], defaultPermissionMode: 'workspace-write' })

function runtimeOf(adapters: readonly RuntimeAdapter[]): RuntimeInfo {
  return { defaultAdapter: adapters[0]?.type ?? '', adapters: [...adapters] } as RuntimeInfo
}

describe('useAgentSelection', () => {
  it('exposes adapter options and the selected adapter permission modes', async () => {
    const runtime = ref<RuntimeInfo | null>(runtimeOf([claude, codex]))
    const selection = useAgentSelection(runtime, 'write')

    expect(selection.adapterOptions.value.map(option => option.value)).toEqual(['claude', 'codex'])
    expect(selection.permissionOptions.value).toEqual([])

    selection.adapterType.value = 'codex'
    await nextTick()

    expect(selection.adapter.value?.type).toBe('codex')
    expect(selection.permissionOptions.value.map(option => option.value)).toEqual(['read-only', 'workspace-write'])
  })

  it('falls back to the role-preferred permission mode when the CLI changes', async () => {
    const runtime = ref<RuntimeInfo | null>(runtimeOf([claude, codex]))
    const selection = useAgentSelection(runtime, 'write')

    selection.adapterType.value = 'claude'
    await nextTick()
    expect(selection.permissionMode.value).toBe('acceptEdits')

    // acceptEdits 不属于 codex 的档位，应回落到 codex 的写推荐档
    selection.adapterType.value = 'codex'
    await nextTick()
    expect(selection.permissionMode.value).toBe('workspace-write')
  })

  it('keeps a permission mode the new CLI also supports', async () => {
    const runtime = ref<RuntimeInfo | null>(runtimeOf([claude, codex]))
    const selection = useAgentSelection(runtime, 'write')

    selection.adapterType.value = 'claude'
    await nextTick()
    selection.permissionMode.value = 'default'

    selection.adapterType.value = 'codex'
    await nextTick()
    // codex 不支持 default，仍应回落；换成两边都支持的档位则保持不变
    expect(selection.permissionMode.value).toBe('workspace-write')

    selection.adapterType.value = 'claude'
    await nextTick()
    selection.permissionMode.value = 'acceptEdits'
    selection.adapterType.value = 'codex'
    await nextTick()
    expect(selection.permissionMode.value).toBe('workspace-write')
  })

  it('uses the review role preference for review pickers', async () => {
    const runtime = ref<RuntimeInfo | null>(runtimeOf([codex]))
    const selection = useAgentSelection(runtime, 'review')

    selection.adapterType.value = 'codex'
    await nextTick()

    expect(selection.permissionMode.value).toBe('read-only')
  })

  it('leaves the permission mode alone while no CLI is resolved', async () => {
    const runtime = ref<RuntimeInfo | null>(runtimeOf([claude]))
    const selection = useAgentSelection(runtime, 'write')

    runtime.value = runtimeOf([claude, codex])
    await nextTick()

    expect(selection.adapter.value).toBeNull()
    expect(selection.permissionMode.value).toBe('')
  })

  // RetryWithAdapterDialog 原本没有这个回落，传 false 时必须完全不插手。
  it('never re-picks when the re-pick behaviour is disabled', async () => {
    const runtime = ref<RuntimeInfo | null>(runtimeOf([claude, codex]))
    const selection = useAgentSelection(runtime, 'write', { repickPermissionOnAdapterChange: false })

    selection.adapterType.value = 'claude'
    await nextTick()
    selection.permissionMode.value = 'acceptEdits'

    selection.adapterType.value = 'codex'
    await nextTick()

    expect(selection.permissionMode.value).toBe('acceptEdits')
  })
})
