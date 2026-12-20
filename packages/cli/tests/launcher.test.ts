import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as tcp } from 'node:net'
import { execFileSync } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import type { LaunchService, LaunchStatus } from '@zephyr-kanban/core'
import { createServer } from '../src/server/create-server.js'
import { detectsVite, launchArgs, launchConfig } from '../src/server/launcher/config.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop() })

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'zk-start-'))
  const server = await createServer({ databaseFile: join(dir, 'test.db') })
  cleanup.push(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }) })
  const project = async (name: string) => {
    const path = join(dir, name)
    mkdirSync(path)
    const created = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { path, name } })
    const id = created.json().project.id
    const url = '/api/v1/launcher/' + id
    const action = async (action: string, serviceId?: string) => {
      const res = await server.inject({ method: 'POST', url: url + '/actions', payload: { action, serviceId } })
      expect(res.statusCode, res.body).toBe(200)
      return res.json().services as LaunchStatus[]
    }
    const output = async (sid: string, query = '') => (await server.inject(url + '/output?serviceId=' + sid + query)).json()
    const save = (services: Partial<LaunchService>[]) => server.inject({ method: 'PUT', url, payload: { services } })
    return { action, path, url, output, save }
  }
  return { project, server, dir }
}
const entry = { name: 'Web', id: 'main', command: 'node app.cjs', directory: '.', portMode: 'vite', port: null } as const

async function gitProject() {
  const { server, project, dir } = await setup()
  const app = await project('Workspaces')
  const { path, url } = app
  const git = (...args:string[]) => execFileSync('git', args, { cwd:path, encoding:'utf8', stdio:'pipe' }).trim()
  git('init','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@localhost')
  git('config','commit.gpgSign','false')
  function branch(name:string) { return { name, oid:git('rev-parse','refs/heads/' + name) } }
  function commit(file:string, contents:string) {
    writeFileSync(join(path, file), contents)
    git('add','--',file)
    git('commit','-m',file)
  }
  commit('app.cjs',[
    "const fs = require('node:fs')",
    "console.log('app directory',process.cwd(),'features', ['a','b','scratch'].filter(f=>fs.existsSync(f)).join(','))",
    "setInterval(()=>{},3000)",
  ].join('\n'))
  const target = branch('main')
  for (const name of ['a','b','c']) {
    git('switch','-c',name,'main')
    commit(name === 'c' ? 'b' : name,name)
  }
  git('switch','main')
  const sources = [branch('a'),branch('b')]
  const post = (endpoint:string,payload:unknown) => server.inject({method:'POST',url:url + endpoint,payload:payload as object})
  const prepare = () => post('/previews',{ target, sources })
  return { ...app, server, git, dir, post, prepare, sources, target, branch, commit }
}

it('previews two features together without moving refs, runs primary and preview independently and prevents live cleanup', async () => {
  const a = await gitProject()
  await a.save([entry])
  writeFileSync(join(a.path,'scratch'),'local only')
  const refs = a.git('show-ref')
  const result = await a.prepare()
  expect(result.statusCode,result.body).toBe(200)
  const { workspace } = result.json()
  expect(workspace).toMatchObject({ kind:'preview', branch:null, managed:true, selection:{ target:a.target, sources:a.sources } })
  expect((await a.prepare()).json().workspace.id).toBe(workspace.id)
  expect(a.git('show-ref')).toBe(refs)
  expect(readFileSync(join(workspace.path,'a'),'utf8')).toBe('a')
  expect(readFileSync(join(workspace.path,'b'),'utf8')).toBe('b')
  const scope = '?workspaceId=' + workspace.id
  const act = (action:string) => a.post('/actions'+scope,{action,expectedHead:workspace.head})
  const remove = () => a.post('/remove-preview'+scope,{expectedHead:workspace.head})
  const [main] = await a.action('start')
  expect((await act('start')).statusCode).toBe(200)
  const previewLog = async () => (await a.server.inject(a.url+'/output'+scope+'&serviceId=main')).json()
  await vi.waitFor(async () => {
    expect((await previewLog()).output).toContain('features a,b')
    expect((await a.output('main')).output).toContain('features scratch')
  })
  expect((await previewLog()).status.port).not.toBe(main!.port)
  expect((await remove()).statusCode).toBe(409)
  expect((await act('restart')).statusCode).toBe(200)
  expect((await act('stop')).statusCode).toBe(200)
  expect((await a.output('main')).status).toMatchObject({phase:'running',pid:main!.pid})
  a.commit('new','moved')
  expect((await a.server.inject(a.url+scope)).json().workspace.stale).toBe(true)
  expect((await a.prepare()).statusCode).toBe(409)
  expect((await remove()).statusCode).toBe(200)
  expect((await a.server.inject(a.url+scope)).statusCode).toBe(404)
  expect(a.git('worktree','list','--porcelain').match(/worktree /g)).toHaveLength(1)
  expect(readFileSync(join(a.path,'scratch'),'utf8')).toBe('local only')
}, 20000)

it.skipIf(process.platform === 'win32')('rechecks the exact version after stopping the old process on restart', async () => {
  const a = await gitProject()
  a.commit('shutdown.cjs', [
    "process.on('SIGTERM', () => { require('node:fs').writeFileSync('scratch', 'stopping'); process.exit(0) })",
    "console.log('shutdown hook ready')",
    "setInterval(() => {}, 3000)",
  ].join('\n'))
  await a.save([{ ...entry, command:'node shutdown.cjs' }])
  const version = { expectedHead:a.branch('main').oid, expectedBranch:'main', exact:true }
  expect((await a.post('/actions',{action:'start', ...version})).statusCode).toBe(200)
  await vi.waitFor(async () => expect((await a.output('main')).output).toContain('shutdown hook ready'))
  const restarted = await a.post('/actions',{action:'restart', ...version})
  expect(restarted.statusCode,restarted.body).toBe(409)
  expect((await a.output('main')).status.phase).toBe('stopped')
  expect(readFileSync(join(a.path,'scratch'),'utf8')).toBe('stopping')
})

it('refuses conflicting previews, unrelated worktrees, stale versions and removing a changed checkout', async () => {
  const a = await gitProject()
  const sources = [...a.sources,a.branch('c')]
  const plan = await a.server.inject({ method:'POST',url:a.url.replace('/launcher/','/projects/') + '/git/rehearse',
    payload:{target:a.target,sources} })
  expect(plan.statusCode,plan.body).toBe(200)
  expect(plan.json().steps[2]).toMatchObject({ state:'conflict', conflicts:['b'] })
  expect((await a.post('/previews',{target:a.target,sources})).statusCode).toBe(409)
  expect(a.git('worktree','list','--porcelain').match(/worktree /g)).toHaveLength(1)
  expect((await a.post('/actions?workspaceId=../other',{action:'start'})).statusCode).toBe(400)
  const { workspace:w } = (await a.post('/previews',{target:a.sources[0],sources:[]})).json()
  const scope = '?workspaceId=' + w.id
  expect((await a.post('/actions'+scope,{action:'start',expectedHead:a.target.oid})).statusCode).toBe(409)
  writeFileSync(join(w.path,'notes'),'keep')
  expect((await a.post('/remove-preview'+scope,{expectedHead:w.head})).statusCode).toBe(409)
  expect((await a.post('/previews',{target:a.sources[0],sources:[]})).json().workspace.id).not.toBe(w.id)
  expect(readFileSync(join(w.path,'notes'),'utf8')).toBe('keep')
  const other = await a.server.inject({method:'POST',url:'/api/v1/projects',payload:{name:'Other',path:a.dir}})
  const otherId = other.json().project.id
  expect((await a.server.inject('/api/v1/launcher/'+otherId+scope)).statusCode).toBe(404)
})

it('runs an existing worktree by id, keeps its configuration local and refuses nested launch paths', async () => {
  const a = await gitProject()
  mkdirSync(join(a.path,'web'))
  await a.save([{ ...entry, directory:'web', command:'npm run dev' }])
  const other = join(a.dir,'checkout')
  a.git('worktree','add',other,'a')
  const { workspaces } = (await a.server.inject(a.url+'/workspaces')).json()
  const selected = workspaces.find((w:{branch:string}) => w.branch === 'a')
  expect(selected).toMatchObject({ kind:'worktree', head:a.sources[0]!.oid, path:other })
  const scope = '?workspaceId=' + selected.id
  const config = (await a.server.inject(a.url+scope)).json()
  expect(config).toMatchObject({ inherited:true, problem:expect.stringContaining('工作目录') })
  const act = () => a.post('/actions'+scope,{action:'start',expectedHead:selected.head,expectedBranch:'a',exact:true})
  expect((await act()).statusCode).toBe(400)
  const saved = await a.server.inject({method:'PUT',url:a.url+scope,payload:{services:[entry]}})
  expect(saved.statusCode,saved.body).toBe(200)
  expect(saved.json().inherited).toBe(false)
  expect((await a.server.inject(a.url)).json().services[0].directory).toBe('web')
  expect((await act()).statusCode).toBe(200)
  const log = () => a.server.inject(a.url+'/output'+scope+'&serviceId=main')
  await vi.waitFor(async () => expect((await log()).json().output).toContain('app directory ' + other))
  await a.post('/actions'+scope,{action:'stop'})
  writeFileSync(join(other,'wip'),'test')
  expect((await act()).statusCode).toBe(409)
  const { workspace:w } = (await a.prepare()).json()
  const directory = '.zephyr/worktrees/' + w.path.split(/[\\/]/).pop()
  expect((await a.save([{ ...entry,directory }])).statusCode).toBe(400)
  symlinkSync(w.path,join(a.path,'link'),'junction')
  expect((await a.save([{ ...entry,directory:'link' }])).statusCode).toBe(400)
  expect((await a.post('/remove-preview'+scope,{expectedHead:selected.head})).statusCode).toBe(409)
}, 15000)

it('offers build-only DSH watch scripts without inventing a web service', async () => {
  const { project, server } = await setup()
  const app = await project('plugin')
  writeFileSync(join(app.path,'package.json'),JSON.stringify({ dsh:{client:{platform:'web'}},
    packageManager:'pnpm@10.33.0', scripts:{build:'node build.cjs','build:watch':'node build.cjs --watch'} }))
  const config = (await server.inject(app.url)).json()
  expect(config.host).toBe('dsh-web')
  expect(config.buildOnly).toBe(true)
  expect(config.services).toMatchObject([{name:'监听构建',command:'pnpm run build:watch'}])
  expect(config.hint).toContain('宿主')
})

it('binds a trial to a live service and the exact local edits before allowing approval', async () => {
  const a = await gitProject()
  const projectId = a.url.split('/').at(-1)
  const post = async (path:string, payload:object) => a.server.inject({method:'POST',url:'/api/v1/'+path,payload})
  const source = (await post('cards',{projectId,type:'bug',title:'Local edits',columnKey:'test'})).json().card
  const review = (await post('cards',{projectId,type:'acceptance',title:'Check local edits',sourceCardId:source.id})).json().card
  const base = 'cards/' + review.id
  const trial = async () => (await a.server.inject('/api/v1/'+base+'/delivery')).json().plan.trial
  const record = (payload:object) => post(base+'/approve/trial',payload)
  const pass = () => post(base+'/approve',{requestId:'pass'})
  const settings = (acceptancePolicy:string) => a.server.inject({method:'PUT',url:'/api/v1/settings',payload:{acceptancePolicy}})
  expect((await settings('skip')).statusCode).toBe(400)
  expect((await settings('launcher')).statusCode).toBe(200)
  await a.save([entry])
  writeFileSync(join(a.path,'draft'),'one')
  const first = await trial()
  expect(first).toMatchObject({mode:'direct',policy:'launcher',branch:'main'})
  expect((await pass()).statusCode).toBe(409)
  expect((await record({version:first.version,method:'external',note:'Untrusted'})).statusCode).toBe(409)
  const [service] = await a.action('start')
  const payload = {method:'launcher',version:first.version,workspaceId:'primary',serviceId:'main',startedAt:service!.startedAt}
  await vi.waitFor(async () => expect((await a.output('main')).status.phase).toBe('running'))
  expect((await record({...payload,serviceId:'@install'})).statusCode).toBe(409)
  expect((await record({...payload,startedAt:payload.startedAt-1})).statusCode).toBe(409)
  const preview = (await a.prepare()).json().workspace
  const scope = '?workspaceId='+preview.id
  const other = (await a.post('/actions'+scope,{action:'start',expectedHead:preview.head})).json().services
    .find((s: LaunchStatus)=>s.workspace?.id===preview.id)
  expect((await record({...payload,workspaceId:preview.id,startedAt:other.startedAt})).statusCode).toBe(409)
  const accepted = await record(payload)
  expect(accepted.statusCode,accepted.body).toBe(200)
  expect((await trial()).receipt).toMatchObject({method:'launcher',version:first.version})
  expect((await a.server.inject('/api/v1/cards/'+source.id)).json().card.columnKey).toBe('test')
  writeFileSync(join(a.path,'draft'),'two')
  const updated = await trial()
  expect(updated.version).not.toBe(first.version)
  expect(updated.receipt).toBeUndefined()
  expect((await pass()).statusCode).toBe(409)
  expect((await record({...payload,version:updated.version})).statusCode).toBe(409)
  await a.action('stop')
  expect((await a.post('/actions',{ action:'start',expectedBranch:'main',expectedEdits:first.fingerprint })).statusCode).toBe(409)
  const [newRun] = await a.action('start')
  await vi.waitFor(async () => expect((await a.output('main')).status.phase).toBe('running'))
  const second = {...payload,version:updated.version,startedAt:newRun!.startedAt}
  expect((await record(second)).statusCode).toBe(200)
  await a.action('stop')
  expect((await record(second)).statusCode).toBe(409)
  expect((await pass()).statusCode).toBe(200)
  expect(readFileSync(join(a.path,'draft'),'utf8')).toBe('two')
}, 15000)

it('uses the checked-out script and offers a locked dependency install only on explicit request', async () => {
  const a = await gitProject()
  a.commit('package.json',JSON.stringify({ name:'local',version:'1.0.0',scripts:{dev:'node app.cjs'} }))
  a.commit('package-lock.json',JSON.stringify({ name:'local',version:'1.0.0',lockfileVersion:3,
    packages:{'':{name:'local',version:'1.0.0'}} }))
  const { workspace:w } = (await a.post('/previews',{target:a.branch('main'),sources:[]})).json()
  const scope = '?workspaceId=' + w.id
  const config = (await a.server.inject(a.url+scope)).json()
  expect(config.install[0].command).toContain('npm ci')
  expect((await a.post('/actions'+scope,{action:'start',expectedHead:w.head,prepare:true})).statusCode).toBe(200)
  const logs = async (id:string) => (await a.server.inject(a.url+'/output'+scope+'&serviceId='+id)).json()
  await vi.waitFor(async () => expect((await logs(config.services[0].id)).output).toContain('app directory ' + w.path),{timeout:8000})
  expect((await logs('@install')).status).toMatchObject({phase:'exited',exitCode:0})
  expect((await a.output(config.services[0].id)).status).toBe(null)
}, 15000)

it('never appends server flags to build/optimize scripts, even when indented', async () => {
  const { project } = await setup()
  const app = await project('vite-scripts')
  writeFileSync(join(app.path,'package.json'), JSON.stringify({ scripts: {
    dev: 'vite   build --watch', watch: 'cross-env A=B vite  optimize', start: 'vite --port 5173',
  } }))
  for (const name of ['dev','watch']) expect(detectsVite(app.path,['npm','run',name])).toBe(false)
  expect(detectsVite(app.path,['npm','run','start'])).toBe(true)
})

it('reserves distinct Vite ports, skips occupied ones, streams logs and stops only its own processes', async () => {
  const { project, server } = await setup()
  const occupied = tcp()
  await new Promise<void>(resolve => occupied.listen(0, resolve))
  cleanup.push(async () => { occupied.close() })
  const port = (occupied.address() as { port: number }).port
  const fixtures = await Promise.all([project('A'), project('B')])
  for (const app of fixtures) {
    writeFileSync(join(app.path, 'app.cjs'), [
      'const port = Number(process.argv[process.argv.indexOf("--port") + 1])',
      'require("node:http").createServer((_, res) => res.end("ok")).listen(port, "127.0.0.1", () => {',
      ' console.log("Local: http://127.0.0.1:" + port + "/")',
      ' console.error("服务已启动")',
      '})',
    ].join('\n'))
    expect((await app.save([{ ...entry, port }])).statusCode).toBe(200)
  }
  const [one, two] = await Promise.all(fixtures.map(async app => (await app.action('start'))[0]!))
  expect(one!.port).not.toBe(two!.port)
  expect([one!.port, two!.port]).not.toContain(port)
  const a = fixtures[0]!
  await vi.waitFor(async () => {
    const result = await a.output('main')
    expect(result.output).toContain('服务已启动')
    expect(result.status.url).toBe('http://127.0.0.1:' + one!.port + '/')
    expect((await a.output('main', '&startedAt=' + one!.startedAt + '&cursor=' + result.cursor)).output).toBe('')
  }, { timeout: 4000 })
  expect((await a.action('start'))[0]!.pid).toBe(one!.pid)
  expect((await a.save([entry])).statusCode).toBe(409)
  expect((await a.action('restart'))[0]!.pid).not.toBe(one!.pid)
  expect((await a.action('stop'))[0]!.phase).toBe('stopped')
  expect((await fetch('http://127.0.0.1:' + two!.port)).status).toBe(200)
  expect(occupied.listening).toBe(true)
  await server.close()
  await expect(fetch('http://127.0.0.1:' + two!.port)).rejects.toThrow()
}, 12000)

it('discovers frontend and API commands without rewriting project files', async () => {
  const { project } = await setup()
  const { path } = await project('fullstack')
  const web = join(path, 'apps', 'web')
  mkdirSync(web, { recursive: true })
  const top = JSON.stringify({ packageManager: 'pnpm@10', scripts: { dev: 'concurrently x y', 'dev:api': 'node server.js' } })
  writeFileSync(join(path, 'package.json'), top)
  writeFileSync(join(web, 'package.json'), JSON.stringify({ scripts: { dev: 'vite --host', build: 'vite build' } }))
  expect(launchConfig(path, null).services).toMatchObject([
    { directory: 'apps/web', command: 'pnpm run dev' }, { directory: '.', command: 'pnpm run dev:api' },
  ])
  expect(readFileSync(join(path, 'package.json'), 'utf8')).toBe(top)
  expect(launchArgs('node "with spaces.js" --flag')).toEqual(['node', 'with spaces.js', '--flag'])
})

it('restricts commands and logs to terminal scope, validates directory boundaries and reports failed startup', async () => {
  const { project, server, dir } = await setup()
  const { path, url, save, action, output } = await project('Web')
  const token = (await server.inject({ method: 'POST', url: '/api/v1/tokens', payload: { scopes: ['read','write'], label: 'viewer' } })).json().token.token
  const remote = { remoteAddress: '10.0.0.9', headers: { authorization: 'Bearer ' + token } }
  expect((await server.inject({ ...remote, method: 'GET', url: url + '/output?serviceId=main' })).statusCode).toBe(403)
  expect((await server.inject({ ...remote, method: 'POST', url: url + '/actions', payload: { action: 'start' } })).statusCode).toBe(403)
  expect((await server.inject(url + '?repoId=another')).statusCode).toBe(404)
  symlinkSync(dir, join(path, 'link'), 'junction')
  for (const directory of ['..', 'link', '/tmp']) expect((await save([{ ...entry, directory }])).statusCode).toBe(400)
  expect((await save([{ ...entry, command: 'npm run dev && exit' }])).statusCode).toBe(400)
  expect((await save([{ ...entry, command: 'no-such-executable-for-tests', portMode: 'project' }])).statusCode).toBe(200)
  await action('start')
  await vi.waitFor(async () => expect((await output('main')).status.phase).toBe('failed'))
  expect((await output('main')).output).toContain('未找到可执行文件')
})

it('recognizes frontend/backend, watch and nested Turbo dev services without launching builds as Vite', async () => {
  const { project } = await setup()
  const { path } = await project('scripts')
  const save = (directory: string, scripts: Record<string,string>) => {
    const cwd = join(path, directory)
    mkdirSync(cwd, { recursive: true })
    writeFileSync(join(cwd,'package.json'), JSON.stringify({ scripts }))
  }
  save('.', { dev: 'vite --host', 'dev:backend': 'node server.js', 'dev:all': 'concurrently ...' })
  expect(launchConfig(path, null).services.map(s => s.command)).toEqual(['npm run dev', 'npm run dev:backend'])
  save('.', { 'build:watch': 'tsc -w' })
  expect(launchConfig(path, null).services[0]!.command).toBe('npm run build:watch')
  save('.', { dev: 'turbo run dev' })
  save('apps/foo-web', { dev: 'cross-env NODE_ENV=development vite --port=5173' })
  save('apps/foo-api', { dev: 'node api.js' })
  save('apps/foo-ext', { dev: 'vite build --watch' })
  const config = launchConfig(path, null)
  expect(config.services.map(s => s.directory).sort()).toEqual(['apps/foo-api','apps/foo-ext','apps/foo-web'])
  expect(config.services.find(s => s.directory === 'apps/foo-ext')!.name).not.toBe('前端')
})

it.skipIf(process.platform === 'win32')('stops a process group even when a child closes its pipes and ignores TERM', async () => {
  const { project } = await setup()
  const app = await project('subprocess')
  writeFileSync(join(app.path, 'app.cjs'), [
    "const child=require('node:child_process').spawn(process.execPath,['child.cjs'],{stdio:'ignore'})",
    "process.on('SIGTERM',()=>process.exit(0))",
  ].join('\n'))
  writeFileSync(join(app.path, 'child.cjs'), [
    "process.on('SIGTERM',()=>{})",
    "const server=require('net').createServer().listen(0,'127.0.0.1',()=>require('fs').writeFileSync('tcp',String(server.address().port)))",
    'setTimeout(()=>process.exit(),8500)',
  ].join('\n'))
  expect((await app.save([{ ...entry, portMode: 'project' }])).statusCode).toBe(200)
  await app.action('start')
  const port = await vi.waitFor(() => Number(readFileSync(join(app.path, 'tcp'),'utf8')))
  await app.action('stop')
  const reused = tcp()
  try {
    await new Promise<void>((resolve,reject) => reused.once('error',reject).listen(port,'127.0.0.1',resolve))
  } finally { reused.close() }
}, 11500)

it('lists configuration availability separately from private launch commands and updates only one policy', async () => {
  const { project, server } = await setup()
  const app = await project('plain')
  const catalog = async () => (await server.inject('/api/v1/launcher?catalog=1')).json()
  expect(Object.values((await catalog()).counts)).toEqual([0])
  expect((await app.save([entry])).statusCode).toBe(200)
  const changed = await catalog()
  expect(Object.values(changed.counts)).toEqual([1])
  expect(JSON.stringify(changed)).not.toContain(entry.command)
  const url = '/api/v1/collaboration/config'
  const update = (payload: object) => server.inject({ method:'PATCH', url, payload })
  expect((await update({ approval:'always', batchFailure:'pause' })).statusCode).toBe(200)
  expect((await update({ maxConcurrentChecks:0 })).statusCode).toBe(400)
  expect((await update({ testSetup:'script' })).json()).toMatchObject({ approval:'always', batchFailure:'pause', testSetup:'script' })
  const id = app.url.split('/').at(-1)!
  expect((await server.inject({ method:'PUT', url:url+'?project='+id, payload:{ batchFailure:'continue' } })).statusCode).toBe(200)
  expect((await server.inject(url+'?project='+id)).json()).toMatchObject({ approval:'always', batchFailure:'continue', testSetup:'script' })
  const applyPolicy = (payload: object) => server.inject({ method:'PUT', url:url+'?project='+id, payload })
  expect((await applyPolicy({ testSetup:'prisma-status' })).statusCode).toBe(400)
  expect((await applyPolicy({ testEnvironment:'mysql8', testSetup:'prisma-status' })).json()).toMatchObject({
    testEnvironment:'mysql8', testSetup:'prisma-status', approval:'always',
  })
  expect((await applyPolicy({ testEnvironment:'project', testSetup:'prisma-status' })).statusCode).toBe(400)
  expect((await applyPolicy({})).json()).toMatchObject({ testEnvironment:'temporary', testSetup:'script' })
})

it('recovers a Vite bind race and identifies the actual server URL even when a proxy URL is logged first', async () => {
  const { project } = await setup()
  const app = await project('race')
  writeFileSync(join(app.path,'app.cjs'), [
    "const fs = require('node:fs')",
    "const port = Number(process.env.PORT)",
    "if (!fs.existsSync('already')) {",
    "  fs.writeFileSync('already', String(port))",
    "  console.error('http://localhost:' + port + ' Port ' + port + ' is already in use')",
    "  process.exit(1)",
    "}",
    "require('node:http').createServer((_,res)=>res.end('ready')).listen(port, '127.0.0.1',()=>{",
    " console.log('Proxy http://127.0.0.1:2345/ -> Local: http://127.0.0.1:' + port + '/web/')",
    "})",
  ].join('\n'))
  expect((await app.save([entry])).statusCode).toBe(200)
  const first = (await app.action('start'))[0]!
  await vi.waitFor(async () => {
    const { status } = await app.output('main')
    expect(status.port).not.toBe(first.port)
    expect(status.url).toBe('http://127.0.0.1:' + status.port + '/web/')
    expect(await (await fetch(status.url)).text()).toBe('ready')
  }, { timeout: 3000 })
})

it('can restart just one of two foreground services, reset stale cursors and cap very long terminal output', async () => {
  const { project, server } = await setup()
  const app = await project('multi')
  const front: LaunchService = { ...entry, portMode: 'env' }
  const api = { ...front, id: 'api', name: 'API' }
  writeFileSync(join(app.path, 'app.cjs'), [
    "console.log('first-' + 'x'.repeat(200000))",
    "console.log('\\x1b[32m' + process.env.PORT + ' complete\\x1b[0m')",
    'setInterval(()=>{},1000)',
  ].join('\n'))
  expect((await app.save([front, api])).statusCode).toBe(200)
  const [one,two] = await app.action('start')
  const log = await vi.waitFor(async () => {
    const log = await app.output('api','&cursor=1&startedAt=' + two!.startedAt)
    expect(log.output).toContain(two!.port + ' complete')
    expect(log.cursor).toBeGreaterThan(200000)
    return log
  })
  expect(log.reset).toBe(true)
  expect(log.output).not.toMatch(/first-|\x1b/)
  expect(log.output.length).toBeLessThanOrEqual(128 * 1024)
  const [same,other] = await app.action('restart','api')
  expect(same!.pid).toBe(one!.pid)
  expect(other!.startedAt).toBeGreaterThan(two!.startedAt)
  expect((await app.output('api','&cursor=1&startedAt=' + two!.startedAt)).reset).toBe(true)
  const stopped = await app.action('stop','api')
  expect(stopped.find(s => s.serviceId === 'main')?.endedAt).toBeNull()
  await app.action('stop')
  expect((await server.inject({method:'PUT',url:app.url,payload:{reset:true}})).statusCode).toBe(200)
  expect((await app.output('main')).status).toBeNull()
})
