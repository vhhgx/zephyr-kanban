<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { ChevronDown, Copy, KeyRound, LogOut, Settings, Trash2, X } from '@lucide/vue'
import type { GitSplitGranularity } from '@zephyr-kanban/core'
import { api, type AccessTokenInfo, type AuthStatus, type RuntimeInfo } from '../api/client.ts'
import { adapterName, adapterSelectOptions } from '../agent-options.ts'
import { applyPreferredFont } from '../fonts.ts'
import { useTerminalPrefsStore } from '../stores/terminal-prefs.ts'
import AppSelect from './AppSelect.vue'

const terminalPrefs = useTerminalPrefsStore()
type TerminalCursorStyle = 'block' | 'underline' | 'bar'

const emit = defineEmits<{ close: [] }>()
const defaultAdapter = ref('')
const defaultPermissionModes = ref<Record<string, string>>({})
const defaultPermissionMode = ref('')
const gitSplitGranularity = ref<GitSplitGranularity>('task')
const gitGuideDismissed = ref(false)
const worktreeRetention = ref<'keep' | 'merge-and-delete'>('keep')
const preferredFont = ref('')
const gitAutoCommitNonWorktree = ref(false)
const gitCommitTemplate = ref('')
// 终端外观：本地 ref 承担输入框的即时预览（空串/NaN 不能直接进 store），落库时归一化。
const terminalFontFamily = ref('')
const terminalFontSize = ref<string | number>('')
const terminalLineHeight = ref<string | number>('')
const terminalCursorStyle = ref<TerminalCursorStyle>('block')
const terminalCursorBlink = ref(true)
const runtime = ref<RuntimeInfo | null>(null)
const authStatus = ref<AuthStatus | null>(null)
const tokens = ref<readonly AccessTokenInfo[]>([])
const tokenLabel = ref('')
const tokenScopes = ref<string[]>(['read', 'approve', 'write', 'terminal'])
const issuedToken = ref<{ token: string; label: string } | null>(null)
const tokenBusy = ref(false)
const copiedToken = ref(false)
const busy = ref(false)
const saved = ref(false)
const error = ref<string | null>(null)
const tokensGroup = ref<HTMLElement | null>(null)

// 选中的默认 CLI（空值 = 跟随启动参数/运行时默认）
const effectiveDefaultAdapter = computed(() => defaultAdapter.value || runtime.value?.defaultAdapter || 'codex')
// 其权限模式选项来自该适配器声明的档位
const permissionModeOptions = computed(() => {
  const adapter = runtime.value?.adapters.find(item => item.type === effectiveDefaultAdapter.value)
  return [
    { value: '', label: `跟随 ${adapterName(effectiveDefaultAdapter.value)} 默认（${adapter?.defaultPermissionMode ?? 'default'}）` },
    ...(adapter?.permissionModes ?? []).map(mode => ({ value: mode, label: mode })),
  ]
})

// 界面上的开关语义是"显示引导"，存储字段是"已关闭引导"，取反桥接。
const guideEnabled = computed<boolean>({
  get: () => !gitGuideDismissed.value,
  set: value => { gitGuideDismissed.value = !value; persist() },
})
const defaultAdapterOptions = computed(() => [
  { value: '', label: `跟随启动参数（--adapter，当前：${runtime.value?.defaultAdapter ?? 'codex'}）` },
  ...adapterSelectOptions(runtime.value),
])

onMounted(async () => {
  try {
    const [settings, runtimeInfo, auth, tokenList] = await Promise.all([
      api.settings(),
      api.runtime().catch(() => null),
      api.authStatus().catch(() => null),
      api.tokens().catch(() => [] as AccessTokenInfo[]),
    ])
    authStatus.value = auth
    tokens.value = tokenList
    defaultAdapter.value = settings.defaultAdapter ?? ''
    gitSplitGranularity.value = settings.gitSplitGranularity
    gitGuideDismissed.value = settings.gitGuideDismissed
    worktreeRetention.value = settings.worktreeRetention
    defaultPermissionModes.value = { ...settings.defaultPermissionModes }
    defaultPermissionMode.value = settings.defaultPermissionModes[effectiveDefaultAdapter.value] ?? ''
    runtime.value = runtimeInfo
    preferredFont.value = settings.preferredFont ?? ''
    applyPreferredFont(settings.preferredFont)
    gitAutoCommitNonWorktree.value = settings.gitAutoCommitNonWorktree
    gitCommitTemplate.value = settings.gitCommitTemplate
    terminalFontFamily.value = settings.terminalFontFamily ?? ''
    terminalFontSize.value = settings.terminalFontSize === null ? '' : String(settings.terminalFontSize)
    terminalLineHeight.value = settings.terminalLineHeight === null ? '' : String(settings.terminalLineHeight)
    terminalCursorStyle.value = settings.terminalCursorStyle ?? 'block'
    terminalCursorBlink.value = settings.terminalCursorBlink ?? true
    terminalPrefs.hydrate({
      fontFamily: settings.terminalFontFamily,
      fontSize: settings.terminalFontSize,
      lineHeight: settings.terminalLineHeight,
      cursorStyle: settings.terminalCursorStyle,
      cursorBlink: settings.terminalCursorBlink,
    })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取全局设置'
  }
})

// 仅在本机回环以外（真的存在登录会话）时提供登出
const canLogout = computed(() => authStatus.value !== null && authStatus.value.configured && !authStatus.value.loopback)

/**
 * 设置逐字段即时落库：抽屉里没有"保存"步骤，任何一次改动都直接写回。
 * 同一时刻只允许一个请求在飞，飞行期间的改动合并为落地后的一次补发。
 */
function persist(): void {
  void runPersist()
}

let saving = false
let pending = false

async function runPersist(): Promise<void> {
  if (saving) { pending = true; return }
  saving = true
  busy.value = true
  error.value = null
  saved.value = false
  try {
    // 当前档位写回所选 CLI；选「跟随默认」时清除该 CLI 的覆盖。
    const modes = { ...defaultPermissionModes.value }
    if (defaultPermissionMode.value === '') delete modes[effectiveDefaultAdapter.value]
    else modes[effectiveDefaultAdapter.value] = defaultPermissionMode.value
    await api.updateSettings({
      defaultAdapter: defaultAdapter.value === '' ? null : defaultAdapter.value,
      gitSplitGranularity: gitSplitGranularity.value,
      gitGuideDismissed: gitGuideDismissed.value,
      worktreeRetention: worktreeRetention.value,
      defaultPermissionModes: modes,
      preferredFont: preferredFont.value.trim() === '' ? null : preferredFont.value.trim(),
      gitAutoCommitNonWorktree: gitAutoCommitNonWorktree.value,
      gitCommitTemplate: gitCommitTemplate.value.trim() === '' ? null : gitCommitTemplate.value.trim(),
      terminalFontFamily: terminalFontFamily.value.trim() === '' ? null : terminalFontFamily.value.trim(),
      terminalFontSize: parseFontSize(terminalFontSize.value),
      terminalLineHeight: parseLineHeight(terminalLineHeight.value),
      terminalCursorStyle: terminalCursorStyle.value,
      terminalCursorBlink: terminalCursorBlink.value,
    })
    saved.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally {
    saving = false
    busy.value = false
    if (pending) { pending = false; void runPersist() }
  }
}

/** 切换默认 CLI：先把权限模式回显成该 CLI 已保存的档位，再落库（顺序不能反）。 */
function onAdapterChange(): void {
  defaultPermissionMode.value = defaultPermissionModes.value[effectiveDefaultAdapter.value] ?? ''
  persist()
}

function setSplitGranularity(value: GitSplitGranularity): void {
  if (gitSplitGranularity.value === value) return
  gitSplitGranularity.value = value
  persist()
}

function setWorktreeRetention(value: 'keep' | 'merge-and-delete'): void {
  if (worktreeRetention.value === value) return
  worktreeRetention.value = value
  persist()
}

/** 字号输入归一化：非整数或越界（6..40）一律视为「跟随默认」，回 null。
 *  `v-model` 在 type=number 上会直接给出 number，空串则给 ''，两种都要接住。 */
function parseFontSize(input: string | number): number | null {
  return parseIntInRange(input, 6, 40)
}

/** 行高输入归一化：百分数 80..200（UI 上按倍数显示，如 1.2 → 120）；越界回 null。 */
function parseLineHeight(input: string | number): number | null {
  return parseIntInRange(input, 80, 200)
}

function parseIntInRange(input: string | number, min: number, max: number): number | null {
  if (typeof input === 'number') return Number.isInteger(input) && input >= min && input <= max ? input : null
  const parsed = Number.parseInt(input.trim(), 10)
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null
}

// 终端外观：输入即预览（改 store 立见效果，已开终端即时套用），change 时才写回服务端。
// 预览走 watch 而不是 input 事件——v-model 与自定义 @input 的执行顺序没有保证，
// 在 @input 里读 ref 可能读到上一次的值。
watch([terminalFontFamily, terminalFontSize, terminalLineHeight, terminalCursorStyle, terminalCursorBlink], () => {
  terminalPrefs.set({
    fontFamily: terminalFontFamily.value.trim() === '' ? null : terminalFontFamily.value.trim(),
    fontSize: parseFontSize(terminalFontSize.value),
    lineHeight: parseLineHeight(terminalLineHeight.value),
    cursorStyle: terminalCursorStyle.value,
    cursorBlink: terminalCursorBlink.value,
  })
})

function persistTerminal(): void {
  persist()
}

function setCursorStyle(value: TerminalCursorStyle): void {
  if (terminalCursorStyle.value === value) return
  terminalCursorStyle.value = value
  persist()
}

// 字体输入即本地预览（改 CSS 变量立见效果），失焦时才写回服务端设置。
function previewFont(): void {
  applyPreferredFont(preferredFont.value)
}

function persistFont(): void {
  applyPreferredFont(preferredFont.value)
  persist()
}

function scrollToTokens(): void {
  tokensGroup.value?.scrollIntoView({ block: 'start' })
}

async function createToken(): Promise<void> {
  if (tokenBusy.value || tokenLabel.value.trim() === '' || tokenScopes.value.length === 0) return
  tokenBusy.value = true
  error.value = null
  try {
    const issued = await api.createToken(tokenLabel.value.trim(), tokenScopes.value)
    issuedToken.value = { token: issued.token, label: issued.label }
    copiedToken.value = false
    tokenLabel.value = ''
    tokens.value = await api.tokens()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '创建令牌失败'
  } finally {
    tokenBusy.value = false
  }
}

async function revokeToken(id: string): Promise<void> {
  if (tokenBusy.value) return
  tokenBusy.value = true
  error.value = null
  try {
    await api.revokeToken(id)
    tokens.value = await api.tokens()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '吊销令牌失败'
  } finally {
    tokenBusy.value = false
  }
}

async function copyToken(): Promise<void> {
  if (issuedToken.value === null) return
  try {
    await navigator.clipboard.writeText(issuedToken.value.token)
    copiedToken.value = true
  } catch { /* 剪贴板不可用则手动复制 */ }
}

async function logout(): Promise<void> {
  await api.logout().catch(() => {})
  window.location.reload()
}
</script>

<template>
  <Dialog.Root open :close-on-interact-outside="false" @open-change="event => { if (!event.open) emit('close') }">
    <Teleport to="body">
      <Dialog.Positioner class="settings-drawer-overlay" @click.self="emit('close')">
        <Dialog.Content class="settings-drawer settings-dialog">
          <header class="settings-drawer-header">
            <div>
              <span class="settings-drawer-eyebrow">GLOBAL SETTINGS</span>
              <Dialog.Title class="settings-drawer-title">全局设置</Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="settings-drawer-close" aria-label="关闭设置" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
          </header>

          <section class="settings-section">
            <label class="settings-field">
              <span>默认 CLI Agent</span>
              <AppSelect v-model="defaultAdapter" :options="defaultAdapterOptions" aria-label="默认 CLI Agent" @change="onAdapterChange" />
              <small class="settings-field-hint">未显式指定 CLI 的新执行使用该默认值，保存后立即生效、无需重启；已有会话的卡片仍沿用会话所属 CLI。优先级：卡片会话 &gt; 执行时手动指定 &gt; 此设置 &gt; 启动参数。</small>
            </label>
            <label class="settings-field">
              <span>默认权限模式</span>
              <AppSelect v-model="defaultPermissionMode" :options="permissionModeOptions" aria-label="默认权限模式" @change="persist" />
              <small class="settings-field-hint">跟随上方选择的 CLI 联动：为每个 CLI 单独记住默认档位；未显式指定权限的新执行使用该档位，保存后立即生效。</small>
            </label>
            <div class="settings-field">
              <span>工作树拆分维度</span>
              <div class="segmented segmented-three" role="radiogroup" aria-label="工作树拆分维度">
                <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'task'" :class="{ active: gitSplitGranularity === 'task' }" @click="setSplitGranularity('task')">按任务卡</button>
                <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'feature'" :class="{ active: gitSplitGranularity === 'feature' }" @click="setSplitGranularity('feature')">按功能卡</button>
                <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'document'" :class="{ active: gitSplitGranularity === 'document' }" @click="setSplitGranularity('document')">按文档</button>
              </div>
              <small class="settings-field-hint">{{ gitSplitGranularity === 'task' ? '每个任务卡独立创建分支与工作树，互不影响。' : gitSplitGranularity === 'feature' ? '同一功能卡下的所有任务共享一个工作树，适合相互依赖的关联任务。' : '一份需求文档拆出的所有功能与任务共享一个工作树，整体验收后一次合并。' }} 授权浮窗可单次覆盖。</small>
            </div>
            <div class="settings-field">
              <span>工作树留存策略</span>
              <div class="segmented" role="radiogroup" aria-label="工作树留存策略">
                <button type="button" role="radio" :aria-checked="worktreeRetention === 'keep'" :class="{ active: worktreeRetention === 'keep' }" @click="setWorktreeRetention('keep')">保留</button>
                <button type="button" role="radio" :aria-checked="worktreeRetention === 'merge-and-delete'" :class="{ active: worktreeRetention === 'merge-and-delete' }" @click="setWorktreeRetention('merge-and-delete')">验收后自动合并并删除</button>
              </div>
              <small class="settings-field-hint">{{ worktreeRetention === 'keep' ? '验收通过后分支与工作树保留，由你自行决定何时合并清理。' : '验收通过后先干跑检查：合并无冲突才合入开发主分支并删除工作树；有冲突会保留现场并在卡片留言。' }}</small>
            </div>
            <label class="settings-field settings-toggle">
              <span class="settings-toggle-copy">
                <span>首次开发显示工作树引导</span>
                <small class="settings-field-hint">勾选后，下次把卡片拖入开发列时会重新弹出工作树说明与维度选择。</small>
              </span>
              <span class="toggle-switch">
                <input v-model="guideEnabled" type="checkbox" />
                <span class="toggle-slider" aria-hidden="true" />
              </span>
            </label>
            <label class="settings-field">
              <span>界面字体</span>
              <input
                v-model="preferredFont"
                class="std-input"
                placeholder="留空使用默认字体栈"
                maxlength="200"
                aria-label="界面字体"
                @input="previewFont"
                @change="persistFont"
              />
              <small class="settings-field-hint">填入本机已安装的字体名称即全局优先生效（如：思源黑体、霞鹜文楷、JetBrains Sans）；未安装时自动回退默认栈。输入即预览，失焦保存。本应用不加载任何字体文件，字体全部来自你的系统。</small>
            </label>
            <label class="settings-field">
              <span>终端字体</span>
              <input
                v-model="terminalFontFamily"
                class="std-input"
                placeholder="留空使用默认等宽栈"
                maxlength="200"
                aria-label="终端字体"
                @change="persistTerminal"
              />
              <small class="settings-field-hint">终端专用等宽字体（如：Cascadia Mono、JetBrains Mono、Fira Code）。留空使用内置等宽栈；未安装时回退。汉字始终用内置 CJK 等宽回退保持 2 格对齐。</small>
            </label>
            <div class="settings-field">
              <span>终端字号</span>
              <input
                v-model="terminalFontSize"
                class="std-input"
                type="number"
                min="6"
                max="40"
                step="1"
                placeholder="默认 12"
                aria-label="终端字号"
                @change="persistTerminal"
              />
              <small class="settings-field-hint">6–40 px，留空或越界按默认 12 计。改字号后终端会自动重新计算行列。</small>
            </div>
            <div class="settings-field">
              <span>终端行高</span>
              <input
                v-model="terminalLineHeight"
                class="std-input"
                type="number"
                min="80"
                max="200"
                step="5"
                placeholder="默认 100（即 1.0）"
                aria-label="终端行高"
                @change="persistTerminal"
              />
              <small class="settings-field-hint">百分数 80–200（100 = 行高 1.0，120 = 1.2 倍），留空或越界按默认 100 计。调大可让密集输出更易读，调小可在一屏放下更多行。</small>
            </div>
            <div class="settings-field">
              <span>终端光标样式</span>
              <div class="segmented segmented-three" role="radiogroup" aria-label="终端光标样式">
                <button type="button" role="radio" :aria-checked="terminalCursorStyle === 'block'" :class="{ active: terminalCursorStyle === 'block' }" @click="setCursorStyle('block')">方块</button>
                <button type="button" role="radio" :aria-checked="terminalCursorStyle === 'underline'" :class="{ active: terminalCursorStyle === 'underline' }" @click="setCursorStyle('underline')">下划线</button>
                <button type="button" role="radio" :aria-checked="terminalCursorStyle === 'bar'" :class="{ active: terminalCursorStyle === 'bar' }" @click="setCursorStyle('bar')">竖线</button>
              </div>
              <small class="settings-field-hint">方块 / 下划线（_）/ 竖线。已打开的终端即时切换。</small>
            </div>
            <label class="settings-field settings-toggle">
              <span class="settings-toggle-copy">
                <span>终端光标闪烁</span>
                <small class="settings-field-hint">关闭后光标常亮不闪。</small>
              </span>
              <span class="toggle-switch">
                <input v-model="terminalCursorBlink" type="checkbox" @change="persistTerminal" />
                <span class="toggle-slider" aria-hidden="true" />
              </span>
            </label>
            <label class="settings-field settings-toggle">
              <span class="settings-toggle-copy">
                <span>非隔离执行后自动提交</span>
                <small class="settings-field-hint">工作树隔离执行总是自动提交（否则改动裸放工作树，验收合并拿不到）。此项控制直接在项目目录执行时是否也自动提交——会直接改你的主干，默认关闭。</small>
              </span>
              <span class="toggle-switch">
                <input v-model="gitAutoCommitNonWorktree" type="checkbox" @change="persist" />
                <span class="toggle-slider" aria-hidden="true" />
              </span>
            </label>
            <label class="settings-field">
              <span>自动提交 message 模板</span>
              <input
                v-model="gitCommitTemplate"
                class="std-input"
                placeholder="{type}({scope}): {title}"
                maxlength="200"
                aria-label="自动提交 message 模板"
                @change="persist"
              />
              <small class="settings-field-hint">占位符：{type} 由卡片类型映射（bug→fix、feature/task→feat、requirement→docs、其它→chore）、{scope} 卡片编号（ZK-N）、{title} 卡片标题。提交正文自动附 Card 编号与执行者（CLI + 权限档），留空恢复默认。</small>
            </label>
            <div class="settings-rule">
              <p><strong>文档路径配置规则</strong></p>
              <ol>
                <li>项目文档默认放在项目仓库根的 <code>docs/</code> 目录，新建项目时自动挂载。</li>
                <li>项目接入后，可在「文档审阅」面板中追加或移除该项目的文档位置。</li>
              </ol>
            </div>
            <div v-if="canLogout" class="settings-field">
              <span>登录会话</span>
              <button class="button button-secondary settings-logout" type="button" @click="logout"><LogOut :size="15" /> 退出登录</button>
              <small class="settings-field-hint">退出后当前浏览器需要重新输入口令才能访问看板。</small>
            </div>
            <div ref="tokensGroup" class="settings-field">
              <span>访问令牌</span>
              <small class="settings-field-hint">移动端 / 局域网访问用的 API 令牌；吊销后立即失效。创建后令牌只完整显示一次。</small>
              <div v-if="issuedToken" class="token-issued">
                <code>{{ issuedToken.token }}</code>
                <button class="button button-secondary" type="button" @click="copyToken"><Copy :size="14" /> {{ copiedToken ? '已复制' : '复制' }}</button>
              </div>
              <ol v-if="tokens.length" class="token-list">
                <li v-for="token in tokens" :key="token.id" :class="{ revoked: token.revokedAt !== null }">
                  <span class="token-info">
                    <strong><KeyRound :size="13" /> {{ token.label }}</strong>
                    <small>{{ token.scopes.join(', ') }} · {{ new Date(token.createdAt).toLocaleDateString() }}{{ token.lastUsedAt ? ' · 最近使用 ' + new Date(token.lastUsedAt).toLocaleDateString() : '' }}{{ token.revokedAt !== null ? ' · 已吊销' : '' }}</small>
                  </span>
                  <button v-if="token.revokedAt === null" class="button button-secondary token-revoke" type="button" :disabled="tokenBusy" @click="revokeToken(token.id)"><Trash2 :size="13" /> 吊销</button>
                </li>
              </ol>
              <div class="token-create">
                <input v-model="tokenLabel" placeholder="令牌备注（如：手机端）" maxlength="80" />
                <div class="token-scopes">
                  <label v-for="scope in ['read', 'approve', 'write', 'terminal', 'admin']" :key="scope">
                    <input v-model="tokenScopes" type="checkbox" :value="scope" /> {{ scope }}
                  </label>
                </div>
                <button class="button button-primary" type="button" :disabled="tokenBusy || tokenLabel.trim() === '' || tokenScopes.length === 0" @click="createToken"><KeyRound :size="14" /> 创建令牌</button>
              </div>
            </div>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
            <p v-if="busy || saved" class="settings-saved">{{ busy ? '正在保存' : '已保存' }}</p>
          </section>

          <footer class="settings-drawer-footer">
            <button class="settings-token-jump" type="button" @click="scrollToTokens">访问令牌 <ChevronDown :size="12" /></button>
            <div class="settings-drawer-actions">
              <Dialog.CloseTrigger class="button button-secondary">关闭</Dialog.CloseTrigger>
              <button class="button button-primary" type="button" @click="emit('close')"><Settings :size="15" /> 完成</button>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>
