import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, jsonTextFragments, ProcessAgentAdapter, type AgentOutputFragment } from './process-adapter.js'

export interface QoderAdapterOptions {
  readonly type?: string
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

/**
 * 阿里 Qoder CLI：
 * - 海外版：`@qoder-ai/qodercli`，可执行文件 `qodercli`（type = 'qoder'）
 * - 国内版：`@qodercn-ai/qoderclicn`，可执行文件 `qoderclicn`（type = 'qoder-cn'）
 *
 * 非交互模式：`<exe> -p --output-format stream-json ...`，prompt 走 stdin 以避免
 * Windows 命令行长参数转义问题。
 */
export class QoderAdapter extends ProcessAgentAdapter {
  readonly type: string
  readonly permissionModes = ['plan', 'default', 'accept_edits', 'auto', 'dont_ask', 'bypass_permissions'] as const
  readonly silentModes = { review: 'plan', write: 'auto' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: QoderAdapterOptions = {}) {
    super()
    this.type = options.type ?? 'qoder'
    this.executable = options.executable ?? 'qodercli'
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'accept_edits'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: this.args(task),
      stdin: context.prompt,
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: [...this.args(task), '--resume', sessionId],
      stdin: context.prompt,
    }
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  protected override createStdoutLineParser(): (line: string) => readonly AgentOutputFragment[] | null {
    let sawPartial = false
    return (line: string): readonly AgentOutputFragment[] | null => {
      let value: Record<string, unknown>
      try {
        value = JSON.parse(line) as Record<string, unknown>
      } catch {
        return null
      }
      if (value.type === 'stream_event') {
        const event = typeof value.event === 'object' && value.event !== null
          ? value.event as Record<string, unknown>
          : null
        if (event?.type !== 'content_block_delta') return []
        const delta = typeof event.delta === 'object' && event.delta !== null
          ? event.delta as Record<string, unknown>
          : null
        sawPartial = true
        if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text !== '') {
          return [{ text: delta.text, granularity: 'delta' }]
        }
        if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking !== '') {
          return [{ text: delta.thinking, stream: 'reasoning', granularity: 'delta' }]
        }
        return []
      }
      if (value.type === 'result') return []
      if (value.type === 'assistant') {
        if (sawPartial) return []
        const message = typeof value.message === 'object' && value.message !== null
          ? value.message as Record<string, unknown>
          : null
        const content = Array.isArray(message?.content) ? message.content : []
        return content.flatMap(block => {
          if (typeof block !== 'object' || block === null) return []
          const item = block as Record<string, unknown>
          if (item.type === 'text' && typeof item.text === 'string' && item.text.trim() !== '') {
            return [{ text: item.text }]
          }
          if (item.type === 'thinking' && typeof item.thinking === 'string' && item.thinking.trim() !== '') {
            return [{ text: item.thinking, stream: 'reasoning' as const }]
          }
          return []
        })
      }
      return jsonTextFragments(line)?.map(text => ({ text })) ?? null
    }
  }

  private args(task: AgentTask): readonly string[] {
    const permissionMode = task.permissionMode ?? this.permissionMode
    return [
      '-p',
      '--output-format',
      'stream-json',
      ...(permissionMode === undefined ? [] : ['--permission-mode', permissionMode]),
      ...(task.model ? ['--model', task.model] : []),
      ...this.extraArgs,
    ]
  }
}
