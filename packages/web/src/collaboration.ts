import { ref } from 'vue'
import type { Card, Phase } from '@zephyr-kanban/core'
export const collaboration = ref<{ project: string; id?: string; settings?: boolean } | null>(null)
export function openCollaboration(card: Card) {
  if (!card.projectId || card.mode === 'work') return
  collaboration.value = { project: card.projectId, id: card.id }
}
export function needsCardAction(phase: Card['phase']): boolean {
  return phase === 'awaiting_answer' || phase === 'awaiting_approval'
}
export function phaseLabel(card: { phase?: Phase | null | undefined; manualChecks?: boolean; directBranch?: string | null }) {
  if (card.manualChecks) return '待补验'
  if (card.directBranch && card.phase === 'merging') return '复验中'
  if (card.directBranch && card.phase === 'merged') return '已验收'
  return card.phase ? phaseNames[card.phase] : '排队中'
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
  awaiting_merge: '待合并',
  reworking: '返工中',
  rejected: '已驳回',
  merging: '合并中',
  merged: '已合并',
  cancelled: '已取消',
  interrupted: '已中断',
}
