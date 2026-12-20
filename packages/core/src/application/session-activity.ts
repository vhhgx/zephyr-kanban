import type { AgentActivity } from '../domain/agent.js'
import type { RequirementSessionMessage, SessionActivityItem, SessionProgress, SessionSnapshot } from '../domain/requirement-session.js'

const maxActivities = 64
const maxTurns = 32
const open = (item: AgentActivity) => item.state === 'running' || item.state === 'waiting'

/** Keep the start position even when concurrent commands finish in reverse order. */
export function updateSessionActivity(turn: SessionSnapshot, event: AgentActivity, at: number): SessionSnapshot {
  const { activities, answer } = turn
  const { id, action, state, file, command, output, exitCode, truncated } = event
  const last = activities.at(-1)
  let index = -1
  if (id) index = activities.findIndex(row => row.id === id)
  else if (last && !last.id && last.action === action && last.file === file && last.command === command &&
      (open(last) || action === 'workspace' || (!command && last.answerOffset === answer.length && last.state === state))) {
    index = activities.length - 1
  }
  const prior = activities[index]
  if (prior && !open(prior) && open(event)) return turn
  const item: SessionActivityItem = {
    ...prior, action, state, at: prior?.at ?? at, answerOffset: prior?.answerOffset ?? answer.length,
    ...(id ? { id } : {}), ...(file ? { file } : {}),
    ...(command ? { command } : {}), ...(output !== undefined ? { output } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}), ...(truncated ? { truncated } : {}),
    ...(!open(event) ? { endedAt: prior?.endedAt ?? at } : {}),
  }
  if (prior && action !== 'workspace' && prior.state === state && item.command === prior.command &&
      item.file === prior.file && item.output === prior.output && item.exitCode === prior.exitCode) return turn
  const updated = [...activities]
  if (prior) updated[index] = item
  else updated.push(item)
  const omitted = (turn.omitted ?? 0) + Math.max(0, updated.length - maxActivities)
  if (updated.length > maxActivities) {
    const finished = updated.findIndex(row => !open(row))
    updated.splice(finished >= 0 ? finished : 0, 1)
  }
  return { ...turn, lastUpdateAt: at, activities: updated, ...(omitted ? { omitted } : {}) }
}

/** Bounded in-memory display cache. Never add command logs to stored chat text or future prompts. */
export class SessionActivityHistory {
  private readonly turns = new Map<string, { session: string; progress: SessionProgress }>()

  finish(message: RequirementSessionMessage, turn: SessionSnapshot): RequirementSessionMessage {
    if (!turn.activities.length) return message
    const leading = turn.answer.length - turn.answer.trimStart().length
    const progress: SessionProgress = {
      adapterType: turn.adapterType, startedAt: turn.startedAt, lastUpdateAt: message.createdAt,
      ...(turn.omitted ? { omitted: turn.omitted } : {}),
      activities: turn.activities.map(item => ({
        ...item, answerOffset: Math.min(message.content.length, Math.max(0, (item.answerOffset ?? 0) - leading)),
      })),
    }
    this.turns.set(message.id, { session: message.sessionId, progress })
    if (this.turns.size > maxTurns) this.turns.delete(this.turns.keys().next().value!)
    return { ...message, progress }
  }

  decorate(message: RequirementSessionMessage) {
    const cached = this.turns.get(message.id)
    return cached?.session === message.sessionId ? { ...message, progress: cached.progress } : message
  }

  clear(session: string, message?: string) {
    for (const [id, row] of this.turns) if (row.session === session && (!message || id === message)) this.turns.delete(id)
  }
}
