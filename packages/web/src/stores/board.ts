import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { AgentRunOptions, Card, CardType, ColumnKey, GlobalBoardSnapshot, Project, ProjectReviewScope, ProjectStatus } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'
import { uuid } from '../uuid.ts'
import type { ProjectWizardStage } from '../components/CreateProjectDialog.vue'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败，请重试'
}

export const useBoardStore = defineStore('board', () => {
  const projects = ref<readonly Project[]>([])
  const defaultProjectId = ref<string | null>(null)
  const board = ref<GlobalBoardSnapshot | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const movingCards = ref<ReadonlySet<string>>(new Set())
  const reviewRequestIds = new Map<string, string>()
  let refreshGeneration = 0

  // 「默认项目」：新建卡片 / 终端的归属兜底与初始焦点，没有任何交互切换入口——
// 多项目并行运行时不存在「正在操作的项目」这个概念。
const defaultProject = computed(() => projects.value.find(project => project.id === defaultProjectId.value) ?? null)

  async function initialize(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      board.value = await api.globalBoard()
      projects.value = board.value.projects
      const first = projects.value[0]
      if (first !== undefined) defaultProjectId.value = first.id
    } catch (cause) {
      error.value = errorMessage(cause)
    } finally {
      loading.value = false
    }
  }

  /** 设为默认项目（右键菜单入口）：只改新建卡片/终端的归属兜底，不切换任何视图。 */
  function setDefaultProject(projectId: string): void {
    defaultProjectId.value = projectId
  }

  async function refresh(): Promise<void> {
    const requestGeneration = ++refreshGeneration
    let snapshot: GlobalBoardSnapshot
    try {
      snapshot = await api.globalBoard()
    } catch {
      // 轮询刷新失败保持静默（保留现有数据与既有错误提示），避免横幅闪烁。
      return
    }
    if (requestGeneration !== refreshGeneration) return
    const current = board.value
    const moving = movingCards.value
    if (current !== null && moving.size > 0) {
      const optimistic = new Map(current.cards.map(card => [card.id, card]))
      board.value = {
        ...snapshot,
        cards: snapshot.cards.map(card => moving.has(card.id) ? optimistic.get(card.id) ?? card : card),
      }
    } else {
      board.value = snapshot
    }
    projects.value = snapshot.projects
    error.value = null
  }

  async function createProject(input: {
    name: string
    path: string
    startReview: boolean
    adapterType?: string
    permissionMode?: string
    reviewScope: readonly ProjectReviewScope[]
  }, onStage?: (stage: ProjectWizardStage) => void): Promise<Project> {
    error.value = null
    try {
      // The wizard is retryable: after the project row is created, later steps
      // may fail. Reuse that row instead of attempting a second insert.
      let project = projects.value.find(item => item.path === input.path) ?? null
      if (project === null) {
        onStage?.('registering')
        try {
          project = await api.createProject({ name: input.name, path: input.path })
        } catch (cause) {
          const knownProjects = await api.projects().catch(() => [])
          project = knownProjects.find(item => item.path === input.path) ?? null
          if (project === null) throw cause
        }
      }
      onStage?.('registered')
      await refresh()
      defaultProjectId.value = project.id
      // 文档位置由后端在建项目时自动挂 `<项目>/docs`，前端不再补挂文档根。
      if (input.startReview) {
        onStage?.('starting-review')
        const reviewOptions: AgentRunOptions = {
          ...(input.adapterType === undefined ? {} : { adapterType: input.adapterType }),
          ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
          reviewScope: input.reviewScope,
        }
        const requestKey = `${project.id}:${JSON.stringify(reviewOptions)}`
        const requestId = reviewRequestIds.get(requestKey) ?? uuid()
        reviewRequestIds.set(requestKey, requestId)
        await api.reviewProject(project.id, reviewOptions, requestId)
        reviewRequestIds.delete(requestKey)
      }
      return project
    } catch (cause) {
      error.value = errorMessage(cause)
      throw cause
    }
  }

  async function createCard(input: {
    projectId?: string
    type: Exclude<CardType, 'project'>
    title: string
    body?: string
    acceptanceCriteria?: string
    columnKey?: ColumnKey
  }): Promise<Card | null> {
    const projectId = input.projectId ?? defaultProjectId.value
    if (projectId === null) return null
    error.value = null
    try {
      const card = await api.createCard({ body: '', acceptanceCriteria: '', ...input, projectId })
      await refresh()
      return card
    } catch (cause) {
      error.value = errorMessage(cause)
      throw cause
    }
  }

  function canMove(cardId: string, toColumnKey: ColumnKey): boolean {
    const snapshot = board.value
    if (snapshot === null) return false
    const card = snapshot.cards.find(item => item.id === cardId)
    return card !== undefined && snapshot.allowedTransitions[card.columnKey].includes(toColumnKey)
  }

  function placeCard(cards: GlobalBoardSnapshot['cards'], cardId: string, toColumnKey: ColumnKey, beforeCardId?: string) {
    const moving = cards.find(card => card.id === cardId)
    if (moving === undefined) return cards
    const without = cards.filter(card => card.id !== cardId)
    const moved = { ...moving, columnKey: toColumnKey }
    const anchorIndex = beforeCardId === undefined ? -1 : without.findIndex(card => card.id === beforeCardId)
    if (anchorIndex < 0) {
      const lastInColumn = without.findLastIndex(card => card.columnKey === toColumnKey)
      const next = [...without]
      next.splice(lastInColumn + 1, 0, moved)
      return next
    }
    const next = [...without]
    next.splice(anchorIndex, 0, moved)
    return next
  }

  async function moveCard(cardId: string, toColumnKey: ColumnKey, options: AgentRunOptions & { beforeCardId?: string } = {}): Promise<void> {
    const snapshot = board.value
    if (snapshot === null || !canMove(cardId, toColumnKey) || movingCards.value.has(cardId)) return
    const nextMoving = new Set(movingCards.value)
    nextMoving.add(cardId)
    movingCards.value = nextMoving
    const previous = snapshot
    board.value = {
      ...snapshot,
      cards: placeCard(snapshot.cards, cardId, toColumnKey, options.beforeCardId),
    }
    error.value = null
    try {
      await api.moveCard(cardId, toColumnKey, uuid(), options)
      const remaining = new Set(movingCards.value)
      remaining.delete(cardId)
      movingCards.value = remaining
      await refresh()
    } catch (cause) {
      // 失败时向服务端重新同步：整体回滚本地快照会连带回退并发成功落库的其它卡片移动。
      error.value = errorMessage(cause)
      await refresh().catch(() => { board.value = previous })
      throw cause
    } finally {
      const remaining = new Set(movingCards.value)
      remaining.delete(cardId)
      movingCards.value = remaining
    }
  }

  async function reorderCard(cardId: string, beforeCardId?: string): Promise<void> {
    const snapshot = board.value
    const card = snapshot?.cards.find(item => item.id === cardId)
    if (snapshot === null || card === undefined || movingCards.value.has(cardId)) return
    const nextMoving = new Set(movingCards.value)
    nextMoving.add(cardId)
    movingCards.value = nextMoving
    const previous = snapshot
    board.value = { ...snapshot, cards: placeCard(snapshot.cards, cardId, card.columnKey, beforeCardId) }
    error.value = null
    try {
      await api.reorderCard(cardId, beforeCardId)
      const remaining = new Set(movingCards.value)
      remaining.delete(cardId)
      movingCards.value = remaining
      await refresh()
    } catch (cause) {
      // 与 moveCard 同策略：向服务端重新同步，避免整体回滚连带撤销并发成功的其它卡片改动。
      error.value = errorMessage(cause)
      await refresh().catch(() => { board.value = previous })
      throw cause
    } finally {
      const remaining = new Set(movingCards.value)
      remaining.delete(cardId)
      movingCards.value = remaining
    }
  }

  async function reviewProject(projectId: string, options: AgentRunOptions = {}): Promise<void> {
    const requestKey = `${projectId}:${JSON.stringify(options)}`
    const requestId = reviewRequestIds.get(requestKey) ?? uuid()
    reviewRequestIds.set(requestKey, requestId)
    try {
      await api.reviewProject(projectId, options, requestId)
      reviewRequestIds.delete(requestKey)
    } catch (cause) {
      throw cause
    }
  }

  async function setProjectStatus(status: ProjectStatus, projectId?: string): Promise<void> {
    const target = projectId ?? defaultProjectId.value
    if (target === null) return
    const updated = await api.setProjectStatus(target, status)
    await refresh()
    if (projectId === undefined) defaultProjectId.value = updated.id
  }

  async function releaseProject(version?: string): Promise<void> {
    if (defaultProjectId.value === null) return
    await api.releaseProject(defaultProjectId.value, version)
    await refresh()
  }

  /** 按版本容器发布：版本卡自身与归入它的待发布卡一起进已上线。 */
  async function releaseVersion(versionCardId: string): Promise<void> {
    await api.releaseVersion(versionCardId, uuid())
    await refresh()
  }

  return {
    projects,
    defaultProjectId,
    defaultProject,
    board,
    loading,
    error,
    movingCards,
    initialize,
    refresh,
    setDefaultProject,
    createProject,
    createCard,
    canMove,
    moveCard,
    reorderCard,
    reviewProject,
    setProjectStatus,
    releaseProject,
    releaseVersion,
  }
})
