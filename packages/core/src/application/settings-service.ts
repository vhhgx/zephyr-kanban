import { isAbsolute } from 'node:path'
import { invariant } from '../domain/errors.js'
import type { KanbanRepository } from '../storage/repositories.js'

export type DocumentMode = 'central' | 'project'

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface GlobalSettings {
  readonly documentMode: DocumentMode
  readonly defaultDocumentRoot: string | null
  readonly codexSandbox: CodexSandboxMode | null
  readonly defaultAdapter: string | null
}

export interface UpdateSettingsInput {
  readonly documentMode?: DocumentMode
  readonly defaultDocumentRoot?: string | null
  readonly codexSandbox?: CodexSandboxMode | null
  readonly defaultAdapter?: string | null
}

const DOCUMENT_MODE_KEY = 'documentMode'
const DEFAULT_DOCUMENT_ROOT_KEY = 'defaultDocumentRoot'
const CODEX_SANDBOX_KEY = 'codexSandbox'
export const DEFAULT_ADAPTER_KEY = 'defaultAdapter'
const DOCUMENT_MODES: readonly DocumentMode[] = ['central', 'project']
const CODEX_SANDBOX_MODES: readonly CodexSandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']
const ADAPTER_TYPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/i

export class SettingsService {
  constructor(private readonly repository: KanbanRepository) {}

  get(): GlobalSettings {
    const mode = this.repository.getSetting(DOCUMENT_MODE_KEY)
    const root = this.repository.getSetting(DEFAULT_DOCUMENT_ROOT_KEY)
    const sandbox = this.repository.getSetting(CODEX_SANDBOX_KEY)
    const adapter = this.repository.getSetting(DEFAULT_ADAPTER_KEY)
    return {
      documentMode: DOCUMENT_MODES.find(item => item === mode) ?? 'project',
      defaultDocumentRoot: root === null || root === '' ? null : root,
      codexSandbox: CODEX_SANDBOX_MODES.find(item => item === sandbox) ?? null,
      defaultAdapter: adapter === null || adapter === '' ? null : adapter,
    }
  }

  update(input: UpdateSettingsInput): GlobalSettings {
    if ('documentMode' in input) {
      invariant(DOCUMENT_MODES.includes(input.documentMode as DocumentMode), 'validation', '文档管理模式必须是 central 或 project')
      this.repository.setSetting(DOCUMENT_MODE_KEY, input.documentMode as DocumentMode)
    }
    if ('defaultDocumentRoot' in input) {
      const value = input.defaultDocumentRoot?.trim() ?? ''
      invariant(value === '' || isAbsolute(value), 'validation', '文档库路径必须是绝对路径')
      this.repository.setSetting(DEFAULT_DOCUMENT_ROOT_KEY, value)
    }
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
    return this.get()
  }
}
