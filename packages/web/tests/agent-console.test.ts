import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import MarkdownRender from 'markstream-vue'
import type { Card, Project } from '@zephyr-kanban/core'
import { invalidateRuntime } from '../src/runtime-cache.ts'
import { memos } from '../src/api/memos.ts'
import type { RuntimeInfo } from '../src/api/client.ts'
import AgentConsolePanel from '../src/components/AgentConsolePanel.vue'

const project: Project = {
  id: 'project-1',
  name: 'Atlas',
  path: '/workspace/atlas',
  knowledgeDirectory: '/workspace/atlas/.zephyr/knowledge',
  status: 'active',
  revision: 0,
  devBranch: null,
  createdAt: 1,
  updatedAt: 1,
}

const requirementCard: Card = {
  id: 'card-1',
  projectId: project.id,
  type: 'requirement',
  title: '需求讨论（未整理）',
  body: '回复两个字：收到',
  acceptanceCriteria: '',
  columnKey: 'backlog',
  position: 1024,
  sessionId: null,
  sessionAdapterType: null,
  contextSnapshot: null,
  reviewKind: null,
  sourceCardId: null,
  parentCardId: null,
  priority: 'medium',
  tags: [],
  cardNumber: 9,
  memoAnalysis: null,
  memoFormat: null,
  dueAt: null,
  archivedAt: null,
  gitBranch: null,
  worktreePath: null,
  reviewBatchId: null,
  versionCardId: null,
  createdAt: 1,
  updatedAt: 1,
}

const runtimeInfo: RuntimeInfo = {
  defaultAdapter: 'codex',
  adapters: [
    { type: 'codex', permissionModes: ['read-only', 'workspace-write'], defaultPermissionMode: 'workspace-write', silentModes: { review: 'read-only', write: 'workspace-write' }, available: true, version: '0.144.1' },
    { type: 'command-code', permissionModes: ['default', 'auto-accept'], defaultPermissionMode: 'auto-accept', silentModes: { review: 'default', write: 'auto-accept' }, available: true, version: '1.58.0' },
  ],
}

const harness = vi.hoisted(() => {
  class FakeSocket {
    handlers = new Map<string, Array<(event: unknown) => void>>()
    addEventListener(type: string, handler: (event: unknown) => void): void {
      const list = this.handlers.get(type) ?? []
      list.push(handler)
      this.handlers.set(type, list)
    }
    close(): void { this.handlers.clear() }
    frame(payload: Record<string, unknown>): void {
      for (const handler of this.handlers.get('message') ?? []) handler({ data: JSON.stringify(payload) })
    }
    stdout(cardId: string, text: string): void {
      this.frame({ type: 'agent', cardId, payload: { type: 'stdout', text } })
    }
  }
  return {
    FakeSocket,
    sockets: [] as InstanceType<typeof FakeSocket>[],
    calls: {
      createCard: [] as Record<string, unknown>[],
      continueCard: [] as Array<{ id: string; input: Record<string, unknown> }>,
      rendered: [] as string[],
    },
    /** 需求会话历史：从卡片打开时 load() 会把它映射成流里的行。 */
    historyMessages: [] as Array<{ role: string; content: string }>,
    checkMemory: vi.fn(async (_type: string) => {}),
    runtimeGate: Promise.withResolvers<RuntimeInfo>(),
  }
})

vi.mock('../src/api/client.ts', () => ({
  api: {
    runtime: () => harness.runtimeGate.promise,
    checkAssistantMemory: harness.checkMemory,
    projectExecutions: async () => [],
    createRequirementSession: async () => ({ id: 'session-1' }),
    requirementSession: async () => ({ session: { id: 'session-1' }, messages: harness.historyMessages }),
    renderMarkdown: async (text: string) => {
      harness.calls.rendered.push(text)
      return `<p class="rendered">${text}</p>`
    },
    createCard: async (input: Record<string, unknown>) => {
      harness.calls.createCard.push(input)
      return requirementCard
    },
    continueCard: async (id: string, input: Record<string, unknown>) => {
      harness.calls.continueCard.push({ id, input })
      return {}
    },
    addComment: async () => undefined,
    addRequirementMessage: async () => ({ id: 'message-1' }),
    updateRequirementMessage: async () => undefined,
    eventSocket: () => {
      const socket = new harness.FakeSocket()
      harness.sockets.push(socket)
      return socket
    },
  },
}))

const flush = async (): Promise<void> => {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountPanel(overrides: { initialCardId?: string } = {}) {
  return mount(AgentConsolePanel, {
    attachTo: document.body,
    props: {
      projects: [project],
      initialProjectId: project.id,
      cards: [requirementCard],
      windowIndex: 0,
      layer: 301,
      initialAdapterType: 'command-code',
      initialPermissionMode: 'auto-accept',
      ...overrides,
      tileRight: 24,
      tileWidth: 500,
      tileHeight: 560,
    },
  })
}

/** 等渲染器把内容落地：库按批渲染（renderBatchDelay），DOM 会比 content 晚一帧到几帧。 */
async function settleRenderer(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 400))
  await flush()
}

/** 流里的渲染器实例（按 DOM 顺序）：只有助手行走流式 Markdown，用户行是纯文本。 */
function renderers(wrapper: ReturnType<typeof mountPanel>) {
  return wrapper.findAllComponents(MarkdownRender)
}

async function typeAndSend(text: string): Promise<void> {
  const textarea = document.body.querySelector<HTMLTextAreaElement>('.agent-panel .agent-input-box textarea')
  expect(textarea).not.toBeNull()
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea, text)
  textarea?.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  const send = document.body.querySelector<HTMLButtonElement>('.agent-panel .agent-send')
  expect(send?.disabled).toBe(false)
  send?.click()
}

async function switchSession(label: string): Promise<void> {
  document.body.querySelector<HTMLButtonElement>('.agent-panel [aria-label="会话"]')?.click()
  await nextTick()
  const option = [...document.body.querySelectorAll<HTMLButtonElement>('.app-select-option')]
    .find(item => (item.textContent ?? '').includes(label))
  expect(option).toBeDefined()
  option?.click()
  await nextTick()
}

describe('AgentConsolePanel', () => {
  beforeEach(() => {
    invalidateRuntime()
    harness.runtimeGate = Promise.withResolvers<RuntimeInfo>()
    // jsdom 没有实现 scrollIntoView，而 AppSelect 打开下拉时会调用它。
    Element.prototype.scrollIntoView = () => undefined
    harness.sockets.length = 0
    harness.calls.createCard.length = 0
    harness.calls.continueCard.length = 0
    harness.calls.rendered.length = 0
    harness.historyMessages.length = 0
    localStorage.clear()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('内存不够时保留输入，重试后才创建需求讨论卡', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    harness.checkMemory.mockRejectedValueOnce(new Error('内存不足，暂未启动助手'))
    await typeAndSend('项目需求')
    await flush()
    expect(document.body.textContent).toContain('内存不足')
    expect(document.body.querySelector<HTMLTextAreaElement>('.agent-input-box textarea')?.value).toBe('项目需求')
    expect(harness.calls.createCard).toHaveLength(0)
    expect(harness.calls.continueCard).toHaveLength(0)
    await typeAndSend('项目需求')
    await flush()
    expect(harness.calls.createCard).toHaveLength(1)
    expect(harness.calls.continueCard).toHaveLength(1)
    wrapper.unmount()
  })

  it('项目归档后关闭原窗口，不把会话转到项目列表第一项', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await wrapper.setProps({ projects: [{ ...project, id: 'other' }, { ...project, status: 'archived' }] })
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('projectChange')).toBeUndefined()
    wrapper.unmount()
  })

  it('记下项目会话后仍可继续输入，并可跳转独立备忘', async () => {
    const save = vi.spyOn(memos, 'create').mockImplementation(async draft => ({
      ...draft, id: 'memo-id', version: 1, createdAt: 1, updatedAt: 1,
      legacyCardId: null, archivedAt: null, convertedCard: null, analysis: null,
    }))
    harness.historyMessages.push({ role: 'user', content: '记录要点' }, { role: 'assistant', content: '明早核对' })
    const wrapper = mountPanel({ initialCardId: requirementCard.id })
    try {
      harness.runtimeGate.resolve(runtimeInfo)
      await flush()
      const textarea = document.querySelector<HTMLTextAreaElement>('.agent-panel .agent-input-box textarea')!
      textarea.value = '保留草稿'
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      const button = document.querySelector<HTMLButtonElement>('[title="将对话记为备忘"]')!
      button.click()
      await flush()
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: '记录要点', projectId: project.id, body: '记录要点\n\n明早核对' }), expect.any(String))
      expect(textarea.value).toBe('保留草稿')
      expect(harness.calls.createCard).toHaveLength(0)
      expect(button.textContent).toContain('查看备忘')
      button.click()
      expect(wrapper.emitted('openMemo')).toEqual([['memo-id']])
      expect(save).toHaveBeenCalledTimes(1)
    } finally { wrapper.unmount(); save.mockRestore() }
  })

  it('首屏初始化没落地就发指令：等初始化完成再用所选 adapter 启动，会话绑定不被覆盖', async () => {
    const wrapper = mountPanel()
    await flush()
    await typeAndSend('回复两个字：收到')
    await flush()
    // runtime 还没回来，面板还不知道 adapter / 权限：不能带着空配置启动。
    expect(harness.calls.createCard).toHaveLength(0)

    harness.runtimeGate.resolve(runtimeInfo)
    await flush()

    expect(harness.calls.createCard).toHaveLength(1)
    expect(harness.calls.continueCard).toHaveLength(1)
    // 用用户选的 Command Code 启动，而不是回落成服务端默认的 codex。
    expect(harness.calls.continueCard[0]?.input.adapterType).toBe('command-code')
    // 绑定留在刚建的需求卡上（旧实现会被随后落地的 load() 覆盖回「新需求会话」）。
    expect(document.body.querySelector('.agent-heading strong')?.textContent).toBe('需求讨论（未整理）')
    expect(document.body.querySelector('[aria-label="会话"]')?.textContent).toContain('需求讨论（未整理）')
    wrapper.unmount()
  })

  it('本轮输出不减淡，别的卡片的历史才减淡', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await typeAndSend('回复两个字：收到')
    await flush()

    const socket = harness.sockets.at(-1)
    expect(socket).toBeDefined()
    socket?.stdout('card-1', '收到')
    await flush()
    socket?.stdout('card-other', '别的卡片的历史输出')
    await flush()
    // 切回「新任务会话」：此时没有任何卡片处于选中态，本轮输出仍然不能被减淡。
    await switchSession('新任务会话')

    const messages = [...document.body.querySelectorAll<HTMLElement>('.agent-message')]
    const dimmed = messages.filter(message => message.classList.contains('dimmed'))
    expect(dimmed).toHaveLength(1)
    expect(dimmed[0]?.textContent).toContain('别的卡片的历史输出')
    const live = messages.find(message => message.dataset.role === 'assistant' && message.textContent?.includes('收到'))
    expect(live?.classList.contains('dimmed')).toBe(false)
    wrapper.unmount()
  })

  it('运行中在流内显示运行标记（正在启动 → 正在执行），运行时不显示空态', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    expect(document.body.querySelector('.agent-stream-empty')).not.toBeNull()

    await typeAndSend('回复两个字：收到')
    await flush()
    expect(document.body.querySelector('.agent-running')?.textContent).toContain('正在启动')
    expect(document.body.querySelector('.agent-stream-empty')).toBeNull()

    harness.sockets.at(-1)?.stdout('card-1', '收到')
    await flush()
    const running = document.body.querySelector('.agent-running')
    expect(running?.textContent).toContain('正在执行')
    expect(running?.classList.contains('dimmed')).toBe(false)
    wrapper.unmount()
  })

  it('从需求卡打开：会话历史也走流式渲染器，用户行仍是纯文本', async () => {
    const card = { ...requirementCard, tags: ['rs:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] }
    harness.historyMessages.push({ role: 'user', content: '给我一段代码' }, { role: 'assistant', content: '## 标题\n\n正文\n\n```ts\nconst a = 1\n```' })
    const wrapper = mountPanel({ initialCardId: card.id })
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await settleRenderer()

    const bubbles = [...document.body.querySelectorAll<HTMLElement>('.agent-panel .agent-message .chat-bubble')]
    expect(bubbles).toHaveLength(2)
    // 用户行是用户自己的指令：纯文本，不进渲染器。
    expect(bubbles[0]?.querySelector('.markstream-vue')).toBeNull()
    expect(bubbles[0]?.querySelector('p')?.textContent).toContain('给我一段代码')
    // 助手行走流式渲染器，而且真的解析成了 DOM（标题 / 代码块），不是纯文本。
    expect(document.body.querySelectorAll('.agent-panel .chat-bubble .markstream-vue.markdown-renderer')).toHaveLength(1)
    expect(bubbles[1]?.querySelector('h2.heading-2')?.textContent).toContain('标题')
    expect(bubbles[1]?.querySelector('pre.language-ts code')?.textContent).toContain('const a = 1')
    // 服务端渲染端点已经和面板无关：一条渲染请求都不该发。
    expect(harness.calls.rendered).toEqual([])
    wrapper.unmount()
  })

  it('流式行只挂一个渲染器：content 是不断变长的那一个字符串，DOM 节点原地更新', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await typeAndSend('回复两个字：收到')
    await flush()

    const socket = harness.sockets.at(-1)
    socket?.stdout('card-1', '## 一')
    await settleRenderer()

    const first = renderers(wrapper)
    expect(first).toHaveLength(1)
    expect(first[0]?.props('content')).toBe('## 一')
    // 本轮在跑：这一行还没定稿，库必须按流式语义解析。
    expect(first[0]?.props('final')).toBe(false)
    const rendererElement = document.body.querySelector('.agent-panel .markdown-renderer')
    const bubble = document.body.querySelector<HTMLElement>('.agent-panel .agent-message[data-role="assistant"] .chat-bubble')
    expect(rendererElement).not.toBeNull()
    const firstText = bubble?.textContent ?? ''

    socket?.stdout('card-1', '级标题')
    await settleRenderer()

    const second = renderers(wrapper)
    // 每个 chunk 不是新起一行、也不是新起一个渲染器，而是同一个实例换 content。
    expect(second).toHaveLength(1)
    expect(second[0]?.vm).toBe(first[0]?.vm)
    expect(second[0]?.props('content')).toBe('## 一级标题')
    expect(second[0]?.props('final')).toBe(false)
    // DOM 节点原地更新（没有整块重建），已渲染的文字只会往后长、不会回退成半截状态。
    expect(document.body.querySelector('.agent-panel .markdown-renderer')).toBe(rendererElement)
    expect(bubble?.textContent?.startsWith(firstText)).toBe(true)
    expect(bubble?.querySelector('h1, h2, h3, h4, h5, h6')).not.toBeNull()
    // 渲染器只挂在助手行上：用户指令行仍是纯文本。
    const rows = [...document.body.querySelectorAll<HTMLElement>('.agent-panel .agent-message')]
    expect(rows.filter(row => row.dataset.role === 'user').every(row => row.querySelector('.markstream-vue') === null)).toBe(true)
    wrapper.unmount()
  })

  it('思考帧折叠进「思考」区块：流上自动展开，正文接上后自动收起且不渗进气泡', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await typeAndSend('回复两个字：收到')
    await flush()

    const socket = harness.sockets.at(-1)
    const reasoning = (text: string) => socket?.frame({ type: 'agent', cardId: 'card-1', payload: { type: 'stdout', text, stream: 'reasoning' } })
    const thoughtRows = () => [...document.body.querySelectorAll<HTMLElement>('.agent-panel .agent-message[data-channel="reasoning"]')]

    reasoning('我来看看这个仓库')
    reasoning('，然后给出结论。')
    await settleRenderer()

    // 多帧思考合并成一行，不是每帧一块。
    expect(thoughtRows()).toHaveLength(1)
    const liveToggle = thoughtRows()[0]?.querySelector<HTMLButtonElement>('.agent-thought-toggle')
    // 思考还在流上（它是最后一行）：自动展开。
    expect(liveToggle?.getAttribute('aria-expanded')).toBe('true')
    expect(liveToggle?.textContent).toContain('正在思考')
    const liveRenderers = renderers(wrapper)
    expect(liveRenderers).toHaveLength(1)
    expect(liveRenderers[0]?.props('content')).toBe('我来看看这个仓库，然后给出结论。')

    socket?.stdout('card-1', '收到。')
    await settleRenderer()

    // 正文接上后思考不再占「流内最后一行」，自动收起成「思考过程」。
    const rows = [...document.body.querySelectorAll<HTMLElement>('.agent-panel .agent-message')]
    expect(rows.filter(row => row.dataset.channel === 'reasoning')).toHaveLength(1)
    const settledToggle = thoughtRows()[0]?.querySelector<HTMLButtonElement>('.agent-thought-toggle')
    expect(settledToggle?.getAttribute('aria-expanded')).toBe('false')
    expect(settledToggle?.textContent).toContain('思考过程')
    // 正文独立成泡，且思考内容不会渗进去。
    const answer = rows.find(row => row.dataset.role === 'assistant' && row.dataset.channel === 'answer')
    expect(answer?.querySelector('.chat-bubble')?.textContent).toContain('收到。')
    expect(answer?.textContent).not.toContain('我来看看这个仓库')
    wrapper.unmount()
  })

  it('本轮结束（执行记录回流）后流式行定稿：:final 翻真，mode 不变', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await typeAndSend('回复两个字：收到')
    await flush()

    const socket = harness.sockets.at(-1)
    socket?.stdout('card-1', '```ts\nconst a = 1')
    await settleRenderer()
    const live = renderers(wrapper)
    expect(live).toHaveLength(1)
    expect(live[0]?.props('final')).toBe(false)
    const mode = live[0]?.props('mode')

    // 执行记录回流：本轮结束。liveCardId 是新建的需求卡 card-1。
    socket?.frame({
      type: 'execution',
      payload: { id: 'exec-1', cardId: 'card-1', status: 'completed', adapterType: 'command-code', permissionMode: 'auto-accept', startedAt: 1, finishedAt: 2, inputTokens: 1, outputTokens: 1 },
    })
    await settleRenderer()

    const settled = renderers(wrapper)
    expect(settled).toHaveLength(1)
    // 定稿：库会用最终语义重新解析（未闭合的围栏不再卡在 loading）。
    expect(settled[0]?.props('final')).toBe(true)
    // mode 不跟着 final 变（库要求：只切 pacing 类 props，不切布局模式）。
    expect(settled[0]?.props('mode')).toBe(mode)
    wrapper.unmount()
  })

  it('记忆写入协议照旧折叠成芯片，不进入渲染内容', async () => {
    const wrapper = mountPanel()
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await typeAndSend('写一条记忆')
    await flush()

    harness.sockets.at(-1)?.stdout('card-1', '已记录。\n<<<MEMORY_WRITE>>>{"target_file":"docs/a.md"}<<<END_MEMORY_WRITE>>>')
    await settleRenderer()

    const rendered = renderers(wrapper)
    expect(rendered).toHaveLength(1)
    expect(rendered[0]?.props('content')).toBe('已记录。')
    expect(document.body.querySelector('.memory-chips')?.textContent).toContain('docs/a.md')
    wrapper.unmount()
  })

  it('草稿恢复后新建的行不和历史行撞 id（Vue key 都按 id 定位）', async () => {
    const card = { ...requirementCard, tags: ['rs:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] }
    localStorage.setItem(`zephyr.requirement-session.${project.id}`, JSON.stringify({
      lines: [
        { id: 1, cardId: null, stream: 'user', text: '第一轮' },
        { id: 2, cardId: null, stream: 'assistant', text: '第二轮' },
      ],
      updatedAt: 1,
    }))
    harness.runtimeGate.resolve(runtimeInfo)
    const wrapper = mountPanel({ initialCardId: card.id })
    harness.runtimeGate.resolve(runtimeInfo)
    await flush()
    await settleRenderer()

    await typeAndSend('第三轮')
    await flush()

    const persisted = JSON.parse(localStorage.getItem(`zephyr.requirement-session.${project.id}`) ?? '{"lines":[]}') as { lines: Array<{ id: number }> }
    const ids = persisted.lines.map(line => line.id)
    // 2 条草稿 + 用户指令 + 排队系统行；旧实现里 lineId 不跟着草稿走，会撞成 [1,2,1,2]。
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(ids.length)
    expect(renderers(wrapper)).toHaveLength(1)
    wrapper.unmount()
  })
})

