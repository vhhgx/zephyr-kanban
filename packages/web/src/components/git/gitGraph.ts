import type { GitCommit } from '@zephyr-kanban/core'

/** Keep a lane reserved until its parent appears. Never infer edges between filtered commits. */
export function commitGraph(commits: GitCommit[]) {
  const visible = new Set(commits.map(c => c.oid))
  const lanes: (string | null)[] = []
  function reserve(oid: string) {
    const known = lanes.indexOf(oid)
    if (known >= 0) return known
    const free = lanes.indexOf(null)
    const lane = free < 0 ? lanes.length : free
    lanes[lane] = oid
    return lane
  }
  const lines = commits.map(commit => {
    const incoming = lanes.indexOf(commit.oid)
    const lane = reserve(commit.oid)
    const edges: { from: number; to: number }[] = []
    lanes.forEach((oid, index) => {
      if (oid && index !== lane) edges.push({ from: index, to: index })
    })
    lanes[lane] = null
    for (const parent of commit.parents ?? []) {
      if (!visible.has(parent)) continue
      if (!lanes.includes(parent) && !edges.some(e => e.from === lane)) lanes[lane] = parent
      edges.push({ from: lane, to: reserve(parent) })
    }
    return { commit, lane, incoming: incoming >= 0, edges }
  })
  return { lines, width: Math.max(60, Math.min(120, lanes.length * 18 + 22)), lanes: lanes.length }
}
