<script setup lang="ts">
import { ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { FolderPlus, X } from '@lucide/vue'

const emit = defineEmits<{
  create: [input: { name: string; path: string }]
}>()

const open = ref(false)
const name = ref('')
const path = ref('')
const submitting = ref(false)

async function submit(): Promise<void> {
  if (!name.value.trim() || !path.value.trim() || submitting.value) return
  submitting.value = true
  try {
    emit('create', { name: name.value, path: path.value })
    open.value = false
    name.value = ''
    path.value = ''
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <Dialog.Root v-model:open="open" lazy-mount unmount-on-exit>
    <Dialog.Trigger class="button button-primary">
      <FolderPlus :size="16" aria-hidden="true" />
      新建项目
    </Dialog.Trigger>
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner">
        <Dialog.Content class="dialog-content">
          <header class="dialog-header">
            <div>
              <span class="eyebrow">PROJECT REGISTRY</span>
              <Dialog.Title>登记项目</Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭" title="关闭">
              <X :size="18" />
            </Dialog.CloseTrigger>
          </header>
          <form class="form-stack" @submit.prevent="submit">
            <label>
              <span>项目名称</span>
              <input v-model="name" name="name" maxlength="120" autocomplete="off" required />
            </label>
            <label>
              <span>绝对路径</span>
              <input v-model="path" name="path" placeholder="/home/user/workspace/project" autocomplete="off" required />
            </label>
            <footer class="dialog-actions">
              <Dialog.CloseTrigger class="button button-secondary">取消</Dialog.CloseTrigger>
              <button class="button button-primary" type="submit" :disabled="submitting">
                <FolderPlus :size="16" aria-hidden="true" />
                登记项目
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>
