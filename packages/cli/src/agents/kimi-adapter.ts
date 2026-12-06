import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, ProcessAgentAdapter, type AgentOutputFragment } from './process-adapter.js'

export interface KimiAdapterOptions {
  readonly executable?: string
  readonly extraArgs?: readonly string[]
}

const SESSION_HINT_PATTERN = /\bkimi\s+(?:--session|-S)\s+([A-Za-z0-9][\w-]*)/i

/**
 * Kimi Code CLI（@moonshot-ai/kimi-code，二进制 kimi；勿与旧版 Python
 * kimi-cli 混淆）。`kimi -p <prompt> --output-format stream-json` 输出
 * {"role":"assistant",...} JSONL 消息流。-p 模式权限固定为 auto（与
 * --yolo/--auto/--plan 互斥），因此只有一个权限档位。
 * session id 不在 JSONL 里，需从 stderr 的恢复提示（kimi --session <id>）抓取。
 */
export class KimiAdapter extends ProcessAgentAdapter {
  readonly type = 'kimi'
  readonly permissionModes = ['auto'] as const
  readonly silentModes = { review: 'auto', write: 'auto' } as const
  readonly defaultPermissionMode = 'auto'
  private readonly executable: string
  private readonly extraArgs: readonly string[]

  constructor(options: KimiAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'kimi'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['-p', context.prompt, '--output-format', 'stream-json', ...(task.model ? ['--model', task.model] : []), ...this.extraArgs],
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['-p', context.prompt, '--output-format', 'stream-json', ...(task.model ? ['--model', task.model] : []), ...this.extraArgs, '--session', sessionId],
    }
  }

  protected parseSessionId(line: string): string | null {
    const structured = jsonSessionId(line)
    if (structured !== null) return structured
    const match = SESSION_HINT_PATTERN.exec(line)
    return match?.[1] ?? null
  }

  protected override parseStdoutFragments(line: string): readonly AgentOutputFragment[] | null {
    try {
      const value = JSON.parse(line) as Record<string, unknown>
      // 只展示 assistant 正文；tool 消息（工具回显）不进输出流。
      if (value.role === 'assistant' && typeof value.content === 'string' && value.content.trim() !== '') {
        return [{ text: value.content }]
      }
      return []
    } catch {
      return null
    }
  }
}
