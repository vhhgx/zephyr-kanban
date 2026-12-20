import { LocalNotifications } from '@capacitor/local-notifications'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import {
  createIcons,
  Bell,
  Bot,
  Check,
  CircleStop,
  ListChecks,
  LogOut,
  Maximize2,
  Minimize2,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  TerminalSquare,
  Wind,
  X,
} from 'lucide'
import type {
  ApprovalNotification,
  ConnectionSettings,
  MobileCardDetail,
  MobileBoard,
  MobileProject,
  MobileRuntime,
} from './api.js'
import { MobileApi } from './api.js'
import { biometricAvailable, clearSettings, clearTerminalSessions, loadSettings, loadTerminalSessions, saveSettings, saveTerminalSessions, unlockWithBiometrics } from './storage.js'
import './style.css'

type AppTab = 'approvals' | 'agent' | 'terminal'

interface TerminalSession {
  readonly id: string
  readonly projectId: string
  readonly socket: WebSocket
  readonly chunks: string[]
  sessionId?: string
  terminal: Terminal | null
  fitAddon?: FitAddon | undefined
  resizeObserver?: ResizeObserver | undefined
}

interface AgentWorkspace {
  readonly id: string
  projectId: string
  cardId: string
  adapterType: string
  permissionMode: string
  lines: string[]
  socket: WebSocket | null
}

const root = document.querySelector<HTMLDivElement>('#app')!
let api: MobileApi | null = null
let settings: ConnectionSettings | null = null
let notifications: readonly ApprovalNotification[] = []
let board: MobileBoard = { projects: [], cards: [] }
let runtime: MobileRuntime = { defaultAdapter: '', adapters: [] }
let notificationSocket: WebSocket | null = null
let reconnectNotifications = false
let knownNotificationIds = new Set<string>()
let activeTab: AppTab = 'approvals'
let approvalCardId = ''
let approvalDetail: MobileCardDetail | null = null
let approvalLoading = false
let approvalError = ''
let agentWorkspaces: AgentWorkspace[] = []
let activeAgentId = ''
let terminalSessions: TerminalSession[] = []
let activeTerminalId = ''
let toolExpanded = false
// 输入草稿缓存：通知推送触发 appView 全量重渲染时保留未发送的文本。
const draftCache = new Map<string, string>()

function captureDrafts(): void {
  root.querySelectorAll<HTMLTextAreaElement>('[data-feedback]').forEach(area => draftCache.set(`feedback:${area.dataset.feedback}`, area.value))
  root.querySelectorAll<HTMLTextAreaElement>('[data-comment]').forEach(area => draftCache.set(`comment:${area.dataset.comment}`, area.value))
  const detail = root.querySelector<HTMLTextAreaElement>('[data-detail-feedback]')
  if (detail !== null && approvalCardId !== '') draftCache.set(`detail:${approvalCardId}`, detail.value)
}

function restoreDrafts(): void {
  root.querySelectorAll<HTMLTextAreaElement>('[data-feedback]').forEach(area => {
    const value = draftCache.get(`feedback:${area.dataset.feedback}`)
    if (value !== undefined) area.value = value
  })
  root.querySelectorAll<HTMLTextAreaElement>('[data-comment]').forEach(area => {
    const value = draftCache.get(`comment:${area.dataset.comment}`)
    if (value !== undefined) area.value = value
  })
  const detail = root.querySelector<HTMLTextAreaElement>('[data-detail-feedback]')
  if (detail !== null) {
    const value = draftCache.get(`detail:${approvalCardId}`)
    if (value !== undefined) detail.value = value
  }
}

function clearDrafts(cardId: string): void {
  draftCache.delete(`feedback:${cardId}`)
  draftCache.delete(`comment:${cardId}`)
  draftCache.delete(`detail:${cardId}`)
}

function icons(): void {
  createIcons({ icons: { Bell, Bot, Check, CircleStop, ListChecks, LogOut, Maximize2, Minimize2, MessageSquare, Plus, RotateCcw, Send, ShieldCheck, TerminalSquare, Wind, X } })
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]!)
}

function agentLineMarkup(lines: readonly string[]): string {
  return lines.map((line, index) => `<article class="mobile-agent-bubble ${line.trimStart().startsWith('>') ? 'user' : 'assistant'}" data-line-index="${index}">${escapeHtml(line.trim())}</article>`).join('')
}

function loginView(error = ''): void {
  disposeMountedTerminals()
  root.innerHTML = `
    <main class="login-screen">
      <section class="login-panel">
        <header><i data-lucide="wind"></i><div><span>ZEPHYR / MOBILE</span><h1>连接开发工作流</h1></div></header>
        <form id="login-form">
          <label>服务器地址<input name="serverUrl" type="url" inputmode="url" placeholder="https://kanban.example.com" required></label>
          <label>访问令牌<input name="token" type="password" autocomplete="off" required></label>
          <label class="toggle-row"><input name="biometric" type="checkbox"><span>启动时使用生物识别解锁</span></label>
          ${error === '' ? '' : `<p class="error" role="alert">${escapeHtml(error)}</p>`}
          <button type="submit"><i data-lucide="shield-check"></i>验证并保存</button>
        </form>
      </section>
    </main>`
  icons()
  root.querySelector<HTMLFormElement>('#login-form')?.addEventListener('submit', event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget as HTMLFormElement)
    void connect({
      serverUrl: String(data.get('serverUrl') ?? ''),
      token: String(data.get('token') ?? ''),
      biometric: data.get('biometric') === 'on',
    }, true)
  })
}

function appView(error = ''): void {
  disposeMountedTerminals()
  captureDrafts()
  const title = activeTab === 'approvals' ? '待审批' : activeTab === 'agent' ? 'Agent GUI' : '项目终端'
  root.innerHTML = `
    <main class="app-screen">
      <header class="topbar"><div><span>ZEPHYR / MOBILE</span><h1>${title}</h1></div><button id="logout" class="icon-button" type="button" aria-label="退出登录"><i data-lucide="log-out"></i></button></header>
      ${error === '' ? '' : `<p class="error app-error" role="alert">${escapeHtml(error)}</p>`}
      <section class="mobile-workspace">${activeTab === 'approvals' ? approvalView() : `<div class="mobile-board-surface">${approvalView()}</div><section class="mobile-tool-sheet ${toolExpanded ? 'expanded' : ''}"><header class="mobile-tool-sheet-header"><strong>${activeTab === 'agent' ? 'Agent GUI' : '项目终端'}</strong><div><button type="button" data-expand-tool aria-label="${toolExpanded ? '还原半屏' : '展开为完整页面'}"><i data-lucide="${toolExpanded ? 'minimize-2' : 'maximize-2'}"></i></button><button type="button" data-close-tool aria-label="返回看板"><i data-lucide="x"></i></button></div></header>${activeTab === 'agent' ? agentView() : terminalView()}</section>`}</section>
      <nav class="bottom-nav" aria-label="移动端主导航">
        <button data-tab="approvals" class="${activeTab === 'approvals' ? 'active' : ''}"><i data-lucide="list-checks"></i><span>审批</span>${notifications.length ? `<b>${notifications.length}</b>` : ''}</button>
        <button data-tab="agent" class="${activeTab === 'agent' ? 'active' : ''}"><i data-lucide="bot"></i><span>Agent</span></button>
        <button data-tab="terminal" class="${activeTab === 'terminal' ? 'active' : ''}"><i data-lucide="terminal-square"></i><span>终端</span>${terminalSessions.length ? `<b>${terminalSessions.length}</b>` : ''}</button>
      </nav>
    </main>`
  icons()
  restoreDrafts()
  bindCommon()
  if (activeTab === 'approvals') bindApprovals()
  if (activeTab === 'agent') bindAgent()
  if (activeTab === 'terminal') bindTerminal()
}

function approvalView(): string {
  if (approvalCardId !== '') return approvalDetailView()
  return `<section class="status-strip"><i data-lucide="bell"></i><strong>${notifications.length}</strong><span>项需要人工决定</span></section>
    <section class="approval-feed">${notifications.length === 0
      ? '<div class="empty"><i data-lucide="check"></i><strong>当前没有待审批卡片</strong></div>'
      : notifications.map(cardMarkup).join('')}</section>`
}

function cardMarkup(item: ApprovalNotification): string {
  const card = item.card
  const cardId = escapeHtml(card.id)
  return `<article class="approval-item" data-card-id="${cardId}">
    <header><span>${item.kind === 'acceptance' ? '人工验收' : '文档审阅'}</span><small>${escapeHtml(item.projectName)}</small></header>
    <button class="approval-title" type="button" data-open-card="${cardId}"><h2>${escapeHtml(card.title)}</h2></button>
    ${card.body === '' ? '' : `<p>${escapeHtml(card.body)}</p>`}
    ${card.acceptanceCriteria === '' ? '' : `<section><strong>验收标准</strong><p>${escapeHtml(card.acceptanceCriteria)}</p></section>`}
    <textarea data-feedback="${cardId}" rows="2" placeholder="驳回时填写返工意见"></textarea>
    <div class="decision-actions"><button class="reject" type="button" data-reject="${cardId}"><i data-lucide="rotate-ccw"></i>驳回</button>
      ${item.kind === 'acceptance' ? `<button class="approve" type="button" data-open-card="${cardId}">查看验收</button>`
        : `<button class="approve" type="button" data-approve="${cardId}"><i data-lucide="check"></i>通过</button>`}</div>
    <details><summary><i data-lucide="message-square"></i>给 Agent 补充指令</summary><textarea data-comment="${cardId}" rows="3" placeholder="输入补充指令"></textarea><button class="send" type="button" data-send="${cardId}"><i data-lucide="send"></i>发送并继续</button></details>
  </article>`
}

function approvalDetailView(): string {
  if (approvalLoading) return '<div class="detail-loading"><i data-lucide="rotate-ccw"></i><strong>正在读取卡片详情</strong></div>'
  if (approvalError !== '') return `<div class="detail-loading"><strong>无法读取卡片详情</strong><p class="error">${escapeHtml(approvalError)}</p><button type="button" data-retry-card="${escapeHtml(approvalCardId)}">重试</button></div>`
  const detail = approvalDetail
  if (detail === null) return '<div class="detail-loading"><strong>卡片不存在或已处理</strong></div>'
  const card = detail.card
  const { trial, error, choice, automatic } = detail.delivery ?? {}
  const needsTrial = trial && !trial.receipt
  const label = choice ? '通过，暂不合并' : automatic ? '通过并尝试合并' : '通过'
  return `<section class="approval-detail" data-card-detail="${escapeHtml(card.id)}">
    <header class="detail-toolbar"><button type="button" data-back-approvals><i data-lucide="rotate-ccw"></i>返回审批</button><span>${escapeHtml(card.type)}</span></header>
    <article class="detail-paper">
      <header><small>${escapeHtml(card.columnKey)}</small><h2>${escapeHtml(card.title)}</h2></header>
      ${card.body === '' ? '' : `<section><h3>正文</h3><p class="preserve">${escapeHtml(card.body)}</p></section>`}
      ${card.acceptanceCriteria === '' ? '' : `<section><h3>验收标准</h3><p class="preserve">${escapeHtml(card.acceptanceCriteria)}</p></section>`}
      <section><h3>Checklist <span>${detail.checklist.filter(item => item.completed).length}/${detail.checklist.length}</span></h3>${detail.checklist.length === 0 ? '<p class="muted">暂无 Checklist</p>' : `<ol class="mobile-checklist">${detail.checklist.map(item => `<li class="${item.completed ? 'completed' : ''}"><i data-lucide="${item.completed ? 'check' : 'list-checks'}"></i>${escapeHtml(item.title)}</li>`).join('')}</ol>`}</section>
      ${detail.subtasks.length === 0 ? '' : `<section><h3>子任务 <span>${detail.subtasks.length}</span></h3><ol class="mobile-subtasks">${detail.subtasks.map(item => `<li><strong>${escapeHtml(item.title)}</strong><small>${item.checklist.filter(check => check.completed).length}/${item.checklist.length} Checklist</small></li>`).join('')}</ol></section>`}
      <section><h3>评论 <span>${detail.comments.length}</span></h3>${detail.comments.length === 0 ? '<p class="muted">暂无评论</p>' : `<ol class="mobile-comments">${detail.comments.map(item => `<li><header><strong>${escapeHtml(item.author)}</strong><time>${escapeHtml(new Date(item.createdAt).toLocaleString())}</time></header><p class="preserve">${escapeHtml(item.body)}</p></li>`).join('')}</ol>`}</section>
      ${trial ? `<section><h3>试运行 · ${escapeHtml(trial.branch || '项目目录')} ${escapeHtml(trial.head?.slice(0,8) || '')}</h3>
        <p>${trial.receipt ? '已记录试用 · ' + escapeHtml(trial.receipt.note) : '请在电脑看板中打开本卡，启动验收版并记录试用结果。'}</p></section>` : ''}
      ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
      <textarea data-detail-feedback rows="3" placeholder="驳回时填写返工意见"></textarea>
      <div class="decision-actions"><button class="reject" type="button" data-detail-reject="${escapeHtml(card.id)}"><i data-lucide="rotate-ccw"></i>驳回返工</button>
        ${error || needsTrial ? '<button type="button" data-retry-card>刷新验收状态</button>'
          : `<button class="approve" type="button" data-detail-approve="${escapeHtml(card.id)}"><i data-lucide="check"></i>${label}</button>`}</div>
    </article>
  </section>`
}

function projectOptions(selected: string): string {
  return board.projects.map(project => `<option value="${escapeHtml(project.id)}" ${project.id === selected ? 'selected' : ''}>${escapeHtml(project.name)} · ${escapeHtml(project.path)}</option>`).join('')
}

function cardsForProject(projectId: string) {
  return board.cards.filter(card => card.projectId === projectId && card.mode !== 'work')
}

function preferredPermissionMode(adapterType: string): string {
  const adapter = runtime.adapters.find(item => item.type === adapterType)
  if (adapter === undefined) return ''
  return [adapter.defaultPermissionMode, 'workspace-write', 'acceptEdits', 'default']
    .find((mode): mode is string => mode !== null && adapter.permissionModes.includes(mode))
    ?? adapter.permissionModes[0]
    ?? ''
}

function agentView(): string {
  const active = agentWorkspaces.find(item => item.id === activeAgentId)
  const cards = cardsForProject(active?.projectId ?? '')
  const adapter = runtime.adapters.find(item => item.type === active?.adapterType)
  return `<section class="agent-mobile">
    <form id="new-agent" class="new-agent"><select name="projectId" required aria-label="选择项目"><option value="" selected disabled>请选择项目</option>${projectOptions('')}</select><button type="submit"><i data-lucide="plus"></i>新 Agent</button></form>
    <nav class="agent-tabs">${agentWorkspaces.map((workspace, index) => {
      const project = board.projects.find(item => item.id === workspace.projectId)
      return `<button type="button" data-agent="${escapeHtml(workspace.id)}" class="${workspace.id === activeAgentId ? 'active' : ''}">${escapeHtml(project?.name ?? 'project')} A${index + 1}</button>`
    }).join('')}</nav>
    ${active === undefined ? '<div class="agent-empty"><i data-lucide="bot"></i><strong>选择项目并创建 Agent 工作区</strong></div>' : `
      <div class="agent-session-bar"><code>${escapeHtml(board.projects.find(item => item.id === active.projectId)?.path ?? '')}</code><button id="close-agent" type="button" aria-label="关闭当前 Agent 工作区"><i data-lucide="x"></i></button></div>
      <div class="mobile-form-grid">
        <label>项目 / cwd<select id="agent-project">${projectOptions(active.projectId)}</select></label>
        <label>卡片<select id="agent-card">${cards.map(card => `<option value="${escapeHtml(card.id)}" ${card.id === active.cardId ? 'selected' : ''}>${card.type === 'project' ? '项目审查' : escapeHtml(card.title)}</option>`).join('')}</select></label>
        <label>CLI Agent<select id="agent-adapter">${runtime.adapters.map(item => `<option value="${escapeHtml(item.type)}" ${item.type === active.adapterType ? 'selected' : ''} ${item.available ? '' : 'disabled'}>${escapeHtml(item.type)} · ${item.available ? escapeHtml(item.version ?? 'ready') : '未安装'}</option>`).join('')}</select></label>
        <label>权限模式<select id="agent-permission">${(adapter?.permissionModes ?? []).map(mode => `<option value="${escapeHtml(mode)}" ${mode === active.permissionMode ? 'selected' : ''}>${escapeHtml(mode)}</option>`).join('')}</select></label>
      </div>
      <div id="agent-output" class="mobile-agent-output">${agentLineMarkup(active.lines)}</div>
      <form id="agent-form" class="agent-mobile-composer"><textarea name="instruction" rows="4" placeholder="给所选卡片发送指令并启动/继续会话" required></textarea><div><button id="stop-agent" class="danger-button" type="button"><i data-lucide="circle-stop"></i>停止</button><button type="submit"><i data-lucide="send"></i>发送并执行</button></div></form>`}
  </section>`
}

function terminalView(): string {
  const active = terminalSessions.find(item => item.id === activeTerminalId)
  return `<section class="terminal-mobile">
    <form id="new-terminal" class="new-terminal"><select name="projectId" required aria-label="选择项目"><option value="" selected disabled>请选择项目</option>${projectOptions('')}</select><button type="submit"><i data-lucide="plus"></i>新终端</button></form>
    <nav class="terminal-tabs">${terminalSessions.map((session, index) => {
      const project = board.projects.find(item => item.id === session.projectId)
      return `<button type="button" data-terminal="${escapeHtml(session.id)}" class="${session.id === activeTerminalId ? 'active' : ''}">${escapeHtml(project?.name ?? 'project')} ${index + 1}</button>`
    }).join('')}</nav>
    ${active === undefined ? '<div class="terminal-empty"><i data-lucide="terminal-square"></i><strong>选择项目并创建终端</strong></div>' : `<div class="terminal-session-bar"><code>${escapeHtml(board.projects.find(item => item.id === active.projectId)?.path ?? '')}</code><button id="close-terminal" type="button" aria-label="关闭当前终端"><i data-lucide="x"></i></button></div><div id="terminal-host" class="mobile-terminal-host"></div>`}
  </section>`
}

function bindCommon(): void {
  root.querySelector<HTMLButtonElement>('#logout')?.addEventListener('click', () => { void logout() })
  root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => button.addEventListener('click', () => {
    activeTab = button.dataset.tab as AppTab
    toolExpanded = false
    appView()
  }))
  root.querySelector<HTMLButtonElement>('[data-expand-tool]')?.addEventListener('click', () => {
    toolExpanded = !toolExpanded
    appView()
  })
  root.querySelector<HTMLButtonElement>('[data-close-tool]')?.addEventListener('click', () => {
    activeTab = 'approvals'
    toolExpanded = false
    appView()
  })
}

function bindApprovals(): void {
  root.querySelectorAll<HTMLButtonElement>('[data-open-card]').forEach(button => button.addEventListener('click', () => {
    void openApprovalCard(button.dataset.openCard ?? '')
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-approve]').forEach(button => button.addEventListener('click', () => {
    const cardId = button.dataset.approve
    if (cardId) void approve(cardId)
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-reject]').forEach(button => button.addEventListener('click', () => {
    const cardId = button.dataset.reject
    if (!cardId) return
    const feedback = Array.from(root.querySelectorAll<HTMLTextAreaElement>('[data-feedback]')).find(area => area.dataset.feedback === cardId)?.value ?? ''
    void reject(cardId, feedback)
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-send]').forEach(button => button.addEventListener('click', () => {
    const cardId = button.dataset.send
    if (!cardId) return
    const comment = Array.from(root.querySelectorAll<HTMLTextAreaElement>('[data-comment]')).find(area => area.dataset.comment === cardId)?.value ?? ''
    void sendComment(cardId, comment)
  }))
  root.querySelector<HTMLButtonElement>('[data-back-approvals]')?.addEventListener('click', () => {
    approvalCardId = ''
    approvalDetail = null
    approvalError = ''
    appView()
  })
  root.querySelector<HTMLButtonElement>('[data-retry-card]')?.addEventListener('click', () => { void loadApprovalCard(approvalCardId) })
  root.querySelector<HTMLButtonElement>('[data-detail-approve]')?.addEventListener('click', () => { void approve(approvalCardId) })
  root.querySelector<HTMLButtonElement>('[data-detail-reject]')?.addEventListener('click', () => {
    void reject(approvalCardId, root.querySelector<HTMLTextAreaElement>('[data-detail-feedback]')?.value ?? '')
  })
}

async function openApprovalCard(cardId: string): Promise<void> {
  if (cardId === '') return
  activeTab = 'approvals'
  approvalCardId = cardId
  approvalDetail = null
  approvalError = ''
  approvalLoading = true
  appView()
  await loadApprovalCard(cardId)
}

async function loadApprovalCard(cardId: string): Promise<void> {
  if (api === null || cardId === '') return
  approvalLoading = true
  approvalError = ''
  if (approvalCardId === cardId) appView()
  try {
    const detail = await api.card(cardId)
    if (approvalCardId === cardId) approvalDetail = detail
  } catch (cause) {
    if (approvalCardId === cardId) approvalError = cause instanceof Error ? cause.message : '无法读取卡片详情'
  } finally {
    if (approvalCardId === cardId) { approvalLoading = false; appView() }
  }
}

function bindAgent(): void {
  root.querySelector<HTMLFormElement>('#new-agent')?.addEventListener('submit', event => {
    event.preventDefault()
    const projectId = String(new FormData(event.currentTarget as HTMLFormElement).get('projectId') ?? '')
    if (projectId) createAgentWorkspace(projectId)
  })
  root.querySelectorAll<HTMLButtonElement>('[data-agent]').forEach(button => button.addEventListener('click', () => {
    const agentId = button.dataset.agent
    if (!agentId) return
    activeAgentId = agentId
    appView()
  }))
  root.querySelector<HTMLButtonElement>('#close-agent')?.addEventListener('click', closeActiveAgent)
  root.querySelector<HTMLSelectElement>('#agent-project')?.addEventListener('change', event => {
    const active = activeAgentWorkspace()
    if (active === undefined) return
    active.projectId = (event.target as HTMLSelectElement).value
    active.cardId = cardsForProject(active.projectId)[0]?.id ?? ''
    connectAgentEvents(active)
    appView()
  })
  root.querySelector<HTMLSelectElement>('#agent-card')?.addEventListener('change', event => {
    const active = activeAgentWorkspace()
    if (active !== undefined) active.cardId = (event.target as HTMLSelectElement).value
  })
  root.querySelector<HTMLSelectElement>('#agent-adapter')?.addEventListener('change', event => {
    const active = activeAgentWorkspace()
    if (active === undefined) return
    active.adapterType = (event.target as HTMLSelectElement).value
    active.permissionMode = preferredPermissionMode(active.adapterType)
    appView()
  })
  root.querySelector<HTMLSelectElement>('#agent-permission')?.addEventListener('change', event => {
    const active = activeAgentWorkspace()
    if (active !== undefined) active.permissionMode = (event.target as HTMLSelectElement).value
  })
  root.querySelector<HTMLFormElement>('#agent-form')?.addEventListener('submit', event => {
    event.preventDefault()
    const instruction = String(new FormData(event.currentTarget as HTMLFormElement).get('instruction') ?? '')
    void runAgent(instruction)
  })
  root.querySelector<HTMLButtonElement>('#stop-agent')?.addEventListener('click', () => { void stopAgent() })
}

function bindTerminal(): void {
  root.querySelector<HTMLFormElement>('#new-terminal')?.addEventListener('submit', event => {
    event.preventDefault()
    const projectId = String(new FormData(event.currentTarget as HTMLFormElement).get('projectId') ?? '')
    if (projectId) createTerminal(projectId)
  })
  root.querySelectorAll<HTMLButtonElement>('[data-terminal]').forEach(button => button.addEventListener('click', () => {
    const terminalId = button.dataset.terminal
    if (!terminalId) return
    activeTerminalId = terminalId
    appView()
  }))
  root.querySelector<HTMLButtonElement>('#close-terminal')?.addEventListener('click', closeActiveTerminal)
  mountActiveTerminal()
}

async function connect(next: ConnectionSettings, persist: boolean): Promise<void> {
  try {
    const candidate = new MobileApi(next.serverUrl, next.token)
    const [nextNotifications, nextBoard, nextRuntime] = await Promise.all([candidate.notifications(), candidate.board(), candidate.runtime()])
    notifications = nextNotifications
    board = nextBoard
    runtime = nextRuntime
    approvalCardId = ''
    approvalDetail = null
    approvalError = ''
    api = candidate
    settings = next
    if (persist) await saveSettings(next)
    const persistedTerminals = await loadTerminalSessions()
    disposeMountedTerminals()
    for (const session of terminalSessions) session.socket.close()
    terminalSessions = []
    activeTerminalId = ''
    for (const item of persistedTerminals) {
      if (item.serverUrl.replace(/\/+$/, '') === next.serverUrl.replace(/\/+$/, '') && board.projects.some(project => project.id === item.projectId)) {
        createTerminal(item.projectId, item.sessionId, false, item.id)
      }
    }
    for (const workspace of agentWorkspaces) workspace.socket?.close()
    agentWorkspaces = []
    activeAgentId = ''
    knownNotificationIds = new Set(notifications.map(item => item.id))
    reconnectNotifications = true
    appView()
    connectNotificationSocket()
  } catch (cause) {
    loginView(cause instanceof Error ? cause.message : '无法连接服务器')
  }
}

function connectNotificationSocket(): void {
  notificationSocket?.close()
  if (api === null || !reconnectNotifications) return
  const current = api.notificationSocket()
  notificationSocket = current
  current.addEventListener('message', event => {
    let message: { type?: string; notifications?: ApprovalNotification[] }
    try { message = JSON.parse(String(event.data)) as { type?: string; notifications?: ApprovalNotification[] } }
    catch { return }
    if (message.type !== 'notifications' || !Array.isArray(message.notifications)) return
    const fresh = message.notifications.filter(item => !knownNotificationIds.has(item.id))
    notifications = message.notifications
    knownNotificationIds = new Set(notifications.map(item => item.id))
    if (activeTab === 'approvals') appView()
    else {
      // 非审批页不全量重渲染（避免打断输入），只更新底部导航的通知角标。
      const tabButton = root.querySelector('[data-tab="approvals"]')
      let badge = tabButton?.querySelector('b') ?? null
      if (notifications.length > 0) {
        if (badge === null && tabButton !== null) {
          badge = document.createElement('b')
          tabButton.appendChild(badge)
        }
        if (badge !== null) badge.textContent = String(notifications.length)
      } else badge?.remove()
    }
    if (fresh.length > 0) void notify(fresh)
  })
  current.addEventListener('close', () => {
    if (reconnectNotifications && notificationSocket === current) setTimeout(connectNotificationSocket, 5_000)
  })
}

function connectAgentEvents(workspace: AgentWorkspace): void {
  workspace.socket?.close()
  if (api === null || !workspace.projectId) return
  const current = api.eventSocket(workspace.projectId)
  workspace.socket = current
  current.addEventListener('message', event => {
    let message: { type?: string; cardId?: string; payload?: { type?: string; text?: string; status?: string; sessionId?: string } }
    try { message = JSON.parse(String(event.data)) as { type?: string; cardId?: string; payload?: { type?: string; text?: string; status?: string; sessionId?: string } } }
    catch { return }
    if (message.type !== 'agent' || message.payload === undefined) return
    if (message.cardId !== workspace.cardId) return
    const payload = message.payload
    const line = payload.type === 'stdout' || payload.type === 'stderr'
      ? payload.text ?? ''
      : payload.type === 'session'
        ? `\n[session ${payload.sessionId}]\n`
        : `\n[${payload.status ?? payload.type}]\n`
    workspace.lines = [...workspace.lines, line].slice(-800)
    const output = root.querySelector<HTMLElement>('#agent-output')
    if (output && activeAgentId === workspace.id) { output.innerHTML = agentLineMarkup(workspace.lines); output.scrollTop = output.scrollHeight }
  })
}

function activeAgentWorkspace(): AgentWorkspace | undefined {
  return agentWorkspaces.find(item => item.id === activeAgentId)
}

function createAgentWorkspace(projectId: string, render = true): void {
  const adapterType = runtime.adapters.find(item => item.available && item.type === runtime.defaultAdapter)?.type
    ?? runtime.adapters.find(item => item.available)?.type
    ?? ''
  const workspace: AgentWorkspace = {
    id: crypto.randomUUID(),
    projectId,
    cardId: cardsForProject(projectId)[0]?.id ?? '',
    adapterType,
    permissionMode: preferredPermissionMode(adapterType),
    lines: [],
    socket: null,
  }
  agentWorkspaces.push(workspace)
  activeAgentId = workspace.id
  connectAgentEvents(workspace)
  if (render) appView()
}

function closeActiveAgent(): void {
  activeAgentWorkspace()?.socket?.close()
  agentWorkspaces = agentWorkspaces.filter(item => item.id !== activeAgentId)
  activeAgentId = agentWorkspaces.at(-1)?.id ?? ''
  appView()
}

function persistTerminalSessions(): void {
  if (settings === null) return
  const sessions = terminalSessions
    .filter(session => typeof session.sessionId === 'string' && session.sessionId.length > 0)
    .map(session => ({ id: session.id, projectId: session.projectId, sessionId: session.sessionId!, serverUrl: settings!.serverUrl }))
  void saveTerminalSessions(sessions)
}

function createTerminal(projectId: string, resumeSessionId?: string, render = true, persistedId?: string): void {
  if (api === null) return
  const id = persistedId ?? crypto.randomUUID()
  const socket = api.terminalSocket(projectId, 80, 24, resumeSessionId)
  const session: TerminalSession = { id, projectId, socket, chunks: [], terminal: null, ...(resumeSessionId ? { sessionId: resumeSessionId } : {}) }
  terminalSessions.push(session)
  activeTerminalId = id
  socket.addEventListener('message', event => {
    let message: { type?: string; data?: string; exitCode?: number; sessionId?: string }
    try { message = JSON.parse(String(event.data)) as { type?: string; data?: string; exitCode?: number; sessionId?: string } }
    catch { return }
    if (message.type === 'session' && message.sessionId) {
      session.sessionId = message.sessionId
      persistTerminalSessions()
    }
    const output = message.type === 'output' ? message.data ?? '' : message.type === 'exit' ? `\r\n[process exited: ${message.exitCode ?? 0}]` : ''
    if (!output) return
    session.chunks.push(output)
    while (session.chunks.join('').length > 262_144) session.chunks.shift()
    session.terminal?.write(output)
  })
  if (render) appView()
}

function mountActiveTerminal(): void {
  const session = terminalSessions.find(item => item.id === activeTerminalId)
  const host = root.querySelector<HTMLElement>('#terminal-host')
  if (session === undefined || host === null) return
  const terminal = new Terminal({
    cursorBlink: true,
    fontSize: 12,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    theme: { background: '#111512', foreground: '#dce5de', cursor: '#74d3a0', selectionBackground: '#315942' },
  })
  const fitAddon = new FitAddon()
  terminal.loadAddon(fitAddon)
  terminal.open(host)
  terminal.write(session.chunks.join(''))
  terminal.onData(data => session.socket.readyState === WebSocket.OPEN && session.socket.send(JSON.stringify({ type: 'input', data })))
  session.terminal = terminal
  session.fitAddon = fitAddon
  // 建连时服务端按默认 80×24 起 PTY；挂载后立即按真实尺寸校正，后续随容器尺寸同步。
  const syncSize = (): void => {
    fitAddon.fit()
    if (session.socket.readyState === WebSocket.OPEN) {
      session.socket.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }))
    }
  }
  syncSize()
  const observer = new ResizeObserver(syncSize)
  observer.observe(host)
  session.resizeObserver = observer
  terminal.focus()
}

function disposeMountedTerminals(): void {
  for (const session of terminalSessions) {
    session.resizeObserver?.disconnect()
    session.resizeObserver = undefined
    session.fitAddon = undefined
    session.terminal?.dispose()
    session.terminal = null
  }
}

function closeActiveTerminal(): void {
  const session = terminalSessions.find(item => item.id === activeTerminalId)
  if (session?.socket.readyState === WebSocket.OPEN) session.socket.send(JSON.stringify({ type: 'close' }))
  session?.socket.close()
  terminalSessions = terminalSessions.filter(item => item.id !== activeTerminalId)
  persistTerminalSessions()
  activeTerminalId = terminalSessions.at(-1)?.id ?? ''
  appView()
}

async function runAgent(instruction: string): Promise<void> {
  const active = activeAgentWorkspace()
  if (api === null || active === undefined || !active.cardId || !instruction.trim()) return
  try {
    active.lines = [...active.lines, `\n> ${instruction.trim()}\n`]
    await api.comment(active.cardId, instruction, true, {
      ...(active.adapterType ? { adapterType: active.adapterType } : {}),
      ...(active.permissionMode && active.permissionMode !== 'default' ? { permissionMode: active.permissionMode } : {}),
    })
    appView()
  } catch (cause) { appView(cause instanceof Error ? cause.message : 'Agent 启动失败') }
}

async function stopAgent(): Promise<void> {
  const active = activeAgentWorkspace()
  if (api === null || active === undefined || !active.cardId) return
  try { await api.stop(active.cardId); active.lines = [...active.lines, '\n[stop requested]\n']; appView() }
  catch (cause) { appView(cause instanceof Error ? cause.message : '停止失败') }
}

async function notify(items: readonly ApprovalNotification[]): Promise<void> {
  const permission = await LocalNotifications.checkPermissions()
  if (permission.display !== 'granted' && (await LocalNotifications.requestPermissions()).display !== 'granted') return
  await LocalNotifications.schedule({
    notifications: items.slice(0, 8).map(item => ({
      id: Math.abs(hash(item.id)) % 2_147_483_647 || 1,
      title: item.kind === 'acceptance' ? '待人工验收' : '待文档审阅',
      body: `${item.projectName} · ${item.card.title}`,
      extra: { cardId: item.card.id, projectId: item.projectId },
    })),
  })
}

function hash(value: string): number {
  let result = 0
  for (const character of value) result = ((result << 5) - result + character.charCodeAt(0)) | 0
  return result || 1
}

async function approve(cardId: string): Promise<void> {
  if (api === null) return
  try {
    await api.approve(cardId, approvalDetail?.card.id === cardId ? approvalDetail.delivery?.choice : undefined)
    clearDrafts(cardId)
    notifications = await api.notifications()
    if (approvalCardId === cardId) { approvalCardId = ''; approvalDetail = null; approvalError = '' }
    appView()
  }
  catch (cause) { appView(cause instanceof Error ? cause.message : '审批失败') }
}

async function reject(cardId: string, feedback: string): Promise<void> {
  if (api === null) return
  if (feedback.trim() === '') { appView('驳回前需要填写返工意见'); return }
  try {
    await api.reject(cardId, feedback)
    clearDrafts(cardId)
    notifications = await api.notifications()
    if (approvalCardId === cardId) { approvalCardId = ''; approvalDetail = null; approvalError = '' }
    appView()
  }
  catch (cause) { appView(cause instanceof Error ? cause.message : '驳回失败') }
}

async function sendComment(cardId: string, body: string): Promise<void> {
  if (api === null || body.trim() === '') return
  try { await api.comment(cardId, body, true); clearDrafts(cardId); appView() }
  catch (cause) { appView(cause instanceof Error ? cause.message : '发送失败') }
}

async function logout(): Promise<void> {
  reconnectNotifications = false
  notificationSocket?.close()
  disposeMountedTerminals()
  for (const workspace of agentWorkspaces) workspace.socket?.close()
  for (const session of terminalSessions) session.socket.close()
  notificationSocket = null
  agentWorkspaces = []
  activeAgentId = ''
  terminalSessions = []
  activeTerminalId = ''
  draftCache.clear()
  api = null
  settings = null
  notifications = []
  approvalCardId = ''
  approvalDetail = null
  approvalError = ''
  await clearSettings()
  await clearTerminalSessions()
  loginView()
}

async function boot(): Promise<void> {
  await LocalNotifications.addListener('localNotificationActionPerformed', event => {
    const cardId = event.notification.extra?.cardId
    if (typeof cardId !== 'string') return
    void openApprovalCard(cardId)
  })
  settings = await loadSettings()
  if (settings === null) { loginView(); return }
  if (settings.biometric) {
    if (!await biometricAvailable()) {
      loginView('当前设备不支持或未启用生物识别，请重新连接')
      return
    }
    try { await unlockWithBiometrics() }
    catch { loginView('生物识别未通过，请重新连接'); return }
  }
  await connect(settings, false)
}

void boot()
