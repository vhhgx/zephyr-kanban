import { cardProjectId } from '../domain/card.js'
import type { Card, KanbanCore } from '../index.js'
import { invariant } from '../domain/errors.js'
import { digest } from './collaboration-config.js'
import { entries, label, relativeFile, integer, pretty, type Input } from './refactor-files.js'
import { belonging, getEpics, list, persist } from './refactor-model.js'

function parse(raw: Input) {
  const file = relativeFile(raw.file)
  const symbol = label(raw.symbol ?? file)
  const issue = label(raw.issue, 500)
  const high = ['security', 'data', 'high'].includes(String(raw.severity))
  const decision = raw.type === 'decision'
  const tests = list(raw.tests ?? []).map(relativeFile)
  const key = digest(JSON.stringify([file, symbol, issue.trim().toLowerCase()]))
  const detail = {
    file,
    line: integer(raw.line, 10000000, 1),
    symbol,
    issue,
    condition: label(raw.condition, 2000),
    current: label(raw.current, 2000),
    expected: label(raw.expected, 2000),
    severity: raw.severity ?? 'medium',
    tests,
  }
  return { key, decision, high, issue, tests, detail }
}
export function refactorFindings(core: KanbanCore, card: Card, findings: unknown, executionId?: string): void {
  if (!findings || !belonging(core, card)) return
  const parsed = entries(findings, 100).map(parse)
  if (!parsed.length) return
  core.repository.transaction(() => {
    const all = getEpics(core, cardProjectId(card))
    const epic = belonging(core, card, all)!
    const known = all.flatMap((e) => e.problems)
    const priority = parsed.filter((x) => x.high || x.decision)
    const other = parsed.filter((x) => !x.high && !x.decision)
    const separate =
      other.length + priority.length > epic.limit ? Math.max(0, epic.limit - priority.length - 1) : other.length
    let summary: Card | undefined
    for (const [i, item] of [...priority, ...other].entries()) {
      const existing = known.find((p) => {
        const source = core.repository.getCard(p.source)
        const value = core.repository.getCard(p.cardId)
        return (
          p.key === item.key &&
          source?.repoScope?.[0] === card.repoScope?.[0] &&
          value &&
          !value.archivedAt &&
          value.columnKey !== 'done'
        )
      })
      const detail =
        '重构史诗 ' +
        epic.id +
        ' · 发现卡 #' +
        card.cardNumber +
        ' · 执行 ' +
        (executionId ?? '设计审批') +
        '\n' +
        pretty(item.detail)
      if (existing) {
        core.comments.add(existing.cardId, '再次发现\n' + detail, 'system')
        if (!epic.problems.some((p) => p.cardId === existing.cardId && p.key === existing.key))
          epic.problems.push({ ...existing, source: card.id })
        continue
      }
      const group = i >= priority.length + separate
      const created =
        group && summary
          ? summary
          : core.cards.create(
              {
                projectId: card.projectId,
                repoScope: card.repoScope ?? [],
                type: item.decision ? 'decision' : 'bug',
                title: group ? '重构发现 · 低优先级问题汇总' : ('重构发现 · ' + item.issue).slice(0, 240),
                body: detail + '\n保留当前行为。请确认修复顺序，修复时同步调整锁定测试。',
                priority: item.high ? 'high' : group ? 'low' : 'medium',
                tags: ['refactor-finding', '重构发现'],
                columnKey: 'ready',
                sourceCardId: card.id,
              },
              'system',
            )
      if (group && summary) core.comments.add(created.id, detail, 'system')
      if (group) summary = created
      const problem = { key: item.key, cardId: created.id, source: card.id, tests: item.tests, disposition: '' }
      epic.problems.push(problem)
      known.push(problem)
      if (item.high) core.comments.add(epic.id, '高优先级重构发现 #' + created.cardNumber + ' ' + item.issue, 'system')
    }
    persist(core, cardProjectId(card), epic)
  })
}
export function triage(core: KanbanCore, project: string, epicId: string, input: Input) {
  const epic = getEpics(core, project).find((e) => e.id === epicId)
  const problems = epic?.problems.filter((p) => p.cardId === input.cardId)
  invariant(epic && problems?.length, 'not_found', '重构发现不存在')
  for (const p of problems) p.disposition = label(input.disposition, 1000)
  core.comments.add(problems[0]!.cardId, '处理方式 ' + problems[0]!.disposition, 'human')
  persist(core, project, epic)
  return epic
}
