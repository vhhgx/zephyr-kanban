<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { Copy, KeyRound, Pencil, Plus, ShieldCheck, Trash2 } from '@lucide/vue'
import { deleteAccount, listAccounts, saveAccount, accountPassword, type Account } from './credentials.ts'
import { showToast } from '../../toast.ts'
import { uuid } from '../../uuid.ts'

const props = defineProps<{ projectId: string }>()
const accounts = ref<Account[]>([])
const draft = ref<Account | null>(null)
const password = ref('')
const editing = ref(false)
const busy = ref(false)
const error = ref('')
const removeId = ref('')
const available = !!(window.isSecureContext && globalThis.crypto?.subtle && globalThis.indexedDB)
async function run(action: () => Promise<void>) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await action()
    accounts.value = await listAccounts(props.projectId)
  } catch { error.value = '无法读写本机开发账号，请检查浏览器的站点存储和访问权限。' }
  finally { busy.value = false }
}
function edit(item?: Account) {
  removeId.value = ''
  password.value = ''
  editing.value = !!item
  draft.value = item ? { ...item } : { id: uuid(), label: '', username: '', note: '' }
}
function cancel() {
  draft.value = null
  password.value = ''
}
async function save() {
  if (!draft.value || !draft.value.username.trim() || !editing.value && !password.value) return
  const entry = { ...draft.value }
  await run(async () => {
    await saveAccount(props.projectId, entry, password.value)
    cancel()
    showToast('已保存在当前浏览器', 'success')
  })
}
function remove(id: string) {
  return run(async () => { await deleteAccount(props.projectId, id); removeId.value = '' })
}
async function copy(item: Account, secret = false) {
  try {
    if (!secret) await navigator.clipboard.writeText(item.username)
    else if (typeof ClipboardItem === 'function' && navigator.clipboard.write) {
      const value = accountPassword(props.projectId, item.id).then(text => new Blob([text], { type: 'text/plain' }))
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': value })])
    } else await navigator.clipboard.writeText(await accountPassword(props.projectId, item.id))
    showToast((secret ? '密码' : '账号') + '已复制', 'success')
  } catch { showToast('复制失败，请检查剪贴板权限', 'error') }
}
onMounted(() => { if (available) void run(async () => {}) })
</script>
<template>
  <section class="accounts" aria-label="开发账号">
    <div class="account-bar"><ShieldCheck :size="16" />
      <span>仅保存在当前浏览器，按项目加密。清除站点数据会删除账号。</span>
      <button v-if="!draft && available" type="button" class="button button-primary" @click="edit()"><Plus :size="14" /> 添加账号</button>
    </div>
    <p v-if="!available" role="alert">请使用本机 localhost、127.0.0.1 或 HTTPS 访问，以启用加密存储。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <form v-if="draft" class="account-form" autocomplete="off" @submit.prevent="save">
      <label>用途<input v-model.trim="draft.label" maxlength="80" placeholder="如本地管理员、测试用户" /></label>
      <label>账号<input v-model="draft.username" required maxlength="256" autocomplete="off" placeholder="用户名或邮箱" /></label>
      <label>密码<input v-model="password" :required="!editing" type="password" maxlength="2048" autocomplete="new-password" :placeholder="editing ? '留空保留原密码' : '输入密码'" /></label>
      <label>备注<input v-model.trim="draft.note" maxlength="300" placeholder="如登录入口或环境名称" /></label>
      <div class="form-buttons">
        <button type="button" class="button" :disabled="busy" @click="cancel">取消</button>
        <button type="submit" class="button button-primary" :disabled="busy || !draft.username.trim() || (!editing && !password)">保存账号</button>
      </div>
    </form>
    <div v-else-if="available && !accounts.length && !busy && !error" class="no-accounts"><KeyRound :size="26" /><span>还没有开发账号</span></div>
    <article v-for="item in accounts" v-show="!draft" :key="item.id">
      <div class="identity"><strong>{{ item.label || '开发账号' }}</strong><span>{{ item.username }}</span><small v-if="item.note">{{ item.note }}</small></div>
      <template v-if="removeId === item.id">
        <span>确认删除此账号？</span>
        <button class="button" type="button" @click="removeId = ''">取消</button>
        <button class="button danger" type="button" :disabled="busy" @click="remove(item.id)">确认删除</button>
      </template>
      <template v-else>
        <button class="button" type="button" @click="copy(item)"><Copy :size="13" /> 复制账号</button>
        <button class="button" type="button" @click="copy(item, true)"><KeyRound :size="13" /> 复制密码</button>
        <button class="icon-button" type="button" aria-label="编辑账号" @click="edit(item)"><Pencil :size="14" /></button>
        <button class="icon-button" type="button" aria-label="删除账号" @click="removeId = item.id"><Trash2 :size="14" /></button>
      </template>
    </article>
  </section>
</template>
<style scoped>
.accounts { padding: 18px 22px; overflow: auto; min-width: 0; }
.account-bar, article, .form-buttons { display: flex; align-items: center; gap: 9px; }
.account-bar { font-size: 12px; color: var(--ink-muted); margin-bottom: 15px; }
.account-bar svg { color: var(--accent-dark); flex: none; }
.account-bar span { margin-right: auto; }
.account-form { display: grid; gap: 15px; grid-template-columns: 1fr 1fr; padding: 16px; border-radius: 12px; background: var(--canvas); }
.account-form label, .identity { display: grid; gap: 5px; min-width: 0; font-size: 12px; color: var(--ink-muted); }
.account-form input { min-width: 0; height: 36px; color: var(--ink); }
.form-buttons { grid-column: 1/-1; justify-content: end; }
article { border-top: 1px solid var(--line); padding-block: 14px; }
.identity { margin-right: auto; overflow-wrap: anywhere; }
.identity strong { font-size: 14px; color: var(--ink); }
.no-accounts { display: grid; justify-items: center; gap: 10px; color: var(--ink-muted); padding: 58px 0; }
.danger, [role=alert] { color: var(--danger); }
.button { font-size: 12px; min-height: 32px; white-space: nowrap; }
@media (max-width: 680px) {
  .accounts { padding: 14px; }
  article { flex-wrap: wrap; gap: 6px; }
  .account-form { grid-template-columns: 1fr; }
  .identity { width: 100%; }
}
</style>
