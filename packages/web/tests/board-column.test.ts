import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import type { Card, Column } from '@zephyr-kanban/core'
import BoardColumn from '../src/components/board/BoardColumn.vue'
import { mountProbed } from './support/mount.ts'

const column: Column = {
  id: 'column-release',
  projectId: 'project-1',
  key: 'release',
  name: '待发布',
  position: 6,
  hasTrigger: false,
  triggerAction: null,
}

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

const assignedCard: Card = {
  ...versionCard,
  id: 'card-tsk-0002',
  type: 'task',
  title: '修复导出乱码',
  cardNumber: 13,
  versionCardId: versionCard.id,
}

const looseCard: Card = {
  ...versionCard,
  id: 'card-bug-0003',
  type: 'bug',
  title: '登录偶发失败',
  cardNumber: 14,
}

afterEach(() => {
  document.body.innerHTML = ''
})

function mountColumn(cards: readonly Card[]) {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  // 事件断言走 support/mount.ts（当前 VTU 的 emitted() 不记录组件 emit）。
  return mountProbed(BoardColumn, {
    props: {
      column,
      cards,
      boardCards: cards,
      movingCards: new Set<string>(),
      canMove: () => false,
      allColumns: [column],
      mobileActive: false,
      projects: [{ id: 'project-1', name: 'Atlas', path: '/workspace/atlas', knowledgeDirectory: '', status: 'active', createdAt: 1, updatedAt: 1, revision: 0, devBranch: null }],
      cardActivity: {},
    },
    events: ['createVersion', 'releaseVersion', 'open', 'move', 'reorder', 'archive', 'assign', 'unassign', 'moveAndAssign'],
  })
}

describe('BoardColumn release column', () => {
  it('renders version containers through VersionCard and plain cards through CardItem', () => {
    const wrapper = mountColumn([versionCard, assignedCard, looseCard])

    expect(wrapper.findAll('.board-card.version-card')).toHaveLength(1)
    expect(wrapper.get('.version-card-number').text()).toBe('1.6.0')
    // 归入版本的卡仍留在列里，牌面带归属徽标；未归入的卡没有。
    expect(wrapper.get('.version-chip').text()).toBe('版本 1.6.0')
    expect(wrapper.findAll('.version-chip')).toHaveLength(1)
    expect(wrapper.text()).toContain('修复导出乱码')
    expect(wrapper.text()).toContain('登录偶发失败')
    wrapper.unmount()
  })

  it('shows the create-version trigger only in the release column', async () => {
    const wrapper = mountColumn([versionCard])
    const trigger = wrapper.get('.create-version-card')
    expect(trigger.text()).toContain('创建新版本')

    await trigger.trigger('click')
    expect(wrapper.emitted('createVersion')).toEqual([[]])

    // 其它列没有这张触发卡（项目列的「添加项目」保持原样）。
    const backlog = mountProbed(BoardColumn, {
      props: {
        column: { ...column, id: 'column-backlog', key: 'backlog', name: '需求池' },
        cards: [],
        boardCards: [],
        movingCards: new Set<string>(),
        canMove: () => false,
        allColumns: [],
        mobileActive: false,
        projects: [],
        cardActivity: {},
      },
      events: ['createVersion', 'releaseVersion', 'open', 'move', 'reorder', 'archive', 'assign', 'unassign', 'moveAndAssign'],
    })
    expect(backlog.find('.create-version-card').exists()).toBe(false)
    expect(backlog.find('.add-project-card').exists()).toBe(false)
    backlog.unmount()
    wrapper.unmount()
  })

  it('forwards release and assign events from the version container', async () => {
    const wrapper = mountColumn([versionCard, assignedCard])

    // 发布要两步确认：第一次进入确认态，第二次才真正 emit。
    await wrapper.get('.version-card-release').trigger('click')
    expect(wrapper.emitted('releaseVersion')).toBeUndefined()
    await wrapper.get('.version-card-release').trigger('click')
    expect(wrapper.emitted('releaseVersion')).toEqual([[versionCard.id]])
    wrapper.unmount()
  })
})

it('groups only review findings by project and preserves individual cards when expanded', async () => {
  const source = { ...looseCard, id: 'project-card', type: 'project' as const, columnKey: 'project' as const }
  const plain = { ...looseCard, columnKey: 'ready' as const }
  const one = { ...plain, id: 'one', sourceCardId: source.id, priority: 'high' as const }
  const two = { ...one, id: 'two' }
  const other = { ...source, id: 'other-source', projectId: 'other' }
  const three = { ...one, id: 'three', projectId: other.projectId, sourceCardId: other.id }
  const cards = [one, plain, three, two]
  const wrapper = mountProbed(BoardColumn, {
    props: {
      column: { ...column, key: 'ready', name: '待开发' }, cards, boardCards: [source, other, ...cards],
      movingCards: new Set<string>(), canMove: () => false, allColumns: [column], mobileActive: false,
      projects: [], cardActivity: { two: { queued: true } },
    }, events: ['reviewFix', 'recheck', 'recheckGroup'],
  })
  expect(wrapper.findAll('.review-group-card')).toHaveLength(2)
  expect(wrapper.findAll('.card-open')).toHaveLength(1)
  const group = wrapper.get('.review-group-card')
  expect(group.text()).toContain('高 2')
  const menuButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.review-menu button')]
    .find(button => button.textContent?.includes(label))!
  await group.trigger('contextmenu')
  menuButton('再次审查').click()
  expect(wrapper.emitted('recheckGroup')).toEqual([[[one, two]]])
  expect(wrapper.emitted('recheck')).toBeUndefined()
  await nextTick()
  expect(document.querySelector('.review-menu')).toBeNull()
  const items = group.findAll('.version-card-members button')
  await items[1]!.trigger('contextmenu')
  expect(menuButton('再次审查此问题').disabled).toBe(true)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await nextTick()
  expect(document.querySelector('.review-menu')).toBeNull()
  await items[0]!.trigger('contextmenu')
  menuButton('再次审查此问题').click()
  expect(wrapper.emitted('recheck')).toEqual([[one]])
  expect(wrapper.emitted('reviewFix')).toBeUndefined()
  await group.get('.version-card-release').trigger('click')
  expect(wrapper.emitted('reviewFix')).toEqual([[['one','two']]])
  await group.get('.group-toggle').trigger('click')
  expect(wrapper.findAll('.card-open')).toHaveLength(3)
  const tree = wrapper.get('.review-tree[role="group"]')
  expect(tree.findAll('.review-group-card')).toHaveLength(1)
  expect(tree.findAll('.card-node .card-open')).toHaveLength(2)
  expect(tree.findAll('.review-row .member-title')).toHaveLength(2)
  expect(tree.find('.card-summary').exists()).toBe(false)
  expect(tree.find('.project-chip').exists()).toBe(false)
  await tree.get('.card-node .board-card').trigger('contextmenu')
  const single = [...document.querySelectorAll<HTMLButtonElement>('.card-context-menu button')]
    .find(el => el.textContent?.includes('再次审查此问题'))!
  single.click()
  expect(wrapper.emitted('recheck')).toEqual([[one], [one]])
  await wrapper.findAll('.review-group-card')[1]!.get('.group-toggle').trigger('click')
  expect(wrapper.findAll('.review-tree').map(g => g.findAll('.card-node').length)).toEqual([2, 1])
  await group.get('.group-toggle').trigger('click')
  expect(wrapper.get('.review-tree').findAll('.card-node')).toHaveLength(1)
  expect(wrapper.findAll('.card-open')).toHaveLength(2)
  wrapper.unmount()
})

it('prioritizes approvals in a collapsed batch and keeps each member’s phase on expansion', async () => {
  const { default: ReviewFixProgress } = await import('../src/components/board/ReviewFixProgress.vue')
  const { collaboration } = await import('../src/collaboration.ts')
  const phases = ['verified', 'running', 'waiting', 'awaiting_approval', 'awaiting_answer', 'blocked'] as const
  const members = phases.map((phase, i) => ({
    ...looseCard, id: phase, phase, cardNumber: i + 1, phaseNote: phase === 'awaiting_approval' ? '敏感路径' : '',
  }))
  const wrapper = mountProbed(ReviewFixProgress, { props: { batch: { mode: 'shared', members } }, events: ['open'] })
  try {
    expect(wrapper.text()).toContain('整批隔离 · 串行')
    expect(wrapper.text()).toContain('敏感路径')
    await wrapper.get('[data-phase="awaiting_approval"]').trigger('click')
    expect(collaboration.value).toBeNull()
    expect(wrapper.emitted('open')?.[0]?.[0]).toMatchObject({ id: 'awaiting_approval' })
    await wrapper.get('.toggle').trigger('click')
    expect(wrapper.findAll('.flow-phase').map(el => el.attributes('data-phase'))).toEqual(phases)
    await wrapper.get('[data-phase="awaiting_answer"]').trigger('click')
    expect(wrapper.emitted('open')?.[1]?.[0]).toMatchObject({ id: 'awaiting_answer' })
    expect(collaboration.value).toBeNull()
  } finally {
    collaboration.value = null
    wrapper.unmount()
  }
})
