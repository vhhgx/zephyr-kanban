<script setup lang="ts">
import { ref } from 'vue'
import { Eye, EyeOff, KeyRound, LogIn, ShieldCheck, Wind } from '@lucide/vue'
import { api } from '../api/client.ts'

const props = defineProps<{ configured: boolean }>()
const emit = defineEmits<{ authorized: [] }>()
const setupToken = ref('')
const password = ref('')
const confirmPassword = ref('')
const showSetupToken = ref(false)
const showPassword = ref(false)
const showConfirmPassword = ref(false)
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
        <span class="brand-mark"><Wind :size="20" /></span>
        <div>
          <p class="eyebrow">ZEPHYR KANBAN / ACCESS</p>
          <h1 id="auth-title">{{ configured ? '登录工作台' : '初始化远程访问' }}</h1>
        </div>
      </header>
      <p v-if="!configured" class="auth-guide">
        首次从局域网或远程访问需先在宿主机执行 <code>zephyr-kanban setup</code> 获取一次性令牌，并设置至少 10 位访问口令。
      </p>
      <p v-else class="auth-guide">
        当前为非本机访问，请输入访问口令以连接工作台。
      </p>
      <form class="form-stack" @submit.prevent="submit">
        <label v-if="!configured">
          CLI 一次性令牌
          <span class="input-with-icon">
            <KeyRound :size="16" />
            <input
              v-model="setupToken"
              :type="showSetupToken ? 'text' : 'password'"
              autocomplete="one-time-code"
              placeholder="粘贴 zephyr-kanban setup 输出的令牌"
              required
            />
            <button
              type="button"
              class="input-eye-btn"
              :aria-label="showSetupToken ? '隐藏一次性令牌' : '显示一次性令牌'"
              @click="showSetupToken = !showSetupToken"
            >
              <EyeOff v-if="showSetupToken" :size="16" />
              <Eye v-else :size="16" />
            </button>
          </span>
        </label>
        <label>
          访问口令
          <span class="input-with-icon">
            <ShieldCheck :size="16" />
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="current-password"
              minlength="10"
              placeholder="至少 10 位字符"
              required
            />
            <button
              type="button"
              class="input-eye-btn"
              :aria-label="showPassword ? '隐藏访问口令' : '显示访问口令'"
              @click="showPassword = !showPassword"
            >
              <EyeOff v-if="showPassword" :size="16" />
              <Eye v-else :size="16" />
            </button>
          </span>
        </label>
        <label v-if="!configured">
          确认访问口令
          <span class="input-with-icon">
            <ShieldCheck :size="16" />
            <input
              v-model="confirmPassword"
              :type="showConfirmPassword ? 'text' : 'password'"
              autocomplete="new-password"
              minlength="10"
              placeholder="再次输入访问口令"
              required
            />
            <button
              type="button"
              class="input-eye-btn"
              :aria-label="showConfirmPassword ? '隐藏确认口令' : '显示确认口令'"
              @click="showConfirmPassword = !showConfirmPassword"
            >
              <EyeOff v-if="showConfirmPassword" :size="16" />
              <Eye v-else :size="16" />
            </button>
          </span>
        </label>
        <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
        <button class="button button-primary auth-submit" type="submit" :disabled="busy">
          <LogIn :size="16" />
          {{ busy ? '正在验证…' : configured ? '登录' : '设置口令并登录' }}
        </button>
      </form>
    </section>
  </main>
</template>
