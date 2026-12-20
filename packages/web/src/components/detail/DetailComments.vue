<script setup lang="ts">
import { ref } from 'vue'
import { Bot, ChevronDown, ChevronRight, FileDiff, Info, Send, UserRound } from '@lucide/vue'
import type { Comment } from '@zephyr-kanban/core'
import MarkdownRender from 'markstream-vue'
import { MARKSTREAM_CUSTOM_ID } from '../../markstream.ts'
import { ACTOR_LABELS } from './activity.ts'
import { commentParts } from './comment-parts.ts'
import { agentOutput } from '../../run-output.ts'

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
const expandedComments = ref<Record<string, boolean>>({})
const commentTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function commentKind(item: Comment): 'system' | 'agent' | 'human' {
  if (item.author === 'system' || item.body.startsWith('[编排') || item.body.startsWith('[系统')) return 'system'
  if (item.author === 'agent' || item.body.startsWith('[Agent') || item.body.startsWith('[主 Agent') || item.body.startsWith('[文档选区批注]')) return 'agent'
  return 'human'
}

function readable(item: Comment) {
  if (item.author !== 'agent' && item.author !== 'system') return item.body
  const { body, targets } = agentOutput(item.body)
  return [body, targets.length ? '项目记忆 · ' + targets.join('、') : ''].filter(Boolean).join('\n\n') || '执行记录已保存'
}

function isCollapsible(item: Comment): boolean {
  if (commentKind(item) !== 'system') return false
  const text = readable(item)
  return text.length > 180 || text.split('\n').length > 4
}

function isExpanded(id: string): boolean {
  return expandedComments.value[id] === true
}

function toggleExpand(id: string): void {
  expandedComments.value = { ...expandedComments.value, [id]: !isExpanded(id) }
}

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
                <li v-for="item in comments" :key="item.id" :data-author="commentKind(item)">
                  <span class="comment-avatar">
                    <Info v-if="commentKind(item) === 'system'" :size="13" />
                    <Bot v-else-if="commentKind(item) === 'agent'" :size="14" />
                    <UserRound v-else :size="14" />
                  </span>
                  <div class="comment-box">
                    <div class="comment-head">
                      <strong>{{ item.body.startsWith('[Agent') ? 'Agent 回执' : (ACTOR_LABELS[item.author] ?? item.author) }}</strong>
                      <time :title="new Date(item.createdAt).toLocaleString()">{{ commentTime.format(item.createdAt) }}</time>
                    </div>
                    <div class="comment-bubble" :class="{ 'is-collapsed': isCollapsible(item) && !isExpanded(item.id) }">
                      <template v-for="(part, partIndex) in commentParts(readable(item))" :key="partIndex">
                        <div v-if="part.kind === 'diff'" class="comment-diff">
                          <div class="comment-diff-head">
                            <FileDiff :size="13" /><code :title="part.path">{{ part.path }}</code>
                            <small>第 {{ part.line }} 行起</small>
                          </div>
                          <pre><code v-for="(line, i) in part.text.split('\n')" :key="i"
                            :class="{ added: line.startsWith('+'), removed: line.startsWith('-') }">{{ line }}</code></pre>
                        </div>
                        <img v-else-if="part.kind === 'image'" class="comment-image" :src="part.text" :alt="part.alt" />
                        <MarkdownRender
                          v-else
                          mode="chat"
                          html-policy="escape"
                          :custom-id="MARKSTREAM_CUSTOM_ID"
                          :content="part.text"
                          :final="true"
                          :fade="false"
                          :max-live-nodes="0"
                          :render-code-blocks-as-pre="true"
                          :typewriter="false"
                        />
                      </template>
                    </div>
                    <button
                      v-if="isCollapsible(item)"
                      type="button"
                      class="comment-expand-btn"
                      @click="toggleExpand(item.id)"
                    >
                      <ChevronDown v-if="!isExpanded(item.id)" :size="12" />
                      <ChevronRight v-else :size="12" />
                      <span>{{ isExpanded(item.id) ? '收起日志' : '展开完整日志' }}</span>
                    </button>
                  </div>
                </li>
              </ol>
              <p v-else class="muted-copy">尚无评论或备注</p>
              <form v-if="composerOpen" class="comment-composer" @submit.prevent="addComment">
                <div class="composer-field">
                  <textarea
                    ref="commentInput"
                    v-model="draft"
                    rows="1"
                    maxlength="262144"
                    placeholder="写下评论…"
                    aria-label="写下评论"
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
