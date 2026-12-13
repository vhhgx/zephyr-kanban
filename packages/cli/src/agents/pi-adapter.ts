import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, ProcessAgentAdapter, type AgentOutputFragment } from './process-adapter.js'

export interface PiAdapterOptions {
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

/**
 * pi coding agent（@earendil-works/pi-coding-agent，二进制 pi）。
 * `pi --mode json <prompt>` 一次性执行并输出 JSONL 事件流；首行是
 * {"type":"session","id":...} 会话头。pi 没有内置权限闸门（默认全放行），
 * read-only 档位通过工具白名单 --tools 收敛。
 */
export class PiAdapter extends ProcessAgentAdapter {
  readonly type = 'pi'
  readonly permissionModes = ['default', 'read-only'] as const
  readonly silentModes = { review: 'read-only', write: 'default' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: PiAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'pi'
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'default'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['--mode', 'json', ...this.permissionArgs(task), ...this.modelArgs(task), ...this.extraArgs, context.prompt],
      // stdin 非 TTY 时 pi 会把管道内容合并进 prompt；显式走位置参数即可，
      // 基类会立即关闭 stdin。
      env: { PI_SKIP_VERSION_CHECK: '1' },
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['--mode', 'json', ...this.permissionArgs(task), ...this.modelArgs(task), ...this.extraArgs, '--session', sessionId, context.prompt],
      env: { PI_SKIP_VERSION_CHECK: '1' },
    }
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  protected override parseStdoutFragments(line: string): readonly AgentOutputFragment[] | null {
    try {
      const value = JSON.parse(line) as Record<string, unknown>
      // 文本增量嵌套在 message_update.assistantMessageEvent（text_delta）。
      // 其余事件（会话头、tool_execution_*、message_end、agent_end）不重复展示。
      if (value.type === 'message_update') {
        const event = value.assistantMessageEvent as Record<string, unknown> | null | undefined
        if (event?.type === 'text_delta' && typeof event.delta === 'string' && event.delta !== '') {
          return [{ text: event.delta, granularity: 'delta' }]
        }
      }
      return []
    } catch {
      return null
    }
  }

  private permissionArgs(task: AgentTask): readonly string[] {
    const mode = task.permissionMode ?? this.permissionMode
    return mode === 'read-only' ? ['--no-mcp', '--tools', 'read,grep,find,ls'] : task.selfCheck === 'none' ? ['--no-mcp','--tools','read,grep,find,ls,edit,write'] : []
  }

  private modelArgs(task: AgentTask): readonly string[] {
    return [
      ...(task.model ? ['--model', task.model] : []),
      ...(task.thinkingEffort ? ['--thinking', task.thinkingEffort] : []),
    ]
  }
}
