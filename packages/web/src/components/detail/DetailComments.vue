<script setup lang="ts">
import { ref } from 'vue'
import { Bot, ImagePlus, Send, UserRound } from '@lucide/vue'
import type { Comment } from '@zephyr-kanban/core'
import { ACTOR_LABELS } from './activity.ts'
import { commentParts } from './comment-parts.ts'

defineProps<{
  comments: readonly Comment[]
  composerOpen: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  submit: []
  'insert-image': [event: Event]
}>()

const draft = defineModel<string>('draft', { required: true })
const commentInput = ref<HTMLTextAreaElement | null>(null)
const commentImageInput = ref<HTMLInputElement | null>(null)

function autoGrowComment(event: Event): void {
  const el = event.target as HTMLTextAreaElement
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}

function addComment(): void {
  emit('submit')
}

function insertCommentImage(event: Event): void {
  emit('insert-image', event)
}

defineExpose({ commentInput, commentImageInput })
</script>

<template>
            <section class="comments-section" data-detail-section="comments">
              <ol v-if="comments.length" class="comment-list">
                <li v-for="item in comments" :key="item.id" :data-author="item.body.startsWith('[Agent') || item.body.startsWith('[文档选区批注]') ? 'agent' : 'human'">
                  <header><span><Bot v-if="item.body.startsWith('[Agent')" :size="13" /> <UserRound v-else :size="13" /> {{ item.body.startsWith('[Agent') ? 'Agent 回执' : (ACTOR_LABELS[item.author] ?? item.author) }}</span><time>{{ new Date(item.createdAt).toLocaleString() }}</time></header>
                  <p><template v-for="(part, partIndex) in commentParts(item.body)" :key="partIndex"><img v-if="part.kind === 'image'" class="comment-image" :src="part.text" :alt="part.alt" /><span v-else>{{ part.text }}</span></template></p>
                </li>
              </ol>
              <p v-else class="muted-copy">尚无评论或备注</p>
              <form v-if="composerOpen" class="comment-composer" @submit.prevent="addComment">
                <textarea
                  ref="commentInput"
                  v-model="draft"
                  rows="1"
                  maxlength="262144"
                  placeholder="添加评论，⌘/Ctrl + Enter 发送"
                  @input="autoGrowComment"
                  @keydown.meta.enter.prevent="addComment"
                  @keydown.ctrl.enter.prevent="addComment"
                />
                <div class="composer-tools">
                  <input ref="commentImageInput" type="file" accept="image/*" hidden @change="insertCommentImage" />
                  <button class="composer-tool" type="button" aria-label="插入图片" title="插入图片" @click="commentImageInput?.click()"><ImagePlus :size="15" /></button>
                  <button class="composer-tool is-send" type="submit" :disabled="busy || !draft.trim()" aria-label="保存评论" title="保存评论（⌘/Ctrl + Enter）"><Send :size="14" /></button>
                </div>
              </form>
            </section>
</template>
