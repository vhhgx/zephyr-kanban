import { afterEach, describe, expect, it, vi } from 'vitest'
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
