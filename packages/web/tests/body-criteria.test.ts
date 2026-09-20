import { describe, expect, it } from 'vitest'
import { composeBodyCriteria, splitBodyCriteria } from '../src/components/detail/body-criteria.ts'

// 正文与验收标准共用一个 contenteditable：这组用例锁定拆分/回填的边界，
// 任何一条走偏都会把用户正文或验收标准吃掉。
describe('splitBodyCriteria', () => {
  it('treats a plain body as body only', () => {
    expect(splitBodyCriteria('第一行\n第二行')).toEqual({ body: '第一行\n第二行', criteria: '' })
  })

  it('splits the criteria line off the end of the body', () => {
    expect(splitBodyCriteria('正文\n\n验收标准：登录后可停留')).toEqual({ body: '正文', criteria: '登录后可停留' })
  })

  it('accepts both full-width and half-width colons', () => {
    expect(splitBodyCriteria('正文\n验收标准：全角').criteria).toBe('全角')
    expect(splitBodyCriteria('正文\n验收标准:半角').criteria).toBe('半角')
  })

  it('trims leading indentation and the space after the colon', () => {
    expect(splitBodyCriteria('正文\n   验收标准：   前后留白  ')).toEqual({ body: '正文', criteria: '前后留白' })
  })

  it('keeps multiple body lines and removes only the criteria line', () => {
    expect(splitBodyCriteria('一\n验收标准：标准\n二\n三')).toEqual({ body: '一\n二\n三', criteria: '标准' })
  })

  it('takes the first criteria-looking line and leaves later ones in the body', () => {
    expect(splitBodyCriteria('验收标准：第一条\n正文\n验收标准：第二条'))
      .toEqual({ body: '正文\n验收标准：第二条', criteria: '第一条' })
  })

  it('trims trailing blank lines from the body', () => {
    expect(splitBodyCriteria('正文\n\n\n').body).toBe('正文')
    expect(splitBodyCriteria('正文\n\n\n验收标准：标准')).toEqual({ body: '正文', criteria: '标准' })
  })

  it('handles the empty and criteria-only cases', () => {
    expect(splitBodyCriteria('')).toEqual({ body: '', criteria: '' })
    expect(splitBodyCriteria('验收标准：')).toEqual({ body: '', criteria: '' })
    expect(splitBodyCriteria('验收标准：')).toEqual(splitBodyCriteria(''))
  })

  it('ignores a criteria marker that is not at the line start', () => {
    expect(splitBodyCriteria('正文里的验收标准：不算声明')).toEqual({ body: '正文里的验收标准：不算声明', criteria: '' })
  })
})

describe('composeBodyCriteria', () => {
  it('returns the body untouched when there is no criteria', () => {
    expect(composeBodyCriteria('正文', '')).toBe('正文')
    expect(composeBodyCriteria('', '')).toBe('')
  })

  it('appends the criteria after a blank line', () => {
    expect(composeBodyCriteria('正文', '标准')).toBe('正文\n\n验收标准：标准')
  })

  it('drops trailing blank lines before appending', () => {
    expect(composeBodyCriteria('正文\n\n\n', '标准')).toBe('正文\n\n验收标准：标准')
  })

  it('emits a bare criteria line for an empty body', () => {
    expect(composeBodyCriteria('', '标准')).toBe('验收标准：标准')
  })
})

describe('splitBodyCriteria / composeBodyCriteria round trip', () => {
  it('round-trips a body without criteria', () => {
    const body = '一行正文\n第二行'
    const parsed = splitBodyCriteria(composeBodyCriteria(body, ''))
    expect(parsed).toEqual({ body, criteria: '' })
  })

  it('round-trips a body with criteria', () => {
    const body = '一行正文\n第二行'
    const criteria = '验收通过需覆盖移动端'
    expect(splitBodyCriteria(composeBodyCriteria(body, criteria))).toEqual({ body, criteria })
  })

  it('round-trips an empty body with criteria', () => {
    expect(splitBodyCriteria(composeBodyCriteria('', '标准'))).toEqual({ body: '', criteria: '标准' })
  })

  it('round-trips multiline criteria content on one line', () => {
    const criteria = '第一项；第二项；第三项'
    expect(splitBodyCriteria(composeBodyCriteria('正文', criteria))).toEqual({ body: '正文', criteria })
  })
})
