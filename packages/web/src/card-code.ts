import type { Card, CardType } from '@zephyr-kanban/core'

// 卡片编号对齐滴答看板的类型前缀习惯：类型缩写 + 项目内两位序号（如 REQ-01、BUG-07）。
const CARD_CODE_PREFIX: Record<CardType, string> = {
  refactor:'REF',contract:'CTR',integration:'INT',decision:'DEC',
  project: 'PRJ',
  requirement: 'REQ',
  feature: 'FEA',
  bug: 'BUG',
  task: 'TSK',
  acceptance: 'ACC',
  memo: 'MEM',
  version: 'VER',
}

export function cardCode(card: Pick<Card, 'type' | 'cardNumber'>): string {
  return `${CARD_CODE_PREFIX[card.type]}-${String(card.cardNumber).padStart(2, '0')}`
}
