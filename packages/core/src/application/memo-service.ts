import type { BoardMode } from '../domain/card.js'
import { DomainError, invariant } from '../domain/errors.js'
import type { Memo, MemoDraft, MemoItem, MemoNotice } from '../domain/memo.js'
import type { KanbanDatabase } from '../storage/database.js'
import type { CardService } from './card-service.js'

const select = `
  SELECT m.id, m.project_id AS projectId, m.title, m.body, m.checklist_json AS checklist,
    m.pinned, m.analysis, m.version, m.created_at AS createdAt, m.updated_at AS updatedAt,
    m.archived_at AS archivedAt, m.legacy_card_id AS legacyCardId,
    CASE WHEN c.id IS NOT NULL THEN json_object('id',c.id,'cardNumber',c.card_number,
      'mode',c.board_mode,'projectId',c.project_id,'type',c.type,'archivedAt',c.archived_at) END AS convertedCard
  FROM memos m LEFT JOIN cards c ON c.id = m.converted_card_id`

type Row = Omit<Memo, 'checklist'|'pinned'|'convertedCard'> & { checklist: string; pinned: number; convertedCard: string | null }
function fromRow(row: Row): Memo {
  return { ...row, pinned: !!row.pinned, checklist: JSON.parse(row.checklist),
    convertedCard: row.convertedCard ? JSON.parse(row.convertedCard) : null }
}

function checklist(input: unknown): MemoItem[] {
  invariant(Array.isArray(input) && input.length <= 500, 'validation', '一条备忘最多 500 项清单')
  return input.map(item => {
    invariant(typeof item?.title === 'string' && item.title.trim() && item.title.length <= 500 &&
      typeof item.completed === 'boolean', 'validation', '清单项不能为空，最多 500 个字符')
    const status = item.status ?? (item.completed ? 'passed' : 'pending')
    invariant(['pending','passed','failed','na'].includes(status), 'validation', '清单状态无效')
    return { title: item.title, completed: item.completed, status }
  })
}

function draft(input: MemoDraft): MemoDraft {
  invariant(input && (input.projectId === null || (typeof input.projectId === 'string' && input.projectId)) &&
    typeof input.pinned === 'boolean', 'validation', '备忘信息不完整')
  invariant(typeof input.title === 'string' && input.title.length <= 240, 'validation', '备忘标题最多 240 个字符')
  invariant(typeof input.body === 'string' && input.body.length <= 65536, 'validation', '备忘正文最多 65536 个字符')
  const items = checklist(input.checklist)
  invariant(input.title.trim() || input.body.trim() || items.length, 'validation', '请先填写备忘内容')
  return { projectId: input.projectId, title: input.title, body: input.body, pinned: input.pinned, checklist: items }
}

function name(note: MemoDraft) {
  return note.title.trim() || (note.body.trim() || note.checklist[0]?.title.trim() || '未命名备忘').split('\n')[0]!.slice(0, 120)
}

export class MemoService {
  private readonly analyzing = new Set<string>()

  constructor(
    private readonly db: KanbanDatabase,
    private readonly cards: CardService,
    private readonly now: () => number,
    private readonly id: () => string,
  ) {}

  list(): Memo[] {
    const rows = this.db.prepare(select + ' ORDER BY m.pinned DESC, m.updated_at DESC, m.id').all() as Row[]
    return rows.map(fromRow)
  }

  recent(): MemoNotice[] {
    return this.db.prepare(`SELECT id, CASE WHEN trim(title) <> '' THEN title
      ELSE substr(coalesce(nullif(trim(body), ''),json_extract(checklist_json, '$[0].title'),'未命名备忘'),1,60) END AS title,
      created_at AS createdAt FROM memos WHERE archived_at IS NULL AND created_at > ? ORDER BY created_at DESC`)
      .all(this.now() - 86_400_000) as MemoNotice[]
  }

  get(id: string): Memo {
    const row = this.db.prepare(select + ' WHERE m.id = ?').get(id) as Row | undefined
    if (!row) throw new DomainError('not_found', '找不到这条备忘')
    return fromRow(row)
  }

  private current(id: string, version: number, allowArchived = false) {
    const memo = this.get(id)
    invariant(Number.isSafeInteger(version) && version > 0, 'validation', '缺少备忘版本')
    invariant(memo.version === version, 'conflict', '这条备忘已在别处更新，当前输入仍在编辑区')
    invariant(allowArchived || memo.archivedAt === null, 'conflict', '备忘已归档，恢复后才能修改')
    return memo
  }

  private checkProject(projectId: string | null) {
    if (projectId === null) return
    invariant(this.db.prepare("SELECT 1 FROM projects WHERE id = ? AND status = 'active'").get(projectId),
      'validation', '请重新选择可用的项目，或选择全局')
  }

  create(input: MemoDraft, requestId: string): Memo {
    const value = draft(input)
    invariant(typeof requestId === 'string' && requestId.trim() && requestId.length <= 128, 'validation', '缺少保存请求编号')
    return this.db.transaction(() => {
      const saved = this.db.prepare('SELECT id FROM memos WHERE request_id = ?').pluck().get(requestId) as string | undefined
      if (saved) {
        const memo = this.get(saved)
        invariant(JSON.stringify(draft(memo)) === JSON.stringify(value), 'conflict', '这次保存已经完成，内容有变化，请重新打开备忘')
        return memo
      }
      this.checkProject(value.projectId)
      const id = this.id()
      const now = this.now()
      this.db.prepare(`INSERT INTO memos (id, project_id, title, body, checklist_json, pinned, created_at, updated_at, request_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, value.projectId, value.title, value.body,
        JSON.stringify(value.checklist), Number(value.pinned), now, now, requestId)
      return this.get(id)
    }).immediate()
  }

  update(id: string, version: number, input: MemoDraft): Memo {
    const value = draft(input)
    return this.db.transaction(() => {
      const prev = this.current(id, version)
      if (prev.projectId !== value.projectId) this.checkProject(value.projectId)
      const sameText = prev.title === value.title && prev.body === value.body
      this.db.prepare(`UPDATE memos SET project_id = ?, title = ?, body = ?, checklist_json = ?, pinned = ?,
        analysis = ?, updated_at = ?, version = version + 1 WHERE id = ?`)
        .run(value.projectId, value.title, value.body, JSON.stringify(value.checklist), Number(value.pinned),
          sameText ? prev.analysis : null, this.now(), id)
      return this.get(id)
    }).immediate()
  }

  archive(id: string, version: number, archived: boolean): Memo {
    invariant(typeof archived === 'boolean', 'validation', '归档状态无效')
    return this.db.transaction(() => {
      this.current(id, version, true)
      const now = this.now()
      this.db.prepare('UPDATE memos SET archived_at = ?, updated_at = ?, version = version + 1 WHERE id = ?')
        .run(archived ? now : null, now, id)
      return this.get(id)
    }).immediate()
  }

  /** 创建卡片、复制清单、保存来源关联在同一个事务中。重试只能拿回第一次的卡。 */
  convert(id: string, version: number, mode: BoardMode): Memo {
    invariant(mode === 'development' || mode === 'work', 'validation', '请选择需求池或工作池')
    return this.db.transaction(() => {
      const note = this.get(id)
      if (note.convertedCard) return note
      this.current(id, version)
      this.checkProject(note.projectId)
      const card = this.cards.create({ projectId: note.projectId, type: 'requirement', mode,
        title: name(note), body: note.body, columnKey: 'backlog' })
      for (const item of note.checklist) {
        const created = this.cards.addChecklistItem(card.id, item.title)
        if (item.completed || (item.status && item.status !== 'pending')) {
          this.cards.updateChecklistItem(card.id, created.id, { completed: item.completed,
            ...(item.status ? { status: item.status } : {}) })
        }
      }
      this.db.prepare('UPDATE memos SET converted_card_id = ?, updated_at = ?, version = version + 1 WHERE id = ?')
        .run(card.id, this.now(), id)
      return this.get(id)
    }).immediate()
  }

  source(cardId: string): MemoNotice | null {
    const note = this.db.prepare('SELECT id FROM memos WHERE converted_card_id = ?').pluck().get(cardId) as string | undefined
    if (!note) return null
    const memo = this.get(note)
    return { id: memo.id, title: name(memo), createdAt: memo.createdAt }
  }

  /** AI 只能补摘要和空清单，分析时发生的手动编辑不能被旧结果覆盖。 */
  async analyze(id: string, version: number, run: (memo: Memo) => Promise<string>): Promise<Memo> {
    const memo = this.current(id, version)
    invariant(!this.analyzing.has(id), 'conflict', '这条备忘正在整理中')
    this.analyzing.add(id)
    try {
      const output = await run(memo)
      const json = /<<<MEMO_DIGEST>>>([\s\S]*?)<<<END_MEMO_DIGEST>>>/.exec(output)?.[1]
      invariant(json, 'validation', '未收到备忘摘要，请重试')
      let result: { summary?: unknown; format?: unknown; items?: unknown }
      try { result = JSON.parse(json) }
      catch { throw new DomainError('validation', '备忘摘要格式无效，请重试') }
      const summary = result?.summary
      invariant(typeof summary === 'string' && summary.trim() && summary.length <= 65536 &&
        (result.format === 'text' || result.format === 'checklist'), 'validation', '备忘摘要内容无效')
      let items = memo.checklist
      if (!items.length && result.format === 'checklist') {
        invariant(Array.isArray(result.items) && result.items.length <= 50, 'validation', '清单格式无效')
        items = checklist(result.items.map(title => ({ title, completed: false })))
      }
      return this.db.transaction(() => {
        this.current(id, version)
        this.db.prepare('UPDATE memos SET analysis = ?, checklist_json = ?, updated_at = ?, version = version + 1 WHERE id = ?')
          .run(summary.trim(), JSON.stringify(items), this.now(), id)
        return this.get(id)
      }).immediate()
    } finally { this.analyzing.delete(id) }
  }
}
