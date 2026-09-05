<script setup lang="ts">
import { ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Plus, X } from '@lucide/vue'
import type { CardType } from '@zephyr-kanban/core'

type CreatableCardType = Exclude<CardType, 'project'>

const emit = defineEmits<{
  create: [input: {
    type: CreatableCardType
    title: string
    body: string
    acceptanceCriteria: string
  }]
}>()

const open = ref(false)
const type = ref<CreatableCardType>('task')
const title = ref('')
const body = ref('')
const acceptanceCriteria = ref('')

function submit(): void {
  if (!title.value.trim()) return
  emit('create', {
    type: type.value,
    title: title.value,
    body: body.value,
    acceptanceCriteria: acceptanceCriteria.value,
  })
  open.value = false
  title.value = ''
  body.value = ''
  acceptanceCriteria.value = ''
}
</script>

<template>
  <Dialog.Root v-model:open="open" lazy-mount unmount-on-exit>
    <Dialog.Trigger class="button button-primary">
      <Plus :size="16" aria-hidden="true" />
      新建卡片
    </Dialog.Trigger>
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner">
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
                <span>卡片类型</span>
                <select v-model="type">
                  <option value="requirement">需求</option>
                  <option value="bug">缺陷</option>
                  <option value="task">任务</option>
                  <option value="acceptance">验收</option>
                </select>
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
