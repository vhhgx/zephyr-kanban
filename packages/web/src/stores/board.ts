import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { BoardSnapshot, CardType, ColumnKey, Project } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败，请重试'
}

export const useBoardStore = defineStore('board', () => {
  const projects = ref<readonly Project[]>([])
  const currentProjectId = ref<string | null>(null)
  const board = ref<BoardSnapshot | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const movingCards = ref<ReadonlySet<string>>(new Set())

  const currentProject = computed(() => projects.value.find(project => project.id === currentProjectId.value) ?? null)

  async function initialize(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      projects.value = await api.projects()
      const first = projects.value[0]
      if (first !== undefined) await selectProject(first.id)
    } catch (cause) {
      error.value = errorMessage(cause)
    } finally {
      loading.value = false
    }
  }

  async function selectProject(projectId: string): Promise<void> {
    currentProjectId.value = projectId
    error.value = null
    try {
      board.value = await api.board(projectId)
    } catch (cause) {
      error.value = errorMessage(cause)
      throw cause
    }
  }

  async function createProject(input: { name: string; path: string }): Promise<void> {
    error.value = null
    try {
      const project = await api.createProject(input)
      projects.value = [project, ...projects.value]
      await selectProject(project.id)
    } catch (cause) {
      error.value = errorMessage(cause)
      throw cause
    }
  }

  async function createCard(input: {
    type: Exclude<CardType, 'project'>
    title: string
    body: string
    acceptanceCriteria: string
  }): Promise<void> {
    if (currentProjectId.value === null) return
    error.value = null
    try {
      await api.createCard({ projectId: currentProjectId.value, ...input })
      await selectProject(currentProjectId.value)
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

  async function moveCard(cardId: string, toColumnKey: ColumnKey): Promise<void> {
    const snapshot = board.value
    if (snapshot === null || !canMove(cardId, toColumnKey) || movingCards.value.has(cardId)) return
    const nextMoving = new Set(movingCards.value)
    nextMoving.add(cardId)
    movingCards.value = nextMoving
    const previous = snapshot
    board.value = {
      ...snapshot,
      cards: snapshot.cards.map(card => card.id === cardId ? { ...card, columnKey: toColumnKey } : card),
    }
    error.value = null
    try {
      await api.moveCard(cardId, toColumnKey, crypto.randomUUID())
      await selectProject(snapshot.project.id)
    } catch (cause) {
      board.value = previous
      error.value = errorMessage(cause)
      throw cause
    } finally {
      const remaining = new Set(movingCards.value)
      remaining.delete(cardId)
      movingCards.value = remaining
    }
  }

  return {
    projects,
    currentProjectId,
    currentProject,
    board,
    loading,
    error,
    movingCards,
    initialize,
    selectProject,
    createProject,
    createCard,
    canMove,
    moveCard,
  }
})
