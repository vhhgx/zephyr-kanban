import { cardProjectId } from '../domain/card.js'
import type { Card } from '../domain/card.js'
import type { WorkflowAction } from './workflow-engine.js'
import type { Difficulty, Purpose, RoutingCandidate, RoutingDecision, RoutingMode, WriteClass } from '../domain/routing.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { DifficultyConfig, PurposeRouting } from './settings-service.js'
import {
  DAILY_TOKEN_LIMIT_KEY,
  DEFAULT_WRITE_CLASS_BY_PURPOSE,
  DEFAULT_DOC_WRITE_SCOPES,
  DIFFICULTY_CONFIGS_KEY,
  DOC_WRITE_SCOPES_KEY,
  ORCHESTRATION_ENABLED_KEY,
  ORCHESTRATION_MAX_WORKERS_KEY,
  ORCHESTRATION_TIMEOUT_KEY,
  OVER_LIMIT_BEHAVIOR_KEY,
  PURPOSE_ROUTINGS_KEY,
  WRITE_CLASSES,
  WRITE_CLASS_BY_PURPOSE_KEY,
} from './settings-service.js'

// 配置类型唯一来源是 settings-service（同一份 JSON 配置既落库又被路由消费）。
export type { DifficultyConfig, PurposeRouting } from './settings-service.js'

/** 一次路由解析的完整产出：写进 trigger，并被执行链路消费。 */
export interface ResolvedRoute {
  readonly purpose: Purpose
  readonly difficulty: Difficulty
  readonly adapter: string
  readonly model: string | null
  readonly permissionMode: string | null
  /** 命中来源：用途映射 / 难度档 / 全局默认 / 会话优先。 */
  readonly source: 'purpose' | 'difficulty' | 'default' | 'session' | 'explicit'
  readonly decisionId: string | null
  /** 写入类别：决定这次任务能否并行拆给多个 worker。 */
  readonly writeClass: WriteClass
}

/** 路由解析入参：把触发上下文一次性传进来，避免服务层再去查卡。 */
export interface ResolveRouteInput {
  readonly card: Card
  readonly action: WorkflowAction
  readonly triggerId: string | null
  /** 卡片既有会话的 CLI：有值时优先复用（换 CLI 会失去续跑能力）。 */
  readonly sessionAdapterType?: string | null
  /** 引擎兜底默认 CLI：全局设置未显式配置 defaultAdapter 时优先回落到此值。 */
  readonly defaultAdapterType?: string | null
  /** 请求里显式指定的 adapter/model：最高优先级，直接写决策不猜。 */
  readonly explicitAdapterType?: string | null
  readonly explicitModel?: string | null
  /** 运行时已注册的 adapter 清单：用于剔除失效配置。 */
  readonly registeredAdapters: ReadonlySet<string>
}

/**
 * 路由服务：L1 规则路由 + 决策落库。
 *
 * 优先级（文档 §5.2）：
 *   请求显式 adapter/model > 卡片既有会话 > 用途映射 > 难度档映射 > 全局 defaultAdapter > 首个已注册
 *
 * 这一层只做纯规则判断，不调用模型（L2 主 agent 决策在 M2 才需要，且只处理
 * 「用途未配置 + 难度跨档」这类规则无法判定的情况）。
 */
export class RoutingService {
  constructor(
    private readonly repository: KanbanRepository,
    private readonly now: () => number,
    private readonly id: () => string,
  ) {}

  /**
   * 从 action 派生 purpose（§5.1）。
   * `conversation` 同时承载代码返工与文档批改，按卡片 reviewKind 区分。
   */
  derivePurpose(action: WorkflowAction, card: Card): Purpose {
    if (action === 'run_development') return 'development'
    if (action === 'conversation') {
      return card.reviewKind === 'document' ? 'document-edit' : 'rework'
    }
    if (action === 'draft_requirement') return 'requirement-draft'
    if (action === 'split_tasks') return 'task-split'
    if (action === 'review_project') return 'project-audit'
    if (action === 'digest_memo') return 'memo-digest'
    return 'development'
  }

  /**
   * 计算难度档（§5.3）。
   * 规则先算：验收清单条数（多文件信号）、历史失败次数（返工信号）。
   * 规则判不出来时保守取 standard —— 不因为「判不出」就升级到 heavy 烧钱。
   */
  calculateDifficulty(card: Card): Difficulty {
    const checklistItems = this.repository.listChecklistItems(card.id)
    const executions = this.repository.listExecutions(card.id)
    const reworkCount = executions.filter(item => item.status === 'failed').length
    // 历史返工 ≥ 1 或清单 ≥ 3 条 → heavy；有清单 → standard；其余 light。
    if (reworkCount >= 1 || checklistItems.length >= 3) return 'heavy'
    if (checklistItems.length > 0) return 'standard'
    return 'light'
  }

  /**
   * 解析一次路由并落库决策。
   * 配置里指向未注册 CLI 时逐级回退，最终兜底到全局默认，**绝不抛错**——
   * 路由失败不该让卡片卡住（文档 §10「路由 L1/L2 均失败 → 降级全局默认」）。
   */
  resolveRoute(input: ResolveRouteInput): ResolvedRoute {
    const startedAt = this.now()
    const purpose = this.derivePurpose(input.action, input.card)
    const difficulty = this.calculateDifficulty(input.card)
    const purposeRoutings = this.readRecord<PurposeRouting>(PURPOSE_ROUTINGS_KEY)
    const difficultyConfigs = this.readRecord<DifficultyConfig>(DIFFICULTY_CONFIGS_KEY)
    const defaultAdapter = this.resolveDefaultAdapter(input.registeredAdapters, input.defaultAdapterType)
    const candidates: RoutingCandidate[] = []

    let adapter: string | null = null
    let model: string | null = null
    let permissionMode: string | null = null
    let source: ResolvedRoute['source'] = 'default'

    // 1. 请求显式指定：最高优先级，直接采用（未注册仍允许记录，由执行侧报错）。
    const explicitAdapter = input.explicitAdapterType?.trim() ?? ''
    if (explicitAdapter !== '') {
      adapter = explicitAdapter
      model = input.explicitModel?.trim() || null
      source = 'explicit'
      candidates.push({ adapter: explicitAdapter, reason: '请求显式指定' })
    }

    // 2. 卡片既有会话：复用同一 CLI 以保住续跑能力。
    const sessionAdapter = input.sessionAdapterType?.trim() ?? ''
    if (adapter === null && sessionAdapter !== '' && input.registeredAdapters.has(sessionAdapter)) {
      adapter = sessionAdapter
      model = input.explicitModel?.trim() || null
      source = 'session'
      candidates.push({ adapter: sessionAdapter, reason: '卡片既有会话（保住续跑）' })
    }

    // 3. 用途映射：只在 CLI 已注册时采用，否则记入 candidates 说明为何落选。
    if (adapter === null) {
      const routing = purposeRoutings[purpose]
      if (routing !== undefined && routing.adapter !== '') {
        if (input.registeredAdapters.has(routing.adapter)) {
          adapter = routing.adapter
          model = routing.model ?? null
          permissionMode = routing.permissionMode ?? null
          source = 'purpose'
          candidates.push({
            adapter: routing.adapter,
            ...(routing.model === undefined ? {} : { model: routing.model }),
            reason: `用途「${purpose}」映射`,
          })
        } else {
          candidates.push({ adapter: routing.adapter, reason: `用途「${purpose}」映射的 CLI 未注册，已跳过` })
        }
      }
    }

    // 4. 难度档映射。
    if (adapter === null) {
      const config = difficultyConfigs[difficulty]
      if (config?.adapter !== undefined && config.adapter !== '') {
        if (input.registeredAdapters.has(config.adapter)) {
          adapter = config.adapter
          model = config.model ?? null
          permissionMode = config.permissionMode ?? null
          source = 'difficulty'
          candidates.push({
            adapter: config.adapter,
            ...(config.model === undefined ? {} : { model: config.model }),
            reason: `难度档「${difficulty}」映射`,
          })
        } else {
          candidates.push({ adapter: config.adapter, reason: `难度档「${difficulty}」映射的 CLI 未注册，已跳过` })
        }
      }
    }

    // 5. 全局默认（兜底）。
    if (adapter === null) {
      adapter = defaultAdapter
      source = 'default'
      candidates.push({ adapter: defaultAdapter, reason: '全局默认（兜底）' })
    }

    const latencyMs = this.now() - startedAt
    const decisionId = this.recordDecision({
      projectId: cardProjectId(input.card),
      cardId: input.card.id,
      triggerId: input.triggerId,
      purpose,
      difficulty,
      mode: source === 'explicit' ? 'manual' : 'rule',
      adapter,
      model,
      permissionMode,
      candidates,
      reason: this.reasonFor(source, purpose, difficulty),
      confidence: source === 'default' ? 0.4 : 1,
      latencyMs,
      overriddenBy: source === 'explicit' ? 'request' : null,
    })

    return { purpose, difficulty, adapter, model, permissionMode, source, decisionId, writeClass: this.writeClassFor(purpose) }
  }

  /**
   * 用途 → 写入类别。默认值来自 settings 的 `DEFAULT_WRITE_CLASS_BY_PURPOSE`，
   * 用户可在设置里逐用途覆盖。
   *
   * 这是编排并行的唯一判据：与难度档无关 —— 难度档只影响权限与超时。
   */
  writeClassFor(purpose: Purpose): WriteClass {
    const raw = this.repository.getSetting(WRITE_CLASS_BY_PURPOSE_KEY)
    if (raw !== null && raw.trim() !== '') {
      try {
        const parsed = JSON.parse(raw) as unknown
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const value = (parsed as Record<string, unknown>)[purpose]
          if (typeof value === 'string' && WRITE_CLASSES.has(value)) return value as WriteClass
        }
      } catch {
        // 坏配置回落默认，不让路由失败。
      }
    }
    return DEFAULT_WRITE_CLASS_BY_PURPOSE[purpose] ?? 'read-only'
  }

  /**
   * 某用途显式配置的 CLI（没配则 null）。
   *
   * 与 `resolveRoute` 的区别：这里**只**看用途映射，不做会话优先/难度档回落。
   * 编排用它回答「这个用途该派谁去干」，而 `resolveRoute` 回答的是
   * 「这张卡这次该用谁」—— 后者包含会话复用等单 agent 语义，不适合派 worker。
   */
  purposeAdapterFor(purpose: Purpose): string | null {
    const routings = this.readRecord<PurposeRouting>(PURPOSE_ROUTINGS_KEY)
    const adapter = routings[purpose]?.adapter?.trim() ?? ''
    return adapter === '' ? null : adapter
  }

  /** 文档写入的允许路径（供编排校验 scope）。 */
  docWriteScopes(): readonly string[] {
    const raw = this.repository.getSetting(DOC_WRITE_SCOPES_KEY)
    if (raw === null || raw.trim() === '') return DEFAULT_DOC_WRITE_SCOPES
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return DEFAULT_DOC_WRITE_SCOPES
      const cleaned = parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      return cleaned.length === 0 ? DEFAULT_DOC_WRITE_SCOPES : cleaned
    } catch {
      return DEFAULT_DOC_WRITE_SCOPES
    }
  }

  private reasonFor(source: ResolvedRoute['source'], purpose: Purpose, difficulty: Difficulty): string {
    if (source === 'explicit') return '请求显式指定 adapter/model'
    if (source === 'session') return '卡片既有会话优先，避免切换 CLI 失去续跑能力'
    if (source === 'purpose') return `命中用途映射：${purpose}`
    if (source === 'difficulty') return `命中难度档映射：${difficulty}`
    return '用途与难度档均未配置，回落全局默认'
  }

  /**
   * 全局默认的解析：设置里的 defaultAdapter 仅在已注册时生效，
   * 否则退到任一已注册 adapter（按名称排序取第一个，保证可复现）。
   */
  private resolveDefaultAdapter(registered: ReadonlySet<string>, fallbackDefault?: string | null): string {
    const configured = this.repository.getSetting('defaultAdapter')?.trim() ?? ''
    if (configured !== '' && registered.has(configured)) return configured
    const engineDefault = fallbackDefault?.trim() ?? ''
    if (engineDefault !== '' && registered.has(engineDefault)) return engineDefault
    const first = [...registered].sort()[0]
    // 完全没有注册 adapter 时返回空串：调用方据此判定「无法路由」。
    return first ?? ''
  }

  private readRecord<T>(key: string): Record<string, T> {
    const raw = this.repository.getSetting(key)
    if (raw === null || raw.trim() === '') return {}
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      return parsed as Record<string, T>
    } catch {
      return {}
    }
  }

  /**
   * 编排开关与护栏，供引擎在执行前读取。
   *
   * 权限档（readOnlyMode / workerDefaultMode）不在这里解析 —— 它们必须来自
   * **已注册的适配器实例**（各 CLI 的档位名字不通用），由 WorkflowEngine 补齐。
   */
  orchestrationConfig(registered: ReadonlySet<string>): {
    readonly enabled: boolean
    readonly masterAdapter: string
    readonly masterModel: string | null
    readonly maxWorkers: number
    readonly timeoutMinutes: number
  } {
    const enabled = this.repository.getSetting(ORCHESTRATION_ENABLED_KEY) !== 'false'
    const master = this.repository.getSetting('masterAdapter')?.trim() ?? ''
    const masterModel = this.repository.getSetting('masterModel')?.trim() ?? ''
    const rawWorkers = Number.parseInt(this.repository.getSetting(ORCHESTRATION_MAX_WORKERS_KEY) ?? '', 10)
    const rawTimeout = Number.parseInt(this.repository.getSetting(ORCHESTRATION_TIMEOUT_KEY) ?? '', 10)
    return {
      enabled,
      // 主 agent 未配置时跟随默认；都不可用则回落到第一个已注册。
      masterAdapter: (master !== '' && registered.has(master) ? master : this.resolveDefaultAdapter(registered)),
      masterModel: masterModel === '' ? null : masterModel,
      // 硬上限 5（文档 §11）。
      maxWorkers: Math.min(Number.isFinite(rawWorkers) && rawWorkers > 0 ? rawWorkers : 3, 5),
      timeoutMinutes: Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 60,
    }
  }

  /** 日 token 限额检查（M4）：返回是否放行与用量。 */
  checkDailyBudget(): { readonly allowed: boolean; readonly limit: number | null; readonly used: number; readonly behavior: 'reject' | 'warn' } {
    const rawLimit = Number.parseInt(this.repository.getSetting(DAILY_TOKEN_LIMIT_KEY) ?? '', 10)
    const behavior = this.repository.getSetting(OVER_LIMIT_BEHAVIOR_KEY) === 'warn' ? 'warn' : 'reject'
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
      return { allowed: true, limit: null, used: 0, behavior }
    }
    const startOfDay = new Date(this.now())
    startOfDay.setHours(0, 0, 0, 0)
    const used = this.repository.sumTokensSince(startOfDay.getTime())
    const allowed = behavior === 'warn' || used < rawLimit
    return { allowed, limit: rawLimit, used, behavior }
  }

  /**
   * 记录一次编排角色的路由决策（master / worker / synth）。
   *
   * 编排的 adapter 由主 agent 的计划决定，不走用途/难度档解析，因此这里只补
   * 审计留痕：模式记 `agent`（决定来自主 agent），purpose 记 `orchestration` 相关的
   * 用途，让日志页能完整解释「这次为什么用这个 CLI」。
   */
  recordOrchestrationDecision(input: {
    readonly card: Card
    readonly role: 'master' | 'worker' | 'synth'
    readonly adapter: string
    readonly model: string | null
    readonly permissionMode: string | null
    readonly groupId: string
  }): string {
    const purpose: Purpose = input.role === 'synth' ? 'orchestration-synth' : 'orchestration'
    return this.recordDecision({
      projectId: cardProjectId(input.card),
      cardId: input.card.id,
      triggerId: null,
      purpose,
      difficulty: null,
      // master/synth 由主 agent 决策；worker 由计划分派，同属 agent 模式。
      mode: 'agent',
      adapter: input.adapter,
      model: input.model,
      permissionMode: input.permissionMode,
      candidates: [{ adapter: input.adapter, reason: `编排 ${input.role}（组 ${input.groupId.slice(0, 8)}）` }],
      reason: `编排 ${input.role} 角色由运行计划分派`,
      confidence: 1,
      latencyMs: 0,
      overriddenBy: null,
    })
  }

  /**
   * 记录路由决策。
   */
  recordDecision(decision: Omit<RoutingDecision, 'id' | 'createdAt'>): string {
    const id = this.id()
    const createdAt = this.now()
    this.repository.insertRoutingDecision({
      id,
      projectId: decision.projectId,
      cardId: decision.cardId,
      triggerId: decision.triggerId,
      purpose: decision.purpose,
      difficulty: decision.difficulty,
      mode: decision.mode,
      adapter: decision.adapter,
      model: decision.model,
      permissionMode: decision.permissionMode,
      candidatesJson: decision.candidates === null ? null : JSON.stringify(decision.candidates),
      reason: decision.reason,
      confidence: decision.confidence,
      latencyMs: decision.latencyMs,
      overriddenBy: decision.overriddenBy,
      createdAt,
    })
    return id
  }

  /**
   * 查询路由决策历史。
   */
  listDecisions(filters: {
    projectId?: string
    purpose?: Purpose
    mode?: RoutingMode
    adapter?: string
    limit?: number
    offset?: number
  }): readonly RoutingDecision[] {
    return this.repository.listRoutingDecisions(filters)
  }
}
