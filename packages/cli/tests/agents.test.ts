import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentContext, AgentEvent, AgentTask } from '@zephyr-kanban/core'
import { ClaudeCodeAdapter } from '../src/agents/claude-adapter.js'
import { CodexAdapter } from '../src/agents/codex-adapter.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function executable(): { directory: string; filename: string } {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-agent-'))
  directories.push(directory)
  const filename = join(directory, 'agent-fixture.mjs')
  writeFileSync(filename, [
    '#!/usr/bin/env node',
    "console.log(JSON.stringify({ session_id: 'remote-session', result: JSON.stringify(process.argv.slice(2)) }))",
    '',
  ].join('\n'), 'utf8')
  chmodSync(filename, 0o755)
  return { directory, filename }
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
    const adapter = new CodexAdapter({ executable: fixture.filename, sandbox: 'workspace-write' })
    const events: AgentEvent[] = []

    const run = await adapter.run(task, fixture.directory, context, event => events.push(event))
    const runResult = await run.completed
    expect(JSON.parse(runResult.summary)).toEqual(['exec', '--json', '--sandbox', 'workspace-write', 'stable prompt'])
    expect(run.sessionId).toBe('remote-session')
    expect(runResult).toMatchObject({ exitCode: 0, tokenEstimated: true })
    expect(events).toContainEqual({ type: 'session', sessionId: 'remote-session' })

    const resumed = await adapter.resume('existing-session', task, fixture.directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      'exec', 'resume', '--json', '--sandbox', 'workspace-write', 'existing-session', 'stable prompt',
    ])
    await adapter.stop()
  })

  it('passes Claude permission mode to both fresh and resumed sessions', async () => {
    const fixture = executable()
    const adapter = new ClaudeCodeAdapter({ executable: fixture.filename, permissionMode: 'acceptEdits' })

    const run = await adapter.run(task, fixture.directory, context, () => {})
    expect(JSON.parse((await run.completed).summary)).toEqual([
      '-p', 'stable prompt', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
    ])

    const resumed = await adapter.resume('claude-session', task, fixture.directory, context, () => {})
    expect(JSON.parse((await resumed.completed).summary)).toEqual([
      '-p', 'stable prompt', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
      '--resume', 'claude-session',
    ])
    await adapter.stop()
  })
})
