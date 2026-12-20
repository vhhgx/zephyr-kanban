import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Card } from '@zephyr-kanban/core'
import { canRecheck } from '../src/components/board/presentation.ts'
import CardItem from '../src/components/board/CardItem.vue'

const card: Card = {
  id: 'card-123456',
  projectId: 'project-1',
  type: 'bug',
  title: '修复数据库连接',
  body: '移除默认密码。',
  acceptanceCriteria: '启动时缺少配置必须失败。',
  columnKey: 'ready',
  position: 1024,
  sessionId: null,
  sessionAdapterType: null,
  contextSnapshot: null,
  reviewKind: null,
  sourceCardId: null,
  parentCardId: null,
  priority: 'high',
  tags: ["缺陷卡"],
  cardNumber: 7,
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

afterEach(() => {
  document.body.innerHTML = ''
})

it('renders a compact task without a summary while retaining its priority, progress and detail action', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const task: Card = {
    ...card, type: 'task', columnKey: 'dev', mode: 'work', tags: ['活动方案'],
    taskProgress: { total: 7, completed: 3, testing: 0, percent: 43 },
  }
  const wrapper = mount(CardItem, {
    props: { card: task, pending: false, projectName: '运营', compact: true, moveTargets: [] },
  })
  expect(wrapper.get('h3').text()).toBe(task.title)
  expect(wrapper.get('.priority-chip').text()).toContain('高')
  expect(wrapper.get('.compact-progress').text()).toBe('3/7')
  expect(wrapper.find('.card-summary').exists()).toBe(false)
  expect(wrapper.find('.card-footer').exists()).toBe(false)
  expect(wrapper.find('.card-labels').exists()).toBe(false)
  await wrapper.get('.card-open').trigger('click')
  expect(wrapper.emitted('open')?.[0]?.[0]).toEqual(task)
  await wrapper.setProps({ compact: false })
  expect(wrapper.get('.card-summary').text()).toContain(task.body)
  expect(wrapper.find('.compact-progress').exists()).toBe(false)
  wrapper.unmount()
})

describe('CardItem context menu', () => {
  it('opens the full context menu for a non-project card', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const wrapper = mount(CardItem, {
      attachTo: document.body,
      props: {
        card,
        pending: false,
        projectName: 'workspace',
        moveTargets: [{ key: 'dev', name: '开发中' }],
      },
    })

    await wrapper.get('.board-card').trigger('contextmenu', { clientX: 120, clientY: 160 })

    const menu = document.body.querySelector('.card-context-menu')
    expect(menu?.textContent).toContain('打开卡片详情')
    expect(menu?.textContent).toContain('用 Agent 打开')
    expect(menu?.textContent).toContain('在项目终端中打开')
    expect(menu?.textContent).toContain('开发中')
    expect(menu?.textContent).toContain('归档卡片')
    wrapper.unmount()
  })

  it('offers a one-issue recheck only for a review finding and disables it while work is running', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const source: Card = { ...card, type: 'project', id: 'projectCard' }
    const bug = { ...card, sourceCardId: source.id }
    expect(canRecheck(card, [source])).toBe(false)
    expect(canRecheck({ ...bug, columnKey: 'dev' }, [source])).toBe(true)
    expect(canRecheck({ ...bug, columnKey: 'test' }, [source])).toBe(false)
    expect(canRecheck(bug, [{ ...source, projectId: 'another' }])).toBe(false)
    const wrapper = mount(CardItem, {
      attachTo: document.body,
      props: { card: bug, pending: false, canRecheck: canRecheck(bug, [source]), projectName: 'workspace', moveTargets: [] },
    })
    await wrapper.get('.board-card').trigger('contextmenu', { clientX: 120, clientY: 160 })
    const button = () => [...document.body.querySelectorAll<HTMLButtonElement>('.card-context-menu button')]
      .find(item => item.textContent?.includes('再次审查此问题'))!
    await wrapper.setProps({ analyzing: 'recheck' })
    expect(button().disabled).toBe(true)
    await wrapper.setProps({ analyzing: undefined })
    button().click()
    expect(wrapper.emitted('recheck')?.[0]?.[0]).toEqual(bug)
    wrapper.unmount()
  })

  it('does not expose development actions for unassigned intake or work Todos', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    for (const target of [{ ...card, projectId: null }, { ...card, mode: 'work' as const, type: 'task' as const }]) {
      const wrapper = mount(CardItem, {
        attachTo: document.body,
        props: { card: target, pending: false, projectName: '未分配', moveTargets: [] },
      })
      await wrapper.get('.board-card').trigger('contextmenu', { clientX: 120, clientY: 160 })
      const menu = document.body.querySelector('.card-context-menu')
      expect(menu?.textContent).toContain('打开卡片详情')
      expect(menu?.textContent).not.toMatch(/工作树|协同、拆分|项目终端|用 Agent 打开/)
      wrapper.unmount()
    }
  })

  it('opens the context menu on long-press instead of a more button', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.useFakeTimers()
    const wrapper = mount(CardItem, {
      attachTo: document.body,
      props: {
        card,
        pending: false,
        projectName: 'workspace',
        moveTargets: [{ key: 'dev', name: '开发中' }],
      },
    })

    expect(wrapper.find('.card-more').exists()).toBe(false)
    // jsdom 没有 PointerEvent；用原生 Event 补齐属性模拟触摸长按。
    const cardElement = wrapper.get('.board-card').element
    const down = new Event('pointerdown', { bubbles: true })
    Object.defineProperties(down, {
      button: { value: 0 },
      pointerType: { value: 'touch' },
      clientX: { value: 60 },
      clientY: { value: 60 },
    })
    cardElement.dispatchEvent(down)
    await vi.advanceTimersByTimeAsync(600)
    expect(document.body.querySelector('.card-context-menu')?.textContent).toContain('移动到')
    cardElement.dispatchEvent(new Event('pointerup', { bubbles: true }))
    // 收起菜单，避免 afterEach 清空 body 后 Teleport 内容打补丁报错。
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    vi.useRealTimers()
    wrapper.unmount()
  })

  it('exposes project actions through the context menu for project cards', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const projectCard: Card = { ...card, type: 'project' }
    const wrapper = mount(CardItem, {
      attachTo: document.body,
      props: {
        card: projectCard,
        pending: false,
        projectName: 'workspace',
        projectStatus: 'active',
        moveTargets: [],
      },
    })

    await wrapper.get('.board-card').trigger('contextmenu', { clientX: 120, clientY: 160 })

    const menu = document.body.querySelector('.card-context-menu')
    expect(menu?.textContent).toContain('AI 审查项目')
    expect(menu?.textContent).toContain('Git 管理')
    expect(menu?.textContent).toContain('项目设置')
    expect(menu?.textContent).toContain('仓库与模块')
    expect(menu?.textContent).not.toContain('默认项目')
    expect(menu?.textContent).not.toContain('操作项目')
    expect(menu?.textContent).toContain('暂停项目')
    expect(menu?.textContent).toContain('归档项目')
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    await wrapper.get('.preview-trigger').trigger('click')
    expect(wrapper.emitted('preview')?.[0]?.[1]).toBe(true)
    await wrapper.get('.card-open').trigger('pointerdown')
    await wrapper.get('.card-open').trigger('click')
    expect(wrapper.emitted('preview')?.[1]?.[1]).toBe(true)
    expect(wrapper.emitted('open')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('CardItem activity badges', () => {
  const mountWithActivity = (activity: { running: boolean; queued: boolean; queuePosition: number | null; failed: boolean }) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    return mount(CardItem, {
      attachTo: document.body,
      props: {
        card,
        pending: false,
        projectName: 'workspace',
        moveTargets: [],
        activity,
      },
    })
  }

  it('shows a spinning running badge while the agent executes', () => {
    const wrapper = mountWithActivity({ running: true, queued: false, queuePosition: null, failed: false })
    expect(wrapper.get('.activity-running').text()).toContain('执行中')
    expect(wrapper.find('.activity-queued').exists()).toBe(false)
    expect(wrapper.find('.activity-failed').exists()).toBe(false)
  })

  it('shows a queued badge while waiting in the project queue', () => {
    const wrapper = mountWithActivity({ running: false, queued: true, queuePosition: 1, failed: false })
    expect(wrapper.get('.activity-queued').text()).toContain('排队')
    expect(wrapper.find('.activity-running').exists()).toBe(false)
  })

  it('shows a failed badge only when nothing is running or queued', () => {
    const wrapper = mountWithActivity({ running: false, queued: false, queuePosition: null, failed: true })
    expect(wrapper.get('.activity-failed').text()).toContain('失败')

    const busy = mountWithActivity({ running: true, queued: false, queuePosition: null, failed: true })
    expect(busy.find('.activity-failed').exists()).toBe(false)
  })
})

describe('CardItem version badge', () => {
  const mountWithVersion = (columnKey: Card['columnKey']) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    return mount(CardItem, {
      attachTo: document.body,
      props: {
        card: { ...card, columnKey, versionCardId: 'card-ver-0001' },
        pending: false,
        projectName: 'workspace',
        moveTargets: [],
        versionTitle: '1.6.0',
      },
    })
  }

  it('labels a release-column card with its owning version', () => {
    const wrapper = mountWithVersion('release')
    expect(wrapper.get('.version-chip').text()).toBe('版本 1.6.0')
    wrapper.unmount()
  })

  it('hides the badge outside the release column', () => {
    const wrapper = mountWithVersion('done')
    expect(wrapper.find('.version-chip').exists()).toBe(false)
    wrapper.unmount()
  })
})
