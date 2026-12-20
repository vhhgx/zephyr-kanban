<script setup lang="ts">
/**
 * 版本容器卡（type = 'version'）。
 *
 * 看板里唯一「可被投放」的卡：把待发布列的普通卡拖到它身上，走 update 把这些卡的
 * versionCardId 记成这张卡的 id（不是移动）。因此它只注册 dropTarget、不注册
 * draggable——版本卡的位置只由「发布」改变，避免被随手拖进别的列、把批次落在原地。
 *
 * 卡面信息：版本号大字、归入卡片数量、「发布」按钮、归入卡片清单（点标题开详情）。
 */
import { nextTick, onBeforeUnmount, onMounted, computed, ref } from 'vue'
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { Package, Pencil, Rocket, PackageX, Maximize2, CheckCircle2 } from '@lucide/vue'
import type { Card, ColumnKey } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import { canAcceptVersionDrop } from './drop-rules.ts'

const props = defineProps<{
  compact?: boolean
  card: Card
  /** 归入本版本的卡片（versionCardId 指向本卡）。 */
  members: readonly Card[]
  projectName: string
  releasing?: boolean
  /** 状态机判据：某张卡能否进入某列。跨列拖入容器时据此放行（先移动再归入）。 */
  canMove?: ((cardId: string, target: ColumnKey) => boolean) | undefined
}>()

const emit = defineEmits<{
  open: [card: Card, anchor: HTMLElement]
  release: [versionCardId: string]
  assign: [cardId: string, versionCardId: string]
  /** 跨列拖入：先把卡移进待发布列，再归入本版本。 */
  moveAndAssign: [cardId: string, versionCardId: string]
  unassign: [cardId: string]
  versionAction: [action: 'release' | 'rename', card: Card]
}>()

const root = ref<HTMLElement | null>(null)
const dropActive = ref(false)
const expanded = ref(false)
const contextMenu = ref<{ x: number; y: number; memberId: string | null } | null>(null)
// 发布是批量上线动作：第一次点击进入确认态（3 秒内再点才执行），防误触。
const confirming = ref(false)
// 右键菜单里的发布同样走两步确认，避免误点直接上线整批卡片。
const menuConfirming = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | undefined
let cleanup: (() => void) | undefined

const released = computed(() => props.card.columnKey === 'done')

function requestRelease(): void {
  if (released.value) return
  if (confirming.value) {
    if (confirmTimer !== undefined) clearTimeout(confirmTimer)
    confirming.value = false
    emit('release', props.card.id)
    return
  }
  confirming.value = true
  confirmTimer = setTimeout(() => { confirming.value = false }, 3000)
}

onMounted(() => {
  if (root.value !== null) {
    cleanup = dropTargetForElements({
      element: root.value,
      // 与 CardItem 的 drop target 保持同一 data 形状：列级投放据此判断「已落到某张卡上」。
      getData: () => ({ kind: 'zephyr-card-target', cardId: props.card.id, columnKey: props.card.columnKey }),
      canDrop: ({ source }) => {
        // 已发布的版本不再接收归入：只有待在待发布列的容器才能收卡。
        if (props.card.columnKey !== 'release') return false
        return canAcceptVersionDrop({
          sourceKind: source.data.kind,
          sourceCardId: source.data.cardId,
          sourceCardType: source.data.sourceCardType,
          sourceColumnKey: source.data.sourceColumnKey,
          sourceProjectId: source.data.sourceProjectId,
          targetProjectId: props.card.projectId ?? '',
          targetCardId: props.card.id,
          isTransitionAllowed: props.canMove,
        })
      },
      onDragEnter: () => { dropActive.value = true },
      onDragLeave: () => { dropActive.value = false },
      onDrop: ({ source }) => {
        dropActive.value = false
        if (typeof source.data.cardId !== 'string') return
        // 已在待发布列：只归入。其它列：先移动再归入（流转合法性已在 canDrop 校验）。
        if (source.data.sourceColumnKey === 'release') emit('assign', source.data.cardId, props.card.id)
        else emit('moveAndAssign', source.data.cardId, props.card.id)
      },
    })
  }
  document.addEventListener('pointerdown', closeMenu)
  window.addEventListener('scroll', closeMenu, true)
  window.addEventListener('resize', closeMenu)
})

onBeforeUnmount(() => {
  cleanup?.()
  if (confirmTimer !== undefined) clearTimeout(confirmTimer)
  document.removeEventListener('pointerdown', closeMenu)
  window.removeEventListener('scroll', closeMenu, true)
  window.removeEventListener('resize', closeMenu)
})

function openCard(card: Card): void {
  if (root.value === null) return
  emit('open', card, root.value)
}

function openMenu(event: MouseEvent, memberId: string | null): void {
  event.preventDefault()
  event.stopPropagation()
  menuConfirming.value = false
  contextMenu.value = { x: event.clientX, y: event.clientY, memberId }
  void nextTick(() => {
    const current = contextMenu.value
    const menu = document.querySelector<HTMLElement>('.version-context-menu')
    if (menu === null || current === null) return
    const rect = menu.getBoundingClientRect()
    contextMenu.value = {
      ...current,
      x: Math.max(8, Math.min(current.x, window.innerWidth - rect.width - 8)),
      y: Math.max(8, Math.min(current.y, window.innerHeight - rect.height - 8)),
    }
  })
}

function closeMenu(): void {
  contextMenu.value = null
  menuConfirming.value = false
}

function requestReleaseFromMenu(): void {
  if (released.value || props.releasing) return
  if (!menuConfirming.value) {
    menuConfirming.value = true
    return
  }
  emit('release', props.card.id)
  closeMenu()
}

function unassignMember(memberId: string): void {
  emit('unassign', memberId)
  closeMenu()
}
</script>

<template>
  <article
    ref="root"
    class="board-card version-card"
    :class="{ 'is-drop-target': dropActive }"
    data-type="version"
    @contextmenu="openMenu($event, null)"
  >
    <header class="version-card-head">
      <span class="version-card-kicker"><Package :size="12" aria-hidden="true" /> {{ released ? '已发布版本' : '版本容器' }}</span>
      <span v-if="released" class="version-card-shipped"><CheckCircle2 :size="12" aria-hidden="true" /> 已上线</span>
      <button
        v-else
        class="version-card-release"
        :class="{ 'is-confirming': confirming }"
        type="button"
        :disabled="releasing"
        :title="confirming
          ? `再点一次确认发布 ${card.title}：版本卡与归入它的 ${members.length} 张卡片一起进入已上线`
          : `发布版本 ${card.title}：版本卡与归入它的 ${members.length} 张卡片一起进入已上线`"
        @click="requestRelease"
      >
        <Rocket :size="12" aria-hidden="true" /> {{ releasing ? '正在发布' : confirming ? `确认发布 ${card.title}？` : '发布' }}
      </button>
    </header>
    <div class="version-card-body">
      <button class="version-card-open" type="button" :title="`打开版本 ${card.title} 详情`" @click="openCard(card)">
        <span class="version-card-number">{{ card.title }}</span>
      </button>
      <div class="version-card-meta">
        <span class="version-card-project">{{ projectName }}</span>
        <button v-if="compact && members.length" class="version-card-count version-expand" type="button"
          :aria-expanded="expanded" @click="expanded = !expanded">
          {{ expanded ? '收起' : '展开' }} {{ members.length }} 张卡片
        </button>
        <span v-else class="version-card-count">{{ released ? `${members.length} 张卡片已上线` : `${members.length} 张卡片待发布` }}</span>
      </div>
    </div>
    <p v-if="dropActive" class="version-card-drop-hint">松开即归入该版本</p>
    <template v-else>
      <ul v-if="members.length > 0 && (!compact || expanded)" class="version-card-members" :aria-label="`归入版本 ${card.title} 的卡片`">
        <li v-for="member in members" :key="member.id">
          <button type="button" :title="`打开「${member.title}」`" @click="openCard(member)" @contextmenu="openMenu($event, member.id)">
            <span class="member-code">{{ cardCode(member) }}</span>
            <span class="member-title">{{ member.title }}</span>
          </button>
        </li>
      </ul>
      <p v-else-if="!compact && !released" class="version-card-empty">把待发布列的卡片拖到这里，即可归入该版本</p>
    </template>
    <Teleport to="body">
      <menu
        v-if="contextMenu"
        class="card-context-menu version-context-menu"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
        @pointerdown.stop
        @click.stop
      >
        <template v-if="contextMenu.memberId === null">
          <button
            v-if="!released"
            type="button"
            :class="{ 'context-menu-danger': menuConfirming }"
            :disabled="releasing"
            @click="requestReleaseFromMenu"
          >
            <Rocket :size="15" />
            {{ releasing ? '正在发布…' : menuConfirming ? `确认发布 ${card.title}？（共 ${members.length} 张）` : `发布版本 ${card.title}` }}
          </button>
          <button type="button" @click="emit('versionAction', 'rename', card); closeMenu()"><Pencil :size="15" /> 重命名版本号</button>
          <button v-if="members.length > 0" type="button" @click="members.forEach(m => unassignMember(m.id))"><PackageX :size="15" /> 取出全部 {{ members.length }} 张卡片</button>
        </template>
        <template v-else>
          <button type="button" @click="openCard(members.find(m => m.id === contextMenu?.memberId) ?? card); closeMenu()"><Maximize2 :size="15" /> 打开卡片详情</button>
          <button type="button" @click="unassignMember(contextMenu.memberId)"><PackageX :size="15" /> 从版本 {{ card.title }} 取出</button>
        </template>
      </menu>
    </Teleport>
  </article>
</template>
