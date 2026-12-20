import { invariant } from '../domain/errors.js'
import { assistantMemorySettings, parseAssistantMemory, type AssistantMemorySettings } from './assistant-memory.js'
import type { GitSplitGranularity, WorktreeRetention } from '../domain/git.js'
import type { WriteClass } from '../domain/routing.js'
import type { KanbanRepository } from '../storage/repositories.js'

export type { GitSplitGranularity, WorktreeRetention } from '../domain/git.js'

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type TerminalCursorStyle = 'block' | 'underline' | 'bar'
export type AcceptancePolicy = 'guided' | 'launcher'

export function acceptancePolicy(repository: Pick<KanbanRepository, 'getSetting'>): AcceptancePolicy {
  return repository.getSetting('acceptancePolicy') === 'launcher' ? 'launcher' : 'guided'
}

export interface BranchMerge {
  timing: 'on-acceptance' | 'manual'
  method: 'rebase-merge' | 'ff-only'
  cleanup: 'keep' | 'delete'
}

export function parseBranchMerge(value: unknown): BranchMerge {
  invariant(value && typeof value === 'object' && !Array.isArray(value), 'validation', '无效的合并设置')
  const { timing, method, cleanup } = value as Partial<BranchMerge>
  invariant(timing === 'on-acceptance' || timing === 'manual', 'validation', '请选择合并时机')
  invariant(method === 'rebase-merge' || method === 'ff-only', 'validation', '请选择合并方式')
  invariant(cleanup === 'keep' || cleanup === 'delete', 'validation', '请选择合并后是否保留分支')
  return { timing, method, cleanup }
}

export function branchMergeDefaults(repository: Pick<KanbanRepository, 'getSetting'>): BranchMerge {
  const value = repository.getSetting('branchMerge')
  if (value) return parseBranchMerge(JSON.parse(value))
  // 升级前协同任务均在验收后合并，留存设置只决定是否删除源分支。
  return { timing: 'on-acceptance', method: 'rebase-merge',
    cleanup: repository.getSetting('worktreeRetention') === 'merge-and-delete' ? 'delete' : 'keep' }
}

/** 技术栈/场景自动匹配提示词模板：命中项目依赖或特征文件时自动注入上下文。 */
export interface PromptProfile {
  readonly id: string
  readonly name: string
  readonly enabled: boolean
  /** 匹配的 package.json 依赖名（任一命中即生效，如 ['vue', 'nuxt']）。 */
  readonly matchDeps: readonly string[]
  /** 匹配的项目特征文件（任一存在即生效，如 ['prisma/schema.prisma', 'go.mod']）。 */
  readonly matchFiles: readonly string[]
  /** 注入的 Markdown 开发习惯/规范正文。 */
  readonly content: string
}

/** 用途路由：某个用途固定使用哪个 CLI / 模型 / 权限档。 */
export interface PurposeRouting {
  readonly adapter: string
  readonly model?: string
  readonly permissionMode?: string
}

/** 难度档映射：light / standard / heavy 各自的模型与参数。 */
export interface DifficultyConfig {
  readonly adapter?: string
  readonly model?: string
  readonly permissionMode?: string
  readonly timeoutMinutes?: number
  readonly maxWorkers?: number
}

/**
 * 无沙箱 / 全放行的权限档：只允许回环请求或 admin scope 令牌使用。
 *
 * 这是全局判据的唯一来源：路由层的 `assertPermissionModeAllowed` 用它挡单次请求的
 * `permissionMode`，设置服务的 `update` 用它挡「把危险档写成默认值」—— 后者同样危险，
 * 因为执行时缺省权限模式正是从设置里解析出来的，绕过它等价于绕过单次校验（AUD-04）。
 */
export const DANGEROUS_PERMISSION_MODES: ReadonlySet<string> = new Set([
  'bypassPermissions',
  'bypass_permissions',
  'danger-full-access',
  'yolo',
])

/** 特定适配器下的无沙箱 / 全自动放行档（如 pi 无内置闸门，opencode/kimi 的 auto）。 */
export function isDangerousPermissionMode(permissionMode: string | null | undefined, adapterType?: string | null): boolean {
  if (permissionMode !== null && permissionMode !== undefined && DANGEROUS_PERMISSION_MODES.has(permissionMode)) {
    return true
  }
  const adapter = adapterType?.trim()
  if (adapter === 'pi') return true
  if ((adapter === 'opencode' || adapter === 'kimi') && (permissionMode === 'auto' || permissionMode === null || permissionMode === undefined)) {
    return true
  }
  return false
}

/** 编排是否允许危险权限档：读取全局设置开关，供编排/协同链路统一判定。 */
export function orchestrationAllowsDangerousPermissionModes(repository: Pick<KanbanRepository, 'getSetting'>): boolean {
  return repository.getSetting(ORCHESTRATION_ALLOW_DANGEROUS_PERMISSION_MODES_KEY) === 'true'
}

export interface GlobalSettings {
  readonly assistantMemory: AssistantMemorySettings
  readonly codexSandbox: CodexSandboxMode | null
  readonly defaultAdapter: string | null
  readonly gitSplitGranularity: GitSplitGranularity
  readonly gitGuideDismissed: boolean
  readonly worktreeRetention: WorktreeRetention
  readonly branchMerge: BranchMerge
  readonly acceptancePolicy: AcceptancePolicy
  /** 每个 CLI 的默认权限模式（按 adapter 类型名索引）；缺省时跟随适配器声明。 */
  readonly defaultPermissionModes: Readonly<Record<string, string>>
  /** 每个 CLI 的默认模型（按 adapter 类型名索引）；缺省时跟随 CLI 自身默认。 */
  readonly defaultModels: Readonly<Record<string, string>>
  /** 每个 CLI 的默认思考/推理强度（按 adapter 类型名索引）；缺省时不额外传参。 */
  readonly defaultThinkingEfforts: Readonly<Record<string, string>>
  /** 用户自定义界面字体（VS Code 式）：填入本机已安装的字体名即优先使用，未安装则回退默认字体栈。 */
  readonly preferredFont: string | null
  /** 非工作树隔离（直接在项目目录）执行成功后是否也自动提交；默认关，由用户显式开启。 */
  readonly gitAutoCommitNonWorktree: boolean
  /** 自动提交的 commit message 模板；支持 {type} {scope} {title} 占位符。 */
  readonly gitCommitTemplate: string
  /** 终端等宽字体族（VS Code 式）：填入本机已安装字体名，未安装回退默认栈；null 用默认。 */
  readonly terminalFontFamily: string | null
  /** 终端字号（px），6..40；null 用默认。 */
  readonly terminalFontSize: number | null
  /** 终端行高倍数（相对字号），80..200（即 0.8..2.0）；null 用默认。 */
  readonly terminalLineHeight: number | null
  /** 终端光标样式；null 用默认（block）。 */
  readonly terminalCursorStyle: TerminalCursorStyle | null
  /** 终端光标是否闪烁；null 用默认（true）。 */
  readonly terminalCursorBlink: boolean | null
  // ---- 编排与路由（文档 §8 四分区）----
  /** 编排总开关：关闭时所有交互只走单 agent，不产生 master/worker。 */
  readonly orchestrationEnabled: boolean
  /** 编排是否允许危险权限档（bypassPermissions / danger-full-access / yolo 等）；默认关闭。 */
  readonly orchestrationAllowDangerousPermissionModes: boolean
  /** 主 agent 使用的 CLI；null 表示跟随 defaultAdapter。 */
  readonly masterAdapter: string | null
  /** 主 agent 使用的模型；null 表示跟随 CLI 默认。 */
  readonly masterModel: string | null
  /** 单组 worker 上限（1..5，硬上限 5）。 */
  readonly orchestrationMaxWorkers: number
  /** 组超时（分钟）。 */
  readonly orchestrationTimeoutMinutes: number
  /** 用途 → CLI/模型 映射。 */
  readonly purposeRoutings: Readonly<Record<string, PurposeRouting>>
  /** 难度档 → 参数 映射。 */
  readonly difficultyConfigs: Readonly<Record<string, DifficultyConfig>>
  /** 日 token 上限；null 表示不设限（M4）。 */
  readonly dailyTokenLimit: number | null
  /** 超限行为：reject 拒绝新编排 / warn 仅告警。 */
  readonly overLimitBehavior: 'reject' | 'warn'
  /** 路由决策日志保留天数（M4）。 */
  readonly decisionRetentionDays: number
  /** 用途 → 写入类别。决定编排能否并行：只读可并发、文档按范围并发、代码强制串行。 */
  readonly writeClassByPurpose: Readonly<Record<string, WriteClass>>
  /** 文档写入 agent 允许改动的路径（glob 或目录前缀）。 */
  readonly docWriteScopes: readonly string[]
  /** 全局系统提示词（所有项目默认注入，记录用户通用开发习惯）。 */
  readonly systemPrompt: string
  /** 技术栈/场景自动匹配提示词模板列表。 */
  readonly promptProfiles: readonly PromptProfile[]
  /** 是否自动读取项目根目录的 AGENTS.md / CLAUDE.md 并统一注入所有 CLI。 */
  readonly autoLoadRepoRules: boolean
  /** 是否自动探测并注入运行环境画像（OS / EOL / package.json 真实脚本）。 */
  readonly autoInjectEnvironment: boolean
}

export interface UpdateSettingsInput {
  readonly assistantMemory?: AssistantMemorySettings
  readonly codexSandbox?: CodexSandboxMode | null
  readonly defaultAdapter?: string | null
  readonly gitSplitGranularity?: GitSplitGranularity
  readonly gitGuideDismissed?: boolean
  readonly worktreeRetention?: WorktreeRetention
  readonly branchMerge?: BranchMerge
  readonly acceptancePolicy?: AcceptancePolicy
  readonly defaultPermissionModes?: Readonly<Record<string, string>>
  readonly defaultModels?: Readonly<Record<string, string>>
  readonly defaultThinkingEfforts?: Readonly<Record<string, string>>
  readonly preferredFont?: string | null
  readonly gitAutoCommitNonWorktree?: boolean
  readonly gitCommitTemplate?: string | null
  readonly terminalFontFamily?: string | null
  readonly terminalFontSize?: number | null
  readonly terminalLineHeight?: number | null
  readonly terminalCursorStyle?: TerminalCursorStyle | null
  readonly terminalCursorBlink?: boolean | null
  readonly orchestrationEnabled?: boolean
  readonly orchestrationAllowDangerousPermissionModes?: boolean
  readonly masterAdapter?: string | null
  readonly masterModel?: string | null
  readonly orchestrationMaxWorkers?: number
  readonly orchestrationTimeoutMinutes?: number
  readonly purposeRoutings?: Readonly<Record<string, PurposeRouting>>
  readonly difficultyConfigs?: Readonly<Record<string, DifficultyConfig>>
  readonly dailyTokenLimit?: number | null
  readonly overLimitBehavior?: 'reject' | 'warn'
  readonly decisionRetentionDays?: number
  readonly writeClassByPurpose?: Readonly<Record<string, WriteClass>>
  readonly docWriteScopes?: readonly string[]
  readonly systemPrompt?: string
  readonly promptProfiles?: readonly PromptProfile[]
  readonly autoLoadRepoRules?: boolean
  readonly autoInjectEnvironment?: boolean
}

export interface UpdateSettingsOptions {
  /**
   * 是否允许写入危险权限档（`DANGEROUS_PERMISSION_MODES` 里的值，以及
   * `codexSandbox = danger-full-access`）。只有回环请求或 admin scope 令牌可以传 true；
   * 默认 false —— 缺省即拒绝，避免新增调用点忘记收口。
   */
  readonly allowDangerousPermissionModes?: boolean
}

const CODEX_SANDBOX_KEY = 'codexSandbox'
export const DEFAULT_ADAPTER_KEY = 'defaultAdapter'
export const GIT_SPLIT_GRANULARITY_KEY = 'gitSplitGranularity'
export const GIT_GUIDE_DISMISSED_KEY = 'gitGuideDismissed'
export const WORKTREE_RETENTION_KEY = 'worktreeRetention'
export const DEFAULT_PERMISSION_MODES_KEY = 'defaultPermissionModes'
export const DEFAULT_MODELS_KEY = 'defaultModels'
export const DEFAULT_THINKING_EFFORTS_KEY = 'defaultThinkingEfforts'
export const THINKING_EFFORTS: ReadonlySet<string> = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export const PREFERRED_FONT_KEY = 'preferredFont'
export const GIT_AUTO_COMMIT_NON_WORKTREE_KEY = 'gitAutoCommitNonWorktree'
export const GIT_COMMIT_TEMPLATE_KEY = 'gitCommitTemplate'
export const TERMINAL_FONT_FAMILY_KEY = 'terminalFontFamily'
export const TERMINAL_FONT_SIZE_KEY = 'terminalFontSize'
export const TERMINAL_LINE_HEIGHT_KEY = 'terminalLineHeight'
export const TERMINAL_CURSOR_STYLE_KEY = 'terminalCursorStyle'
export const TERMINAL_CURSOR_BLINK_KEY = 'terminalCursorBlink'
export const ORCHESTRATION_ENABLED_KEY = 'orchestrationEnabled'
export const ORCHESTRATION_ALLOW_DANGEROUS_PERMISSION_MODES_KEY = 'orchestrationAllowDangerousPermissionModes'
export const MASTER_ADAPTER_KEY = 'masterAdapter'
export const MASTER_MODEL_KEY = 'masterModel'
export const ORCHESTRATION_MAX_WORKERS_KEY = 'orchestrationMaxWorkers'
export const ORCHESTRATION_TIMEOUT_KEY = 'orchestrationTimeoutMinutes'
export const PURPOSE_ROUTINGS_KEY = 'purposeRoutings'
export const DIFFICULTY_CONFIGS_KEY = 'difficultyConfigs'
export const DAILY_TOKEN_LIMIT_KEY = 'dailyTokenLimit'
export const OVER_LIMIT_BEHAVIOR_KEY = 'overLimitBehavior'
export const DECISION_RETENTION_DAYS_KEY = 'decisionRetentionDays'
/** 单组 worker 硬上限（文档 §11）：即便配置更大也只取 5。 */
export const MAX_WORKERS_HARD_LIMIT = 5
export const DEFAULT_DECISION_RETENTION_DAYS = 90
/** 自动提交的默认 message 模板：约定式提交头，占位符在执行时按卡片渲染。 */
export const DEFAULT_GIT_COMMIT_TEMPLATE = '{type}({scope}): {title}'
const CODEX_SANDBOX_MODES: readonly CodexSandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']
const GIT_SPLIT_GRANULARITIES: readonly GitSplitGranularity[] = ['task', 'feature', 'document']
const WORKTREE_RETENTIONS: readonly WorktreeRetention[] = ['keep', 'merge-and-delete']
const TERMINAL_CURSOR_STYLES: readonly TerminalCursorStyle[] = ['block', 'underline', 'bar']
const ADAPTER_TYPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i
// 字体名最终会被注入 CSS 变量：禁止会破坏 CSS 语法或构成注入的字符（分号、花括号、尖括号等）。
const FONT_NAME_PATTERN = /^[^{};\n\r<>&$`\\]{1,200}$/

/**
 * 可路由用途白名单（文档 §5.1）：与 `RoutingService.derivePurpose` 的产出保持一致。
 * 未知键在写入时丢弃，避免前端拼错字段后配置静默堆积。
 */
export const ROUTABLE_PURPOSES: ReadonlySet<string> = new Set([
  'development',
  'rework',
  'document-edit',
  'requirement-draft',
  'task-split',
  'project-audit',
  'audit-arbiter',
  'memo-digest',
])

/** 难度档白名单（文档 §5.3）。 */
export const DIFFICULTIES: ReadonlySet<string> = new Set(['light', 'standard', 'heavy'])

/** 写入类别白名单。 */
export const WRITE_CLASSES: ReadonlySet<string> = new Set(['read-only', 'doc-write', 'code-write'])

/**
 * 用途 → 写入类别的默认映射。
 *
 * 这是「编排能否并行」的判据：只读可任意并发，文档按路径范围并发，
 * 代码必须串行。默认值按用途的本质给出，用户可在设置里逐项覆盖。
 */
export const DEFAULT_WRITE_CLASS_BY_PURPOSE: Readonly<Record<string, WriteClass>> = {
  // 纯读取：审查、调研、备忘分析、产出为文本的规划类。
  'project-audit': 'read-only',
  'audit-arbiter': 'read-only',
  'memo-digest': 'read-only',
  'requirement-draft': 'read-only',
  'task-split': 'read-only',
  // 文档：可并行，但每个 worker 必须声明互不重叠的路径范围。
  'document-edit': 'doc-write',
  // 代码：同目录并发写必然冲突，强制串行。
  'development': 'code-write',
  'rework': 'code-write',
}

/** 文档写入的默认允许路径：项目文档目录 + 根级 Markdown。 */
export const DEFAULT_DOC_WRITE_SCOPES: readonly string[] = ['docs/**', '*.md']

export const WRITE_CLASS_BY_PURPOSE_KEY = 'writeClassByPurpose'
export const DOC_WRITE_SCOPES_KEY = 'docWriteScopes'
export const SYSTEM_PROMPT_KEY = 'systemPrompt'
export const PROMPT_PROFILES_KEY = 'promptProfiles'
export const AUTO_LOAD_REPO_RULES_KEY = 'autoLoadRepoRules'
export const AUTO_INJECT_ENVIRONMENT_KEY = 'autoInjectEnvironment'

/**
 * 文档位置不再走设置：每个项目固定挂 `<项目>/docs`，另有需要时在文档审阅面板单独追加文档根。
 * 因此历史上写入 settings 表的 documentMode / defaultDocumentRoot 两个 key 读取侧不再引用，
 * 也不再清理 —— 值留在库里无害，且清理语句会平白多一次破坏性写入。
 */
export class SettingsService {
  constructor(private readonly repository: KanbanRepository) {}

  get(): GlobalSettings {
    const sandbox = this.repository.getSetting(CODEX_SANDBOX_KEY)
    const adapter = this.repository.getSetting(DEFAULT_ADAPTER_KEY)
    const granularity = this.repository.getSetting(GIT_SPLIT_GRANULARITY_KEY)
    const guideDismissed = this.repository.getSetting(GIT_GUIDE_DISMISSED_KEY)
    const retention = this.repository.getSetting(WORKTREE_RETENTION_KEY)
    return {
      codexSandbox: CODEX_SANDBOX_MODES.find(item => item === sandbox) ?? null,
      defaultAdapter: adapter === null || adapter === '' ? null : adapter,
      gitSplitGranularity: GIT_SPLIT_GRANULARITIES.find(item => item === granularity) ?? 'feature',
      gitGuideDismissed: guideDismissed === 'true',
      worktreeRetention: WORKTREE_RETENTIONS.find(item => item === retention) ?? 'keep',
      branchMerge: branchMergeDefaults(this.repository),
      acceptancePolicy: acceptancePolicy(this.repository),
      assistantMemory: assistantMemorySettings(this.repository),
      defaultPermissionModes: this.readPermissionModes(),
      defaultModels: this.readJsonRecord<string>(DEFAULT_MODELS_KEY),
      defaultThinkingEfforts: this.readJsonRecord<string>(DEFAULT_THINKING_EFFORTS_KEY),
      preferredFont: this.readPreferredFont(),
      gitAutoCommitNonWorktree: this.repository.getSetting(GIT_AUTO_COMMIT_NON_WORKTREE_KEY) === 'true',
      gitCommitTemplate: this.readCommitTemplate(),
      terminalFontFamily: this.readTerminalFontFamily(),
      terminalFontSize: this.readTerminalFontSize(),
      terminalLineHeight: this.readTerminalLineHeight(),
      terminalCursorStyle: this.readTerminalCursorStyle(),
      terminalCursorBlink: this.readTerminalCursorBlink(),
      orchestrationEnabled: this.repository.getSetting(ORCHESTRATION_ENABLED_KEY) !== 'false',
      orchestrationAllowDangerousPermissionModes: orchestrationAllowsDangerousPermissionModes(this.repository),
      masterAdapter: this.readOptionalString(MASTER_ADAPTER_KEY),
      masterModel: this.readOptionalString(MASTER_MODEL_KEY),
      orchestrationMaxWorkers: this.readBoundedInt(ORCHESTRATION_MAX_WORKERS_KEY, 3, 1, MAX_WORKERS_HARD_LIMIT),
      orchestrationTimeoutMinutes: this.readBoundedInt(ORCHESTRATION_TIMEOUT_KEY, 60, 1, 24 * 60),
      purposeRoutings: this.readJsonRecord<PurposeRouting>(PURPOSE_ROUTINGS_KEY),
      difficultyConfigs: this.readJsonRecord<DifficultyConfig>(DIFFICULTY_CONFIGS_KEY),
      dailyTokenLimit: this.readOptionalPositiveInt(DAILY_TOKEN_LIMIT_KEY),
      overLimitBehavior: this.repository.getSetting(OVER_LIMIT_BEHAVIOR_KEY) === 'warn' ? 'warn' : 'reject',
      decisionRetentionDays: this.readBoundedInt(DECISION_RETENTION_DAYS_KEY, DEFAULT_DECISION_RETENTION_DAYS, 1, 3650),
      writeClassByPurpose: this.readWriteClasses(),
      docWriteScopes: this.readDocWriteScopes(),
      systemPrompt: this.repository.getSetting(SYSTEM_PROMPT_KEY) ?? '',
      promptProfiles: this.readPromptProfiles(),
      autoLoadRepoRules: this.repository.getSetting(AUTO_LOAD_REPO_RULES_KEY) !== 'false',
      autoInjectEnvironment: this.repository.getSetting(AUTO_INJECT_ENVIRONMENT_KEY) !== 'false',
    }
  }

  private readPromptProfiles(): readonly PromptProfile[] {
    const raw = this.repository.getSetting(PROMPT_PROFILES_KEY)
    if (raw === null || raw.trim() === '') return []
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed
        .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
        .map((item, idx) => ({
          id: typeof item.id === 'string' && item.id.trim() !== '' ? item.id.trim() : `profile-${idx + 1}`,
          name: typeof item.name === 'string' ? item.name.trim() : '未命名模板',
          enabled: item.enabled !== false,
          matchDeps: Array.isArray(item.matchDeps) ? item.matchDeps.filter((d): d is string => typeof d === 'string' && d.trim() !== '').map(d => d.trim()) : [],
          matchFiles: Array.isArray(item.matchFiles) ? item.matchFiles.filter((f): f is string => typeof f === 'string' && f.trim() !== '').map(f => f.trim()) : [],
          content: typeof item.content === 'string' ? item.content : '',
        }))
        .slice(0, 20)
    } catch {
      return []
    }
  }

  /** 写入类别：默认值打底，库里的覆盖项逐条覆盖（非法值忽略）。 */
  private readWriteClasses(): Record<string, WriteClass> {
    const stored = this.readJsonRecord<string>(WRITE_CLASS_BY_PURPOSE_KEY)
    const merged: Record<string, WriteClass> = { ...DEFAULT_WRITE_CLASS_BY_PURPOSE }
    for (const [purpose, value] of Object.entries(stored)) {
      if (ROUTABLE_PURPOSES.has(purpose) && WRITE_CLASSES.has(value)) merged[purpose] = value as WriteClass
    }
    return merged
  }

  private readDocWriteScopes(): readonly string[] {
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

  private readOptionalString(key: string): string | null {
    const raw = this.repository.getSetting(key)
    if (raw === null || raw.trim() === '') return null
    return raw.trim()
  }

  private readBoundedInt(key: string, fallback: number, min: number, max: number): number {
    const raw = this.repository.getSetting(key)
    if (raw === null || raw.trim() === '') return fallback
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(Math.max(parsed, min), max)
  }

  private readOptionalPositiveInt(key: string): number | null {
    const raw = this.repository.getSetting(key)
    if (raw === null || raw.trim() === '') return null
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed) || parsed <= 0) return null
    return parsed
  }

  private readJsonRecord<T>(key: string): Record<string, T> {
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

  private readTerminalFontFamily(): string | null {
    const raw = this.repository.getSetting(TERMINAL_FONT_FAMILY_KEY)
    if (raw === null || raw.trim() === '') return null
    return raw.trim()
  }

  private readTerminalFontSize(): number | null {
    const raw = this.repository.getSetting(TERMINAL_FONT_SIZE_KEY)
    if (raw === null || raw.trim() === '') return null
    const parsed = Number.parseInt(raw, 10)
    return Number.isInteger(parsed) && parsed >= 6 && parsed <= 40 ? parsed : null
  }

  private readTerminalLineHeight(): number | null {
    const raw = this.repository.getSetting(TERMINAL_LINE_HEIGHT_KEY)
    if (raw === null || raw.trim() === '') return null
    const parsed = Number.parseInt(raw, 10)
    return Number.isInteger(parsed) && parsed >= 80 && parsed <= 200 ? parsed : null
  }

  private readTerminalCursorStyle(): TerminalCursorStyle | null {
    const raw = this.repository.getSetting(TERMINAL_CURSOR_STYLE_KEY)
    return TERMINAL_CURSOR_STYLES.find(item => item === raw) ?? null
  }

  private readTerminalCursorBlink(): boolean | null {
    const raw = this.repository.getSetting(TERMINAL_CURSOR_BLINK_KEY)
    if (raw === 'true') return true
    if (raw === 'false') return false
    return null
  }

  private readCommitTemplate(): string {
    const raw = this.repository.getSetting(GIT_COMMIT_TEMPLATE_KEY)
    return raw === null || raw.trim() === '' ? DEFAULT_GIT_COMMIT_TEMPLATE : raw.trim()
  }

  private readPreferredFont(): string | null {
    const raw = this.repository.getSetting(PREFERRED_FONT_KEY)
    if (raw === null || raw.trim() === '') return null
    return raw.trim()
  }

  private readPermissionModes(): Readonly<Record<string, string>> {
    const raw = this.repository.getSetting(DEFAULT_PERMISSION_MODES_KEY)
    if (raw === null || raw === '') return {}
    try {
      const parsed = JSON.parse(raw) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
      return Object.fromEntries(
        Object.entries(parsed).filter(([key, value]) => ADAPTER_TYPE_PATTERN.test(key) && typeof value === 'string'),
      )
    } catch {
      return {}
    }
  }

  update(input: UpdateSettingsInput, options: UpdateSettingsOptions = {}): GlobalSettings {
    return this.repository.transaction(() => {
    const allowDangerous = options.allowDangerousPermissionModes === true
    if ('codexSandbox' in input) {
      const value = input.codexSandbox ?? null
      invariant(value === null || CODEX_SANDBOX_MODES.includes(value), 'validation', 'Codex 沙箱模式必须是 read-only、workspace-write 或 danger-full-access')
      // 沙箱模式会成为 CodexAdapter 的默认权限档：写入危险档等同于放开无沙箱执行。
      invariant(value === null || !DANGEROUS_PERMISSION_MODES.has(value) || allowDangerous, 'forbidden', '该权限模式仅限本机或管理员令牌使用', { codexSandbox: value })
      this.repository.setSetting(CODEX_SANDBOX_KEY, value ?? '')
    }
    if ('defaultAdapter' in input) {
      const value = input.defaultAdapter?.trim() ?? ''
      invariant(value === '' || ADAPTER_TYPE_PATTERN.test(value), 'validation', '默认 CLI Agent 必须是合法的 adapter 类型名')
      this.repository.setSetting(DEFAULT_ADAPTER_KEY, value)
    }
    if ('gitSplitGranularity' in input) {
      invariant(GIT_SPLIT_GRANULARITIES.includes(input.gitSplitGranularity as GitSplitGranularity), 'validation', '工作树拆分维度必须是 task、feature 或 document')
      this.repository.setSetting(GIT_SPLIT_GRANULARITY_KEY, input.gitSplitGranularity as GitSplitGranularity)
    }
    if ('gitGuideDismissed' in input) {
      invariant(typeof input.gitGuideDismissed === 'boolean', 'validation', 'gitGuideDismissed 必须是布尔值')
      this.repository.setSetting(GIT_GUIDE_DISMISSED_KEY, input.gitGuideDismissed ? 'true' : 'false')
    }
    if ('assistantMemory' in input) {
      this.repository.setSetting('assistantMemory', JSON.stringify(parseAssistantMemory(input.assistantMemory)))
    }
    if ('acceptancePolicy' in input) {
      invariant(input.acceptancePolicy === 'guided' || input.acceptancePolicy === 'launcher', 'validation', '无效的验收试运行方式')
      this.repository.setSetting('acceptancePolicy', input.acceptancePolicy)
    }
    if ('branchMerge' in input) {
      this.repository.setSetting('branchMerge', JSON.stringify(parseBranchMerge(input.branchMerge)))
    }
    if ('worktreeRetention' in input) {
      invariant(WORKTREE_RETENTIONS.includes(input.worktreeRetention as WorktreeRetention), 'validation', '工作树留存策略必须是 keep 或 merge-and-delete')
      this.repository.setSetting(WORKTREE_RETENTION_KEY, input.worktreeRetention as WorktreeRetention)
    }
    if ('defaultPermissionModes' in input) {
      const modes = input.defaultPermissionModes
      invariant(typeof modes === 'object' && modes !== null && !Array.isArray(modes), 'validation', '默认权限模式必须是对象')
      for (const [adapter, mode] of Object.entries(modes)) {
        invariant(ADAPTER_TYPE_PATTERN.test(adapter) && typeof mode === 'string' && mode.length > 0 && mode.length <= 64, 'validation', '默认权限模式的键或值不合法')
        // 默认权限档会在执行缺省时被 `ensureTrigger` 直接采用，因此写入危险档同样要收口。
        invariant(!isDangerousPermissionMode(mode, adapter) || allowDangerous, 'forbidden', '该权限模式仅限本机或管理员令牌使用', { adapter, permissionMode: mode })
      }
      this.repository.setSetting(DEFAULT_PERMISSION_MODES_KEY, JSON.stringify(modes))
    }
    if ('defaultModels' in input) {
      const models = input.defaultModels
      invariant(typeof models === 'object' && models !== null && !Array.isArray(models), 'validation', '默认模型必须是对象')
      const cleaned: Record<string, string> = {}
      for (const [adapter, model] of Object.entries(models)) {
        const trimmed = typeof model === 'string' ? model.trim() : ''
        invariant(ADAPTER_TYPE_PATTERN.test(adapter) && trimmed.length <= 200 && !/[\n\r]/.test(trimmed), 'validation', '默认模型的键或值不合法')
        if (trimmed !== '') cleaned[adapter] = trimmed
      }
      this.repository.setSetting(DEFAULT_MODELS_KEY, JSON.stringify(cleaned))
    }
    if ('defaultThinkingEfforts' in input) {
      const efforts = input.defaultThinkingEfforts
      invariant(typeof efforts === 'object' && efforts !== null && !Array.isArray(efforts), 'validation', '默认思考强度必须是对象')
      const cleaned: Record<string, string> = {}
      for (const [adapter, effort] of Object.entries(efforts)) {
        const trimmed = typeof effort === 'string' ? effort.trim() : ''
        invariant(ADAPTER_TYPE_PATTERN.test(adapter) && (trimmed === '' || THINKING_EFFORTS.has(trimmed)), 'validation', '默认思考强度的键或值不合法')
        if (trimmed !== '') cleaned[adapter] = trimmed
      }
      this.repository.setSetting(DEFAULT_THINKING_EFFORTS_KEY, JSON.stringify(cleaned))
    }
    if ('preferredFont' in input) {
      const value = input.preferredFont?.trim() ?? ''
      invariant(value === '' || FONT_NAME_PATTERN.test(value), 'validation', '字体名称不合法：长度 200 字符以内，且不能包含分号、花括号等特殊字符')
      this.repository.setSetting(PREFERRED_FONT_KEY, value)
    }
    if ('gitAutoCommitNonWorktree' in input) {
      invariant(typeof input.gitAutoCommitNonWorktree === 'boolean', 'validation', 'gitAutoCommitNonWorktree 必须是布尔值')
      this.repository.setSetting(GIT_AUTO_COMMIT_NON_WORKTREE_KEY, input.gitAutoCommitNonWorktree ? 'true' : 'false')
    }
    if ('gitCommitTemplate' in input) {
      const value = input.gitCommitTemplate?.trim() ?? ''
      invariant(value === '' || (value.length <= 200 && !value.includes('\n') && !value.includes('\r')), 'validation', '提交模板必须是 200 字符以内的单行文本')
      // 空值表示恢复默认模板：清库让 read 侧回落 DEFAULT_GIT_COMMIT_TEMPLATE。
      this.repository.setSetting(GIT_COMMIT_TEMPLATE_KEY, value)
    }
    if ('terminalFontFamily' in input) {
      const value = input.terminalFontFamily?.trim() ?? ''
      invariant(value === '' || FONT_NAME_PATTERN.test(value), 'validation', '终端字体名称不合法：长度 200 字符以内，且不能包含分号、花括号等特殊字符')
      this.repository.setSetting(TERMINAL_FONT_FAMILY_KEY, value)
    }
    if ('terminalFontSize' in input) {
      const value = input.terminalFontSize ?? null
      invariant(value === null || (Number.isInteger(value) && value >= 6 && value <= 40), 'validation', '终端字号必须是 6..40 之间的整数')
      this.repository.setSetting(TERMINAL_FONT_SIZE_KEY, value === null ? '' : String(value))
    }
    if ('terminalLineHeight' in input) {
      const value = input.terminalLineHeight ?? null
      invariant(value === null || (Number.isInteger(value) && value >= 80 && value <= 200), 'validation', '终端行高必须是 80..200 之间的整数（百分数）')
      this.repository.setSetting(TERMINAL_LINE_HEIGHT_KEY, value === null ? '' : String(value))
    }
    if ('terminalCursorStyle' in input) {
      const value = input.terminalCursorStyle ?? null
      invariant(value === null || TERMINAL_CURSOR_STYLES.includes(value), 'validation', '终端光标样式必须是 block、underline 或 bar')
      this.repository.setSetting(TERMINAL_CURSOR_STYLE_KEY, value ?? '')
    }
    if ('terminalCursorBlink' in input) {
      const value = input.terminalCursorBlink ?? null
      invariant(value === null || typeof value === 'boolean', 'validation', '终端光标闪烁必须是布尔值')
      this.repository.setSetting(TERMINAL_CURSOR_BLINK_KEY, value === null ? '' : value ? 'true' : 'false')
    }
    // ---- 编排与路由 ----
    if ('orchestrationEnabled' in input) {
      invariant(typeof input.orchestrationEnabled === 'boolean', 'validation', 'orchestrationEnabled 必须是布尔值')
      this.repository.setSetting(ORCHESTRATION_ENABLED_KEY, input.orchestrationEnabled ? 'true' : 'false')
    }
    if ('orchestrationAllowDangerousPermissionModes' in input) {
      const value = input.orchestrationAllowDangerousPermissionModes
      invariant(typeof value === 'boolean', 'validation', 'orchestrationAllowDangerousPermissionModes 必须是布尔值')
      // 放开编排中的危险权限档等同于允许无沙箱执行，写入同样只限本机或管理员令牌。
      invariant(!value || allowDangerous, 'forbidden', '该权限模式仅限本机或管理员令牌使用')
      this.repository.setSetting(ORCHESTRATION_ALLOW_DANGEROUS_PERMISSION_MODES_KEY, value ? 'true' : 'false')
    }
    if ('masterAdapter' in input) {
      const value = input.masterAdapter?.trim() ?? ''
      invariant(value === '' || ADAPTER_TYPE_PATTERN.test(value), 'validation', '主 Agent CLI 必须是合法的 adapter 类型名')
      this.repository.setSetting(MASTER_ADAPTER_KEY, value)
    }
    if ('masterModel' in input) {
      // 模型名自由文本：多数 CLI 无列举命令，按文档 §14「不做强制枚举」，只做长度与字符约束。
      const value = input.masterModel?.trim() ?? ''
      invariant(value === '' || (value.length <= 200 && !/[\n\r]/.test(value)), 'validation', '主 Agent 模型名必须是 200 字符以内的单行文本')
      this.repository.setSetting(MASTER_MODEL_KEY, value)
    }
    if ('orchestrationMaxWorkers' in input) {
      const value = input.orchestrationMaxWorkers
      invariant(typeof value === 'number' && Number.isInteger(value) && value >= 1, 'validation', '单组 worker 上限必须是正整数')
      // 硬上限 5（文档 §11）：超出的配置值直接夹紧，而不是拒绝，避免老配置写不进。
      this.repository.setSetting(ORCHESTRATION_MAX_WORKERS_KEY, String(Math.min(value, MAX_WORKERS_HARD_LIMIT)))
    }
    if ('orchestrationTimeoutMinutes' in input) {
      const value = input.orchestrationTimeoutMinutes
      invariant(typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 24 * 60, 'validation', '组超时必须是 1..1440 分钟之间的整数')
      this.repository.setSetting(ORCHESTRATION_TIMEOUT_KEY, String(value))
    }
    if ('purposeRoutings' in input) {
      const routings = this.normalizePurposeRoutings(input.purposeRoutings, allowDangerous)
      this.repository.setSetting(PURPOSE_ROUTINGS_KEY, JSON.stringify(routings))
    }
    if ('difficultyConfigs' in input) {
      const configs = this.normalizeDifficultyConfigs(input.difficultyConfigs, allowDangerous)
      this.repository.setSetting(DIFFICULTY_CONFIGS_KEY, JSON.stringify(configs))
    }
    if ('dailyTokenLimit' in input) {
      const value = input.dailyTokenLimit ?? null
      invariant(value === null || (Number.isInteger(value) && value > 0), 'validation', '日 token 上限必须是正整数或 null')
      this.repository.setSetting(DAILY_TOKEN_LIMIT_KEY, value === null ? '' : String(value))
    }
    if ('overLimitBehavior' in input) {
      const value = input.overLimitBehavior
      invariant(value === 'reject' || value === 'warn', 'validation', '超限行为必须是 reject 或 warn')
      this.repository.setSetting(OVER_LIMIT_BEHAVIOR_KEY, value)
    }
    if ('decisionRetentionDays' in input) {
      const value = input.decisionRetentionDays
      invariant(typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 3650, 'validation', '决策日志保留天数必须是 1..3650 之间的整数')
      this.repository.setSetting(DECISION_RETENTION_DAYS_KEY, String(value))
    }
    if ('writeClassByPurpose' in input) {
      const input2 = input.writeClassByPurpose
      invariant(typeof input2 === 'object' && input2 !== null && !Array.isArray(input2), 'validation', '写入类别映射必须是对象')
      // 只存与默认值不同的覆盖项，保持配置表干净；未知用途/非法类别直接丢弃。
      const overrides: Record<string, WriteClass> = {}
      for (const [purpose, value] of Object.entries(input2)) {
        if (!ROUTABLE_PURPOSES.has(purpose) || !WRITE_CLASSES.has(value)) continue
        if (DEFAULT_WRITE_CLASS_BY_PURPOSE[purpose] !== value) overrides[purpose] = value as WriteClass
      }
      this.repository.setSetting(WRITE_CLASS_BY_PURPOSE_KEY, JSON.stringify(overrides))
    }
    if ('docWriteScopes' in input) {
      const scopes = input.docWriteScopes
      invariant(Array.isArray(scopes), 'validation', '文档写入范围必须是数组')
      const cleaned = scopes
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(item => item !== '' && item.length <= 200)
      invariant(cleaned.length <= 32, 'validation', '文档写入范围最多 32 条')
      this.repository.setSetting(DOC_WRITE_SCOPES_KEY, JSON.stringify(cleaned))
    }
    if ('systemPrompt' in input) {
      const value = typeof input.systemPrompt === 'string' ? input.systemPrompt.trim() : ''
      invariant(value.length <= 16_384, 'validation', '全局系统提示词不能超过 16384 字符')
      this.repository.setSetting(SYSTEM_PROMPT_KEY, value)
    }
    if ('promptProfiles' in input) {
      invariant(Array.isArray(input.promptProfiles), 'validation', '技术栈模板列表必须是数组')
      invariant(input.promptProfiles.length <= 20, 'validation', '技术栈模板最多配置 20 条')
      const cleaned: PromptProfile[] = input.promptProfiles.map((item, idx) => {
        invariant(item !== null && typeof item === 'object', 'validation', '技术栈模板格式不合法')
        const name = typeof item.name === 'string' ? item.name.trim() : ''
        invariant(name.length > 0 && name.length <= 80, 'validation', '模板名称不能为空且不超过 80 字')
        const content = typeof item.content === 'string' ? item.content.trim() : ''
        invariant(content.length <= 8_192, 'validation', `模板「${name}」正文不能超过 8192 字符`)
        const matchDeps = Array.isArray(item.matchDeps)
          ? item.matchDeps.filter((d: unknown): d is string => typeof d === 'string').map((d: string) => d.trim()).filter(Boolean).slice(0, 20)
          : []
        const matchFiles = Array.isArray(item.matchFiles)
          ? item.matchFiles.filter((f: unknown): f is string => typeof f === 'string').map((f: string) => f.trim()).filter(Boolean).slice(0, 20)
          : []
        return {
          id: typeof item.id === 'string' && item.id.trim() !== '' ? item.id.trim() : `profile-${Date.now()}-${idx}`,
          name,
          enabled: item.enabled !== false,
          matchDeps,
          matchFiles,
          content,
        }
      })
      this.repository.setSetting(PROMPT_PROFILES_KEY, JSON.stringify(cleaned))
    }
    if ('autoLoadRepoRules' in input) {
      invariant(typeof input.autoLoadRepoRules === 'boolean', 'validation', 'autoLoadRepoRules 必须是布尔值')
      this.repository.setSetting(AUTO_LOAD_REPO_RULES_KEY, input.autoLoadRepoRules ? 'true' : 'false')
    }
    if ('autoInjectEnvironment' in input) {
      invariant(typeof input.autoInjectEnvironment === 'boolean', 'validation', 'autoInjectEnvironment 必须是布尔值')
      this.repository.setSetting(AUTO_INJECT_ENVIRONMENT_KEY, input.autoInjectEnvironment ? 'true' : 'false')
    }
    return this.get()
    })
  }

  /**
   * 用途路由归一化：只允许已知用途键（未知键丢弃，避免脏配置在设置页堆积），
   * 每项强制 `adapter` 合法、model/permissionMode 为短文本；危险权限档按调用方权限收口。
   */
  private normalizePurposeRoutings(
    input: Readonly<Record<string, PurposeRouting>> | undefined,
    allowDangerous: boolean,
  ): Record<string, PurposeRouting> {
    invariant(typeof input === 'object' && input !== null && !Array.isArray(input), 'validation', '用途路由必须是对象')
    const result: Record<string, PurposeRouting> = {}
    for (const [purpose, routing] of Object.entries(input)) {
      if (!ROUTABLE_PURPOSES.has(purpose)) continue
      if (routing === null || typeof routing !== 'object') continue
      const adapter = typeof routing.adapter === 'string' ? routing.adapter.trim() : ''
      // 空 adapter = 该用途不做覆盖，回落到难度档/全局默认；不写入，保持配置干净。
      if (adapter === '') continue
      invariant(ADAPTER_TYPE_PATTERN.test(adapter), 'validation', `用途 ${purpose} 的 CLI 名称不合法`, { purpose })
      const model = typeof routing.model === 'string' ? routing.model.trim() : ''
      invariant(model === '' || (model.length <= 200 && !/[\n\r]/.test(model)), 'validation', `用途 ${purpose} 的模型名不合法`, { purpose })
      const permissionMode = typeof routing.permissionMode === 'string' ? routing.permissionMode.trim() : ''
      invariant(permissionMode === '' || permissionMode.length <= 64, 'validation', `用途 ${purpose} 的权限档不合法`, { purpose })
      invariant(!DANGEROUS_PERMISSION_MODES.has(permissionMode) || allowDangerous, 'forbidden', '该权限模式仅限本机或管理员令牌使用', { purpose, permissionMode })
      result[purpose] = {
        adapter,
        ...(model === '' ? {} : { model }),
        ...(permissionMode === '' ? {} : { permissionMode }),
      }
    }
    return result
  }

  /**
   * 难度档归一化：三个档位固定，未配置的档位不写入（读取侧回落默认）。
   */
  private normalizeDifficultyConfigs(
    input: Readonly<Record<string, DifficultyConfig>> | undefined,
    allowDangerous: boolean,
  ): Record<string, DifficultyConfig> {
    invariant(typeof input === 'object' && input !== null && !Array.isArray(input), 'validation', '难度档配置必须是对象')
    const result: Record<string, DifficultyConfig> = {}
    for (const [difficulty, config] of Object.entries(input)) {
      if (!DIFFICULTIES.has(difficulty)) continue
      if (config === null || typeof config !== 'object') continue
      const adapter = typeof config.adapter === 'string' ? config.adapter.trim() : ''
      const model = typeof config.model === 'string' ? config.model.trim() : ''
      const permissionMode = typeof config.permissionMode === 'string' ? config.permissionMode.trim() : ''
      invariant(adapter === '' || ADAPTER_TYPE_PATTERN.test(adapter), 'validation', `难度档 ${difficulty} 的 CLI 名称不合法`)
      invariant(model === '' || (model.length <= 200 && !/[\n\r]/.test(model)), 'validation', `难度档 ${difficulty} 的模型名不合法`)
      invariant(permissionMode === '' || permissionMode.length <= 64, 'validation', `难度档 ${difficulty} 的权限档不合法`)
      invariant(!DANGEROUS_PERMISSION_MODES.has(permissionMode) || allowDangerous, 'forbidden', '该权限模式仅限本机或管理员令牌使用', { difficulty, permissionMode })
      const timeoutMinutes = typeof config.timeoutMinutes === 'number' && Number.isInteger(config.timeoutMinutes) && config.timeoutMinutes > 0
        ? Math.min(config.timeoutMinutes, 24 * 60)
        : undefined
      const maxWorkers = typeof config.maxWorkers === 'number' && Number.isInteger(config.maxWorkers) && config.maxWorkers > 0
        ? Math.min(config.maxWorkers, MAX_WORKERS_HARD_LIMIT)
        : undefined
      // 全空的档位不落库：避免配置文件里堆积一批 `{}`，读取侧本来就回落默认。
      if (adapter === '' && model === '' && permissionMode === '' && timeoutMinutes === undefined && maxWorkers === undefined) continue
      result[difficulty] = {
        ...(adapter === '' ? {} : { adapter }),
        ...(model === '' ? {} : { model }),
        ...(permissionMode === '' ? {} : { permissionMode }),
        ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
        ...(maxWorkers === undefined ? {} : { maxWorkers }),
      }
    }
    return result
  }
}
