import type { BoardMode, Memo, MemoDraft } from '@zephyr-kanban/core'
import { uuid } from '../uuid.ts'
import { request } from './client.ts'

const root = '/api/v1/memos'
const path = (id: string) => root + '/' + encodeURIComponent(id)

async function write(url: string, body: object, method = 'POST') {
  return (await request<{ memo: Memo }>(url, { method, body: JSON.stringify(body) })).memo
}

export const memos = {
  async list() { return (await request<{ memos: Memo[] }>(root)).memos },
  async get(id: string) { return (await request<{ memo: Memo }>(path(id))).memo },
  create(draft: MemoDraft, requestId = uuid()) { return write(root, { draft, requestId }) },
  update({ id, version }: Memo, draft: MemoDraft) { return write(path(id), { draft, version }, 'PUT') },
  archive({ id, version }: Memo, archived: boolean) { return write(path(id) + '/archive', { version, archived }) },
  convert({ id, version }: Memo, mode: BoardMode) { return write(path(id) + '/convert', { version, mode }) },
  analyze({ id, version }: Memo) { return write(path(id) + '/analyze', { version }) },
}

export function fromConversation(projectId: string | null, title: string, body: string, requestId = uuid()) {
  return memos.create({ projectId, title, body, checklist: [], pinned: false }, requestId)
}
