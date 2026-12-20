import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKanbanCore } from '@zephyr-kanban/core'
import { expect, it } from 'vitest'
import { createServer } from '../src/server/create-server.js'

it('includes pending subtasks, separates options from multiline questions and rejects stale answers', async () => {
  const path = mkdtempSync(join(tmpdir(), 'zephyr-answers-'))
  const databaseFile = join(path, 'test.db')
  const core = createKanbanCore(databaseFile)
  const projectId = core.projects.create({ name: 'Questions', path }).id
  const feature = core.cards.create({ type: 'feature', title: 'Feature', projectId })
  const card = core.cards.create({ type: 'task', title: 'Task', projectId, parentCardId: feature.id })
  const store = core.workflow.collaboration.store
  const question = '需要确认范围。\n要继续吗？'
  const options = ['继续', '暂缓']
  const note = [question, ...options].join('\n')
  const since = Date.now()
  store.record(card.id, 'QUESTION', { question: '上一轮', options: [] })
  store.record(card.id, 'QUESTION', { question, options })
  store.put(card.id, { phase: 'awaiting_answer', since, question: note, note })
  const pending = core.cards.create({ type: 'task', title: 'Plan', projectId, parentCardId: feature.id })
  const step = { key: 'solo', role: 'backend' as const, adapter: 'demo', instruction: '修复配置', scope: ['config.ts'], dependsOn: [] }
  store.put(pending.id, {
    phase: 'awaiting_approval', since, note: '敏感路径', branch: 'fix/plan',
    plan: { mode: 'Solo', steps: [step], base: 'main', risks: ['敏感路径'], contract: {} },
  })
  core.close()

  const server = await createServer({ databaseFile })
  try {
    const board = async () => (await server.inject('/api/v1/board')).json()
    const detail = async () => (await server.inject('/api/v1/cards/' + card.id)).json().collaborationState
    const snapshot = await board()
    expect(snapshot.cards.map((c: { id: string }) => c.id)).not.toContain(card.id)
    expect(snapshot.pendingAnswers).toMatchObject([{ id: card.id, phase: 'awaiting_answer' }])
    expect(snapshot.pendingPlans).toMatchObject([{ id: pending.id, phase: 'awaiting_approval', phaseNote: '敏感路径' }])
    const { notifications } = (await server.inject('/api/v1/notifications')).json()
    expect(notifications.find((item: { kind: string }) => item.kind === 'plan')).toMatchObject({ card: { id: pending.id } })
    const detailPlan = (await server.inject('/api/v1/cards/' + pending.id)).json().pendingPlan
    expect(detailPlan).toEqual({ since, mode: 'Solo', steps: [step], branch: 'fix/plan', workspace: '工作树' })
    expect((await server.inject('/api/v1/cards/' + card.id)).json()).not.toHaveProperty('pendingPlan')
    const stale = await server.inject({
      method: 'POST', url: '/api/v1/collaboration/approve',
      payload: { ids: [pending.id], expectedPlans: { [pending.id]: since - 1 } },
    })
    expect(stale.statusCode).toBe(409)
    expect((await board()).pendingPlans).toHaveLength(1)
    expect(await detail()).toMatchObject({ question, options, since })
    const action = (name: string, expectedSince: number, text: string) =>
      server.inject({ method: 'POST', url: '/api/v1/collaboration/' + name, payload: { ids: [card.id], text, expectedSince } })
    expect((await action('answer', since - 1, '继续')).statusCode).toBe(409)
    expect((await action('answer', since, '  ')).statusCode).toBe(400)
    expect((await detail()).phase).toBe('awaiting_answer')
    expect((await action('answer', since, '继续\n保留历史记录')).statusCode).toBe(200)
    expect((await board()).pendingAnswers).toEqual([])
    expect(await detail()).not.toHaveProperty('options')
    const { artifacts } = (await server.inject('/api/v1/cards/' + card.id + '/artifacts')).json()
    expect(artifacts).toContainEqual(expect.objectContaining({ kind: 'answer', payload: { question: note, answer: '继续\n保留历史记录' } }))
  } finally {
    await server.close()
    rmSync(path, { recursive: true, force: true })
  }
})
