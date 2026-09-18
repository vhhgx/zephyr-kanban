import type { RuntimeAdapter, RuntimeInfo } from './api/client.ts'
import type { AppSelectOption } from './components/AppSelect.vue'

export function preferredPermissionMode(adapter: RuntimeAdapter, purpose: 'review' | 'write'): string {
  // 后台静默优先：审查用静默只读档、写用静默写入档，避免无头执行卡在权限询问。
  const silent = purpose === 'review' ? adapter.silentModes?.review : adapter.silentModes?.write
  if (silent !== undefined && silent !== null && adapter.permissionModes.includes(silent)) return silent
  const preferred = purpose === 'review'
    ? ['read-only', 'plan', 'default']
    : [adapter.defaultPermissionMode, 'workspace-write', 'acceptEdits', 'default']
  return preferred.find((mode): mode is string => mode !== null && adapter.permissionModes.includes(mode))
    ?? adapter.permissionModes[0]
    ?? ''
}

export const ADAPTER_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  pi: 'Pi',
  opencode: 'OpenCode',
  'command-code': 'Command Code',
  kimi: 'Kimi Code',
  harness: 'Harness',
}

export function adapterName(type: string): string {
  return ADAPTER_NAMES[type] ?? type
}

export function adapterSelectOptions(runtime: RuntimeInfo | null): AppSelectOption[] {
  return (runtime?.adapters ?? []).map(item => ({
    value: item.type,
    label: adapterName(item.type),
    hint: item.available ? item.version ?? '已连接' : '未安装',
    disabled: !item.available,
  }))
}

export function permissionSelectOptions(adapter: RuntimeAdapter | null): AppSelectOption[] {
  return (adapter?.permissionModes ?? []).map(mode => ({ value: mode, label: mode }))
}
