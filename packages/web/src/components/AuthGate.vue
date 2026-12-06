<script setup lang="ts">
import { ref } from 'vue'
import { KeyRound, LogIn, ShieldCheck, Wind } from '@lucide/vue'
import { api } from '../api/client.ts'

const props = defineProps<{ configured: boolean }>()
const emit = defineEmits<{ authorized: [] }>()
const setupToken = ref('')
const password = ref('')
const confirmPassword = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

async function submit(): Promise<void> {
  error.value = null
  if (!props.configured && password.value !== confirmPassword.value) {
    error.value = '两次输入的访问口令不一致'
    return
  }
  busy.value = true
  try {
    if (props.configured) await api.login(password.value)
    else await api.setup(setupToken.value, password.value)
    emit('authorized')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '认证失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="auth-screen">
    <section class="auth-panel" aria-labelledby="auth-title">
      <header>
        <span class="brand-mark"><Wind :size="21" /></span>
        <div>
          <p class="eyebrow">ZEPHYR KANBAN / ACCESS</p>
          <h1 id="auth-title">{{ configured ? '连接工作流' : '完成首次设置' }}</h1>
        </div>
      </header>
      <form class="form-stack" @submit.prevent="submit">
        <label v-if="!configured">
          CLI 一次性令牌
          <span class="input-with-icon">
            <KeyRound :size="16" />
            <input v-model="setupToken" autocomplete="one-time-code" required />
          </span>
        </label>
        <label>
          访问口令
          <span class="input-with-icon">
            <ShieldCheck :size="16" />
            <input v-model="password" type="password" autocomplete="current-password" minlength="10" required />
          </span>
        </label>
        <label v-if="!configured">
          确认访问口令
          <span class="input-with-icon">
            <ShieldCheck :size="16" />
            <input v-model="confirmPassword" type="password" autocomplete="new-password" minlength="10" required />
          </span>
        </label>
        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
        <button class="button button-primary auth-submit" type="submit" :disabled="busy">
          <LogIn :size="16" />
          {{ busy ? '正在验证' : configured ? '登录' : '设置并登录' }}
        </button>
      </form>
    </section>
  </main>
</template>
