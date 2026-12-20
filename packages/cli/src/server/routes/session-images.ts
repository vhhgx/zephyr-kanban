import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { attachmentsDirectoryFor, DomainError, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

type ImageUpload = { filename?: unknown; mimeType?: unknown; dataBase64?: unknown }
const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'],
])
const maxBytes = 10 * 1024 * 1024

function extension(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return '.png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return '.jpg'
  if (/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return '.gif'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return '.webp'
  return undefined
}

export function decodeImageUpload(body: ImageUpload | undefined) {
  if (typeof body?.dataBase64 !== 'string' || typeof body.mimeType !== 'string') {
    throw new DomainError('validation', '请选择 PNG、JPEG、WebP 或 GIF 图片')
  }
  const cleaned = body.dataBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
  const buffer = Buffer.from(cleaned, 'base64')
  if (buffer.length > maxBytes) throw new DomainError('validation', '单张图片不能超过 10 MB')
  const ext = extension(buffer)
  const mimeType = body.mimeType.trim().toLowerCase()
  if (!ext || imageTypes.get(ext) !== mimeType) throw new DomainError('validation', '图片格式不正确，请使用 PNG、JPEG、WebP 或 GIF 图片')
  const rawName = typeof body.filename === 'string' ? body.filename.trim().slice(0, 255) : ''
  return { buffer, ext, rawName, mimeType }
}

function checkImage(dir: string, filename: string): string {
  if (!/^[\w-]+\.(png|jpe?g|gif|webp)$/.test(filename)) throw new DomainError('validation', '图片文件名无效')
  const file = join(dir, filename)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size > maxBytes || stat.size === 0) {
    throw new DomainError('not_found', '这张图片已不可用，请重新添加')
  }
  return file
}

/** Global images belong to the board database and a single session, never a guessed project. */
export function registerSessionImages(server: FastifyInstance, core: KanbanCore, databaseFile: string) {
  let root = databaseFile === ':memory:' ? undefined : resolve(databaseFile) + '.session-images'
  if (!root) server.addHook('onClose', async () => { if (root) rmSync(root, { recursive: true, force: true }) })

  function directory(id: string, create = false): string {
    if (!/^[\w-]+$/.test(id) || !core.repository.getRequirementSession(id)) {
      throw new DomainError('not_found', '找不到对话')
    }
    if (!root && create) root = mkdtempSync(join(tmpdir(), 'zephyr-session-images-'))
    if (!root) throw new DomainError('not_found', '找不到图片')
    const dir = join(root, id)
    for (const path of [root, dir]) {
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (stat && !stat.isDirectory()) throw new DomainError('validation', '会话图片目录无效')
      if (!stat && create) mkdirSync(path, { mode: 0o700 })
    }
    return dir
  }

  server.post<{ Params: { id: string }; Body: ImageUpload }>(
    '/api/v1/requirement-sessions/:id/attachments', async (request, reply) => {
      const { buffer, ext, rawName } = decodeImageUpload(request.body)
      const filename = randomUUID() + ext
      writeFileSync(join(directory(request.params.id, true), filename), buffer, { mode: 0o600, flag: 'wx' })
      return reply.status(201).send({ attachment: { filename, originalName: rawName || filename } })
    },
  )

  server.get<{ Params: { id: string; filename: string } }>(
    '/api/v1/requirement-sessions/:id/attachments/:filename', async (request, reply) => {
      const { id, filename } = request.params
      const file = checkImage(directory(id), filename)
      return reply.type(imageTypes.get(extname(filename))!)
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .send(readFileSync(file))
    },
  )

  return {
    clear(id: string) {
      if (root) rmSync(directory(id), { recursive: true, force: true })
    },
    resolve(id: string, projectId: string | null | undefined, images: unknown) {
      if (!Array.isArray(images) || images.length > 4) throw new DomainError('validation', '每条消息最多附加 4 张图片')
      if (!images.length) return []
      const scope = projectId === undefined ? core.requirementSessions.get(id).session.projectId : projectId
      const project = scope === null ? null : core.repository.getProject(scope)
      if (scope !== null && !project) throw new DomainError('not_found', '找不到对话项目')
      const dir = project ? attachmentsDirectoryFor(project.path) : directory(id)
      return images.map(item => {
        if (typeof item?.filename !== 'string') throw new DomainError('validation', '请重新选择图片')
        const filename: string = item.filename
        const originalName = (typeof item.originalName === 'string' && item.originalName.trim().slice(0, 255)) || filename
        return { projectId: scope, filename, originalName, path: checkImage(dir, filename) }
      })
    },
  }
}
