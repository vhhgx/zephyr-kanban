<script setup lang="ts">
import { computed } from 'vue'

/** 库把语法树里的 CodeBlockNode 类型和同名组件一起导出，这里只声明真正用到的字段。 */
interface StreamCodeBlockNode {
  readonly language: string
  readonly code: string
}

const props = defineProps<{ node: StreamCodeBlockNode }>()

/**
 * 代码块节点：只吐 <pre><code>，交给 --doc-pre-* 样式。
 *
 * 库自带的代码块是「宿主托管」的：它在 <pre> 上写死内联样式（主题底色、SF Mono、
 * 12px/18px、8px 内边距、max-height: 500px）外加标题条与行号栏，这些内联声明
 * 优先级高于样式表，用变量改不动。库为此留的口子就是 setCustomComponents
 * （见 markstream-vue README「To own ordinary fenced-code rendering」），
 * 所以我们自己接管 code_block，让代码块和文档渲染器长得一样，也顺带去掉
 * 气泡里放不下的行号栏与标题条。
 */
const language = computed(() => props.node.language.trim())
const code = computed(() => props.node.code)
</script>

<template>
  <pre :class="language === '' ? undefined : `language-${language}`"><code>{{ code }}</code></pre>
</template>
