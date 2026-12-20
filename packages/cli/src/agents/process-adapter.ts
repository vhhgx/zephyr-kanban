import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createActivityReader } from './activity.js'
import { assistantMemoryHeadroom, assistantScope, releaseAssistantScope, stopAssistantScope } from './assistant-memory.js'
import type {
  AgentAdapter,
  AgentContext,
  AgentEventHandler,
  AgentResult,
  AgentSessionHandle,
  AgentStreamKind,
  AgentTask,
} from '@zephyr-kanban/core'

/**
 * 终止子进程：POSIX 发 SIGTERM（子进程可自行清理后代）；Windows 没有进程组信号，
 * kill 只杀直接子进程、CLI 派生的孙进程会变孤儿——改用 taskkill 杀整棵进程树。
 */
function terminateChild(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid !== undefined) {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, timeout: 5_000 })
    return
  }
  child.kill('SIGTERM')
}

/** 进程已结束：exitCode 或 signalCode 任一非 null 即已退出（被信号杀死时 exitCode 为 null）。 */
function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

/** 等待退出，最多 ms 毫秒；返回是否真的等到了退出。 */
function exitedWithin(child: ChildProcess, ms: number): Promise<boolean> {
  if (hasExited(child)) return Promise.resolve(true)
  return new Promise(resolve => {
    const onExit = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit)
      resolve(false)
    }, ms)
    timer.unref()
    child.once('exit', onExit)
  })
}

/** 静默看门狗超时：默认 10 分钟，环境变量 ZEPHYR_AGENT_SILENCE_TIMEOUT_MS 可覆盖。 */
function readSilenceTimeout(): number {
  const raw = Number.parseInt(process.env.ZEPHYR_AGENT_SILENCE_TIMEOUT_MS ?? '', 10)
  return Number.isFinite(raw) && raw > 0 ? raw : 600_000
}

/**
 * Windows 启动命令解析：目标是**不经过 shell** 把参数原样传给目标进程。
 *
 * cmd.exe 这层不可靠——Node 对 shell:true 只拼接不转义，而手写的 cmd 转义又要
 * 精确踩中 /d /s /c 的引号规则（实测把 7 个参数原样带引号喂给 CLI，报
 * "Expected 1 argument but got 7"）。分级处理：
 *
 * 1. 解析出真实可执行体（where / 绝对路径）。找不到就原样返回，交给系统报 ENOENT。
 * 2. 原生 .exe/.com（如 command-code 的 cmdc）→ 直接 spawn，参数数组原样传递。
 * 3. .cmd/.bat（npm 全局 CLI 的 shim）→ 解析出它内部的 node 脚本入口，
 *    改写为 spawn(node, [脚本, ...args])，同样零 shell 零转义。
 * 4. 解析不出入口时，退回 cmd.exe /d /s /c 兜底（此时至少能跑，参数有转义）。
 */
function resolveWindowsInvocation(invocation: CommandInvocation): CommandInvocation {
  const located = locateExecutable(invocation.command)
  if (located === null) return invocation
  if (/\.(exe|com)$/i.test(located)) return { ...invocation, command: located }
  if (!/\.(cmd|bat)$/i.test(located)) return { ...invocation, command: located }
  const shim = parseNodeShim(located)
  if (shim === null || !existsSync(shim.script)) {
    const fallback = toWindowsShellInvocation({ ...invocation, command: located })
    return {
      command: fallback.command,
      args: fallback.args,
      windowsVerbatimArguments: fallback.windowsVerbatimArguments,
      ...(invocation.stdin === undefined ? {} : { stdin: invocation.stdin }),
      ...(invocation.env === undefined ? {} : { env: invocation.env }),
    }
  }
  return { ...invocation, command: shim.node, args: [shim.script, ...invocation.args] }
}

/**
 * 从候选可执行体里按 Windows 优先级挑选：原生 .exe/.com 优先，其次 .cmd/.bat。
 * 必须跳过无扩展名项——npm 全局包在 prefix 目录会同时生成 `cmdc`（Unix shim，
 * 无扩展名，Windows 不可执行）、`cmdc.cmd`、`cmdc.ps1`，而 where 第一个返回的
 * 往往是无扩展名那个（实测 spawn C:\Program Files\nodejs\cmdc ENOENT）。
 * 导出以便单测（Windows 分支在 POSIX 上跑不到）。
 */
export function pickWindowsExecutable(candidates: readonly string[]): string | null {
  return candidates.find(path => /\.(exe|com)$/i.test(path))
    ?? candidates.find(path => /\.(cmd|bat)$/i.test(path))
    ?? null
}

/** where <command>（或绝对路径）解析真实可执行体；按 PATHEXT 优先级挑选，找不到返回 null。 */
function locateExecutable(command: string): string | null {
  if (command.includes('\\') || command.includes('/')) {
    // 绝对路径：本身不可执行时按 PATHEXT 补全（调用方给的可能是无扩展名的 shim 名）。
    return pickWindowsExecutable([command, `${command}.exe`, `${command}.com`, `${command}.cmd`, `${command}.bat`].filter(existsSync))
  }
  const result = spawnSync('where', [command], { encoding: 'utf8', timeout: 3_000, windowsHide: true })
  if (result.status !== 0) return null
  const candidates = (result.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
  return pickWindowsExecutable(candidates)
}

/**
 * 从 .cmd/.bat shim 里解析出 node 脚本入口（只做解析，不校验脚本是否存在——
 * 存在性由调用方判定，解析本身跨平台可测）。
 * npm / pnpm 生成的 shim 末行形如
 *   "%_prog%"  "%dp0%\node_modules\<pkg>\<bin.js>" %*
 * 取其中的脚本路径（%dp0% = shim 所在目录），node 优先用同目录的 node.exe。
 */
export function parseNodeShim(shimPath: string): { node: string; script: string } | null {
  let content: string
  try {
    content = readFileSync(shimPath, 'utf8')
  } catch {
    return null
  }
  const base = dirname(shimPath)
  const match = content.match(/"((?:%~?dp0%?)[^"]*\.(?:js|cjs|mjs))"/i)
    ?? content.match(/"([^"]*node_modules[^"]*\.(?:js|cjs|mjs))"/i)
  if (match === null || match[1] === undefined) return null
  const script = match[1]
    .replace(/%~?dp0%?/i, base)
    .replace(/%(?:cd|CD)%/g, process.cwd())
  const localNode = join(base, 'node.exe')
  return { node: existsSync(localNode) ? localNode : 'node', script }
}

/**
 * 兜底：经 cmd.exe /d /s /c 执行 .cmd 可执行体（仅在解析不出 node 入口时使用）。
 *
 * 命令行构造遵循最保守形式，避开 cmd 的引号地雷：
 * - 命令名不含空格时裸写——开头带引号会被 cmd 当成名为 '"cmdc"' 的不存在程序
 * - 参数逐个双引号包裹，内部双引号双写、% 双写防变量展开
 * - 命令名含空格（自定义 executable 路径）时才给命令名加引号，并把整条命令
 *   再套一层外层引号——cmd /s /c 会剥掉这层
 */
export function toWindowsShellInvocation(invocation: CommandInvocation): {
  command: string
  args: string[]
  windowsVerbatimArguments: true
} {
  for (const value of [invocation.command, ...invocation.args]) {
    if (/[\r\n]/.test(value)) {
      throw new Error('Windows cmd.exe fallback cannot safely pass arguments containing newlines')
    }
  }
  const quoted = (value: string): string => `"${value.replaceAll('"', '""').replaceAll('%', '%%')}"`
  const commandNeedsQuotes = invocation.command.includes(' ')
  const command = commandNeedsQuotes ? quoted(invocation.command) : invocation.command
  const line = [command, ...invocation.args.map(quoted)].join(' ')
  return {
    command: process.env.ComSpec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', commandNeedsQuotes ? `"${line}"` : line],
    windowsVerbatimArguments: true,
  }
}

export interface CommandInvocation {
  readonly command: string
  readonly args: readonly string[]
  readonly stdin?: string
  readonly env?: Readonly<Record<string, string>>
  readonly windowsVerbatimArguments?: boolean
}

/** 一行 stdout 解析出的一段可展示输出。 */
export interface AgentOutputFragment {
  readonly text: string
  /** 省略即 answer。只有显式标记 reasoning 的片段会被前端折叠进「思考」。 */
  readonly stream?: AgentStreamKind
  /**
   * 片段粒度。'delta' 是增量片段，与相邻片段直接拼接；'message' 是一条完整
   * 消息，与相邻片段之间补换行（等价于改造前的 join('\n')）。默认 'message'。
   */
  readonly granularity?: 'delta' | 'message'
}

export abstract class ProcessAgentAdapter implements AgentAdapter {
  abstract readonly type: string
  readonly assistantMemory = assistantMemoryHeadroom
  private readonly processes = new Map<string, ChildProcess>()
  /**
   * 静默看门狗：后台执行长时间无任何输出，通常意味着 CLI 卡在权限询问或
   * 交互等待上。超时后终止进程并在结果摘要里标注原因。
   *
   * 不能设太短：command-code 之类的 CLI 只在模型吐字或工具事件时输出，
   * 工具执行阶段（跑构建、检索大仓库、等模型响应）可能连续数分钟没有任何
   * stdout/stderr——120s 会把仍在正常干活的执行误杀，报「疑似等待人工输入」
   * 而进程其实正跑着工具（实测：审查任务跑到一半被终止）。默认 10 分钟，
   * 可用 ZEPHYR_AGENT_SILENCE_TIMEOUT_MS 覆盖（毫秒）。
   */
  protected silenceTimeoutMs = readSilenceTimeout()

  protected abstract runInvocation(task: AgentTask, context: AgentContext, cwd: string): CommandInvocation
  protected abstract resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext, cwd: string): CommandInvocation
  protected abstract parseSessionId(line: string): string | null

  /** 执行前准备钩子（如注入 CLI 权限白名单）；子类可选实现。 */
  prepare?(cwd: string): void

  /**
   * 从一行 stdout 中提取要展示给用户的输出增量。
   * 返回 null 表示该行不是结构化输出（按原始文本展示）；返回 [] 表示
   * 该行是无需展示的结构化事件。子类可覆写以适配各自的 JSONL 方言。
   */
  protected parseStdoutFragments(line: string): readonly AgentOutputFragment[] | null {
    return jsonTextFragments(line)?.map(text => ({ text })) ?? null
  }

  /** 为单次执行创建独立的行解析器，避免并发执行共享适配器实例上的可变状态。 */
  protected createStdoutLineParser(): (line: string) => readonly AgentOutputFragment[] | null {
    return line => this.parseStdoutFragments(line)
  }

  async run(
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
  ): Promise<AgentSessionHandle> {
    return this.launch(this.runInvocation(task, context, cwd), cwd, context, onEvent)
  }

  async resume(
    sessionId: string,
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
  ): Promise<AgentSessionHandle> {
    return this.launch(this.resumeInvocation(sessionId, task, context, cwd), cwd, context, onEvent, sessionId)
  }

  async stop(sessionId: string): Promise<void> {
    const child = this.processes.get(sessionId)
    if (child === undefined) return
    await this.terminateAndWait(child)
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...new Set(this.processes.values())].map(child => this.terminateAndWait(child)))
  }

  /**
   * 终止并等待进程真正退出后才返回：调用方（超时守护、用户停止）随后会释放
   * 写入许可并派发下一个执行，若此处提前返回，残留进程会与下一次写入同时改同一目录。
   * 先 SIGTERM/taskkill，宽限期内没退出再 SIGKILL，再等一段；无论如何都要返回。
   */
  private async terminateAndWait(child: ChildProcess): Promise<void> {
    stopAssistantScope(child)
    if (hasExited(child)) return
    terminateChild(child)
    if (await exitedWithin(child, 3_000)) return
    if (!hasExited(child)) child.kill('SIGKILL')
    await exitedWithin(child, 2_000)
  }

  private launch(
    invocation: CommandInvocation,
    cwd: string,
    context: AgentContext,
    onEvent: AgentEventHandler,
    resumedSessionId?: string,
  ): AgentSessionHandle {
    const fallbackSessionId = resumedSessionId ?? `${this.type}-local-${randomUUID()}`
    let currentSessionId = fallbackSessionId
    this.prepare?.(cwd)
    // Windows 上 npm 全局 CLI 的可执行体是 .cmd 批处理：shell:false 无法直接执行
    // （ENOENT），shell:true 又只拼接不转义。这里解析出真实可执行体／shim 的 node
    // 入口后直接 spawn（零 shell 零转义），详见 resolveWindowsInvocation。
    const scope = assistantScope(invocation, context.assistantMemoryLimitMB)
    const shelled = process.platform === 'win32' ? resolveWindowsInvocation(invocation) : scope?.invocation ?? invocation
    const child = spawn(shelled.command, [...shelled.args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1', ...invocation.env },
      // Codex 0.144 treats an ignored stdin as an unfinished additional
      // prompt even when a positional prompt is supplied. Open and close the
      // pipe explicitly so it receives EOF instead of waiting indefinitely.
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(shelled.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
    })
    scope?.track(child)
    if (invocation.stdin !== undefined) child.stdin?.end(invocation.stdin)
    else child.stdin?.end()
    this.processes.set(fallbackSessionId, child)
    onEvent({ type: 'session', sessionId: fallbackSessionId })
    onEvent({ type: 'status', status: 'running' })

    const stdout: string[] = []
    const stderr: string[] = []
    // 摘要只保留正文（answer）：思考片段单独发往前端，不参与 summary，
    // 否则卡片上的执行结论会被推理过程淹没。
    let answerText = ''
    let lineBuffer = ''
    let sawStructuredStdout = false
    let stalled = false
    let completedNaturally = false
    let silenceTimer: ReturnType<typeof setTimeout> | undefined
    const readFiles = new Set<string>()
    const parseStdoutLine = this.createStdoutLineParser()
    const readActivity = context.streamActivity ? createActivityReader(cwd) : undefined
    const armSilenceWatchdog = (): void => {
      if (silenceTimer !== undefined) clearTimeout(silenceTimer)
      silenceTimer = setTimeout(() => {
        stalled = true
        if (child.exitCode === null) {
          onEvent({
            type: 'stderr',
            text: `[zephyr] 静默超时 ${Math.round(this.silenceTimeoutMs / 1000)}s 无输出，已终止执行；`
              + '常见原因：CLI 在等待人工输入，或某个工具调用（构建/测试/大仓库检索）耗时过长。'
              + '确属长任务时可用环境变量 ZEPHYR_AGENT_SILENCE_TIMEOUT_MS 调大超时。\n',
          })
          stopAssistantScope(child)
          terminateChild(child)
          const killTimer = setTimeout(() => {
            if (child.exitCode === null) child.kill('SIGKILL')
          }, 3_000)
          killTimer.unref()
        }
      }, this.silenceTimeoutMs)
      silenceTimer.unref()
    }
    armSilenceWatchdog()
    const capture = (target: string[], text: string): void => {
      target.push(text)
      while (target.reduce((sum, item) => sum + item.length, 0) > 262_144) target.shift()
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    // session 发现对 stdout 和 stderr 都生效：kimi 等 CLI 只在 stderr 的
    // 恢复提示里打印 session id，结构化 JSONL 里不一定带。
    const discoverSession = (line: string): void => {
      const discovered = this.parseSessionId(line)
      if (discovered === null || discovered === currentSessionId) return
      currentSessionId = discovered
      // close flushes a final unterminated line after removing process handles.
      // Still publish its session id for resume, but never retain the dead child.
      if (!hasExited(child)) this.processes.set(discovered, child)
      onEvent({ type: 'session', sessionId: discovered })
    }
    let firstTokenAt: number | null = null
    const observedUsage: {
      inputTokens: number | null
      outputTokens: number | null
      cacheReadTokens: number | null
      cacheWriteTokens: number | null
      durationApiMs: number | null
    } = {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      durationApiMs: null,
    }
    const publishFragment = (fragment: AgentOutputFragment): void => {
      if (fragment.text === '') return
      if (firstTokenAt === null && fragment.text.trim() !== '') firstTokenAt = Date.now()
      if (fragment.stream === 'reasoning') {
        onEvent({ type: 'stdout', text: fragment.text, stream: 'reasoning' })
        return
      }
      const granularity = fragment.granularity ?? 'message'
      const separate = readActivity && granularity === 'message' && answerText && !answerText.endsWith('\n') &&
        !fragment.text.startsWith('\n')
      const text = separate ? '\n\n' + fragment.text : fragment.text
      answerText = capText(readActivity ? answerText + text : joinAnswer(answerText, fragment.text, granularity))
      onEvent({ type: 'stdout', text })
    }
    const publishStdoutLine = (line: string): void => {
      const parsed = parseStdoutLine(line)
      if (parsed === null) {
        if (line.trim() === '') return
        if (firstTokenAt === null) firstTokenAt = Date.now()
        answerText = capText(joinAnswer(answerText, line, 'message'))
        onEvent({ type: 'stdout', text: line + '\n' })
      } else {
        sawStructuredStdout = true
        for (const fragment of parsed) publishFragment(fragment)
        const usage = extractUsageFromJsonLine(line)
        if (usage !== null) {
          if (usage.inputTokens !== undefined) observedUsage.inputTokens = usage.inputTokens
          if (usage.outputTokens !== undefined) observedUsage.outputTokens = usage.outputTokens
          if (usage.cacheReadTokens !== undefined) observedUsage.cacheReadTokens = usage.cacheReadTokens
          if (usage.cacheWriteTokens !== undefined) observedUsage.cacheWriteTokens = usage.cacheWriteTokens
          if (usage.durationApiMs !== undefined) observedUsage.durationApiMs = usage.durationApiMs
          onEvent({
            type: 'usage',
            ...(observedUsage.inputTokens === null ? {} : { inputTokens: observedUsage.inputTokens }),
            ...(observedUsage.outputTokens === null ? {} : { outputTokens: observedUsage.outputTokens }),
            ...(observedUsage.cacheReadTokens === null ? {} : { cacheReadTokens: observedUsage.cacheReadTokens }),
            ...(observedUsage.cacheWriteTokens === null ? {} : { cacheWriteTokens: observedUsage.cacheWriteTokens }),
            ...(observedUsage.durationApiMs === null ? {} : { durationApiMs: observedUsage.durationApiMs }),
            estimated: false,
          })
        }
        // Codex emits turn.completed but can keep the process alive while an
        // optional MCP worker is shutting down. End the one-shot invocation
        // after the final response has been published instead of waiting for
        // a never-ending stdin/worker lifecycle.
        try {
          const event = JSON.parse(line) as { type?: unknown; message?: { content?: unknown }; toolName?: unknown; args?: {path?: unknown} }
          if (readActivity) for (const activity of readActivity(event)) onEvent({ type: 'activity', activity })
          if (event.toolName === 'read' && typeof event.args?.path === 'string') readFiles.add(event.args.path)
          if (Array.isArray(event.message?.content)) {
            for (const item of event.message.content) {
              if (item?.type === 'tool_use' && item.name === 'Read' && typeof item.input?.file_path === 'string') {
                readFiles.add(item.input.file_path)
              }
            }
          }
          if (event.type === 'turn.completed') {
            completedNaturally = true
            setTimeout(() => { if (child.exitCode === null) terminateChild(child) }, 50).unref()
          }
        } catch { /* non-JSON output is handled above */ }
      }
      discoverSession(line)
    }
    child.stdout.on('data', (chunk: string) => {
      armSilenceWatchdog()
      capture(stdout, chunk)
      lineBuffer += chunk
      const lines = lineBuffer.split(/\r?\n/)
      lineBuffer = lines.pop() ?? ''
      for (const line of lines) publishStdoutLine(line)
    })
    let stderrLineBuffer = ''
    child.stderr.on('data', (chunk: string) => {
      armSilenceWatchdog()
      capture(stderr, chunk)
      stderrLineBuffer += chunk
      const lines = stderrLineBuffer.split(/\r?\n/)
      stderrLineBuffer = lines.pop() ?? ''
      for (const line of lines) discoverSession(line)
      if (chunk.includes('Reading additional input from stdin')) return
      onEvent({ type: 'stderr', text: chunk })
    })

    const completed = new Promise<AgentResult>((resolve, reject) => {
      child.once('error', error => {
        releaseAssistantScope(child)
        if (silenceTimer !== undefined) clearTimeout(silenceTimer)
        for (const [key, value] of this.processes) if (value === child) this.processes.delete(key)
        reject(error)
      })
      child.once('close', (code, signal) => {
        if (silenceTimer !== undefined) clearTimeout(silenceTimer)
        for (const [key, value] of this.processes) if (value === child) this.processes.delete(key)
        const memoryError = releaseAssistantScope(child, signal)
        if (memoryError) {
          onEvent({ type: 'status', status: 'failed' })
          reject(memoryError)
          return
        }
        if (lineBuffer !== '') publishStdoutLine(lineBuffer)
        if (stderrLineBuffer !== '') discoverSession(stderrLineBuffer)
        const output = (answerText.trim() !== ''
          ? answerText
          : sawStructuredStdout ? '' : stdout.join('')).trim()
        const errorOutput = sanitizeStderr(stderr.join(''))
        const baseSummary = output || errorOutput || (signal === null ? 'Agent process finished without output' : `Agent stopped by ${signal}`)
        // 静默看门狗终止的执行按失败处理，并标注疑似原因，便于卡片上直接看到。
        const summary = stalled ? `疑似等待人工输入（静默超时已终止）\n${baseSummary}` : baseSummary
        const exitCode = stalled ? 1 : completedNaturally ? 0 : code
        onEvent({ type: 'status', status: exitCode === 0 ? 'completed' : signal === null || stalled ? 'failed' : 'cancelled' })
        const hasRealTokens = observedUsage.inputTokens !== null || observedUsage.outputTokens !== null
        resolve({
          summary,
          exitCode,
          inputTokens: observedUsage.inputTokens ?? Math.ceil(context.prompt.length / 4),
          outputTokens: observedUsage.outputTokens ?? Math.ceil(summary.length / 4),
          cacheReadTokens: observedUsage.cacheReadTokens,
          cacheWriteTokens: observedUsage.cacheWriteTokens,
          firstTokenAt,
          durationApiMs: observedUsage.durationApiMs,
          tokenEstimated: !hasRealTokens,
          ...(readFiles.size ? { readFiles: readFiles.size } : {}),
        })
      })
    })

    return {
      get sessionId() { return currentSessionId },
      completed,
    }
  }
}

/** 摘要缓冲区上限，与 stdout/stderr 的 capture 保持一致。 */
function capText(value: string): string {
  return value.length > 262_144 ? value.slice(-262_144) : value
}

/**
 * 把新片段并入摘要文本。delta 片段直接拼接（模型的换行原样保留），
 * message 片段之间补换行，等价于改造前的 join('\n')。
 */
function joinAnswer(current: string, text: string, granularity: 'delta' | 'message'): string {
  if (granularity === 'delta' || current === '' || current.endsWith('\n')) return current + text
  return `${current}\n${text}`
}

interface ParsedUsageMetrics {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly durationApiMs?: number
}

function asNonNegInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined
}

/**
 * 统一从各 CLI 适配器的 NDJSON 帧里提取真实 Token 与缓存用量：
 * - Claude (`result` / `stream_event.message_start` / `stream_event.message_delta`)
 * - Codex (`turn.completed.usage`)
 * - Command Code / Kimi / OpenCode / Pi (`usage` / `message.usage` / `result.usage`)
 */
export function extractUsageFromJsonLine(line: string): ParsedUsageMetrics | null {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const nestedEvent = typeof record.event === 'object' && record.event !== null ? record.event as Record<string, unknown> : null
  const nestedMessage = typeof record.message === 'object' && record.message !== null ? record.message as Record<string, unknown> : null
  const nestedEventMessage = typeof nestedEvent?.message === 'object' && nestedEvent.message !== null ? nestedEvent.message as Record<string, unknown> : null
  const nestedResult = typeof record.result === 'object' && record.result !== null ? record.result as Record<string, unknown> : null

  const usageCandidate = (
    (typeof record.usage === 'object' && record.usage !== null ? record.usage : null)
    ?? (typeof nestedEvent?.usage === 'object' && nestedEvent.usage !== null ? nestedEvent.usage : null)
    ?? (typeof nestedEventMessage?.usage === 'object' && nestedEventMessage.usage !== null ? nestedEventMessage.usage : null)
    ?? (typeof nestedMessage?.usage === 'object' && nestedMessage.usage !== null ? nestedMessage.usage : null)
    ?? (typeof nestedResult?.usage === 'object' && nestedResult.usage !== null ? nestedResult.usage : null)
  ) as Record<string, unknown> | null

  const durationApiMs = asNonNegInt(record.duration_api_ms) ?? asNonNegInt(nestedResult?.duration_api_ms)
  if (usageCandidate === null && durationApiMs === undefined) return null

  const inputTokens = asNonNegInt(usageCandidate?.input_tokens) ?? asNonNegInt(usageCandidate?.prompt_tokens)
  const outputTokens = asNonNegInt(usageCandidate?.output_tokens) ?? asNonNegInt(usageCandidate?.completion_tokens)
  const cacheReadTokens = asNonNegInt(usageCandidate?.cache_read_input_tokens)
    ?? asNonNegInt(usageCandidate?.cached_input_tokens)
    ?? asNonNegInt(usageCandidate?.cache_read_tokens)
    ?? asNonNegInt(usageCandidate?.cached_tokens)
  const cacheWriteTokens = asNonNegInt(usageCandidate?.cache_creation_input_tokens)
    ?? asNonNegInt(usageCandidate?.cache_write_tokens)

  if (
    inputTokens === undefined
    && outputTokens === undefined
    && cacheReadTokens === undefined
    && cacheWriteTokens === undefined
    && durationApiMs === undefined
  ) {
    return null
  }
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(durationApiMs === undefined ? {} : { durationApiMs }),
  }
}

function sanitizeStderr(value: string): string {
  const lines = value.split(/\r?\n/)
  const visible = lines.filter(line => {
    const text = line.trim()
    if (text === '' || text.includes('Reading additional input from stdin')) return false
    // Optional MCP servers must not turn a successful Agent answer into a
    // failed-looking execution summary when OAuth/permission is unavailable.
    if (text.includes('rmcp::transport::worker')) return false
    if (text.includes('AuthRequiredError') || text.includes('invalid_token')) return false
    if (/UnexpectedServerResponse\("HTTP 403/.test(text)) return false
    return true
  })
  return visible.join('\n').trim()
}

export function jsonTextFragments(line: string): readonly string[] | null {
  try {
    const value = JSON.parse(line) as unknown
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      const type = record.type
      if (typeof type === 'string' && (type.endsWith('.delta') || type === 'response.output_text.delta')) {
        const delta = record.delta ?? record.text ?? record.output_text
        return typeof delta === 'string' && delta.length > 0 ? [delta] : []
      }
      if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
        const item = typeof record.item === 'object' && record.item !== null
          ? record.item as Record<string, unknown>
          : null
        return item?.type === 'agent_message' && typeof item.text === 'string' && item.text.trim() !== ''
          ? [item.text]
          : []
      }
      if (typeof type === 'string' && (type.startsWith('turn.') || type.startsWith('thread.'))) return []
    }
    const found: string[] = []
    const visit = (candidate: unknown, key = ''): void => {
      if (typeof candidate === 'string') {
        if (['text', 'output_text', 'result'].includes(key) && candidate.trim() !== '') found.push(candidate)
        return
      }
      if (Array.isArray(candidate)) {
        for (const item of candidate) visit(item, key)
        return
      }
      if (typeof candidate !== 'object' || candidate === null) return
      const record = candidate as Record<string, unknown>
      // 工具调用与工具回显不是助手正文。误收会把被读取的整个文件内容
      // （例如一份 SKILL.md）当作回答灌进执行摘要。
      if (record.type === 'tool_result' || record.type === 'tool_use') return
      for (const [childKey, child] of Object.entries(record)) visit(child, childKey)
    }
    visit(value)
    return [...new Set(found)]
  } catch {
    return null
  }
}

export function jsonSessionId(line: string): string | null {
  try {
    const value = JSON.parse(line) as Record<string, unknown>
    for (const key of ['session_id', 'sessionId', 'sessionID', 'thread_id', 'threadId']) {
      if (typeof value[key] === 'string' && value[key] !== '') return value[key]
    }
    // pi 的 JSON 模式首行是 {"type":"session","id":...}
    if (value.type === 'session' && typeof value.id === 'string' && value.id !== '') return value.id
    const nested = value.session ?? value.thread
    if (typeof nested === 'object' && nested !== null) {
      const id = (nested as Record<string, unknown>).id
      if (typeof id === 'string' && id !== '') return id
    }
  } catch {
    return null
  }
  return null
}
