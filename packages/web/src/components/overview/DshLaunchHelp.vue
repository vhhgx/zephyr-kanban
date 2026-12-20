<script setup lang="ts">
import { computed, ref } from 'vue'
import { Copy } from '@lucide/vue'
import { showToast } from '../../toast.ts'

const props = defineProps<{ head:string | null; primary?:boolean }>()
const emit = defineEmits<{ terminal:[] }>()
const inspect = ref(false)
const daily = ref(false)
// Work within the terminal's selected directory. Do not interpolate project paths or
// execute the command on the user's behalf. The fallback only uses a cached CLI.
const command = computed(() => [
  '(',
  '  set -e',
  ...(props.head && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(props.head)
    ? ['  [ "$(git rev-parse HEAD)" = "' + props.head + '" ] || { echo "版本已变化，请重新选择"; exit 1; }'] : []),
  '  cli=$(command -v dsh || npm exec --offline --yes=false --package=@deepseek-ai/dsh -- sh -c "command -v dsh") || { echo "请先安装 DSH"; exit 1; }',
  ...(!daily.value ? [
    '  trial=$(mktemp -d)',
    '  export HOME="$trial" DSH_HOME="$trial/.dsh" XDG_CONFIG_HOME="$trial/config" XDG_DATA_HOME="$trial/data" XDG_CACHE_HOME="$trial/cache" XDG_STATE_HOME="$trial/state"',
  ] : []),
  '  "$cli" plugin --profile web add "$PWD"',
  daily.value ? '  echo "插件目录已更新，请按原方式重启 DSH Web"' : '  "$cli" web --host 127.0.0.1 --port 0 --no-open',
  ')',
].join('\n'))
async function copy() {
  try {
    await navigator.clipboard.writeText(command.value)
    showToast('已复制。在终端粘贴并确认执行。', 'success')
    emit('terminal')
  } catch {
    inspect.value = true
    showToast('请手动复制命令，粘贴到当前运行目录的终端', 'error')
  }
}
</script>

<template>
  <details class="host-help">
    <summary>在 DSH Web 中运行这个版本</summary>
    <div v-if="primary" role="group" aria-label="DSH 宿主">
      <button type="button" :aria-pressed="!daily" @click="daily=false">独立试用</button>
      <button type="button" :aria-pressed="daily" @click="daily=true">切换日常插件</button>
    </div>
    <template v-if="daily">
      <p>如果日常插件已经指向主目录，构建完成后按原命令重启 DSH Web 即可，保留原来的地址和端口。</p>
      <p class="caution">仅在需要切换目录时执行下方命令。它会把日常插件指向此主目录，本地改动也会生效。切换后请自行重启宿主。</p>
    </template>
    <p v-else>构建完成后，在当前目录的终端粘贴命令，打开输出的本机地址。试用使用临时宿主配置和空闲端口，按 Ctrl+C 停止。</p>
    <p>需要 Linux 或 macOS、本机已安装或 npm 已缓存的 DSH。</p>
    <div>
      <button type="button" @click="copy"><Copy :size="13" />复制{{ daily ? '切换' : '试用' }}命令并打开终端</button>
      <button type="button" :aria-expanded="inspect" @click="inspect = !inspect">{{ inspect ? '收起命令' : '查看命令' }}</button>
    </div>
    <pre v-if="inspect">{{ command }}</pre>
  </details>
</template>

<style scoped>
.host-help { padding-block:2px; }
summary { cursor:pointer; color:var(--accent-dark); }
p { margin:6px 0 0; line-height:1.6; }
div, button { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
div { gap:5px 18px; margin-top:5px; }
button { padding:2px 0; cursor:pointer; background:none; border:0; color:var(--accent-dark); font-size:12px; }
button:hover { text-decoration:underline; }
button[aria-pressed] { padding:4px 8px; border-radius:5px; color:var(--ink-muted); }
button[aria-pressed=true] { color:var(--accent-dark); background:var(--paper); box-shadow:0 0 0 1px var(--line); }
.caution { color:var(--danger); }
pre { font:11px/1.6 var(--font-mono); }
pre { white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; margin:5px 0; padding:8px; background:var(--paper); border-radius:6px; }
</style>
