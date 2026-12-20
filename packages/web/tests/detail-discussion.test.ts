import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import DetailComments from '../src/components/detail/DetailComments.vue'

vi.mock('markstream-vue', () => ({ default: { props:['content'], template:'<div>{{ content }}</div>' } }))
vi.mock('../src/markstream.ts', () => ({ MARKSTREAM_CUSTOM_ID:'test' }))

it('cleans agent and system output in discussions without rewriting user quotes', () => {
  const body = '复核结果\n<<<MEMORY_WRITE>>>{"target_file":"DECISIONS.md","text":"internal"}<<<END_MEMORY_WRITE>>>'
  const comments = ['agent','system','human'].map(author => ({ id:author, cardId:'task', author, body, createdAt:1 }))
  const panel = mount(DetailComments, { props: { draft:'', busy:false, comments } })
  for (const actor of ['agent','system']) {
    const rendered = panel.get('[data-author="' + actor + '"]').text()
    expect(rendered).toContain('复核结果')
    expect(rendered).toContain('项目记忆 · DECISIONS.md')
    expect(rendered).not.toMatch(/MEMORY_WRITE|internal/)
  }
  expect(panel.get('[data-author="human"]').text()).toContain(body)
  panel.unmount()
})
