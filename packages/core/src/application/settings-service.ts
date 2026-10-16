import { invariant } from '../domain/errors.js'
import type { GitSplitGranularity, WorktreeRetention } from '../domain/git.js'
import type { KanbanRepository } from '../storage/repositories.js'

export type { GitSplitGranularity, WorktreeRetention } from '../domain/git.js'

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type TerminalCursorStyle = 'block' | 'underline' | 'bar'

/**
 * 无沙箱 / 全放行的权限档：只允许回环请求或 admin scope 令牌使用。
 *
 * 这是全局判据的唯一来源：路由层的 `assertPermissionModeAllowed` 用它挡单次请求的
 * `permissionMode`，设置服务的 `update` 用它挡「把危险档写成默认值」—— 后者同样危险，
 * 因为执行时缺省权限模式正是从设置里解析出来的，绕过它等价于绕过单次校验（AUD-04）。
 */
export const DANGEROUS_PERMISSION_MODES: ReadonlySet<string> = new Set([
  'bypassPermissions',
  'danger-full-access',
  'yolo',
])

export interface GlobalSettings {
  readonly codexSandbox: CodexSandboxMode | null
  readonly defaultAdapter: string | null
  readonly gitSplitGranularity: GitSplitGranularity
  readonly gitGuideDismissed: boolean
  readonly worktreeRetention: WorktreeRetention
  /** 每个 CLI 的默认权限模式（按 adapter 类型名索引）；缺省时跟随适配器声明。 */
  readonly defaultPermissionModes: Readonly<Record<string, string>>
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
}

export interface UpdateSettingsInput {
  readonly codexSandbox?: CodexSandboxMode | null
  readonly defaultAdapter?: string | null
  readonly gitSplitGranularity?: GitSplitGranularity
  readonly gitGuideDismissed?: boolean
  readonly worktreeRetention?: WorktreeRetention
  readonly defaultPermissionModes?: Readonly<Record<string, string>>
  readonly preferredFont?: string | null
  readonly gitAutoCommitNonWorktree?: boolean
  readonly gitCommitTemplate?: string | null
  readonly terminalFontFamily?: string | null
  readonly terminalFontSize?: number | null
  readonly terminalLineHeight?: number | null
  readonly terminalCursorStyle?: TerminalCursorStyle | null
  readonly terminalCursorBlink?: boolean | null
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
export const PREFERRED_FONT_KEY = 'preferredFont'
export const GIT_AUTO_COMMIT_NON_WORKTREE_KEY = 'gitAutoCommitNonWorktree'
export const GIT_COMMIT_TEMPLATE_KEY = 'gitCommitTemplate'
export const TERMINAL_FONT_FAMILY_KEY = 'terminalFontFamily'
export const TERMINAL_FONT_SIZE_KEY = 'terminalFontSize'
export const TERMINAL_LINE_HEIGHT_KEY = 'terminalLineHeight'
export const TERMINAL_CURSOR_STYLE_KEY = 'terminalCursorStyle'
export const TERMINAL_CURSOR_BLINK_KEY = 'terminalCursorBlink'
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
      gitSplitGranularity: GIT_SPLIT_GRANULARITIES.find(item => item === granularity) ?? 'task',
      gitGuideDismissed: guideDismissed === 'true',
      worktreeRetention: WORKTREE_RETENTIONS.find(item => item === retention) ?? 'keep',
      defaultPermissionModes: this.readPermissionModes(),
      preferredFont: this.readPreferredFont(),
      gitAutoCommitNonWorktree: this.repository.getSetting(GIT_AUTO_COMMIT_NON_WORKTREE_KEY) === 'true',
      gitCommitTemplate: this.readCommitTemplate(),
      terminalFontFamily: this.readTerminalFontFamily(),
      terminalFontSize: this.readTerminalFontSize(),
      terminalLineHeight: this.readTerminalLineHeight(),
      terminalCursorStyle: this.readTerminalCursorStyle(),
      terminalCursorBlink: this.readTerminalCursorBlink(),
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
        invariant(!DANGEROUS_PERMISSION_MODES.has(mode) || allowDangerous, 'forbidden', '该权限模式仅限本机或管理员令牌使用', { adapter, permissionMode: mode })
      }
      this.repository.setSetting(DEFAULT_PERMISSION_MODES_KEY, JSON.stringify(modes))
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
    return this.get()
  }
}
