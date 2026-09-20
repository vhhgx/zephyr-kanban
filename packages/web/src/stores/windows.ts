import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { AgentRunOptions } from '@zephyr-kanban/core'
import { TOOL_LAYER_START } from '../overlay-layers.ts'
import { uuid } from '../uuid.ts'

export interface ToolWindow {
  readonly id: string
  readonly projectId: string
  readonly minimized: boolean
  readonly layer: number
  readonly sessionId?: string | null
}

export interface AgentWindow extends ToolWindow {
  readonly initialCardId?: string
  readonly initialAdapterType?: string
  readonly initialPermissionMode?: string
}

/** 可恢复的终端窗口（带会话 id 的那些）的持久化键。 */
export const TERMINAL_WINDOWS_KEY = 'zephyr-kanban.terminal-windows'

export type ToolWindowKind = 'terminal' | 'agent'

/** 工具窗注册表：终端 / Agent GUI 窗口的开关、层级与最小化，以及终端会话的本地续接。 */
export const useWindowsStore = defineStore('windows', () => {
  const terminalWindows = ref<readonly ToolWindow[]>([])
  const agentWindows = ref<readonly AgentWindow[]>([])
  // 工具窗层级从 TOOL_LAYER_START（300）起递增：首个窗口落在 301，压在 --z-dock 之上。
  let nextToolLayer = TOOL_LAYER_START

  function list(kind: ToolWindowKind): { value: readonly ToolWindow[] } {
    return kind === 'terminal' ? terminalWindows : agentWindows
  }

  function allocateLayer(): number {
    return ++nextToolLayer
  }

  watch(terminalWindows, windows => {
    const resumable = windows
      .filter(item => typeof item.sessionId === 'string')
      .map(item => ({ id: item.id, projectId: item.projectId, sessionId: item.sessionId }))
    localStorage.setItem(TERMINAL_WINDOWS_KEY, JSON.stringify(resumable))
  }, { deep: true })

  function openTerminal(projectId: string): void {
    terminalWindows.value = [...terminalWindows.value, {
      id: uuid(), projectId, minimized: false, layer: allocateLayer(),
    }]
  }

  function openAgent(projectId: string, initialCardId?: string, options: AgentRunOptions = {}): void {
    agentWindows.value = [...agentWindows.value, {
      id: uuid(),
      projectId,
      ...(initialCardId === undefined ? {} : { initialCardId }),
      ...(options.adapterType === undefined ? {} : { initialAdapterType: options.adapterType }),
      ...(options.permissionMode === undefined ? {} : { initialPermissionMode: options.permissionMode }),
      minimized: false,
      layer: allocateLayer(),
    }]
  }

  /** 置顶：取消最小化并抬到最新一层。 */
  function focus(kind: ToolWindowKind, id: string): void {
    const windows = list(kind)
    windows.value = windows.value.map(item => item.id === id
      ? { ...item, minimized: false, layer: allocateLayer() }
      : item)
  }

  function minimize(kind: ToolWindowKind, id: string): void {
    const windows = list(kind)
    windows.value = windows.value.map(item => (item.id === id ? { ...item, minimized: true } : item))
  }

  /** 恢复：取消最小化并移到队尾（层级不变，窗口按钮顺序随之上浮）。 */
  function restore(kind: ToolWindowKind, id: string): void {
    const windows = list(kind)
    const target = windows.value.find(item => item.id === id)
    if (target === undefined) return
    windows.value = [...windows.value.filter(item => item.id !== id), { ...target, minimized: false }]
  }

  function toggle(kind: ToolWindowKind, id: string): void {
    const target = list(kind).value.find(item => item.id === id)
    if (target === undefined) return
    if (target.minimized) restore(kind, id)
    else minimize(kind, id)
  }

  function close(kind: ToolWindowKind, id: string): void {
    const windows = list(kind)
    windows.value = windows.value.filter(item => item.id !== id)
  }

  function setProject(kind: ToolWindowKind, id: string, projectId: string): void {
    const windows = list(kind)
    windows.value = windows.value.map(item => (item.id === id ? { ...item, projectId } : item))
  }

  function setTerminalSession(id: string, sessionId: string): void {
    terminalWindows.value = terminalWindows.value.map(item => (item.id === id ? { ...item, sessionId } : item))
  }

  /** 刷新后恢复上次的终端窗口：只续接属于现有项目、且带着会话 id 的条目，并保持最小化。 */
  function restoreSavedTerminalWindows(projectIds: readonly string[]): void {
    try {
      const saved = JSON.parse(localStorage.getItem(TERMINAL_WINDOWS_KEY) ?? '[]') as Array<{ id?: unknown; projectId?: unknown; sessionId?: unknown }>
      terminalWindows.value = saved.flatMap(item => (
        typeof item.id === 'string'
        && typeof item.projectId === 'string'
        && typeof item.sessionId === 'string'
        && projectIds.includes(item.projectId)
          ? [{ id: item.id, projectId: item.projectId, sessionId: item.sessionId, minimized: true, layer: allocateLayer() }]
          : []
      ))
    } catch {
      localStorage.removeItem(TERMINAL_WINDOWS_KEY)
    }
  }

  return {
    terminalWindows,
    agentWindows,
    openTerminal,
    openAgent,
    focus,
    minimize,
    restore,
    toggle,
    close,
    setProject,
    setTerminalSession,
    restoreSavedTerminalWindows,
  }
})
