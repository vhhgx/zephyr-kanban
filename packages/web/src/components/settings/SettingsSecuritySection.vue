<script setup lang="ts">
import { ref } from 'vue'
import { Copy, KeyRound, LogOut, Trash2 } from '@lucide/vue'
import type { UpdateSettingsInput } from '@zephyr-kanban/core'
import type { AccessTokenInfo } from '../../api/client.ts'

const props = defineProps<{
  isProjectScope: boolean
  allowDangerousPermissionModes: boolean
  canLogout: boolean
  tokens: readonly AccessTokenInfo[]
  tokenBusy: boolean
  issuedToken: { token: string; label: string } | null
}>()

const emit = defineEmits<{
  updateGlobal: [patch: UpdateSettingsInput, label: string]
  createToken: [label: string, scopes: string[]]
  revokeToken: [id: string]
  logout: []
  toast: [message: string]
}>()

const tokenLabel = ref('')
const tokenScopes = ref<string[]>(['read', 'approve', 'write', 'terminal'])
const copied = ref(false)

function submitToken(): void {
  const label = tokenLabel.value.trim()
  if (!label || tokenScopes.value.length === 0) return
  emit('createToken', label, [...tokenScopes.value])
  tokenLabel.value = ''
  copied.value = false
}

async function copyIssuedToken(): Promise<void> {
  if (!props.issuedToken) return
  try {
    await navigator.clipboard.writeText(props.issuedToken.token)
    copied.value = true
    emit('toast', '已复制访问令牌到剪贴板')
  } catch {
    emit('toast', '无法访问剪贴板，请手动选中复制')
  }
}
</script>

<template>
  <!-- 卡片 1：高风险权限闸门 & 会话 -->
  <section id="sec-sec-perm" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>高风险执行权限总闸</h3>
        <p>仅允许本机回环或拥有 admin 权限的令牌修改此项。</p>
      </div>
      <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
    </div>
    <div class="sc-card-body">
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">编排允许危险权限档</span>
            <span class="sc-tag sc-tag-danger">无沙箱风险</span>
          </div>
          <p class="sc-desc">
            允许编排 / 协同执行选用无沙箱完全访问档（如 <code>danger-full-access</code>、<code>bypassPermissions</code>、<code>yolo</code>）。默认关闭并拒绝；开启后仅在人工选用该档位时生效。
          </p>
        </div>
        <div class="sc-control align-end">
          <button
            type="button"
            class="sc-switch danger-switch"
            role="switch"
            :aria-checked="allowDangerousPermissionModes"
            aria-label="编排允许危险权限档"
            :disabled="isProjectScope"
            @click="emit('updateGlobal', { orchestrationAllowDangerousPermissionModes: !allowDangerousPermissionModes }, '允许危险权限档')"
          />
        </div>
      </div>

      <div v-if="canLogout" class="sc-row">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">当前登录会话</span></div>
          <p class="sc-desc">退出后当前浏览器需要重新输入口令才能访问看板。</p>
        </div>
        <div class="sc-control align-end">
          <button type="button" class="sc-btn danger" @click="emit('logout')">
            <LogOut :size="14" />
            退出登录
          </button>
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 2：API 访问令牌 -->
  <section id="sec-sec-tokens" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>API 访问令牌</h3>
        <p>移动端 / 局域网访问用的 API 令牌；创建后仅完整显示一次，吊销后立即失效。</p>
      </div>
    </div>
    <div class="sc-card-body padded">
      <div v-if="issuedToken" class="sc-token-banner">
        <div>
          <div style="font-size:11.5px;font-weight:600;color:var(--sc-accent-deep);margin-bottom:3px;">
            新令牌「{{ issuedToken.label }}」已生成（关闭后不再显示）
          </div>
          <code>{{ issuedToken.token }}</code>
        </div>
        <button type="button" class="sc-btn primary sm" @click="copyIssuedToken">
          <Copy :size="13" />
          {{ copied ? '已复制' : '复制' }}
        </button>
      </div>

      <div v-if="tokens.length > 0">
        <div
          v-for="token in tokens"
          :key="token.id"
          class="sc-token-item"
          :class="{ revoked: token.revokedAt !== null }"
        >
          <div class="sc-token-meta">
            <strong>
              <KeyRound :size="13" />
              {{ token.label }}
              <span v-if="token.revokedAt !== null" class="sc-tag sc-tag-inherit">已吊销</span>
            </strong>
            <small>
              权限：{{ token.scopes.join(', ') }}
              · 创建于 {{ new Date(token.createdAt).toLocaleDateString('zh-CN') }}
              {{ token.lastUsedAt ? ' · 最近使用 ' + new Date(token.lastUsedAt).toLocaleDateString('zh-CN') : '' }}
            </small>
          </div>
          <button
            v-if="token.revokedAt === null"
            type="button"
            class="sc-btn danger sm"
            :disabled="tokenBusy"
            @click="emit('revokeToken', token.id)"
          >
            <Trash2 :size="13" />
            吊销
          </button>
        </div>
      </div>
      <div v-else class="sc-empty-box">暂无访问令牌，可在下方创建用于移动端或脚本调用的令牌。</div>

      <div class="sc-token-form">
        <div style="display:flex;flex-direction:column;gap:8px;">
          <input
            v-model="tokenLabel"
            class="sc-input"
            placeholder="令牌备注（如：手机端 Safari）"
            maxlength="80"
            aria-label="令牌备注"
          />
          <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--sc-ink-sec);">
            <label
              v-for="scope in ['read', 'approve', 'write', 'terminal', 'admin']"
              :key="scope"
              style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"
            >
              <input v-model="tokenScopes" type="checkbox" :value="scope" style="accent-color:var(--sc-accent-dark);" />
              {{ scope }}
            </label>
          </div>
        </div>
        <button
          type="button"
          class="sc-btn primary"
          :disabled="tokenBusy || tokenLabel.trim() === '' || tokenScopes.length === 0"
          @click="submitToken"
        >
          <KeyRound :size="14" />
          创建令牌
        </button>
      </div>
    </div>
  </section>
</template>
