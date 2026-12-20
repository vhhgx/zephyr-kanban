import type { MergeChoice } from '@zephyr-kanban/core'
import { api } from '../../api/client.ts'
import { showToast } from '../../toast.ts'

/** Both entry points submit the same approval or the same version-pinned merge. */
export async function submitDeliveryAction(id: string, confirmed: boolean, choice?: MergeChoice, previousOid?: string) {
  if (previousOid && choice) {
    await api.reopenAcceptance(id, previousOid, choice.sourceOid)
    showToast('已重新发起验收，请核对新版本', 'success')
  } else if (!confirmed) {
    await api.approve(id, choice)
    showToast(choice?.timing === 'manual' ? '验收已通过，稍后可在「待合并」中继续' : '验收已通过，可在项目总览查看进度', 'success')
  } else {
    if (!choice) throw new Error('缺少合并预检，请重新检查')
    await api.confirmMerge(id, choice)
    showToast('已提交合并，等待验证结果')
  }
}
