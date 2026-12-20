import type { KanbanDatabase } from '../storage/database.js'
import type { OrchestrationOutcome } from './workflow-engine.js'
import type { RunPlan } from '../domain/execution.js'
import { DomainError, invariant } from '../domain/errors.js'

type Status = 'running' | 'cancelled' | 'failed' | 'completed'
interface Row {
  id: string
  card_id: string
  trigger_id: string | null
  fingerprint: string
  status: Status
  outcome: string | null
  plan: string | null
  started_at: number
  ended_at: number | null
  error: string | null
}
interface Active {
  cardId: string
  controller: AbortController
  triggerId: string | null
  done: Promise<OrchestrationOutcome>
}

export class RunRegistry {
  private readonly active = new Map<string, Active>()
  constructor(
    private db: KanbanDatabase,
    private now: () => number,
    private id: () => string,
  ) {}

  get busy() { return this.active.size > 0 }

  current(cardId: string) {
    return [...this.active].find(([, run]) => run.cardId === cardId)?.[0]
  }

  signal(id: string): AbortSignal | undefined {
    return this.active.get(id)?.controller.signal
  }
  cancel(id: string) {
    const run = this.active.get(id)
    run?.controller.abort(new DomainError('conflict', '编排已取消'))
    return run
  }

  get(id: string) {
    return this.db.prepare('SELECT * FROM collaboration_runs WHERE id=?').get(id) as Row | undefined
  }

  elapsed(cardId: string, since: number) {
    return Number(
      this.db
        .prepare(
          'SELECT coalesce(sum(max(0,coalesce(ended_at,?)-started_at)),0) FROM collaboration_runs WHERE card_id=? AND started_at>=?',
        )
        .pluck()
        .get(this.now(), cardId, since),
    )
  }

  plan(id: string, plan: RunPlan) {
    this.db.prepare('UPDATE collaboration_runs SET plan=? WHERE id=?').run(JSON.stringify(plan), id)
  }

  recover() {
    const rows = this.db.prepare('SELECT * FROM collaboration_runs WHERE ended_at IS NULL').all() as Row[]
    this.db
      .prepare("UPDATE collaboration_runs SET status='failed',error='服务重启',ended_at=? WHERE ended_at IS NULL")
      .run(this.now())
    return rows
  }

  start(
    cardId: string,
    requestId: string | null,
    fingerprint: string,
    triggerId: string | null,
    minutes: number,
    work: (id: string, signal: AbortSignal) => Promise<OrchestrationOutcome>,
    onTimeout: (id: string) => Promise<unknown>,
  ) {
    if (requestId !== null) {
      invariant(requestId.trim() && requestId.length <= 200, 'validation', '请求 ID 无效')
      const prior = this.db
        .prepare('SELECT * FROM collaboration_runs WHERE card_id=? AND request_id=?')
        .get(cardId, requestId) as Row | undefined
      if (prior) {
        invariant(prior.fingerprint === fingerprint, 'conflict', '请求 ID 已用于其他参数')
        const existing = this.active.get(prior.id)
        const done =
          existing?.done ??
          (prior.outcome
            ? Promise.resolve(JSON.parse(prior.outcome) as OrchestrationOutcome)
            : Promise.reject(new DomainError('conflict', prior.error ?? '编排已终止')))
        void done.catch(() => {})
        return { groupId: prior.id, done }
      }
    }
    const groupId = this.id()
    const inserted = this.db
      .prepare(
        `INSERT OR IGNORE INTO collaboration_runs
      (id,card_id,request_id,fingerprint,trigger_id,status,started_at) VALUES (?,?,?,?,?,'running',?)`,
      )
      .run(groupId, cardId, requestId, fingerprint, triggerId, this.now())
    invariant(inserted.changes === 1, 'conflict', '该卡已有编排在执行', { cardId })
    const controller = new AbortController()
    const timer = setTimeout(
      () => {
        controller.abort(new Error('编排总时长超限'))
        void onTimeout(groupId).catch(() => {})
      },
      Math.min(2_147_483_647, minutes * 60_000),
    )
    timer.unref()
    const finish = this.db.prepare('UPDATE collaboration_runs SET status=?,outcome=?,error=?,ended_at=? WHERE id=?')
    const done = Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted()
        return work(groupId, controller.signal)
      })
      .then((result) => {
        controller.signal.throwIfAborted()
        this.plan(groupId, result.plan)
        finish.run(
          result.workers.some((item) => item.status !== 'succeeded') ? 'failed' : 'completed',
          JSON.stringify(result),
          null,
          this.now(),
          groupId,
        )
        return result
      })
      .catch((error: unknown) => {
        finish.run(
          controller.signal.aborted ? 'cancelled' : 'failed',
          null,
          error instanceof Error ? error.message : String(error),
          this.now(),
          groupId,
        )
        throw error
      })
      .finally(() => {
        clearTimeout(timer)
        this.active.delete(groupId)
      })
    this.active.set(groupId, { cardId, controller, triggerId, done })
    return { groupId, done }
  }
}
