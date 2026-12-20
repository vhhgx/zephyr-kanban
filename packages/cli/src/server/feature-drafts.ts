import { createHash } from 'node:crypto'
import MarkdownIt from 'markdown-it'
import { DomainError, type CardPriority, type SessionFeatureDraft } from '@zephyr-kanban/core'

const markdown = new MarkdownIt({ html: false })
const numbering = /^(?:[-*+]\s+|\[[ xX]\]|[（(][一二三四五六七八九十百\d]+[）)]|(?:功能(?:点|卡)?\s*)?(?:[一二三四五六七八九十百]+[、.：:]|\d+[、)）:：]|第?\d+[.．](?!\d))|(?:功能(?:点|卡)?\s*[一二三四五六七八九十\d]+|F(?:EA)?[- ]?\d+)(?=[\s:：.、\-｜|]|$)[:：.、\-｜|]?)\s*/i
const field = /^(?:验收(?:标准|条件|要求|方式|要点)?|完成标准|acceptance(?: criteria)?)$/i
const description = /^(?:功能说明|功能描述|说明|描述|内容|详情|需求描述|具体功能|实现内容|改动|改动内容|description)$/i
const priorityLabel = /^(?:优先级|priority)$/i
const meta = /^(?:背景|目标|范围|前言|概述|总结|小结|建议|建议顺序|推荐顺序|开发顺序|实现顺序|实施建议|下一步|注意事项|技术方案|功能(?:点|卡)?(?:列表|清单|拆分|规划|汇总)?|待确认|非目标|依赖|验收标准|优先级|功能描述|功能说明|测试建议|任务清单|实现方案|风险|补充说明|features?)\s*[：:]?$/i
const nonFeatures = /^(?:验收(?:标准|条件|清单|测试)?|测试(?:计划|建议|清单)|(?:建议|推荐|开发|实现|实施)顺序|下一步|待确认(?:事项)?|注意事项|现状对比|对比表|背景|前言|非目标|总结|小结|补充说明)[：:]?$/
const plain = (s: string) => s.replace(/\[([^[\]]+)\]\([^)]+\)/g, '$1').replace(/(?:\*\*|__|`)/g, '').trim()
const label = (s: string) => plain(s.replace(/^\s*(?:#{1,6}|[-+*])\s+/, '')).replace(/[：:]$/, '').trim()
const stripNumber = (s: string) => s.replace(numbering, '').replace(numbering, '').trim()
const isMeta = (s: string) => meta.test(s) || nonFeatures.test(s) || field.test(s) || description.test(s) || priorityLabel.test(s)

function priority(raw: string): CardPriority {
  const value = plain(raw).replace(/优先级/g, '').trim().toLowerCase()
  if (/^(高|p0|high|紧急)/.test(value)) return 'high'
  if (/^(中|p1|medium)/.test(value)) return 'medium'
  if (/^(低|p2|p3|low)/.test(value)) return 'low'
  return 'none'
}

function draft(first: string, lines: string[] = [], pri = '', criteria = ''): SessionFeatureDraft | null {
  const details: string[] = []
  const acceptance = criteria ? [criteria] : []
  let head = stripNumber(plain(first))
  head = head.replace(/^(?:功能名称|功能点|功能|标题)[：:]\s*/, '')
  head = head.replace(/^(?:[【[(（](P[0-3]|[高中低](?:优先级)?)[】\])）]|(P[0-3])(?=[\s:：]))[\s:：-]*/i,
    (_, mark, code) => { pri ||= mark ?? code; return '' })
  head = head.replace(/\s*[（(【[]((?:优先级[：:]?\s*)?(?:P[0-3]|[高中低](?:优先级)?))[）)】\]]$/i,
    (_, mark) => { pri ||= mark.replace(/^优先级[：:]?\s*/, ''); return '' })
  const parts = /^(.{1,120}?)(?:[：:]\s*|\s+[—–-]\s+)(.+)$/.exec(head)
  let title = stripNumber(parts?.[1] ?? head)
  if (!title || isMeta(title)) return null
  if (parts?.[2]) details.push(parts[2])
  if (title.length > 240) {
    details.unshift(title)
    title = title.slice(0, 239) + '…'
  }
  let target = details
  for (const line of lines) {
    // Unwrap a field name without stripping code spans or links in its value.
    const text = line.trim().replace(/^(?:#{1,6}|[-+*])\s+/, '').replace(/^(\*\*|__)(.{1,24}?)\1/, '$2')
    const kv = /^([^:：]{1,24})[：:]\s*(.*)$/.exec(text)
    const name = (kv?.[1] ?? text).trim()
    if (priorityLabel.test(name) && kv) { pri = kv[2]!; continue }
    if (field.test(name) || description.test(name)) {
      target = field.test(name) ? acceptance : details
      if (kv?.[2]) target.push(kv[2])
      continue
    }
    target.push(line)
  }
  const body = details.join('\n').trim()
  const acceptanceCriteria = acceptance.join('\n').trim()
  const key = createHash('sha256').update(JSON.stringify([title, body, acceptanceCriteria])).digest('hex')
  return { key, title, body, acceptanceCriteria, priority: priority(pri) }
}

/** Use block positions instead of splitting every numbered line: sublists,
 * fenced examples and acceptance checklists stay with their parent feature. */
export function featureDrafts(content: string): SessionFeatureDraft[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const tokens = markdown.parse(lines.join('\n'), {})
  const headings: { start: number; depth: number; title: string }[] = []
  const lists: [number, number][] = []
  const numbered: { start: number; end?: number }[] = []
  const table: SessionFeatureDraft[] = []
  const otherTables: SessionFeatureDraft[] = []
  let columns: string[] | undefined
  let cells: string[] | undefined
  let skipUntilDepth = 0
  for (const [i, token] of tokens.entries()) {
    if (token.type === 'heading_open' && token.level === 0 && token.map) {
      const depth = Number(token.tag[1])
      if (skipUntilDepth && depth > skipUntilDepth) continue
      const title = tokens[i + 1]?.content ?? ''
      const previous = numbered.at(-1)
      if (previous) previous.end ??= token.map[0]
      skipUntilDepth = nonFeatures.test(stripNumber(plain(title))) ? depth : 0
      headings.push({ start: token.map[0], depth, title })
    }
    if (skipUntilDepth) continue
    if (token.type === 'list_item_open' && token.level === 1 && token.map) lists.push(token.map)
    if (token.type === 'paragraph_open' && token.level === 0 && token.map) {
      for (let n = token.map[0]; n < token.map[1]; n++) {
        const line = lines[n]!.trim()
        const text = plain(line)
        if (numbering.test(text) || (/^\*\*[^*]+\*\*$/.test(line) && !isMeta(text))) numbered.push({ start: n })
      }
    }
    if (token.type === 'table_open') columns = undefined
    if (token.type === 'tr_open' && token.level === 2) cells = []
    if (token.type === 'inline' && cells) cells.push(token.content.trim().replace(/<br\s*\/?>/gi, '\n'))
    if (token.type === 'tr_close' && cells) {
      if (!columns) columns = cells.map(label)
      else {
        const col = (pattern: RegExp) => columns!.findIndex(name => pattern.test(name))
        const desc = col(description), pri = col(priorityLabel), accept = col(field)
        let name = col(/^(?:功能(?:点|卡|项)?(?:标题|名称)?|标题|名称|feature|title)$/i)
        if (name < 0 && desc >= 0 && pri >= 0) name = col(/^(?:模块|模块名|模块名称)$/)
        if (name >= 0) {
          const more = cells.flatMap((text, index) => {
            if (!text || [name, pri, accept].includes(index) || /^(?:#|编号|序号|ID)$/i.test(columns![index]!)) return []
            return [index === desc ? text : columns![index] + '：' + text]
          })
          const item = draft(cells[name] ?? '', more, cells[pri], cells[accept])
          const group = pri >= 0 || desc >= 0 || accept >= 0 ? table : otherTables
          if (item) group.push(item)
        }
      }
      cells = undefined
    }
  }

  const sections: SessionFeatureDraft[] = []
  for (let depth = 1; depth <= 6; depth++) {
    const peers = headings.filter(h => h.depth <= depth)
    const group = peers.flatMap((h, i) => {
      if (h.depth !== depth) return []
      const item = draft(h.title, lines.slice(h.start + 1, peers[i + 1]?.start))
      return item ? [item] : []
    })
    if (group.length > 1 || (group.length && peers.some(h => h.depth === depth && numbering.test(plain(h.title))))) {
      sections.push(...group)
      break
    }
  }
  const fromList = lists.flatMap(([start, end]) => {
    const item = draft(lines[start]!, lines.slice(start + 1, end).map(s => s.replace(/^\s{1,4}/, '')))
    return item ? [item] : []
  })
  const fromNumbers = numbered.flatMap(({ start, end }, i) => {
    const item = draft(lines[start]!, lines.slice(start + 1, end ?? numbered[i + 1]?.start))
    return item ? [item] : []
  })
  const first = lines.findIndex(s => !!s.trim())
  const fallback = () => draft(lines[first]?.replace(/^#{1,6}\s+/, '') ?? '', lines.slice(first + 1))
    ?? draft('未命名功能', lines)!
  // A comparison matrix can also have a "功能" column. Prefer an explicit
  // breakdown with descriptions, priorities or acceptance criteria.
  const found = [table, sections, fromNumbers.length > 1 ? fromNumbers : [], otherTables, fromList, fromNumbers]
    .find(group => group.length) ?? [fallback()]
  const unique = [...new Map(found.map(item => [item.key, item])).values()]
  if (unique.length > 200) throw new DomainError('validation', '功能点过多，请先让助手按模块整理。')
  return unique
}
