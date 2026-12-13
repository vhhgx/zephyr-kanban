import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, ProcessAgentAdapter } from './process-adapter.js'

export interface OpencodeAdapterOptions {
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

const READ_ONLY_PERMISSION = JSON.stringify({
  edit: 'deny',
  write: 'deny',
  patch: 'deny',
  bash: 'deny',
})

/**
 * opencode（npm 包 opencode-ai，二进制 opencode）。
 * `opencode run <prompt> --format json` 一次性执行，stdout 输出 JSONL，
 * 每条事件带 sessionID（ses_…）。headless 下命中 ask 规则会挂起或被自动
 * 拒绝，因此始终显式传 --auto；read-only 档位再叠加 OPENCODE_PERMISSION
 * 静态 deny 规则。
 */
export class OpencodeAdapter extends ProcessAgentAdapter {
  readonly type = 'opencode'
  readonly permissionModes = ['auto', 'read-only'] as const
  readonly silentModes = { review: 'read-only', write: 'auto' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: OpencodeAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'opencode'
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'auto'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['run', context.prompt, '--format', 'json', '--auto', ...(task.model ? ['--model', task.model] : []), ...this.extraArgs],
      env: this.env(task),
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['run', context.prompt, '--format', 'json', '--auto', ...(task.model ? ['--model', task.model] : []), '--session', sessionId, ...this.extraArgs],
      env: this.env(task),
    }
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  private env(task: AgentTask): Record<string, string> {
    const mode = task.permissionMode ?? this.permissionMode
    return {
      OPENCODE_DISABLE_AUTOUPDATE: 'true',
      ...(mode === 'read-only' ? { OPENCODE_PERMISSION: READ_ONLY_PERMISSION } : task.selfCheck==='none'?{OPENCODE_PERMISSION:JSON.stringify({bash:'deny'})}:{}),
    }
  }
}
