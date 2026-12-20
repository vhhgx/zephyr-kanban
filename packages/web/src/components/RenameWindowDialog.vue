<script setup lang="ts">
import { ref } from 'vue'
import BaseDialog from './BaseDialog.vue'

const props = defineProps<{ defaultName: string; customName: string }>()
const emit = defineEmits<{ close: []; save: [name: string] }>()
const name = ref(props.customName || props.defaultName)
</script>

<template>
  <BaseDialog title="重命名窗口" content-class="window-rename" @close="emit('close')">
    <form @submit.prevent="emit('save', name.trim())">
      <input v-model="name" aria-label="窗口名称" :placeholder="defaultName" maxlength="80" autofocus
        @focus="($event.target as HTMLInputElement).select()" />
      <footer>
        <button type="button" class="reset-name" @click="emit('save', '')">恢复默认名称</button>
        <button type="button" class="button button-secondary" @click="emit('close')">取消</button>
        <button type="submit" class="button button-primary" :disabled="!name.trim()">保存</button>
      </footer>
    </form>
  </BaseDialog>
</template>

<style scoped>
form { padding: 18px 20px; }
input { width: 100%; padding: 9px 10px; border: 1px solid var(--line-strong); border-radius: 8px; }
footer { display: flex; gap: 8px; margin-top: 18px; align-items: center; }
.reset-name { border: none; padding: 0; margin-right: auto; background: transparent; color: var(--accent-dark); font-size: 13px; cursor: pointer; }
</style>
