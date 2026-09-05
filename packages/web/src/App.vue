<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { api } from './api/client.ts'
import AuthGate from './components/AuthGate.vue'

const loading = ref(true)
const configured = ref(true)
const authorized = ref(false)
const error = ref<string | null>(null)

async function checkAuth(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const status = await api.authStatus()
    configured.value = status.configured
    authorized.value = status.authenticated
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '服务不可用'
  } finally {
    loading.value = false
  }
}

onMounted(checkAuth)
</script>

<template>
  <div v-if="loading" class="loading-state app-loading" aria-live="polite">
    <RefreshCw :size="20" class="spin" />
    正在连接本地服务
  </div>
  <main v-else-if="error" class="fatal-state">
    <p>{{ error }}</p>
    <button class="button button-primary" type="button" @click="checkAuth">重试</button>
  </main>
  <AuthGate v-else-if="!authorized" :configured="configured" @authorized="authorized = true" />
  <RouterView v-else />
</template>
