<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { FileUp, Sparkles } from '@lucide/vue'
import type { BoardMode, Card, Project } from '@zephyr-kanban/core'
import { api } from '../../api/client.ts'
import { importDocument } from './importDocument.ts'
import ModulePicker from './ModulePicker.vue'
import AppSelect from '../AppSelect.vue'
import BaseDialog from '../BaseDialog.vue'

const props = defineProps<{ projects: readonly Project[]; mode: BoardMode }>()
const emit = defineEmits<{ close: []; created: [card: Card, analyze: boolean]; chat: [] }>()
const work = computed(() => props.mode === 'work')
const title = ref('')
const body = ref('')
const file = ref<HTMLInputElement | null>(null)
const projectId = ref('')
const moduleId = ref('')
watch(projectId, () => {
  moduleId.value = ''
})
const busy = ref(false)
const error = ref('')
const options = computed(() => [
  { value: '', label: '未分配' },
  ...props.projects
    .filter((project) => project.status === 'active')
    .map((p) => ({ value: p.id, label: p.name, hint: p.path })),
])

function fillExample() {
  if (title.value || body.value || busy.value) return
  title.value = '策划一次双十一营销活动'
  body.value = [
    '## 活动目标',
    '明确目标人群和渠道，确认预算后安排投放，活动结束后根据数据复盘。',
    '',
    '## 工作安排',
    '- [ ] 分析目标用户',
    '- [ ] 制定活动方案',
    '- [ ] 确定活动预算',
    '- [ ] 准备宣传素材',
    '- [ ] 安排渠道投放',
    '- [ ] 跟踪活动数据',
    '- [ ] 输出活动复盘报告',
    '',
    '## 交付标准',
    '提交活动方案、预算清单、渠道投放数据和复盘报告。预算上限、负责人和排期均待确认。',
  ].join('\n')
  error.value = ''
}

async function importFile() {
  const selected = file.value?.files?.[0]
  if (!selected || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const content = await importDocument(selected, body.value)
    body.value = content.body
    if (!title.value.trim()) title.value = content.title
  } catch (cause) {
    error.value =
      cause instanceof TypeError ? '请使用 UTF-8 编码的文档' : cause instanceof Error ? cause.message : '无法读取文档'
  } finally {
    if (file.value) file.value.value = ''
    busy.value = false
  }
}

async function submit(analyze: boolean) {
  if (busy.value || !title.value.trim()) return
  busy.value = true
  error.value = ''
  try {
    const card = await api.createCard({
      ...(moduleId.value && !work.value ? { repoScope: [moduleId.value] } : {}),
      mode: props.mode,
      projectId: projectId.value || null,
      type: 'requirement',
      columnKey: 'backlog',
      title: title.value.trim(),
      body: body.value.trim(),
    })
    emit('created', card, analyze)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <BaseDialog
    :title="work ? '新建工作目标' : '新建需求'"
    :close-disabled="busy"
    :can-close="() => !busy"
    @close="emit('close')"
  >
    <form class="intake" @submit.prevent="submit(false)">
      <div v-if="work && !title && !body" class="example">
        <small>没有现成文档？</small>
        <button type="button" :disabled="busy" @click="fillExample">填入双十一营销活动示例</button>
      </div>
      <label
        >{{ work ? '工作目标' : '需求标题' }}
        <input
          v-model="title"
          class="std-input"
          maxlength="240"
          required
          :placeholder="work ? '例如，策划双十一活动' : '一句话描述想要实现的功能'"
        />
      </label>
      <label
        >{{ work ? '工作文档' : '需求文档' }}
        <textarea
          v-model="body"
          :disabled="busy"
          class="std-input"
          rows="7"
          maxlength="65536"
          :placeholder="
            work ? '补充时间、资源和预期成果，或导入已有文档。' : '填写背景、目标和验收标准，或导入已有文档。'
          "
        />
      </label>
      <div class="import">
        <input ref="file" type="file" hidden accept=".md,.markdown,.txt,.csv,.docx" @change="importFile" />
        <button type="button" class="button" :disabled="busy" @click="file?.click()">
          <FileUp :size="14" /> 导入文档
        </button>
        <small>Word (.docx) · Markdown · TXT · CSV</small>
      </div>
      <div class="target">
        <span>所属项目</span>
        <AppSelect v-model="projectId" :options="options" aria-label="所属项目" />
        <small v-if="!projectId">保存在看板中，可稍后分配</small>
      </div>
      <ModulePicker
        v-if="!work && projectId"
        v-model="moduleId"
        :project="projects.find((p) => p.id === projectId)"
        :disabled="busy"
      />
      <p v-if="error" role="alert">{{ error }}</p>
      <footer>
        <button v-if="!work && !body && !title" class="button" type="button" @click="emit('chat')">
          <Sparkles :size="14" /> 先和 AI 讨论
        </button>
        <button type="submit" class="button" :class="{ 'button-primary': !work }" :disabled="!title.trim() || busy">
          {{ work ? '保存到工作池' : '保存到需求池' }}
        </button>
        <button
          v-if="work"
          class="button button-primary"
          type="button"
          :disabled="!title.trim() || busy"
          @click="submit(true)"
        >
          <Sparkles :size="14" /> 保存并分析目标
        </button>
      </footer>
    </form>
  </BaseDialog>
</template>

<style scoped>
.intake {
  display: grid;
  gap: 15px;
  overflow-y: auto;
  padding: 18px 22px;
  font-size: 13px;
}
.example {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.example button {
  padding: 3px;
  color: var(--accent-dark);
  font: inherit;
  cursor: pointer;
  border: none;
  background: transparent;
}
.example button:hover {
  text-decoration: underline;
}
.intake label {
  display: grid;
  gap: 7px;
  font-weight: 600;
}
.intake .std-input {
  font-weight: 400;
  width: 100%;
  font-size: 14px;
}
.intake textarea {
  resize: vertical;
  min-height: 112px;
  height: auto;
  line-height: 1.65;
}
.import,
.target,
footer {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.target > :nth-child(2) {
  max-width: 220px;
  min-width: 122px;
}
.intake small {
  color: var(--ink-muted);
  font-size: 12px;
}
.intake p {
  margin: 0;
  color: var(--danger);
}
footer {
  justify-content: flex-end;
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
</style>
