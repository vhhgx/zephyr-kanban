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
  agy: 'Antigravity',
  codebuddy: 'CodeBuddy',
  'codebuddy-cn': 'CodeBuddy (国内版)',
  qoder: 'Qoder CLI',
  'qoder-cn': 'Qoder CLI (国内版)',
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

export const PERMISSION_MODE_META: Readonly<Record<string, { readonly label: string; readonly hint: string }>> = {
  default: { label: '默认模式', hint: 'default · 按 CLI 默认策略询问权限' },
  standard: { label: '标准模式', hint: 'standard · 修改与执行前按策略确认' },
  plan: { label: '规划只读', hint: 'plan · 仅分析与规划，不修改文件' },
  'read-only': { label: '只读模式', hint: 'read-only · 仅读取代码，禁止写入' },
  acceptEdits: { label: '自动批准编辑', hint: 'acceptEdits · 自动写入文件，命令需确认' },
  'accept-edits': { label: '自动批准编辑', hint: 'accept-edits · 自动写入文件，命令需确认' },
  accept_edits: { label: '自动批准编辑', hint: 'accept_edits · 自动写入文件，命令需确认' },
  'workspace-write': { label: '工作区写入', hint: 'workspace-write · 允许读写当前工作区' },
  auto: { label: '自动模式', hint: 'auto · 自动执行，无需人工确认' },
  dontAsk: { label: '拒绝询问', hint: 'dontAsk · 需要确认的操作直接拒绝' },
  dont_ask: { label: '拒绝询问', hint: 'dont_ask · 需要确认的操作直接拒绝' },
  yolo: { label: '全自动免确认', hint: 'yolo · 跳过所有权限确认' },
  bypassPermissions: { label: '跳过全部权限', hint: 'bypassPermissions · 跳过所有权限检查' },
  bypass_permissions: { label: '跳过全部权限', hint: 'bypass_permissions · 跳过所有权限检查' },
  'danger-full-access': { label: '完全访问', hint: 'danger-full-access · 解除沙箱限制' },
}

export function permissionModeLabel(mode: string | null | undefined): string {
  if (!mode) return '默认模式'
  const meta = PERMISSION_MODE_META[mode]
  return meta !== undefined ? `${meta.label} (${mode})` : mode
}

export function permissionSelectOptions(adapter: RuntimeAdapter | null): AppSelectOption[] {
  return (adapter?.permissionModes ?? []).map(mode => {
    const meta = PERMISSION_MODE_META[mode]
    return meta !== undefined
      ? { value: mode, label: meta.label, hint: meta.hint }
      : { value: mode, label: mode }
  })
}

export const THINKING_EFFORT_OPTIONS: readonly AppSelectOption[] = [
  { value: '', label: '跟随模型 / CLI 默认', hint: '不额外传参' },
  { value: 'off', label: '关闭思考', hint: 'off · 仅支持关闭思考的模型' },
  { value: 'minimal', label: '极简思考', hint: 'minimal · 最快响应' },
  { value: 'low', label: '低强度', hint: 'low · 轻量推理，速度快' },
  { value: 'medium', label: '中强度', hint: 'medium · 速度与质量均衡' },
  { value: 'high', label: '高强度', hint: 'high · 深度推理，适合复杂编码' },
  { value: 'xhigh', label: '超高强度', hint: 'xhigh · 极致推理（Codex / Pi / Antigravity）' },
  { value: 'max', label: '最大强度', hint: 'max · 最深思考（Claude / Pi / Antigravity）' },
]
