import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, jsonTextFragments, ProcessAgentAdapter, type AgentOutputFragment } from './process-adapter.js'

export type CodeBuddyInternetEnvironment = 'china' | 'global' | 'internal'

export interface CodeBuddyAdapterOptions {
  readonly type?: string
  readonly executable?: string
  readonly permissionMode?: string
  readonly internetEnvironment?: CodeBuddyInternetEnvironment
  readonly extraArgs?: readonly string[]
}

/**
 * 腾讯 CodeBuddy Code CLI（npm 包 @tencent-ai/codebuddy-code，二进制 codebuddy）。
 *
 * 国内版与海外版共用同一可执行文件 `codebuddy`，通过账号登录站点或环境变量
 * `CODEBUDDY_INTERNET_ENVIRONMENT`（china / global / internal）区分后端环境。
 * 非交互模式：`codebuddy -p --output-format stream-json ...`，prompt 走 stdin 以避免
 * Windows 下长参数经 cmd.exe 被转义拆分。
 */
export class CodeBuddyAdapter extends ProcessAgentAdapter {
  readonly type: string
  readonly permissionModes = ['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'] as const
  readonly silentModes = { review: 'plan', write: 'acceptEdits' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly internetEnvironment: CodeBuddyInternetEnvironment | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: CodeBuddyAdapterOptions = {}) {
    super()
    this.type = options.type ?? 'codebuddy'
    this.executable = options.executable ?? 'codebuddy'
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'acceptEdits'
    this.internetEnvironment = options.internetEnvironment
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    const env = this.env()
    return {
      command: this.executable,
      args: this.args(task),
      stdin: context.prompt,
      ...(env === undefined ? {} : { env }),
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    const env = this.env()
    return {
      command: this.executable,
      args: [...this.args(task), '--resume', sessionId],
      stdin: context.prompt,
      ...(env === undefined ? {} : { env }),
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

  private env(): Record<string, string> | undefined {
    if (this.internetEnvironment === undefined) return undefined
    return { CODEBUDDY_INTERNET_ENVIRONMENT: this.internetEnvironment }
  }
}
