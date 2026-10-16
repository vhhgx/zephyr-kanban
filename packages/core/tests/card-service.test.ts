import { beforeEach, describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError, type KanbanCore } from '../src/index.js'

function ids(): () => string {
  let value = 0
  return () => `id-${++value}`
}

describe('CardService', () => {
  let core: KanbanCore

  beforeEach(() => {
    core = createKanbanCore(':memory:', { id: ids(), now: () => 2_000 })
  })

  it('atomically records a legal transition', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Build the API' })

    const result = core.cards.move(card.id, { toColumnKey: 'dev', requestId: 'request-1' })

    expect(result).toMatchObject({
      replayed: false,
      card: { columnKey: 'dev' },
      transition: { fromColumnKey: 'ready', toColumnKey: 'dev', requestId: 'request-1' },
    })
    const transitionCount = core.database.prepare('SELECT COUNT(*) AS count FROM transitions').get() as { count: number }
    expect(transitionCount.count).toBe(1)
    core.close()
  })

  it('replays the same request without duplicating the transition', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'bug', title: 'Fix the worker' })
    const first = core.cards.move(card.id, { toColumnKey: 'dev', requestId: 'stable-request' })
    const second = core.cards.move(card.id, { toColumnKey: 'dev', requestId: 'stable-request' })

    expect(second.replayed).toBe(true)
    expect(second.transition.id).toBe(first.transition.id)
    const transitionCount = core.database.prepare('SELECT COUNT(*) AS count FROM transitions').get() as { count: number }
    expect(transitionCount.count).toBe(1)
    core.close()
  })

  it('rejects request id reuse for a different action', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const firstCard = core.cards.create({ projectId: project.id, type: 'task', title: 'First' })
    const secondCard = core.cards.create({ projectId: project.id, type: 'task', title: 'Second' })
    core.cards.move(firstCard.id, { toColumnKey: 'dev', requestId: 'request-1' })

    expect(() => core.cards.move(secondCard.id, { toColumnKey: 'dev', requestId: 'request-1' }))
      .toThrowError(DomainError)
    try {
      core.cards.move(secondCard.id, { toColumnKey: 'dev', requestId: 'request-1' })
    } catch (error) {
      expect(error).toMatchObject({ code: 'conflict' })
    }
    core.close()
  })

  it('rolls back an invalid transition without writing history', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Build the API' })

    expect(() => core.cards.move(card.id, { toColumnKey: 'release', requestId: 'request-2' }))
      .toThrowError(DomainError)
    try {
      core.cards.move(card.id, { toColumnKey: 'release', requestId: 'request-2' })
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_transition' })
    }
    expect(core.repository.getCard(card.id)?.columnKey).toBe('ready')
    const transitionCount = core.database.prepare('SELECT COUNT(*) AS count FROM transitions').get() as { count: number }
    expect(transitionCount.count).toBe(0)
    core.close()
  })

  it('assigns workflow-specific default columns', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const requirement = core.cards.create({ projectId: project.id, type: 'requirement', title: 'Discuss export' })
    const acceptance = core.cards.create({ projectId: project.id, type: 'acceptance', title: 'Verify export' })

    expect(requirement.columnKey).toBe('backlog')
    expect(acceptance.columnKey).toBe('test')
    core.close()
  })

  it('rejects missing projects and empty transition request ids', () => {
    expect(() => core.cards.create({ projectId: 'missing', type: 'task', title: 'Orphan task' }))
      .toThrowError(DomainError)
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Build the API' })
    expect(() => core.cards.move(card.id, { toColumnKey: 'dev', requestId: '   ' }))
      .toThrowError(DomainError)
    expect(() => core.cards.move('missing', { toColumnKey: 'dev', requestId: 'missing-card' }))
      .toThrowError(DomainError)
    core.close()
  })

  it('reorders top-level cards persistently across projects on the global board', () => {
    const atlas = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const boreal = core.projects.create({ name: 'Boreal', path: '/workspace/boreal' })
    const first = core.cards.create({ projectId: atlas.id, type: 'task', title: 'First' })
    const second = core.cards.create({ projectId: boreal.id, type: 'bug', title: 'Second' })
    const third = core.cards.create({ projectId: atlas.id, type: 'task', title: 'Third' })

    core.cards.reorder(third.id, { beforeCardId: second.id })

    expect(core.projects.globalBoard().cards.filter(card => card.columnKey === 'ready').map(card => card.id))
      .toEqual([first.id, third.id, second.id])
    expect(core.repository.listCardChanges(third.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'card.reordered', actor: 'human' }),
    ]))
    core.close()
  })

  it('places a moved card before the requested target and does not reapply placement on replay', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const anchor = core.cards.create({ projectId: project.id, type: 'task', title: 'Anchor' })
    const moving = core.cards.create({ projectId: project.id, type: 'task', title: 'Moving' })
    core.cards.move(anchor.id, { toColumnKey: 'dev', requestId: 'anchor-dev' })

    core.cards.move(moving.id, { toColumnKey: 'dev', beforeCardId: anchor.id, requestId: 'moving-dev' })
    core.cards.reorder(anchor.id, { beforeCardId: moving.id })
    const replay = core.cards.move(moving.id, { toColumnKey: 'dev', beforeCardId: anchor.id, requestId: 'moving-dev' })

    expect(replay.replayed).toBe(true)
    expect(core.projects.globalBoard().cards.filter(card => card.columnKey === 'dev').map(card => card.id))
      .toEqual([anchor.id, moving.id])
    core.close()
  })

  it('soft archives and restores cards without losing their change history', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Keep history' })
    core.comments.add(card.id, 'Keep this instruction')

    const archived = core.cards.archive(card.id)
    expect(archived.archivedAt).toBe(2_000)
    expect(core.projects.globalBoard().cards.some(item => item.id === card.id)).toBe(false)
    expect(core.repository.listArchivedCards(project.id).map(item => item.id)).toEqual([card.id])

    const restored = core.cards.restore(card.id)
    expect(restored.archivedAt).toBeNull()
    expect(core.comments.list(card.id)[0]?.body).toBe('Keep this instruction')
    expect(core.repository.listCardChanges(card.id).map(change => change.action)).toEqual(expect.arrayContaining([
      'card.archived', 'card.restored',
    ]))
    core.close()
  })

  it('refuses to edit an archived card until it is restored', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Archived edit' })
    core.cards.archive(card.id)

    // 与 move / reorder 同一不变量：归档卡的改写必须先 restore
    expect(() => core.cards.update(card.id, { title: '偷偷改名' })).toThrow('Archived cards must be restored before editing')
    expect(core.repository.getCard(card.id)?.title).toBe('Archived edit')

    core.cards.restore(card.id)
    expect(core.cards.update(card.id, { title: '恢复后改名' }).title).toBe('恢复后改名')
    core.close()
  })

  it('refuses the approval-only exits unless the caller asks for an approval move', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const requirement = core.cards.create({ projectId: project.id, type: 'requirement', title: 'Export audit log' })
    core.cards.move(requirement.id, { toColumnKey: 'review', requestId: 'to-review' })

    // 普通迁移路径（拖拽 / 直连 /transitions）到不了 done 与 ready
    expect(() => core.cards.move(requirement.id, { toColumnKey: 'done', requestId: 'sneak-done' }))
      .toThrow('Cannot move card from review to done')
    expect(() => core.cards.move(requirement.id, { toColumnKey: 'ready', requestId: 'sneak-ready' }))
      .toThrow('Cannot move card from review to ready')
    expect(core.repository.getCard(requirement.id)?.columnKey).toBe('review')

    // 审批动作显式声明 approvalExit 后才放行
    const approved = core.cards.move(requirement.id, { toColumnKey: 'ready', requestId: 'approve-ready' }, { approvalExit: true })
    expect(approved.card.columnKey).toBe('ready')
    core.close()
  })

  it('rejects a source card from another project and a missing source card', () => {
    const atlas = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const other = core.projects.create({ name: 'Beacon', path: '/workspace/beacon' })
    const atlasCard = core.cards.create({ projectId: atlas.id, type: 'feature', title: 'Atlas feature' })

    // Git 锚点解析与缺陷去重都沿 source 链取值，跨项目会把执行目录串到别的仓库
    expect(() => core.cards.create({ projectId: other.id, type: 'task', title: 'Cross link', sourceCardId: atlasCard.id }))
      .toThrow('Source card must belong to the same project')
    expect(() => core.cards.create({ projectId: atlas.id, type: 'task', title: 'Ghost link', sourceCardId: 'missing' }))
      .toThrowError(DomainError)

    const sameProject = core.cards.create({ projectId: atlas.id, type: 'task', title: 'Same link', sourceCardId: atlasCard.id })
    expect(sameProject.sourceCardId).toBe(atlasCard.id)
    core.close()
  })

  it('keeps a child card put when the parent target column is illegal for it, and detaches its version link', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const feature = core.cards.create({ projectId: project.id, type: 'feature', title: 'Export' })
    const child = core.cards.create({ projectId: project.id, type: 'task', title: 'Child', parentCardId: feature.id })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.2.0' })

    // 子卡在 release 且已归入版本容器，父卡 dev→test：列迁移合法，归属必须同步解除，
    // 否则会出现「卡在待测试、却仍算某个待发布版本成员」的归属与成员清单不一致。
    core.repository.updateCardColumn(child.id, 'release', 10, 2_000)
    core.repository.updateCardDetails(child.id, { ...core.repository.getCard(child.id)!, versionCardId: version.id }, 2_000)
    core.cards.move(feature.id, { toColumnKey: 'dev', requestId: 'f-dev' })
    core.cards.move(feature.id, { toColumnKey: 'test', requestId: 'f-test' })
    expect(core.repository.getCard(child.id)).toMatchObject({ columnKey: 'test', versionCardId: null })

    // done → test 对子卡非法：不能把它从「已上线」倒拽回待测试，原列保持不变
    core.repository.updateCardColumn(child.id, 'done', 10, 2_000)
    core.cards.move(feature.id, { toColumnKey: 'release', requestId: 'f-release' })
    core.cards.move(feature.id, { toColumnKey: 'test', requestId: 'f-back' })
    expect(core.repository.getCard(child.id)?.columnKey).toBe('done')
    expect(core.repository.getCard(feature.id)?.columnKey).toBe('test')
    core.close()
  })
})
