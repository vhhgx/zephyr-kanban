import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Card, type BoardAction, type BoardActionResult } from '../domain/card.js'
import { canRecheckFinding } from '../domain/state-machine.js'
import { DomainError, invariant } from '../domain/errors.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { CardService } from './card-service.js'
import type { CommentService } from './comment-service.js'
import type { GitService } from './git-service.js'
import { assertGitIdle } from './git/runner.js'
import { git } from './verification.js'
import { entries, label, readText, relativeFile } from './refactor-files.js'
import { wrapUntrustedData } from './knowledge-service.js'

interface Context {
  repo: KanbanRepository
  cards: CardService
  comments: CommentService
  git: GitService
  id: () => string
  managed: () => boolean
  onVerified?: () => void
  createAcceptance: (id: string) => Card
  analyze: (
    card: Card,
    cwd: string,
    prompt: string,
    apply: (answer: string) => BoardActionResult,
  ) => Promise<BoardActionResult>
}

function block(text: string, name: string): unknown {
  const parts = text.split('<<<' + name + '>>>')
  const content = parts[1]?.split('<<<END_' + name + '>>>')
  invariant(parts.length === 2 && content?.length === 2, 'validation', '未返回完整的 ' + name + '，原卡保持不变')
  try {
    return JSON.parse(content[0]!)
  } catch {
    throw new DomainError('validation', 'AI 返回格式无效，请重试')
  }
}

function fields(value: unknown) {
  invariant(value && typeof value === 'object' && !Array.isArray(value), 'validation', 'AI 返回内容无效')
  return value as Record<string, unknown>
}

function text(value: unknown, max = 65536) {
  if (value === undefined || value === '') return ''
  return label(value, max)
}

function cardContent(card: Card, ctx: Context) {
  return wrapUntrustedData(
    'card',
    JSON.stringify({
      title: card.title,
      body: card.body,
      criteria: card.acceptanceCriteria,
      comments: ctx.comments
        .list(card.id)
        .slice(-10)
        .map((item) => item.body.slice(0, 2000)),
      checklist: ctx.cards.checklist(card.id).map((i) => i.title),
    }),
  )
}

const instructions = {
  draft: [
    '你是非研发工作助理。只分析下方工作目标或工作文档，不访问代码、文件或网络，不执行任何业务操作。',
    '用中文写一份可审阅的 Markdown 工作文档，保留原目标、限制和已有数据，补充执行步骤、交付物、检查标准与复盘方式。',
    '未提供的预算、负责人、日期等标为待确认。每个可执行待办用独立的 "- [ ] " 行表示。',
    '只输出 <<<WORK_DOC>>>{"body":"完整工作文档","acceptanceCriteria":"成果检查标准"}<<<END_WORK_DOC>>>',
  ],
  split: [
    '只根据已审阅的工作文档拆解非开发类 Todo，不访问文件或网络，不执行任务。不得生成编程、Git、版本发布步骤。',
    '用中文覆盖从准备到交付与复盘的可执行工作。每条写明行动、交付物与检查标准。不要臆造人名或日期。',
    '如果文档已经列出勾选清单，按顺序为每个尚未完成的条目生成一张 Todo，保留原任务名称。已勾选的条目不再生成。',
    '只输出 <<<TASKS_JSON>>>[{"title":"任务","body":"执行方法","acceptanceCriteria":"成果检查","priority":"medium","checklist":["可勾选子步骤"]}]<<<END_TASKS_JSON>>>',
  ],
  recheck: [
    '只读复查下方这一张审查缺陷。检查当前工作目录的实际文件（含其他 CLI 尚未提交的修改），不得写入、修复或扫描其他问题。',
    '核对原触发条件、原失败路径和验收标准。不要因已有提交、注释、他人结论或缺少文件就判定已修复。不确定时返回 uncertain。',
    '只返回一份中文结论。verdict 只能为 fixed（已有充分代码证据）、open（仍存在）、uncertain（无法确定）。',
    'fixed 必须引用能证明修复的现有代码，文件为相对路径，行号从 1 开始，quote 为该行去除首尾空格后的完整原文，不得引用密钥。无需修复时也不得修改文件。',
    '<<<BUG_RECHECK>>>{"verdict":"uncertain","reason":"核查依据和建议测试步骤","evidence":[{"file":"src/file.ts","line":12,"quote":"实际代码行"}]}<<<END_BUG_RECHECK>>>',
  ],
}

function split(ctx: Context, goal: Card, rows: unknown, actor: 'human' | 'agent' = 'agent'): BoardActionResult {
  const items = entries(rows, 50)
  invariant(items.length > 0, 'validation', '请提供至少一项可执行 Todo')
  invariant(!ctx.repo.listCardsBySourceIncludingArchived(goal.id, 'task').length, 'conflict', '此目标已拆解')
  const todos = items.map((item) => {
    const priority = item.priority
    const task = ctx.cards.create(
      {
        mode: 'work',
        projectId: goal.projectId,
        type: 'task',
        columnKey: 'ready',
        sourceCardId: goal.id,
        title: label(item.title, 240),
        body: text(item.body),
        acceptanceCriteria: text(item.acceptanceCriteria),
        priority: priority === 'high' || priority === 'medium' || priority === 'low' ? priority : 'none',
      },
      actor,
    )
    if (item.checklist !== undefined) {
      invariant(Array.isArray(item.checklist) && item.checklist.length <= 50, 'validation', 'Todo 清单格式无效')
      for (const step of item.checklist) ctx.cards.addChecklistItem(task.id, label(step, 500), actor)
    }
    return task
  })
  const { card } = ctx.cards.move(
    goal.id,
    {
      toColumnKey: 'dev',
      triggeredBy: 'manual',
      requestId: 'work-approval:' + ctx.id(),
    },
    { approvalExit: true },
  )
  const message = '工作文档已确认，已生成 ' + todos.length + ' 项 Todo'
  ctx.comments.add(card.id, message, 'system')
  return { card, message, todos }
}

// Never create, check out, repair or silently replace a worktree while reviewing.
function reviewPath(ctx: Context, card: Card) {
  const { repo } = ctx
  const source = card.sourceCardId ? repo.getCard(card.sourceCardId) : null
  invariant(canRecheckFinding(card, source), 'validation', '仅支持待开发或开发中的项目审查缺陷')
  const root = repo.projectForCard(card).path
  if (!card.gitBranch && !card.worktreePath) return root
  const path = card.worktreePath ?? root
  invariant(
    card.gitBranch &&
      ctx.git.currentBranch(path) === card.gitBranch &&
      (!card.worktreePath || ctx.git.worktreeExists(path)),
    'conflict',
    '缺陷绑定的工作树或分支不可用，请先核对分支',
  )
  const commonDir = (dir: string) => realpathSync(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
  invariant(commonDir(path) === commonDir(root), 'conflict', '工作树与缺陷所属的仓库不匹配')
  return path
}

function workspaceState(ctx: Context, path: string) {
  assertGitIdle(path)
  if (!ctx.git.isRepo(path)) return null
  const branch = ctx.git.currentBranch(path)
  // An unborn branch has no verifiable baseline. Keep the finding pending.
  let revision: string
  try {
    revision = git(path, 'rev-parse', '--verify', 'HEAD')
  } catch {
    return null
  }
  const status = git(path, 'status', '--porcelain=v1', '--untracked-files=all')
  return { branch, revision, status, changes: [...ctx.git.snapshotDirtyFingerprints(path)] }
}

function recheck(
  ctx: Context,
  card: Card,
  path: string,
  before: ReturnType<typeof workspaceState>,
  answer: string,
): BoardActionResult {
  const data = fields(block(answer, 'BUG_RECHECK'))
  const verdict = data.verdict
  invariant(verdict === 'fixed' || verdict === 'open' || verdict === 'uncertain', 'validation', '复查未返回明确结论')
  const reason = label(data.reason, 5000)
  const locations: string[] = []
  let verified = false
  if (verdict === 'fixed') {
    try {
      const evidence = entries(data.evidence ?? [], 12)
      verified =
        evidence.length > 0 &&
        evidence.every((e) => {
          const file = relativeFile(e.file)
          const quote = label(e.quote, 2000)
          const n = e.line
          if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || quote.length < 4) return false
          if (readText(path, file)?.split('\n')[n - 1]?.trim() !== quote) return false
          locations.push(file + ':' + n)
          return true
        })
    } catch {
      // Invalid paths, symlinks, oversized or unreadable files never count as proof.
      verified = false
    }
    if (!verified) locations.length = 0
  }
  const unchanged = JSON.stringify(before) === JSON.stringify(workspaceState(ctx, path))
  const confirmed = verified && unchanged && before !== null
  const title = confirmed
    ? '已修复，进入待测试'
    : !unchanged
      ? '复查期间代码已变更，请重新检查'
      : verdict === 'open'
        ? '问题仍存在'
        : verdict !== 'fixed'
          ? '证据不足'
          : !before
            ? '无法核对 Git 基线，请人工确认'
            : '修复证据未通过核对'
  const baseline = before
    ? [before.branch || 'HEAD', before.revision.slice(0, 10), before.status && '含未提交修改']
        .filter(Boolean)
        .join(' · ')
    : '当前目录'
  ctx.comments.add(card.id, ['[单项复查] ' + title, baseline, reason, ...locations].join('\n'), 'agent')
  if (!confirmed) return { card, message: title }
  ctx.onVerified?.()
  const moved = ctx.cards.move(
    card.id,
    {
      requestId: 'recheck:' + ctx.id(),
      triggeredBy: 'automatic',
      toColumnKey: 'test',
    },
    { reviewedFix: true },
  ).card
  ctx.createAcceptance(card.id)
  return { card: moved, message: title }
}

export async function boardAction(ctx: Context, card: Card, action: BoardAction): Promise<BoardActionResult> {
  const { repo } = ctx
  const content = cardContent(card, ctx)
  const check = () => {
    const current = repo.getCard(card.id)
    invariant(
      current &&
        current.archivedAt === null &&
        current.updatedAt === card.updatedAt &&
        current.columnKey === card.columnKey &&
        current.projectId === card.projectId &&
        current.worktreePath === card.worktreePath &&
        current.gitBranch === card.gitBranch &&
        current.sourceCardId === card.sourceCardId &&
        cardContent(current, ctx) === content,
      'conflict',
      '卡片在处理期间已变化，请刷新后重试',
    )
    if (card.projectId) invariant(repo.getProject(card.projectId)?.status === 'active', 'conflict', '项目已暂停或归档')
    invariant(!ctx.managed(), 'conflict', '此卡片由协同流程管理')
    invariant(
      !repo.hasActiveExecution(card.id) && !repo.listUnsettledTriggers().some((t) => t.cardId === card.id),
      'conflict',
      '此卡片还有执行或排队任务',
    )
    return current
  }
  check()
  const prompt = (kind: keyof typeof instructions) => [...instructions[kind], content].join('\n')
  if (action === 'recheck') {
    const path = reviewPath(ctx, card)
    const before = workspaceState(ctx, path)
    return ctx.analyze(card, path, prompt('recheck'), (answer) => {
      invariant(reviewPath(ctx, check()) === path, 'conflict', '复查期间仓库已变化')
      return recheck(ctx, card, path, before, answer)
    })
  }
  invariant(card.mode === 'work' && card.type === 'requirement', 'validation', '请选择工作目标')
  if (action === 'draft') {
    invariant(card.columnKey === 'backlog', 'conflict', '只可分析工作池中的目标')
  } else {
    invariant(card.columnKey === 'review', 'conflict', '请先审阅工作文档')
    if (action === 'checklist') {
      const rows = [...card.body.matchAll(/^\s*[-*]\s+\[ \]\s+(.+)$/gm)].map((m) => ({ title: m[1]!.trim() }))
      return repo.transaction(() => split(ctx, card, rows, 'human'))
    }
    invariant(action === 'split', 'validation', '未知工作操作')
  }
  const dir = mkdtempSync(join(tmpdir(), 'zephyr-work-'))
  try {
    return await ctx.analyze(card, dir, prompt(action), (answer) => {
      check()
      if (action === 'split') return split(ctx, card, block(answer, 'TASKS_JSON'))
      const doc = fields(block(answer, 'WORK_DOC'))
      ctx.comments.add(card.id, '[原始目标]\n' + (card.body || card.title), 'system')
      ctx.cards.update(
        card.id,
        { body: label(doc.body, 65536), acceptanceCriteria: text(doc.acceptanceCriteria) },
        'agent',
      )
      ctx.onVerified?.()
  const moved = ctx.cards.move(card.id, { toColumnKey: 'review', requestId: ctx.id(), triggeredBy: 'automatic' })
      return { card: moved.card, message: '已整理工作文档，请审阅后确认拆解' }
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
