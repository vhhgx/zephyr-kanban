// 正文与验收标准共用一个编辑区：以“验收标准：xxx”行声明验收标准。
// 存储时拆回 body / acceptanceCriteria 两个字段；展示时再拼回正文末尾。
const CRITERIA_LINE = /^验收标准[：:]\s*/

export interface BodyCriteria {
  readonly body: string
  readonly criteria: string
}

export function splitBodyCriteria(text: string): BodyCriteria {
  const lines = text.split('\n')
  const index = lines.findIndex(line => CRITERIA_LINE.test(line.trimStart()))
  if (index < 0) return { body: text.replace(/\n+$/, ''), criteria: '' }
  const line = lines[index]!.trimStart()
  const criteria = line.replace(CRITERIA_LINE, '').trim()
  lines.splice(index, 1)
  return { body: lines.join('\n').replace(/\n+$/, ''), criteria }
}

export function composeBodyCriteria(bodyText: string, criteria: string): string {
  if (criteria === '') return bodyText
  const base = bodyText.replace(/\n+$/, '')
  return base === '' ? `验收标准：${criteria}` : `${base}\n\n验收标准：${criteria}`
}
