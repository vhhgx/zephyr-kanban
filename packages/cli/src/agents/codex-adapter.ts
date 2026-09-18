import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { spawnSync } from 'node:child_process'
import { jsonSessionId, ProcessAgentAdapter } from './process-adapter.js'

/**
 * 探测当前环境能否运行 codex 的 bubblewrap 沙箱（用户命名空间 + uid map）。
 * 部分 NAS/容器/加固内核会拒绝（Operation not permitted / Permission denied），
 * 此时回退到 danger-full-access（不经 bwrap）。
 */
export function detectCodexSandbox(probe: typeof spawnSync = spawnSync): 'workspace-write' | 'danger-full-access' {
  try {
    const result = probe('bwrap', ['--unshare-user', '--uid', '0', '--ro-bind', '/', '/', 'true'], {
      timeout: 3_000,
      stdio: 'ignore',
      windowsHide: true,
    })
    return result.error === undefined && result.status === 0 ? 'workspace-write' : 'danger-full-access'
  } catch {
    return 'danger-full-access'
  }
}

export interface CodexAdapterOptions {
  readonly executable?: string
  readonly sandbox?: string
  readonly extraArgs?: readonly string[]
  /**
   * Ignore the host user's ~/.codex/config.toml (custom model providers,
   * MCP servers etc.). Off by default: background executions must honor the
   * user's configured provider/base_url. Enable only when config leakage
   * into workflow executions is a concern.
   */
  readonly ignoreUserConfig?: boolean
}

export class CodexAdapter extends ProcessAgentAdapter {
  readonly type = 'codex'
  readonly permissionModes = ['read-only', 'workspace-write', 'danger-full-access'] as const
  readonly silentModes = { review: 'read-only', write: 'workspace-write' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly sandbox: string | undefined
  private readonly extraArgs: readonly string[]
  private readonly ignoreUserConfig: boolean

  constructor(options: CodexAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'codex'
    this.sandbox = options.sandbox
    this.defaultPermissionMode = options.sandbox ?? 'workspace-write'
    this.extraArgs = options.extraArgs ?? []
    this.ignoreUserConfig = options.ignoreUserConfig ?? false
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    const stdinPrompt = this.executable === 'codex' || this.executable.endsWith('/codex')
    return {
      command: this.executable,
      args: ['exec', '--json', ...(this.ignoreUserConfig ? ['--ignore-user-config'] : []), ...this.permissionArgs(task), ...this.extraArgs, ...(stdinPrompt ? ['-'] : [context.prompt])],
      ...(stdinPrompt ? { stdin: context.prompt } : {}),
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    const stdinPrompt = this.executable === 'codex' || this.executable.endsWith('/codex')
    return {
      command: this.executable,
      args: ['exec', ...(this.ignoreUserConfig ? ['--ignore-user-config'] : []), ...this.permissionArgs(task), ...this.extraArgs, 'resume', '--json', sessionId, ...(stdinPrompt ? ['-'] : [context.prompt])],
      ...(stdinPrompt ? { stdin: context.prompt } : {}),
    }
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  private permissionArgs(task: AgentTask): readonly string[] {
    const sandbox = task.permissionMode ?? this.sandbox
    return sandbox === undefined ? [] : ['--sandbox', sandbox]
  }
}
