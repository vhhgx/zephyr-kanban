import { expect, it } from 'vitest'
import { commitGraph } from '../src/components/git/gitGraph.ts'

function commit(oid: string, ...parents: string[]) {
  return { oid, parents, subject: '', author: '', date: 0 }
}

it('keeps both parents visible until branches meet at their common base', () => {
  const { lines } = commitGraph([
    commit('merge', 'left', 'right'), commit('left', 'base'), commit('right', 'base'), commit('base'),
  ])
  expect(lines.map(r => r.lane)).toEqual([0, 0, 1, 0])
  expect(lines[0]?.edges).toEqual([{ from: 0, to: 0 }, { from: 0, to: 1 }])
  expect(lines[2]?.edges).toContainEqual({ from: 1, to: 0 })
  expect(lines[3]?.edges).toEqual([])
})

it('does not draw a link across missing commits or unrelated search results', () => {
  const { lines } = commitGraph([commit('new', 'missing'), commit('older')])
  expect(lines.every(r => !r.incoming && !r.edges.length)).toBe(true)
})
