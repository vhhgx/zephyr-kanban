import { invariant } from '../domain/errors.js'
import type { GitSplitGranularity, WorktreeRetention } from '../domain/git.js'
import type { KanbanRepository } from '../storage/repositories.js'

export type { GitSplitGranularity, WorktreeRetention } from '../domain/git.js'

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface GlobalSettings {
  readonly codexSandbox: CodexSandboxMode | null
  readonly defaultAdapter: string | null
  readonly gitSplitGranularity: GitSplitGranularity
  readonly gitGuideDismissed: boolean
  readonly worktreeRetention: WorktreeRetention
  /** 每个 CLI 的默认权限模式（按 adapter 类型名索引）；缺省时跟随适配器声明。 */
  readonly defaultPermissionModes: Readonly<Record<string, string>>
}

export interface UpdateSettingsInput {
  readonly codexSandbox?: CodexSandboxMode | null
  readonly defaultAdapter?: string | null
  readonly gitSplitGranularity?: GitSplitGranularity
  readonly gitGuideDismissed?: boolean
  readonly worktreeRetention?: WorktreeRetention
  readonly defaultPermissionModes?: Readonly<Record<string, string>>
}

const CODEX_SANDBOX_KEY = 'codexSandbox'
export const DEFAULT_ADAPTER_KEY = 'defaultAdapter'
export const GIT_SPLIT_GRANULARITY_KEY = 'gitSplitGranularity'
export const GIT_GUIDE_DISMISSED_KEY = 'gitGuideDismissed'
export const WORKTREE_RETENTION_KEY = 'worktreeRetention'
export const DEFAULT_PERMISSION_MODES_KEY = 'defaultPermissionModes'
const CODEX_SANDBOX_MODES: readonly CodexSandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']
const GIT_SPLIT_GRANULARITIES: readonly GitSplitGranularity[] = ['task', 'feature', 'document']
const WORKTREE_RETENTIONS: readonly WorktreeRetention[] = ['keep', 'merge-and-delete']
const ADAPTER_TYPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i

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
    }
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

  update(input: UpdateSettingsInput): GlobalSettings {
    if ('codexSandbox' in input) {
      const value = input.codexSandbox ?? null
      invariant(value === null || CODEX_SANDBOX_MODES.includes(value), 'validation', 'Codex 沙箱模式必须是 read-only、workspace-write 或 danger-full-access')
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
      }
      this.repository.setSetting(DEFAULT_PERMISSION_MODES_KEY, JSON.stringify(modes))
    }
    return this.get()
  }
}
