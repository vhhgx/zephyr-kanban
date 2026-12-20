import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { latestWorkspaceFile } from '../src/application/git/session-changes.js'

it('detects recent workspace edits without reporting pre-existing files or internal paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-changes-'))
  try {
    execFileSync('git', ['init', '-q', root])
    mkdirSync(join(root, '.zephyr'))
    const start = Date.now() - 60_000
    const touch = (name: string, time: number) => {
      const path = join(root, name)
      writeFileSync(path, 'data')
      utimesSync(path, new Date(time), new Date(time))
    }
    const signal = new AbortController().signal
    touch('existing.vue', start - 10000)
    touch('.env', start + 30000)
    touch('.zephyr/operations.md', start + 30000)
    expect(await latestWorkspaceFile(root, start, signal)).toBeUndefined()
    touch('first.vue', start + 10000)
    touch('设置 面板.vue', start + 20000)
    expect(await latestWorkspaceFile(root, start, signal)).toBe('设置 面板.vue')
    expect(await latestWorkspaceFile(root, Date.now(), signal)).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
