import { isAbsolute, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentActivity } from '@zephyr-kanban/core'
import { commandPreview } from './command-preview.js'

type Fields = Record<string, unknown>
function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}
}

function fileLabel(value: unknown, cwd: string): string | undefined {
  if (typeof value !== 'string' || value.length > 1024) return
  let path = value
  if (path.startsWith('file://')) {
    try { path = fileURLToPath(path) } catch { return }
  }
  if (isAbsolute(path)) path = relative(cwd, path)
  path = path.replaceAll('\\', '/').replace(/^\.\//, '')
  if (!path || path.length > 240 || !/^[\p{L}\p{N}_. /()@+-]+$/u.test(path)) return
  if (path.split('/').some(part => !part || part === '..' || part === '.')) return
  return path
}

function tool(name: unknown, state: AgentActivity['state'], input: unknown, cwd: string, output?: unknown): AgentActivity {
  const id = String(name ?? '').toLowerCase().replace(/^cortex_step_type_/, '').replace(/[- ]/g, '_')
  const data = fields(input)
  let action: AgentActivity['action'] = 'tool'
  if (/^(view_file|view_file_outline|read_file|read|readfile|open_file|cat)$/.test(id)) action = 'read'
  else if (/^(grep|grep_search|search|search_files|code_search|find_by_name|find_files|list_dir|list_directory|list_files|glob|ls|search_web)$/.test(id)) action = 'search'
  else if (/^(edit|edit_file|write|write_file|write_to_file|multiedit|file_change|apply_patch|replace_file_content|multi_replace_file_content|code_action|delete_file)$/.test(id)) action = 'edit'
  else if (/^(run_command|command_status|command_execution|execute_command|bash|shell|exec_command|terminal|run_terminal_cmd)$/.test(id)) {
    const command = data.command ?? data.CommandLine ?? data.command_line ?? data.cmd ?? input
    const text = typeof command === 'string' ? command.slice(0, 512) : ''
    action = /\b(vitest|jest|pytest|go test|cargo test|node --test|(?:npm|pnpm|yarn|bun) (?:run )?test)\b/.test(text) ? 'test'
      : /\b(tsc|vue-tsc|vite build|cargo build|(?:npm|pnpm|yarn|bun) (?:run )?(?:build|typecheck))\b/.test(text) ? 'build' : 'command'
    return { action, state, ...(typeof command === 'string' ? commandPreview(command, output) : {}) }
  }
  const path = data.file_path ?? data.path ?? data.absolute_path ?? data.AbsolutePath ?? data.target_file ??
    data.TargetFile ?? data.target_file_uri ?? data.file ?? data.filename ??
    (typeof input === 'string' && !input.includes(' ') && /\.\w+$/.test(input) ? input : undefined)
  const file = action === 'read' || action === 'edit' ? fileLabel(path, cwd) : undefined
  return { action, state, ...(file ? { file } : {}) }
}

// 只解析已知的公开工具事件。每次 CLI 运行独立配对，不能把相邻调用的结果互相串用。
function key(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  if (typeof value === 'string' && /^[\w:.-]{1,128}$/.test(value)) return value
  return undefined
}

function textResult(value: unknown) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
  return undefined
}

export function createActivityReader(cwd: string) {
  const pending = new Map<string, AgentActivity>()
  function event(id: string | undefined, activity: AgentActivity, exit?: unknown) {
    const record: AgentActivity = {
      ...activity, ...(id ? { id } : {}),
      ...(Number.isSafeInteger(exit) && typeof exit === 'number' ? { exitCode: exit, ...(exit ? { state: 'failed' } : {}) } : {}),
    }
    if (id) {
      if (record.state === 'running' || record.state === 'waiting') {
        pending.set(id, record)
        if (pending.size > 128) pending.delete(pending.keys().next().value!)
      } else pending.delete(id)
    }
    return record
  }
  function finish(id: string | undefined, failed: boolean, output: unknown, exit?: unknown) {
    const previous = id && pending.get(id)
    if (!previous) return []
    return [event(id, {
      ...previous, state: failed ? 'failed' : 'done',
      ...(previous.command ? commandPreview(previous.command, textResult(output)) : {}),
    }, exit)]
  }

  return (frame: Fields): AgentActivity[] => {
    if (frame.event === 'step_update') {
      const step = fields(frame.step_update)
      const type = String(step.step_type ?? '').toLowerCase().replace(/^cortex_step_type_/, '')
      if (['user_input', 'system', 'thinking', 'reasoning', 'agent_response', 'planner_response'].includes(type)) return []
      const info = fields(step.tool_info)
      const name = step.tool_name || info.tool_name || info.name || type
      if (!name) return []
      const status = String(step.state ?? '').toUpperCase()
      const state = /FAIL|ERROR|CANCEL/.test(status) ? 'failed'
        : /WAITING.*(PERMISSION|APPROVAL|INPUT)|NEEDS_CONFIRMATION/.test(status) ? 'waiting'
        : /DONE|COMPLETED|SUCCESS/.test(status) ? 'done' : 'running'
      const id = key(step.step_id ?? step.step_index)
      const output = info.output ?? info.Output ?? step.tool_output
      const exit = info.exit_code ?? info.ExitCode ?? step.exit_code
      const act = tool(name, state, info.input ?? info.args ?? step.tool_input ?? step.tool_info ?? step, cwd, output)
      if (id && !act.command && (state === 'done' || state === 'failed') && pending.has(id))
        return finish(id, state === 'failed', output, exit)
      return [event(id, act, exit)]
    }
    if (['item.started', 'item.updated', 'item.completed'].includes(String(frame.type))) {
      const item = fields(frame.item)
      if (!['command_execution', 'file_change', 'mcp_tool_call', 'web_search'].includes(String(item.type))) return []
      const state = item.status === 'failed' ? 'failed' : frame.type === 'item.completed' ? 'done' : 'running'
      const id = key(item.id)
      const prior = id ? pending.get(id) : undefined
      const input = Array.isArray(item.changes) && item.changes.length === 1 ? item.changes[0]
        : item.type === 'command_execution' && !item.command && prior?.command ? { command: prior.command } : item
      return [event(id, tool(item.type === 'web_search' ? 'search' : item.type, state, input, cwd, item.aggregated_output), item.exit_code)]
    }
    if (frame.type === 'assistant' || frame.type === 'user') {
      const blocks = fields(frame.message).content
      if (!Array.isArray(blocks)) return []
      return blocks.flatMap(block => {
        if (frame.type === 'assistant' && block?.type === 'tool_use')
          return [event(key(block.id), tool(block.name, 'running', block.input, cwd))]
        if (frame.type === 'user' && block?.type === 'tool_result')
          return finish(key(block.tool_use_id), block.is_error === true, block.content)
        return []
      })
    }
    if (frame.type === 'tool_execution_start') return [event(key(frame.toolCallId), tool(frame.toolName, 'running', frame.args, cwd))]
    if (frame.type === 'tool_execution_end') {
      const result = fields(frame.result)
      return finish(key(frame.toolCallId), frame.isError === true, result.content, result.exitCode)
    }
    return []
  }
}

export function activityFromFrame(frame: Fields, cwd: string): AgentActivity | undefined {
  return createActivityReader(cwd)(frame)[0]
}
