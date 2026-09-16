import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, ProcessAgentAdapter } from './process-adapter.js'

export interface CommandCodeAdapterOptions {
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

/**
 * Command Code（npm 包 command-code；macOS/Linux 二进制为 cmd，原生
 * Windows 为 cmdc）。`cmd -p <prompt> --output-format json` 输出 NDJSON，
 * 末行 {"type":"result","sessionId":...,"finalText":...}。headless 默认只读
 * （写文件/shell 被拒），开发任务需要 auto-accept 或 --yolo。
 */
export class CommandCodeAdapter extends ProcessAgentAdapter {
  readonly type = 'command-code'
  readonly permissionModes = ['default', 'plan', 'auto-accept', 'dont-ask', 'yolo'] as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: CommandCodeAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? (process.platform === 'win32' ? 'cmdc' : 'cmd')
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'auto-accept'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['-p', context.prompt, '--output-format', 'json', ...this.permissionArgs(task), ...this.extraArgs],
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['-p', context.prompt, '--output-format', 'json', ...this.permissionArgs(task), ...this.extraArgs, '--resume', sessionId],
    }
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  protected override parseStdoutText(line: string): readonly string[] | null {
    try {
      const value = JSON.parse(line) as Record<string, unknown>
      // 事件帧（tool_running 等）的增量格式官方未完整公开，只展示最终答复。
      if (value.type === 'result' && typeof value.finalText === 'string' && value.finalText.trim() !== '') {
        return [value.finalText]
      }
      return []
    } catch {
      return null
    }
  }

  private permissionArgs(task: AgentTask): readonly string[] {
    const mode = task.permissionMode ?? this.permissionMode ?? this.defaultPermissionMode
    // bypass 只能走 --yolo，没有对应的 --permission-mode 取值
    return mode === 'yolo' ? ['--yolo'] : ['--permission-mode', mode]
  }
}
