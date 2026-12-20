import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore } from '../src/index.js'
import { extractCodeContextBrief, extractReferencedFilePaths, requestedAuditDocument } from '../src/application/code-context-extractor.js'
import type { AgentAdapter, AgentContext, AgentEventHandler, AgentSessionHandle, AgentTask } from '../src/domain/agent.js'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('code-context-extractor and orchestration speedups', () => {
  it('requires an unambiguous, explicitly requested audit update under docs', () => {
    const root = mkdtempSync(join(tmpdir(), 'zephyr-audit-doc-'))
    dirs.push(root)
    mkdirSync(join(root, 'docs'))
    const name = 'docs/api-接口盘点与问题审计.md'
    const source = '来源 `' + name + '` · BUG-04'
    const update = '补充回归测试，更新审计文档中 BUG-04 的状态。'
    writeFileSync(join(root, name), '# 本次审计')
    expect(requestedAuditDocument(root, source, update)).toBe(name)
    for (const criteria of ['参考审计文档。', '不更新审计文档', '禁止自动更新审计文档', '无需更新审计文档。']) {
      expect(requestedAuditDocument(root, source, criteria)).toBeUndefined()
    }
    for (const body of [source + ' `docs/other-audit.md`', '`docs/不存在的审计.md`', '`../docs/审计.md`', '`.zephyr/docs/审计.md`']) {
      expect(requestedAuditDocument(root, body, update)).toBeUndefined()
    }
    symlinkSync(name.slice(5), join(root, 'docs/audit-link.md'))
    expect(requestedAuditDocument(root, '`docs/audit-link.md`', update)).toBeUndefined()
  })

  it('extracts numbered code slices and symbol index for large files while blocking path traversal', () => {
    const root = mkdtempSync(join(tmpdir(), 'zephyr-ctx-'))
    dirs.push(root)
    mkdirSync(join(root, 'apps', 'api', 'src'), { recursive: true })
    const lines: string[] = []
    for (let i = 1; i <= 1100; i += 1) {
      if (i === 150) lines.push('app.use(bodyParser({ jsonLimit: "280mb" }))')
      else if (i === 500) lines.push('export function isCsrfExemptPath(path: string) { return path.startsWith("/api/auth") }')
      else if (i === 900) lines.push('router.post("/api/auth/login", handleLogin)')
      else lines.push(`const filler_${i} = ${i} // ${'x'.repeat(35)}`)
    }
    writeFileSync(join(root, 'apps', 'api', 'src', 'index.ts'), lines.join('\n'), 'utf8')

    const text = '修复 apps/api/src/index.ts 第 148-152 行全局 bodyParser 过大，参考 `isCsrfExemptPath` 和 ../secret.ts'
    expect(extractReferencedFilePaths(root, text)).toEqual(['apps/api/src/index.ts'])

    const brief = extractCodeContextBrief(root, text)
    expect(brief).toContain('预提取代码上下文')
    expect(brief).toContain('apps/api/src/index.ts')
    expect(brief).toContain('大文件')
    expect(brief).toContain('L500: isCsrfExemptPath')
    expect(brief).toContain('L900: POST /api/auth/login')
    expect(brief).toContain('150 | app.use(bodyParser({ jsonLimit: "280mb" }))')
    expect(brief).not.toContain('secret.ts')
  })

  it('bypasses master and synth cold starts for single-file bug cards', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zephyr-bypass-'))
    dirs.push(root)
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'guard.ts'), 'export function check() { return false }\n', 'utf8')

    const core = createKanbanCore(':memory:')
    const calls: string[] = []
    class FakeAdapter implements AgentAdapter {
      readonly permissionModes = ['default', 'read-only']
      readonly type = 'codex'
      async run(_task: AgentTask, _cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
        calls.push(context.prompt)
        onEvent({ type: 'session', sessionId: 'sess-single-1' })
        return {
          sessionId: 'sess-single-1',
          completed: Promise.resolve({ summary: '已修复 src/guard.ts 并通过验证。', exitCode: 0, inputTokens: 10, outputTokens: 10, tokenEstimated: false }),
        }
      }
      async resume(sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler) {
        return await this.run(task, cwd, context, onEvent)
      }
      async stop(): Promise<void> {}
    }

    core.workflow.registerAdapter(new FakeAdapter())
    const project = core.projects.create({ name: 'FastBug', path: root })
    core.knowledge.initialize(project.id)
    const bug = core.cards.create({
      projectId: project.id,
      type: 'bug',
      title: '修复 src/guard.ts 返回值错误',
      body: '在 src/guard.ts 第 1 行 check() 应返回 true',
      columnKey: 'ready',
    })

    const result = await core.workflow.orchestrate(bug.id, { goal: bug.title })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('预提取代码上下文')
    expect(calls[0]).toContain('export function check()')
    expect(result.plan.workers).toHaveLength(1)
    expect(result.workers[0]?.status).toBe('succeeded')
    core.close()
  })

  it('does not resume or rerun workers when the verdict asks for rework', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zephyr-resume-'))
    dirs.push(root)

    const core = createKanbanCore(':memory:')
    const resumedSessions: string[] = []
    const workerRuns: string[] = []
    class ResumeTrackingAdapter implements AgentAdapter {
      readonly permissionModes = ['default', 'read-only']
      readonly type = 'codex'
      async run(task: AgentTask, _cwd: string, _context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
        if (task.instruction.includes('编排调遣任务')) {
          const plan = JSON.stringify({
            goal: '双 worker 测试返工续跑',
            workers: [
              { key: 'w1', title: '步骤1', instruction: '完成步骤1', adapter: 'codex', writeClass: 'read-only', dependsOn: [], acceptanceCriteria: 'ok' },
              { key: 'w2', title: '步骤2', instruction: '完成步骤2', adapter: 'codex', writeClass: 'read-only', dependsOn: [], acceptanceCriteria: 'ok' },
            ],
            synthesis: '检查两步产出',
          })
          onEvent({ type: 'session', sessionId: 'sess-master' })
          return { sessionId: 'sess-master', completed: Promise.resolve({ summary: `<<<RUN_PLAN>>>${plan}<<<END_RUN_PLAN>>>`, exitCode: 0, inputTokens: 5, outputTokens: 5, tokenEstimated: false }) }
        }
        if (task.instruction.includes('汇总任务')) {
          const verdict = { decision: 'rework', summary: 'w1 需要补充细节', issues: ['缺少边界处理'], reworkWorkers: [{ key: 'w1', feedback: '请补充空值判断' }] }
          onEvent({ type: 'session', sessionId: 'sess-synth-1' })
          return { sessionId: 'sess-synth-1', completed: Promise.resolve({ summary: `<<<VERDICT>>>${JSON.stringify(verdict)}<<<END_VERDICT>>>`, exitCode: 0, inputTokens: 5, outputTokens: 5, tokenEstimated: false }) }
        }
        const sid = task.instruction.includes('完成步骤1') ? 'sess-worker-w1' : 'sess-worker-w2'
        workerRuns.push(sid)
        onEvent({ type: 'session', sessionId: sid })
        return { sessionId: sid, completed: Promise.resolve({ summary: '初次完成', exitCode: 0, inputTokens: 5, outputTokens: 5, tokenEstimated: false }) }
      }
      async resume(sessionId: string, _task: AgentTask, _cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
        resumedSessions.push(`${sessionId}:${context.prompt}`)
        onEvent({ type: 'session', sessionId })
        return { sessionId, completed: Promise.resolve({ summary: '已按反馈补充空值判断', exitCode: 0, inputTokens: 3, outputTokens: 5, tokenEstimated: false }) }
      }
      async stop(): Promise<void> {}
    }

    core.workflow.registerAdapter(new ResumeTrackingAdapter())
    const project = core.projects.create({ name: 'ResumeRework', path: root })
    core.knowledge.initialize(project.id)
    const taskCard = core.cards.create({ projectId: project.id, type: 'task', title: '多步编排测试', body: '检查两步', columnKey: 'ready' })

    const res = await core.workflow.orchestrate(taskCard.id)
    // 评判只给建议：worker 不重跑、也不续跑原会话。
    expect(res.verdict?.decision).toBe('rework')
    expect(resumedSessions).toHaveLength(0)
    expect([...workerRuns].sort()).toEqual(['sess-worker-w1', 'sess-worker-w2'])
    core.close()
  })
})
