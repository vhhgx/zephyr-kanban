import type { Card } from '../domain/card.js'
import type { AgentRunOptions } from '../domain/agent.js'
import type { RunPlan, RunWorker } from '../domain/execution.js'
import type { WriteClass } from '../domain/routing.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { RoutingService } from './routing-service.js'
import type { OrchestrationRuntimeConfig } from './workflow-engine.js'
import { hasSubstantiveOutput } from './workflow-engine.js'
import { outOfScope, scopesOverlap } from './path-scope.js'
import { DANGEROUS_PERMISSION_MODES } from './settings-service.js'
import { extractReferencedFilePaths } from './code-context-extractor.js'

/** 单个 worker 的执行结果。 */
export interface WorkerOutcome {
  readonly key: string
  readonly status: 'succeeded' | 'failed' | 'skipped'
  readonly summary: string | null
  readonly executionId: string | null
}

  /** 执行计划需要的最小引擎能力：由 WorkflowEngine 注入。 */
export interface OrchestrationExecutor {
  /** 在指定卡片上跑一次 agent，并带上运行组标记。 */
  launchWorker(
    cardId: string,
    instruction: string,
    options: AgentRunOptions,
    runGroup: { readonly id: string; readonly role: 'master' | 'worker' | 'synth' },
    /** 超时（毫秒）。到点由执行器停止 CLI 并令本次返回非 0，不再无限等待。 */
    timeoutMs?: number,
  ): Promise<{ readonly summary: string; readonly exitCode: number | null }>
  /**
   * 执行目录里实际被改动的文件（含未跟踪）。非 git 仓库返回 null。
   * 用于文档写入的事后越界核对 —— prompt 的约束不可信，必须看实际改动。
   */
  changedPaths?(cardId: string): readonly string[] | null
}

const RUN_PLAN_PATTERN = /<<<RUN_PLAN>>>\s*([\s\S]*?)\s*<<<END_RUN_PLAN>>>/i
const VERDICT_PATTERN = /<<<VERDICT>>>\s*([\s\S]*?)\s*<<<END_VERDICT>>>/i

/**
 * 主 Agent 的结构化评判结果（对外返回）。
 *
 * 评判只是**建议**：引擎不会据此自动重跑任何 worker，也不改变卡片流转。
 * 是否返工由人在验收卡上决定。
 */
export interface OrchestrationVerdict {
  readonly decision: 'pass' | 'rework'
  readonly summary: string
  readonly issues: readonly string[]
  /** 建议返工指派（只保留计划里真实存在的 worker key）。 */
  readonly reworkWorkers: readonly VerdictRework[]
}

/** 评判块里的返工指派。 */
interface VerdictRework {
  readonly key: string
  readonly feedback: string
}

/** 解析出的评判块。 */
interface VerdictBlock {
  readonly decision: 'pass' | 'rework'
  readonly summary: string
  readonly issues: readonly string[]
  readonly reworkWorkers: readonly VerdictRework[]
}
/** 写入类别合法值：计划里写了别的值一律忽略，回落用途派生。 */
const WRITE_CLASS_VALUES: ReadonlySet<string> = new Set(['read-only', 'doc-write', 'code-write'])
/**
 * master 的单独超时上限（分钟）。
 *
 * master 只输出一段 JSON 计划，正常几十秒就完；超过这个时长基本可以判定
 * 是 CLI 卡死（交互式等待、网络挂起等）。实测 claude 在 plan 模式下会无限挂起。
 * 组级 `timeoutMinutes` 是给 worker 干活用的，不能拿它等 master。
 */
const MASTER_TIMEOUT_MINUTES = 10
/** instruction 上限 8KB、title 上限 120 字（文档 §5.4）。 */
const MAX_INSTRUCTION_BYTES = 8 * 1024
const MAX_TITLE_LENGTH = 120
/** synth 输入每个 worker 截断 4000 字符（文档 §11）。 */
const SYNTH_TRUNCATE = 4000

/**
 * 编排服务：master 出计划 → 引擎校验 → worker 并发 → synth 汇总。
 *
 * 关键约束（文档 §5.4、§5.5）：
 * - 不信任模型输出：数量、DAG、adapter 白名单、权限档、体积全部由引擎校验。
 * - 主 agent 不建卡、不移卡、不审批，只做拆解/分派/汇总。
 * - worker 不得再编排（深度固定 1）。
 */
export class OrchestrationService {
  constructor(
    private readonly repository: KanbanRepository,
    private readonly now: () => number,
    private readonly id: () => string,
    private readonly executor: OrchestrationExecutor,
    private readonly routing: RoutingService,
    /**
     * 各 CLI 声明的权限档清单（惰性读取 —— 适配器在构造之后才注册）。
     * 用于把计划里的非法档位换成该 CLI 支持的档位。
     */
    private readonly supportedModes: () => Readonly<Record<string, readonly string[]>> = () => ({}),
  ) {}

  /**
   * 读取编排配置（从全局设置，带默认值与硬上限）。
   * 返回的是不含权限档的基础配置；权限档由调用方（WorkflowEngine）按适配器补齐。
   */
  readConfig(registered: ReadonlySet<string>): Omit<OrchestrationRuntimeConfig, 'readOnlyMode' | 'workerDefaultMode'> {
    return this.routing.orchestrationConfig(registered)
  }

  /**
   * 让 master 生成计划。
   *
   * **master 只做调遣**：它不读文件、不写代码、不执行任何实际工作，
   * 唯一产出是 `<<<RUN_PLAN>>>` 块。这样它的上下文只装「怎么拆」，
   * 不会被具体的代码/文档内容污染 —— 一个长任务里它可能被调用多次，
   * 上下文保持干净是硬要求。
   *
   * 即使任务只够一个 agent，也由 master 派一个 worker 去做，
   * 不会退化成「master 自己执行」。
   */
  async plan(card: Card, groupId: string, config: OrchestrationRuntimeConfig & { readonly goal?: string; readonly writeClass?: WriteClass }): Promise<RunPlan> {
    const goal = config.goal?.trim() || card.title
    // 方案 2（简单单文件缺陷直通）：单文件 bug 卡且无子任务时跳过 master 冷启动拆解，
    // 直接由 1 个 worker 一次完成修改与验证（且单 worker 自动跳过 synth，省去 2 次冷启动）。
    if (card.type === 'bug' && config.writeClass === 'code-write') {
      const project = this.repository.getProject(card.projectId)
      const referenced = project !== null
        ? extractReferencedFilePaths(project.path, `${card.title}\n${card.body}\n${card.acceptanceCriteria}`)
        : []
      const hasSubtasks = this.repository.listSubtasks(card.id).length > 0
      if (referenced.length === 1 && !hasSubtasks) {
        this.addComment(
          card.id,
          `[编排直通] 单文件缺陷（${referenced[0]}），已跳过主 Agent 拆解直派 1 个 worker 执行，省去冷启动与重复读仓。`,
          'system',
        )
        return this.fallbackPlan(goal, config)
      }
    }
    const instruction = this.masterInstruction(card, goal, config)
    const options: AgentRunOptions = {
      adapterType: config.masterAdapter,
      ...(config.masterModel === null ? {} : { model: config.masterModel }),
      // 只读档必须按该 CLI 自己声明的名字取：claude 没有 read-only，只有 plan/default；
      // 硬编码 read-only 会让 CLI 直接报参数非法（实测 claude 2.1.x）。
      ...(config.readOnlyMode === null ? {} : { permissionMode: config.readOnlyMode }),
    }
    const masterTimeoutMs = MASTER_TIMEOUT_MINUTES * 60_000
    const result = await this.executor.launchWorker(card.id, instruction, options, { id: groupId, role: 'master' }, masterTimeoutMs)
    const parsed = this.parsePlan(result.summary)
    if (parsed !== null) return this.applyConstraints(parsed, config.maxWorkers, config.writeClass)
    // 解析失败重试 1 次（文档 §10）；仍失败则降级为单 worker 让 agent 去做。
    const retry = await this.executor.launchWorker(card.id, instruction, options, { id: groupId, role: 'master' }, masterTimeoutMs)
    const retried = this.parsePlan(retry.summary)
    if (retried !== null) return this.applyConstraints(retried, config.maxWorkers, config.writeClass)
    // 兜底：master 拿不到可解析的计划时，派一个 worker 直接做原目标。
    // 记一条评论让用户知道发生了降级，而不是以为编排正常。
    this.addComment(
      card.id,
      '[编排] 主 Agent 未产出可解析的拆解计划，已降级为单个 worker 直接执行。',
      'system',
    )
    return this.fallbackPlan(goal, config)
  }

  /**
   * 执行计划。
   *
   * 调度规则（按写入类别，与难度档无关）：
   * - `read-only` / `doc-write`：同批内并行，但 doc-write 之间必须路径不重叠
   * - `code-write`：**强制串行**，同一时刻最多一个执行者
   * - 只有一个 worker 时跳过 synth（它本来就没有可汇总的多路结果）
   */
  async execute(card: Card, groupId: string, plan: RunPlan, config: OrchestrationRuntimeConfig, writeClass: WriteClass = 'read-only'): Promise<{
    readonly workers: readonly WorkerOutcome[]
    readonly synthesis: string | null
    readonly verdict: OrchestrationVerdict | null
  }> {
    const outcomes = await this.runDag(card, groupId, plan, config, writeClass)
    const usable = outcomes.filter(item => item.status === 'succeeded')
    if (usable.length === 0) {
      this.addComment(card.id, '[编排结束] 全部 worker 失败，未调用汇总。', 'system')
      return { workers: outcomes, synthesis: null, verdict: null }
    }
    // 单 worker 没有「多路结果需要汇总」：直接返回它自己的结论，省一次 synth 调用。
    if (plan.workers.length === 1 && usable.length === 1) {
      return { workers: outcomes, synthesis: usable[0]?.summary ?? null, verdict: null }
    }
    // 主 Agent 汇总并给出质检评判。评判只跑一次、只产出建议：引擎不据此重跑任何 worker，
    // 也不改变卡片流转（run_development 照常进入待测试），是否返工由人在验收卡上决定。
    const checked = await this.synthesize(card, groupId, plan, outcomes, config)
    const block = checked.verdict
    if (block === null) {
      // 没解析出评判块就绝不写成「通过」：明确告诉人这次没有质检结论。
      this.addComment(card.id, '[主 Agent 评判：未取得结论]\n汇总已产出，但未解析出评判块；请人工核对各 worker 产出与验收点。', 'system')
      return { workers: outcomes, synthesis: checked.summary, verdict: null }
    }
    const reworkWorkers = this.validReworkWorkers(block, plan)
    if (block.decision === 'rework') {
      this.addComment(card.id, this.reworkSuggestionComment(block, reworkWorkers), 'agent')
    } else {
      this.addComment(card.id, '[主 Agent 评判：通过]\n' + block.summary, 'agent')
    }
    return {
      workers: outcomes,
      synthesis: checked.summary,
      verdict: { decision: block.decision, summary: block.summary, issues: block.issues, reworkWorkers },
    }
  }

  /** 只认计划里真实存在的 worker key：模型幻觉出的 w99 不得出现在建议清单里。 */
  private validReworkWorkers(block: VerdictBlock, plan: RunPlan): readonly VerdictRework[] {
    const validKeys = new Set(plan.workers.map(worker => worker.key))
    return block.reworkWorkers.filter(item => validKeys.has(item.key))
  }

  /**
   * 未通过时的建议评论：总结 + 问题清单 + 建议返工指派。
   * 必须写清「不会自动返工」，否则人 会以为引擎已经在重跑。
   */
  private reworkSuggestionComment(block: VerdictBlock, reworkWorkers: readonly VerdictRework[]): string {
    const lines = ['[主 Agent 评判：未通过，建议返工（待人工确认）]', this.issueText(block)]
    if (reworkWorkers.length > 0) {
      lines.push('建议返工：')
      for (const item of reworkWorkers) lines.push('- ' + item.key + '：' + item.feedback)
    }
    lines.push('引擎不会自动返工；卡片已照常进入待测试，请在验收卡上决定是否驳回。')
    return lines.join('\n')
  }

  /** 评判正文：总结 + 问题清单。 */
  private issueText(block: VerdictBlock): string {
    const issues = block.issues.length === 0 ? '' : '\n问题：\n' + block.issues.map(item => '- ' + item).join('\n')
    return block.summary + issues
  }

  /** 统一的系统/agent 评论写入：编排的可见进度都落在卡片评论里。 */
  private addComment(cardId: string, body: string, author: string): void {
    this.repository.insertComment({
      id: this.id(),
      cardId,
      body,
      author,
      createdAt: this.now(),
    })
  }

  /** 按 dependsOn 拓扑分批并发；同批内并行，跨批串行。 */
  private async runDag(card: Card, groupId: string, plan: RunPlan, config: OrchestrationRuntimeConfig, writeClass: WriteClass): Promise<readonly WorkerOutcome[]> {
    const remaining = new Map(plan.workers.map(worker => [worker.key, worker]))
    const settled = new Map<string, WorkerOutcome>()
    const outcomes: WorkerOutcome[] = []

    while (remaining.size > 0) {
      // 依赖已全部成功的才算就绪；依赖失败或被跳过的 worker 直接标 skipped，不阻塞整组。
      const ready: RunWorker[] = []
      for (const worker of [...remaining.values()]) {
        const deps = worker.dependsOn
        const blockingDep = deps.find(dep => {
          const outcome = settled.get(dep)
          return outcome !== undefined && outcome.status !== 'succeeded'
        })
        if (blockingDep !== undefined) {
          const skipped: WorkerOutcome = {
            key: worker.key,
            status: 'skipped',
            summary: `依赖 ${blockingDep} 未成功，跳过`,
            executionId: null,
          }
          settled.set(worker.key, skipped)
          outcomes.push(skipped)
          remaining.delete(worker.key)
          continue
        }
        if (deps.every(dep => settled.get(dep)?.status === 'succeeded')) ready.push(worker)
      }
      if (ready.length === 0) {
        // 依赖成环或全部被跳过：剩余项统一标 skipped，防止死循环。
        for (const worker of remaining.values()) {
          const skipped: WorkerOutcome = { key: worker.key, status: 'skipped', summary: '依赖无法满足', executionId: null }
          settled.set(worker.key, skipped)
          outcomes.push(skipped)
        }
        break
      }
      // 就绪的 worker 按写入类别分组：
      // - code-write 强制串行（同目录并发写必然互相覆盖），一次只放一个
      // - doc-write 之间必须路径不重叠，重叠的降到后续批次
      // - read-only 无副作用，全部同批并行
      const batch = await this.dispatchBatch(card, groupId, ready, config, writeClass)
      for (const outcome of batch) {
        settled.set(outcome.key, outcome)
        outcomes.push(outcome)
        remaining.delete(outcome.key)
      }
    }
    // 保持计划声明顺序，便于前端按序渲染。
    const order = new Map(plan.workers.map((worker, index) => [worker.key, index]))
    return [...outcomes].sort((left, right) => (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0))
  }

  /**
   * 把「依赖已满足」的一批 worker 拆成可安全并发的子批。
   *
   * 规则按写入类别：
   * - `read-only`：全部并行
   * - `doc-write`：并行，但两两 scope 不得重叠（否则后写的会覆盖先写的）
   * - `code-write`：**串行**，本批最多取一个，剩余留到下一轮
   */
  private async dispatchBatch(
    card: Card,
    groupId: string,
    ready: readonly RunWorker[],
    config: OrchestrationRuntimeConfig,
    defaultClass: WriteClass,
  ): Promise<readonly WorkerOutcome[]> {
    const launched: WorkerOutcome[] = []
    const readOnly: RunWorker[] = []
    const docWriters: RunWorker[] = []
    let codeWriter: RunWorker | null = null

    for (const worker of ready) {
      const writeClass = worker.writeClass ?? defaultClass
      if (writeClass === 'code-write') {
        // 串行：本批只放第一个，其余留待下一轮（它们仍在 remaining 里）。
        if (codeWriter === null) codeWriter = worker
        continue
      }
      if (writeClass === 'doc-write') docWriters.push(worker)
      else readOnly.push(worker)
    }

    // 并行部分：只读全家 + 独立工作树隔离的互不重叠文档写入者；
    // 共享同一工作目录的非隔离 doc-write 每次仅放 1 个，避免事后 git status 核对互相污染。
    const parallel: RunWorker[] = [...readOnly]
    const acceptedScopes: string[][] = []
    let nonIsolatedDocWriterQueued = false
    for (const writer of docWriters) {
      const isolated = writer.gitIsolation === 'worktree'
      if (!isolated && nonIsolatedDocWriterQueued) continue
      const scope = this.scopeOf(writer)
      const overlaps = acceptedScopes.some(existing => scopesOverlap(existing, scope))
      if (overlaps) continue // 与已接受的写入者冲突，留到下一轮
      acceptedScopes.push([...scope])
      if (!isolated) nonIsolatedDocWriterQueued = true
      parallel.push(writer)
    }

    // code-write 只放一个，且必须排在并行部分之后单独跑 —— 保证写入期间无并发读者干扰。
    if (parallel.length > 0) {
      const results = await Promise.all(parallel.map(async worker => this.runWorker(card, groupId, worker, config)))
      launched.push(...results)
    }
    if (codeWriter !== null) {
      launched.push(await this.runWorker(card, groupId, codeWriter, config))
    }
    return launched
  }

  /**
   * 文档写入的范围校验：声明的 scope 必须全部落在允许范围内。
   * 越界的 worker 直接判 `skipped`，不执行 —— 不依赖 agent 遵守 prompt。
   */
  private scopeViolations(worker: RunWorker): readonly string[] {
    if ((worker.scope ?? []).length === 0) return []
    const allowed = this.routing.docWriteScopes()
    return outOfScope(worker.scope ?? [], allowed)
  }

  /** 文档写入范围：计划声明优先，否则用全局允许范围。 */
  private scopeOf(worker: RunWorker): readonly string[] {
    return worker.scope !== undefined && worker.scope.length > 0
      ? worker.scope
      : this.routing.docWriteScopes()
  }

  private async runWorker(
    card: Card,
    groupId: string,
    worker: RunWorker,
    config: OrchestrationRuntimeConfig,
  ): Promise<WorkerOutcome> {
    // worker 未指定 CLI 或不在已注册白名单内时回落路由/主适配器，不信任模型输出任意适配器名。
    const supportedMap = this.supportedModes()
    const hasRegistered = Object.keys(supportedMap).length > 0
    const inherited = config.inheritedAdapter ?? null
    const rawAdapter = worker.adapter !== '' ? worker.adapter : (inherited ?? config.masterAdapter)
    const resolved = !hasRegistered || rawAdapter in supportedMap
      ? rawAdapter
      : (inherited !== null && inherited in supportedMap ? inherited : config.masterAdapter)
    // 用户显式指定 CLI 时锁定：Master 不得擅自改派给别的 CLI。
    const locked = config.lockedAdapter ?? null
    const adapter = locked !== null && locked !== '' ? locked : resolved
    // 权限档归一：拒绝模型下发的危险权限档，且仅保留目标 CLI 支持的档位。
    const requested = worker.permissionMode
    const supported = supportedMap[adapter]
    const fallback = config.workerDefaultMode[adapter]
    const permissionMode = requested !== undefined
      && !DANGEROUS_PERMISSION_MODES.has(requested)
      && (supported === undefined || supported.includes(requested))
      ? requested
      : fallback
    // 被强制改派到锁定 CLI 时，丢弃 Master 为原 CLI 挑的模型名 —— 换个 CLI 传它的模型名只会报 model 不存在。
    const lockedOverride = locked !== null && locked !== '' && worker.adapter !== locked
    const model = lockedOverride ? (config.inheritedModel ?? undefined) : (worker.model ?? config.inheritedModel ?? undefined)
    const effectiveWriteClass = worker.writeClass ?? config.writeClass
    // 文档写入的范围校验仅对 doc-write 在执行前做：越界直接跳过，不花这次调用。
    const violations = effectiveWriteClass === 'doc-write' ? this.scopeViolations(worker) : []
    if (violations.length > 0) {
      this.addComment(
        card.id,
        `[编排] worker ${worker.key} 的写入范围越界，已跳过：${violations.join('、')}`,
        'system',
      )
      return {
        key: worker.key,
        status: 'skipped',
        summary: `写入范围越界：${violations.join('、')}`,
        executionId: null,
      }
    }
    try {
      // 执行前记基线：文档写入要在**本次**新增的改动里核对范围，
      // 否则工作区里本来就有的未提交改动会误判成越界。
      const before = (worker.writeClass ?? config.writeClass) === 'doc-write'
        ? new Set(this.executor.changedPaths?.(card.id) ?? [])
        : null
      // 单个 worker 的超时：组超时按 worker 计，避免一个卡死的 worker 拖垮整组。
      const workerTimeoutMs = Math.max(1, config.timeoutMinutes) * 60_000
      const languageGuard = '\n\n## 输出语言要求\n全程使用简体中文输出（包括思考过程、排查步骤、阶段说明与最终结论），禁止用英文叙述工作过程；仅代码标识符、文件路径与终端命令保留原文。'
      const dependencyGuard = effectiveWriteClass === 'code-write'
        ? '\n\n## 依赖与验证约束\n仅使用仓库 package.json 中已存在的脚本做验证（未配置 typecheck/lint 时不要强行补装）；除非任务明确要求增删依赖，否则严禁为检查擅自安装 typescript/vue-tsc 等工具链或修改 package.json 与 lockfile。'
        : ''
      const workerInstruction = worker.instruction + languageGuard + dependencyGuard
      const result = await this.executor.launchWorker(card.id, workerInstruction, {
        adapterType: adapter,
        ...(model === undefined || model === null ? {} : { model }),
        ...(permissionMode === undefined ? {} : { permissionMode }),
      }, { id: groupId, role: 'worker' }, workerTimeoutMs)
      // 「产出完整但非零退出」按成功处理：codex 等 CLI 会因宿主 MCP 授权失败
      // 而非零退出，而错误只在 stderr、不进 summary，因此不能靠关键词判断。
      // 判据与执行器保持一致：无失败自述 + 有实质产出。
      const failedByContent = /(失败|报错|未通过|编译错误|构建中断|\bfailed\b|\berror\b)/i.test(result.summary)
      const ok = result.exitCode === 0
        || (result.exitCode !== null && !failedByContent && hasSubstantiveOutput(result.summary))
      // 超时以 exitCode !== 0 返回，执行器已把记录标成 failed 并给出原因。
      if (!ok && result.summary.includes('超时')) {
        this.addComment(card.id, `[编排] worker ${worker.key} 超时，已停止：${result.summary}`, 'system')
      }
      // 事后核对：文档写入的实际改动不得越界（按该 worker 自身声明范围与全局允许范围的交集核对）。
      if (ok && before !== null) {
        const after = this.executor.changedPaths?.(card.id) ?? []
        const touched = after.filter(path => !before.has(path))
        const violations2 = outOfScope(touched, this.scopeOf(worker))
        if (violations2.length > 0) {
          this.addComment(
            card.id,
            `[编排] worker ${worker.key} 改动了未授权路径，判定失败：${violations2.join('、')}`,
            'system',
          )
          return {
            key: worker.key,
            status: 'failed',
            summary: `越界写入：${violations2.join('、')}`,
            executionId: null,
          }
        }
      }
      return {
        key: worker.key,
        status: ok ? 'succeeded' : 'failed',
        summary: result.summary,
        executionId: null,
      }
    } catch (error) {
      return {
        key: worker.key,
        status: 'failed',
        summary: error instanceof Error ? error.message : String(error),
        executionId: null,
      }
    }
  }

  /**
   * synth：把各 worker 摘要 + 实际改动文件清单交给主 Agent，
   * 既做汇总，也做**检查评判**（pass / rework）。
   * 评判只作为给人工的建议，不触发任何重跑；模型未按 `<<<VERDICT>>>` 格式输出时
   * 返回 null，由调用方落一条「未取得结论」评论（绝不当作通过）。
   */
  private async synthesize(
    card: Card,
    groupId: string,
    plan: RunPlan,
    outcomes: readonly WorkerOutcome[],
    config: OrchestrationRuntimeConfig,
  ): Promise<{ readonly summary: string | null; readonly verdict: VerdictBlock | null }> {
    const missing = outcomes.filter(item => item.status !== 'succeeded')
    const blocks = plan.workers.map(worker => {
      const outcome = outcomes.find(item => item.key === worker.key)
      const summary = (outcome?.summary ?? '').slice(0, SYNTH_TRUNCATE)
      return `## ${worker.key} — ${worker.title}\n状态：${outcome?.status ?? 'unknown'}\n验收点：${worker.acceptanceCriteria}\n摘要：\n${summary}`
    })
    const changed = this.executor.changedPaths?.(card.id) ?? null
    const instruction = [
      `# 汇总任务`,
      ``,
      `目标：${plan.goal}`,
      ``,
      `必须回答的问题：`,
      plan.synthesis,
      ``,
      `## 各 worker 产出`,
      ...blocks,
      ``,
      `## 实际改动文件清单`,
      changed === null
        ? `（无法获取：非 git 仓库或执行目录不可读）`
        : changed.length === 0
          ? `（本次执行没有产生任何文件改动）`
          : changed.map(path => `- ${path}`).join('\n'),
      ``,
      missing.length === 0
        ? `所有 worker 均成功。`
        : `以下 worker 未成功，需在汇总中明确说明缺口：${missing.map(item => `${item.key}(${item.status})`).join('、')}`,
      ``,
      `## 检查评判`,
      `你是本次任务的主 Agent，请核对各 worker 的产出是否真正满足验收点，并结合上面的实际改动文件清单判断是否真的落地。`,
      `先输出中文汇总结论，然后在文末附上如下格式的评判块（必须是合法 JSON）：`,
      `<<<VERDICT>>>`,
      `{`,
      `  "decision": "pass 或 rework",`,
      `  "summary": "中文评判总结",`,
      `  "issues": ["具体问题1", "具体问题2"],`,
      `  "reworkWorkers": [{ "key": "w1", "feedback": "给该子 Agent 的明确返工修正指令" }]`,
      `}`,
      `<<<END_VERDICT>>>`,
      `decision 为 rework 时，reworkWorkers 列出建议返工的 worker key 与明确修正指令 —— 这只是给人工的建议，引擎不会自动执行。`,
      ``,
      `用中文输出结论，不要复述过程。`,
    ].join('\n')
    try {
      const synthTimeoutMs = Math.max(1, config.timeoutMinutes) * 60_000
      const result = await this.executor.launchWorker(card.id, instruction, {
        adapterType: config.masterAdapter,
        ...(config.masterModel === null ? {} : { model: config.masterModel }),
      }, { id: groupId, role: 'synth' }, synthTimeoutMs)
      if (result.exitCode !== 0) {
        this.addComment(card.id, `[编排汇总失败] ${result.summary}`, 'system')
        return { summary: null, verdict: null }
      }
      this.addComment(card.id, `[编排汇总]\n${result.summary}`, 'agent')
      return { summary: result.summary, verdict: this.parseVerdict(result.summary) }
    } catch (error) {
      this.addComment(
        card.id,
        `[编排汇总失败] ${error instanceof Error ? error.message : String(error)}`,
        'system',
      )
      return { summary: null, verdict: null }
    }
  }

  /**
   * 解析 `<<<VERDICT>>>` 评判块。
   * 格式不合法、或 decision 是未知值时返回 null，由调用方落「未取得结论」评论。
   * 未知值不得降级成 pass —— 那等于让模型的一处笔误变成验收通过。
   */
  parseVerdict(output: string): VerdictBlock | null {
    const match = VERDICT_PATTERN.exec(output)
    if (match === null || match[1] === undefined) return null
    let raw: unknown
    try {
      raw = JSON.parse(match[1])
    } catch {
      return null
    }
    if (raw === null || typeof raw !== 'object') return null
    const record = raw as Record<string, unknown>
    const decision = record.decision
    if (decision !== 'pass' && decision !== 'rework') return null
    const summary = typeof record.summary === 'string' ? record.summary : ''
    const issues = Array.isArray(record.issues)
      ? record.issues.filter((item): item is string => typeof item === 'string')
      : []
    const reworkWorkers: VerdictRework[] = Array.isArray(record.reworkWorkers)
      ? record.reworkWorkers
        .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
        .filter(item => typeof item.key === 'string' && item.key.trim() !== '')
        .map(item => ({ key: item.key as string, feedback: typeof item.feedback === 'string' ? item.feedback : '' }))
      : []
    return { decision, summary, issues, reworkWorkers }
  }

  /** 解析 `<<<RUN_PLAN>>>` JSON 块；结构或语义不合法一律返回 null（不信任模型输出）。 */
  parsePlan(output: string): RunPlan | null {
    const match = RUN_PLAN_PATTERN.exec(output)
    if (match === null || match[1] === undefined) return null
    let raw: unknown
    try {
      raw = JSON.parse(match[1])
    } catch {
      return null
    }
    return this.validatePlan(raw)
  }

  private validatePlan(raw: unknown): RunPlan | null {
    if (raw === null || typeof raw !== 'object') return null
    const plan = raw as Record<string, unknown>
    if (typeof plan.goal !== 'string' || plan.goal.trim() === '') return null
    if (!Array.isArray(plan.workers) || plan.workers.length === 0) return null
    if (typeof plan.synthesis !== 'string' || plan.synthesis.trim() === '') return null

    const workers: RunWorker[] = []
    const keys = new Set<string>()
    for (const item of plan.workers) {
      if (item === null || typeof item !== 'object') return null
      const entry = item as Record<string, unknown>
      if (typeof entry.key !== 'string' || entry.key.trim() === '') return null
      if (keys.has(entry.key)) return null
      if (typeof entry.title !== 'string' || entry.title.trim() === '') return null
      if (typeof entry.instruction !== 'string' || entry.instruction.trim() === '') return null
      if (typeof entry.adapter !== 'string' || entry.adapter.trim() === '') return null
      if (typeof entry.acceptanceCriteria !== 'string') return null
      keys.add(entry.key)
      workers.push({
        key: entry.key,
        // 体积超限截断而非拒绝（文档 §5.4「截断」）。
        title: entry.title.slice(0, MAX_TITLE_LENGTH),
        instruction: truncateBytes(entry.instruction, MAX_INSTRUCTION_BYTES),
        adapter: entry.adapter,
        ...(typeof entry.model === 'string' && entry.model.trim() !== '' ? { model: entry.model.trim() } : {}),
        // 权限档留空：执行时按该 worker 自己 CLI 的只读档解析（各 CLI 名字不通用）。
        ...(typeof entry.permissionMode === 'string' && entry.permissionMode.trim() !== ''
          ? { permissionMode: entry.permissionMode.trim() }
          : {}),
        gitIsolation: entry.gitIsolation === 'worktree' ? 'worktree' : 'none',
        dependsOn: Array.isArray(entry.dependsOn)
          ? entry.dependsOn.filter((dep): dep is string => typeof dep === 'string')
          : [],
        acceptanceCriteria: entry.acceptanceCriteria,
        // 写入类别与范围：计划可显式声明，引擎仍会二次校验（不信任模型输出）。
        ...(typeof entry.writeClass === 'string' && WRITE_CLASS_VALUES.has(entry.writeClass)
          ? { writeClass: entry.writeClass as WriteClass }
          : {}),
        ...(Array.isArray(entry.scope)
          ? { scope: entry.scope.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, 32) }
          : {}),
      })
    }

    // DAG：dependsOn 只能指向本计划内更早的 key。
    for (let index = 0; index < workers.length; index += 1) {
      const worker = workers[index]
      if (worker === undefined) continue
      for (const dep of worker.dependsOn) {
        const depIndex = workers.findIndex(item => item.key === dep)
        if (depIndex === -1 || depIndex >= index) return null
      }
    }
    return { goal: plan.goal, workers, synthesis: plan.synthesis }
  }

  /** 数量截断（硬上限 5）并归一化权限档。 */
  private applyConstraints(plan: RunPlan, maxWorkers: number, writeClass?: WriteClass): RunPlan {
    const limit = Math.min(maxWorkers, 5)
    const supported = this.supportedModes()
    const hasRegistered = Object.keys(supported).length > 0
    const kept = plan.workers.slice(0, limit).map(worker => {
      // 计划里的权限档若是危险档或目标 CLI 不认识，直接丢弃，
      // 让执行侧回落该 CLI 自己的默认执行档 —— 不把非法/危险值留给下游。
      const mode = worker.permissionMode
      const allowed = supported[worker.adapter]
      const adapterRegistered = !hasRegistered || worker.adapter in supported
      const keepMode = mode !== undefined
        && !DANGEROUS_PERMISSION_MODES.has(mode)
        && adapterRegistered
        && (allowed === undefined || allowed.includes(mode))
      const { permissionMode: _dropped, ...rest } = worker
      return {
        ...rest,
        ...(adapterRegistered ? {} : { adapter: '' }),
        ...(keepMode ? { permissionMode: mode } : {}),
        // 未声明写入类别时按用途派生值补齐，让执行期调度有确定依据。
        ...(worker.writeClass === undefined && writeClass !== undefined ? { writeClass } : {}),
      } as RunPlan['workers'][number]
    })
    const dropped = plan.workers.length - kept.length
    if (dropped <= 0) return { ...plan, workers: kept }
    return {
      ...plan,
      workers: kept,
      synthesis: `${plan.synthesis}\n\n（注：计划声明 ${plan.workers.length} 个 worker，超过上限 ${limit}，已截断 ${dropped} 个。）`,
    }
  }

  /** master 输出无法解析时的兜底：派**一个 worker** 去做原目标（master 自己不执行）。 */
  private fallbackPlan(goal: string, config: OrchestrationRuntimeConfig & { readonly writeClass?: WriteClass }): RunPlan {
    return {
      goal,
      workers: [{
        key: 'w1',
        title: goal.slice(0, MAX_TITLE_LENGTH),
        instruction: goal,
        adapter: config.masterAdapter,
        gitIsolation: 'none',
        dependsOn: [],
        acceptanceCriteria: '完成目标并在摘要中说明改动与验证方式。',
        ...(config.writeClass === undefined ? {} : { writeClass: config.writeClass }),
      }],
      synthesis: '汇总本次执行的实际改动与遗留问题。',
    }
  }

  private masterInstruction(card: Card, goal: string, config: OrchestrationRuntimeConfig & { readonly writeClass?: WriteClass }): string {
    const writeClass = config.writeClass ?? 'read-only'
    const scope = this.routing.docWriteScopes()
    // 可用 CLI 清单：让 master 能为每件事挑更合适的一个，而不是全用同一个。
    const available = Object.keys(this.supportedModes()).sort()
    const defaultWorker = config.inheritedAdapter ?? config.masterAdapter
    return [
      `# 编排调遣任务`,
      ``,
      `你是**调遣者**，不是执行者。你**不得**读取文件、搜索代码、运行命令、写入任何内容。`,
      `你的唯一产出是下方的 JSON 计划块：说明这件事该拆成几步、每步交给谁做。`,
      `所有实际工作都由你派出的 worker 完成。即使任务只需一个人做，也要派一个 worker，**不要自己动手**。`,
      ``,
      `目标：${goal}`,
      `卡片标题：${card.title}`,
      `验收标准：${card.acceptanceCriteria || '（未填写）'}`,
      `worker 数量上限：${config.maxWorkers}`,
      `本次写入类别：${writeClass}`,
      ``,
      `## 可用 CLI`,
      `${available.length > 0 ? available.join('、') : config.masterAdapter}`,
      ``,
      `为每个 worker 选一个最合适的：按任务性质选（读代码/改代码/写文档/长文本推理各有擅长的 CLI）。`,
      `不确定时用 "${defaultWorker}"。`,
      (config.lockedAdapter ?? null) !== null && config.lockedAdapter !== ''
        ? `本次已由用户显式锁定 CLI：${config.lockedAdapter}。所有 worker 的 adapter 必须填 "${config.lockedAdapter}"，不得改派其他 CLI。`
        : '',
      ``,
      `## 拆分原则`,
      `- 先判断这件事**本质上是几件事**。能一次做完就只派 1 个 worker，不要为凑数量而拆。`,
      `- **严禁把「改代码」和「跑测试/验证」拆成两个串行 worker**：同一个模块或文件的修复、回归用例编写与验证必须合并在 1 个 worker 内完成，否则第二个 worker 需要重新冷启动并重读整个大文件，耗时翻倍。`,
      `- **严禁主 Agent 在拆解阶段通读超大单文件（>100KB）**：仅用关键词搜索确认文件名与大致行号即可，把精读和修改留给 worker，拆解阶段尽量控制在 1 分钟内完成。`,
      `- 只拆**真正独立**的子任务：彼此无依赖才值得并行。若本质是一条流水线（B 必须在 A 之后），`,
      `  就拆成带 dependsOn 的串行阶段。`,
      `- 写入类别为 code-write 时：**同一时刻只允许一个 worker 写代码**。需要前后端都改，就排成`,
      `  带 dependsOn 的串行阶段（后端先、前端后），不要声明成并行。`,
      `- **验收与依赖约束**：验收标准只能要求运行仓库 \`package.json\` 中实际存在的脚本（如 \`build\` / \`test\`），不得凭空要求 \`typecheck\` / \`lint\`；严禁要求或允许 worker 为做检查擅自安装 \`typescript\` / \`vue-tsc\` 等新依赖或修改 \`package.json\` / lockfile（除非卡片任务本身明确要求增删依赖）。`,
      writeClass === 'doc-write'
        ? `- 写入类别为 doc-write：可并行，但每个 worker 必须用 scope 声明自己改哪些路径，且**不得重叠**。\n  允许的路径范围：${scope.join('、')}`
        : writeClass === 'read-only'
          ? `- 写入类别为 read-only：只读取，不得修改任何文件。`
          : '',
      ``,
      `请输出一个 JSON 计划块，格式严格如下：`,
      `<<<RUN_PLAN>>>`,
      `{`,
      `  "goal": "一句话目标",`,
      `  "workers": [`,
      `    {`,
      `      "key": "w1",`,
      `      "title": "子任务标题",`,
      `      "instruction": "可直接执行的完整指令（worker 看不到这段对话，必须自包含）",`,
      `      "adapter": "从上面可用 CLI 里选一个",`,
      `      "writeClass": "${writeClass}",`,
      writeClass === 'doc-write' ? `      "scope": ["docs/xxx.md"],` : '',
      `      "gitIsolation": "none",`,
      `      "dependsOn": [],`,
      `      "acceptanceCriteria": "可验证的验收点"`,
      `    }`,
      `  ],`,
      `  "synthesis": "汇总时必须回答的问题"`,
      `}`,
      `<<<END_RUN_PLAN>>>`,
      ``,
      `约束：dependsOn 只能引用本计划内更早的 key；worker 之间不得互相通信；不要嵌套编排；所有输出、计划与指令必须使用简体中文。`,
    ].filter(line => line !== '').join('\n')
  }
}

/** 按字节截断 UTF-8 字符串，避免把多字节字符或 UTF-16 代理对切成半个。 */
function truncateBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2)
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) low = mid
    else high = mid - 1
  }
  if (low > 0) {
    const lastCode = text.charCodeAt(low - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) low -= 1
  }
  return text.slice(0, low)
}
