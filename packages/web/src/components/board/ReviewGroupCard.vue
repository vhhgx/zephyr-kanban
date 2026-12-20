<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { draggable } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { ChevronDown, ChevronUp, GripVertical, Layers, Maximize2, Play, ScanSearch } from '@lucide/vue'
import type { BoardAction, Card } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'

const props = defineProps<{
  members: readonly Card[]
  projectName: string
  compact?: boolean
  expanded: boolean
  canRecheck: (card: Card) => boolean
  analyzing?: ReadonlyMap<string, BoardAction> | undefined
}>()
const emit = defineEmits<{
  start: []
  toggle: []
  open: [card: Card, anchor: HTMLElement]
  recheck: [card: Card]
  recheckGroup: []
}>()
const root = ref<HTMLElement | null>(null)
const dragging = ref(false)
// 组头吸顶时收起长列表，保持组头可见，只调整当前列的滚动位置。
watch(() => props.expanded, expanded => {
  if (expanded || !root.value) return
  const board = root.value.closest<HTMLElement>('.board-scroll')
  const tabBottom = board?.querySelector('.mobile-column-tabs')?.getBoundingClientRect().bottom
  const list = tabBottom ? board : root.value.closest<HTMLElement>('.card-list')
  if (!list) return
  const offset = root.value.getBoundingClientRect().top - (tabBottom || list.getBoundingClientRect().top)
  if (offset < 0) list.scrollTop += offset - 6
}, { flush: 'post' })

const menu = ref<HTMLElement | null>(null)
const target = ref<{ id?: string; x: number; y: number } | null>(null)
const member = computed(() => props.members.find(card => card.id === target.value?.id))
const checking = computed(() => props.members.some(card => props.analyzing?.get(card.id) === 'recheck'))

function openMenu(event: MouseEvent, card?: Card) {
  target.value = { x: event.clientX, y: event.clientY, ...(card && { id: card.id }) }
}
function closeMenu() { target.value = null }
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') closeMenu()
}
watch(menu, (el, _, onCleanup) => {
  if (!el || !target.value) return
  const rect = el.getBoundingClientRect()
  target.value.x = Math.max(8, Math.min(target.value.x, window.innerWidth - rect.width - 8))
  target.value.y = Math.max(8, Math.min(target.value.y, window.innerHeight - rect.height - 8))
  el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  document.addEventListener('pointerdown', closeMenu)
  window.addEventListener('scroll', closeMenu, true)
  window.addEventListener('resize', closeMenu)
  window.addEventListener('keydown', onKeydown)
  onCleanup(() => {
    document.removeEventListener('pointerdown', closeMenu)
    window.removeEventListener('scroll', closeMenu, true)
    window.removeEventListener('resize', closeMenu)
    window.removeEventListener('keydown', onKeydown)
  })
}, { flush: 'post' })
const priorities = computed(() => (['high','medium','low','none'] as const).map(priority => ({
  priority, label: { high: '高', medium: '中', low: '低', none: '未分级' }[priority],
  count: props.members.filter(card => card.priority === priority).length,
})).filter(item => item.count))
let cleanup: (() => void) | undefined
onMounted(() => {
  if (!root.value) return
  cleanup = draggable({
    element: root.value,
    getInitialData: () => ({ kind: 'zephyr-review-group', ids: props.members.map(card => card.id) }),
    onDragStart: () => { dragging.value = true },
    onDrop: () => { dragging.value = false },
  })
})
onBeforeUnmount(() => cleanup?.())
</script>

<template>
  <article ref="root" class="board-card review-group-card" data-type="bug" :class="{ 'is-dragging': dragging }"
    @contextmenu.prevent.stop="openMenu($event)">
    <header class="version-card-head" title="拖到开发中，批量修复所选问题">
      <span class="version-card-kicker"><GripVertical :size="13" /><Layers :size="13" /> 审查问题</span>
      <button type="button" class="version-card-release" @click="emit('start')"><Play :size="11" />批量修复</button>
    </header>
    <button class="group-toggle" type="button" :aria-expanded="expanded" @click="emit('toggle')">
      <strong :title="projectName">{{ projectName }}</strong>
      <span v-if="checking" class="checking">复查中</span>
      <span>{{ members.length }} 项</span><ChevronUp v-if="expanded" :size="14" /><ChevronDown v-else :size="14" />
    </button>
    <div class="priorities">
      <span v-for="p in priorities" :key="p.priority" class="priority-chip" :data-priority="p.priority">{{ p.label }} {{ p.count }}</span>
      <button type="button" @click="emit('toggle')">{{ expanded ? '收起' : '展开单项' }}</button>
    </div>
    <ul v-if="!expanded && !compact" class="version-card-members">
      <li v-for="item in members.slice(0, 3)" :key="item.id" @contextmenu.prevent.stop="openMenu($event, item)">
        <button type="button" :title="item.title" @click="emit('open', item, $event.currentTarget as HTMLElement)">
          <span class="member-code">{{ cardCode(item) }}</span><span class="member-title">{{ item.title }}</span>
        </button>
      </li>
    </ul>
    <Teleport to="body">
      <menu v-if="target" ref="menu" class="card-context-menu review-menu"
        :style="{ left: target.x + 'px', top: target.y + 'px' }"
        @pointerdown.stop @contextmenu.prevent.stop @click.stop="closeMenu">
        <template v-if="target.id">
          <button v-if="member" type="button" :disabled="!canRecheck(member)" @click="emit('recheck', member)">
            <ScanSearch :size="15" />再次审查此问题
          </button>
          <button v-if="member && root" type="button" @click="emit('open', member, root)">
            <Maximize2 :size="15" />打开卡片详情
          </button>
          <span class="context-menu-separator" />
        </template>
        <button type="button" :disabled="!members.some(canRecheck)" @click="emit('recheckGroup')">
          <ScanSearch :size="15" />{{ target.id ? '再次审查多项…' : '再次审查…' }}
          <span class="count">{{ members.length }} 项</span>
        </button>
        <button v-if="!target.id" type="button" @click="emit('start')"><Play :size="15" />批量修复</button>
      </menu>
    </Teleport>
  </article>
</template>

<style scoped>
.review-group-card { display: grid; gap: 9px; grid-template-columns: minmax(0, 1fr); }
.checking { color: var(--info); }
.count { margin-left: auto; color: var(--ink-muted); font-size: 11px; }
.review-menu button:disabled { opacity: .5; cursor: not-allowed; }
.group-toggle, .priorities { display: flex; align-items: center; gap: 6px; }
.group-toggle, .priorities button { background: transparent; border: 0; color: var(--ink-muted); font-size: 11px; padding: 0; cursor: pointer; }
.group-toggle strong { color: var(--ink); font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-right: auto; }
.group-toggle span, .group-toggle svg { flex: none; }
.priorities { flex-wrap: wrap; }
.priority-chip { display: inline-flex; border-radius: 5px; padding: 2px 6px; font-size: 11px; line-height: 16px; }
.version-card-members { grid-template-columns: minmax(0, 1fr); }
.version-card-members button { padding-inline: 2px; }
.priorities button { margin-left: auto; color: var(--accent-dark); }
</style>
