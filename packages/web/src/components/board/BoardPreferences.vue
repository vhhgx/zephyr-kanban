<script setup lang="ts">
import { List, PanelsTopLeft } from '@lucide/vue'
import { useUiStore } from '../../stores/ui.ts'

defineProps<{ settings?: boolean }>()
const ui = useUiStore()
</script>

<template>
  <div class="board-preferences" :class="{ 'in-settings': settings }">
    <div class="pref-row">
      <span v-if="settings">看板模式</span>
      <div class="board-mode" role="group" aria-label="看板模式">
        <button
          type="button"
          :aria-pressed="ui.boardMode === 'development'"
          title="开发模式"
          @click="ui.boardMode = 'development'"
        >
          开发{{ settings ? '模式' : '' }}
        </button>
        <button type="button" :aria-pressed="ui.boardMode === 'work'" title="工作模式" @click="ui.boardMode = 'work'">
          工作{{ settings ? '模式' : '' }}
        </button>
      </div>
    </div>
    <div class="pref-row">
      <span v-if="settings">卡片显示</span>
      <div class="board-density" role="group" aria-label="卡片显示">
        <button
          type="button"
          aria-label="标准卡片"
          title="标准卡片，显示摘要与标签"
          :aria-pressed="ui.density === 'standard'"
          @click="ui.density = 'standard'"
        >
          <PanelsTopLeft :size="14" aria-hidden="true" />标准{{ settings ? '卡片' : '' }}
        </button>
        <button
          type="button"
          aria-label="紧凑卡片"
          title="紧凑卡片，精简为任务列表"
          :aria-pressed="ui.density === 'compact'"
          @click="ui.density = 'compact'"
        >
          <List :size="15" aria-hidden="true" />紧凑{{ settings ? '卡片' : '' }}
        </button>
      </div>
    </div>
    <small v-if="settings">立即生效，本浏览器会记住选择。切换模式不改变已有卡片的归属。</small>
  </div>
</template>

<style scoped>
.board-preferences,
.pref-row,
.board-mode,
.board-density,
button {
  display: flex;
  align-items: center;
  flex: none;
}
.board-preferences {
  gap: 10px;
}
.board-mode,
.board-density {
  padding: 3px;
  gap: 2px;
  border-radius: 9px;
  background: var(--wash);
}
button {
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  font: inherit;
  font-size: 13px;
  min-height: 26px;
  padding: 4px 10px;
  background: transparent;
  color: var(--ink-muted);
  border: none;
  border-radius: 7px;
  cursor: pointer;
}
button:hover {
  color: var(--ink);
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
button[aria-pressed='true'] {
  color: var(--ink);
  background: var(--glass-hover);
  box-shadow: 0 1px 4px #0f172a17;
  font-weight: 600;
}
.board-density button[aria-pressed='true'] {
  color: var(--accent-dark);
}
.in-settings {
  display: grid;
  gap: 10px;
  margin-bottom: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.in-settings .pref-row {
  gap: 8px;
  flex-wrap: wrap;
  justify-content: space-between;
  font-size: 13px;
}
.in-settings small {
  color: var(--ink-muted);
  font-size: 12px;
  line-height: 1.6;
}
@media (max-width: 1360px) {
  .board-preferences:not(.in-settings) button {
    padding-inline: 8px;
  }
}
@media (max-width: 1050px) {
  .board-preferences:not(.in-settings) button svg {
    display: none;
  }
}
@media (max-width: 620px) {
  .board-preferences:not(.in-settings) {
    gap: 5px;
  }
  .board-preferences:not(.in-settings) button {
    font-size: 12px;
    padding-inline: 6px;
    min-height: 28px;
  }
}
@media (max-width: 350px) {
  .board-preferences:not(.in-settings) {
    gap: 3px;
  }
  .board-preferences:not(.in-settings) :is(.board-mode, .board-density) {
    padding: 2px;
  }
  .board-preferences:not(.in-settings) button {
    padding-inline: 4px;
  }
}
</style>
