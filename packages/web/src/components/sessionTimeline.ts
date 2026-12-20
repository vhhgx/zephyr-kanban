import type { SessionActivityItem, SessionProgress } from '@zephyr-kanban/core'

type Part =
  | { kind: 'text'; key: string; content: string; streaming: boolean }
  | { kind: 'activity'; key: string; progress: SessionProgress; current: boolean }

/** Split only for display. The original message is still the one used for copying or creating a card. */
export function sessionTimeline(text: string, progress?: SessionProgress, streaming = false): Part[] {
  if (!progress) return [{ kind: 'text', key: 'reply', content: text, streaming }]
  const parts: Part[] = []
  const groups = new Map<number, SessionActivityItem[]>()
  for (const item of progress.activities) {
    const offset = Math.max(0, Math.min(text.length, item.answerOffset ?? text.length))
    const group = groups.get(offset) ?? []
    group.push(item)
    groups.set(offset, group)
  }
  if (streaming && !groups.has(text.length)) groups.set(text.length, [])
  let cursor = 0
  for (const [position, activities] of groups) {
    const content = text.slice(cursor, position)
    if (content.trim()) parts.push({ kind: 'text', key: 'text-' + cursor, content, streaming: streaming && position === text.length && !activities.length })
    parts.push({
      kind: 'activity', key: activities.length ? 'tools-' + position : 'status',
      current: streaming && position === text.length,
      progress: { ...progress, activities, omitted: position === groups.keys().next().value ? (progress.omitted ?? 0) : 0 },
    })
    cursor = position
  }
  if (text.slice(cursor).trim()) parts.push({ kind: 'text', key: 'text-' + cursor, content: text.slice(cursor), streaming })
  return parts
}
