import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Card } from '@zephyr-kanban/core'
import VersionCard from '../src/components/board/VersionCard.vue'
import { mountProbed } from './support/mount.ts'

const versionCard: Card = {
  id: 'card-ver-0001',
  projectId: 'project-1',
  type: 'version',
  title: '1.6.0',
  body: '',
  acceptanceCriteria: '',
  columnKey: 'release',
  position: 1024,
  sessionId: null,
  sessionAdapterType: null,
  contextSnapshot: null,
  reviewKind: null,
  sourceCardId: null,
  parentCardId: null,
  priority: 'none',
  tags: [],
  cardNumber: 12,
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

const member: Card = {
  ...versionCard,
  id: 'card-tsk-0002',
  type: 'task',
  title: '修复导出乱码',
  cardNumber: 13,
  versionCardId: versionCard.id,
}

afterEach(() => {
  document.body.innerHTML = ''
})

function mountVersionCard(members: readonly Card[] = [member]) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  // 事件断言走 support/mount.ts（当前 VTU 的 emitted() 不记录组件 emit）。
  return mountProbed(VersionCard, {
    props: { card: versionCard, members, projectName: 'workspace' },
    events: ['open', 'release', 'assign', 'moveAndAssign', 'unassign', 'versionAction'],
  })
}

describe('VersionCard', () => {
  it('hides the member list in compact mode until requested', async () => {
    const wrapper = mount(VersionCard, {
      props: { card: versionCard, members: [member], projectName: 'workspace', compact: true },
    })
    const toggle = wrapper.get('.version-expand')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.version-card-members').exists()).toBe(false)
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.get('.member-title').text()).toBe(member.title)
    await toggle.trigger('click')
    await wrapper.setProps({compact:false})
    expect(wrapper.get('.member-title').text()).toBe(member.title)
    wrapper.unmount()
  })

  it('shows the version number, the member count and the release action', () => {
    const wrapper = mountVersionCard()

    expect(wrapper.get('.version-card-number').text()).toBe('1.6.0')
    expect(wrapper.get('.version-card-meta').text()).toContain('1 张卡片待发布')
    expect(wrapper.get('.version-card-meta').text()).toContain('workspace')
    expect(wrapper.get('.version-card-release').text()).toContain('发布')
    wrapper.unmount()
  })

  it('requires a confirming second click before emitting release', async () => {
    vi.useFakeTimers()
    const wrapper = mountVersionCard()

    // 第一次点击：进入确认态，不发布。
    await wrapper.get('.version-card-release').trigger('click')
    expect(wrapper.emitted('release')).toBeUndefined()
    expect(wrapper.get('.version-card-release').text()).toContain('确认发布')

    // 3 秒确认窗口超时：回到初始态。
    vi.advanceTimersByTime(3100)
    await wrapper.get('.version-card-release').trigger('click')
    expect(wrapper.emitted('release')).toBeUndefined()

    // 确认窗口内再点：真正发布。
    await wrapper.get('.version-card-release').trigger('click')
    expect(wrapper.emitted('release')).toEqual([[versionCard.id]])
    vi.useRealTimers()
    wrapper.unmount()
  })

  it('opens the detail of a member card when its name is clicked', async () => {
    const wrapper = mountVersionCard()

    await wrapper.get('.version-card-members button').trigger('click')

    const opened = wrapper.emitted('open')
    expect(opened).toHaveLength(1)
    expect(opened?.[0]?.[0]).toMatchObject({ id: member.id, type: 'task' })
    wrapper.unmount()
  })

  it('prompts to drag cards in when nothing is assigned yet', () => {
    const wrapper = mountVersionCard([])

    expect(wrapper.find('.version-card-members').exists()).toBe(false)
    expect(wrapper.get('.version-card-empty').text()).toContain('拖到这里')
    wrapper.unmount()
  })

  it('disables the release button while a release is in flight', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const wrapper = mount(VersionCard, {
      attachTo: document.body,
      props: { card: versionCard, members: [member], projectName: 'workspace', releasing: true },
    })

    const release = wrapper.get('.version-card-release')
    expect(release.attributes('disabled')).toBeDefined()
    expect(release.text()).toContain('正在发布')
    wrapper.unmount()
  })
})
