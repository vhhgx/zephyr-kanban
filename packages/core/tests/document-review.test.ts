import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError } from '../src/index.js'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

/**
 * 夹具需要真的造一个符号链接。Windows 默认不给普通用户 SeCreateSymbolicLinkPrivilege
 * （要开发者模式或管理员），symlinkSync 会抛 EPERM；这类主机上没有可替代的夹具，
 * 直接跳过该用例，而不是把环境限制算成代码失败（Linux/macOS CI 仍覆盖）。
 */
const canCreateSymlinks = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'zephyr-symlink-probe-'))
  try {
    writeFileSync(join(probe, 'target.txt'), 'probe')
    symlinkSync(join(probe, 'target.txt'), join(probe, 'link.txt'))
    return true
  } catch {
    return false
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
})()

describe('DocumentReviewService', () => {
  it('never exposes knowledge files even when the document root covers the project', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-knowledge-'))
    directories.push(projectPath)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: projectPath })
    core.knowledge.initialize(project.id)
    // 把项目根（含 .zephyr/knowledge）加为文档根
    core.documents.addRoot(project.id, '项目根', projectPath)
    // 排除工具私有区（.zephyr/worktrees）不得连带吞掉项目内的普通文档
    mkdirSync(join(projectPath, 'docs'), { recursive: true })
    writeFileSync(join(projectPath, 'docs', 'guide.md'), '# Guide\n')

    const files = core.documents.files(project.id).map(file => file.path)
    expect(files).toContain(join(projectPath, 'docs', 'guide.md'))
    expect(files.some(path => path.includes('.zephyr'))).toBe(false)

    // 直接对知识文件发起审阅也要被拒绝
    expect(() => core.documents.startReview(project.id, join(projectPath, '.zephyr', 'knowledge', 'OVERVIEW.md')))
      .toThrow('知识库文件不参与文档审阅')
    core.close()
  })

  it('refreshes a remote review by replacing its content and re-anchoring annotations', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-remote-refresh-'))
    directories.push(projectPath)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Remote', path: projectPath })
    core.knowledge.initialize(project.id)
    const first = '# 远程文档\n\n旧内容在这里。\n'
    const detail = core.documents.startReviewFromContent(project.id, 'remote.md', first, 'https://example.com/spec.md')
    expect(core.repository.getDocumentReview(detail.review.id)?.sourceUrl).toBe('https://example.com/spec.md')
    const at = first.indexOf('旧内容在这里')
    core.documents.annotate(detail.review.id, {
      startOffset: at, endOffset: at + '旧内容在这里'.length,
      quote: '旧内容在这里', sourceText: '旧内容在这里', comment: '需要更新',
    })

    const updated = core.documents.refreshWithContent(detail.review.id, '# 远程文档\n\n前缀。\n\n新内容在这里。\n')
    expect(updated.markdown).toContain('新内容在这里')
    expect(core.repository.getCard(detail.review.cardId)?.body).toContain('新内容在这里')
    // 旧批注在新正文里找不到 → 保持原样（前端会标失锚），不会指向错误位置
    const annotation = updated.annotations[0]!
    expect(updated.markdown.slice(annotation.startOffset, annotation.endOffset)).not.toBe('旧内容在这里')
    core.close()
  })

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

  it('keeps an approved review approved when refreshing unchanged content', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-refresh-project-'))
    const documentPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-refresh-root-'))
    directories.push(projectPath, documentPath)
    const filePath = join(documentPath, 'stable.md')
    writeFileSync(filePath, '# 稳定内容\n')
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Refresh', path: projectPath })
    core.documents.addRoot(project.id, 'Docs', documentPath)
    const detail = core.documents.startReview(project.id, filePath)
    core.workflow.approve(detail.review.cardId, 'approve-stable')
    expect(core.repository.getDocumentReview(detail.review.id)?.status).toBe('approved')

    // 正文没变：刷新不得把批准状态无声抹掉
    core.documents.refresh(detail.review.id)
    expect(core.repository.getDocumentReview(detail.review.id)?.status).toBe('approved')

    // 正文变了：旧批准对新内容无效，必须回到 reviewing
    writeFileSync(filePath, '# 内容已改\n')
    core.documents.refresh(detail.review.id)
    expect(core.repository.getDocumentReview(detail.review.id)?.status).toBe('reviewing')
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

  it('rejects the knowledge directory and its subdirectories as document roots', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-root-knowledge-'))
    directories.push(projectPath)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: projectPath })
    core.knowledge.initialize(project.id)
    mkdirSync(join(projectPath, '.zephyr', 'knowledge', 'archive'), { recursive: true })

    expect(() => core.documents.addRoot(project.id, 'K', join(projectPath, '.zephyr', 'knowledge')))
      .toThrow('知识库目录不能作为文档根')
    expect(() => core.documents.addRoot(project.id, 'K', join(projectPath, '.zephyr', 'knowledge', 'archive')))
      .toThrow('知识库目录不能作为文档根')
    // 新建项目会自动挂 <项目>/docs 一条，这里只关心没有落在 .zephyr 下的文档根
    expect(core.documents.roots(project.id).some(root => root.path.startsWith(join(projectPath, '.zephyr')))).toBe(false)
    core.close()
  })

  it('rejects the worktrees directory as a document root', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-root-worktrees-'))
    directories.push(projectPath)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: projectPath })
    mkdirSync(join(projectPath, '.zephyr', 'worktrees'), { recursive: true })

    expect(() => core.documents.addRoot(project.id, 'W', join(projectPath, '.zephyr', 'worktrees')))
      .toThrow('工作树目录不能作为文档根')
    expect(core.documents.roots(project.id).some(root => root.path.startsWith(join(projectPath, '.zephyr')))).toBe(false)
    core.close()
  })

  it('keeps worktree Markdown out of the review surface', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-worktree-'))
    directories.push(projectPath)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Atlas', path: projectPath })
    core.knowledge.initialize(project.id)
    // 手工造出工作树目录结构（不真的建 git worktree）：工作树里带有项目检出副本
    const worktreeDir = join(projectPath, '.zephyr', 'worktrees', 'feat-x')
    mkdirSync(join(worktreeDir, 'docs'), { recursive: true })
    writeFileSync(join(worktreeDir, 'docs', 'spec.md'), '# Spec\n')
    mkdirSync(join(projectPath, 'docs'), { recursive: true })
    writeFileSync(join(projectPath, 'docs', 'guide.md'), '# Guide\n')

    core.documents.addRoot(project.id, '项目根', projectPath)
    const files = core.documents.files(project.id).map(file => file.path)
    expect(files.some(path => path.includes('worktrees'))).toBe(false)
    expect(files).toContain(join(projectPath, 'docs', 'guide.md'))
    // 直接对工作树内的文档发起审阅也要被拒绝
    expect(() => core.documents.startReview(project.id, join(worktreeDir, 'docs', 'spec.md')))
      .toThrow('工作树文件不参与文档审阅')
    core.close()
  })

  it.skipIf(!canCreateSymlinks)('rejects Markdown symlinks that resolve outside the configured root', () => {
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

  it('deduplicates files across nested roots and ignores hidden/build directories', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-dedup-project-'))
    directories.push(projectPath)
    mkdirSync(join(projectPath, 'docs', 'sub'), { recursive: true })
    mkdirSync(join(projectPath, 'dist'), { recursive: true })
    mkdirSync(join(projectPath, '.hidden'), { recursive: true })
    const docFile = join(projectPath, 'docs', 'sub', 'guide.md')
    writeFileSync(docFile, '# Guide\n')
    writeFileSync(join(projectPath, 'dist', 'out.md'), '# Built\n')
    writeFileSync(join(projectPath, '.hidden', 'secret.md'), '# Hidden\n')

    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Dedup', path: projectPath })
    core.documents.addRoot(project.id, 'Project', projectPath)
    core.documents.addRoot(project.id, 'SubDocs', join(projectPath, 'docs', 'sub'))

    const files = core.documents.files(project.id).map(file => file.path)
    expect(files.filter(path => path === docFile)).toHaveLength(1)
    expect(files.some(path => path.includes('dist') || path.includes('.hidden'))).toBe(false)
    core.close()
  })

  it('forbids modifying annotations after a document review is approved', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-approved-lock-'))
    const docRoot = mkdtempSync(join(tmpdir(), 'zephyr-doc-approved-root-'))
    directories.push(projectPath, docRoot)
    const filePath = join(docRoot, 'spec.md')
    const markdown = '# Spec\n\nBody text.'
    writeFileSync(filePath, markdown)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Lock', path: projectPath })
    core.documents.addRoot(project.id, 'Docs', docRoot)
    const detail = core.documents.startReview(project.id, filePath)
    const start = markdown.indexOf('Body')
    const annotation = core.documents.annotate(detail.review.id, {
      startOffset: start, endOffset: start + 'Body'.length, quote: 'Body', comment: 'Check wording',
    })
    core.documents.resolveAnnotation(detail.review.id, annotation.id, true)
    core.workflow.approve(detail.review.cardId, 'approve-lock')

    expect(() => core.documents.resolveAnnotation(detail.review.id, annotation.id, false))
      .toThrow('Approved reviews cannot modify annotations')
    core.close()
  })

  it('disambiguates repeated quotes accurately even when contextBefore is empty', () => {
    const projectPath = mkdtempSync(join(tmpdir(), 'zephyr-doc-reanchor-empty-'))
    const docRoot = mkdtempSync(join(tmpdir(), 'zephyr-doc-reanchor-empty-root-'))
    directories.push(projectPath, docRoot)
    const filePath = join(docRoot, 'dup.md')
    writeFileSync(filePath, 'TOKEN after-first\n\nTOKEN after-second\n')
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Disambiguate', path: projectPath })
    core.documents.addRoot(project.id, 'Docs', docRoot)
    const detail = core.documents.startReview(project.id, filePath)
    // 批注位于文档开头（contextBefore === ''），contextAfter === ' after-first\n\nTOKEN after-second\n'
    const annotation = core.documents.annotate(detail.review.id, {
      startOffset: 0, endOffset: 5, quote: 'TOKEN', comment: 'First token',
    })

    // 前部插入新内容，使原 offset 失效并包含干扰项 TOKEN other
    const updatedText = 'Intro\n\nTOKEN other\n\nPrefix\nTOKEN after-first\n\nTOKEN after-second\n'
    writeFileSync(filePath, updatedText)
    core.documents.refresh(detail.review.id)

    const refreshed = core.documents.detail(detail.review.id).annotations.find(item => item.id === annotation.id)!
    expect(updatedText.slice(refreshed.startOffset, refreshed.endOffset + 12)).toBe('TOKEN after-first')
    core.close()
  })
})
