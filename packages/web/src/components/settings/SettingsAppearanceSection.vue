<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TerminalCursorStyle, UpdateSettingsInput } from '@zephyr-kanban/core'
import { applyPreferredFont } from '../../fonts.ts'
import { useTerminalPrefsStore } from '../../stores/terminal-prefs.ts'
import { useUiStore } from '../../stores/ui.ts'

const props = defineProps<{
  isProjectScope: boolean
  preferredFont: string
  terminalFontFamily: string
  terminalFontSize: number | null
  /** 后端存储的百分数行高（80..200，null 表示默认 100）。 */
  terminalLineHeight: number | null
  terminalCursorStyle: TerminalCursorStyle
  terminalCursorBlink: boolean
}>()

const emit = defineEmits<{
  updateGlobal: [patch: UpdateSettingsInput, label: string]
  toast: [message: string]
}>()

const ui = useUiStore()
const terminalPrefs = useTerminalPrefsStore()

const fontDraft = ref(props.preferredFont)
const termFontDraft = ref(props.terminalFontFamily)
const termSizeDraft = ref<string | number>(props.terminalFontSize === null ? '' : String(props.terminalFontSize))
const termLineHeightMultDraft = ref<string | number>(
  props.terminalLineHeight === null ? '' : String(Number((props.terminalLineHeight / 100).toFixed(2))),
)

watch(() => props.preferredFont, v => { fontDraft.value = v })
watch(() => props.terminalFontFamily, v => { termFontDraft.value = v })
watch(() => props.terminalFontSize, v => { termSizeDraft.value = v === null ? '' : String(v) })
watch(() => props.terminalLineHeight, v => {
  termLineHeightMultDraft.value = v === null ? '' : String(Number((v / 100).toFixed(2)))
})

const previewFontSize = computed(() => {
  const parsed = Number.parseInt(String(termSizeDraft.value ?? ''), 10)
  return Number.isInteger(parsed) && parsed >= 6 && parsed <= 40 ? parsed : 12
})

const previewLineHeight = computed(() => {
  const raw = Number.parseFloat(String(termLineHeightMultDraft.value ?? ''))
  if (Number.isFinite(raw) && raw >= 0.8 && raw <= 2.0) return raw
  if (Number.isFinite(raw) && raw >= 80 && raw <= 200) return Number((raw / 100).toFixed(2))
  return 1.25
})

function onPreferredFontInput(): void {
  applyPreferredFont(fontDraft.value)
}

function onPreferredFontChange(): void {
  const trimmed = fontDraft.value.trim()
  applyPreferredFont(trimmed || null)
  emit('updateGlobal', { preferredFont: trimmed === '' ? null : trimmed }, '界面字体')
}

function syncTerminalPreview(overrides?: {
  fontFamily?: string | null
  fontSize?: number | null
  lineHeight?: number | null
  cursorStyle?: TerminalCursorStyle
  cursorBlink?: boolean
}): void {
  const rawSize = Number.parseInt(String(termSizeDraft.value ?? ''), 10)
  const parsedSize = Number.isInteger(rawSize) && rawSize >= 6 && rawSize <= 40 ? rawSize : null
  const rawLh = Number.parseFloat(String(termLineHeightMultDraft.value ?? ''))
  let parsedLh: number | null = null
  if (Number.isFinite(rawLh) && rawLh >= 0.8 && rawLh <= 2.0) parsedLh = Math.round(rawLh * 100)
  else if (Number.isFinite(rawLh) && rawLh >= 80 && rawLh <= 200) parsedLh = Math.round(rawLh)

  terminalPrefs.set({
    fontFamily: overrides?.fontFamily !== undefined ? overrides.fontFamily : (termFontDraft.value.trim() || null),
    fontSize: overrides?.fontSize !== undefined ? overrides.fontSize : parsedSize,
    lineHeight: overrides?.lineHeight !== undefined ? overrides.lineHeight : parsedLh,
    cursorStyle: overrides?.cursorStyle ?? props.terminalCursorStyle,
    cursorBlink: overrides?.cursorBlink ?? props.terminalCursorBlink,
  })
}

function onTermFontInput(): void {
  syncTerminalPreview()
}

function onTermFontChange(): void {
  const trimmed = termFontDraft.value.trim()
  syncTerminalPreview({ fontFamily: trimmed || null })
  emit('updateGlobal', { terminalFontFamily: trimmed === '' ? null : trimmed }, '终端字体')
}

function onTermSizeChange(): void {
  const trimmed = String(termSizeDraft.value ?? '').trim()
  if (trimmed === '') {
    syncTerminalPreview({ fontSize: null })
    emit('updateGlobal', { terminalFontSize: null }, '终端字号')
    return
  }
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isFinite(parsed)) {
    termSizeDraft.value = props.terminalFontSize === null ? '' : String(props.terminalFontSize)
    emit('toast', '终端字号需为 6–40 之间的整数，已恢复原值')
    return
  }
  const clamped = Math.min(Math.max(parsed, 6), 40)
  if (clamped !== parsed) {
    termSizeDraft.value = String(clamped)
    emit('toast', '终端字号需在 6–40px 之间，已自动纠正')
  }
  syncTerminalPreview({ fontSize: clamped })
  emit('updateGlobal', { terminalFontSize: clamped }, '终端字号')
}

function onTermLineHeightChange(): void {
  const trimmed = String(termLineHeightMultDraft.value ?? '').trim()
  if (trimmed === '') {
    syncTerminalPreview({ lineHeight: null })
    emit('updateGlobal', { terminalLineHeight: null }, '终端行高')
    return
  }
  let parsed = Number.parseFloat(trimmed)
  if (!Number.isFinite(parsed)) {
    termLineHeightMultDraft.value = props.terminalLineHeight === null ? '' : String(Number((props.terminalLineHeight / 100).toFixed(2)))
    emit('toast', '终端行高需为 0.8–2.0 之间的倍数，已恢复原值')
    return
  }
  if (parsed >= 80 && parsed <= 200) {
    parsed = Number((parsed / 100).toFixed(2))
    termLineHeightMultDraft.value = String(parsed)
    emit('toast', `已自动将百分数转换为 ${parsed} 倍行高`)
  } else if (parsed < 0.8 || parsed > 2.0) {
    parsed = Math.min(Math.max(parsed, 0.8), 2.0)
    termLineHeightMultDraft.value = String(parsed)
    emit('toast', '行高需在 0.8–2.0 倍之间，已自动纠正')
  }
  const percentInt = Math.round(parsed * 100)
  syncTerminalPreview({ lineHeight: percentInt })
  emit('updateGlobal', { terminalLineHeight: percentInt }, '终端行高')
}

function setCursorStyle(style: TerminalCursorStyle): void {
  if (props.terminalCursorStyle === style) return
  syncTerminalPreview({ cursorStyle: style })
  emit('updateGlobal', { terminalCursorStyle: style }, '终端光标样式')
}

function toggleCursorBlink(): void {
  const next = !props.terminalCursorBlink
  syncTerminalPreview({ cursorBlink: next })
  emit('updateGlobal', { terminalCursorBlink: next }, '终端光标闪烁')
}
</script>

<template>
  <!-- 卡片 1：看板与界面 -->
  <section id="sec-ui-board" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>看板布局与界面字体</h3>
        <p>明确区分「仅本机浏览器」偏好与全局服务端同步设置，切换模式不改变卡片归属。</p>
      </div>
    </div>
    <div class="sc-card-body">
      <div class="sc-row">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">看板模式</span>
            <span class="sc-tag sc-tag-local">仅本机浏览器</span>
          </div>
          <p class="sc-desc">开发模式展示完整研发状态列；工作模式聚焦日常任务流转。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="group" aria-label="看板模式">
            <button type="button" :class="{ active: ui.boardMode === 'development' }" :aria-pressed="ui.boardMode === 'development'" @click="ui.boardMode = 'development'">开发模式</button>
            <button type="button" :class="{ active: ui.boardMode === 'work' }" :aria-pressed="ui.boardMode === 'work'" @click="ui.boardMode = 'work'">工作模式</button>
          </div>
        </div>
      </div>

      <div class="sc-row">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">卡片密度与列宽</span>
            <span class="sc-tag sc-tag-local">仅本机浏览器</span>
          </div>
          <p class="sc-desc">调整卡片展示信息密度与看板单列宽度，保存于当前浏览器并立即生效。</p>
        </div>
        <div class="sc-control" style="gap:8px;">
          <div class="sc-segmented" role="group" aria-label="卡片显示">
            <button type="button" :class="{ active: ui.density === 'standard' }" :aria-pressed="ui.density === 'standard'" @click="ui.density = 'standard'">标准卡片</button>
            <button type="button" :class="{ active: ui.density === 'compact' }" :aria-pressed="ui.density === 'compact'" @click="ui.density = 'compact'">紧凑列表</button>
          </div>
          <div class="sc-segmented" role="group" aria-label="看板卡片大小">
            <button type="button" :class="{ active: ui.columnWidth === 'sm' }" :aria-pressed="ui.columnWidth === 'sm'" @click="ui.columnWidth = 'sm'">小 · 260px</button>
            <button type="button" :class="{ active: ui.columnWidth === 'md' }" :aria-pressed="ui.columnWidth === 'md'" @click="ui.columnWidth = 'md'">中 · 300px</button>
            <button type="button" :class="{ active: ui.columnWidth === 'lg' }" :aria-pressed="ui.columnWidth === 'lg'" @click="ui.columnWidth = 'lg'">大 · 360px</button>
          </div>
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">界面优先字体</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">填入本机已安装字体名即全局优先（如 霞鹜文楷、思源黑体）；输入即预览，失焦保存，不加载外部字体文件。</p>
        </div>
        <div class="sc-control">
          <input
            v-model="fontDraft"
            class="sc-input"
            maxlength="200"
            :disabled="isProjectScope"
            placeholder="留空使用默认字体栈"
            aria-label="界面字体"
            @input="onPreferredFontInput"
            @change="onPreferredFontChange"
          />
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 2：终端外观与实时预览 -->
  <section id="sec-ui-terminal" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>内置终端外观（实时预览）</h3>
        <p>所有修改即时同步到上方预览与已打开终端；行高采用直觉倍数（兼容旧版 80–200 百分数自动换算）。</p>
      </div>
      <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
    </div>
    <div class="sc-card-body padded">
      <div class="sc-term-preview">
        <div class="sc-term-bar">
          <div class="sc-term-dots"><span /><span /><span /></div>
          <span>zephyr-kanban · 终端实时预览</span>
        </div>
        <div
          class="sc-term-screen"
          :style="{
            fontFamily: termFontDraft.trim() ? `${termFontDraft.trim()}, var(--font-mono)` : 'var(--font-mono)',
            fontSize: `${previewFontSize}px`,
            lineHeight: String(previewLineHeight),
          }"
        ><span class="sc-term-prompt">zephyr@local</span> <span class="sc-term-dim">~/workspace/project</span> $ pnpm test
<span class="sc-term-dim">✓</span> tests/settings.test.ts (12 passed) · 184ms
<span class="sc-term-prompt">zephyr@local</span> <span class="sc-term-dim">~/workspace/project</span> $ git status <span class="sc-term-cursor" :class="[terminalCursorStyle, { blink: terminalCursorBlink }]" /></div>
      </div>

      <div class="sc-mini-grid" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-mini-field">
          <label>等宽字体族</label>
          <input
            v-model="termFontDraft"
            class="sc-input mono"
            maxlength="200"
            :disabled="isProjectScope"
            placeholder="留空使用默认等宽栈"
            aria-label="终端字体"
            @input="onTermFontInput"
            @change="onTermFontChange"
          />
          <small>中文自动用内置 CJK 回退保持 2 格对齐</small>
        </div>

        <div class="sc-mini-field">
          <label>字号（6–40 px）</label>
          <div class="sc-input-unit-wrap">
            <input
              v-model="termSizeDraft"
              class="sc-input"
              type="number"
              min="6"
              max="40"
              step="1"
              :disabled="isProjectScope"
              placeholder="默认 12"
              aria-label="终端字号"
              @input="syncTerminalPreview()"
              @change="onTermSizeChange"
            />
            <span class="sc-input-unit">px</span>
          </div>
          <small>留空按默认 12px 计，自动重算终端行列</small>
        </div>

        <div class="sc-mini-field">
          <label>行高倍数（0.8–2.0）</label>
          <div class="sc-input-unit-wrap">
            <input
              v-model="termLineHeightMultDraft"
              class="sc-input"
              type="number"
              min="0.8"
              max="2.0"
              step="0.05"
              :disabled="isProjectScope"
              placeholder="默认 1.0"
              aria-label="终端行高"
              @input="syncTerminalPreview()"
              @change="onTermLineHeightChange"
            />
            <span class="sc-input-unit">倍</span>
          </div>
          <small>支持 1.2 / 1.35 等倍数（输入 120 自动转 1.2）</small>
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }" style="border-top:1px solid var(--sc-line);margin-top:2px;">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">光标样式与闪烁</span></div>
          <p class="sc-desc">方块 / 下划线 / 竖线；关闭右侧开关后光标常亮不闪烁。</p>
        </div>
        <div class="sc-control" style="display:flex;flex-direction:row;align-items:center;gap:12px;">
          <div class="sc-segmented" role="radiogroup" aria-label="终端光标样式">
            <button type="button" :disabled="isProjectScope" :class="{ active: terminalCursorStyle === 'block' }" @click="setCursorStyle('block')">方块</button>
            <button type="button" :disabled="isProjectScope" :class="{ active: terminalCursorStyle === 'underline' }" @click="setCursorStyle('underline')">下划线</button>
            <button type="button" :disabled="isProjectScope" :class="{ active: terminalCursorStyle === 'bar' }" @click="setCursorStyle('bar')">竖线</button>
          </div>
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="terminalCursorBlink"
            aria-label="终端光标闪烁"
            title="开关终端光标闪烁"
            :disabled="isProjectScope"
            @click="toggleCursorBlink"
          />
        </div>
      </div>
    </div>
  </section>
</template>
