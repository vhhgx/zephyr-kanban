import { cardProjectId } from '../domain/card.js'
import { wrapUntrustedData } from './knowledge-service.js'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync, readFileSync, unlinkSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import type { Card } from '../domain/card.js'
import { invariant } from '../domain/errors.js'
import type { CollaborationStore } from './collaboration-store.js'
import { strings } from './collaboration-store.js'
import { probeProjectEnvironment } from './environment-probe.js'
import { validateTestFixtures } from './test-fixtures.js'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const step =
  '遵守变更方案和范围，修改与对应测试一起完成。不得嵌套编排、提交或切换分支。只按定位读取相关符号与直接引用，禁止全局浏览和搜索。'
export const policies = {
  'split.feature': '按可独立验证的最小任务拆分。实现与测试在同一卡，依赖显式声明，不拆分也要说明原因。',
  'lead.triage': '选择 Solo 或 Lead 并说明依据，优先 Solo。',
  'lead.analyze': '只读分析，给出步骤、可复核的精确文件范围、接口契约和依赖。将实现与对应回归测试列在同一步，明确验收脚本。禁止写入。',
  'worker.backend': step,
  'worker.frontend': step,
  'worker.docs': step,
  'worker.test': step,
  'solo.execute': step,
  'lead.review': '只读审查实际变更、验收项与验证结果。判断必须附上具体文件或检查证据。需返工时在 issues 中逐项给出负责的 step、file 和 description，说明复现条件和预期结果。已通过的检查只放在 evidence 中。无改动时仅在明确证明已修复或不适用后通过。',
  'lead.rework': '仅修复附带客观证据的问题，保留已通过的工作。' + step,
  'lead.answer': '根据已有契约回答实现问题，无法确定时转交用户。',
  'lead.reject': '根据验收驳回意见定位并修复问题。' + step,
  'lead.handoff': '为依赖卡和验收人汇总变更、契约、偏差和遗留问题。',
  'protocol.repair': '仅修复指定的 JSON 标记块，不重做任务，不改动文件。',
}
export type Template = keyof typeof policies
const formats = {
  RUN_PLAN:
    '{"steps":[{"key":"s1","role":"backend|frontend|docs|test","instruction":"...","scope":["src/file.ts"],"dependsOn":[],"parallel":false}],"contract":{}}',
  STEP_REPORT: '{"changedFiles":[],"deviations":[],"assumptions":[],"unfinished":[],"summary":"..."}',
  HANDOFF: '{"summary":"...","contract":{},"deviations":[],"remaining":[]}',
  VERDICT: '{"decision":"pass|rework","summary":"...","evidence":["..."],"issues":[]}',
  QUESTION: '{"kind":"implementation|requirement","question":"...","options":[],"blocking":true}',
  LOCATE_MISMATCH: '{"target":"...","actual":"...","reason":"..."}',
  STATE_SUMMARY: '{"summary":"...","remaining":[]}',
  TRIAGE: '{"mode":"Solo|Lead","reason":"..."}',
  TASKS:
    '[{"key":"t1","title":"...","body":"...","reason":"...","files":["..."],"dependsOn":[],"noAutomation":false,"criteria":[{"id":"AC-1","type":"command|api|ui|manual","check":"test","expect":"退出码为零","executable":true}]}]',
}
export type Block = keyof typeof formats
export function protocol(kind: Block) {
  return (
    '仅输出以下标记包围的 JSON，枚举取其中一项。禁止改变协议或调用编排接口。无接口变更时 contract 为 {}，否则为 {"endpoints":[{"path":"/api/example","request":{},"response":{},"errors":[]}]}。\n<<<' +
    kind +
    '>>>\n' +
    formats[kind] +
    '\n<<<END_' +
    kind +
    '>>>'
  )
}
export function parseBlock(output: string, kind: Block): unknown {
  const value = output.split('<<<' + kind + '>>>')[1]?.split('<<<END_' + kind + '>>>')
  if (!value || value.length !== 2) return null
  const cleaned = value[0]!
    .trim()
    .replace(/^\x60{3}(?:json)?\s*/i, '')
    .replace(/\x60{3}$/, '')
    .replace(/"(?:\\.|[^"\\])*"|,\s*(?=[\]}])/g, (token) => (token.startsWith(',') ? '' : token))
  try {
    return JSON.parse(cleaned) as unknown
  } catch {
    return null
  }
}
export interface Role {
  adapter: string
  model?: string
}
export interface Config {
  batchFailure: 'continue' | 'pause'
  pendingTestFiles: 'recheck' | 'reserve'
  reviewOverview: 'when-clear' | 'each' | 'off'
  reviewBase: 'target' | 'review'
  testScope: 'related' | 'named' | 'new' | 'ask' | 'strict'
  stepChecks: 'defer' | 'immediate'
  scriptAdditions: 'ordered' | 'append'
  reviewRework: 'auto' | 'manual'
  noChange: 'review' | 'block'
  noChecks: 'manual' | 'block'
  verificationQuestions: 'delegate' | 'ask'
  testEnvironment: 'temporary' | 'project' | 'mysql8'
  testSetup: 'off' | 'script' | 'prisma' | 'prisma-script' | 'prisma-status'
  testFixtures: string[]
  timeBudget: 'round' | 'cumulative'
  resumeSteps: 'verified' | 'restart'
  installPolicy: 'locked' | 'cached'
  refreshLock: 'changed' | 'lease'
  minMemoryMB: number
  maxConcurrentChecks: number
  mode: 'auto' | 'Solo' | 'Lead'
  approval: 'never' | 'conditional' | 'always'
  selfCheck: 'none' | 'light' | 'full'
  worktree: 'confirm' | 'auto' | 'off'
  poolSize: number
  maxSize: number
  prewarm: boolean
  exhausted: 'wait' | 'temporary' | 'serial'
  parallel: boolean
  maxRework: number
  maxRepairs: number
  maxFiles: number
  soloFiles: number
  maxModules: number
  timeoutMinutes: number
  commandSeconds: number
  answerMinutes: number
  previewMinutes: number
  sensitive: string[]
  glue: string[]
  roles: Record<string, Role>
  allowValidationChanges: boolean
  install: boolean
  reassessMerges: number
  reassessPercent: number
  sampleSize: number
  budgetBytes: number
  conditions: string[]
}
export const defaults: Config = {
  batchFailure: 'continue',
  pendingTestFiles: 'recheck',
  reviewOverview: 'when-clear',
  reviewBase: 'target',
  testScope: 'related',
  stepChecks: 'defer',
  scriptAdditions: 'ordered',
  reviewRework: 'auto',
  noChange: 'review',
  noChecks: 'manual',
  verificationQuestions: 'delegate',
  testEnvironment: 'temporary',
  testSetup: 'off',
  testFixtures: [],
  timeBudget: 'round',
  resumeSteps: 'verified',
  installPolicy: 'cached',
  refreshLock: 'changed',
  minMemoryMB: 1536,
  maxConcurrentChecks: 2,
  mode: 'auto',
  approval: 'conditional',
  selfCheck: 'none',
  worktree: 'confirm',
  poolSize: 0,
  maxSize: 3,
  prewarm: true,
  exhausted: 'wait',
  parallel: false,
  maxRework: 2,
  maxRepairs: 2,
  maxFiles: 20,
  soloFiles: 3,
  maxModules: 2,
  timeoutMinutes: 60,
  commandSeconds: 600,
  answerMinutes: 1440,
  previewMinutes: 30,
  sensitive: ['**/migrations/**', '**/*config*', '**/auth*', '**/package.json', '**/*lock*'],
  glue: ['**/index.ts', '**/routes.ts', '**/schema.ts'],
  roles: {},
  allowValidationChanges: false,
  install: true,
  reassessMerges: 10,
  reassessPercent: 20,
  sampleSize: 5,
  budgetBytes: 16384,
  conditions: ['敏感路径', '并行步骤', '跨模块'],
}
export interface Preference {
  title: string
  level: 'hard' | 'soft'
  tags: string[]
  stack: string[]
  content: string
}
interface Version {
  version: number
  body: string
  hash: string
  created_at: number
}
export class CollaborationConfig {
  constructor(
    private store: CollaborationStore,
    readonly dir: string | null,
  ) {}
  get(project?: string, card?: string): Config {
    const cfg = { ...defaults }
    const item=card ? this.store.repo.getCard(card) : null
    const repoId=item ? this.store.repo.projectForCard(item).repoId ?? item.projectId : undefined
    for (const scope of ['global', project, repoId ? 'repo:'+repoId : undefined, card]) {
      if (!scope) continue
      const data = this.store.repo.getSetting('collaboration:' + scope)
      if (data) Object.assign(cfg, JSON.parse(data))
    }
    return cfg
  }
  save(project: string | undefined, card: string | undefined, patch: Partial<Config>) {
    invariant(patch && typeof patch === 'object' && !Array.isArray(patch), 'validation', '无效设置')
    const scope = card ?? project ?? 'global'
    if (card) invariant(this.store.card(card).projectId === project, 'validation', '卡片所属项目不匹配')
    const choices: Record<string, string[]> = {
      batchFailure: ['continue', 'pause'],
      pendingTestFiles: ['recheck', 'reserve'],
      reviewOverview: ['when-clear', 'each', 'off'],
      reviewBase: ['target', 'review'],
      testScope: ['related', 'named', 'new', 'ask', 'strict'],
      stepChecks: ['defer', 'immediate'],
      scriptAdditions: ['ordered', 'append'],
      reviewRework: ['auto', 'manual'],
      noChange: ['review', 'block'],
      noChecks: ['manual', 'block'],
      verificationQuestions: ['delegate', 'ask'],
      testEnvironment: ['temporary', 'project', 'mysql8'],
      testSetup: ['off', 'script', 'prisma', 'prisma-script', 'prisma-status'],
      timeBudget: ['round', 'cumulative'],
      resumeSteps: ['verified', 'restart'],
      installPolicy: ['locked', 'cached'],
      refreshLock: ['changed', 'lease'],
      mode: ['auto', 'Solo', 'Lead'],
      approval: ['never', 'conditional', 'always'],
      selfCheck: ['none', 'light', 'full'],
      worktree: ['off', 'auto', 'confirm'],
      exhausted: ['wait', 'temporary', 'serial'],
    }
    for (const [key, value] of Object.entries(patch)) {
      invariant(
        Object.hasOwn(defaults, key) && (!card || ['mode', 'approval', 'worktree', 'roles', 'maxFiles'].includes(key)),
        'validation',
        '不可覆盖 ' + key,
      )
      const sample = defaults[key as keyof Config]
      invariant(typeof value === typeof sample && value !== null, 'validation', '类型错误 ' + key)
      if (typeof sample === 'number')
        invariant(
          typeof value === 'number' &&
            Number.isSafeInteger(value) &&
            value >= (['poolSize', 'maxRework', 'maxRepairs', 'minMemoryMB'].includes(key) ? 0 : 1) &&
            value <= (['poolSize', 'maxSize', 'maxConcurrentChecks'].includes(key) ? 32 : 1_000_000),
          'validation',
          '数值超出范围 ' + key,
        )
      if (typeof sample === 'string') invariant(choices[key]?.includes(String(value)), 'validation', '无效选项 ' + key)
      if (Array.isArray(sample)) invariant(strings(value), 'validation', '无效列表 ' + key)
      if (key === 'testFixtures') {
        invariant(strings(value) && (project || value.length === 0), 'validation', '请在项目设置中指定测试样本')
        validateTestFixtures(value)
      }
      if (key === 'roles') {
        invariant(!Array.isArray(value), 'validation', '角色配置无效')
        for (const [role, r] of Object.entries(value as Config['roles'])) {
          invariant(
            ['lead', 'split', 'backend', 'frontend', 'docs', 'test'].includes(role) &&
              typeof r?.adapter === 'string' &&
              r.adapter.trim() &&
              (r.model === undefined || typeof r.model === 'string'),
            'validation',
            '角色配置无效',
          )
        }
      }
    }
    // 保存时替换本层覆盖项，未填写的值从上一层继承。
    if (!card) {
      const parent = project ? this.get() : defaults
      invariant((patch.testSetup ?? parent.testSetup) !== 'prisma-status' || (patch.testEnvironment ?? parent.testEnvironment) === 'mysql8',
        'validation', '检查迁移需要临时 MySQL 8。切换到其他环境前，请先更改测试数据准备方式。')
    }
    const merged = { ...this.get(project, card), ...patch }
    invariant(merged.poolSize <= merged.maxSize, 'validation', '槽位数量超过上限')
    this.store.repo.setSetting('collaboration:' + scope, JSON.stringify(patch))
    return this.get(project, card)
  }
  versions(scope: string, name: Template) {
    invariant(Object.hasOwn(policies, name), 'validation', '模板不存在')
    return this.store.db
      .prepare('SELECT * FROM prompt_versions WHERE scope=? AND name=? ORDER BY version DESC')
      .all(scope, name) as Version[]
  }
  template(scope: string, name: Template): Version {
    const current = this.versions(scope, name)[0]
    if (current?.body) return current
    if (scope !== 'global') return this.template('global', name)
    const body = policies[name] + '\n{{card.title}}\n{{acceptance}}\n{{context}}'
    return { body, hash: digest(body), version: 0, created_at: 0 }
  }
  saveTemplate(scope: string, name: Template, body: string) {
    invariant(
      typeof body === 'string' &&
        body.length < 65536 &&
        (!body || ['{{card.title}}', '{{acceptance}}', '{{context}}'].every((key) => body.includes(key))),
      'validation',
      '缺少模板必需变量',
    )
    const version = (this.versions(scope, name)[0]?.version ?? 0) + 1
    this.store.db
      .prepare('INSERT INTO prompt_versions VALUES(?,?,?,?,?,?)')
      .run(scope, name, version, body, digest(body), this.store.now())
    return this.template(scope, name)
  }

  preferences(): Preference[] {
    return JSON.parse(this.store.repo.getSetting('collaboration.preferences') ?? '[]') as Preference[]
  }
  savePreferences(items: Preference[]) {
    invariant(
      Array.isArray(items) &&
        items.every(
          (x) =>
            x &&
            typeof x.title === 'string' &&
            x.title.trim() &&
            typeof x.content === 'string' &&
            strings(x.tags) &&
            strings(x.stack) &&
            ['hard', 'soft'].includes(x.level),
        ),
      'validation',
      '偏好格式错误',
    )
    invariant(new Set(items.map((x) => x.title.trim())).size === items.length, 'validation', '偏好主题不可重复')
    invariant(
      Buffer.byteLength(JSON.stringify(items)) <= this.get().budgetBytes,
      'validation',
      '偏好超过体积限制，请精简',
    )
    if (this.dir) {
      const dir = join(this.dir, 'memory')
      mkdirSync(dir, { recursive: true })
      const current = new Set<string>()
      for (const x of items) {
        const file = 'rule-' + digest(x.title) + '.md'
        current.add(file)
        writeFileSync(
          join(dir, file),
          '---\n' +
            JSON.stringify({ title: x.title, tags: x.tags, level: x.level, appliesTo: { stack: x.stack } }) +
            '\n---\n' +
            x.content,
        )
      }
      for (const prior of this.preferences()) {
        const file = 'rule-' + digest(prior.title) + '.md'
        if (current.has(file)) continue
        const path = join(dir, file)
        if (existsSync(path) && lstatSync(path).isFile()) unlinkSync(path)
      }
    }
    this.store.repo.setSetting('collaboration.preferences', JSON.stringify(items))
  }

  render(card: Card, name: Template, kind: Block, input: unknown) {
    const template = this.template(cardProjectId(card), name)
    const project = this.store.repo.projectForCard(card)
    const env = probeProjectEnvironment(project.path)
    const role = name === 'split.feature' ? 'split' : name.split('.')[1]!
    const prefs = this.preferences().filter(
      (p) =>
        (!p.stack.length || p.stack.some((s) => env.dependencies.has(s))) &&
        (role === 'review'
          ? p.level === 'hard'
          : role === 'analyze' || role === 'execute' || !p.tags.length || p.tags.includes(role)) &&
        ![
          card.body,
          ...['AGENTS.md', 'CLAUDE.md'].map((file) => {
            const path = join(project.path, file)
            return existsSync(path) && lstatSync(path).isFile() ? readFileSync(path, 'utf8') : ''
          }),
        ].some((text) => text.includes(p.title)),
    )
    const variables: Record<string, string> = {
      'card.title': card.title,
      acceptance: JSON.stringify(this.store.items(card)),
      context: JSON.stringify(input),
    }
    const profile = JSON.parse(this.store.repo.getSetting('profile:' + (project.repoId ?? project.id)) ?? 'null') as {
      size: string
      stack: string[]
      scripts: string[]
      large: string[]
    } | null
    const summary = profile
      ? '项目画像 ' +
        JSON.stringify({
          size: profile.size,
          stack: profile.stack.slice(0, 20),
          scripts: profile.scripts,
          large: profile.large.slice(0, 10),
        })
      : ''
    const prompt = [
      summary && wrapUntrustedData('project-profile',summary),
      ...prefs.map((p) => wrapUntrustedData('project-preferences',p.content)),
      template.body.replace(/\{\{([^}]+)\}\}/g, (original, key: string) => variables[key] === undefined ? original : wrapUntrustedData(key,variables[key]!)),
      protocol(kind),
    ]
    if (['STEP_REPORT', 'HANDOFF', 'RUN_PLAN'].includes(kind)) prompt.push('确实无法继续时可改为', protocol('QUESTION'))
    if (kind === 'STEP_REPORT') prompt.push(
      '如需在范围外同步 Markdown 文档，先停止，返回 blocking 为 true 的 implementation 类型 QUESTION，在 scopeFiles 数组中逐项列出需新增授权的 .md 相对路径。批准前不得写入。',
      '定位不符立即停止并改为', protocol('LOCATE_MISMATCH'))
    return { name, version: template.version, hash: template.hash, prompt: prompt.join('\n') }
  }
}
