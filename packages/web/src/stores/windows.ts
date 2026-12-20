import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { AgentRunOptions } from '@zephyr-kanban/core'
import { TOOL_LAYER_START } from '../overlay-layers.ts'
import { uuid } from '../uuid.ts'

export interface ToolWindow {
  readonly id: string
  readonly projectId: string
  readonly minimized: boolean
  readonly customName?: string
  readonly layer: number
  readonly sessionId?: string | null
  /** 终端启动目录：用户在打开时自选的路径（缺省 = 项目路径）。 */
  readonly cwd?: string
  /** 用户在平铺行里拖出来的宽度；缺省时取 TOOL_WINDOW_SIZE_RULE 里的默认值。 */
  readonly width?: number
  /** 同上，高度。 */
  readonly height?: number
}

export interface AgentWindow extends ToolWindow {
  readonly sessionTitle?: string
  readonly initialCardId?: string
  readonly initialAdapterType?: string
  readonly initialPermissionMode?: string
}

/** 可恢复的终端窗口（带会话 id 的那些）的持久化键。 */
export const TERMINAL_WINDOWS_KEY = 'zephyr-kanban.terminal-windows'

export type ToolWindowKind = 'terminal' | 'agent'

/** 平铺行几何（原型 .floating-panel）：右锚 24px、窗间 16px、底边距视口 60px（坞高 44 + 余量）。 */
export const TOOL_TILE_MARGIN = 24
export const TOOL_TILE_GAP = 16
export const TOOL_TILE_BOTTOM = 60
/** ≤ 这个宽度只留一个窗口：整屏抽屉，不做平铺、不给边缘拖拽。 */
export const TOOL_SHEET_MAX_WIDTH = 620
/** 高度上限占视口的比例（原型：≤ 85vh）。 */
export const TOOL_MAX_HEIGHT_RATIO = 0.85

interface ToolWindowSizeRule {
  readonly width: number
  readonly height: number
  readonly minWidth: number
  readonly minHeight: number
  readonly maxWidth: number
}

/** 尺寸规格：终端默认 680×400（≥ 420×240），Agent 默认 560×560（≥ 420×380，避免小屏顶到顶栏无法缩矮）。 */
export const TOOL_WINDOW_SIZE_RULE: Record<ToolWindowKind, ToolWindowSizeRule> = {
  terminal: { width: 680, height: 400, minWidth: 420, minHeight: 240, maxWidth: 900 },
  agent: { width: 560, height: 560, minWidth: 420, minHeight: 380, maxWidth: 760 },
}

export interface ToolWindowBounds {
  readonly minWidth: number
  readonly minHeight: number
  readonly maxWidth: number
  readonly maxHeight: number
}

/** 当前视口能给到的上下限：宽度 ≤ min(类型上限, 视口 − 两侧边距)，高度 ≤ 85vh。 */
export function toolWindowBounds(kind: ToolWindowKind, viewportWidth: number, viewportHeight: number): ToolWindowBounds {
  const rule = TOOL_WINDOW_SIZE_RULE[kind]
  const maxWidth = Math.max(1, Math.min(rule.maxWidth, viewportWidth - 2 * TOOL_TILE_MARGIN))
  const maxHeight = Math.max(1, Math.round(viewportHeight * TOOL_MAX_HEIGHT_RATIO))
  return {
    minWidth: Math.min(rule.minWidth, maxWidth),
    minHeight: Math.min(rule.minHeight, maxHeight),
    maxWidth,
    maxHeight,
  }
}

/** 尺寸收敛：记忆值（缺省用默认值）→ ≥ min → ≤ max；视口比最小尺寸还小时以「不溢出」为准。 */
export function clampToolWindowSize(
  kind: ToolWindowKind,
  size: { readonly width?: number; readonly height?: number },
  viewportWidth: number,
  viewportHeight: number,
): { width: number; height: number } {
  const rule = TOOL_WINDOW_SIZE_RULE[kind]
  const bounds = toolWindowBounds(kind, viewportWidth, viewportHeight)
  return {
    width: Math.round(Math.min(Math.max(size.width ?? rule.width, bounds.minWidth), bounds.maxWidth)),
    height: Math.round(Math.min(Math.max(size.height ?? rule.height, bounds.minHeight), bounds.maxHeight)),
  }
}

/** 工具窗注册表：终端 / Agent GUI 窗口的开关、层级与最小化，以及终端会话的本地续接。
 *
 * 平铺行（BoardView）把 `layer` 当作「显示次序」用：allocateLayer 单调递增，open / focus
 * 都会抬层，最小化与恢复不改层号，所以层号越高 = 越近显示，行满时淘汰层号最低的那个。 */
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
      .map(item => ({
        id: item.id,
        projectId: item.projectId,
        sessionId: item.sessionId,
        ...(item.customName ? { customName: item.customName } : {}),
        // 尺寸是可选扩展字段：没有拖拽过的窗口写回旧格式，旧存档也照常读得回来。
        ...(item.width === undefined ? {} : { width: item.width }),
        ...(item.height === undefined ? {} : { height: item.height }),
      }))
    localStorage.setItem(TERMINAL_WINDOWS_KEY, JSON.stringify(resumable))
  }, { deep: true })

  /** cwd 为用户自选的启动目录；缺省时服务端回落到项目路径。 */
  function openTerminal(projectId: string, cwd?: string): void {
    terminalWindows.value = [...terminalWindows.value, {
      id: uuid(), projectId, minimized: false, layer: allocateLayer(),
      ...(cwd === undefined || cwd === '' ? {} : { cwd }),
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

  /** 记住用户拖出来的尺寸（已由 clampToolWindowSize 收敛过）。 */
  function setSize(kind: ToolWindowKind, id: string, size: { width: number; height: number }): void {
    const windows = list(kind)
    windows.value = windows.value.map(item => (item.id === id
      ? { ...item, width: size.width, height: size.height }
      : item))
  }

  function rename(kind: ToolWindowKind, id: string, name: string): void {
    const windows = list(kind)
    windows.value = windows.value.map(item => item.id === id ? { ...item, customName: name.trim() } : item)
  }

  function setAgentTitle(id: string, sessionTitle: string): void {
    agentWindows.value = agentWindows.value.map(item => item.id === id ? { ...item, sessionTitle } : item)
  }

  function setTerminalSession(id: string, sessionId: string): void {
    terminalWindows.value = terminalWindows.value.map(item => (item.id === id ? { ...item, sessionId } : item))
  }

  /** 刷新后恢复上次的终端窗口：只续接属于现有项目、且带着会话 id 的条目，并保持最小化。 */
  function restoreSavedTerminalWindows(projectIds: readonly string[]): void {
    try {
      const saved = JSON.parse(localStorage.getItem(TERMINAL_WINDOWS_KEY) ?? '[]') as Array<{ id?: unknown; projectId?: unknown; sessionId?: unknown; customName?: unknown; width?: unknown; height?: unknown }>
      terminalWindows.value = saved.flatMap(item => (
        typeof item.id === 'string'
        && typeof item.projectId === 'string'
        && typeof item.sessionId === 'string'
        && projectIds.includes(item.projectId)
          ? [{
            id: item.id,
            projectId: item.projectId,
            sessionId: item.sessionId,
            ...(typeof item.customName === 'string' && item.customName.trim() ? { customName: item.customName.trim() } : {}),
            minimized: true,
            layer: allocateLayer(),
            // 旧存档没有尺寸字段：缺省即默认尺寸，读回来照样能平铺。
            ...(typeof item.width === 'number' && Number.isFinite(item.width) ? { width: item.width } : {}),
            ...(typeof item.height === 'number' && Number.isFinite(item.height) ? { height: item.height } : {}),
          }]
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
    setSize,
    rename,
    setAgentTitle,
    setTerminalSession,
    restoreSavedTerminalWindows,
  }
})
