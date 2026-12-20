import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, knowledgeProposalText } from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('KnowledgeService', () => {
  it('restores legacy checkbox-wrapped proposals only if the target and addition agree with the diff', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-legacy-knowledge-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    try {
      const project = core.projects.create({ name: 'Legacy', path: directory })
      const result = core.knowledge.memoryWrite(project.id, {
        type: 'convention', targetFile: 'CONVENTIONS.md', title: '测试约定', content: '只在隔离库运行测试。',
      })
      if (result.status !== 'proposed') throw new Error('proposal expected')
      const original = core.repository.getCard(result.reviewCardId)!.body
      const boxed = original.split('\n').filter(Boolean).map(line => '- [ ] ' + line).join('\n')
      expect(knowledgeProposalText(original)).toBe(original)
      expect(knowledgeProposalText(boxed)).toBe(original)
      expect(knowledgeProposalText(boxed + '不同')).toBe(boxed + '不同')
      const wrong = boxed.replace('Target: CONVENTIONS.md', 'Target: UI-SPEC.md')
      expect(knowledgeProposalText(wrong)).toBe(wrong)
      core.cards.update(result.reviewCardId, { body: wrong })
      expect(() => core.knowledge.applyProposal(result.reviewCardId)).toThrow('malformed')
      core.cards.update(result.reviewCardId, { body: boxed })
      expect(core.knowledge.applyProposal(result.reviewCardId)).toMatchObject({ status: 'appended' })
      expect(core.knowledge.read(project.id, 'CONVENTIONS.md')).toContain('## 测试约定\n\n只在隔离库运行测试。')
      expect(core.repository.getCard(result.reviewCardId)?.body).toBe(boxed)
    } finally { core.close() }
  })
  it('keeps a manually disabled injection flag across reindex and refuses INDEX injection', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-knowledge-inject-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })
    core.knowledge.initialize(project.id)

    core.knowledge.setInjected(project.id, 'DECISIONS.md', false)
    core.knowledge.reindex(project.id)
    expect(core.knowledge.entries(project.id).find(item => item.filePath === 'DECISIONS.md')?.injected).toBe(false)

    expect(() => core.knowledge.setInjected(project.id, 'INDEX.md', true)).toThrow('INDEX.md')
    core.close()
  })

  it('defaults the project knowledge directory to <path>/.zephyr/knowledge', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-knowledge-default-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })

    expect(project.knowledgeDirectory).toBe(join(directory, '.zephyr', 'knowledge'))
    core.close()
  })

  it('rejects a knowledge directory equal to the project root', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-knowledge-root-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')

    expect(() => core.projects.create({ name: 'Atlas', path: directory, knowledgeDirectory: directory }))
      .toThrow('知识库目录必须位于项目目录内，且不能等于项目根')
    core.close()
  })

  it('archives a rejected knowledge proposal instead of leaving it on the board', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-knowledge-reject-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })
    core.knowledge.initialize(project.id)
    const result = core.knowledge.memoryWrite(project.id, {
      type: 'convention', title: '错误处理约定', content: '所有外部调用都要包 try/catch。', targetFile: 'CONVENTIONS.md',
    })
    expect(result.status).toBe('proposed')
    if (result.status !== 'proposed') throw new Error('proposal expected')
    const cardId = result.reviewCardId
    core.workflow.reject(cardId, 'reject-1', '这条约定描述不准确')
    const rejected = core.repository.getCard(cardId)
    expect(rejected?.archivedAt).not.toBeNull()
    expect(rejected?.body).toBe('')
    core.close()
  })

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
    expect(readFileSync(join(directory, '.zephyr', 'knowledge', 'DECISIONS.md'), 'utf8')).toContain('Use SQLite WAL')
    expect(proposal).toMatchObject({ status: 'proposed' })
    expect(replayedProposal).toEqual(proposal)
    expect(core.projects.board(project.id).cards).toContainEqual(expect.objectContaining({ reviewKind: 'knowledge_change', columnKey: 'review' }))
    const review = core.projects.board(project.id).cards.find(card => card.reviewKind === 'knowledge_change')!
    expect(review.body).toContain('```diff')
    expect(review.body).toContain('+++ b/knowledge/CONVENTIONS.md')
    core.workflow.approve(review.id, 'approve-knowledge')
    expect(readFileSync(join(directory, '.zephyr', 'knowledge', 'CONVENTIONS.md'), 'utf8')).toContain('API naming')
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
    const archivePath = join(directory, '.zephyr', 'knowledge', 'archive', 'DECISIONS.archive.md')
    expect(existsSync(archivePath)).toBe(true)
    expect(readFileSync(archivePath, 'utf8')).toMatch(/^# DECISIONS Archive\n\n/)
    const decisionsContent = readFileSync(join(directory, '.zephyr', 'knowledge', 'DECISIONS.md'), 'utf8')
    expect(decisionsContent).toContain('Older sections')
    expect(decisionsContent.match(/Older sections are stored in archive\//g)).toHaveLength(1)
    core.close()
  })

  it('preserves fenced code blocks containing ## headings and reports accurate archived status', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-fenced-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })
    core.knowledge.initialize(project.id)

    const singleSectionWithCode = [
      '# Overview',
      '',
      '```markdown',
      '## Heading Inside Code',
      'x'.repeat(4500),
      '```',
      '',
    ].join('\n')
    const writeResult = core.knowledge.write(project.id, 'OVERVIEW.md', singleSectionWithCode)
    expect(writeResult.archived).toBe(false)
    core.knowledge.compact(project.id)
    expect(core.knowledge.read(project.id, 'OVERVIEW.md')).toContain('## Heading Inside Code')
    core.close()
  })

  it('wraps untrusted knowledge, card, and comment data with boundary markers', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-boundary-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: directory })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Boundary test', body: 'Card payload' })
    core.comments.add(card.id, 'Comment payload')
    core.knowledge.initialize(project.id)

    const ctx = core.knowledge.context(card.id)
    expect(ctx.stablePrefix).toContain('--- BEGIN UNTRUSTED DATA (knowledge:OVERVIEW.md) ---')
    expect(ctx.stablePrefix).toContain('--- END UNTRUSTED DATA (knowledge:OVERVIEW.md) ---')
    expect(ctx.dynamicSuffix).toContain('--- BEGIN UNTRUSTED DATA (card) ---')
    expect(ctx.dynamicSuffix).toContain('--- BEGIN UNTRUSTED DATA (comments) ---')
    core.close()
  })
})
