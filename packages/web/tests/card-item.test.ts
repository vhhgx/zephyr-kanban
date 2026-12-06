import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Card } from '@zephyr-kanban/core'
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
    expect(menu?.textContent).toContain('暂停项目')
    expect(menu?.textContent).toContain('归档项目')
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
