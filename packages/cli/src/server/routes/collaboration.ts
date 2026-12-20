import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  invariant,
  inspectProject,
  writeProfile,
  policies,
  strings,
  type Block,
  type Config,
  type Edit,
  type KanbanCore,
  type Part,
  type Preference,
  type Step,
  type Template,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { assertPermissionModeAllowed, isPrivilegedRequest } from '../permissions.js'

interface Params {
  id: string
}
interface Scope {
  project?: string
  card?: string
}
type Control = 'approve' | 'reject' | 'retry' | 'solo' | 'answer' | 'cancel'
const executables: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  pi: 'pi',
  opencode: 'opencode',
  kimi: 'kimi',
  'command-code': process.platform === 'win32' ? 'cmdc' : 'cmd',
  agy: 'agy',
  qoder: 'qodercli',
  codebuddy: 'codebuddy',
}
const execute = promisify(execFile)
async function inspect(exe: string, flag: string) {
  try {
    const result = await execute(exe, [flag], { timeout: 3500, windowsHide: true, maxBuffer: 256 * 1024 })
    return result.stdout || result.stderr
  } catch {
    return ''
  }
}
interface Host {
  type: string
  rules: string[]
}
async function probe(core: KanbanCore) {
  const tools = Object.fromEntries(
    await Promise.all(
      ['git', 'node', 'pnpm', 'npm', 'yarn', 'bun', 'rg', 'grep'].map(async (name) => [
        name,
        (await inspect(name, '--version')).split('\n')[0] || '未检测到',
      ]),
    ),
  )
  const adapters = await Promise.all(
    core.workflow.capabilityMatrix().map(async (item) => {
      const exe = Object.hasOwn(executables, item.type) ? executables[item.type] : undefined
      const help = exe ? await inspect(exe, '--help') : ''
      return {
        ...item,
        detected: !!help,
        version: help && exe ? (await inspect(exe, '--version')).split('\n')[0] : null,
        flags: Array.from(new Set(
          help.match(
            /--(?:tools|session|resume|sandbox|allowedTools|disallowedTools|no-mcp|print|output-format|json-schema)\b/g,
          ) ?? [],
        )),
        shell: process.env.SHELL ?? process.env.ComSpec ?? 'unknown',
        shellSource: 'host',
        rules: [] as string[],
        crossDirectoryResume: item.crossDirectoryResume ?? '未验证',
      }
    }),
  )
  const machine = {
    os: process.platform,
    pathStyle: process.platform === 'win32' ? 'windows' : 'posix',
    codePage: process.platform === 'win32' ? await inspect('chcp.com', '') : 'UTF-8',
    tools,
  }
  const previous = JSON.parse(core.repository.getSetting('collaboration.environment') ?? 'null') as {
    adapters: Host[]
  } | null
  for (const item of adapters) item.rules = previous?.adapters.find((x) => x.type === item.type)?.rules ?? []
  const result = { machine, adapters }
  saveEnvironment(core, result)
  return result
}
function saveEnvironment(core: KanbanCore, environment: unknown) {
  const { dir } = core.workflow.collaboration.config
  if (dir) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'environment.yaml'), JSON.stringify(environment, null, 2))
  }
  core.repository.setSetting('collaboration.environment', JSON.stringify(environment))
}
export function registerCollaborationRoutes(server: FastifyInstance, core: KanbanCore) {
  const timers = new Map<string, NodeJS.Timeout>()
  let startup: Promise<unknown> | undefined
  server.addHook('onListen', async () => {
    if (core.workflow.capabilityMatrix().length) startup = probe(core).catch((error) => server.log.warn(error))
  })
  server.addHook('preClose', async () => {
    for (const timer of timers.values()) clearTimeout(timer)
    await startup
  })
  const { store, pool, config } = core.workflow.collaboration
  const project = (id: string) => {
    const item = core.repository.getProject(id)
    invariant(item, 'not_found', '项目不存在')
    return item
  }
  const prefix = '/api/v1/collaboration'
  server.get<{ Querystring: Scope }>(prefix + '/config', async req => {
    const { project: id, card } = req.query
    if (id) project(id)
    if (card) invariant(store.card(card).projectId === id, 'validation', '项目不匹配')
    return config.get(id, card)
  })
  server.patch<{ Body: Partial<Config> }>(prefix + '/config', async req => {
    invariant(isPrivilegedRequest(req), 'forbidden', '请在本机或以管理员身份设置全局策略')
    invariant(req.body && typeof req.body === 'object' && !Array.isArray(req.body), 'validation', '无效设置')
    const overrides = JSON.parse(core.repository.getSetting('collaboration:global') ?? '{}')
    return config.save(undefined, undefined, { ...overrides, ...req.body })
  })
  server.get<{ Querystring: Scope }>(prefix, async (req) => {
    const id = req.query.project
    const card = req.query.card
    if (id) project(id)
    if (card) invariant(store.card(card).projectId === id, 'validation', '项目不匹配')
    const ids = id
      ? (core.database
          .prepare(
            "SELECT id FROM cards WHERE project_id=? AND archived_at IS NULL AND type IN ('task','feature','bug','contract','integration') ORDER BY card_number",
          )
          .pluck()
          .all(id) as string[])
      : []
    const states = id ? store.states(id) : {}
    return {
      config: config.get(id, card),
      overrides: JSON.parse(core.repository.getSetting('collaboration:' + (card ?? id ?? 'global')) ?? '{}'),
      adapters: core.workflow.capabilityMatrix(),
      states,
      timings: Object.fromEntries(ids.filter(key => states[key]?.started !== undefined)
        .map(key => [key, core.workflow.executionBudget(key)])),
      slots: id ? pool.list(id) : [],
      cards: ids.map((key) => {
        const c = store.card(key)
        return { ...c, criteria: store.items(c), dependencies: store.deps(key) }
      }),
      templates: Object.keys(policies),
      preferences: config.preferences(),
      environment: JSON.parse(core.repository.getSetting('collaboration.environment') ?? 'null'),
      measurements: id ? store.measurements(id, config.get(id).sampleSize) : null,
      profile: id ? JSON.parse(core.repository.getSetting('profile:' + id) ?? 'null') : null,
    }
  })
  server.put<{ Querystring: Scope; Body: Partial<Config> }>(prefix + '/config', async (req) => {
    invariant(isPrivilegedRequest(req), 'forbidden', '请在本机或以管理员身份设置协同策略')
    const id = req.query.project
    if (id) project(id)
    const saved = config.save(id, req.query.card, req.body)
    if (id && saved.prewarm && saved.poolSize && pool.git.isRepo(project(id).path)) pool.warm(project(id), saved)
    return saved
  })
  server.put<{ Body: { preferences: Preference[] } }>(prefix + '/preferences', async (req) => {
    invariant(isPrivilegedRequest(req), 'forbidden', '请在本机或以管理员身份确认偏好')
    config.savePreferences(req.body?.preferences)
    return { preferences: config.preferences() }
  })
  server.post<{ Params: Params }>(prefix + '/projects/:id/probe', async (req) => {
    invariant(isPrivilegedRequest(req), 'forbidden', '请在本机或以管理员身份评估')
    const p = project(req.params.id)
    invariant(existsSync(p.path), 'validation', '项目目录不存在')
    const profile = inspectProject(p.path)
    writeProfile(p.path, 'project', profile)
    core.repository.setSetting('profile:' + p.id, JSON.stringify(profile))
    const environment = await probe(core)
    return { profile, environment }
  })
  server.post<{ Params: Params }>(prefix + '/cards/:id/confirm-rule', async (req) => {
    invariant(isPrivilegedRequest(req), 'forbidden', '仅管理员可确认规则')
    const id = req.params.id
    const state = store.state(id)
    invariant(state?.suggestion, 'conflict', '没有待确认的规则')
    const environment = JSON.parse(core.repository.getSetting('collaboration.environment') ?? 'null') as {
      adapters: Host[]
    } | null
    const host = environment?.adapters.find((x) => x.type === state.suggestion!.adapter)
    invariant(host, 'validation', '请先重新评估环境')
    host.rules = [...new Set([...(host.rules ?? []), state.suggestion.rule])]
    saveEnvironment(core, environment)
    delete state.suggestion
    store.put(id, state)
    return host
  })
  server.post<{ Params: Params; Body: { path?: string; rebuild?: boolean } }>(
    prefix + '/projects/:id/clean',
    async (req) => {
      invariant(isPrivilegedRequest(req), 'forbidden', '请在本机或以管理员身份管理工作树')
      const p = project(req.params.id)
      pool.clean(p, req.body?.path)
      if (req.body?.rebuild) pool.warm(p, config.get(p.id))
      return pool.list(p.id)
    },
  )
  server.post<{ Params: Params }>(prefix + '/cards/:id/preview', async (req) => {
    const id = req.params.id
    const card = store.card(id)
    const p = core.repository.projectForCard(card)
    const flow = store.state(id)
    invariant(flow?.phase === 'in_acceptance' && flow.branch, 'conflict', '卡片暂无验收分支')
    const existing = pool.list(p.id).find((x) => x.state === 'preview' && x.card_id === id)
    const path = existing?.path ?? pool.detached(p, flow.branch, id)
    clearTimeout(timers.get(path))
    const timer = setTimeout(
      () => {
        timers.delete(path)
        if (pool.list(p.id).some((slot) => slot.state === 'preview' && slot.path === path))
          pool.releasePreviews(p, [id])
      },
      Math.min(2147483647, config.get(p.id).previewMinutes * 60000),
    )
    timer.unref()
    timers.set(path, timer)
    return { path }
  })

  type TemplateParams = { name: Template }
  server.get<{ Params: TemplateParams; Querystring: Scope }>(prefix + '/templates/:name', async (req) => {
    const scope = req.query.project ?? 'global'
    const { name } = req.params
    return { current: config.template(scope, name), versions: config.versions(scope, name) }
  })
  server.put<{ Params: TemplateParams; Querystring: Scope; Body: { body: string } }>(
    prefix + '/templates/:name',
    async (req) => {
      invariant(isPrivilegedRequest(req), 'forbidden', '模板仅限管理员编辑')
      return config.saveTemplate(req.query.project ?? 'global', req.params.name, req.body?.body)
    },
  )
  server.post<{ Params: TemplateParams; Body: { cardId: string } }>(
    prefix + '/templates/:name/preview',
    async (req) => {
      const name = req.params.name
      const kinds: Partial<Record<Template, Block>> = {
        'split.feature': 'TASKS',
        'lead.triage': 'TRIAGE',
        'lead.analyze': 'RUN_PLAN',
        'lead.review': 'VERDICT',
        'lead.handoff': 'HANDOFF',
        'solo.execute': 'HANDOFF',
        'lead.answer': 'HANDOFF',
      }
      const c = store.card(req.body.cardId)
      return config.render(c, name, kinds[name] ?? 'STEP_REPORT', { body: c.body })
    },
  )
  server.get<{ Params: Params }>('/api/v1/cards/:id/artifacts', async (req) => ({
    artifacts: store.history(store.card(req.params.id).id),
  }))
  server.post<{ Body: Edit & { primaryId: string; cardIds: string[] } }>('/api/v1/cards/merge', async (req) =>
    store.merge(req.body),
  )
  server.put<{ Params: Params; Body: Edit & { dependencies: string[] } }>(
    '/api/v1/cards/:id/dependencies',
    async (req) => {
      const result = store.dependencies(req.params.id, req.body)
      core.workflow.collaboration.wake(result.card.projectId)
      return result
    },
  )
  server.post<{ Params: Params; Body: Edit & { parts: Part[] } }>('/api/v1/cards/:id/split', async (req) =>
    store.split(req.params.id, req.body),
  )
  server.post<{ Params: Params }>('/api/v1/cards/:id/suggest-split', async (req) => ({
    parts: await core.workflow.suggestSplit(req.params.id),
  }))
  server.post<{ Params: Params; Body: { parts: Part[]; expectedUpdatedAt: number } }>(
    '/api/v1/cards/:id/tasks',
    async (req) => {
      const card = store.card(req.params.id)
      invariant(
        card.type === 'feature' &&
          card.columnKey === 'ready' &&
          card.updatedAt === req.body?.expectedUpdatedAt &&
          Array.isArray(req.body.parts),
        'conflict',
        '请刷新功能卡',
      )
      const parts = req.body.parts
      invariant(
        parts.every(
          (p) =>
            p?.reason &&
            strings(p.files) &&
            p.files.length <= config.get(card.projectId).maxFiles &&
            (p.noAutomation === true || p.criteria?.some((x) => x.type === 'command')),
        ),
        'validation',
        '请检查拆分理由、改动文件与自动化验收项',
      )
      const tasks = store.createTasks(card, parts, card.id)
      store.emit(card.id)
      return { cards: tasks }
    },
  )
  server.post<{ Params: { action: Control }; Body: { ids: string[]; text?: string; steps?: Step[]; expectedSince?: number; expectedPlans?: Record<string, number>; adapterType?: string; permissionMode?: string } }>(
    prefix + '/:action',
    async (req) => {
      const action = req.params.action
      if (['approve','reject','solo'].includes(action)) {
        invariant(isPrivilegedRequest(req)||req.zephyrPrincipal?.scopes.includes('approve'),'forbidden','审批计划还需要审批权限')
      }
      const ids = req.body?.ids
      invariant(
        ['approve', 'reject', 'retry', 'solo', 'answer', 'cancel'].includes(action) &&
          strings(ids) &&
          ids.length &&
          new Set(ids).size === ids.length,
        'validation',
        '操作或卡片无效',
      )
      invariant(
        ids.length === 1 ||
          (action === 'approve' &&
            !req.body.steps &&
            ids.every((id) => store.state(id)?.phase === 'awaiting_approval')),
        'conflict',
        '只能批量批准待审批计划',
      )
      if (req.body.expectedPlans !== undefined && ['approve', 'reject', 'solo'].includes(action)) {
        const expected = req.body.expectedPlans
        invariant(expected && ids.every(id => {
          const state = store.state(id)
          return state?.phase === 'awaiting_approval' && state.since === expected[id]
        }), 'conflict', '计划已更新，请刷新后重新确认')
      }
      if (action === 'retry' && (req.body.adapterType !== undefined || req.body.permissionMode !== undefined)) {
        const { adapterType, permissionMode, expectedSince } = req.body
        invariant(typeof adapterType === 'string' && adapterType.trim() && typeof permissionMode === 'string' &&
          permissionMode.trim() && typeof expectedSince === 'number', 'validation', '请提供 Agent、权限和阻塞时间')
        assertPermissionModeAllowed(req, permissionMode.trim(), adapterType.trim())
        core.workflow.retryWrite(ids[0]!, expectedSince, adapterType.trim(), permissionMode.trim())
        return { ids }
      }
      if (action === 'answer' && req.body.expectedSince !== undefined) {
        const state = store.state(ids[0]!)
        invariant(state?.phase === 'awaiting_answer' && state.since === req.body.expectedSince,
          'conflict', '问题已更新，请重新确认后回答')
      }
      for (const id of ids) core.workflow.collaboration.act(id, action, req.body.text, req.body.steps)
      return { ids }
    },
  )
}
