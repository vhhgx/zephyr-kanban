<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Activity,
  Bell,
  BookOpenText,
  Boxes,
  Circle,
  Command,
  LayoutDashboard,
  RefreshCw,
  TerminalSquare,
  Wind,
} from '@lucide/vue'
import type { Card, ColumnKey } from '@zephyr-kanban/core'
import { useBoardStore } from '../stores/board.ts'
import BoardColumn from '../components/board/BoardColumn.vue'
import CreateCardDialog from '../components/CreateCardDialog.vue'
import CreateProjectDialog from '../components/CreateProjectDialog.vue'
import CardDetailPanel from '../components/CardDetailPanel.vue'
import KnowledgePanel from '../components/KnowledgePanel.vue'
import ProjectSwitcher from '../components/ProjectSwitcher.vue'
import TerminalPanel from '../components/TerminalPanel.vue'

const store = useBoardStore()
const selectedCard = ref<Card | null>(null)
const knowledgeOpen = ref(false)
const terminalOpen = ref(false)
const mobileColumn = ref<ColumnKey>('project')
let refreshTimer: ReturnType<typeof setInterval> | undefined

const cardsByColumn = computed(() => {
  const groups = new Map<ColumnKey, Card[]>()
  for (const card of store.board?.cards ?? []) {
    const cards = groups.get(card.columnKey) ?? []
    cards.push(card)
    groups.set(card.columnKey, cards)
  }
  return groups
})

const activeCount = computed(() => store.board?.cards.filter(card => card.columnKey === 'dev').length ?? 0)
const readyCount = computed(() => store.board?.cards.filter(card => card.columnKey === 'ready').length ?? 0)
const approvalCount = computed(() => store.board?.cards.filter(card => card.columnKey === 'review'
  || (card.type === 'acceptance' && card.columnKey === 'test')).length ?? 0)

onMounted(() => {
  void store.initialize()
  refreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && store.currentProjectId !== null) void store.selectProject(store.currentProjectId)
  }, 2_000)
})

onBeforeUnmount(() => {
  if (refreshTimer !== undefined) clearInterval(refreshTimer)
})

async function selectProject(projectId: string): Promise<void> {
  if (projectId) await store.selectProject(projectId)
}

async function refreshBoard(): Promise<void> {
  if (store.currentProjectId !== null) await store.selectProject(store.currentProjectId)
}
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand-block">
        <span class="brand-mark"><Wind :size="20" stroke-width="2" /></span>
        <div>
          <strong>zephyr</strong>
          <span>kanban / local</span>
        </div>
      </div>

      <nav class="primary-nav" aria-label="主导航">
        <a class="nav-item active" href="/" aria-current="page">
          <LayoutDashboard :size="16" />
          工作流
        </a>
        <button class="nav-item" type="button" @click="knowledgeOpen = true">
          <BookOpenText :size="16" />
          <span>知识库</span>
        </button>
        <button class="nav-item terminal-nav" type="button" @click="terminalOpen = true">
          <TerminalSquare :size="16" />
          <span>终端</span>
        </button>
      </nav>

      <div class="sidebar-section">
        <p class="sidebar-label">PROJECTS / {{ String(store.projects.length).padStart(2, '0') }}</p>
        <button
          v-for="project in store.projects"
          :key="project.id"
          class="project-row"
          :class="{ active: project.id === store.currentProjectId }"
          type="button"
          @click="selectProject(project.id)"
        >
          <span class="project-glyph">{{ project.name.slice(0, 1).toUpperCase() }}</span>
          <span>{{ project.name }}</span>
          <Circle :size="7" fill="currentColor" />
        </button>
      </div>

      <footer class="sidebar-footer">
        <span class="connection-dot" />
        LOCAL SERVICE
        <kbd>LOOPBACK</kbd>
      </footer>
    </aside>

    <main class="workspace">
      <header class="workspace-header">
        <div class="header-leading">
          <ProjectSwitcher
            :projects="store.projects"
            :current-project-id="store.currentProjectId"
            @select="selectProject"
          />
          <span v-if="store.currentProject" class="path-label">{{ store.currentProject.path }}</span>
        </div>
        <div class="header-actions">
          <button
            v-if="store.currentProjectId"
            class="icon-button"
            type="button"
            aria-label="打开知识库"
            title="知识库"
            @click="knowledgeOpen = true"
          >
            <BookOpenText :size="16" />
          </button>
          <button
            v-if="store.currentProject"
            class="icon-button terminal-header-action"
            type="button"
            aria-label="打开项目终端"
            title="项目终端"
            @click="terminalOpen = true"
          >
            <TerminalSquare :size="16" />
          </button>
          <button
            v-if="approvalCount > 0"
            class="notification-button"
            type="button"
            aria-label="打开第一个待审批卡片"
            title="待审批"
            @click="selectedCard = store.board?.cards.find(card => card.columnKey === 'review' || (card.type === 'acceptance' && card.columnKey === 'test')) ?? null"
          >
            <Bell :size="16" />
            <span>{{ approvalCount }}</span>
          </button>
          <button
            v-if="store.currentProjectId"
            type="button"
            class="icon-button refresh-action"
            aria-label="刷新看板"
            title="刷新看板"
            @click="store.selectProject(store.currentProjectId)"
          >
            <RefreshCw :size="16" />
          </button>
          <CreateProjectDialog @create="store.createProject" />
          <CreateCardDialog v-if="store.currentProject" @create="store.createCard" />
        </div>
      </header>

      <section v-if="store.error" class="error-banner" role="alert">
        {{ store.error }}
      </section>

      <section v-if="store.board" class="board-stage">
        <header class="board-heading">
          <div>
            <span class="eyebrow">ACTIVE WORKSPACE</span>
            <h1>{{ store.board.project.name }}</h1>
          </div>
          <dl class="board-metrics">
            <div>
              <dt><Boxes :size="14" /> 待开发</dt>
              <dd>{{ String(readyCount).padStart(2, '0') }}</dd>
            </div>
            <div>
              <dt><Activity :size="14" /> 执行中</dt>
              <dd>{{ String(activeCount).padStart(2, '0') }}</dd>
            </div>
            <div>
              <dt><Command :size="14" /> 修订</dt>
              <dd>{{ store.board.revision }}</dd>
            </div>
          </dl>
        </header>

        <div class="board-scroll">
          <nav class="mobile-column-tabs" aria-label="看板列">
            <button
              v-for="column in store.board.columns"
              :key="column.id"
              type="button"
              :class="{ active: mobileColumn === column.key }"
              @click="mobileColumn = column.key"
            >
              {{ column.name }}
              <span>{{ cardsByColumn.get(column.key)?.length ?? 0 }}</span>
            </button>
          </nav>
          <div class="board-grid">
            <BoardColumn
              v-for="column in store.board.columns"
              :key="column.id"
              :column="column"
              :cards="cardsByColumn.get(column.key) ?? []"
              :moving-cards="store.movingCards"
              :can-move="store.canMove"
              :all-columns="store.board.columns"
              :mobile-active="mobileColumn === column.key"
              @move="store.moveCard"
              @open="selectedCard = $event"
            />
          </div>
        </div>
      </section>

      <section v-else-if="!store.loading" class="empty-workspace">
        <span class="empty-mark"><Wind :size="28" /></span>
        <p class="eyebrow">NO PROJECT REGISTERED</p>
        <h1>zephyr-kanban</h1>
        <CreateProjectDialog @create="store.createProject" />
      </section>

      <section v-else class="loading-state" aria-live="polite">
        <RefreshCw :size="20" class="spin" />
        正在读取工作流
      </section>
    </main>
    <CardDetailPanel
      v-if="selectedCard"
      :key="selectedCard.id"
      :card="selectedCard"
      @close="selectedCard = null"
      @changed="refreshBoard"
    />
    <KnowledgePanel
      v-if="knowledgeOpen && store.currentProjectId"
      :project-id="store.currentProjectId"
      @close="knowledgeOpen = false"
    />
    <TerminalPanel
      v-if="terminalOpen && store.currentProject"
      :project-id="store.currentProject.id"
      :project-name="store.currentProject.name"
      @close="terminalOpen = false"
    />
  </div>
</template>
