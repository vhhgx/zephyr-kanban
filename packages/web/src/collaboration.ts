import { ref } from 'vue'
import type { Card, Phase } from '@zephyr-kanban/core'
export const collaboration = ref<{ project: string; id?: string; settings?: boolean } | null>(null)
export function openCollaboration(card: Card) {
  collaboration.value = { project: card.projectId, id: card.id }
}
export const phaseNames: Record<Phase, string> = {
  waiting: '等待中',
  analyzing: '分析中',
  awaiting_approval: '计划待审批',
  running: '执行中',
  awaiting_answer: '待回答',
  blocked: '已阻塞',
  verified: '验证通过',
  in_acceptance: '验收中',
  rejected: '已驳回',
  merging: '合并中',
  merged: '已合并',
  cancelled: '已取消',
  interrupted: '已中断',
}
