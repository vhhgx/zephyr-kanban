import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaults, type GlobalSettings } from '@zephyr-kanban/core'
import SettingsDialog from '../src/components/SettingsDialog.vue'
import { api, request } from '../src/api/client.ts'
import { invalidateRuntime, invalidateSettings } from '../src/runtime-cache.ts'
import { useBoardStore } from '../src/stores/board.ts'

vi.mock('../src/api/client.ts', () => ({
  api: {
    settings: vi.fn(),
    updateSettings: vi.fn(),
    runtime: vi.fn(),
    authStatus: vi.fn(),
    tokens: vi.fn(),
    createToken: vi.fn(),
    revokeToken: vi.fn(),
    logout: vi.fn(),
    adapterModels: vi.fn(),
    routingDecisions: vi.fn(),
  },
  request: vi.fn(),
}))

function createBaseSettings(overrides: Partial<GlobalSettings> = {}): GlobalSettings {
  return {
    codexSandbox: null,
    defaultAdapter: 'codex',
    gitSplitGranularity: 'feature',
    gitGuideDismissed: false,
    worktreeRetention: 'keep',
    acceptancePolicy: 'guided',
    assistantMemory: { enabled: true, reserveMB: 3072, maxMB: 6144 },
    branchMerge: { timing: 'on-acceptance', method: 'rebase-merge', cleanup: 'keep' },
    defaultPermissionModes: { codex: 'workspace-write', claude: 'acceptEdits' },
    defaultModels: { codex: 'gpt-5.4', claude: 'claude-sonnet-4-6' },
    defaultThinkingEfforts: { codex: 'high' },
    preferredFont: null,
    gitAutoCommitNonWorktree: false,
    gitCommitTemplate: '{type}({scope}): {title}',
    terminalFontFamily: 'JetBrains Mono',
    terminalFontSize: 13,
    terminalLineHeight: 130,
    terminalCursorStyle: 'block',
    terminalCursorBlink: true,
    orchestrationEnabled: true,
    orchestrationAllowDangerousPermissionModes: false,
    masterAdapter: 'claude',
    masterModel: 'claude-opus-4-6',
    orchestrationMaxWorkers: 3,
    orchestrationTimeoutMinutes: 60,
    purposeRoutings: { development: { adapter: 'codex', model: 'gpt-5.4' } },
    difficultyConfigs: { standard: { adapter: 'codex', model: 'gpt-5.4', timeoutMinutes: 45 } },
    dailyTokenLimit: null,
    overLimitBehavior: 'reject',
    decisionRetentionDays: 90,
    writeClassByPurpose: {},
    docWriteScopes: ['docs/**'],
    systemPrompt: '默认中文输出',
    promptProfiles: [
      {
        id: 'p1',
        name: 'Vue 3 规范',
        enabled: true,
        matchDeps: ['vue'],
        matchFiles: ['vite.config.ts'],
        content: '使用 Composition API',
      },
    ],
    autoLoadRepoRules: true,
    autoInjectEnvironment: true,
    ...overrides,
  }
}

let currentSettings: GlobalSettings

beforeEach(() => {
  setActivePinia(createPinia())
  invalidateSettings()
  invalidateRuntime()
  currentSettings = createBaseSettings()

  const boardStore = useBoardStore()
  boardStore.projects = [
    { id: 'proj-1', name: 'cookbook', path: '/tmp/cookbook', createdAt: 1, updatedAt: 1 } as never,
  ]

  vi.mocked(api.settings).mockImplementation(async () => structuredClone(currentSettings))
  vi.mocked(api.updateSettings).mockImplementation(async patch => {
    currentSettings = { ...currentSettings, ...patch } as GlobalSettings
    return structuredClone(currentSettings)
  })
  vi.mocked(api.runtime).mockResolvedValue({
    assistantMemoryIsolation: true,
    defaultAdapter: 'codex',
    adapters: [
      { type: 'codex', available: true, version: '1.0', permissionModes: ['read-only', 'workspace-write', 'danger-full-access'], defaultPermissionMode: 'workspace-write' },
      { type: 'claude', available: true, version: '2.0', permissionModes: ['plan', 'acceptEdits', 'bypassPermissions'], defaultPermissionMode: 'acceptEdits' },
    ],
  } as never)
  vi.mocked(api.authStatus).mockResolvedValue({ configured: false, authenticated: true, loopback: true } as never)
  vi.mocked(api.tokens).mockResolvedValue([])
  vi.mocked(api.adapterModels).mockImplementation(async type => ({
    adapterType: type,
    models: type === 'claude'
      ? [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', isDefault: true }]
      : [{ id: 'gpt-5.4', label: 'GPT-5.4', isDefault: true }],
    source: 'preset',
    supportedEfforts: ['low', 'medium', 'high'],
  }))
  vi.mocked(api.routingDecisions).mockResolvedValue([
    {
      id: 'rd-1',
      projectId: 'proj-1',
      cardId: 'c-1',
      purpose: 'development',
      difficulty: 'standard',
      mode: 'rule',
      adapter: 'codex',
      model: 'gpt-5.4',
      latencyMs: 12,
      createdAt: Date.now(),
    } as never,
  ])
  vi.mocked(request).mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.startsWith('/api/v1/collaboration/templates/')) {
      return {
        current: { version: 1, body: '{{card.title}}\n{{acceptance}}\n{{context}}', hash: 'h1', created_at: Date.now() },
        versions: [],
      }
    }
    if (path.startsWith('/api/v1/collaboration/config')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      return { ...structuredClone(defaults), ...body }
    }
    if (path.startsWith('/api/v1/collaboration')) {
      return {
        config: structuredClone(defaults),
        overrides: path.includes('project=proj-1') ? { approval: 'always' } : {},
        adapters: [{ type: 'codex', level: 'A' }, { type: 'claude', level: 'A' }],
        templates: ['solo.execute', 'lead.analyze'],
      }
    }
    return {}
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(SettingsDialog, {
    props,
    global: { stubs: { Teleport: true } },
  })
}

describe('SettingsDialog (unified centered modal)', () => {
  it('explains the startup-only fallback and disables only the hard cap without isolation', async () => {
    vi.mocked(api.runtime).mockResolvedValueOnce({ ...(await api.runtime()), assistantMemoryIsolation: false })
    const wrapper = mountDialog()
    await flushPromises()
    const guard = wrapper.get('#sec-assistant-memory')
    expect(guard.text()).toContain('仅支持启动前检查')
    expect(guard.get('input[aria-label="系统预留内存"]').attributes('disabled')).toBeUndefined()
    expect(guard.get('input[aria-label="单轮内存上限"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('controls assistant memory independently of card verification and locks it in project scope', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    const guard = wrapper.get('#sec-assistant-memory')
    const toggle = guard.get('[role="switch"]')
    expect(toggle.attributes('aria-checked')).toBe('true')
    const reserve = guard.get('input[aria-label="系统预留内存"]')
    const limit = guard.get('input[aria-label="单轮内存上限"]')
    await reserve.setValue('4096')
    await flushPromises()
    await limit.setValue('5120')
    await flushPromises()
    expect(currentSettings.assistantMemory).toEqual({ enabled: true, reserveMB: 4096, maxMB: 5120 })
    await limit.setValue('5')
    expect(guard.text()).toContain('512')
    expect(currentSettings.assistantMemory.maxMB).toBe(5120)
    await toggle.trigger('click')
    await flushPromises()
    expect(currentSettings.assistantMemory.enabled).toBe(false)
    expect(reserve.attributes('disabled')).toBeDefined()
    await wrapper.get('select[aria-label="选择配置作用域"]').setValue('proj-1')
    await flushPromises()
    expect(toggle.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('configures individual CLI parameters without modifying the global defaultAdapter', async () => {
    const wrapper = mountDialog()
    await flushPromises()

    // 切换到 Claude Code 独立配置标签
    const claudeTab = wrapper.findAll('.sc-cli-pill').find(b => b.text().includes('Claude Code'))!
    await claudeTab.trigger('click')
    await flushPromises()

    const modelInput = wrapper.get('input[aria-label="Claude Code 默认模型"]')
    await modelInput.setValue('claude-opus-4-6')
    await modelInput.trigger('change')
    await flushPromises()

    // 仅增量提交 defaultModels，不改 defaultAdapter
    expect(api.updateSettings).toHaveBeenCalledWith({
      defaultModels: { codex: 'gpt-5.4', claude: 'claude-opus-4-6' },
    })
    expect(currentSettings.defaultAdapter).toBe('codex')
    wrapper.unmount()
  })

  it('switches to project scope, displays overrides, and allows resetting a single override', async () => {
    const wrapper = mountDialog({ initialTab: 'orchestration' })
    await flushPromises()

    const scopeSelect = wrapper.get('select[aria-label="选择配置作用域"]')
    await scopeSelect.setValue('proj-1')
    await flushPromises()

    expect(wrapper.get('.sc-scope-badge').text()).toContain('覆盖 1 项')
    expect(wrapper.text()).toContain('恢复继承')

    const resetBtn = wrapper.findAll('.sc-reset-link').find(b => b.text() === '恢复继承')!
    await resetBtn.trigger('click')
    await flushPromises()

    expect(request).toHaveBeenCalledWith('/api/v1/collaboration/config?project=proj-1', {
      method: 'PUT',
      body: JSON.stringify({}),
    })
    expect(wrapper.get('.sc-scope-badge').text()).toContain('全继承')
    wrapper.unmount()
  })

  it('saves the overview policy and isolated test environment at the selected scope only', async () => {
    const wrapper = mountDialog({ initialTab: 'orchestration' })
    await flushPromises()
    const select = (name: string) => wrapper.get('select[aria-label="' + name + '"]')
    await select('待审批计划共用测试文件').setValue('reserve')
    await flushPromises()
    expect(request).toHaveBeenCalledWith('/api/v1/collaboration/config', {
      method: 'PATCH', body: JSON.stringify({ pendingTestFiles: 'reserve' }),
    })
    await select('项目审查后的知识提案').setValue('off')
    await flushPromises()
    expect(request).toHaveBeenCalledWith('/api/v1/collaboration/config', {
      method: 'PATCH', body: JSON.stringify({ reviewOverview: 'off' }),
    })
    expect(wrapper.find('[aria-label="工作树测试样本"]').exists()).toBe(false)
    await select('选择配置作用域').setValue('proj-1')
    await flushPromises()
    const migrationOption = () => select('测试数据准备').get<HTMLOptionElement>('option[value="prisma-status"]').element
    expect(migrationOption().disabled).toBe(true)
    await select('测试环境').setValue('mysql8')
    await flushPromises()
    expect(migrationOption().disabled).toBe(false)
    await select('测试数据准备').setValue('prisma-status')
    await flushPromises()
    expect(wrapper.text()).toContain('prisma migrate status')
    await wrapper.get('textarea[aria-label="工作树测试样本"]').setValue('demo.json\n\nsample.json')
    await flushPromises()
    expect(request).toHaveBeenCalledWith('/api/v1/collaboration/config?project=proj-1', {
      method: 'PUT', body: JSON.stringify({ approval: 'always', testEnvironment: 'mysql8', testSetup: 'prisma-status', testFixtures: ['demo.json', 'sample.json'] }),
    })
    wrapper.unmount()
  })

  it('uses explicit save for system prompt and guards closing when dirty', async () => {
    const wrapper = mountDialog({ initialTab: 'prompts' })
    await flushPromises()

    // 技术栈模板默认折叠，点击编辑才展开
    expect(wrapper.find('.sc-profile-card.is-collapsed').exists()).toBe(true)

    const textarea = wrapper.get('textarea[aria-label="全局系统提示词"]')
    await textarea.setValue('新的全局系统提示词内容')
    expect(api.updateSettings).not.toHaveBeenCalled()

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await wrapper.get('button[aria-label="关闭设置"]').trigger('click')
    expect(confirmSpy).toHaveBeenCalled()
    expect(wrapper.emitted('close')).toBeUndefined()

    const saveBtn = wrapper.findAll('button').find(b => b.text().trim() === '保存提示词')!
    await saveBtn.trigger('click')
    await flushPromises()

    expect(api.updateSettings).toHaveBeenCalledWith({ systemPrompt: '新的全局系统提示词内容' })
    wrapper.unmount()
  })

  it('converts intuitive lineHeight multiplier and legacy percentage inputs cleanly', async () => {
    const wrapper = mountDialog({ initialTab: 'appearance' })
    await flushPromises()

    const lhInput = wrapper.get('input[aria-label="终端行高"]')
    expect((lhInput.element as HTMLInputElement).value).toBe('1.3')

    // 输入旧版百分数 120 自动转成 1.2 并落库 120
    await lhInput.setValue('120')
    await lhInput.trigger('change')
    await flushPromises()

    expect((lhInput.element as HTMLInputElement).value).toBe('1.2')
    expect(api.updateSettings).toHaveBeenCalledWith({ terminalLineHeight: 120 })
    wrapper.unmount()
  })

  it('supports cross-category live search and opens the decoupled routing log drawer', async () => {
    const wrapper = mountDialog()
    await flushPromises()

    const search = wrapper.get('input[aria-label="搜索设置项"]')
    await search.setValue('令牌')
    expect(wrapper.text()).toContain('API 访问令牌与登录会话')

    await wrapper.findAll('button').find(b => b.text().trim() === '前往配置')!.trigger('click')
    expect(wrapper.get('.sc-main-title').text()).toBe('安全与令牌')

    await wrapper.findAll('.sc-sidebar-ext-btn').find(b => b.text().includes('路由决策日志'))!.trigger('click')
    await flushPromises()

    expect(api.routingDecisions).toHaveBeenCalled()
    expect(wrapper.get('.sc-log-drawer').text()).toContain('gpt-5.4')
    wrapper.unmount()
  })
})
