<script setup lang="ts">
import { Play } from '@lucide/vue'
import type { MergeChoice } from '@zephyr-kanban/core'
import { useLauncherStore, type LaunchTarget } from '../../stores/launcher.ts'

const props = defineProps<{ target:LaunchTarget; choice:MergeChoice; disabled?:boolean }>()
const launcher = useLauncherStore()
function launch() {
  const { source, sourceOid } = props.choice
  void launcher.launchVersion(props.target, { target:{ name:source, oid:sourceOid }, sources:[] })
}
</script>

<template>
  <div class="acceptance-launch">
    <button type="button" :disabled="disabled || launcher.preparing.has(target.repoId)" @click="launch">
      <Play :size="14" />{{ launcher.preparing.has(target.repoId) ? '准备工作树…' : '启动验收版' }}
    </button>
    <span>独立运行来源分支的已提交代码，主目录保持不变。</span>
    <slot />
  </div>
</template>

<style scoped>
.acceptance-launch { display:flex; flex-wrap:wrap; align-items:center; gap:5px 10px; font-size:12px; }
.acceptance-launch > button { display:inline-flex; align-items:center; gap:5px; color:var(--accent-dark); min-height:30px; }
.acceptance-launch > button:enabled:hover { text-decoration:underline; }
.acceptance-launch span { flex:1 1 235px; color:var(--ink-muted); }
</style>
