/*
 * markstream-vue 接线：注册本项目的节点覆盖。
 *
 * 只覆盖 code_block（见 MarkstreamCodeBlock.vue），并且用 scoped id 注册，
 * 不写全局映射——将来页面上出现第二个 markstream 实例时不会被顺带改掉。
 * 使用方必须把 MARKSTREAM_CUSTOM_ID 透给 MarkdownRender 的 :custom-id。
 */
import { setCustomComponents } from 'markstream-vue'
import MarkstreamCodeBlock from './components/MarkstreamCodeBlock.vue'

export const MARKSTREAM_CUSTOM_ID = 'zephyr-document'

setCustomComponents(MARKSTREAM_CUSTOM_ID, { code_block: MarkstreamCodeBlock })
