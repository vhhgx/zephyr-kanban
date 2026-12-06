import { beforeEach, describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError, type KanbanCore } from '../src/index.js'

function ids(): () => string {
  let value = 0
  return () => `id-${++value}`
}

/** 验收通过的卡 = 已经在待发布列；默认创建的卡在待开发，先走 dev → test → release。 */
function toRelease(core: KanbanCore, cardId: string, requestId: string): void {
  core.cards.move(cardId, { toColumnKey: 'dev', requestId: `${requestId}:dev` })
  core.cards.move(cardId, { toColumnKey: 'test', requestId: `${requestId}:test` })
  core.cards.move(cardId, { toColumnKey: 'release', requestId: `${requestId}:release` })
}

describe('version container cards', () => {
  let core: KanbanCore

  beforeEach(() => {
    core = createKanbanCore(':memory:', { id: ids(), now: () => 2_000 })
  })

  it('creates version cards only in the release column and normalizes the title', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: 'v1.6' })

    expect(version).toMatchObject({ type: 'version', title: '1.6.0', columnKey: 'release', versionCardId: null })
    expect(() => core.cards.create({ projectId: project.id, type: 'version', title: '2.0.0', columnKey: 'ready' }))
      .toThrowError(DomainError)
    core.close()
  })

  it('rejects version numbers that are not dotted numbers', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    try {
      core.cards.create({ projectId: project.id, type: 'version', title: 'next' })
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError)
      expect((error as DomainError).code).toBe('validation')
      expect((error as Error).message).toContain('版本号格式不正确')
    }
    expect(core.repository.listGlobalCards().some(card => card.type === 'version')).toBe(false)
    core.close()
  })

  it('keeps version cards out of ordinary transitions (only release moves them)', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.0.0' })

    expect(() => core.cards.move(version.id, { toColumnKey: 'test', requestId: 'req-1' }))
      .toThrowError(DomainError)
    expect(core.repository.getCard(version.id)?.columnKey).toBe('release')
    core.close()
  })

  it('assigns only normal cards of the same project to a pending version container', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const other = core.projects.create({ name: 'Boreal', path: '/workspace/boreal' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.0.0' })
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Ship it' })
    const foreign = core.cards.create({ projectId: other.id, type: 'task', title: 'Foreign' })
    const secondVersion = core.cards.create({ projectId: project.id, type: 'version', title: '2.0.0' })
    toRelease(core, task.id, 'task')
    toRelease(core, foreign.id, 'foreign')

    expect(core.cards.update(task.id, { versionCardId: version.id }).versionCardId).toBe(version.id)
    // 跨项目、指向普通卡、版本卡自身都不能作为归属目标。
    expect(() => core.cards.update(foreign.id, { versionCardId: version.id })).toThrowError(DomainError)
    expect(() => core.cards.update(task.id, { versionCardId: task.id })).toThrowError(DomainError)
    expect(() => core.cards.update(secondVersion.id, { versionCardId: version.id })).toThrowError(DomainError)
    // 传 null 移出容器，且不影响其它字段。
    expect(core.cards.update(task.id, { versionCardId: null }).versionCardId).toBeNull()
    expect(core.cards.update(task.id, { title: 'Ship it now' }).title).toBe('Ship it now')
    core.close()
  })

  it('refuses to assign cards to a version container that already shipped', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.0.0' })
    core.workflow.releaseVersion(version.id, 'release-1')
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Late' })
    toRelease(core, task.id, 'late')

    expect(() => core.cards.update(task.id, { versionCardId: version.id })).toThrowError(DomainError)
    core.close()
  })

  it('releases the version card with its batch into done and records the release on the project card', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const projectCard = core.projects.board(project.id)?.cards.find(card => card.type === 'project')
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.2.0' })
    const first = core.cards.create({ projectId: project.id, type: 'task', title: 'First' })
    const second = core.cards.create({ projectId: project.id, type: 'bug', title: 'Second' })
    const outsider = core.cards.create({ projectId: project.id, type: 'task', title: 'Outsider' })
    toRelease(core, first.id, 'first')
    toRelease(core, second.id, 'second')
    toRelease(core, outsider.id, 'outsider')
    core.cards.update(first.id, { versionCardId: version.id })
    core.cards.update(second.id, { versionCardId: version.id })

    const released = core.workflow.releaseVersion(version.id, 'release-1')

    expect(released.map(card => card.id)).toEqual([version.id, first.id, second.id])
    expect(released.every(card => card.columnKey === 'done')).toBe(true)
    // 未归入版本的卡留在待发布列。
    expect(core.repository.getCard(outsider.id)?.columnKey).toBe('release')
    expect(core.comments.list(first.id).map(comment => comment.body)).toContain('[发布版本] 1.2.0')
    expect(core.comments.list(version.id).map(comment => comment.body)).toContain('[发布版本] 1.2.0')
    expect(core.comments.list(projectCard?.id ?? '').some(comment => comment.body.includes('[发布版本] 1.2.0'))).toBe(true)
    // 重复发布被拒绝（版本卡已离开待发布列）。
    expect(() => core.workflow.releaseVersion(version.id, 'release-2')).toThrowError(DomainError)
    core.close()
  })

  it('persists the version link across restarts', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.0.0' })
    // 归入版本的卡必须已经在待发布列。
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Ship it', columnKey: 'release' })
    core.cards.update(task.id, { versionCardId: version.id })

    const stored = core.database.prepare('SELECT version_card_id AS versionCardId FROM cards WHERE id = ?').get(task.id) as {
      versionCardId: string | null
    }
    expect(stored.versionCardId).toBe(version.id)
    core.close()
  })

  it('drops the version link when a member leaves the release column', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '2.0.0' })
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Revert me', columnKey: 'release' })
    core.cards.update(task.id, { versionCardId: version.id })

    // 拖回待测试：归属必须一起清掉，否则版本卡计数虚高、发布后残留孤儿归属。
    core.cards.move(task.id, { toColumnKey: 'test', requestId: 'back-to-test', triggeredBy: 'drag' })

    expect(core.repository.getCard(task.id)?.versionCardId).toBeNull()
    expect(core.repository.listCardChanges(task.id).some(change => change.action === 'version.detached')).toBe(true)
    core.close()
  })

  it('keeps the version link when a member ships to done', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '2.1.0' })
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Ship me', columnKey: 'release' })
    core.cards.update(task.id, { versionCardId: version.id })

    // release → done 是归属的落地（含随版本发布）：归属必须保留，
    // 已上线列的容器靠它收拢成员，不能再让成员卡散落出来。
    core.cards.move(task.id, { toColumnKey: 'done', requestId: 'ship-it', triggeredBy: 'manual' })

    expect(core.repository.getCard(task.id)?.versionCardId).toBe(version.id)
    core.close()
  })

  it('keeps the planned version link while the card is still upstream', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '3.0.0' })
    // 拆分时按文档声明的版本预先挂上归属：卡还在上游列，流转不该把它清掉。
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Planned', columnKey: 'ready', versionCardId: version.id })
    core.cards.move(task.id, { toColumnKey: 'dev', requestId: 'ready-to-dev', triggeredBy: 'drag' })

    expect(core.repository.getCard(task.id)?.versionCardId).toBe(version.id)
    core.close()
  })
})
