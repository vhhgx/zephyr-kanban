import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { ExecutionOutputService } from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function outputDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-output-'))
  directories.push(directory)
  return join(directory, 'outputs')
}

describe('ExecutionOutputService', () => {
  it('appends and reads stdout in chunks, keeping only the tail when oversized', () => {
    const service = new ExecutionOutputService(outputDirectory())
    service.append('exec-1', { type: 'session', sessionId: 's-1' })
    service.append('exec-1', { type: 'stdout', text: 'hello ' })
    service.append('exec-1', { type: 'stderr', text: 'world' })

    // session 事件没有输出内容，不落盘
    expect(service.read('exec-1')).toBe('hello world')
    expect(service.exists('exec-1')).toBe(true)

    const huge = 'x'.repeat(300 * 1024)
    service.append('exec-2', { type: 'stdout', text: huge })
    expect(service.read('exec-2').length).toBe(256 * 1024)
  })

  it('refuses ids that are not a single safe path segment', () => {
    const directory = outputDirectory()
    const service = new ExecutionOutputService(directory)
    const outside = join(directory, '..', 'outside.log')
    writeFileSync(outside, 'LEAKED CONTENT')
    expect(existsSync(outside)).toBe(true)

    // 执行 id 来自路由参数，直接拼进文件名会让 `../outside` 逃出 outputs 目录
    for (const id of ['../outside', '..%2foutside', 'a/b', '', '.', 'id.with.dots', 'a'.repeat(129)]) {
      expect(service.read(id)).toBe('')
      expect(service.exists(id)).toBe(false)
    }
    expect(readFileSync(outside, 'utf8')).toBe('LEAKED CONTENT')

    service.append('../outside', { type: 'stdout', text: 'should not be written' })
    expect(readFileSync(outside, 'utf8')).toBe('LEAKED CONTENT')
  })
})
