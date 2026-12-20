import type { KanbanCore } from '../src/index.js'

/** Exercise the real hand-off between a manual test run and the existing merge scenarios. */
export async function recordTestTrial(workflow: KanbanCore['workflow'], id: string) {
  const plan = await workflow.deliveryPlan(id)
  if (!plan?.trial) throw new Error('Expected a trial for this acceptance card: ' + JSON.stringify(plan))
  workflow.recordTrial(id, { version:plan.trial.version, method:'external', note:'Test fixture inspected in a separate checkout' })
}
