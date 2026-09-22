<script setup lang="ts">
import { ref } from 'vue'
import { Bot, Send, UserRound } from '@lucide/vue'
import type { Comment } from '@zephyr-kanban/core'
import { ACTOR_LABELS } from './activity.ts'
import { commentParts } from './comment-parts.ts'

// composerOpen 保持声明（接口名不变），默认展开：按原型，评论输入条常驻在讨论流末尾，
// 底部的「跳到评论」只负责滚到这一节并聚焦，不再负责显隐。
withDefaults(defineProps<{
  comments: readonly Comment[]
  composerOpen?: boolean
  busy: boolean
}>(), { composerOpen: true })
const emit = defineEmits<{
  submit: []
}>()

const draft = defineModel<string>('draft', { required: true })
const commentInput = ref<HTMLTextAreaElement | null>(null)

function autoGrowComment(event: Event): void {
  const el = event.target as HTMLTextAreaElement
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}

function addComment(): void {
  emit('submit')
}

defineExpose({ commentInput })
</script>

<template>
            <section class="comments-section" data-detail-section="comments">
              <div class="detail-kicker">讨论</div>
              <ol v-if="comments.length" class="comment-list">
                <li v-for="item in comments" :key="item.id" :data-author="item.body.startsWith('[Agent') || item.body.startsWith('[文档选区批注]') ? 'agent' : 'human'">
                  <span class="comment-avatar">
                    <Bot v-if="item.body.startsWith('[Agent')" :size="15" />
                    <UserRound v-else :size="15" />
                  </span>
                  <div class="comment-box">
                    <div class="comment-head">
                      <strong>{{ item.body.startsWith('[Agent') ? 'Agent 回执' : (ACTOR_LABELS[item.author] ?? item.author) }}</strong>
                      <time>{{ new Date(item.createdAt).toLocaleString() }}</time>
                    </div>
                    <div class="comment-bubble">
                      <p><template v-for="(part, partIndex) in commentParts(item.body)" :key="partIndex"><img v-if="part.kind === 'image'" class="comment-image" :src="part.text" :alt="part.alt" /><span v-else>{{ part.text }}</span></template></p>
                    </div>
                  </div>
                </li>
              </ol>
              <p v-else class="muted-copy">尚无评论或备注</p>
              <form v-if="composerOpen" class="comment-composer" @submit.prevent="addComment">
                <span class="comment-avatar" aria-hidden="true"><UserRound :size="15" /></span>
                <div class="composer-field">
                  <textarea
                    ref="commentInput"
                    v-model="draft"
                    rows="1"
                    maxlength="262144"
                    placeholder="⌘/Ctrl+Enter 发送评论..."
                    @input="autoGrowComment"
                    @keydown.meta.enter.prevent="addComment"
                    @keydown.ctrl.enter.prevent="addComment"
                  />
                  <div class="composer-tools">
                    <button class="composer-tool is-send" type="submit" :disabled="busy || !draft.trim()" aria-label="保存评论" title="保存评论（⌘/Ctrl + Enter）"><Send :size="14" /></button>
                  </div>
                </div>
              </form>
            </section>
</template>
