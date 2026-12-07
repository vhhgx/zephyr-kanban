import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { CardService } from './card-service.js'
import type { CommentService } from './comment-service.js'
import { worktreesDirectoryFor } from './project-layout.js'
import type { ServiceDependencies } from './project-service.js'
import type { DocumentAnnotation, DocumentFile, DocumentReview, DocumentRoot } from '../domain/document.js'
import { DomainError, invariant } from '../domain/errors.js'
import type { Project } from '../domain/project.js'
import type { KanbanRepository } from '../storage/repositories.js'

const MAX_WALK_FILES = 2_000
const MAX_WALK_DIRS = 5_000
const MAX_WALK_DEPTH = 12
const IGNORED_WALK_DIRS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  '.venv',
  '.next',
  '.cache',
  'dist',
  'build',
  'target',
  'vendor',
])

export interface DocumentReviewDetail {
  readonly review: DocumentReview
  readonly markdown: string
  readonly annotations: readonly DocumentAnnotation[]
}

export class DocumentReviewService {
  private readonly id: () => string
  private readonly now: () => number

  constructor(
    private readonly repository: KanbanRepository,
    private readonly cards: CardService,
    private readonly comments: CommentService,
    dependencies: ServiceDependencies = {},
  ) {
    this.id = dependencies.id ?? randomUUID
    this.now = dependencies.now ?? Date.now
  }

  roots(projectId: string): readonly DocumentRoot[] {
    this.requireProject(projectId)
    return this.repository.listDocumentRoots(projectId)
  }

  addRoot(projectId: string, label: string, path: string, options: { create?: boolean } = {}): DocumentRoot {
    const project = this.requireProject(projectId)
    invariant(label.trim().length > 0 && label.trim().length <= 80, 'validation', 'Document root label is invalid')
    invariant(isAbsolute(path), 'validation', 'Document root path must be absolute')
    const normalized = resolve(path)
    // 工具私有区不参与文档审阅：整体挂载与子目录挂载都要拒绝（否则隔离可被绕过）。
    invariant(!this.insideKnowledgeDirectory(project, normalized), 'validation', '知识库目录不能作为文档根', { path: normalized })
    invariant(!this.insideWorktreesDirectory(project, normalized), 'validation', '工作树目录不能作为文档根', { path: normalized })
    // 显式带 create: true 的调用方允许自动创建目录（目前只有测试和项目创建流程之外的直接 API 调用会用到）；手动添加仍要求目录已存在，防止路径笔误。
    if (options.create === true) mkdirSync(normalized, { recursive: true })
    let realNormalized: string
    try {
      invariant(statSync(normalized).isDirectory(), 'validation', 'Document root must be a directory')
      realNormalized = realpathSync(normalized)
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw new DomainError('validation', 'Document root does not exist', { path: normalized })
    }
    // 符号链接解引用后再次校验工具私有区，彻底封堵通过 symlink 挂载 .zephyr/knowledge 或 .zephyr/worktrees。
    invariant(!this.insideKnowledgeDirectory(project, realNormalized), 'validation', '知识库目录不能作为文档根', { path: normalized })
    invariant(!this.insideWorktreesDirectory(project, realNormalized), 'validation', '工作树目录不能作为文档根', { path: normalized })
    try {
      return this.repository.insertDocumentRoot({
        id: this.id(),
        projectId,
        label: label.trim(),
        path: normalized,
        createdAt: this.now(),
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        throw new DomainError('conflict', 'Document root is already configured', { path: normalized })
      }
      throw error
    }
  }

  removeRoot(projectId: string, rootId: string): void {
    const root = this.repository.listDocumentRoots(projectId).find(item => item.id === rootId)
    if (root === undefined) throw new DomainError('not_found', 'Document root not found', { rootId })
    this.repository.deleteDocumentRoot(rootId)
  }

  files(projectId: string): readonly DocumentFile[] {
    const project = this.requireProject(projectId)
    const roots = this.repository.listDocumentRoots(projectId)
    const files: DocumentFile[] = []
    const seen = new Set<string>()
    for (const root of roots) {
      // 知识库（project.knowledgeDirectory，默认 .zephyr/knowledge）与工作树（<项目>/.zephyr/worktrees，内含项目检出副本）
      // 同属工具私有区：即使文档根覆盖到它们，其文件也不进入审阅面；walk 直接跳过整棵子树。
      for (const filePath of this.walk(root.path, candidate => this.isToolPrivatePath(project, candidate))) {
        if (this.isToolPrivatePath(project, filePath)) continue
        const dedupKey = this.normalizeForCompare(filePath)
        if (seen.has(dedupKey)) continue
        let stats
        try {
          stats = statSync(filePath)
        } catch {
          continue
        }
        seen.add(dedupKey)
        const review = this.repository.latestDocumentReview(projectId, filePath)
        files.push({
          rootId: root.id,
          path: filePath,
          relativePath: relative(root.path, filePath),
          title: basename(filePath, extname(filePath)),
          size: stats.size,
          updatedAt: Math.floor(stats.mtimeMs),
          reviewId: review?.id ?? null,
          reviewStatus: review?.status ?? null,
        })
      }
    }
    return files.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  }

  /** 只读预览已配置文档根下的 Markdown 文件，不创建审阅卡与待确认项。 */
  readDocument(projectId: string, filePath: string): { readonly path: string; readonly markdown: string } {
    const normalized = resolve(filePath)
    const markdown = this.readConfiguredFile(projectId, normalized)
    return { path: normalized, markdown }
  }

  startReview(projectId: string, filePath: string): DocumentReviewDetail {
    const markdown = this.readConfiguredFile(projectId, filePath)
    const normalized = resolve(filePath)
    const hash = this.hash(markdown)
    const latest = this.repository.latestDocumentReview(projectId, normalized)
    if (latest !== null && latest.status !== 'approved' && latest.contentHash === hash) return this.detail(latest.id)
    const project = this.requireProject(projectId)
    const card = this.cards.create({
      projectId,
      type: 'requirement',
      title: `文档审阅｜${project.name}｜${basename(normalized)}`,
      body: markdown,
      acceptanceCriteria: '所有选区批注均已处理，文档内容已复核并由人工确认。',
      columnKey: 'review',
      reviewKind: 'document',
      priority: 'medium',
      tags: ['文档审阅', project.name],
    }, 'system')
    const now = this.now()
    const review = this.repository.insertDocumentReview({
      id: this.id(),
      projectId,
      cardId: card.id,
      filePath: normalized,
      contentHash: hash,
      status: 'reviewing',
      createdAt: now,
      updatedAt: now,
    })
    return { review, markdown, annotations: [] }
  }

  detail(reviewId: string): DocumentReviewDetail {
    const review = this.requireReview(reviewId)
    if (review.filePath.startsWith('card:')) {
      const card = this.repository.getCard(review.cardId)
      if (card === null) throw new DomainError('not_found', 'Review source card not found')
      return { review, markdown: card.body, annotations: this.repository.listDocumentAnnotations(review.id) }
    }
    return {
      review,
      markdown: this.readConfiguredFile(review.projectId, review.filePath),
      annotations: this.repository.listDocumentAnnotations(review.id),
    }
  }

  /**
   * 刷新审阅：正文变了才回退到 `reviewing`（旧批准对新内容无效）。正文没变时保持原状态 ——
   * 否则对已批准的文件点一次「刷新」就会把批准状态无声抹掉。
   */
  private applyRefreshedContent(review: DocumentReview, markdown: string): void {
    const hash = this.hash(markdown)
    if (hash === review.contentHash) return
    this.repository.updateDocumentReview(review.id, 'reviewing', hash, this.now())
  }

  refresh(reviewId: string): DocumentReviewDetail {
    const review = this.requireReview(reviewId)
    const markdown = review.filePath.startsWith('card:')
      ? this.repository.getCard(review.cardId)?.body ?? ''
      : this.readConfiguredFile(review.projectId, review.filePath)
    this.cards.update(review.cardId, { body: markdown }, 'system')
    this.applyRefreshedContent(review, markdown)
    this.reanchorAnnotations(review.id, markdown)
    return this.detail(review.id)
  }

  /**
   * 文档改动后按「quote + 前后文」重新定位未解决批注：
   * 唯一命中 → 更新 offset；多处命中 → 用上下文择优；找不到 → 保持原样（前端会标为失锚）。
   */
  private reanchorAnnotations(reviewId: string, markdown: string): void {
    const now = this.now()
    for (const annotation of this.repository.listDocumentAnnotations(reviewId)) {
      if (annotation.status !== 'open') continue
      const current = markdown.slice(annotation.startOffset, annotation.endOffset)
      if (current === annotation.quote) continue
      const occurrences: number[] = []
      let index = markdown.indexOf(annotation.quote)
      while (index >= 0) {
        occurrences.push(index)
        index = markdown.indexOf(annotation.quote, index + 1)
      }
      if (occurrences.length === 0) continue
      const best = occurrences.length === 1
        ? occurrences[0]!
        : occurrences.reduce((left, right) => {
          const score = (at: number): number =>
            (annotation.contextBefore !== null && annotation.contextBefore !== ''
              && markdown.slice(Math.max(0, at - annotation.contextBefore.length), at).endsWith(annotation.contextBefore) ? 1 : 0)
            + (annotation.contextAfter !== null && annotation.contextAfter !== ''
              && markdown.slice(at + annotation.quote.length, at + annotation.quote.length + annotation.contextAfter.length).startsWith(annotation.contextAfter) ? 1 : 0)
          return score(right) > score(left) ? right : left
        })
      this.repository.updateDocumentAnnotationOffsets(annotation.id, best, best + annotation.quote.length, now)
    }
  }

  startReviewFromContent(projectId: string, title: string, content: string, sourceUrl?: string | null): DocumentReviewDetail {
    const project = this.requireProject(projectId)
    const card = this.cards.create({ projectId, type: 'requirement', title: `文档审阅｜${project.name}｜${title}`, body: content, acceptanceCriteria: '文档内容已复核并由人工确认。', columnKey: 'review', reviewKind: 'document', priority: 'medium', tags: ['文档审阅', project.name] }, 'system')
    const review = this.createCardReview(card.id, projectId, content, sourceUrl ?? null)
    return { review, markdown: content, annotations: [] }
  }

  annotate(reviewId: string, input: {
    startOffset: number
    endOffset: number
    quote: string
    sourceText?: string
    comment: string
  }): DocumentAnnotation {
    return this.repository.transaction(() => {
      const review = this.requireReview(reviewId)
      invariant(review.status !== 'approved', 'conflict', 'Approved reviews cannot receive new annotations')
      // card 型审阅（需求转文档/导入/远程文档）的正文在卡片上，与 detail/refresh 同口径。
      const markdown = review.filePath.startsWith('card:')
        ? this.repository.getCard(review.cardId)?.body ?? ''
        : this.readConfiguredFile(review.projectId, review.filePath)
      invariant(this.hash(markdown) === review.contentHash, 'conflict', 'Document changed; refresh the review before commenting')
      invariant(Number.isInteger(input.startOffset) && Number.isInteger(input.endOffset), 'validation', 'Annotation offsets are invalid')
      invariant(input.startOffset >= 0 && input.endOffset > input.startOffset && input.endOffset <= markdown.length, 'validation', 'Annotation range is invalid')
      const sourceText = markdown.slice(input.startOffset, input.endOffset)
      invariant((input.sourceText ?? input.quote) === sourceText, 'conflict', 'Selected text no longer matches the document')
      invariant(input.quote.trim().length > 0 && input.quote.length <= 16_384, 'validation', 'Selected quote is invalid')
      const comment = input.comment.trim()
      invariant(comment.length > 0 && comment.length <= 4_000, 'validation', 'Annotation comment is invalid')
      const now = this.now()
      const annotation = this.repository.insertDocumentAnnotation({
        id: this.id(),
        contextBefore: markdown.slice(Math.max(0, input.startOffset - 40), input.startOffset),
        contextAfter: markdown.slice(input.endOffset, input.endOffset + 40),
        reviewId,
        startOffset: input.startOffset,
        endOffset: input.endOffset,
        quote: input.quote,
        comment,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      })
      const docName = review.filePath.startsWith('card:')
        ? (this.repository.getCard(review.cardId)?.title.trim() || '文档')
        : (review.filePath.split(/[\\/]/).filter(Boolean).pop() ?? review.filePath)
      const lineRange = formatLineRange(markdown, input.startOffset, input.endOffset)
      this.comments.add(review.cardId, [
        `[文档选区批注] ${docName}:${lineRange}`,
        `> ${input.quote}`,
        '',
        comment,
      ].join('\n'))
      return annotation
    })
  }

  resolveAnnotation(reviewId: string, annotationId: string, resolved: boolean): DocumentAnnotation {
    const review = this.requireReview(reviewId)
    invariant(review.status !== 'approved', 'conflict', 'Approved reviews cannot modify annotations')
    const existing = this.repository.listDocumentAnnotations(reviewId).find(item => item.id === annotationId)
    if (existing === undefined) throw new DomainError('not_found', 'Document annotation not found', { annotationId })
    return this.repository.updateDocumentAnnotation(annotationId, resolved ? 'resolved' : 'open', this.now())
  }

  approveByCard(cardId: string): DocumentReview {
    const review = this.repository.getDocumentReviewByCard(cardId)
    if (review === null) throw new DomainError('not_found', 'Document review not found', { cardId })
    invariant(
      this.repository.listDocumentAnnotations(review.id).every(annotation => annotation.status === 'resolved'),
      'conflict',
      'Resolve all document annotations before approval',
    )
    // 两类审阅都必须重算正文 hash：正文被改动后不得直接批准（与文件型一致）。
    const markdown = review.filePath.startsWith('card:')
      ? this.repository.getCard(review.cardId)?.body ?? ''
      : this.readConfiguredFile(review.projectId, review.filePath)
    invariant(this.hash(markdown) === review.contentHash, 'conflict', 'Document changed; refresh the review before approval')
    return this.repository.updateDocumentReview(review.id, 'approved', this.hash(markdown), this.now())
  }

  /** 远程/导入文档刷新：用新抓取的正文替换卡片内容并重算 hash + 重锚批注。 */
  refreshWithContent(reviewId: string, markdown: string): DocumentReviewDetail {
    const review = this.requireReview(reviewId)
    this.cards.update(review.cardId, { body: markdown }, 'system')
    this.applyRefreshedContent(review, markdown)
    this.reanchorAnnotations(review.id, markdown)
    return this.detail(review.id)
  }

  createCardReview(cardId: string, projectId: string, content: string, sourceUrl: string | null = null): DocumentReview {
    const now = this.now()
    return this.repository.insertDocumentReview({
      id: this.id(), projectId, cardId, filePath: `card:${cardId}`,
      sourceUrl, contentHash: this.hash(content), status: 'reviewing', createdAt: now, updatedAt: now,
    })
  }

  requestChangesByCard(cardId: string): DocumentReview {
    const review = this.repository.getDocumentReviewByCard(cardId)
    if (review === null) throw new DomainError('not_found', 'Document review not found', { cardId })
    return this.repository.updateDocumentReview(review.id, 'changes_requested', review.contentHash, this.now())
  }

  private normalizeForCompare(path: string): string {
    const resolved = resolve(path)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  private tryRealpath(path: string): string {
    try {
      return realpathSync(path)
    } catch {
      return resolve(path)
    }
  }

  /** 路径是否落在指定目录内（含目录自身）。Windows 上统一按小写比较防止大小写绕过。 */
  private under(directory: string, filePath: string): boolean {
    const root = this.normalizeForCompare(directory)
    const candidate = this.normalizeForCompare(filePath)
    return candidate === root || candidate.startsWith(`${root}${sep}`)
  }

  /** 路径是否落在项目知识目录内（隔离判定，同时比对符号链接解引用后的真实路径）。 */
  private insideKnowledgeDirectory(project: Project | null, filePath: string): boolean {
    if (project === null) return false
    return this.under(project.knowledgeDirectory, filePath)
      || this.under(this.tryRealpath(project.knowledgeDirectory), filePath)
  }

  /**
   * 工作树目录是工具私有区：卡片工作树里带有项目（含知识库与 docs）的检出副本，
   * 不能进入文档审阅面（否则文档根为项目根时会重复列出工作树内的 Markdown）。
   */
  private insideWorktreesDirectory(project: Project | null, filePath: string): boolean {
    if (project === null) return false
    const worktreesDir = worktreesDirectoryFor(project.path)
    const realProjectWorktreesDir = worktreesDirectoryFor(this.tryRealpath(project.path))
    return this.under(worktreesDir, filePath)
      || this.under(this.tryRealpath(worktreesDir), filePath)
      || this.under(realProjectWorktreesDir, filePath)
  }

  /** 工具私有路径（知识库或工作树）。 */
  private isToolPrivatePath(project: Project | null, filePath: string): boolean {
    return this.insideKnowledgeDirectory(project, filePath) || this.insideWorktreesDirectory(project, filePath)
  }

  private readConfiguredFile(projectId: string, filePath: string): string {
    const project = this.repository.getProject(projectId)
    invariant(!this.insideKnowledgeDirectory(project, filePath), 'validation', '知识库文件不参与文档审阅')
    invariant(!this.insideWorktreesDirectory(project, filePath), 'validation', '工作树文件不参与文档审阅')
    const normalized = resolve(filePath)
    invariant(['.md', '.mdx'].includes(extname(normalized).toLowerCase()), 'validation', 'Only Markdown documents can be reviewed')
    let realCandidate: string
    try {
      realCandidate = realpathSync(normalized)
    } catch {
      throw new DomainError('not_found', 'Document file not found', { filePath: normalized })
    }
    // 符号链接解引用后再次校验工具私有区，防止通过 symlink 逃逸读取知识库或工作树文件。
    invariant(!this.insideKnowledgeDirectory(project, realCandidate), 'validation', '知识库文件不参与文档审阅')
    invariant(!this.insideWorktreesDirectory(project, realCandidate), 'validation', '工作树文件不参与文档审阅')
    const root = this.repository.listDocumentRoots(projectId).find(item => {
      try { return this.inside(realpathSync(item.path), realCandidate) }
      catch { return false }
    })
    if (root === undefined) throw new DomainError('forbidden', 'Document is outside configured roots', { filePath: normalized })
    try { return readFileSync(realCandidate, 'utf8') }
    catch { throw new DomainError('not_found', 'Document file not found', { filePath: normalized }) }
  }

  /** 遍历目录收集 Markdown；`skip` 命中的目录整棵不进入（工具私有区）。 */
  private walk(root: string, skip: (path: string) => boolean = () => false): readonly string[] {
    const found: string[] = []
    let visitedDirs = 0
    const visit = (directory: string, depth: number): void => {
      if (found.length >= MAX_WALK_FILES || visitedDirs >= MAX_WALK_DIRS || depth > MAX_WALK_DEPTH) return
      visitedDirs += 1
      let entries
      try {
        entries = readdirSync(directory, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (IGNORED_WALK_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
          const path = resolve(directory, entry.name)
          if (skip(path)) continue
          visit(path, depth + 1)
        } else if (entry.isFile() && ['.md', '.mdx'].includes(extname(entry.name).toLowerCase())) {
          found.push(resolve(directory, entry.name))
        }
        if (found.length >= MAX_WALK_FILES || visitedDirs >= MAX_WALK_DIRS) break
      }
    }
    visit(root, 0)
    return found
  }

  private inside(root: string, candidate: string): boolean {
    const child = relative(this.normalizeForCompare(root), this.normalizeForCompare(candidate))
    return child === '' || (!child.startsWith(`..${sep}`) && child !== '..' && !isAbsolute(child))
  }

  private hash(content: string): string {
    return createHash('sha256').update(content).digest('hex')
  }

  private requireProject(projectId: string) {
    const project = this.repository.getProject(projectId)
    if (project === null) throw new DomainError('not_found', 'Project not found', { projectId })
    return project
  }

  private requireReview(reviewId: string): DocumentReview {
    const review = this.repository.getDocumentReview(reviewId)
    if (review === null) throw new DomainError('not_found', 'Document review not found', { reviewId })
    return review
  }
}

/** 将文档字符偏移区间转换为 1-based 行号表示（单行 `L12`，多行 `L12-15`）。 */
function formatLineRange(content: string, startOffset: number, endOffset: number): string {
  const startLine = content.slice(0, startOffset).split('\n').length
  const effectiveEnd = endOffset > startOffset ? endOffset - 1 : startOffset
  const endLine = content.slice(0, effectiveEnd).split('\n').length
  return startLine === endLine ? `L${startLine}` : `L${startLine}-${endLine}`
}
