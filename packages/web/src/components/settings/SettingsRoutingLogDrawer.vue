<script setup lang="ts">
import { ref, watch } from 'vue'
import { RefreshCw, X } from '@lucide/vue'
import { api, type RoutingDecision } from '../../api/client.ts'

const props = defineProps<{
  open: boolean
  projectId?: string | undefined
}>()

const emit = defineEmits<{ close: [] }>()

const loading = ref(false)
const error = ref('')
const decisions = ref<readonly RoutingDecision[]>([])
const filterPurpose = ref('')
const filterMode = ref('')
const filterAdapter = ref('')

const PURPOSE_LABELS: Readonly<Record<string, string>> = {
  development: '开发实现',
  rework: '返工修复',
  'document-edit': '文档编辑',
  'requirement-draft': '需求起草',
  'task-split': '任务拆分',
  'project-audit': '项目审查',
  'audit-arbiter': '审查仲裁',
  'memo-digest': '备忘摘要',
}

const MODE_LABELS: Readonly<Record<string, string>> = {
  rule: '规则路由',
  agent: 'Agent 决策',
  manual: '手动指定',
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  const filters: { projectId?: string; purpose?: string; mode?: string; adapter?: string; limit: number } = { limit: 100 }
  if (props.projectId) filters.projectId = props.projectId
  if (filterPurpose.value) filters.purpose = filterPurpose.value
  if (filterMode.value) filters.mode = filterMode.value
  if (filterAdapter.value.trim()) filters.adapter = filterAdapter.value.trim()
  try {
    decisions.value = await api.routingDecisions(filters)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '加载路由决策日志失败'
  } finally {
    loading.value = false
  }
}

watch(() => [props.open, props.projectId] as const, ([isOpen]) => {
  if (isOpen) void load()
}, { immediate: true })

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}
</script>

<template>
  <div v-if="open" class="sc-log-drawer" role="region" aria-label="路由决策日志" @click.self="emit('close')">
    <div class="sc-log-sheet">
      <header class="sc-main-header" style="padding:16px 20px;">
        <div class="sc-main-header-left">
          <h2 class="sc-main-title" style="font-size:16px;">路由决策日志</h2>
          <p class="sc-main-desc">
            运行期只读审计视图，共 {{ decisions.length }} 条记录{{ projectId ? '（已按当前项目筛选）' : '' }}。
          </p>
        </div>
        <button type="button" class="sc-close-btn" aria-label="关闭路由日志" @click="emit('close')">
          <X :size="18" />
        </button>
      </header>

      <div class="sc-log-filters">
        <select v-model="filterPurpose" class="sc-select" style="width:160px;" aria-label="按用途筛选" @change="load">
          <option value="">全部用途</option>
          <option v-for="(label, key) in PURPOSE_LABELS" :key="key" :value="key">{{ label }}</option>
        </select>
        <select v-model="filterMode" class="sc-select" style="width:140px;" aria-label="按模式筛选" @change="load">
          <option value="">全部模式</option>
          <option v-for="(label, key) in MODE_LABELS" :key="key" :value="key">{{ label }}</option>
        </select>
        <input
          v-model="filterAdapter"
          class="sc-input"
          style="flex:1;min-width:130px;"
          placeholder="按适配器筛选（如 codex / claude）…"
          aria-label="按适配器筛选"
          @change="load"
        />
        <button type="button" class="sc-btn" :disabled="loading" @click="load">
          <RefreshCw :size="13" :class="{ 'sc-spin': loading }" />
          {{ loading ? '刷新中' : '刷新' }}
        </button>
      </div>

      <div v-if="error" class="sc-error-banner" style="margin:12px 20px 0;" role="alert">
        <span>{{ error }}</span>
      </div>

      <div class="sc-log-table-wrap">
        <table v-if="decisions.length > 0" class="sc-log-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>用途</th>
              <th>难度</th>
              <th>模式</th>
              <th>CLI / 模型</th>
              <th>耗时</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="d in decisions" :key="d.id">
              <td style="font-family:var(--font-mono);color:var(--sc-ink-muted);white-space:nowrap;">{{ formatTime(d.createdAt) }}</td>
              <td>{{ PURPOSE_LABELS[d.purpose] ?? d.purpose }}</td>
              <td>{{ d.difficulty ?? '—' }}</td>
              <td><span class="sc-tag sc-tag-inherit">{{ MODE_LABELS[d.mode] ?? d.mode }}</span></td>
              <td>
                <code>{{ d.adapter }}</code>
                <span v-if="d.model" style="color:var(--sc-ink-muted);"> · <code>{{ d.model }}</code></span>
              </td>
              <td style="font-family:var(--font-mono);color:var(--sc-ink-muted);white-space:nowrap;">
                {{ d.latencyMs !== null ? `${d.latencyMs}ms` : '—' }}
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else class="sc-empty-box" style="margin:24px 20px;">
          {{ loading ? '正在加载路由决策记录…' : '暂无匹配的路由决策记录' }}
        </div>
      </div>
    </div>
  </div>
</template>
