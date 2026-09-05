import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, ProcessAgentAdapter } from './process-adapter.js'

export interface CodexAdapterOptions {
  readonly executable?: string
  readonly sandbox?: string
  readonly extraArgs?: readonly string[]
}

export class CodexAdapter extends ProcessAgentAdapter {
  readonly type = 'codex'
  private readonly executable: string
  private readonly sandbox: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: CodexAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'codex'
    this.sandbox = options.sandbox
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['exec', '--json', ...this.permissionArgs(task), ...this.extraArgs, context.prompt],
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['exec', 'resume', '--json', ...this.permissionArgs(task), ...this.extraArgs, sessionId, context.prompt],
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
