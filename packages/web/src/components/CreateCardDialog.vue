<script setup lang="ts">
import { computed, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Plus, X } from '@lucide/vue'
import type { CardPriority, CardType, Project } from '@zephyr-kanban/core'
import AppSelect from './AppSelect.vue'

type CreatableCardType = Exclude<CardType, 'project'>

const CARD_TYPE_OPTIONS: readonly { value: CreatableCardType; label: string }[] = [
  { value: 'requirement', label: '需求' },
  { value: 'feature', label: '功能' },
  { value: 'bug', label: '缺陷' },
  { value: 'task', label: '任务' },
  { value: 'acceptance', label: '验收' },
]
const PRIORITY_OPTIONS: readonly { value: CardPriority; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
]

const props = defineProps<{ projects: readonly Project[]; currentProjectId: string | null }>()
const emit = defineEmits<{
  create: [input: {
    projectId: string
    type: CreatableCardType
    title: string
    body: string
    acceptanceCriteria: string
    priority: CardPriority
    tags: readonly string[]
  }]
}>()

const open = ref(false)
const type = ref<CreatableCardType>('task')
const title = ref('')
const body = ref('')
const acceptanceCriteria = ref('')
const projectId = ref(props.currentProjectId ?? props.projects[0]?.id ?? '')
const priority = ref<CardPriority>('none')
const tags = ref('')

const projectOptions = computed(() => props.projects.map(project => ({ value: project.id, label: project.name })))
// AppSelect 的 v-model 是 string，这里用 computed 桥接回窄类型。
const typeModel = computed<string>({
  get: () => type.value,
  set: value => { type.value = value as CreatableCardType },
})
const priorityModel = computed<string>({
  get: () => priority.value,
  set: value => { priority.value = value as CardPriority },
})

function submit(): void {
  if (!title.value.trim() || !projectId.value) return
  emit('create', {
    projectId: projectId.value,
    type: type.value,
    title: title.value,
    body: body.value,
    acceptanceCriteria: acceptanceCriteria.value,
    priority: priority.value,
    tags: tags.value.split(',').map(item => item.trim()).filter(Boolean),
  })
  open.value = false
  title.value = ''
  body.value = ''
  acceptanceCriteria.value = ''
}
</script>

<template>
  <Dialog.Root v-model:open="open" lazy-mount unmount-on-exit :close-on-interact-outside="false">
    <Dialog.Trigger class="button button-primary">
      <Plus :size="16" aria-hidden="true" />
      新建卡片
    </Dialog.Trigger>
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner" @click.self="open = false">
        <Dialog.Content class="dialog-content dialog-content-wide">
          <header class="dialog-header">
            <div>
              <span class="eyebrow">WORK ITEM</span>
              <Dialog.Title>新建卡片</Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭" title="关闭">
              <X :size="18" />
            </Dialog.CloseTrigger>
          </header>
          <form class="form-stack" @submit.prevent="submit">
            <div class="form-grid">
              <label>
                <span>所属项目</span>
                <AppSelect v-model="projectId" :options="projectOptions" aria-label="所属项目" />
              </label>
              <label>
                <span>卡片类型</span>
                <AppSelect v-model="typeModel" :options="CARD_TYPE_OPTIONS" aria-label="卡片类型" />
              </label>
              <label>
                <span>优先级</span>
                <AppSelect v-model="priorityModel" :options="PRIORITY_OPTIONS" aria-label="优先级" />
              </label>
              <label>
                <span>标题</span>
                <input v-model="title" maxlength="240" autocomplete="off" required />
              </label>
            </div>
            <label>
              <span>正文</span>
              <textarea v-model="body" rows="5" />
            </label>
            <label>
              <span>验收标准</span>
              <textarea v-model="acceptanceCriteria" rows="3" />
            </label>
            <label>
              <span>标签（逗号分隔）</span>
              <input v-model="tags" maxlength="400" autocomplete="off" />
            </label>
            <footer class="dialog-actions">
              <Dialog.CloseTrigger class="button button-secondary">取消</Dialog.CloseTrigger>
              <button class="button button-primary" type="submit">
                <Plus :size="16" aria-hidden="true" />
                创建卡片
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>
