import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentAdapter, AgentTask } from '@zephyr-kanban/core'
import { createServer } from '../src/server/create-server.js'

const png = {
  filename: '对比 截图.png',
  mimeType: 'image/png',
  dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
const root = '/api/v1/requirement-sessions'
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanups.splice(0)) await close() })

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'zephyr-chat-'))
  const databaseFile = join(dir, 'board.db')
  const calls: { task: AgentTask; prompt: string; resume: boolean }[] = []
  const adapter: AgentAdapter = {
    type: 'test', silentModes: { review: 'read-only', write: 'workspace-write' },
    async run(task, cwd, context) {
      calls.push({ task, prompt: context.prompt, resume: false })
      return { sessionId: 'real', completed: Promise.resolve({ summary: 'ok', exitCode: 0, inputTokens: 0, outputTokens: 0, tokenEstimated: true }) }
    },
    async resume(id, task, cwd, context, event) {
      const result = await this.run(task, cwd, context, event)
      calls.at(-1)!.resume = true
      return result
    },
    async stop() {},
  }
  const open = () => createServer({ databaseFile, adapters: [adapter], defaultAdapter: 'test' })
  let server = await open()
  cleanups.push(async () => {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const post = (url: string, payload: object) => server.inject({ method: 'POST', url, payload })
  return {
    calls, dir, post,
    create: async () => root + '/' + (await post(root, { projectId: null })).json().session.id,
    get: (url: string) => server.inject({ url }),
    remove: (url: string) => server.inject({ method: 'DELETE', url }),
    reopen: async () => { await server.close(); server = await open() },
  }
}

it('keeps global images with the session, passes only this turn’s files and recovers thumbnails after restart', async () => {
  const { calls, create, post, get, reopen, remove } = await setup()
  const url = await create()
  const attachment = (await post(url + '/attachments', png)).json().attachment
  const imageUrl = url + '/attachments/' + attachment.filename
  const response = await post(url + '/run', { content: '', projectId: null, images: [attachment] })
  expect(response.statusCode).toBe(202)
  expect(response.json().session.projectId).toBeNull()
  expect(response.json().userMessage.images).toEqual([{ ...attachment, projectId: null }])
  expect(response.json().session.title).not.toContain('session-images')
  const file = calls[0]!.task.imagePaths![0]!
  expect(readFileSync(file).toString('base64')).toBe(png.dataBase64)
  expect(calls[0]!.task.permissionMode).toBe('read-only')
  expect(calls[0]!.prompt).toContain(file)
  const followup = await post(url + '/run', { content: '继续', images: [] })
  expect(followup.statusCode).toBe(202)
  expect(calls[1]?.resume).toBe(true)
  expect(calls[1]?.task.imagePaths).toEqual([])
  expect(calls[1]?.prompt).not.toContain(file)
  await reopen()
  expect((await get(url)).json().messages[0]).toEqual(response.json().userMessage)
  const image = await get(imageUrl)
  expect(image.headers['content-type']).toContain('image/png')
  expect(image.rawPayload.toString('base64')).toBe(png.dataBase64)
  expect((await remove(url)).statusCode).toBe(200)
  expect(existsSync(file)).toBe(false)
  expect((await get(imageUrl)).statusCode).toBe(404)
})

it('rejects invalid formats, cross-session access, path injection and more than four images before invoking the adapter', async () => {
  const { create, post, get, calls } = await setup()
  const url = await create()
  const other = await create()
  for (const payload of [{ ...png, mimeType: 'image/gif' }, { ...png, dataBase64: 'SGVsbG8=' }, { ...png, dataBase64: '' }]) {
    expect((await post(url + '/attachments', payload)).statusCode).toBe(400)
  }
  const image = (await post(url + '/attachments', png)).json().attachment
  expect((await get(other + '/attachments/' + image.filename)).statusCode).toBe(404)
  expect((await post(other + '/run', { content: 'hi', images: [image] })).statusCode).toBe(404)
  for (const images of [[{ filename: '../private.png' }], [{ path: '/private.png' }], [null], Array(5).fill(image), 'wrong']) {
    expect((await post(url + '/run', { content: 'hi', images })).statusCode).toBe(400)
  }
  expect(calls).toHaveLength(0)
  expect((await get(url)).json().messages).toEqual([])
})

it('maintains project attachment ownership across a scope switch, and never deletes project files', async () => {
  const { dir, post, calls, create, remove, get } = await setup()
  const path = join(dir, 'project')
  mkdirSync(path)
  const projectId = (await post('/api/v1/projects', { name: 'Test', path })).json().project.id
  const scope = '/api/v1/projects/' + projectId + '/attachments'
  const url = await create()
  const { filename, originalName } = (await post(scope, png)).json().attachment
  const sent = await post(url + '/run', { projectId, content: '看图', images: [{ filename, originalName }] })
  expect(sent.statusCode).toBe(202)
  expect(calls[0]!.task.imagePaths).toEqual([join(path, '.zephyr', 'attachments', filename)])
  const global = (await post(url + '/attachments', png)).json().attachment
  expect((await post(url + '/run', { projectId: null, content: '再看', images: [global] })).statusCode).toBe(202)
  expect(calls[1]!.resume).toBe(false)
  const history = (await get(url)).json().messages.filter((m: { role: string }) => m.role === 'user')
  expect(history[0].images[0].projectId).toBe(projectId)
  expect(history[1].images[0].projectId).toBeNull()
  await remove(url)
  expect((await get(scope + '/' + filename)).statusCode).toBe(200)
  expect(existsSync(calls[1]!.task.imagePaths![0]!)).toBe(false)
})
