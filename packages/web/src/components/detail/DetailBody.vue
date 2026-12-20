<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Code2, Eye, FileSearch, ListTodo, Trash2 } from '@lucide/vue'
import type { Card, ChecklistItem } from '@zephyr-kanban/core'
import MarkdownRender from 'markstream-vue'
import { MARKSTREAM_CUSTOM_ID } from '../../markstream.ts'

// tagList 保持声明（接口名不变）：标签按原型搬到右侧属性栏渲染，
// 这里不再重复显示一份，避免同一浮窗里出现两处标签。
const props = defineProps<{
  cardType: Card['type']
  work?: boolean
  isReviewCard: boolean
  todoMode: boolean
  bodyText: string
  renderedBody: string
  checklist: readonly ChecklistItem[]
  tagList: readonly string[]
  documentReviewId: string | null
}>()
const emit = defineEmits<{
  'update-editable': [field: 'title' | 'body', event: Event]
  'save-editable': []
  'toggle-todo': []
  'capture-selection': []
  'toggle-checklist': [item: ChecklistItem]
  'rename-checklist': [item: ChecklistItem, event: Event]
  'delete-checklist': [item: ChecklistItem]
  'submit-checklist': []
  'open-document': [reviewId: string]
}>()

const checklistDraft = defineModel<string>('checklistDraft', { required: true })
const titleEditor = ref<HTMLElement | null>(null)
const bodyEditor = ref<HTMLElement | null>(null)
const newChecklistInput = ref<HTMLInputElement | null>(null)
/** 非审阅卡默认展示 Markdown 渲染态；点击正文或切换按钮进入源码编辑，失焦保存并回到渲染态。 */
const editingBody = ref(false)
const showRenderedBody = computed(() => !props.isReviewCard && !editingBody.value && props.bodyText.trim() !== '')

async function enterBodyEdit(): Promise<void> {
  if (props.isReviewCard) return
  editingBody.value = true
  await nextTick()
  if (bodyEditor.value !== null) {
    bodyEditor.value.innerText = props.bodyText
    bodyEditor.value.focus()
  }
}

function handlePreviewClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  if (target?.closest('a, button') !== null) return
  const selection = window.getSelection()?.toString() ?? ''
  if (selection.length > 0) return
  void enterBodyEdit()
}

function finishBodyEdit(): void {
  emit('save-editable')
  editingBody.value = false
}

watch(() => props.isReviewCard, review => {
  if (review) editingBody.value = false
})

function updateEditable(field: 'title' | 'body', event: Event): void {
  emit('update-editable', field, event)
}

function saveEditableContent(): void {
  emit('save-editable')
}

function finishTitleEdit(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  event.preventDefault()
  ;(event.currentTarget as HTMLElement).blur()
}

function toggleTodoMode(): void {
  emit('toggle-todo')
}

function captureBodySelection(): void {
  emit('capture-selection')
}

function toggleChecklist(item: ChecklistItem): void {
  emit('toggle-checklist', item)
}

function renameChecklist(item: ChecklistItem, event: Event): void {
  emit('rename-checklist', item, event)
}

function deleteChecklist(item: ChecklistItem): void {
  emit('delete-checklist', item)
}

function addChecklist(): void {
  emit('submit-checklist')
}

defineExpose({ titleEditor, bodyEditor, newChecklistInput })
</script>

<template>
            <section class="task-content-tab ticktick-content">
              <div class="ticktick-title-row">
                <Dialog.Title>
                  <div
                    ref="titleEditor"
                    class="editable-title"
                    :contenteditable="cardType === 'project' ? false : 'plaintext-only'"
                    role="textbox"
                    :aria-label="cardType === 'project' ? '项目卡标题跟随项目名，不可编辑' : '卡片标题'"
                    data-placeholder="卡片标题"
                    @input="updateEditable('title', $event)"
                    @keydown="finishTitleEdit"
                    @blur="saveEditableContent"
                  />
                </Dialog.Title>
                <div v-if="!isReviewCard" class="title-tools">
                  <button
                    v-if="bodyText.trim() !== ''"
                    type="button"
                    class="body-mode-toggle"
                    :aria-label="editingBody ? '预览' : work ? '编辑' : '源码'"
                    :title="editingBody ? '完成编辑并预览 Markdown' : '编辑 Markdown 源码'"
                    @pointerdown.prevent
                    @click="editingBody ? finishBodyEdit() : enterBodyEdit()"
                  >
                    <Eye v-if="editingBody" :size="12" />
                    <Code2 v-else :size="12" />
                    <span>{{ editingBody ? '预览' : work ? '编辑' : '源码' }}</span>
                  </button>
                  <button class="todo-toggle" type="button" :aria-label="todoMode ? '转换为正文' : '转换为 Todo'" :title="todoMode ? '转换为正文' : '转换为 Todo'" @pointerdown.prevent @click="toggleTodoMode">
                    <ListTodo :size="17" />
                  </button>
                </div>
              </div>
              <slot />
              <div class="ticktick-body">
                <article
                  v-if="isReviewCard"
                  class="vp-doc review-body-doc"
                  @mouseup="captureBodySelection"
                  v-html="renderedBody"
                />
                <div
                  v-else-if="showRenderedBody"
                  class="body-rendered-preview"
                  title="点击编辑源码"
                  @click="handlePreviewClick"
                >
                  <MarkdownRender
                    mode="chat"
                    html-policy="escape"
                    :custom-id="MARKSTREAM_CUSTOM_ID"
                    :content="bodyText"
                    :final="true"
                    :fade="false"
                    :max-live-nodes="0"
                    :render-code-blocks-as-pre="true"
                    :typewriter="false"
                  />
                </div>
                <div
                  v-else
                  ref="bodyEditor"
                  class="inline-body-editor"
                  contenteditable="plaintext-only"
                  role="textbox"
                  aria-label="卡片正文"
                  aria-multiline="true"
                  :data-placeholder="todoMode ? '添加详情；以「验收标准：」开头的行会作为验收标准' : '添加描述；以「验收标准：」开头的行会作为验收标准'"
                  @input="updateEditable('body', $event)"
                  @blur="finishBodyEdit"
                />
              </div>
              <div v-if="todoMode" class="detail-block">
                <div class="detail-kicker">检查项</div>
                <ol class="ticktick-checklist">
                  <li v-for="item in checklist" :key="item.id" :class="{ completed: item.completed }">
                    <button class="checklist-box" type="button" :aria-label="item.completed ? '恢复 Checklist' : '完成 Checklist'" @click="toggleChecklist(item)"><span class="cb-box" /></button>
                    <div
                      class="checklist-title"
                      contenteditable="plaintext-only"
                      role="textbox"
                      aria-label="Todo 内容"
                      @keydown.enter.prevent="($event.target as HTMLElement).blur()"
                      @blur="renameChecklist(item, $event)"
                    >{{ item.title }}</div>
                    <button class="todo-delete" type="button" title="删除 Todo" aria-label="删除 Todo" @click="deleteChecklist(item)"><Trash2 :size="14" /></button>
                  </li>
                </ol>
                <form class="checklist-create todo-create" @submit.prevent="addChecklist()">
                  <input ref="newChecklistInput" v-model="checklistDraft" maxlength="500" placeholder="添加 Todo，按回车继续" aria-label="添加 Todo" />
                </form>
              </div>
              <button
                v-if="documentReviewId !== null"
                class="document-review-launch button button-secondary"
                type="button"
                @click="emit('open-document', documentReviewId)"
              ><FileSearch :size="16" /> 打开选区批注文档审阅</button>
            </section>
</template>
