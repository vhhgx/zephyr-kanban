<script setup lang="ts">
import { computed, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { DatePicker, parseDate, type DatePickerValueChangeDetails } from '@ark-ui/vue/date-picker'
import { Archive, Calendar, ChevronLeft, ChevronRight, Flag, FolderKanban, Maximize2, Minimize2, X } from '@lucide/vue'
import type { Card, CardPriority } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import { CARD_TYPE_META, PRIORITY_COLORS, priorityOptions } from './activity.ts'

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
const dueDateModel = computed(() => (props.dueDate === '' ? [] : [parseDate(props.dueDate)]))
const dueDateLabel = computed(() => {
  if (props.dueDate === '') return '设置日期'
  const parts = props.dueDate.split('-')
  return `${Number(parts[1])}月${Number(parts[2])}日`
})
const flagColor = computed(() => PRIORITY_COLORS[props.priority])
const flagButton = ref<HTMLButtonElement | null>(null)

function handleDueDateChange(details: DatePickerValueChangeDetails): void {
  emit('due-date-change', details)
}

function toggleFlagMenu(): void {
  emit('toggle-flag-menu')
}

function setPriority(value: CardPriority): void {
  emit('set-priority', value)
}

function toggleExpanded(): void {
  emit('toggle-expand')
}

function archiveCard(): void {
  emit('archive')
}
</script>

<template>
          <header class="detail-header">
            <div class="ticktick-topbar">
              <span class="ticktick-top-icon" role="img" :aria-label="`卡片类型：${cardTypeMeta.label}`" :title="`卡片类型：${cardTypeMeta.label}`"><component :is="cardTypeMeta.icon" :size="16" /></span>
              <span class="detail-card-code">{{ cardCode(card) }}</span>
              <DatePicker.Root :model-value="dueDateModel" locale="zh-CN" @value-change="handleDueDateChange">
                <DatePicker.Control class="ticktick-date-control">
                  <DatePicker.Trigger class="ticktick-date-button" type="button" title="设置日期">
                    <Calendar :size="15" /> {{ dueDateLabel }}
                  </DatePicker.Trigger>
                </DatePicker.Control>
                <Teleport to="body">
                  <DatePicker.Positioner class="ticktick-date-positioner">
                    <DatePicker.Content class="ticktick-date-content">
                      <DatePicker.View view="day">
                        <DatePicker.Context v-slot="api">
                          <DatePicker.ViewControl class="date-view-control">
                            <DatePicker.PrevTrigger class="date-nav" type="button" aria-label="上个月"><ChevronLeft :size="15" /></DatePicker.PrevTrigger>
                            <DatePicker.RangeText class="date-range-text" />
                            <DatePicker.NextTrigger class="date-nav" type="button" aria-label="下个月"><ChevronRight :size="15" /></DatePicker.NextTrigger>
                          </DatePicker.ViewControl>
                          <DatePicker.Table class="date-table">
                            <DatePicker.TableHead>
                              <DatePicker.TableRow>
                                <DatePicker.TableHeader v-for="day in api.weekDays" :key="day.narrow">{{ day.narrow }}</DatePicker.TableHeader>
                              </DatePicker.TableRow>
                            </DatePicker.TableHead>
                            <DatePicker.TableBody>
                              <DatePicker.TableRow v-for="(week, weekIndex) in api.weeks" :key="weekIndex">
                                <DatePicker.TableCell v-for="day in week" :key="day.toString()" :value="day">
                                  <DatePicker.TableCellTrigger class="date-cell" type="button">{{ day.day }}</DatePicker.TableCellTrigger>
                                </DatePicker.TableCell>
                              </DatePicker.TableRow>
                            </DatePicker.TableBody>
                          </DatePicker.Table>
                          <DatePicker.ClearTrigger v-if="dueDate !== ''" class="date-clear" type="button">清除日期</DatePicker.ClearTrigger>
                        </DatePicker.Context>
                      </DatePicker.View>
                    </DatePicker.Content>
                  </DatePicker.Positioner>
                </Teleport>
              </DatePicker.Root>
            </div>
            <p v-if="projectPath" class="detail-project-path" :title="`项目路径：${projectPath}`">
              <FolderKanban :size="12" /> {{ projectPath }}
            </p>
            <div class="detail-header-actions">
              <div class="ticktick-flag-wrap">
                <button ref="flagButton" class="ticktick-flag-button" type="button" title="优先级" aria-label="优先级" :style="{ color: flagColor }" @click="toggleFlagMenu"><Flag :size="18" /></button>
                <menu v-if="flagMenuOpen" class="ticktick-flag-menu" @pointerdown.stop>
                  <button
                    v-for="option in priorityOptions"
                    :key="option.value"
                    type="button"
                    :class="{ active: priority === option.value }"
                    @click="setPriority(option.value)"
                  ><Flag :size="14" :style="{ color: option.color }" /> {{ option.label }}</button>
                </menu>
              </div>
              <button class="icon-button" type="button" :aria-label="expanded ? '还原悬浮卡片' : '放大卡片详情'" :title="expanded ? '还原' : '放大'" @click="toggleExpanded">
                <Minimize2 v-if="expanded" :size="17" />
                <Maximize2 v-else :size="17" />
              </button>
              <button v-if="card.type !== 'project'" class="icon-button" type="button" :disabled="busy" aria-label="归档卡片" title="归档卡片" @click="archiveCard"><Archive :size="17" /></button>
              <Dialog.CloseTrigger class="icon-button" aria-label="关闭卡片详情" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
            </div>
          </header>
</template>
