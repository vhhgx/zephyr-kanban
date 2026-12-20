import { expect, it } from 'vitest'
import type { AcceptanceTrial, LaunchWorkspace, LaunchStatus } from '../src/index.js'
import { matchesTrial, runningTrial } from '../src/contracts/trial.js'

const trial: AcceptanceTrial = {
  version:'test', mode:'branch', policy:'launcher', branch:'feature', head:'source-tip',
  target:'main', targetOid:'target-tip', checks:['Open document'],
}
const source = { name:'feature', oid:'source-tip' }
const target = { name:'main', oid:'target-tip' }
const workspace: LaunchWorkspace = {
  kind:'preview', managed:true, path:'/preview', label:'Preview', id:'tree-1',
  branch:null, head:'source-tip', selection:{target:source,sources:[]},
}

it('requires a clean pinned preview of the right branch or an exact integration selection', () => {
  expect(matchesTrial(trial,workspace)).toBe(true)
  const joint = { ...workspace, head:'joint', selection:{ target, sources:[{name:'second',oid:'b'},source] } }
  expect(matchesTrial(trial,joint)).toBe(true)
  expect(matchesTrial({ ...trial,targetOid:'updated' },joint)).toBe(false)
  expect(matchesTrial({ ...trial,head:'updated' },joint)).toBe(false)
  expect(matchesTrial({ ...trial,branch:'another' },joint)).toBe(false)
  expect(matchesTrial({ ...trial,head:null },joint)).toBe(false)
  expect(matchesTrial(trial)).toBe(false)
  for (const stale of [{ dirty:true },{ stale:true },{ blocked:'changed' },{ managed:false }]) {
    expect(matchesTrial(trial,{ ...joint,...stale })).toBe(false)
    expect(matchesTrial(trial,{ ...workspace,...stale })).toBe(false)
  }
  expect(matchesTrial(trial,{ ...workspace,head:'different' })).toBe(false)
  expect(matchesTrial(trial,{ ...workspace,kind:'worktree',branch:source.name })).toBe(true)
})

it('accepts local edits only from the same directory, workspace type and file state', () => {
  for (const mode of ['direct','worktree'] as const) {
    const local = { ...trial,mode,path:'/wip',fingerprint:'edited' }
    const live: LaunchWorkspace = { id:'wip',kind:mode === 'direct' ? 'primary' : 'worktree',path:local.path,
      label:'WIP',head:source.oid,branch:source.name,fingerprint:local.fingerprint,dirty:true }
    expect(matchesTrial(local,live)).toBe(true)
    expect(matchesTrial(local,workspace)).toBe(false)
    for (const wrong of [{ path:'/other' },{ head:'old' },{ branch:'old' },{ fingerprint:'old' }])
      expect(matchesTrial(local,{ ...live,...wrong })).toBe(false)
  }
})

it('excludes installers, builds, failures and stale processes from active trials', () => {
  const live: LaunchStatus = { projectId:'p',repoId:'r',workspace,serviceId:'web',name:'App',phase:'running',
    startedAt:100,endedAt:null,exitCode:null,pid:1,port:null,url:null }
  expect(runningTrial(live)).toBe(true)
  expect(runningTrial({ ...live,serviceId:'@install' })).toBe(false)
  expect(runningTrial({ ...live,buildOnly:true })).toBe(false)
  expect(runningTrial({ ...live,phase:'failed' })).toBe(false)
  expect(runningTrial({ ...live,endedAt:101 })).toBe(false)
})
