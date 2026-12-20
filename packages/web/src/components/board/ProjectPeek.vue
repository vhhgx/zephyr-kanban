<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ChevronRight, Filter, FolderGit2, GitBranch, Play, ScanSearch } from '@lucide/vue'
import type { BoardMode, Card, CardActivity, ColumnKey, Project, ProjectRepository } from '@zephyr-kanban/core'
import { repositories } from '../../api/git.ts'
import { cardCode } from '../../card-code.ts'
import { inMode, workStages, type ProjectAction } from './presentation.ts'

const props = defineProps<{
  cards: readonly Card[]
  projects: readonly Project[]
  projectId: string
  activity: Readonly<Record<string, CardActivity>>
  mode: BoardMode
}>()
const emit = defineEmits<{
  action: [action: ProjectAction, project: string, column?: ColumnKey, repoId?: string]
  open: [id: string]
}>()

const repos = shallowRef<readonly ProjectRepository[] | null>(null)
const error = ref('')
const project = computed(() => props.projects.find((p) => p.id === props.projectId))
const cards = computed(() =>
  props.cards.filter((c) => c.projectId === props.projectId && c.type !== 'project' && inMode(c, props.mode)),
)
const stages = { ready: '待开发', dev: '开发中', test: '待测试', release: '待发布' }
const metrics = computed(() =>
  (Object.keys(stages) as (keyof typeof stages)[]).map((key) => ({
    key,
    name: props.mode === 'work' ? workStages[key] : stages[key],
    count: cards.value.filter((c) => c.columnKey === key && c.type !== 'version').length,
  })),
)
const recent = computed(() => {
  const score = (c: Card) =>
    props.activity[c.id]?.failed ? 3 : props.activity[c.id]?.running ? 2 : c.columnKey === 'dev' ? 1 : 0
  return cards.value
    .filter((c) => c.columnKey !== 'done')
    .sort((a, b) => score(b) - score(a) || b.updatedAt - a.updatedAt)
    .slice(0, 3)
})
watch(() => props.projectId, async (id, _, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  repos.value = null
  error.value = ''
  try {
    const result = await repositories(id, true, controller.signal)
    if (!controller.signal.aborted) repos.value = result
  } catch {
    if (!controller.signal.aborted) error.value = '暂时无法读取仓库状态'
  }
}, { immediate: true })

function launch(action: ProjectAction, column?: ColumnKey, repoId?: string) {
  emit('action', action, props.projectId, column, repoId)
}
</script>

<template>
  <div v-if="project" class="project-peek">
      <div class="review-line">
        <small>{{ project.repoCount }} 个仓库 · {{ project.moduleCount }} 个模块</small>
        <small v-if="project.lastReviewedAt" :title="new Date(project.lastReviewedAt).toLocaleString()">
          最近审查 {{ new Date(project.lastReviewedAt).toLocaleDateString() }}
        </small>
      </div>
      <div class="metrics">
        <button v-for="m in metrics" :key="m.key" type="button" @click="launch('filter', m.key)">
          <b>{{ m.count }}</b
          >{{ m.name }}
        </button>
      </div>
      <section>
        <h4>仓库与当前分支</h4>
        <small v-if="error || !repos">{{ error || '读取本地状态…' }}</small>
        <button
          v-for="repo in repos"
          :key="repo.id"
          type="button"
          class="row"
          :title="repo.path"
          @click="launch('git', undefined, repo.id)"
        >
          <FolderGit2 :size="14" />
          <span>{{ repo.name }}</span
          ><em v-if="repo.isPrimary">主仓库</em>
          <small v-if="repo.status?.changes" class="dirty"
            >{{ repo.status.changes }}{{ repo.status.truncated ? '+' : '' }} 项修改</small
          >
          <code><GitBranch :size="12" /> {{ repo.status?.branch || '不可用' }}</code>
        </button>
      </section>
      <section v-if="recent.length">
        <h4>近期任务</h4>
        <button
          v-for="c in recent"
          :key="c.id"
          type="button"
          class="row"
          @click="emit('open', c.id)"
        >
          <i :class="{ failed: activity[c.id]?.failed, active: activity[c.id]?.running }" />
          <small>{{ cardCode(c) }}</small
          ><span>{{ c.title }}</span
          ><ChevronRight :size="13" />
        </button>
      </section>
      <footer>
        <button type="button" @click="launch('filter')"><Filter :size="13" /> 只看此项目</button>
        <button type="button" @click="launch('git')"><GitBranch :size="13" /> Git 管理</button>
        <button type="button" @click="launch('launcher')"><Play :size="13" /> 项目启动器</button>
        <button type="button" @click="launch('review')"><ScanSearch :size="13" />{{ project.lastReviewedAt ? '再次审查' : 'AI 审查' }}</button>
      </footer>
  </div>
</template>

<style scoped>
.project-peek { min-width: 0; margin: 8px 0 16px; font-size: 12px; }
.review-line { display: flex; align-items: center; justify-content: space-between; gap: 4px; flex-wrap: wrap; margin-bottom: 12px; }
footer, button { display: flex; align-items: center; gap: 6px; }
small,
code {
  color: var(--ink-muted);
  font-size: 11.5px;
}
button {
  color: inherit;
  border: none;
  padding: 6px;
  background: transparent;
  justify-content: center;
  border-radius: 6px;
  cursor: pointer;
  font-size: inherit;
}
button:hover,
button:focus-visible {
  background: var(--wash);
}
button[aria-pressed='true'] {
  color: var(--accent-dark);
  background: var(--accent-soft);
}
.metrics {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  margin-bottom: 8px;
  border-radius: 10px;
  background: var(--canvas);
}
.metrics button {
  display: grid;
  gap: 4px;
  padding: 10px 0;
  color: var(--ink-muted);
  font-size: 12px;
}
.metrics b {
  font: 700 19px/1 var(--font-sans);
  color: var(--ink);
}
section {
  padding: 8px 0;
}
section + section {
  border-top: 1px solid var(--line);
}
h4 {
  margin: 2px 5px 5px;
  color: var(--ink-muted);
  font-size: 12px;
  font-weight: 500;
}
.row {
  width: 100%;
  justify-content: flex-start;
  text-align: left;
  padding: 6px 5px;
}
.row > span {
  flex: 1;
}
.row svg {
  color: var(--ink-muted);
  flex-shrink: 0;
}
.row span,
code {
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
}
code {
  max-width: 39%;
  margin-left: auto;
  font-family: var(--font-mono);
}
em {
  color: #047857;
  background: var(--accent-soft);
  padding: 2px 5px;
  font-size: 11px;
  font-style: normal;
  border-radius: 4px;
}
.dirty {
  color: #b45309;
}
i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning);
}
i.failed {
  background: var(--danger);
}
i.active {
  background: var(--accent);
}
footer {
  margin-top: 4px;
  flex-wrap: wrap;
}
footer button {
  flex: 1 0 auto;
  padding: 8px 4px;
  border: 1px solid var(--line-strong);
  font-size: 12px;
}
footer button:last-child {
  color: #047857;
  background: var(--accent-soft);
  border-color: #bfe8db;
}
</style>
