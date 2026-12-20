<script setup lang="ts">
import { computed } from 'vue'
import { DatePicker, parseDate, type DatePickerValueChangeDetails } from '@ark-ui/vue/date-picker'
import { Calendar, ChevronLeft, ChevronRight, Flag, Plus } from '@lucide/vue'
import type { Card, CardPriority } from '@zephyr-kanban/core'
import AppSelect from '../AppSelect.vue'
import { PRIORITY_COLORS, PRIORITY_LABELS, priorityOptions } from './activity.ts'

const props = defineProps<{
  card: Card
  dueDate: string
  priority: CardPriority
  flagMenuOpen: boolean
  tags: readonly string[]
  columnKey?: string
  columnOptions?: readonly { value: string; label: string }[]
}>()
const emit = defineEmits<{
  'due-date-change': [details: DatePickerValueChangeDetails]
  'toggle-flag-menu': []
  'set-priority': [value: CardPriority]
  'add-tag': [event: MouseEvent]
  move: [target: string]
}>()

const dueDateModel = computed(() => (props.dueDate === '' ? [] : [parseDate(props.dueDate)]))
const dueDateLabel = computed(() => {
  if (props.dueDate === '') return '未设置'
  const parts = props.dueDate.split('-')
  return `${Number(parts[1])}月${Number(parts[2])}日`
})
const flagColor = computed(() => PRIORITY_COLORS[props.priority])
const priorityLabel = computed(() => PRIORITY_LABELS[props.priority])

function handleDueDateChange(details: DatePickerValueChangeDetails): void {
  emit('due-date-change', details)
}
</script>

<template>
  <aside class="detail-sidebar">
    <div class="prop-grid">
      <div class="prop-row">
        <div class="prop-label">优先级</div>
        <div class="prop-value">
          <div class="ticktick-flag-wrap">
            <button class="ticktick-flag-button" type="button" title="优先级" aria-label="优先级" :style="{ color: flagColor }" @click="emit('toggle-flag-menu')">
              <Flag :size="14" /> {{ priorityLabel }}
            </button>
            <menu v-if="flagMenuOpen" class="ticktick-flag-menu" @pointerdown.stop>
              <button
                v-for="option in priorityOptions"
                :key="option.value"
                type="button"
                :class="{ active: priority === option.value }"
                @click="emit('set-priority', option.value)"
              ><Flag :size="14" :style="{ color: option.color }" /> {{ option.label }}</button>
            </menu>
          </div>
        </div>
      </div>

      <div class="prop-row">
        <div class="prop-label">截止日期</div>
        <div class="prop-value">
          <DatePicker.Root :model-value="dueDateModel" locale="zh-CN" @value-change="handleDueDateChange">
            <DatePicker.Control class="ticktick-date-control">
              <DatePicker.Trigger class="ticktick-date-button" type="button" title="设置日期">
                <Calendar :size="13" /> {{ dueDateLabel }}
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
      </div>

      <div v-if="columnOptions && columnOptions.length > 0" class="prop-row">
        <div class="prop-label">状态</div>
        <div class="prop-value">
          <AppSelect
            class="prop-status-select"
            :model-value="columnKey ?? card.columnKey"
            :options="columnOptions"
            aria-label="状态"
            @change="value => emit('move', value)"
          />
        </div>
      </div>

      <div v-if="card.projectId && card.mode !== 'work' && card.type !== 'acceptance'" class="prop-row">
        <div class="prop-label">{{ card.directBranch ? '直接开发' : '分支关联' }}</div>
        <div class="prop-value">
          <code v-if="card.directBranch || card.gitBranch" class="prop-branch" :title="card.directBranch || card.gitBranch || ''">{{ card.directBranch || card.gitBranch }}</code>
          <span v-else class="prop-empty">未设置</span>
        </div>
      </div>
    </div>

    <div class="detail-side-group">
      <div class="detail-side-title">标签</div>
      <div class="detail-tags">
        <span v-for="tag in tags" :key="tag" class="tag" :title="tag">{{ tag }}</span>
        <button class="tag-add" type="button" title="添加标签" @click="emit('add-tag', $event)"><Plus :size="11" /> 添加标签</button>
      </div>
    </div>

    <slot />
  </aside>
</template>
