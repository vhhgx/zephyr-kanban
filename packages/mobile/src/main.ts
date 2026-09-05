import { LocalNotifications } from '@capacitor/local-notifications'
import { createIcons, Bell, Check, LogOut, MessageSquare, RotateCcw, Send, ShieldCheck, Wind } from 'lucide'
import type { ApprovalNotification, ConnectionSettings } from './api.js'
import { MobileApi } from './api.js'
import { biometricAvailable, clearSettings, loadSettings, saveSettings, unlockWithBiometrics } from './storage.js'
import './style.css'

const root = document.querySelector<HTMLDivElement>('#app')!
let api: MobileApi | null = null
let settings: ConnectionSettings | null = null
let notifications: readonly ApprovalNotification[] = []
let socket: WebSocket | null = null
let knownNotificationIds = new Set<string>()

function icons(): void {
  createIcons({ icons: { Bell, Check, LogOut, MessageSquare, RotateCcw, Send, ShieldCheck, Wind } })
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]!)
}

function loginView(error = ''): void {
  root.innerHTML = `
    <main class="login-screen">
      <section class="login-panel">
        <header><i data-lucide="wind"></i><div><span>ZEPHYR / COMPANION</span><h1>连接开发工作流</h1></div></header>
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
  root.querySelector<HTMLFormElement>('#login-form')!.addEventListener('submit', event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget as HTMLFormElement)
    void connect({
      serverUrl: String(data.get('serverUrl') ?? ''),
      token: String(data.get('token') ?? ''),
      biometric: data.get('biometric') === 'on',
    }, true)
  })
}

function dashboardView(error = ''): void {
  root.innerHTML = `
    <main class="app-screen">
      <header class="topbar">
        <div><span>ZEPHYR</span><h1>待审批</h1></div>
        <button id="logout" class="icon-button" type="button" aria-label="退出登录"><i data-lucide="log-out"></i></button>
      </header>
      <section class="status-strip"><i data-lucide="bell"></i><strong>${notifications.length}</strong><span>项需要人工决定</span></section>
      ${error === '' ? '' : `<p class="error app-error" role="alert">${escapeHtml(error)}</p>`}
      <section class="approval-feed">
        ${notifications.length === 0 ? '<div class="empty"><i data-lucide="check"></i><strong>当前没有待审批卡片</strong></div>' : notifications.map(cardMarkup).join('')}
      </section>
    </main>`
  icons()
  root.querySelector<HTMLButtonElement>('#logout')!.addEventListener('click', () => { void logout() })
  root.querySelectorAll<HTMLButtonElement>('[data-approve]').forEach(button => button.addEventListener('click', () => {
    void approve(button.dataset.approve!)
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-reject]').forEach(button => button.addEventListener('click', () => {
    const cardId = button.dataset.reject!
    const textarea = root.querySelector<HTMLTextAreaElement>(`[data-feedback="${cardId}"]`)!
    void reject(cardId, textarea.value)
  }))
  root.querySelectorAll<HTMLButtonElement>('[data-send]').forEach(button => button.addEventListener('click', () => {
    const cardId = button.dataset.send!
    const textarea = root.querySelector<HTMLTextAreaElement>(`[data-comment="${cardId}"]`)!
    void sendComment(cardId, textarea.value)
  }))
}

function cardMarkup(item: ApprovalNotification): string {
  const card = item.card
  return `<article class="approval-item" data-card-id="${card.id}">
    <header><span>${item.kind === 'acceptance' ? '人工验收' : '文档审阅'}</span><small>${escapeHtml(item.projectName)}</small></header>
    <h2>${escapeHtml(card.title)}</h2>
    ${card.body === '' ? '' : `<p>${escapeHtml(card.body)}</p>`}
    ${card.acceptanceCriteria === '' ? '' : `<section><strong>验收标准</strong><p>${escapeHtml(card.acceptanceCriteria)}</p></section>`}
    <textarea data-feedback="${card.id}" rows="2" placeholder="驳回时填写返工意见"></textarea>
    <div class="decision-actions">
      <button class="reject" type="button" data-reject="${card.id}"><i data-lucide="rotate-ccw"></i>驳回</button>
      <button class="approve" type="button" data-approve="${card.id}"><i data-lucide="check"></i>通过</button>
    </div>
    <details><summary><i data-lucide="message-square"></i>给 Agent 补充指令</summary>
      <textarea data-comment="${card.id}" rows="3" placeholder="输入补充指令"></textarea>
      <button class="send" type="button" data-send="${card.id}"><i data-lucide="send"></i>发送并继续</button>
    </details>
  </article>`
}

async function connect(next: ConnectionSettings, persist: boolean): Promise<void> {
  try {
    const candidate = new MobileApi(next.serverUrl, next.token)
    notifications = await candidate.notifications()
    api = candidate
    settings = next
    if (persist) await saveSettings(next)
    knownNotificationIds = new Set(notifications.map(item => item.id))
    dashboardView()
    connectSocket()
  } catch (cause) {
    loginView(cause instanceof Error ? cause.message : '无法连接服务器')
  }
}

function connectSocket(): void {
  socket?.close()
  if (api === null) return
  socket = api.notificationSocket()
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data)) as { type?: string; notifications?: ApprovalNotification[] }
    if (message.type !== 'notifications' || !Array.isArray(message.notifications)) return
    const fresh = message.notifications.filter(item => !knownNotificationIds.has(item.id))
    notifications = message.notifications
    knownNotificationIds = new Set(notifications.map(item => item.id))
    dashboardView()
    if (fresh.length > 0) void notify(fresh)
  })
  socket.addEventListener('close', () => setTimeout(connectSocket, 5_000))
}

async function notify(items: readonly ApprovalNotification[]): Promise<void> {
  const permission = await LocalNotifications.checkPermissions()
  if (permission.display !== 'granted' && (await LocalNotifications.requestPermissions()).display !== 'granted') return
  await LocalNotifications.schedule({
    notifications: items.slice(0, 8).map((item, index) => ({
      id: Math.abs(hash(item.id)) + index,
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
  try { await api.approve(cardId); notifications = await api.notifications(); dashboardView() }
  catch (cause) { dashboardView(cause instanceof Error ? cause.message : '审批失败') }
}

async function reject(cardId: string, feedback: string): Promise<void> {
  if (api === null) return
  if (feedback.trim() === '') { dashboardView('驳回前需要填写返工意见'); return }
  try { await api.reject(cardId, feedback); notifications = await api.notifications(); dashboardView() }
  catch (cause) { dashboardView(cause instanceof Error ? cause.message : '驳回失败') }
}

async function sendComment(cardId: string, body: string): Promise<void> {
  if (api === null || body.trim() === '') return
  try { await api.comment(cardId, body, true); dashboardView() }
  catch (cause) { dashboardView(cause instanceof Error ? cause.message : '发送失败') }
}

async function logout(): Promise<void> {
  socket?.close()
  socket = null
  api = null
  settings = null
  notifications = []
  await clearSettings()
  loginView()
}

async function boot(): Promise<void> {
  await LocalNotifications.addListener('localNotificationActionPerformed', event => {
    const cardId = event.notification.extra?.cardId
    if (typeof cardId !== 'string') return
    root.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(cardId)}"]`)?.scrollIntoView({ block: 'start' })
  })
  settings = await loadSettings()
  if (settings === null) { loginView(); return }
  if (settings.biometric && await biometricAvailable()) {
    try { await unlockWithBiometrics() }
    catch { loginView('生物识别未通过，请重新连接'); return }
  }
  await connect(settings, false)
}

void boot()
