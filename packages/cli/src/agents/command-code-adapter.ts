import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { WORKTREES_SUBDIR, ZEPHYR_DIR } from '@zephyr-kanban/core/domain/git'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { jsonSessionId, ProcessAgentAdapter, type AgentOutputFragment } from './process-adapter.js'

/**
 * 只读审查常用的命令白名单。command-code 的 dont-ask 是 fail-closed：
 * 未列入 allow 的操作直接拒绝，因此显式放行只读检索与测试类命令，
 * 让审查能跑脚本又不会写入仓库。
 */
const REVIEW_ALLOW_RULES: readonly string[] = [
  'Shell(git status:*)',
  'Shell(git log:*)',
  'Shell(git diff:*)',
  'Shell(git show:*)',
  'Shell(git branch:*)',
  'Shell(npm test:*)',
  'Shell(npm run test:*)',
  'Shell(npm run build:*)',
  'Shell(pnpm test:*)',
  'Shell(pnpm run test:*)',
  'Shell(pnpm run build:*)',
  'Shell(npx tsc:*)',
]

export interface CommandCodeAdapterOptions {
  readonly executable?: string
  readonly permissionMode?: string
  readonly extraArgs?: readonly string[]
}

/**
 * Command Code（npm 包 command-code；macOS/Linux 二进制为 cmd，原生
 * Windows 为 cmdc）。`-p [query]` 的 query 可选：prompt 一律走 stdin——
 * Windows 上 .cmd 必须经 cmd.exe 执行（spawn shell:true），长 prompt 放
 * argv 会被 cmd.exe 的转义规则拆成多个参数（实测报 too many arguments）。
 * `--output-format json` 输出 NDJSON，末行 {"type":"result",...}。
 */
export class CommandCodeAdapter extends ProcessAgentAdapter {
  readonly type = 'command-code'
  // 权限档位取值随 command-code 1.6x 更新：default→standard、auto-accept→accept-edits。
  readonly permissionModes = ['standard', 'plan', 'accept-edits', 'yolo'] as const
  // command-code 在非交互 -p 模式下 accept-edits 仍会拒绝 edit_file/write_file，静默写任务必须使用 yolo。
  readonly silentModes = { review: 'standard', write: 'yolo' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly permissionMode: string | undefined
  private readonly extraArgs: readonly string[]

  constructor(options: CommandCodeAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? (process.platform === 'win32' ? 'cmdc' : 'cmd')
    this.permissionMode = options.permissionMode
    this.defaultPermissionMode = options.permissionMode ?? 'accept-edits'
    this.extraArgs = options.extraArgs ?? []
  }

  protected runInvocation(task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['-p', '--output-format', 'json', ...this.permissionArgs(task), ...this.modelArgs(task), ...this.extraArgs],
      stdin: context.prompt,
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext) {
    return {
      command: this.executable,
      args: ['-p', '--output-format', 'json', ...this.permissionArgs(task), ...this.modelArgs(task), ...this.extraArgs, '--resume', sessionId],
      stdin: context.prompt,
    }
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  /**
   * 只读白名单注入：仅在工作树目录内写入 .commandcode/settings.json，
   * 不污染项目主仓库；文件已存在时不动。dont-ask 档位靠它获得测试类能力。
   */
  override prepare(cwd: string): void {
    if (!cwd.includes(join(ZEPHYR_DIR, WORKTREES_SUBDIR))) return
    const file = join(cwd, '.commandcode', 'settings.json')
    if (existsSync(file)) return
    mkdirSync(join(cwd, '.commandcode'), { recursive: true })
    writeFileSync(file, `${JSON.stringify({ permissions: { allow: REVIEW_ALLOW_RULES } }, null, 2)}\n`, 'utf8')
  }

  /**
   * `cmd --output-format json` 是 NDJSON 事件流：思考与正文各自成对的增量子帧，
   * 末尾再补一行 result 汇总。只消费增量帧；result 交给摘要逻辑，
   * 若在此重复发出会让同一段回答渲染两遍。
   *
   * 帧词汇（实测 cmd v1.58.1）：
   *   thinking_start → thinking_delta* → thinking_end
   *   text_delta*（正文）→ message_update/message_end（累积内容回显，须忽略）
   */
  protected override parseStdoutFragments(line: string): readonly AgentOutputFragment[] | null {
    let value: Record<string, unknown>
    try {
      value = JSON.parse(line) as Record<string, unknown>
    } catch {
      return null
    }
    if (value.type !== 'event') return []
    const event = typeof value.event === 'object' && value.event !== null
      ? value.event as Record<string, unknown>
      : null
    const delta = typeof event?.delta === 'string' ? event.delta : ''
    if (delta === '') return []
    if (event?.type === 'thinking_delta') return [{ text: delta, stream: 'reasoning', granularity: 'delta' }]
    if (event?.type === 'text_delta') return [{ text: delta, granularity: 'delta' }]
    return []
  }

  private permissionArgs(task: AgentTask): readonly string[] {
    const mode = task.permissionMode ?? this.permissionMode ?? this.defaultPermissionMode
    // bypass 只能走 --yolo，没有对应的 --permission-mode 取值
    return mode === 'yolo' ? ['--yolo'] : ['--permission-mode', mode]
  }

  private modelArgs(task: AgentTask): readonly string[] {
    return [
      ...(task.model ? ['--model', task.model] : []),
      ...(task.thinkingEffort ? ['--effort', task.thinkingEffort] : []),
    ]
  }
}
