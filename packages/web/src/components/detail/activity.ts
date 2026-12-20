import {
  Bug,
  CheckCheck,
  CircleDot,
  FileText,
  FolderKanban,
  Package,
  Sparkles,
  StickyNote,
} from '@lucide/vue'
import type { Card, CardChange, CardPriority, Execution, Transition } from '@zephyr-kanban/core'

/** 执行状态 → 中文标签（活动条目右上角的胶囊）。 */
export const EXECUTION_STATUS_LABELS: Record<string, string> = {
  pending: '排队中',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

export const ACTOR_LABELS: Record<string, string> = { human: '开发者', agent: 'Agent', system: '系统' }
export const TRIGGER_LABELS: Record<string, string> = { manual: '手动', drag: '拖拽', automatic: '自动' }
export const CHANGE_ACTION_LABELS: Record<string, string> = {
  'card.created': '创建了卡片',
  'session.feature': '从 AI 助手回复生成了功能卡',
  'acceptance.tried': '记录了验收试用结果',
  'acceptance.passed': '通过了验收',
  'card.updated': '更新了字段',
  'card.assigned': '更改了所属项目',
  'checklist.added': '添加了 Checklist',
  'checklist.updated': '更新了 Checklist',
  'checklist.deleted': '删除了 Checklist',
  'card.reordered': '调整了排序',
  'card.archived': '归档了卡片',
  'card.restored': '恢复了卡片',
  'subtask.followed_parent': '跟随父卡移动',
}

// 滴答式顶栏：旗帜颜色跟随优先级（无=灰 / 低=蓝 / 中=橙 / 高=红）。
export const PRIORITY_COLORS: Record<CardPriority, string> = { none: '#9aa29c', low: '#5b87b8', medium: '#e8a13d', high: '#c14a43' }
export const PRIORITY_LABELS: Record<CardPriority, string> = { none: '无优先级', low: '低优先级', medium: '中优先级', high: '高优先级' }
export const priorityOptions = (['high', 'medium', 'low', 'none'] as const)
  .map(value => ({ value, label: PRIORITY_LABELS[value], color: PRIORITY_COLORS[value] }))

// 顶栏左侧只是类型标识，不可交互；图标与看板卡片（CardItem）保持同一映射。
export const CARD_TYPE_META: Record<Card['type'], { label: string; icon: typeof FolderKanban }> = {
  refactor:{label:'重构',icon:Sparkles},contract:{label:'契约',icon:FileText},
  integration:{label:'联调',icon:CheckCheck},decision:{label:'决策',icon:CircleDot},
  project: { label: '项目', icon: FolderKanban },
  requirement: { label: '需求', icon: FileText },
  feature: { label: '功能', icon: Sparkles },
  bug: { label: '缺陷', icon: Bug },
  task: { label: '任务', icon: CircleDot },
  acceptance: { label: '验收', icon: CheckCheck },
  memo: { label: '备忘', icon: StickyNote },
  version: { label: '版本', icon: Package },
}

// 动态 = Agent 执行 + 人工变更 + 状态流转，按时间倒序合并。
// 每条拆成「人物 / 做的事情 / 时间」三行，所以 actor 与 action 是两个独立字段，
// 由这里按 kind 映射好，UI 不再做字符串拼接或拆分。
export interface ActivityItem {
  readonly key: string
  readonly kind: 'agent' | 'change' | 'transition'
  readonly time: number
  /** 人物：开发者 / Agent / 系统 / 具体 CLI（codex、claude…）。 */
  readonly actor: string
  /** 做的事情：执行 / 更新了字段 / 移动卡片 … */
  readonly action: string
  readonly detailText: string
  readonly status: string | null
}

export interface ActivitySources {
  readonly executions: readonly Execution[]
  readonly changes: readonly CardChange[]
  readonly transitions: readonly Transition[]
}

export interface BuildActivityOptions {
  /** 正在执行的条目展示实时流式输出。 */
  readonly liveOutput: string
  readonly columnName: (key: string) => string
}

/** 内联（右侧栏）默认只展示的条目数，其余走「全部 N 条」浮窗。 */
export const ACTIVITY_PREVIEW_LIMIT = 3

function executionText(execution: Execution, liveOutput: string): string {
  if (execution.status === 'pending' || execution.status === 'running') {
    return liveOutput || 'Agent 正在执行，等待结果。'
  }
  if (execution.id.startsWith('board-') && execution.status === 'succeeded') {
    const answer = execution.resultSummary ?? ''
    if (answer.includes('<<<BUG_RECHECK>>>')) return '单项复查已结束，结论和核查依据已写入评论。'
    if (answer.includes('<<<WORK_DOC>>>')) return '工作文档已整理到正文，原始目标保留在评论中。'
    if (answer.includes('<<<TASKS_JSON>>>')) return '工作文档已拆解，详情见关联 Todo。'
  }
  return execution.resultSummary || EXECUTION_STATUS_LABELS[execution.status] || ''
}

export function buildActivityItems(sources: ActivitySources, options: BuildActivityOptions): readonly ActivityItem[] {
  const items: ActivityItem[] = [
    ...sources.executions.map(execution => ({
      key: `execution:${execution.id}`,
      kind: 'agent' as const,
      time: execution.startedAt,
      actor: execution.adapterType,
      action: execution.id.startsWith('board-') ? '只读分析' : '执行',
      detailText: executionText(execution, options.liveOutput),
      status: execution.status,
    })),
    ...sources.changes.map(change => ({
      key: `change:${change.id}`,
      kind: 'change' as const,
      time: change.createdAt,
      actor: ACTOR_LABELS[change.actor] ?? change.actor,
      action: CHANGE_ACTION_LABELS[change.action] ?? change.action,
      detailText: change.action === 'acceptance.tried' || (change.action === 'acceptance.passed' && change.after?.method) ? [
        change.after?.method === 'external' ? '外部验证' : change.after?.combined ? '联合验收版' : '看板启动器',
        change.after?.branch, String(change.after?.head ?? '').slice(0,8), change.after?.note,
        change.after?.combined && change.after?.runHead ? '联合提交 ' + String(change.after.runHead).slice(0,8) : '',
      ].filter(Boolean).join(' · ') : '',
      status: null,
    })),
    ...sources.transitions.map(transition => ({
      key: `transition:${transition.id}`,
      kind: 'transition' as const,
      time: transition.createdAt,
      actor: TRIGGER_LABELS[transition.triggeredBy] ?? transition.triggeredBy,
      action: '移动卡片',
      detailText: `${options.columnName(transition.fromColumnKey)} → ${options.columnName(transition.toColumnKey)}`,
      status: null,
    })),
  ]
  return items.sort((a, b) => b.time - a.time)
}

export function activityPreview(
  items: readonly ActivityItem[],
  limit: number = ACTIVITY_PREVIEW_LIMIT,
): readonly ActivityItem[] {
  return items.slice(0, limit)
}

// 仅压缩连续、同一秒内的同类人工变更，保留每一条原始记录。
export function activityGroups(items: readonly ActivityItem[]) {
  const groups: { item: ActivityItem; day: string; entries: ActivityItem[] }[] = []
  let lastDay = ''
  for (const item of items) {
    const prior = groups.at(-1)
    if (prior && item.kind === 'change' && prior.item.kind === 'change'
      && !item.detailText && !prior.item.detailText
      && prior.item.action === item.action && prior.item.actor === item.actor
      && Math.floor(prior.item.time / 1000) === Math.floor(item.time / 1000)) {
      prior.entries.push(item)
      continue
    }
    const day = new Date(item.time).toLocaleDateString('zh-CN')
    groups.push({ item, day: day !== lastDay ? day : '', entries: [item] })
    lastDay = day
  }
  return groups
}
