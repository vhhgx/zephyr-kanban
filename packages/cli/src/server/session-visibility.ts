import type { RequirementSessionMessage, SessionActivityItem, SessionSnapshot } from '@zephyr-kanban/core'
import type { FastifyRequest } from 'fastify'
import { isPrivilegedRequest } from './permissions.js'

/** Chat readers can see progress. Shell previews use the same scope as the project terminal. */
export function sessionVisibility(request: FastifyRequest) {
  const terminal = isPrivilegedRequest(request) || request.zephyrPrincipal?.scopes.includes('terminal')
  const activities = (items: readonly SessionActivityItem[]) => terminal ? items : items.map(item => {
    const { action, state, at, file, endedAt, answerOffset } = item
    return { action, state, at, file, endedAt, answerOffset }
  })
  const message = (item: RequirementSessionMessage) => {
    const progress = item.progress
    return !progress || terminal ? item : { ...item, progress: { ...progress, activities: activities(progress.activities) } }
  }
  return {
    message,
    snapshot: (turn: SessionSnapshot | null) => !turn || terminal ? turn : { ...turn, activities: activities(turn.activities) },
    payload: (data: unknown) => {
      if (terminal || !data || typeof data !== 'object') return data
      const payload = data as { kind?: string; activities?: readonly SessionActivityItem[]; assistantMessage?: RequirementSessionMessage }
      if (payload.kind === 'activity' && payload.activities) return { ...payload, activities: activities(payload.activities) }
      if (payload.kind === 'completed' && payload.assistantMessage) return { ...payload, assistantMessage: message(payload.assistantMessage) }
      return data
    },
  }
}
