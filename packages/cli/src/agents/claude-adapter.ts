import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, jsonTextFragments, ProcessAgentAdapter, type AgentOutputFragment } from './process-adapter.js'

export interface ClaudeAdapterOptions {
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

export class ClaudeCodeAdapter extends ProcessAgentAdapter {
  readonly type = 'claude'
  readonly permissionModes = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'read-only'] as const
  readonly silentModes = { review: 'read-only', write: 'acceptEdits' } as const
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

  /**
   * `--include-partial-messages` 下正文与思考都先以 stream_event 增量到达，
   * 随后还会补一条完整 assistant 消息；只消费增量，完整消息必须忽略，
   * 否则同一段回答会被渲染两遍。
   *
   * 兜底有两层：
   *   1. 某个 CLI 版本不认 --include-partial-messages（sawPartial 始终为假）时，
   *      退回解析完整 assistant 消息，保证「不流式」而不是「什么都不显示」。
   *   2. 完全不是 Claude 帧的 JSON 形状交给通用解析，保持改造前的兜底能力。
   */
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
      // 收尾的 result 帧回显整段最终答复；正文已经由增量或 assistant 消息发出，
      // 再发一次会让摘要和气泡都出现两份。
      if (value.type === 'result') return []
      if (value.type === 'assistant') {
        // 已经收到过增量：这条完整消息是回显，再发一次就会渲染两遍。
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

  private args(task: AgentTask, context: AgentContext): readonly string[] {
    const permissionMode = task.permissionMode ?? this.permissionMode
    return [
      '-p',
      context.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      // 不打开这个开关时 Claude 只按整条 assistant 消息输出，前端只能一块块跳。
      '--include-partial-messages',
      ...(task.boardAnalysis === 'work' || task.boardAnalysis === 'session-review' || task.boardAnalysis === 'memo'
        ? ['--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk']
        : permissionMode === 'read-only'
        ? ['--tools', 'Read,Glob,Grep', '--allowedTools', 'Read,Glob,Grep', '--strict-mcp-config', '--permission-mode', 'dontAsk']
        : permissionMode === undefined ? [] : ['--permission-mode', permissionMode]),
      ...(task.selfCheck === 'none' && permissionMode !== 'read-only' ? ['--tools','Read,Glob,Grep,Write,Edit','--strict-mcp-config'] : []),
      ...(task.model ? ['--model', task.model] : []),
      ...(task.thinkingEffort ? ['--effort', task.thinkingEffort] : []),
      ...this.extraArgs,
    ]
  }
}
