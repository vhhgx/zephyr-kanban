import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, ProcessAgentAdapter } from './process-adapter.js'

export interface ClaudeAdapterOptions {
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

export class ClaudeCodeAdapter extends ProcessAgentAdapter {
  readonly type = 'claude'
  readonly permissionModes = ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const
  readonly silentModes = { review: 'default', write: 'acceptEdits' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: ClaudeAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'claude'
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'acceptEdits'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return { command: this.executable, args: this.args(task, context) }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return { command: this.executable, args: [...this.args(task, context), '--resume', sessionId] }
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  private args(task: AgentTask, context: AgentContext): readonly string[] {
    const permissionMode = task.permissionMode ?? this.permissionMode
    return [
      '-p',
      context.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      ...(permissionMode === undefined ? [] : ['--permission-mode', permissionMode]),
      ...this.extraArgs,
    ]
  }
}
