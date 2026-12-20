import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { jsonSessionId, jsonTextFragments, ProcessAgentAdapter, type AgentOutputFragment } from './process-adapter.js'

export interface AgyAdapterOptions {
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

/**
 * Antigravity CLI（二进制 `agy`）。
 *
 * 非交互模式：`agy --output-format stream-json ... -p <prompt>`。
 * 注意 `-p` 必须直接紧跟 prompt 参数（若 `-p` 后直接跟其他 flag，`agy` 会把该 flag 误判为 prompt）。
 *
 * `stream-json` 输出 NDJSON 帧：
 * - `{"event":"init","conversation_id":"...","init":{...}}`
 * - `{"event":"step_update","step_update":{"conversation_id":"...","step_type":"agent_response","text_delta":"...","thinking_delta":"..."}}`
 * - `{"event":"result","result":{"conversation_id":"...","status":"SUCCESS","response":"...","usage":{...}}}`
 */
export class AgyAdapter extends ProcessAgentAdapter {
  readonly type = 'agy'
  readonly permissionModes = ['plan', 'accept-edits', 'auto', 'bypassPermissions'] as const
  readonly silentModes = { review: 'plan', write: 'auto' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: AgyAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'agy'
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'auto'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return { command: this.executable, args: this.args(task, context) }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return { command: this.executable, args: this.args(task, context, sessionId) }
  }

  protected parseSessionId(line: string): string | null {
    try {
      const value = JSON.parse(line) as Record<string, unknown>
      if (typeof value.conversation_id === 'string' && value.conversation_id !== '') {
        return value.conversation_id
      }
      for (const nestedKey of ['step_update', 'result', 'init']) {
        const nested = value[nestedKey]
        if (typeof nested === 'object' && nested !== null) {
          const id = (nested as Record<string, unknown>).conversation_id
          if (typeof id === 'string' && id !== '') return id
        }
      }
    } catch {
      return null
    }
    return jsonSessionId(line)
  }

  protected override createStdoutLineParser(): (line: string) => readonly AgentOutputFragment[] | null {
    let streamed = ''
    let lastStep: unknown
    let lastResponse = ''
    return (line: string): readonly AgentOutputFragment[] | null => {
      let value: Record<string, unknown>
      try {
        value = JSON.parse(line) as Record<string, unknown>
      } catch {
        return null
      }
      if (typeof value.event !== 'string') {
        return jsonTextFragments(line)?.map(text => ({ text })) ?? null
      }
      if (value.event === 'step_update') {
        const step = typeof value.step_update === 'object' && value.step_update !== null
          ? value.step_update as Record<string, unknown>
          : null
        if (step === null || step.step_type !== 'agent_response') return []
        const fragments: AgentOutputFragment[] = []
        const reasoningDelta = typeof step.thinking_delta === 'string'
          ? step.thinking_delta
          : typeof step.thought_delta === 'string'
            ? step.thought_delta
            : ''
        if (reasoningDelta !== '') {
          fragments.push({ text: reasoningDelta, stream: 'reasoning', granularity: 'delta' })
        }
        if (typeof step.text_delta === 'string' && step.text_delta !== '') {
          const separate = lastStep !== undefined && step.step_index !== undefined && step.step_index !== lastStep
          const text = separate && !streamed.endsWith('\n') && !step.text_delta.startsWith('\n')
            ? '\n\n' + step.text_delta : step.text_delta
          lastResponse = (separate ? '' : lastResponse) + step.text_delta
          lastStep = step.step_index
          streamed += text
          fragments.push({ text, granularity: 'delta' })
        }
        return fragments
      }
      if (value.event === 'result') {
        // A tool turn may stream a progress message but deliver the actual answer only in result.
        const result = typeof value.result === 'object' && value.result !== null
          ? value.result as Record<string, unknown>
          : null
        if (typeof result?.response === 'string' && result.response.trim() !== '') {
          const full = result.response.trim()
          if (!streamed.trim()) return [{ text: result.response }]
          const previous = [streamed.trim(), lastResponse.trim()].find(part => part && full.startsWith(part))
          if (previous === full || streamed.trimEnd().endsWith(full)) return []
          return [{ text: previous ? full.slice(previous.length) : '\n\n' + full, granularity: 'delta' }]
        }
        return []
      }
      // init 及其他控制事件不进正文流。
      return []
    }
  }

  private args(task: AgentTask, context: AgentContext, resumeSessionId?: string): readonly string[] {
    const mode = task.permissionMode ?? this.permissionMode ?? this.defaultPermissionMode
    const permissionArgs = mode === 'bypassPermissions'
      ? ['--mode', 'auto', '--dangerously-skip-permissions']
      : ['--mode', mode]
    return [
      '--output-format',
      'stream-json',
      ...permissionArgs,
      ...(task.model ? ['--model', task.model] : []),
      ...(task.thinkingEffort ? ['--effort', task.thinkingEffort] : []),
      ...(resumeSessionId === undefined ? [] : ['--resume', resumeSessionId]),
      ...this.extraArgs,
      '-p',
      context.prompt,
    ]
  }
}
