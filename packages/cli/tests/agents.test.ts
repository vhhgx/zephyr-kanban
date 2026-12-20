import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentContext, AgentEvent, AgentTask } from '@zephyr-kanban/core'
import { AgyAdapter } from '../src/agents/agy-adapter.js'
import { activityFromFrame, createActivityReader } from '../src/agents/activity.js'
import { commandPreview } from '../src/agents/command-preview.js'
import { ClaudeCodeAdapter } from '../src/agents/claude-adapter.js'
import { CodeBuddyAdapter } from '../src/agents/codebuddy-adapter.js'
import { CodexAdapter, detectCodexSandbox } from '../src/agents/codex-adapter.js'
import { CommandCodeAdapter } from '../src/agents/command-code-adapter.js'
import { HarnessBridgeAdapter } from '../src/agents/harness-bridge-adapter.js'
import { KimiAdapter } from '../src/agents/kimi-adapter.js'
import { parseAgyModels } from '../src/agents/model-catalog.js'
import { ProcessAgentAdapter, parseNodeShim, pickWindowsExecutable, toWindowsShellInvocation } from '../src/agents/process-adapter.js'
import { OpencodeAdapter } from '../src/agents/opencode-adapter.js'
import { PiAdapter } from '../src/agents/pi-adapter.js'
import { QoderAdapter } from '../src/agents/qoder-adapter.js'

const directories: string[] = []
const servers: Server[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
})

async function harnessBridge(): Promise<{ url: string; calls: string[] }> {
  const calls: string[] = []
  const server = createServer((request, response) => {
    if (request.headers.authorization !== 'Bearer bridge-secret') {
      response.writeHead(403).end()
      return
    }
    if (request.url === '/health') {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ service: 'zephyr-kanban-harness-bridge', adapterType: 'harness' }))
      return
    }
    if (request.url === '/stop') {
      calls.push('stop')
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ stopped: true }))
      return
    }
    if (request.url === '/execute') {
      const chunks: Uint8Array[] = []
      request.on('data', chunk => { chunks.push(chunk as Uint8Array) })
      request.on('end', () => {
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { operation: string; sessionId?: string }
        calls.push(input.operation)
        const sessionId = input.sessionId ?? 'dsh-session'
        response.writeHead(200, { 'content-type': 'application/x-ndjson' })
        response.write(`${JSON.stringify({ kind: 'event', event: { type: 'session', sessionId } })}\n`)
        response.write(`${JSON.stringify({ kind: 'event', event: { type: 'stdout', text: 'Harness output' } })}\n`)
        response.end(`${JSON.stringify({ kind: 'result', result: { summary: 'Harness complete', exitCode: 0, inputTokens: 10, outputTokens: 4, tokenEstimated: true } })}\n`)
      })
      return
    }
    response.writeHead(404).end()
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls }
}

/**
 * 把写好的 .mjs 夹具变成当前平台能直接 spawn 的路径。
 * POSIX：补可执行位即可，内核按 shebang 执行。
 * Windows：内核不认脚本，spawn 一个 .mjs 会报 EFTYPE；改造成 npm 风格的 .cmd shim，
 * 正好走 process-adapter 的 `resolveWindowsInvocation → parseNodeShim → spawn(node, [脚本, ...args])`
 * 真实分支——参数仍是原样数组，各用例对 argv 的断言与 POSIX 一致。
 */
function spawnable(scriptPath: string): string {
  if (process.platform !== 'win32') {
    chmodSync(scriptPath, 0o755)
    return scriptPath
  }
  const name = basename(scriptPath)
  const shim = join(dirname(scriptPath), `${name.replace(/\.(?:mjs|cjs|js)$/i, '')}.cmd`)
  writeFileSync(shim, ['@ECHO off', 'SETLOCAL', `node "%dp0%\\${name}" %*`, ''].join('\r\n'), 'utf8')
  return shim
}

function executable(): { directory: string; filename: string } {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-'))
  directories.push(directory)
  const scriptPath = join(directory, 'agent-fixture.mjs')
  writeFileSync(scriptPath, [
    '#!/usr/bin/env node',
    "console.log(JSON.stringify({ session_id: 'remote-session', result: JSON.stringify(process.argv.slice(2)) }))",
    '',
  ].join('\n'), 'utf8')
  return { directory, filename: spawnable(scriptPath) }
}

const task: AgentTask = {
  cardId: 'card-1',
  type: 'task',
  title: 'Implement export',
  instruction: 'Implement it',
  acceptanceCriteria: 'Tests pass',
}
const context: AgentContext = { prompt: 'stable prompt', frozenContext: 'stable' }

describe('CLI Agent adapters', () => {
  it('runs and resumes Codex with sandbox passthrough and session discovery', async () => {
    const fixture = executable()
    mkdirSync(join(fixture.directory, '.git'))
    const adapter = new CodexAdapter({ executable: fixture.filename, sandbox: 'workspace-write' })
    const events: AgentEvent[] = []

    const run = await adapter.run(task, fixture.directory, context, event => events.push(event))
    const runResult = await run.completed
    // 通用夹具不叫 codex，prompt 走 argv；真实 codex 二进制的 stdin 分支在下方单独覆盖
    expect(JSON.parse(runResult.summary)).toEqual(['exec', '--json', '--sandbox', 'workspace-write', 'stable prompt'])
    expect(run.sessionId).toBe('remote-session')
    expect(runResult).toMatchObject({ exitCode: 0, tokenEstimated: true })
    expect(events).toContainEqual({ type: 'session', sessionId: 'remote-session' })

    const resumed = await adapter.resume('existing-session', task, fixture.directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      'exec', '--sandbox', 'workspace-write', 'resume', '--json', 'existing-session', 'stable prompt',
    ])

    // 显式开启隔离时才忽略用户配置
    const isolated = new CodexAdapter({ executable: fixture.filename, sandbox: 'workspace-write', ignoreUserConfig: true })
    const isolatedRun = await isolated.run(task, fixture.directory, context, () => {})
    expect(JSON.parse((await isolatedRun.completed).summary)).toEqual([
      'exec', '--json', '--ignore-user-config', '--sandbox', 'workspace-write', 'stable prompt',
    ])
    await adapter.stopAll()
    await isolated.stopAll()
  })

  it('supports plain HTML folders on run and resume without changing the sandbox or trusting the project', async () => {
    const fixture = executable()
    const cwd = join(fixture.directory, 'html')
    mkdirSync(cwd)
    const adapter = new CodexAdapter({ executable: fixture.filename })
    for (const permissionMode of ['read-only', 'workspace-write']) {
      const turn = { ...task, permissionMode, cardId: 'session:example' }
      const run = await adapter.run(turn, cwd, context, () => {})
      const resume = await adapter.resume('existing', turn, cwd, context, () => {})
      expect(JSON.parse((await run.completed).summary)).toEqual([
        'exec', '--json', '--sandbox', permissionMode, '--skip-git-repo-check', context.prompt,
      ])
      expect(JSON.parse((await resume.completed).summary)).toEqual([
        'exec', '--sandbox', permissionMode, '--skip-git-repo-check', 'resume', '--json', 'existing', context.prompt,
      ])
    }
    expect(existsSync(join(cwd, '.git'))).toBe(false)
    // A linked worktree or a nested folder must keep the default repository checks.
    writeFileSync(join(fixture.directory, '.git'), 'gitdir: /elsewhere')
    const inTree = await adapter.resume('existing', task, cwd, context, () => {})
    expect(JSON.parse((await inTree.completed).summary)).not.toContain('--skip-git-repo-check')
    await adapter.stopAll()
  })

  it('sends only this turn’s resolved chat images to Codex for both a new and a resumed thread', async () => {
    const fixture = executable()
    mkdirSync(join(fixture.directory, '.git'))
    const adapter = new CodexAdapter({ executable: fixture.filename, sandbox: 'read-only' })
    const images = [join(fixture.directory, 'global image.png'), join(fixture.directory, '截图.jpg')]
    const historical = join(fixture.directory, '.zephyr', 'attachments')
    mkdirSync(historical, { recursive: true })
    const prompt = join(historical, 'old.png')
    writeFileSync(prompt, 'old')
    const turn = { ...task, imagePaths: images }
    const run = await adapter.run(turn, fixture.directory, { ...context, prompt }, () => {})
    expect(JSON.parse((await run.completed).summary)).toEqual([
      'exec', '--json', '--sandbox', 'read-only', '-i', images[0], '-i', images[1], prompt,
    ])
    const resumed = await adapter.resume('session', turn, fixture.directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      'exec', '--sandbox', 'read-only', 'resume', '--json', '-i', images[0], '-i', images[1], 'session', context.prompt,
    ])
    const text = await adapter.resume('session', { ...task, imagePaths: [] }, fixture.directory, { ...context, prompt }, () => {})
    expect(JSON.parse((await text.completed).summary)).not.toContain('-i')
    await adapter.stopAll()
  })

  it('keeps one-shot work analysis tool-free and allows read-only inspection for a single defect', async () => {
    const fixture = executable()
    const adapter = new CodexAdapter({ executable: fixture.filename, sandbox: 'workspace-write' })
    const images = join(fixture.directory, '.zephyr', 'attachments')
    mkdirSync(images, { recursive: true })
    const prompt = join(images, 'private.png')
    writeFileSync(prompt, 'do not attach')
    for (const analysis of ['work', 'recheck'] as const) {
      const run = await adapter.run({
        ...task,
        boardAnalysis: analysis,
        permissionMode: 'read-only',
        selfCheck: analysis === 'work' ? 'none' : 'light',
      }, fixture.directory, { ...context, prompt }, () => {})
      expect(JSON.parse((await run.completed).summary)).toEqual([
        'exec', '--json', '--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check',
        ...(analysis === 'work' ? ['--disable', 'shell_tool'] : []), prompt,
      ])
    }
    await adapter.stopAll()
  })

  it('passes the prompt to the codex CLI via stdin with an argv placeholder', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-codex-'))
    directories.push(directory)
    // Windows 的 shim 靠 .mjs 后缀解析 node 入口；POSIX 则要保持可执行体名为 `codex`，
    // 因为 CodexAdapter 用可执行体名判断 prompt 走 stdin 还是 argv。
    const scriptPath = join(directory, process.platform === 'win32' ? 'codex.mjs' : 'codex')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'let stdin = ""',
      'process.stdin.on("data", chunk => { stdin += chunk })',
      'process.stdin.on("end", () => {',
      '  console.log(JSON.stringify({ session_id: "remote-session", result: JSON.stringify({ argv: process.argv.slice(2), stdin }) }))',
      '})',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new CodexAdapter({ executable: filename, sandbox: 'workspace-write' })

    const run = await adapter.run(task, directory, context, () => {})
    expect(JSON.parse((await run.completed).summary)).toEqual({
      argv: ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check', '-'],
      stdin: 'stable prompt',
    })

    const resumed = await adapter.resume('existing-session', task, directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual({
      argv: ['exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', 'resume', '--json', 'existing-session', '-'],
      stdin: 'stable prompt',
    })
    await adapter.stopAll()
  })

  it('passes Claude permission mode to both fresh and resumed sessions', async () => {
    const fixture = executable()
    const adapter = new ClaudeCodeAdapter({ executable: fixture.filename, permissionMode: 'acceptEdits' })

    const run = await adapter.run(task, fixture.directory, context, () => {})
    expect(JSON.parse((await run.completed).summary)).toEqual([
      '-p', 'stable prompt', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'acceptEdits',
    ])

    const resumed = await adapter.resume('claude-session', task, fixture.directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      '-p', 'stable prompt', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'acceptEdits',
      '--resume', 'claude-session',
    ])
    await adapter.stopAll()
  })

  it('streams Claude partial messages, tags thinking, and drops echoed frames', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-claude-partial-'))
    directories.push(directory)
    const scriptPath = join(directory, 'claude-partial-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "weighing " } } }))',
      'console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "options" } } }))',
      'console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "done" } } }))',
      'console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "!" } } }))',
      'console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking: "weighing options" }, { type: "text", text: "done!" }] } }))',
      'console.log(JSON.stringify({ type: "result", subtype: "success", session_id: "claude-session", result: "done!" }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new ClaudeCodeAdapter({ executable: filename })
    const events: AgentEvent[] = []

    const run = await adapter.run(task, directory, context, event => events.push(event))
    const result = await run.completed
    // 增量已经覆盖了完整答复：assistant 回显与 result 回显都不得再进摘要。
    expect(result.summary).toBe('done!')
    expect(events).toContainEqual({ type: 'session', sessionId: 'claude-session' })
    const stdout = events.filter(event => event.type === 'stdout') as readonly { text: string; stream?: string }[]
    expect(stdout.map(event => event.stream)).toEqual(['reasoning', 'reasoning', undefined, undefined])
    expect(stdout.filter(event => event.stream === 'reasoning').map(event => event.text).join('')).toBe('weighing options')
  })

  it('emits only assistant text from Codex JSONL and hides command protocol events', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-jsonl-'))
    directories.push(directory)
    const scriptPath = join(directory, 'codex-jsonl-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'console.log(JSON.stringify({ type: "thread.started", thread_id: "thread-1" }))',
      'console.log(JSON.stringify({ type: "item.started", item: { id: "item-1", type: "command_execution", command: "sed missing.md" } }))',
      'console.log(JSON.stringify({ type: "item.completed", item: { id: "item-1", type: "command_execution", command: "sed missing.md", aggregated_output: "No such file", exit_code: 2, status: "failed" } }))',
      'console.log(JSON.stringify({ type: "item.completed", item: { id: "item-2", type: "agent_message", text: "最终回答" } }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new CodexAdapter({ executable: filename })
    const events: AgentEvent[] = []

    const handle = await adapter.run(task, directory, context, event => events.push(event))
    const result = await handle.completed

    expect(result.summary).toBe('最终回答')
    expect(events.filter(event => event.type === 'stdout')).toEqual([{ type: 'stdout', text: '最终回答' }])
    expect(events).toContainEqual({ type: 'session', sessionId: 'thread-1' })
  })

  it('runs pi in JSON mode, streams text deltas and resumes by session', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-pi-'))
    directories.push(directory)
    const scriptPath = join(directory, 'pi-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'console.log(JSON.stringify({ type: "session", version: 3, id: "pi-session-1", timestamp: "t", cwd: "/x" }))',
      'console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "你好" } }))',
      'console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "，世界" } }))',
      'console.log(JSON.stringify({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: {} }))',
      'console.log(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: JSON.stringify(process.argv.slice(2)) } }))',
      'console.log(JSON.stringify({ type: "agent_end", messages: [], willRetry: false }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new PiAdapter({ executable: filename })
    const events: AgentEvent[] = []

    const run = await adapter.run(task, directory, context, event => events.push(event))
    const result = await run.completed
    expect(run.sessionId).toBe('pi-session-1')
    expect(events.filter(event => event.type === 'stdout')).toEqual([
      { type: 'stdout', text: '你好' },
      { type: 'stdout', text: '，世界' },
      { type: 'stdout', text: JSON.stringify(['--mode', 'json', 'stable prompt']) },
    ])
    expect(result.summary).toContain('你好')

    const readOnly = new PiAdapter({ executable: filename, permissionMode: 'read-only' })
    const readOnlyRun = await readOnly.run(task, directory, context, () => {})
    expect((await readOnlyRun.completed).summary).toContain(JSON.stringify(['--mode', 'json', '--no-mcp', '--tools', 'read,grep,find,ls', 'stable prompt']))

    const resumed = await adapter.resume('pi-session-1', task, directory, context, () => {})
    expect((await resumed.completed).summary).toContain(JSON.stringify(['--mode', 'json', '--session', 'pi-session-1', 'stable prompt']))
    await adapter.stopAll()
    await readOnly.stopAll()
  })

  it('runs opencode with --auto, discovers sessionID and injects read-only permissions via env', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-opencode-'))
    directories.push(directory)
    const scriptPath = join(directory, 'opencode-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'const payload = JSON.stringify({ argv: process.argv.slice(2), permission: process.env.OPENCODE_PERMISSION ?? null })',
      'console.log(JSON.stringify({ type: "text", timestamp: 1, sessionID: "ses_test", part: { type: "text", text: payload } }))',
      'console.log(JSON.stringify({ type: "step_finish", timestamp: 2, sessionID: "ses_test", part: { reason: "stop", tokens: { input: 1, output: 1 } } }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new OpencodeAdapter({ executable: filename })
    const events: AgentEvent[] = []

    const run = await adapter.run(task, directory, context, event => events.push(event))
    const runPayload = JSON.parse((await run.completed).summary)
    expect(runPayload).toEqual({ argv: ['run', 'stable prompt', '--format', 'json', '--auto'], permission: null })
    expect(events).toContainEqual({ type: 'session', sessionId: 'ses_test' })

    const readOnly = new OpencodeAdapter({ executable: filename, permissionMode: 'read-only' })
    const readOnlyRun = await readOnly.run(task, directory, context, () => {})
    const readOnlyPayload = JSON.parse((await readOnlyRun.completed).summary)
    expect(readOnlyPayload.argv).toEqual(['run', 'stable prompt', '--format', 'json', '--auto'])
    expect(JSON.parse(readOnlyPayload.permission)).toMatchObject({ edit: 'deny', bash: 'deny' })

    const resumed = await adapter.resume('ses_test', task, directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary).argv)
      .toEqual(['run', 'stable prompt', '--format', 'json', '--auto', '--session', 'ses_test'])
    await adapter.stopAll()
    await readOnly.stopAll()
  })

  it('streams Command Code deltas, tags thinking, and never re-emits echoed frames', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-cmd-'))
    directories.push(directory)
    const scriptPath = join(directory, 'command-code-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'console.log(JSON.stringify({ type: "event", event: { type: "thinking_start" } }))',
      'console.log(JSON.stringify({ type: "event", event: { type: "thinking_delta", delta: "checking " } }))',
      'console.log(JSON.stringify({ type: "event", event: { type: "thinking_delta", delta: "the args" } }))',
      'console.log(JSON.stringify({ type: "event", event: { type: "thinking_end", text: "checking the args" } }))',
      'console.log(JSON.stringify({ type: "event", event: { type: "text_delta", delta: JSON.stringify(process.argv.slice(2)) } }))',
      'console.log(JSON.stringify({ type: "event", event: { type: "message_update", content: [{ type: "text", text: JSON.stringify(process.argv.slice(2)) }] } }))',
      'console.log(JSON.stringify({ type: "result", subtype: "success", sessionId: "cmd-session", stopReason: "end_turn", finalText: JSON.stringify(process.argv.slice(2)) }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new CommandCodeAdapter({ executable: filename })
    const events: AgentEvent[] = []

    const run = await adapter.run(task, directory, context, event => events.push(event))
    const result = await run.completed
    // 摘要只由正文增量拼成：result.finalText 与 message_update 都是回显，不能重复计入。
    // prompt 走 stdin（Windows 上 argv 经 cmd.exe 会被拆参数），argv 里只剩 flag。
    expect(JSON.parse(result.summary)).toEqual(['-p', '--output-format', 'json', '--permission-mode', 'accept-edits'])
    expect(events).toContainEqual({ type: 'session', sessionId: 'cmd-session' })
    const stdout = events.filter(event => event.type === 'stdout') as readonly { text: string; stream?: string }[]
    expect(stdout.map(event => event.stream)).toEqual(['reasoning', 'reasoning', undefined])
    // 思考与正文各走一条频道：思考不进摘要（见上面的 summary 断言），正文拼起来才是完整回答。
    expect(stdout.filter(event => event.stream === 'reasoning').map(event => event.text).join('')).toBe('checking the args')
    expect(JSON.parse(stdout.filter(event => event.stream !== 'reasoning').map(event => event.text).join(''))).toEqual([
      '-p', '--output-format', 'json', '--permission-mode', 'accept-edits',
    ])

    const yolo = new CommandCodeAdapter({ executable: filename, permissionMode: 'yolo' })
    const yoloRun = await yolo.run(task, directory, context, () => {})
    expect(JSON.parse((await yoloRun.completed).summary)).toEqual(['-p', '--output-format', 'json', '--yolo'])

    const resumed = await adapter.resume('cmd-session', task, directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      '-p', '--output-format', 'json', '--permission-mode', 'accept-edits', '--resume', 'cmd-session',
    ])
    await adapter.stopAll()
    await yolo.stopAll()
  })

  it('runs kimi in stream-json mode and discovers the session id from the stderr hint', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-kimi-'))
    directories.push(directory)
    const scriptPath = join(directory, 'kimi-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'console.log(JSON.stringify({ role: "assistant", content: "", tool_calls: [{ type: "function", id: "tc_1", function: { name: "Shell", arguments: "{}" } }] }))',
      'console.log(JSON.stringify({ role: "tool", tool_call_id: "tc_1", content: "file1.py" }))',
      'console.log(JSON.stringify({ role: "assistant", content: JSON.stringify(process.argv.slice(2)) }))',
      'console.error("会话已保存，使用 kimi --session kimi-session-9 恢复")',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new KimiAdapter({ executable: filename })
    const events: AgentEvent[] = []

    const run = await adapter.run(task, directory, context, event => events.push(event))
    const result = await run.completed
    expect(JSON.parse(result.summary)).toEqual(['-p', 'stable prompt', '--output-format', 'stream-json'])
    // 只有 assistant 正文进入输出流；tool 回显与空 content 被抑制
    expect(events.filter(event => event.type === 'stdout')).toHaveLength(1)
    expect(events).toContainEqual({ type: 'session', sessionId: 'kimi-session-9' })

    const resumed = await adapter.resume('kimi-session-9', task, directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      '-p', 'stable prompt', '--output-format', 'stream-json', '--session', 'kimi-session-9',
    ])
    await adapter.stopAll()
  })

  it('runs agy in stream-json mode, streams deltas, extracts conversation_id and usage, and supports bypass/resume', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-agy-'))
    directories.push(directory)
    const scriptPath = join(directory, 'agy-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'const argvJson = JSON.stringify(process.argv.slice(2))',
      'console.log(JSON.stringify({ event: "init", conversation_id: "agy-conv-42", init: { cwd: process.cwd() } }))',
      'console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: "agy-conv-42", step_index: 0, state: "DONE", step_type: "user_input" } }))',
      'console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: "agy-conv-42", step_index: 1, state: "ACTIVE", step_type: "agent_response", thinking_delta: "plan " } }))',
      'console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: "agy-conv-42", step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: argvJson } }))',
      'console.log(JSON.stringify({ event: "result", result: { conversation_id: "agy-conv-42", status: "SUCCESS", response: argvJson, usage: { input_tokens: 120, output_tokens: 34, cache_read_tokens: 10 } } }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new AgyAdapter({ executable: filename })
    const events: AgentEvent[] = []

    const run = await adapter.run(
      { ...task, model: 'gemini-4-neon-high', thinkingEffort: 'high' },
      directory,
      context,
      event => events.push(event),
    )
    const result = await run.completed
    expect(run.sessionId).toBe('agy-conv-42')
    expect(events).toContainEqual({ type: 'session', sessionId: 'agy-conv-42' })
    expect(JSON.parse(result.summary)).toEqual([
      '--output-format', 'stream-json', '--mode', 'auto', '--model', 'gemini-4-neon-high', '--effort', 'high', '-p', 'stable prompt',
    ])
    expect(result).toMatchObject({
      exitCode: 0,
      inputTokens: 120,
      outputTokens: 34,
      cacheReadTokens: 10,
      tokenEstimated: false,
    })
    const stdout = events.filter(event => event.type === 'stdout') as readonly { text: string; stream?: string }[]
    expect(stdout.map(event => event.stream)).toEqual(['reasoning', undefined])
    expect(stdout[0]?.text).toBe('plan ')

    const bypass = new AgyAdapter({ executable: filename, permissionMode: 'bypassPermissions' })
    const bypassRun = await bypass.run(task, directory, context, () => {})
    expect(JSON.parse((await bypassRun.completed).summary)).toEqual([
      '--output-format', 'stream-json', '--mode', 'auto', '--dangerously-skip-permissions', '-p', 'stable prompt',
    ])

    const resumed = await adapter.resume('agy-conv-42', task, directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      '--output-format', 'stream-json', '--mode', 'auto', '--resume', 'agy-conv-42', '-p', 'stable prompt',
    ])
    await adapter.stopAll()
    await bypass.stopAll()
  })

  it('separates tool progress from streamed text and retains an agy result after an interim message', async () => {
    const { directory } = executable()
    const file = join(directory, 'steps.mjs')
    const frames = [
      { event: 'step_update', step_update: { step_type: 'user_input', state: 'DONE' } },
      { event: 'step_update', step_update: { step_type: 'tool_call', state: 'ACTIVE', tool_name: 'view_file',
        tool_info: { AbsolutePath: join(directory, 'src', 'Dialog.vue'), contents: 'private data' } } },
      { event: 'step_update', step_update: { step_type: 'replace_file_content', state: 'DONE',
        tool_info: { TargetFile: 'src/Dialog.vue', ReplacementContent: 'private data' } } },
      { event: 'step_update', step_update: { step_type: 'agent_response', step_index: 3, text_delta: '正在验证。' } },
      { event: 'step_update', step_update: { step_type: 'tool_call', state: 'ACTIVE', tool_name: 'run_command',
        tool_info: { CommandLine: 'pnpm test --token=private' } } },
      { event: 'result', result: { status: 'SUCCESS', response: '修改完成。' } },
    ]
    writeFileSync(file, '#!/usr/bin/env node\nfor (const frame of ' + JSON.stringify(frames) + ') console.log(JSON.stringify(frame))\n')
    const adapter = new AgyAdapter({ executable: spawnable(file) })
    const events: AgentEvent[] = []
    const handle = await adapter.run({ ...task, cardId: 'session:live' }, directory, { ...context, streamActivity: true }, e => events.push(e))
    const result = await handle.completed
    expect(events.filter(e => e.type === 'activity').map(e => e.activity)).toEqual([
      { action: 'read', state: 'running', file: 'src/Dialog.vue' },
      { action: 'edit', state: 'done', file: 'src/Dialog.vue' },
      { action: 'test', state: 'running', command: 'pnpm test （已隐藏敏感内容）' },
    ])
    expect(events.map(e => e.type === 'stdout' ? e.text : '').join('')).toBe('正在验证。\n\n修改完成。')
    expect(result.summary).toBe('正在验证。\n\n修改完成。')
    expect(JSON.stringify(events)).not.toContain('private')
    const cardEvents: AgentEvent[] = []
    const cardRun = await adapter.run(task, directory, context, e => cardEvents.push(e))
    await cardRun.completed
    expect(cardEvents.some(event => event.type === 'activity')).toBe(false)
  })

  it('decodes public activity without leaking credentials, tool JSON or unrelated file paths', () => {
    const cwd = tmpdir()
    const parse = (frame: object) => activityFromFrame({ ...frame }, cwd)
    expect(parse({ type: 'item.started', item: { type: 'file_change', changes: [{ path: 'src/page.ts' }] } }))
      .toEqual({ action: 'edit', state: 'running', file: 'src/page.ts' })
    expect(parse({ type: 'item.completed', item: { type: 'command_execution', exit_code: 1, command: 'pnpm build --password=secret' } }))
      .toEqual({ action: 'build', state: 'failed', exitCode: 1, command: 'pnpm build （已隐藏敏感内容）' })
    expect(parse({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '../private' } }] } }))
      .toEqual({ action: 'read', state: 'running' })
    expect(parse({ event: 'step_update', step_update: { step_type: 'user_input' } })).toBeUndefined()
    expect(parse({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'reply' } })).toBeUndefined()
  })

  it('streams command ids, outputs and exit codes in order while keeping terminal text out of the answer', async () => {
    const { directory } = executable()
    const script = join(directory, 'codex-activity.mjs')
    const frames = [
      { type: 'item.completed', item: { type: 'agent_message', text: '正在检查。' } },
      { type: 'item.started', item: { id: 'first', type: 'command_execution', command: "/usr/bin/zsh -lc 'pnpm test'" } },
      { type: 'item.started', item: { id: 'second', type: 'command_execution', command: 'git status --short' } },
      { type: 'item.updated', item: { id: 'second', type: 'command_execution', aggregated_output: ' M readme.md' } },
      { type: 'item.completed', item: { id: 'second', type: 'command_execution', aggregated_output: ' M readme.md', exit_code: 0 } },
      { type: 'item.completed', item: { id: 'first', type: 'command_execution', aggregated_output: '\u001b[31mTest failed\u001b[0m\nline 2', exit_code: 2 } },
      { type: 'item.completed', item: { type: 'agent_message', text: '需要重试。' } },
    ]
    writeFileSync(script, '#!/usr/bin/env node\nfor (const frame of ' + JSON.stringify(frames) + ') console.log(JSON.stringify(frame))\n')
    const adapter = new CodexAdapter({ executable: spawnable(script) })
    const events: AgentEvent[] = []
    const handle = await adapter.run({ ...task, cardId: 'session:commands' }, directory, { ...context, streamActivity: true }, event => events.push(event))
    const result = await handle.completed
    expect(events.filter(e => e.type === 'activity').map(e => e.activity)).toEqual([
      { id: 'first', action: 'test', state: 'running', command: 'pnpm test' },
      { id: 'second', action: 'command', state: 'running', command: 'git status --short' },
      { id: 'second', action: 'command', state: 'running', command: 'git status --short', output: 'M readme.md' },
      { id: 'second', action: 'command', state: 'done', command: 'git status --short', output: 'M readme.md', exitCode: 0 },
      { id: 'first', action: 'test', state: 'failed', command: 'pnpm test', output: 'Test failed\nline 2', exitCode: 2 },
    ])
    expect(result.summary).toBe('正在检查。\n\n需要重试。')
    expect(events.map(e => e.type === 'stdout' ? e.text : '').join('')).toBe(result.summary)
    await adapter.stopAll()
  })

  it('matches concurrent Claude and Pi shell results only to their own call and hides non-shell content', () => {
    const parse = createActivityReader(tmpdir())
    parse({ type: 'assistant', message: { content: [
      { type: 'tool_use', name: 'Bash', id: 'one', input: { command: 'npm run lint' } },
      { type: 'tool_use', name: 'Read', id: 'two', input: { file_path: 'src/one.ts' } },
    ] } })
    parse({ type: 'tool_execution_start', toolCallId: 'three', toolName: 'bash', args: { command: 'pnpm build' } })
    expect(parse({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'two', content: 'private file' },
      { type: 'tool_result', tool_use_id: 'missing', content: 'wrong call' },
      { type: 'tool_result', tool_use_id: 'one', content: 'lint failed', is_error: true },
    ] } })).toEqual([
      { id: 'two', action: 'read', file: 'src/one.ts', state: 'done' },
      { id: 'one', action: 'command', command: 'npm run lint', state: 'failed', output: 'lint failed' },
    ])
    expect(parse({ type: 'tool_execution_end', toolCallId: 'three', result: {
      content: [{ type: 'text', text: 'built' }, { type: 'image', data: 'private file' }], exitCode: 0,
    } })).toEqual([{ id: 'three', action: 'build', state: 'done', command: 'pnpm build', output: 'built', exitCode: 0 }])
  })

  it('bounds and redacts sensitive shell previews before publishing them', () => {
    for (const command of [
      'curl -u alice:private http://localhost', 'cat .env.local', 'printenv ACCESS_TOKEN',
      'echo $OPENAI_API_KEY', 'git clone https://me:private@my.test/site', 'npm run build --password=private',
      'node -p process.env', 'cat ~/.ssh/id_rsa', 'cat ~/.codex/auth.json',
    ]) {
      const row = commandPreview(command, 'private output')
      expect(JSON.stringify(row), command).not.toContain('private')
      expect(row.output, command).toContain('已隐藏')
    }
    for (const output of ['start\nAuthorization: Bearer private\nend', 'PASSWORD=\nprivate', '-----BEGIN PRIVATE KEY-----\nprivate']) {
      expect(commandPreview('node server.js', output).output).toContain('已隐藏')
    }
    const result = commandPreview('pnpm test', 'start\n' + '界'.repeat(5000) + '\nend')
    expect(result).toMatchObject({ command: 'pnpm test', truncated: true })
    expect(result.output).toMatch(/^start\n[\s\S]*\nend$/)
    expect(result.output!.length).toBeLessThanOrEqual(2400)
  })

  it('parses tab-separated agy models output', () => {
    const parsed = parseAgyModels([
      'Fetching available models...',
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
      'gemini-4-neon-high\tDuplicate',
      'invalid-line-without-tab',
    ].join('\n'))
    expect(parsed).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', description: 'gemini-4-neon-high' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', description: 'claude-opus-5-5-high' },
    ])
  })

  it('proxies Harness health, run, resume, events and stop over the loopback bridge', async () => {
    const bridge = await harnessBridge()
    const adapter = new HarnessBridgeAdapter({
      bridgeUrl: bridge.url,
      token: 'bridge-secret',
      registrationId: 'registration-1',
    })
    await adapter.health()
    const events: AgentEvent[] = []
    const run = await adapter.run(task, '/workspace', context, event => events.push(event))
    expect(run.sessionId).toBe('dsh-session')
    expect(await run.completed).toMatchObject({ summary: 'Harness complete', exitCode: 0 })
    const resumed = await adapter.resume('existing-dsh-session', task, '/workspace', context, () => {})
    expect(resumed.sessionId).toBe('existing-dsh-session')
    await resumed.completed
    await adapter.stop('existing-dsh-session')

    expect(events).toContainEqual({ type: 'stdout', text: 'Harness output' })
    expect(bridge.calls).toEqual(['run', 'resume', 'stop'])
  })

  it('terminates a silent execution through the watchdog and flags the suspected cause', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-silent-'))
    directories.push(directory)
    const scriptPath = join(directory, 'silent-fixture.mjs')
    // 只挂住不输出：模拟 CLI 卡在权限询问/交互等待
    writeFileSync(scriptPath, ['#!/usr/bin/env node', 'setInterval(() => {}, 1000)', ''].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    class FastWatchdogAdapter extends PiAdapter {
      constructor() {
        super({ executable: filename })
        this.silenceTimeoutMs = 300
      }
    }
    const adapter = new FastWatchdogAdapter()
    const events: AgentEvent[] = []

    const handle = await adapter.run(task, directory, context, event => events.push(event))
    const result = await handle.completed

    expect(result.exitCode).toBe(1)
    expect(result.summary).toContain('疑似等待人工输入')
    expect(events.some(event => event.type === 'status' && event.status === 'failed')).toBe(true)
  })

  it('injects the review allowlist only inside worktree directories', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-allow-'))
    directories.push(directory)
    const adapter = new CommandCodeAdapter()
    const plain = join(directory, 'plain')
    mkdirSync(plain, { recursive: true })
    adapter.prepare(plain)
    expect(existsSync(join(plain, '.commandcode', 'settings.json'))).toBe(false)

    const worktree = join(directory, '.zephyr', 'worktrees', 'feat-x')
    mkdirSync(worktree, { recursive: true })
    adapter.prepare(worktree)
    const settings = JSON.parse(readFileSync(join(worktree, '.commandcode', 'settings.json'), 'utf8')) as {
      permissions: { allow: string[] }
    }
    expect(settings.permissions.allow).toContain('Shell(git status:*)')
    // 已存在时不覆盖
    writeFileSync(join(worktree, '.commandcode', 'settings.json'), '{"permissions":{"allow":["custom"]}}\n', 'utf8')
    adapter.prepare(worktree)
    expect(readFileSync(join(worktree, '.commandcode', 'settings.json'), 'utf8')).toContain('custom')
  })

  it('builds a cmd-safe Windows command line for .cmd executables', () => {
    // 命令名裸写：开头带引号会被 cmd 当成名为 '"cmdc"' 的不存在程序。
    const plain = toWindowsShellInvocation({
      command: 'cmdc',
      args: ['-p', '--output-format', 'json', '含 & | > ^ 的 prompt'],
    })
    expect(plain.args[0]).toBe('/d')
    expect(plain.args[1]).toBe('/s')
    expect(plain.args[2]).toBe('/c')
    expect(plain.args[3]).toBe('cmdc "-p" "--output-format" "json" "含 & | > ^ 的 prompt"')
    expect(plain.windowsVerbatimArguments).toBe(true)

    // 参数含换行符会绕过 cmd.exe 引号导致命令注入，必须拒绝。
    expect(() => toWindowsShellInvocation({
      command: 'cmdc',
      args: ['-p', 'line1\nwhoami'],
    })).toThrow(/newlines/i)

    // 参数里的双引号双写、% 双写：防止 cmd 提前结束引号段或做变量展开。
    const escaped = toWindowsShellInvocation({ command: 'cmdc', args: ['say "hi" 100%'] })
    expect(escaped.args[3]).toBe('cmdc "say ""hi"" 100%%"')

    // 命令名含空格（自定义路径）时才加引号，并把整条命令再套一层外层引号，
    // 由 cmd /s /c 剥掉外层后解析带引号的命令名。
    const spaced = toWindowsShellInvocation({ command: 'C:\\Program Files\\cli\\cmdc.cmd', args: ['--version'] })
    expect(spaced.args[3]).toBe('""C:\\Program Files\\cli\\cmdc.cmd" "--version""')
  })

  it('picks an executable from where-candidates by PATHEXT priority', () => {
    // npm 全局包在 prefix 目录同时生成三个文件，where 第一个返回无扩展名的 Unix
    // shim（Windows 不可执行，spawn 会 ENOENT）——必须跳过它选 .cmd。
    const nodePrefix = 'C:\\Program Files\\nodejs\\'
    expect(pickWindowsExecutable([`${nodePrefix}cmdc`, `${nodePrefix}cmdc.cmd`, `${nodePrefix}cmdc.ps1`]))
      .toBe(`${nodePrefix}cmdc.cmd`)
    // 原生 exe 优先于 .cmd。
    expect(pickWindowsExecutable(['C:\\tools\\cmdc.cmd', 'C:\\tools\\cmdc.exe']))
      .toBe('C:\\tools\\cmdc.exe')
    // 只有不可执行形态时返回 null，调用方不再拿它去 spawn。
    expect(pickWindowsExecutable([`${nodePrefix}cmdc`, `${nodePrefix}cmdc.ps1`])).toBeNull()
    expect(pickWindowsExecutable([])).toBeNull()
  })

  it('parses npm/pnpm shim files into a direct node invocation', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-shim-'))
    directories.push(directory)
    const scriptPath = join(directory, 'node_modules', 'command-code', 'bin', 'cmdc.js')
    mkdirSync(dirname(scriptPath), { recursive: true })
    writeFileSync(scriptPath, 'console.log("cli")\n')
    // npm 生成的 .cmd shim 末行形态（%dp0% = shim 所在目录）。
    const shim = join(directory, 'cmdc.cmd')
    writeFileSync(shim, [
      '@ECHO off',
      'SETLOCAL',
      'CALL :find_dp0',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\command-code\\bin\\cmdc.js" %*',
      '',
    ].join('\r\n'))

    const parsed = parseNodeShim(shim)
    expect(parsed).not.toBeNull()
    // 同目录没有 node.exe 时回落 PATH 里的 node；脚本路径由 %dp0% 展开为绝对路径
    // （保留 shim 里的反斜杠分隔符，Windows 上才是合法路径）。
    expect(parsed!.node).toBe('node')
    // %dp0% 展开为 shim 所在目录，后缀保留 shim 里的反斜杠形态（Windows 上才是合法路径）。
    expect(parsed!.script.startsWith(directory)).toBe(true)
    expect(parsed!.script.endsWith('cmdc.js')).toBe(true)
    expect(parsed!.script).toContain('node_modules')

    // 不是 node shim（没有 js 入口）时解析为 null，调用方走 cmd 兜底。
    writeFileSync(shim, '@ECHO off\r\nnode --version\r\n')
    expect(parseNodeShim(shim)).toBeNull()
  })

  it('falls back to danger-full-access on Linux when bwrap is unavailable, and keeps workspace-write off Linux', () => {
    const ok = () => ({ status: 0 })
    const denied = () => ({ status: 1 })
    const missing = () => {
      throw new Error('spawn bwrap ENOENT')
    }
    expect(detectCodexSandbox(ok as never, 'linux')).toBe('workspace-write')
    expect(detectCodexSandbox(denied as never, 'linux')).toBe('danger-full-access')
    expect(detectCodexSandbox(missing as never, 'linux')).toBe('danger-full-access')
    expect(detectCodexSandbox(missing as never, 'win32')).toBe('workspace-write')
    expect(detectCodexSandbox(missing as never, 'darwin')).toBe('workspace-write')
  })

  it('runs CodeBuddy (global & cn) with stream-json deltas, env passthrough, and resume', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-codebuddy-'))
    directories.push(directory)
    const scriptPath = join(directory, 'codebuddy-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'import fs from "node:fs"',
      'const stdin = fs.readFileSync(0, "utf8")',
      'console.log(JSON.stringify({ session_id: "cb-sess-1" }))',
      'console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "分析中" } } }))',
      'console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "ENV=" + (process.env.CODEBUDDY_INTERNET_ENVIRONMENT || "default") + " ARGS=" + process.argv.slice(2).join(" ") + " STDIN=" + stdin.trim() } } }))',
      'console.log(JSON.stringify({ type: "result", result: "ignored echo" }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new CodeBuddyAdapter({ type: 'codebuddy-cn', executable: filename, internetEnvironment: 'china' })
    const events: AgentEvent[] = []

    const handle = await adapter.run({ ...task, permissionMode: 'acceptEdits', model: 'hunyuan' }, directory, context, event => events.push(event))
    const result = await handle.completed
    expect(result.exitCode).toBe(0)
    expect(events.some(event => event.type === 'session' && event.sessionId === 'cb-sess-1')).toBe(true)
    expect(events.some(event => event.type === 'stdout' && event.stream === 'reasoning' && event.text === '分析中')).toBe(true)
    expect(result.summary).toContain('ENV=china')
    expect(result.summary).toContain('--permission-mode acceptEdits')
    expect(result.summary).toContain('--model hunyuan')
    expect(result.summary).not.toContain('ignored echo')

    const resumed = await adapter.resume('cb-sess-1', task, directory, context, () => {})
    const resumedResult = await resumed.completed
    expect(resumedResult.summary).toContain('--resume cb-sess-1')
  })

  it('runs Qoder (global & cn) with stream-json deltas, permission mode, and resume', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-qoder-'))
    directories.push(directory)
    const scriptPath = join(directory, 'qoder-fixture.mjs')
    writeFileSync(scriptPath, [
      '#!/usr/bin/env node',
      'import fs from "node:fs"',
      'const stdin = fs.readFileSync(0, "utf8")',
      'console.log(JSON.stringify({ session_id: "qd-sess-9" }))',
      'console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "ARGS=" + process.argv.slice(2).join(" ") + " STDIN=" + stdin.trim() } } }))',
      '',
    ].join('\n'), 'utf8')
    const filename = spawnable(scriptPath)
    const adapter = new QoderAdapter({ type: 'qoder-cn', executable: filename })
    const events: AgentEvent[] = []

    const handle = await adapter.run({ ...task, permissionMode: 'auto', model: 'qwen3-coder' }, directory, context, event => events.push(event))
    const result = await handle.completed
    expect(result.exitCode).toBe(0)
    expect(events.some(event => event.type === 'session' && event.sessionId === 'qd-sess-9')).toBe(true)
    expect(result.summary).toContain('--permission-mode auto')
    expect(result.summary).toContain('--model qwen3-coder')

    const resumed = await adapter.resume('qd-sess-9', task, directory, context, () => {})
    const resumedResult = await resumed.completed
    expect(resumedResult.summary).toContain('--resume qd-sess-9')
  })
})

it.skipIf(process.platform === 'win32')(
  'waits for the targeted child to exit and leaves other sessions alive',
  async () => {
    class Sample extends ProcessAgentAdapter {
      readonly type = 'delayed'
      protected runInvocation() {
        return {
          command: process.execPath,
          args: [
            '-e',
            'process.on("SIGTERM",()=>setTimeout(()=>{require("fs").writeFileSync("exited","ok");process.exit(0)},100));console.log("started");setInterval(()=>{},1000)',
          ],
        }
      }
      protected resumeInvocation() {
        return this.runInvocation()
      }
      protected parseSessionId() {
        return null
      }
    }
    const adapter = new Sample()
    const run = async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'zk-stop-'))
      directories.push(cwd)
      const ready = Promise.withResolvers<void>()
      const child = await adapter.run(task, cwd, context, (e) => {
        if (e.type === 'stdout') ready.resolve()
      })
      await ready.promise
      return { child, file: join(cwd, 'exited') }
    }
    try {
      const [a, b] = await Promise.all([run(), run()])
      await adapter.stop(a.child.sessionId)
      expect(existsSync(a.file)).toBe(true)
      expect(existsSync(b.file)).toBe(false)
      await adapter.stop(b.child.sessionId)
      expect(existsSync(b.file)).toBe(true)
      await Promise.all([a.child.completed, b.child.completed])
    } finally {
      await adapter.stopAll()
    }
  },
)
