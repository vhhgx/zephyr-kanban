import type { Card } from './card.js'

/** 卡片类型 → 约定式提交 type。未覆盖的类型落到 chore。 */
const COMMIT_TYPES: Readonly<Partial<Record<Card['type'], string>>> = {
  feature: 'feat',
  task: 'feat',
  bug: 'fix',
  requirement: 'docs',
}

/**
 * 渲染自动提交的 commit message：模板中的 {type} {scope} {title} 按卡片替换，
 * 正文附上来源（卡片编号）与执行者（CLI + 权限档），保证提交可追溯回看板。
 */
export function renderCommitMessage(
  template: string,
  card: Pick<Card, 'type' | 'title' | 'cardNumber'>,
  meta: { adapterType?: string | null; permissionMode?: string | null } = {},
): string {
  const type = COMMIT_TYPES[card.type] ?? 'chore'
  const scope = `ZK-${card.cardNumber}`
  const subject = template
    .replaceAll('{type}', type)
    .replaceAll('{scope}', scope)
    .replaceAll('{title}', card.title.trim())
  const executor = meta.adapterType === null || meta.adapterType === undefined
    ? null
    : meta.permissionMode === null || meta.permissionMode === undefined
      ? meta.adapterType
      : `${meta.adapterType} (${meta.permissionMode})`
  const body = [`Card: ${scope}`]
  if (executor !== null) body.push(`Executed-By: ${executor}`)
  return `${subject}\n\n${body.join('\n')}`
}
