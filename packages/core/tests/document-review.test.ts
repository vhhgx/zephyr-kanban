import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError } from '../src/index.js'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

describe('DocumentReviewService', () => {
  it('re-anchors open annotations after the document changes', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-reanchor-'))
    const documentPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-reanchor-root-'))
    directories.push(projectPath, documentPath)
    const filePath = join(documentPath, 'spec.md')
    const original = '# Spec\n\nThe API trusts all callers.\n'
    writeFileSync(filePath, original)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Docs', path: projectPath })
    core.documents.addRoot(project.id, 'Docs', documentPath)
    const detail = core.documents.startReview(project.id, filePath)
    const start = original.indexOf('trusts all callers')
    const annotation = core.documents.annotate(detail.review.id, {
      startOffset: start, endOffset: start + 'trusts all callers'.length,
      quote: 'trusts all callers', sourceText: 'trusts all callers', comment: '需要鉴权',
    })

    // 文档前部插入一段，offset 漂移
    writeFileSync(filePath, `# Spec\n\n前置说明。\n\nThe API trusts all callers.\n`)
    core.documents.refresh(detail.review.id)

    const refreshed = core.documents.detail(detail.review.id).annotations.find(item => item.id === annotation.id)!
    expect(refreshed.startOffset).toBeGreaterThan(annotation.startOffset)
    expect(core.documents.detail(detail.review.id).markdown.slice(refreshed.startOffset, refreshed.endOffset)).toBe('trusts all callers')
    core.close()
  })

  it('reviews Markdown from a configured external root with anchored comments', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-project-'))
    const documentPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-root-'))
    directories.push(projectPath, documentPath)
    mkdirSync(join(documentPath, 'architecture'))
    const filePath = join(documentPath, 'architecture', 'overview.md')
    const markdown = '# System\n\nThe API trusts all callers.'
    writeFileSync(filePath, markdown)
    let id = 0
    const core = createKanbanCore(':memory:', { id: () => `id-${++id}` })
    const project = core.projects.create({ name: 'Atlas', path: projectPath })
    core.documents.addRoot(project.id, 'Central docs', documentPath)

    const files = core.documents.files(project.id)
    expect(files).toEqual([expect.objectContaining({ relativePath: join('architecture', 'overview.md') })])
    const detail = core.documents.startReview(project.id, filePath)
    const quote = 'trusts all callers'
    const startOffset = markdown.indexOf(quote)
    const annotation = core.documents.annotate(detail.review.id, {
      startOffset,
      endOffset: startOffset + quote.length,
      quote,
      comment: 'Describe the authentication boundary.',
    })

    expect(core.comments.list(detail.review.cardId)[0]?.body).toContain('Describe the authentication boundary')
    expect(() => core.workflow.approve(detail.review.cardId, 'approve-before-resolve')).toThrow(DomainError)
    core.documents.resolveAnnotation(detail.review.id, annotation.id, true)
    core.workflow.approve(detail.review.cardId, 'approve-after-resolve')
    expect(core.repository.getDocumentReview(detail.review.id)?.status).toBe('approved')
    expect(core.repository.getCard(detail.review.cardId)?.columnKey).toBe('done')
    core.close()
  })

  it('rejects selections after the source document changed', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-conflict-project-'))
    const documentPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-conflict-root-'))
    directories.push(projectPath, documentPath)
    const filePath = join(documentPath, 'spec.md')
    writeFileSync(filePath, 'Original text')
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Conflict', path: projectPath })
    core.documents.addRoot(project.id, 'Specs', documentPath)
    const detail = core.documents.startReview(project.id, filePath)
    writeFileSync(filePath, 'Changed text')

    expect(() => core.documents.annotate(detail.review.id, {
      startOffset: 0, endOffset: 8, quote: 'Original', comment: 'Update this',
    })).toThrowError(/Document changed/)
    core.close()
  })

  it('anchors a rendered selection to its exact Markdown source slice', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-source-project-'))
    const documentPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-source-root-'))
    directories.push(projectPath, documentPath)
    const filePath = join(documentPath, 'formatted.md')
    const markdown = 'Use **workspace-write** for implementation.'
    writeFileSync(filePath, markdown)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Formatted', path: projectPath })
    core.documents.addRoot(project.id, 'Docs', documentPath)
    const detail = core.documents.startReview(project.id, filePath)
    const sourceText = 'Use **workspace-write'

    const annotation = core.documents.annotate(detail.review.id, {
      startOffset: 0,
      endOffset: sourceText.length,
      quote: 'Use workspace-write',
      sourceText,
      comment: 'Clarify why this permission is required.',
    })

    expect(annotation.quote).toBe('Use workspace-write')
    core.close()
  })

  it('requires a refresh before approving a document changed on disk', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-approval-project-'))
    const documentPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-approval-root-'))
    directories.push(projectPath, documentPath)
    const filePath = join(documentPath, 'approval.md')
    writeFileSync(filePath, 'Reviewed content')
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Approval', path: projectPath })
    core.documents.addRoot(project.id, 'Docs', documentPath)
    const detail = core.documents.startReview(project.id, filePath)
    writeFileSync(filePath, 'Unreviewed replacement')

    expect(() => core.workflow.approve(detail.review.cardId, 'approve-stale-document'))
      .toThrow('refresh the review before approval')
    core.close()
  })

  it('creates the document root directory only when create is explicit', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-project-'))
    const documentPath = join(mkdtempSync(join(tmpdir(), 'zephyr-doc-root-')), 'not-exists-yet')
    directories.push(projectPath)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: projectPath })

    expect(() => core.documents.addRoot(project.id, 'Docs', documentPath)).toThrow('Document root does not exist')
    const root = core.documents.addRoot(project.id, 'Docs', documentPath, { create: true })
    expect(statSync(documentPath).isDirectory()).toBe(true)
    expect(root.path).toBe(documentPath)
    core.close()
  })

  it('rejects Markdown symlinks that resolve outside the configured root', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-link-project-'))
    const rootPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-link-root-'))
    const outsidePath = mkdtempSync(join(tmpdir(), 'zephyr-doc-link-outside-'))
    directories.push(projectPath, rootPath, outsidePath)
    const outsideFile = join(outsidePath, 'secret.md')
    const linkedFile = join(rootPath, 'linked.md')
    writeFileSync(outsideFile, '# Secret\n\noutside root')
    symlinkSync(outsideFile, linkedFile)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Links', path: projectPath })
    core.documents.addRoot(project.id, 'Docs', rootPath)

    expect(() => core.documents.startReview(project.id, linkedFile)).toThrow('outside configured roots')
    core.close()
  })
})
