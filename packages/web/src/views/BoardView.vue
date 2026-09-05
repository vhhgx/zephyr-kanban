<script setup lang="ts">
import { computed, onMounted } from 'vue'
import {
  Activity,
  Boxes,
  Circle,
  Command,
  LayoutDashboard,
  RefreshCw,
  Wind,
} from '@lucide/vue'
import type { Card, ColumnKey } from '@zephyr-kanban/core'
import { useBoardStore } from '../stores/board.ts'
import BoardColumn from '../components/board/BoardColumn.vue'
import CreateCardDialog from '../components/CreateCardDialog.vue'
import CreateProjectDialog from '../components/CreateProjectDialog.vue'
import ProjectSwitcher from '../components/ProjectSwitcher.vue'

const store = useBoardStore()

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

onMounted(() => {
  void store.initialize()
})

async function selectProject(projectId: string): Promise<void> {
  if (projectId) await store.selectProject(projectId)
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
          <div class="board-grid">
            <BoardColumn
              v-for="column in store.board.columns"
              :key="column.id"
              :column="column"
              :cards="cardsByColumn.get(column.key) ?? []"
              :moving-cards="store.movingCards"
              :can-move="store.canMove"
              @move="store.moveCard"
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
  </div>
</template>
