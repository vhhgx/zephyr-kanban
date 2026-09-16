export const COLUMN_KEYS = [
  'project',
  'backlog',
  'review',
  'ready',
  'dev',
  'test',
  'release',
  'done',
  'archive',
] as const

export type ColumnKey = (typeof COLUMN_KEYS)[number]

export interface Column {
  readonly id: string
  readonly projectId: string
  readonly key: ColumnKey
  readonly name: string
  readonly position: number
  readonly hasTrigger: boolean
  readonly triggerAction: Readonly<Record<string, unknown>> | null
}

export interface DefaultColumn {
  readonly key: ColumnKey
  readonly name: string
  readonly position: number
  readonly triggerAction: Readonly<Record<string, unknown>> | null
}

export const DEFAULT_COLUMNS: readonly DefaultColumn[] = [
  { key: 'project', name: '项目', position: 0, triggerAction: null },
  { key: 'backlog', name: '需求池', position: 1, triggerAction: null },
  { key: 'review', name: '待审阅', position: 2, triggerAction: null },
  { key: 'ready', name: '待开发', position: 3, triggerAction: null },
  { key: 'dev', name: '开发中', position: 4, triggerAction: { action: 'run_development' } },
  { key: 'test', name: '待测试', position: 5, triggerAction: { action: 'create_acceptance' } },
  { key: 'release', name: '待发布', position: 6, triggerAction: null },
  { key: 'done', name: '已上线', position: 7, triggerAction: null },
  { key: 'archive', name: '暂停/归档', position: 8, triggerAction: null },
] as const

export function isColumnKey(value: string): value is ColumnKey {
  return (COLUMN_KEYS as readonly string[]).includes(value)
}
