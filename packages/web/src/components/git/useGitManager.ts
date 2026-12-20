import { computed, inject, onBeforeUnmount, onMounted, provide, shallowRef, watch, type InjectionKey } from 'vue'
import type { BranchVersion, GitAction, GitPatchQuery, GitRef, GitSnapshot } from '@zephyr-kanban/core'
import { projectGit } from '../../api/git.ts'

export type PinnedMerge = { source:BranchVersion; target:BranchVersion }
export type Tab = 'branches' | 'workspace' | 'trees' | 'stash' | 'remotes'
export interface GitFocus {
  tab: Tab
  compare?: { source: string; target: string }
}
export type Sheet =
  | { kind: 'create'; base?: string; track?: boolean; tree?: boolean }
  | { kind: 'merge'; source?: string; target?: string; compare?: boolean }
  | { kind: 'pull' | 'push'; name: string }
  | { kind: 'upstream' | 'rename'; branch: GitRef }
  | { kind: 'tag'; base?: string }
  | { kind: 'remote'; name?: string }
  | { kind: 'publishTag'; name: string }
  | { kind: 'stash' }
  | { kind: 'patch'; title: string; query: GitPatchQuery }
  | { kind: 'confirm'; action: GitAction; title: string; text: string; danger?: boolean; typed?: string }

export const labels: Record<GitAction['type'], string> = {
  create: '创建分支', switch: '切换分支', worktree: '创建工作树', 'remove-worktree': '清理工作树',
  rename: '重命名分支', delete: '删除分支', upstream: '更新上游', dev: '更新开发主分支',
  fetch: 'Fetch', pull: 'Pull', push: 'Push', merge: '合并分支', 'delete-remote-branch': '删除远程分支',
  stage: '暂存', unstage: '取消暂存', discard: '丢弃修改', commit: '提交',
  stash: '保存 Stash', apply: '应用 Stash', pop: '恢复并移除 Stash', drop: '删除 Stash',
  tag: '创建标签', 'delete-tag': '删除标签', 'push-tag': '推送标签',
  'add-remote': '添加远程仓库', 'edit-remote': '修改远程仓库', 'remove-remote': '移除远程仓库',
  continue: '继续操作', abort: '中止操作',
}

export function errorText(e: unknown) {
  if (e instanceof Error && e.name === 'AbortError') return '已请求取消，请刷新确认本地和远程状态'
  if (!(e instanceof Error)) return '操作失败，请重试'
  if ('status' in e && e.status === 404 && /not found|route/i.test(e.message)) return '未找到 Git 接口。更新代码后请重启 Zephyr 后端。'
  const hints: [RegExp, string][] = [
    [/not possible to fast-forward|divergent branches/i, '本地和远程已有不同提交。请选择合并或变基后再拉取。'],
    [/authentication failed|could not read username|permission denied \(publickey/i, '认证失败，请在运行 Zephyr 的主机上检查 Git 凭据或 SSH 密钥。'],
    [/non-fast-forward|fetch first/i, '远程分支已有新提交，请先 Fetch 并检查差异。'],
    [/could not resolve host|failed to connect/i, '无法连接远程仓库，请检查仓库地址和网络。'],
    [/not fully merged/i, '该分支还未合并，已保留本地分支。'],
    [/author identity unknown/i, '请在本机 Git 中设置 user.name 和 user.email。'],
  ]
  const hint = hints.find(([test]) => test.test(e.message))?.[1]
  return hint ? hint + '\n' + e.message : e.message
}

export function shortRef(value: string | null) {
  return value?.replace(/^refs\/(heads|tags|remotes)\//, '') ?? ''
}

export function dateText(value: number) {
  return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function useQuery<Q, T>(params: () => Q | null, query: (params: Q, signal: AbortSignal) => Promise<T>, delay = 0) {
  const data = shallowRef<T | null>(null)
  const error = shallowRef('')
  const loading = shallowRef(false)
  watch(params, (value, _, cleanup) => {
    data.value = null
    error.value = ''
    loading.value = value !== null
    if (value === null) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const result = await query(value, controller.signal)
        if (!controller.signal.aborted) data.value = result
      } catch (e) {
        if (!controller.signal.aborted) error.value = errorText(e)
      } finally {
        if (!controller.signal.aborted) loading.value = false
      }
    }, delay)
    cleanup(() => { clearTimeout(timer); controller.abort() })
  }, { immediate: true })
  return { data, error, loading }
}

const contextKey: InjectionKey<ReturnType<typeof provideGit>> = Symbol('project-git')
export function useGit() {
  const context = inject(contextKey)
  if (!context) throw new Error('Git manager is missing')
  return context
}

export function provideGit(id: string, changed: () => void, repoId?: string) {
  const api = projectGit(id, repoId)
  const snapshot = shallowRef<GitSnapshot | null>(null)
  // 子面板只在首次加载成功后挂载。
  const repo = computed(() => snapshot.value!)
  const current = computed(() => repo.value.refs.find(r => r.kind === 'local' && r.name === repo.value.current))
  const locals = computed(() => repo.value.refs.filter(r => r.kind === 'local'))
  const remotes = computed(() => repo.value.refs.filter(r => r.kind === 'remote'))
  const tags = computed(() => repo.value.refs.filter(r => r.kind === 'tag'))
  const tab = shallowRef<Tab>('branches')
  const historyFilter = shallowRef({ ref: '', exclude: '' })
  watch(snapshot, next => {
    const { ref, exclude } = historyFilter.value
    if ([ref, exclude].some(key => key.startsWith('refs/') && !next?.refs.some(r => r.ref === key))) {
      historyFilter.value = { ref: '', exclude: '' }
    }
  })
  const sheet = shallowRef<Sheet | null>(null)
  const error = shallowRef('')
  const notice = shallowRef('')
  const loading = shallowRef(true)
  const busy = shallowRef('')
  const cancellable = shallowRef(false)
  const elapsed = shallowRef(0)
  watch(busy, (label, _, cleanup) => {
    elapsed.value = 0
    if (!label) return
    const start = Date.now()
    const timer = setInterval(() => { elapsed.value = Math.floor((Date.now() - start) / 1000) }, 1000)
    cleanup(() => clearInterval(timer))
  })
  const log = shallowRef<{ time: string; message: string; failed: boolean }[]>([])
  const draft = shallowRef('')
  let controller: AbortController | null = null

  function record(message: string, failed = false) {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    log.value = [{ time, message, failed }, ...log.value.slice(0, 49)]
    if (failed) error.value = message
    else notice.value = message
  }

  async function load() {
    if (busy.value) return
    loading.value = true
    error.value = ''
    notice.value = ''
    try {
      const next = await api.load()
      if (!snapshot.value && next && !next.head) tab.value = 'workspace'
      snapshot.value = next
    }
    catch (e) { error.value = errorText(e) }
    finally { loading.value = false }
  }

  async function initialize() {
    if (busy.value || loading.value || snapshot.value || error.value) return
    busy.value = '初始化仓库'
    try {
      await api.init()
      changed()
    } catch (e) {
      record(errorText(e), true)
      return
    } finally { busy.value = '' }
    await load()
    if (snapshot.value) record('已初始化本地 Git 仓库')
  }

  function open(value: Sheet | null) {
    if (busy.value) return
    error.value = ''
    notice.value = ''
    sheet.value = value
  }

  function history(ref = '', exclude = '') {
    historyFilter.value = { ref, exclude }
    tab.value = 'branches'
  }

  function confirm(action: GitAction, title: string, text: string, danger = false, typed = '') {
    open({ kind: 'confirm', action, title, text, danger, typed })
  }

  async function run(...actions: GitAction[]) {
    if (busy.value || loading.value || !snapshot.value) return false
    error.value = ''
    notice.value = ''
    controller = new AbortController()
    let done = 0
    try {
      for (const action of actions) {
        busy.value = labels[action.type]
        cancellable.value = ['fetch', 'pull', 'push', 'push-tag'].includes(action.type)
        await api.act(repo.value.version, action, controller.signal)
        ++done
        if (action.type === 'commit') draft.value = ''
        const subject = action.type === 'merge' ? shortRef(action.source) + ' → ' + action.target
          : action.type === 'pull' || action.type === 'push' ? action.remote + '/' + action.branch
          : 'name' in action ? action.name : 'path' in action ? action.path : ''
        record(busy.value + '成功' + (subject ? ' · ' + subject : ''))
        cancellable.value = false
        snapshot.value = await api.load()
        if (action.type === 'tag') history('refs/tags/' + action.name)
        if (!snapshot.value) throw new Error('项目已不是 Git 仓库')
      }
      sheet.value = null
      return true
    } catch (e) {
      const detail = errorText(e)
      const prior = actions.slice(0, done).map(a => labels[a.type]).join('、')
      const prefix = done ? prior + '已完成，' : ''
      record(prefix + (done === actions.length ? '刷新失败' : busy.value + '失败') + ' · ' + detail, true)
      try { snapshot.value = await api.load() } catch { /* 保留原始错误信息 */ }
      // 发生冲突、过期或部分成功时，禁止对新仓库状态重复提交旧的确认。
      sheet.value = null
      if (snapshot.value?.operation || snapshot.value?.files.some(f => f.conflict)) tab.value = 'workspace'
      return false
    } finally {
      controller = null
      busy.value = ''
      cancellable.value = false
      changed()
    }
  }

  async function suggest() {
    if (busy.value || loading.value) return
    controller = new AbortController()
    busy.value = '生成提交信息'
    cancellable.value = true
    error.value = ''
    try {
      const result = await api.suggest(repo.value.version, controller.signal)
      draft.value = result.message
      record(result.truncated ? '已用部分 Diff 生成草稿，请核对完整变更' : '已生成提交草稿，请核对')
    } catch (e) { record(errorText(e), true) }
    finally { busy.value = ''; cancellable.value = false; controller = null }
  }

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); notice.value = '已复制 ' + value }
    catch { error.value = '无法访问剪贴板，请手动复制 ' + value }
  }

  const cancel = () => controller?.abort()
  const ctx = { id, api, snapshot, repo, current, locals, remotes, tags, load, initialize, open, history, confirm, run, cancel,
    loading, tab, historyFilter, sheet, error, notice, busy, cancellable, elapsed, log, draft, suggest, copy }
  provide(contextKey, ctx)
  onMounted(load)
  onBeforeUnmount(cancel)
  return ctx
}
