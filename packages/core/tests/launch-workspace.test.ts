import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  createKanbanCore, createLaunchPreview, defaults, launchWorkspace, launchWorkspaces,
  pinLaunchDirectory, projectOverview, removeLaunchPreview,
} from '../src/index.js'

const cleanup: (() => void)[] = []
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose() })

function setup() {
  const dir = mkdtempSync(join(tmpdir(),'zephyr-launch-'))
  const path = join(dir,'main')
  const core = createKanbanCore(join(dir,'test.db'))
  cleanup.push(() => { core.close(); rmSync(dir,{ recursive:true,force:true }) })
  mkdirSync(path)
  const git = (...args:string[]) => execFileSync('git',args,{ cwd:path,stdio:'pipe',encoding:'utf8' }).trim()
  git('init','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@localhost')
  git('config','commit.gpgSign','false')
  const commit = (file:string) => {
    writeFileSync(join(path,file),file)
    git('add','--',file)
    git('commit','-m',file)
  }
  commit('initial')
  const ref = (name:string) => ({ name,oid:git('rev-parse','refs/heads/'+name) })
  const project = core.projects.create({ path,name:'Test' })
  const repo = { ...project,repoId:project.id }
  for (const name of ['one','two']) {
    git('switch','-c',name,'main')
    commit(name)
  }
  git('switch','main')
  const selection = { target:ref('main'), sources:[ref('one'),ref('two')] }
  return { dir, git, core, repo, selection, commit, ref }
}

it('keeps an explicit integration checkout across pool recovery and releases it only after services stop', async () => {
  const { git,core,repo,selection,commit,ref } = setup()
  const refs = git('show-ref')
  const w = await createLaunchPreview(core,repo,selection)
  expect(git('show-ref')).toBe(refs)
  expect(w).toMatchObject({ kind:'preview',branch:null,selection,managed:true,dirty:false })
  const {pool} = core.workflow.collaboration
  pool.recover(repo)
  pool.clean(repo)
  expect(() => pool.clean(repo,w.path)).toThrow('启动器')
  expect(readFileSync(join(w.path,'two'),'utf8')).toBe('two')
  expect((await createLaunchPreview(core,repo,selection)).id).toBe(w.id)
  const summary = await projectOverview(core,new AbortController().signal)
  expect(summary.projects[0]?.repos[0]?.workspaces.find(item => item.workspaceId === w.id)).toMatchObject({
    path:w.path, slot:'preview', previewLabel:w.label, head:w.head,
  })
  const remove = () => removeLaunchPreview(core,repo,w.id,w.head!)
  const stop = pinLaunchDirectory(w.path)
  try { await expect(remove()).rejects.toThrow('停止') } finally { stop() }
  git('worktree','lock',w.path)
  await expect(remove()).rejects.toThrow('版本')
  git('worktree','unlock',w.path)
  commit('moved')
  expect((await launchWorkspace(core,repo,w.id)).stale).toBe(true)
  await expect(createLaunchPreview(core,repo,selection)).rejects.toThrow('已变化')
  const next = await createLaunchPreview(core,repo,{...selection,target:ref('main')})
  expect(next.id).not.toBe(w.id)
  await remove()
  expect(existsSync(w.path)).toBe(false)
  expect(existsSync(next.path)).toBe(true)
  expect(core.repository.getSetting('launch-preview:'+w.id)).toBeNull()
  expect(git('branch','--show-current')).toBe('main')
})

it('never treats a replacement repository or a changed detached checkout as a disposable preview', async () => {
  const { dir,git,core,repo,selection } = setup()
  const w = await createLaunchPreview(core,repo,{target:selection.sources[0]!,sources:[]})
  git('-C',w.path,'switch','--detach','main')
  expect((await launchWorkspace(core,repo,w.id)).blocked).toContain('变化')
  await expect(removeLaunchPreview(core,repo,w.id,w.head!)).rejects.toThrow('版本')
  const external = join(dir,'other')
  git('worktree','add',external,'two')
  const id = (await launchWorkspaces(core,repo)).find(t => t.path === external)!.id
  renameSync(external, external+'-old')
  git('init','-b','unrelated',external)
  await expect(launchWorkspace(core,repo,id)).rejects.toThrow('不属于')
  expect((await launchWorkspaces(core,repo)).some(t => t.path === external)).toBe(false)
  await expect(launchWorkspaces(core,repo,'../outside')).rejects.toThrow('标识')
  await expect(createLaunchPreview(core,{...repo,status:'archived'},selection)).rejects.toThrow('归档')
})

it('keeps normal worktrees separate from pool slots and refuses to launch a conflicted primary directory', async () => {
  const { dir,git,core,repo } = setup()
  const pool = core.workflow.collaboration.pool
  pool.warm(repo,{ ...defaults,poolSize:1 })
  const external = join(dir,'manual')
  git('worktree','add',external,'two')
  const targets = await launchWorkspaces(core,repo)
  expect(targets.find(w => w.path === external)).toMatchObject({ kind:'worktree',branch:'two' })
  expect(targets.find(w => w.path.includes('.zephyr'))?.blocked).toContain('回收')
  git('switch','one')
  writeFileSync(join(repo.path,'initial'),'first')
  git('commit','-am','first')
  git('switch','main')
  writeFileSync(join(repo.path,'initial'),'second')
  git('commit','-am','second')
  expect(() => git('merge','one')).toThrow()
  expect((await launchWorkspace(core,repo)).blocked).toContain('冲突')
})
