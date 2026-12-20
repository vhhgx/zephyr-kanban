<script setup lang="ts">
import { computed } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import type { DatePickerValueChangeDetails } from '@ark-ui/vue/date-picker'
import { FolderKanban, Maximize2, Minimize2, X } from '@lucide/vue'
import type { Card, CardPriority } from '@zephyr-kanban/core'
import { workTypeName } from '../board/presentation.ts'
import { cardCode } from '../../card-code.ts'
import { CARD_TYPE_META } from './activity.ts'

// dueDate / priority / flagMenuOpen 与三个对应 emit 保持声明：日期与优先级控件已按原型
// 搬到右侧属性栏（DetailSidebar.vue），接口名不变，便于其它调用方继续按原签名使用。
const props = defineProps<{
  card: Card
  projectPath: string | null
  dueDate: string
  priority: CardPriority
  flagMenuOpen: boolean
  expanded: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  'due-date-change': [details: DatePickerValueChangeDetails]
  'toggle-flag-menu': []
  'set-priority': [value: CardPriority]
  'toggle-expand': []
  'archive': []
}>()

const cardTypeMeta = computed(() => CARD_TYPE_META[props.card.type])

function toggleExpanded(): void {
  emit('toggle-expand')
}
</script>

<template>
          <header class="detail-header">
            <div class="ticktick-topbar">
              <span class="type-chip" :data-type="card.type">
                <span class="type-dot" />
                {{ card.mode === 'work' ? workTypeName(card) : cardTypeMeta.label }}
              </span>
              <span class="detail-card-code">{{ cardCode(card) }}</span>
            </div>
            <p v-if="projectPath" class="detail-project-path" :title="`项目路径：${projectPath}`">
              <FolderKanban :size="12" /> {{ projectPath }}
            </p>
            <div class="detail-header-actions">
              <slot name="actions" />
              <button class="icon-button detail-expand-btn" type="button" :aria-label="expanded ? '还原悬浮卡片' : '放大卡片详情'" :title="expanded ? '还原' : '放大'" @click="toggleExpanded">
                <Minimize2 v-if="expanded" :size="17" />
                <Maximize2 v-else :size="17" />
              </button>
              <Dialog.CloseTrigger class="icon-button" aria-label="关闭卡片详情" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
            </div>
          </header>
</template>
