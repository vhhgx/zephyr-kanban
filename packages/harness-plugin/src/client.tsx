import { useSyncExternalStore } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ThemeRuntime } from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { LayoutDashboard, X } from 'lucide-react'
import './plugin.css'

interface OverlayStore {
  readonly getSnapshot: () => boolean
  readonly subscribe: (listener: () => void) => () => void
  readonly toggle: () => void
  readonly close: () => void
}

function createOverlayStore(): OverlayStore {
  let open = false
  const listeners = new Set<() => void>()
  const publish = (): void => { for (const listener of listeners) listener() }
  return {
    getSnapshot: () => open,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    toggle() { open = !open; publish() },
    close() { open = false; publish() },
  }
}

function Launcher({ inject }: { inject: { store: OverlayStore } }) {
  const open = useSyncExternalStore(inject.store.subscribe, inject.store.getSnapshot)
  return (
    <div data-zephyr-kanban-plugin className="zk-entry">
      <button className={open ? 'zk-trigger zk-active' : 'zk-trigger'} type="button" onClick={inject.store.toggle} aria-label="打开 zephyr-kanban">
        <LayoutDashboard size={17} aria-hidden="true" />
        <span>zephyr-kanban</span>
      </button>
    </div>
  )
}

function Overlay({ inject }: { inject: { store: OverlayStore; serverUrl: string } }) {
  const open = useSyncExternalStore(inject.store.subscribe, inject.store.getSnapshot)
  if (!open) return null
  return (
    <section data-zephyr-kanban-plugin className="zk-overlay" aria-label="zephyr-kanban">
      <header>
        <strong>zephyr-kanban</strong>
        <button type="button" onClick={inject.store.close} aria-label="关闭 zephyr-kanban"><X size={18} /></button>
      </header>
      <iframe src={inject.serverUrl} title="zephyr-kanban" />
    </section>
  )
}

export const inject = ['slots', 'theme']

const DEFAULT_SERVER_URL = 'http://127.0.0.1:4178'

export function resolveServerUrl(candidate: unknown): string {
  if (typeof candidate !== 'string' || candidate.trim() === '') return DEFAULT_SERVER_URL
  try {
    const url = new URL(candidate)
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    const isLoopback = hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.')
    if ((url.protocol !== 'http:' && url.protocol !== 'https:')
      || !isLoopback
      || url.username !== ''
      || url.password !== '') {
      return DEFAULT_SERVER_URL
    }
    return url.toString()
  } catch {
    return DEFAULT_SERVER_URL
  }
}

export function apply(ctx: ClientContext): void {
  const store = createOverlayStore()
  const serverUrl = resolveServerUrl((globalThis as { __ZEPHYR_KANBAN_URL__?: unknown }).__ZEPHYR_KANBAN_URL__)
  const theme = ctx.get('theme') as ThemeRuntime
  ctx.effect(() => theme.overrideTokens('zephyr-kanban', {
    '--dsw-alias-brand-primary': { light: '#1f8b5b', dark: '#71d09e' },
  }), 'zephyr-kanban: accent token')
  ctx.effect(() => {
    document.body.dataset.zephyrKanbanPlugin = ''
    return () => { delete document.body.dataset.zephyrKanbanPlugin }
  }, 'zephyr-kanban: css scope')

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'zephyr-kanban', order: 70, inject: () => ({ store }),
  }, Launcher))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'zephyr-kanban', order: 0, inject: () => ({ store, serverUrl }),
  }, Overlay))
}
