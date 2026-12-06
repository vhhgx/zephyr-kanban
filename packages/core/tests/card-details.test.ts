import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore } from '../src/index.js'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

function fixture() {
  const firstPath = mkdtempSync(join(tmpdir(), 'zephyr-card-detail-a-'))
  const secondPath = mkdtempSync(join(tmpdir(), 'zephyr-card-detail-b-'))
  directories.push(firstPath, secondPath)
  let id = 0
  const core = createKanbanCore(':memory:', { id: () => `id-${++id}`, now: (() => { let now = 100; return () => ++now })() })
  const first = core.projects.create({ name: 'Atlas', path: firstPath })
  const second = core.projects.create({ name: 'Beacon', path: secondPath })
  return { core, first, second }
}

describe('rich card model and global board', () => {
  it('keeps all projects on one board and keeps paused project cards at the end of the project column', () => {
    const { core, first, second } = fixture()
    core.cards.create({ projectId: first.id, type: 'task', title: 'Atlas task' })
    core.cards.create({ projectId: second.id, type: 'bug', title: 'Beacon bug' })
    core.projects.setStatus(second.id, 'archived')

    const board = core.projects.globalBoard()

    expect(board.projects).toHaveLength(2)
    expect(board.cards).toContainEqual(expect.objectContaining({ title: 'Atlas task', projectId: first.id }))
    expect(board.cards).not.toContainEqual(expect.objectContaining({ title: 'Beacon bug' }))
    // 归档项目的项目卡留在“项目”列（不再有独立的暂停/归档列），且列内排在活动项目之后
    expect(board.cards).toContainEqual(expect.objectContaining({ type: 'project', projectId: second.id, columnKey: 'project' }))
    expect(board.columns.some(column => column.key === 'archive')).toBe(false)
    const projectCards = board.cards.filter(card => card.columnKey === 'project')
    expect(projectCards.at(-1)?.projectId).toBe(second.id)
    core.close()
  })

  it('edits card fields, nested tasks and each card checklist with an audit trail', () => {
    const { core, first } = fixture()
    const parent = core.cards.create({ projectId: first.id, type: 'requirement', title: 'Original' })
    const updated = core.cards.update(parent.id, {
      title: 'Authentication rollout',
      priority: 'high',
      tags: ['security', 'p0', 'security'],
      dueAt: 1_800_000,
    })
    const parentItem = core.cards.addChecklistItem(parent.id, 'Confirm migration')
    core.cards.updateChecklistItem(parent.id, parentItem.id, { completed: true })
    const child = core.cards.create({
      projectId: first.id,
      type: 'task',
      title: 'Implement login API',
      parentCardId: parent.id,
    })
    const childItem = core.cards.addChecklistItem(child.id, 'Add unauthorized test')

    expect(updated).toMatchObject({ title: 'Authentication rollout', priority: 'high', tags: ['security', 'p0'] })
    expect(core.cards.subtasks(parent.id)).toEqual([expect.objectContaining({ id: child.id, parentCardId: parent.id })])
    expect(core.cards.checklist(parent.id)).toEqual([expect.objectContaining({ id: parentItem.id, completed: true })])
    expect(core.cards.checklist(child.id)).toEqual([expect.objectContaining({ id: childItem.id, completed: false })])
    expect(core.repository.listCardChanges(parent.id).map(change => change.action)).toEqual(expect.arrayContaining([
      'card.created', 'card.updated', 'checklist.added', 'checklist.updated',
    ]))
    core.close()
  })

  it('caps task trees at three levels and keeps descendant state with the parent workflow', () => {
    const { core, first } = fixture()
    const parent = core.cards.create({ projectId: first.id, type: 'task', title: 'Parent' })
    const child = core.cards.create({ projectId: first.id, type: 'task', title: 'Child', parentCardId: parent.id })
    const grandchild = core.cards.create({ projectId: first.id, type: 'task', title: 'Grandchild', parentCardId: child.id })

    expect(() => core.cards.create({
      projectId: first.id,
      type: 'task',
      title: 'Too deep',
      parentCardId: grandchild.id,
    })).toThrow('Subtasks can be nested up to three levels')
    expect(() => core.cards.move(child.id, { toColumnKey: 'dev', requestId: 'child-move' }))
      .toThrow('Subtasks follow their parent card')

    core.cards.move(parent.id, { toColumnKey: 'dev', requestId: 'parent-move' })

    expect(core.repository.getCard(child.id)?.columnKey).toBe('dev')
    expect(core.repository.getCard(grandchild.id)?.columnKey).toBe('dev')
    expect(core.repository.listCardChanges(grandchild.id)).toContainEqual(expect.objectContaining({
      actor: 'system',
      action: 'subtask.followed_parent',
    }))
    core.close()
  })
})
