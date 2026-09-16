import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore } from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('KnowledgeService', () => {
  it('creates, indexes and injects knowledge in a stable order', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-knowledge-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Build API', body: 'Implement it' })
    core.comments.add(card.id, 'Reuse the existing repository')

    const files = core.knowledge.initialize(project.id)
    const context = core.knowledge.context(card.id)

    expect(files).toHaveLength(5)
    expect(context.stablePrefix.indexOf('<!-- INDEX.md -->'))
      .toBeLessThan(context.stablePrefix.indexOf('<!-- OVERVIEW.md -->'))
    expect(context.dynamicSuffix).toContain('Reuse the existing repository')
    expect(context.prompt).not.toMatch(/20\d\d-\d\d-\d\dT/)
    expect(core.knowledge.entries(project.id)).toHaveLength(5)
    core.close()
  })

  it('appends decisions and routes protected files through review', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-memory-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })
    core.knowledge.initialize(project.id)

    const decision = core.knowledge.memoryWrite(project.id, {
      type: 'decision',
      title: 'Use SQLite WAL',
      content: 'SQLite remains authoritative and WAL is enabled.',
      targetFile: 'DECISIONS.md',
    })
    const proposal = core.knowledge.memoryWrite(project.id, {
      type: 'convention',
      title: 'API naming',
      content: 'Use resource-oriented route names.',
      targetFile: 'CONVENTIONS.md',
    })
    const replayedProposal = core.knowledge.memoryWrite(project.id, {
      type: 'convention',
      title: 'API naming',
      content: 'Use resource-oriented route names.',
      targetFile: 'CONVENTIONS.md',
    })

    expect(decision.status).toBe('appended')
    expect(readFileSync(join(directory, '.kanflow', 'DECISIONS.md'), 'utf8')).toContain('Use SQLite WAL')
    expect(proposal).toMatchObject({ status: 'proposed' })
    expect(replayedProposal).toEqual(proposal)
    expect(core.projects.board(project.id).cards).toContainEqual(expect.objectContaining({ reviewKind: 'knowledge_change', columnKey: 'review' }))
    const review = core.projects.board(project.id).cards.find(card => card.reviewKind === 'knowledge_change')!
    expect(review.body).toContain('```diff')
    expect(review.body).toContain('+++ b/.kanflow/CONVENTIONS.md')
    core.workflow.approve(review.id, 'approve-knowledge')
    expect(readFileSync(join(directory, '.kanflow', 'CONVENTIONS.md'), 'utf8')).toContain('API naming')
    expect(core.repository.getCard(review.id)?.columnKey).toBe('done')
    core.close()
  })

  it('deduplicates memory and archives old sections over four kilobytes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-archive-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })
    core.knowledge.initialize(project.id)
    for (let index = 0; index < 14; index += 1) {
      core.knowledge.memoryWrite(project.id, {
        type: 'decision',
        title: `Decision ${index}`,
        content: `${String(index).padStart(2, '0')} ${'bounded detail '.repeat(28)}`,
        targetFile: 'DECISIONS.md',
      })
    }
    const duplicate = core.knowledge.memoryWrite(project.id, {
      type: 'decision',
      title: 'Decision 13',
      content: `13 ${'bounded detail '.repeat(28)}`,
      targetFile: 'DECISIONS.md',
    })
    core.knowledge.compact(project.id)

    expect(duplicate.status).toBe('duplicate')
    expect(existsSync(join(directory, '.kanflow', 'archive', 'DECISIONS.archive.md'))).toBe(true)
    expect(readFileSync(join(directory, '.kanflow', 'DECISIONS.md'), 'utf8')).toContain('Older sections')
    core.close()
  })
})
