<script setup lang="ts">
import { ref } from 'vue'
import { Flag, MoreHorizontal } from '@lucide/vue'
import type { CardTreeNode } from '@zephyr-kanban/core'
import { openCollaboration } from '../../collaboration.ts'
import { cardCode } from '../../card-code.ts'
import { PRIORITY_COLORS } from './activity.ts'

defineProps<{
  subtasks: readonly CardTreeNode[]
  createOpen: boolean
}>()
const emit = defineEmits<{
  open: [subtask: CardTreeNode, event: MouseEvent]
  menu: [subtask: CardTreeNode, event: MouseEvent]
  submit: []
  'close-create': []
}>()

const draft = defineModel<string>('draft', { required: true })
const newSubtaskInput = ref<HTMLInputElement | null>(null)

function openSubtask(subtask: CardTreeNode, event: MouseEvent): void {
  emit('open', subtask, event)
}

function openSubtaskMenu(subtask: CardTreeNode, event: MouseEvent): void {
  emit('menu', subtask, event)
}

function addSubtask(): void {
  emit('submit')
}

function closeSubtaskCreate(): void {
  emit('close-create')
}

defineExpose({ newSubtaskInput })
</script>

<template>
            <!-- 空态不渲染：子节点都是 v-if，section 本身若无条件保留，就会在
                 .detail-layout 里留下一个 0 高度但照样吃 gap 的空壳。 -->
            <section v-if="subtasks.length || createOpen" class="task-structure-tab" data-detail-section="tasks">
              <div v-if="subtasks.length" class="detail-kicker">子任务</div>
              <ol v-if="subtasks.length" class="subtask-list">
                <li v-for="subtask in subtasks" :key="subtask.id" class="subtask-card">
                  <span class="subtask-code" :data-type="subtask.type">
                    <span class="type-dot" />
                    {{ cardCode(subtask) }}
                  </span>
                  <button type="button" class="subtask-open" :title="`打开子任务「${subtask.title}」`" @contextmenu.prevent="openCollaboration(subtask)" @click="openSubtask(subtask, $event)">
                    <span class="subtask-name">{{ subtask.title }}</span>
                    <Flag v-if="subtask.priority !== 'none'" class="subtask-priority-flag" :size="13" :style="{ color: PRIORITY_COLORS[subtask.priority] }" />
                  </button>
                  <button type="button" class="subtask-more" title="子任务操作" aria-label="子任务操作" @click="openSubtaskMenu(subtask, $event)"><MoreHorizontal :size="15" /></button>
                </li>
              </ol>
              <form v-if="createOpen" class="checklist-create subtask-create" @submit.prevent="addSubtask">
                <input
                  ref="newSubtaskInput"
                  v-model="draft"
                  maxlength="240"
                  placeholder="添加子任务，按回车继续"
                  aria-label="添加子任务"
                  @blur="closeSubtaskCreate"
                />
              </form>
            </section>
</template>
