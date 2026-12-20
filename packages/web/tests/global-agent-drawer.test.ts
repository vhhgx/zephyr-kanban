import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Card, Project, RequirementSession, SessionFeaturePreview } from '@zephyr-kanban/core'
import { api } from '../src/api/client.ts'
import { memos } from '../src/api/memos.ts'
import GlobalAgentDrawer from '../src/components/GlobalAgentDrawer.vue'

const sessionDefaults = { status: 'active', draftContent: '', createdAt: 1 } as const
const sessions: RequirementSession[] = [
  { ...sessionDefaults, id: 'scoped', projectId: 'music', title: 'Music 需求', updatedAt: 20 },
  { ...sessionDefaults, id: 'global', projectId: null, title: '全局对话', updatedAt: 10 },
]
const projects = [
  { id: 'music', name: 'Music', status: 'active' },
  { id: 'finance', name: 'Finance', status: 'active' },
] as Project[]
const detail = (id: string): Awaited<ReturnType<typeof api.getRequirementSession>> => ({
  session: sessions.find((s) => s.id === id)!,
  messages: [
    {
      id: 'msg',
      sessionId: id,
      createdAt: 1,
      role: 'assistant',
      channel: 'answer',
      content: '# 看板紧凑模式\n保留优先级',
    },
  ],
})

vi.mock('markstream-vue', () => ({ default: { props: ['content'], template: '<div>{{ content }}</div>' } }))
vi.mock('../src/markstream.ts', () => ({ MARKSTREAM_CUSTOM_ID: 'test' }))
vi.mock('../src/runtime-cache.ts', () => ({ loadRuntime: async () => ({ adapters: [] }) }))
vi.mock('../src/api/client.ts', () => ({
  api: {
    listRequirementSessions: async () => sessions,
    getRequirementSession: vi.fn(async (id: string) => detail(id)),
    createRequirementSession: vi.fn(async () => sessions[1]!),
    uploadSessionImage: vi.fn(),
    uploadAttachment: vi.fn(),
    runRequirementSession: vi.fn(),
    previewSessionFeatures: vi.fn(),
    createSessionFeatures: vi.fn(),
    sessionEventSocket: vi.fn(() => Object.assign(new EventTarget(), { close() {} })),
    createCard: vi.fn(async (card) => ({ ...card, id: 'new' })),
  },
}))

let unmount: (() => void) | undefined
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => {
  unmount?.()
  vi.useRealTimers()
  localStorage.removeItem('zephyr.global-agent-width')
  localStorage.removeItem('zephyr.global-agent-input-height')
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

async function setup(mode: 'work' | 'development' = 'development', list = projects) {
  const wrapper = mount(GlobalAgentDrawer, {
    attachTo: document.body,
    props: { projects: list, cards: [], open: false, mode },
  })
  unmount = () => wrapper.unmount()
  await wrapper.setProps({ open: true })
  await flushPromises()
  document.querySelector<HTMLButtonElement>('[title="展开历史会话"]')!.click()
  await flushPromises()
  const choose = async (n: number) => {
    document.querySelectorAll<HTMLElement>('.ga-side-item')[n]!.click()
    await flushPromises()
  }
  const convert = async () => {
    document.querySelector<HTMLButtonElement>('.ga-msg-actions button')!.click()
    await flushPromises()
  }
  return { choose, convert, wrapper }
}

const preview: SessionFeaturePreview = {
  revision: 'stored-revision',
  features: ['布局', '配色', '紧凑模式'].map((title, i) => ({
    key: 'part' + i, title, body: '说明' + i, priority: 'medium', acceptanceCriteria: '验收' + i,
  })),
  links: [{ key: 'part0', projectId: 'music', originalProjectId: 'music', id: 'old-card', title: '新布局', cardNumber: 23, archivedAt: null }],
}
const click = async (selector: string, text = '') => {
  const button = [...document.querySelectorAll<HTMLElement>(selector)].find(b => b.textContent?.includes(text))
  expect(button, selector + ' ' + text).toBeDefined()
  button!.click()
  await flushPromises()
}
const fill = async (selector: string, text: string) => {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
  input.value = text
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}

describe('global agent intake', () => {
  it('previews features, skips already created ones, submits the selection once and leaves the draft alone', async () => {
    vi.mocked(api.previewSessionFeatures).mockResolvedValueOnce(preview)
    const { wrapper, choose } = await setup()
    await choose(0)
    await fill('.ga-composer textarea', '下一条问题')
    await click('.ga-msg-actions button', '生成功能卡')
    expect(api.previewSessionFeatures).toHaveBeenCalledWith('scoped', 'msg')
    expect(api.createSessionFeatures).not.toHaveBeenCalled()
    expect(document.querySelector('.feature-link')?.textContent).toContain('FEA-23')
    expect(document.querySelector('.feature-actions button.button-primary')?.textContent).toContain('创建 2 张')
    await click('.feature-item input')
    await click('.feature-item button', '紧凑模式')
    await fill('.feature-editor input', '列表视图')
    await fill('.feature-editor textarea', '列表模式默认收起正文')
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.createSessionFeatures>>>()
    vi.mocked(api.createSessionFeatures).mockReturnValueOnce(pending.promise)
    await click('.feature-actions .button-primary', '创建 1 张')
    await click('.feature-actions .button-primary')
    expect(api.createSessionFeatures).toHaveBeenCalledTimes(1)
    expect(api.createSessionFeatures).toHaveBeenCalledWith('scoped', 'msg', {
      projectId: 'music', revision: preview.revision,
      features: [{ ...preview.features[2], title: '列表视图', body: '列表模式默认收起正文' }],
    })
    const created = { id: 'created', projectId: 'music', columnKey: 'ready', type: 'feature' } as Card
    pending.resolve({ created: [created], links: preview.links })
    await flushPromises()
    expect(wrapper.emitted('changed')).toEqual([[created]])
    expect(document.querySelector('.feature-preview')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('.ga-composer textarea')?.value).toBe('下一条问题')
    expect(api.createCard).not.toHaveBeenCalled()
    expect(api.runRequirementSession).not.toHaveBeenCalled()
  })

  it('allows manual additions, reports validation errors and never imports on cancel', async () => {
    vi.mocked(api.previewSessionFeatures).mockResolvedValueOnce(preview)
    const { choose, wrapper } = await setup()
    await choose(1)
    await click('.ga-msg-actions button', '生成功能卡')
    expect(document.querySelectorAll('.feature-item')).toHaveLength(3)
    await click('.feature-picker-head button')
    expect(document.querySelector('.feature-actions [role="alert"]')?.textContent).toContain('标题')
    await fill('.feature-editor input', '配色')
    expect(document.querySelector('.feature-actions [role="alert"]')?.textContent).toContain('重复')
    await fill('.feature-editor input', '布局预设')
    expect(document.querySelector('.feature-actions button.button-primary')?.textContent).toContain('创建 4 张')
    await click('.feature-actions button', '取消')
    expect(api.createSessionFeatures).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('sets a destination just for one reply, independent from the conversation project', async () => {
    const old = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true })
    const save = vi.spyOn(memos, 'create').mockImplementation(async draft => ({
      ...draft, id: 'memo', version: 1, createdAt: 1, updatedAt: 1,
      legacyCardId: null, archivedAt: null, convertedCard: null, analysis: null,
    }))
    try {
      const { choose, convert } = await setup()
      const first = detail('scoped')
      vi.mocked(api.getRequirementSession).mockResolvedValueOnce({
        ...first, messages: [...first.messages, { ...first.messages[0]!, id: 'second', content: '另一条回复' }],
      })
      await choose(0)
      await click('.ga-msg-actions .reply-project button')
      await click('.app-select-option', 'Finance')
      expect([...document.querySelectorAll('.ga-msg-actions .reply-project')].map(p => p.textContent?.trim())).toEqual(['Finance', 'Music'])
      expect(document.querySelector('.ga-scope-select')?.textContent).toContain('Music')
      await convert()
      expect(api.createCard).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'finance' }))
      await click('.ga-msg-actions button', '记为备忘')
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'finance' }), expect.any(String))
      vi.mocked(api.previewSessionFeatures).mockResolvedValueOnce(preview)
      await click('.ga-msg-actions button', '生成功能卡')
      expect(document.querySelector('.feature-target')?.textContent).toContain('Finance')
      await click('.feature-actions button', '取消')
      vi.mocked(api.runRequirementSession).mockResolvedValueOnce({ session: sessions[0]!, userMessage, adapterType: 'codex', permissionMode: 'read-only', running: true })
      await click('.ga-msg-actions button', '生成审查卡')
      expect(api.runRequirementSession).toHaveBeenCalledWith('scoped', expect.objectContaining({ projectId: 'finance', reviewMessageId: 'msg' }))
    } finally {
      save.mockRestore()
      if (old) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', old)
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })

  it('resizes the composer upwards, remembers it across reopen, clamps on resize and resets without losing input', async () => {
    vi.stubGlobal('innerHeight', 900)
    const { wrapper } = await setup()
    const input = () => document.querySelector<HTMLTextAreaElement>('.ga-composer textarea')!
    const grip = () => document.querySelector<HTMLElement>('.ga-composer [role="separator"]')!
    const drag = (y: number, target: EventTarget, type: string) =>
      target.dispatchEvent(new MouseEvent(type, { button: 0, clientY: y, bubbles: true }))
    input().value = '尚未发送的内容'
    input().dispatchEvent(new Event('input'))
    const initial = parseInt(input().style.height)
    expect(grip()?.getAttribute('aria-orientation')).toBe('horizontal')
    drag(620, grip(), 'pointerdown')
    drag(470, window, 'pointermove')
    drag(470, window, 'pointerup')
    await flushPromises()
    expect(parseInt(input().style.height)).toBe(initial + 150)
    expect(input().value).toBe('尚未发送的内容')
    grip().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    await flushPromises()
    const saved = input().style.height
    expect(parseInt(saved)).toBeGreaterThan(initial + 150)
    vi.stubGlobal('innerHeight', 340)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(parseInt(input().style.height)).toBeLessThan(175)
    vi.stubGlobal('innerHeight', 900)
    wrapper.unmount()
    await setup()
    expect(input().style.height).toBe(saved)
    grip().dispatchEvent(new MouseEvent('dblclick'))
    await flushPromises()
    expect(parseInt(input().style.height)).toBe(initial)
    expect(localStorage.getItem('zephyr.global-agent-input-height')).toBeNull()
  })

  it('saves each global or project reply to memos without creating backlog cards', async () => {
    const save = vi.spyOn(memos, 'create').mockImplementation(async draft => ({
      ...draft, id: 'from-' + (draft.projectId ?? 'global'), version: 1, createdAt: 1, updatedAt: 1,
      legacyCardId: null, archivedAt: null, convertedCard: null, analysis: null,
    }))
    try {
      const { choose, wrapper } = await setup()
      for (const i of [0, 1]) {
        await choose(i)
        const button = [...document.querySelectorAll<HTMLButtonElement>('.ga-msg-actions button')].find(b => b.textContent?.includes('记为备忘'))!
        button.click()
        button.click()
        await flushPromises()
        expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
          title: '看板紧凑模式', body: '# 看板紧凑模式\n保留优先级', projectId: sessions[i]!.projectId,
        }), expect.any(String))
        expect(button.textContent).toContain('查看备忘')
        button.click()
      }
      expect(wrapper.emitted('openMemo')).toEqual([['from-music'], ['from-global']])
      expect(save).toHaveBeenCalledTimes(2)
      expect(api.createCard).not.toHaveBeenCalled()
    } finally { save.mockRestore() }
  })
  const socket = () => vi.mocked(api.sessionEventSocket).mock.results.at(-1)!.value as WebSocket
  const frame = async (data: object, target = socket()) => {
    target.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
    await flushPromises()
  }
  const userMessage = { ...detail('scoped').messages[0]!, id: 'turn-1', role: 'user' as const, content: '修改表单' }
  const live = {
    userMessage, adapterType: 'agy', startedAt: 1_000, lastUpdateAt: 2_000,
    answer: '已更新列表', reasoning: '',
    activities: [
      { action: 'read', state: 'done', file: 'src/old.ts', at: 1500 },
      { action: 'edit', state: 'running', file: 'src/new.ts', at: 2000 },
    ] as const,
  }
  const progress = () => document.querySelector('.ga-progress')?.textContent

  it('renders text, command, output and later text in sequence, preserving just the reply when converting', async () => {
    const { choose } = await setup()
    await choose(0)
    const turn = { ...live, adapterType: 'codex', answer: '先做检查。查到异常。正在修复。',
      activities: [
        { id: 'cmd-one', action: 'command', command: 'git status --short', state: 'done', output: ' M src/app.ts', exitCode: 0, at: 1100, endedAt: 1200, answerOffset: 5 },
        { id: 'cmd-two', action: 'test', command: 'pnpm test', state: 'failed', output: '<a>test failed</a>', exitCode: 1, at: 1300, endedAt: 1800, answerOffset: 10 },
      ],
    }
    await frame({ type: 'session_snapshot', running: true, turn })
    const check = () => {
      const parts = document.querySelectorAll('.ga-bubble-wrap.ga-with-tools > .ga-bubble, .ga-bubble-wrap.ga-with-tools details')
      expect([...parts].map(part => part.querySelector('code')?.textContent ?? part.textContent)).toEqual([
        '先做检查。', 'git status --short', '查到异常。', 'pnpm test', '正在修复。',
      ])
      expect(parts[1]?.querySelector('pre')?.textContent).toBe(' M src/app.ts')
      const test = parts[3]!
      expect(test.querySelector('summary time')).not.toBeNull()
      expect(test.querySelector('summary')?.textContent).toContain('退出码 1')
      expect(test.querySelector('pre')?.textContent).toBe('<a>test failed</a>')
      expect(test.querySelector('a')).toBeNull()
    }
    check()
    await frame({ type: 'session', payload: { kind: 'completed', turnId: userMessage.id,
      assistantMessage: { ...userMessage, role: 'assistant', content: turn.answer, id: 'reply-2' },
    } })
    check()
    expect(progress()).toBeUndefined()
    document.querySelector<HTMLButtonElement>('.ga-with-tools .ga-msg-actions button')!.click()
    await flushPromises()
    expect(api.createCard).toHaveBeenCalledWith(expect.objectContaining({ body: turn.answer }))
  })

  it('generates review findings for a stored answer without sending or clearing an unsent draft', async () => {
    const { choose } = await setup()
    const review = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.ga-msg-actions button')).find(e => e.textContent?.includes('生成审查卡'))!
    await choose(1)
    review().click()
    await flushPromises()
    expect(document.body.textContent).toContain('请先在对话顶部选择')
    expect(api.runRequirementSession).not.toHaveBeenCalled()
    await choose(0)
    const input = document.querySelector<HTMLTextAreaElement>('.ga-composer textarea')!
    input.value = '下一条未发消息'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    vi.mocked(api.runRequirementSession).mockResolvedValueOnce({ session: sessions[0]!, userMessage, adapterType: 'codex', permissionMode: 'read-only', running: true })
    review().click()
    await flushPromises()
    expect(api.runRequirementSession).toHaveBeenCalledWith('scoped', expect.objectContaining({
      projectId: 'music', reviewMessageId: 'msg', content: expect.stringContaining('逐项'), images: [],
    }))
    expect(api.createCard).not.toHaveBeenCalled()
    expect(input.value).toBe('下一条未发消息')
    expect(progress()).toContain('核对审计结果')
    expect(review().disabled).toBe(true)
  })

  it('keeps development review actions off the work board', async () => {
    const { choose } = await setup('work')
    await choose(0)
    expect(document.querySelector('.ga-msg-actions')?.textContent).not.toContain('生成审查卡')
    expect(document.querySelector('.ga-msg-actions')?.textContent).not.toContain('生成功能卡')
  })

  it('explains old Codex directory failures and keeps both errors and receipts out of creation actions', async () => {
    const { choose } = await setup()
    const saved = detail('scoped')
    const error = 'Not inside a trusted directory and --skip-git-repo-check was not specified.'
    vi.mocked(api.getRequirementSession).mockResolvedValueOnce({ ...saved, messages: [
      { ...saved.messages[0]!, content: error + '\n' },
      { ...saved.messages[0]!, id: 'receipt', channel: 'review_receipt', content: '这条审计回复已处理，未重复建卡。' },
    ] })
    await choose(0)
    expect(document.querySelector('.ga-past-error strong')?.textContent).toBe('上次请求未执行')
    expect(document.querySelector('.ga-past-error code')?.textContent?.trim()).toBe(error)
    expect(document.body.textContent).toContain('未重复建卡')
    expect(document.querySelector('.ga-msg-actions')).toBeNull()
  })

  it('shows genuine tool activity before any text, reports idle time and clears progress on completion', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(2_000)
    const { choose } = await setup()
    await choose(0)
    await frame({ type: 'session', payload: { kind: 'started', userMessage, adapterType: 'agy', startedAt: 1000 } })
    expect(progress()).toContain('等待首次输出')
    await frame({ type: 'session', payload: { kind: 'activity', activities: live.activities, at: 2000, turnId: 'turn-1' } })
    expect(progress()).toContain('正在编辑')
    expect(progress()).toContain('new.ts')
    document.querySelector<HTMLButtonElement>('.ga-progress button')!.click()
    await flushPromises()
    expect(progress()).toContain('src/old.ts')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(progress()).toContain('距上次更新 30 秒')
    await frame({ type: 'session', payload: { kind: 'delta', text: '新的文字', at: 32_000, channel: 'answer' } })
    expect(progress()).not.toContain('距上次更新')
    expect(document.body.textContent).toContain('新的文字')
    await frame({ type: 'session', payload: { kind: 'completed', assistantMessage: { ...userMessage, id: 'assistant', role: 'assistant', content: '执行结束' } } })
    expect(progress()).toBeUndefined()
    expect(document.body.textContent).toContain('执行结束')
    expect(document.body.textContent).not.toContain('新的文字')
  })

  it('replaces partial output from a reconnect snapshot without duplicates or cross-session updates', async () => {
    const { choose } = await setup()
    vi.mocked(api.getRequirementSession).mockResolvedValueOnce({ ...detail('scoped'), running: true, turn: live })
    await choose(0)
    const first = socket()
    expect(progress()).toContain('new.ts')
    await frame({ type: 'session_snapshot', running: true, turn: { ...live, answer: live.answer + '，继续验证' } })
    expect(document.body.textContent?.split('已更新列表')).toHaveLength(2)
    expect(document.body.textContent?.split('修改表单')).toHaveLength(2)
    expect(document.body.textContent).toContain('继续验证')
    await frame({ type: 'session', payload: { kind: 'stopped', turnId: 'previous' } })
    expect(progress()).toContain('new.ts')
    first.dispatchEvent(new Event('close'))
    await flushPromises()
    expect(progress()).toContain('正在重连')
    await choose(1)
    await frame({ type: 'session_snapshot', running: true, turn: live }, first)
    expect(progress()).toBeUndefined()
    expect(document.body.textContent).not.toContain('已更新列表')
  })

  it('does not restart a finished turn when the send response arrives during history recovery', async () => {
    const { choose } = await setup()
    await choose(0)
    const post = Promise.withResolvers<Awaited<ReturnType<typeof api.runRequirementSession>>>()
    const fetch = Promise.withResolvers<Awaited<ReturnType<typeof api.getRequirementSession>>>()
    vi.mocked(api.runRequirementSession).mockReturnValueOnce(post.promise)
    vi.mocked(api.getRequirementSession).mockReturnValueOnce(fetch.promise)
    const input = document.querySelector<HTMLTextAreaElement>('.ga-composer textarea')!
    input.value = userMessage.content
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[aria-label="发送"]')!.click()
    await flushPromises()
    await frame({ type: 'session_snapshot', running: false, lastMessageId: 'done' })
    post.resolve({ session: sessions[0]!, userMessage, adapterType: 'agy', permissionMode: 'auto', running: true })
    await flushPromises()
    expect(progress()).toBeUndefined()
    fetch.resolve({ ...detail('scoped'), messages: [userMessage, { ...userMessage, id: 'done', role: 'assistant', content: '已完成检查' }] })
    await flushPromises()
    expect(document.body.textContent).toContain('已完成检查')
    expect(progress()).toBeUndefined()
  })

  it('fetches the saved reply when completion was missed and never adds it twice', async () => {
    const { choose } = await setup()
    await choose(0)
    await frame({ type: 'session_snapshot', running: true, turn: live })
    const reply = { ...userMessage, id: 'done', role: 'assistant' as const, content: '所有检查通过' }
    vi.mocked(api.getRequirementSession).mockResolvedValueOnce({ ...detail('scoped'), messages: [userMessage, reply] })
    await frame({ type: 'session_snapshot', running: false, lastMessageId: reply.id })
    await frame({ type: 'session_snapshot', running: false, lastMessageId: reply.id })
    expect(api.getRequirementSession).toHaveBeenCalledTimes(2)
    expect(document.body.textContent?.split('所有检查通过')).toHaveLength(2)
    expect(progress()).toBeUndefined()
  })

  it('pastes into a new global chat without a project, uploads only on Send and restores image previews', async () => {
    const originalName = '截图.png'
    const uploaded = { filename: 'one.png', originalName }
    const message = { ...detail('global').messages[0]!, role: 'user' as const, content: '截图', images: [{ ...uploaded, projectId: null }] }
    vi.mocked(api.uploadSessionImage).mockResolvedValueOnce(uploaded)
    vi.mocked(api.runRequirementSession).mockResolvedValueOnce({
      userMessage: message, session: sessions[1]!, adapterType: 'codex', running: true, permissionMode: 'read-only',
    })
    const release = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL: release })
    const { choose } = await setup()
    const textarea = document.querySelector<HTMLTextAreaElement>('.ga-input-card textarea')!
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    const file = new File(['data'], originalName, { type: 'image/png' })
    Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', type: file.type, getAsFile: () => file }] } })
    textarea.dispatchEvent(paste)
    await flushPromises()
    expect(paste.defaultPrevented).toBe(true)
    expect(document.querySelector('.ga-image-chip')?.textContent).toContain(originalName)
    expect(api.createRequirementSession).not.toHaveBeenCalled()
    expect(api.uploadSessionImage).not.toHaveBeenCalled()
    document.querySelector<HTMLButtonElement>('[aria-label="发送"]')!.click()
    await vi.waitFor(() => expect(api.runRequirementSession).toHaveBeenCalledWith('global', expect.objectContaining({
      content: '', images: [uploaded], projectId: null,
    })))
    expect(api.uploadSessionImage).toHaveBeenCalledWith('global', expect.objectContaining({ filename: originalName, dataBase64: 'ZGF0YQ==' }))
    expect(api.uploadAttachment).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith('blob:test')
    expect(document.querySelector('.ga-error')).toBeNull()
    expect(document.querySelector('.ga-bubble-images img')?.getAttribute('src')).toBe('/api/v1/requirement-sessions/global/attachments/one.png')
    vi.mocked(api.getRequirementSession).mockResolvedValueOnce({ ...detail('global'), messages: [message] })
    await choose(0)
    expect(document.querySelector('.ga-bubble-images img')?.getAttribute('alt')).toBe(originalName)
  })

  it('adds history on the left at desktop width and overlays history on small screens', async () => {
    vi.stubGlobal('innerWidth', 1920)
    await setup()
    const shell = document.querySelector<HTMLElement>('.global-agent-shell')!
    const toggle = document.querySelector<HTMLButtonElement>('button[aria-label="历史会话"]')!
    const side = parseInt(shell.style.getPropertyValue('--history-width'))
    const opened = parseInt(shell.style.width)
    toggle.click()
    await flushPromises()
    expect(parseInt(shell.style.width)).toBe(opened - side)
    expect(opened - side).toBeGreaterThan(920)
    vi.stubGlobal('innerWidth', 760)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    const small = shell.style.width
    toggle.click()
    await flushPromises()
    expect(shell.style.width).toBe(small)
    expect(shell.querySelector('.ga-sidebar-backdrop')).not.toBeNull()
  })

  it('uses only the current explicit session scope when converting a reply', async () => {
    const { choose, convert } = await setup()
    await choose(0)
    await convert()
    expect(api.createCard).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'music' }))
    await choose(1)
    expect(document.querySelector('.ga-msg-actions')?.textContent).toContain('未分配')
    await convert()
    expect(api.createCard).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'requirement',
        projectId: null,
        mode: 'development',
        columnKey: 'backlog',
        title: '看板紧凑模式',
      }),
    )
    await choose(0)
    document.querySelector<HTMLButtonElement>('.ga-new-btn')!.click()
    await flushPromises()
    expect(document.querySelector('.ga-scope-select')?.textContent).toContain('全局')
    expect(document.querySelector('.ga-msg-actions')).toBeNull()
  })

  it('can save a work goal without any project', async () => {
    const { choose, convert } = await setup('work', [])
    await choose(1)
    expect(document.querySelector('.ga-msg-actions button')?.textContent).toContain('形成工作目标')
    await convert()
    expect(api.createCard).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'work',
        type: 'requirement',
        projectId: null,
        body: '# 看板紧凑模式\n保留优先级',
      }),
    )
  })

  it('clears conversion buttons while switching and ignores a late project response', async () => {
    const { choose, convert } = await setup()
    await choose(0)
    const fetch = Promise.withResolvers<Awaited<ReturnType<typeof api.getRequirementSession>>>()
    vi.mocked(api.getRequirementSession).mockReturnValueOnce(fetch.promise)
    await choose(0)
    expect(document.querySelector('.ga-msg-actions')).toBeNull()
    await choose(1)
    fetch.resolve(detail('scoped'))
    await flushPromises()
    await convert()
    expect(api.createCard).toHaveBeenCalledWith(expect.objectContaining({ projectId: null }))
  })
})
