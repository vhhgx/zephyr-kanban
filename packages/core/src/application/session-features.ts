import { createHash } from 'node:crypto'
import { CARD_PRIORITIES, type Card } from '../domain/card.js'
import { invariant } from '../domain/errors.js'
import type { SessionFeatureDraft, SessionFeatureInput } from '../domain/requirement-session.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { CardService } from './card-service.js'

export function sessionFeatureSource(repo: KanbanRepository, sessionId: string, messageId: string) {
  const message = repo.getRequirementSessionMessage(sessionId, messageId)
  invariant(message, 'not_found', '原回复已不存在，请重新打开对话。')
  invariant(message.role === 'assistant' && (!message.channel || message.channel === 'answer') && message.content.trim(),
    'validation', '请从助手的完整回复中生成功能卡。')
  invariant(message.content.length <= 262144, 'validation', '回复过长，请分模块整理后再生成。')
  const revision = createHash('sha256').update(message.content).digest('hex')
  return { content: message.content, revision, links: repo.sessionFeatures(sessionId, messageId) }
}

function validateDraft(row: SessionFeatureDraft, index: number) {
  const name = '第 ' + (index + 1) + ' 项'
  invariant(row && typeof row.key === 'string' && /^[a-zA-Z0-9_-]{1,90}$/.test(row.key), 'validation', name + '标识无效')
  invariant(typeof row.title === 'string' && row.title.trim() && row.title.length <= 240 && !/[\r\n]/.test(row.title),
    'validation', name + '标题需为 1 至 240 个字符')
  invariant(typeof row.body === 'string' && row.body.length <= 65536 && typeof row.acceptanceCriteria === 'string' &&
    row.acceptanceCriteria.length <= 65536, 'validation', name + '说明或验收标准过长')
  invariant(CARD_PRIORITIES.includes(row.priority), 'validation', name + '优先级无效')
}

const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()

/** A chat is not a CLI execution binding. Preserve attribution in the card's
 * activity, so unassigned cards can still be assigned and no CLI is resumed. */
export function importSessionFeatures(repo: KanbanRepository, cards: CardService, sessionId: string, messageId: string,
  input: SessionFeatureInput) {
  invariant(input && typeof input === 'object' && Array.isArray(input.features) &&
    input.features.length > 0 && input.features.length <= 50, 'validation', '请一次选择 1 至 50 个功能点。')
  return repo.transaction(() => {
    const { projectId, features } = input
    invariant(projectId === null || (typeof projectId === 'string' && repo.getProject(projectId)?.status === 'active'),
      'validation', '请选择有效项目或未分配。')
    const source = sessionFeatureSource(repo, sessionId, messageId)
    invariant(input.revision === source.revision, 'conflict', '回复已更新，请重新预览后再创建。')
    const existing = source.links.filter(link => link.originalProjectId === projectId || link.projectId === projectId)
    const created: Card[] = []
    const keys = new Set<string>()
    const titles = new Set<string>()
    for (const [index, row] of features.entries()) {
      validateDraft(row, index)
      const title = normalize(row.title)
      invariant(!keys.has(row.key) && !titles.has(title), 'validation', '存在重复功能点，请检查标题。')
      keys.add(row.key)
      titles.add(title)
      if (existing.some(link => link.key === row.key || normalize(link.title) === title)) continue
      const card = cards.create({
        projectId, type: 'feature', columnKey: 'ready', tags: ['功能卡'],
        title: row.title.trim(), body: row.body.trim(), acceptanceCriteria: row.acceptanceCriteria.trim(), priority: row.priority,
      })
      cards.noteLinkedEvent(card.id, 'session.feature', { sessionId, messageId, key: row.key })
      created.push(card)
    }
    return { created, links: repo.sessionFeatures(sessionId, messageId) }
  })
}
