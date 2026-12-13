<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Card, SystemModule } from '@zephyr-kanban/core'
const props = defineProps<{
  projectId: string
  modules: readonly SystemModule[]
  cards: readonly Card[]
  run: (action: string, input?: Record<string, unknown>) => Promise<any>
}>()
type Report = {
  id: string
  at: number
  file: string
  source: string
  roles: { role: string; menus: string[]; buttons: string[]; requests: { endpoint: string; status: number }[] }[]
  screenshots: { path: string; width: number; height: number; hash: string }[]
}
type State = {
  frozen: boolean
  baseline: Report | null
  result?: { after: Report; changes: string[]; passed: boolean }
}
const reason = ref('')
const moduleId = ref(''),
  file = ref('test-results/regression.json'),
  passed = ref(false),
  busy = ref(false)
const error = ref(''),
  data = ref<State>()
const reports = computed(() => [data.value?.baseline, data.value?.result?.after].filter((r): r is Report => !!r))
const example = JSON.stringify(
  {
    roles: [
      {
        role: '管理员',
        menus: ['订单'],
        buttons: ['order:edit'],
        requests: [{ endpoint: 'PUT /orders/1', status: 200 }],
      },
      { role: '访客', menus: ['订单'], buttons: [], requests: [{ endpoint: 'PUT /orders/1', status: 403 }] },
    ],
    screenshots: ['test-results/orders.png'],
  },
  null,
  2,
)
let request = 0
async function run(action: string) {
  const id = ++request
  error.value = ''
  busy.value = true
  try {
    const result: State = await props.run('regression.' + action, {
      moduleId: moduleId.value,
      file: file.value.trim(),
      passed: passed.value,
      reason: reason.value.trim(),
      baselineId: data.value?.baseline?.id,
    })
    if (id !== request) return
    data.value = result
    if (action === 'state') file.value = result.baseline?.file ?? 'test-results/regression.json'
    reason.value = ''
    passed.value = false
  } catch (e) {
    if (id === request) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (id === request) busy.value = false
  }
}
watch(
  () => [props.projectId, ...props.modules.map((m) => m.id)],
  () => {
    if (!props.modules.some((m) => m.id === moduleId.value)) moduleId.value = props.modules[0]?.id ?? ''
  },
  { immediate: true },
)
watch(
  moduleId,
  (id) => {
    request++
    data.value = undefined
    reason.value = ''
    passed.value = false
    if (id) void run('state')
  },
  { immediate: true },
)
</script>

<template>
  <section class="regression">
    <div class="row">
      <h3>权限与截图回归</h3>
      <label
        >模块<select v-model="moduleId" :disabled="busy">
          <option v-for="mod in modules" :key="mod.id" :value="mod.id">{{ mod.name }}</option>
        </select></label
      >
      <button :disabled="busy || !moduleId" @click="run('state')">刷新</button>
    </div>
    <p>从模块目录读取测试结果。至少提供两个角色，同一接口应同时有 2xx 和 403 结果。仅使用脱敏的测试数据。</p>
    <details>
      <summary>报告格式与导入示例</summary>
      <p>
        JSON 可直接导入，也可放在仅包含
        <code>export const regressionEvidence = …</code> 的测试数据文件中。截图可省略，路径相对模块目录。支持 8 位 RGB
        或 RGBA 格式的非交错 PNG。
      </p>
      <pre>{{ example }}</pre>
      <p>SQL 导出支持以下列，菜单与按钮按角色汇总。系统只读取字面量。</p>
      <pre>
INSERT INTO permissions (role, menu, button, endpoint, status) VALUES
('管理员', '订单', 'order:edit', 'PUT /orders/1', 200),
('访客', '订单', NULL, 'PUT /orders/1', 403);</pre>
    </details>
    <label>报告路径<input v-model="file" :disabled="busy" placeholder="test-results/regression.json" /></label>
    <div class="row">
      <label v-if="!data?.frozen"><input type="checkbox" v-model="passed" />已确认旧版测试通过</label>
      <button v-if="!data?.frozen" :disabled="busy || !passed || !file.trim() || !moduleId" @click="run('baseline')">
        {{ data?.baseline ? '更新' : '保存' }}基线
      </button>
      <button class="primary" :disabled="busy || !data?.baseline || !file.trim()" @click="run('compare')">
        与基线比较
      </button>
    </div>
    <div v-if="data?.baseline" class="guard">
      <strong>{{ data.frozen ? '已冻结基线' : '启用迁移检查' }}</strong>
      <p>
        冻结后，迁移任务的 L2 测试必须在工作区生成
        {{ data.baseline.file }}。缺少报告、权限变化或截图像素不同都会阻止通过。
      </p>
      <button v-if="!data.frozen" :disabled="busy" @click="run('freeze')">冻结基线并启用 L2 检查</button>
      <details v-else>
        <summary>重构完成后停用基线</summary>
        <p>停用后仍保留历史证据。相关重构史诗全部完成后才能停用。</p>
        <label>原因<input v-model="reason" maxlength="500" /></label>
        <button :disabled="busy || !reason.trim()" @click="run('retire')">停用本模块基线</button>
      </details>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-if="data?.result" aria-live="polite">
      <strong>{{ data.result.passed ? '回归检查通过' : '发现 ' + data.result.changes.length + ' 项差异' }}</strong>
      <ul v-if="!data.result.passed">
        <li v-for="(change, i) in data.result.changes.slice(0, 100)" :key="i">{{ change }}</li>
      </ul>
      <p v-if="data.result.changes.length > 100">仅显示前 100 项，可在系统资料的 regression 目录查看完整记录。</p>
    </div>
    <div class="reports">
      <article v-for="(report, index) in reports" :key="report.id">
        <h4>{{ index ? '本次结果' : '基线' }} · {{ new Date(report.at).toLocaleString() }}</h4>
        <p>{{ report.file }} · {{ report.source.slice(0, 12) }}</p>
        <details v-for="role in report.roles" :key="role.role" open>
          <summary>{{ role.role }} · {{ role.menus.length }} 个菜单 / {{ role.buttons.length }} 个按钮</summary>
          <p>菜单　{{ role.menus.join('、') || '无' }}</p>
          <p>按钮　{{ role.buttons.join('、') || '无' }}</p>
          <p v-for="item in role.requests" :key="item.endpoint">
            <code>{{ item.status }}</code>　{{ item.endpoint }}
          </p>
        </details>
        <p v-for="shot in report.screenshots" :key="shot.path">
          {{ shot.path }} · {{ shot.width }} × {{ shot.height }} · {{ shot.hash.slice(0, 12) }}
        </p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.regression {
  display: grid;
  gap: 12px;
  min-width: 0;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.regression > * {
  min-width: 0;
}
.row,
label {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.row label {
  flex: 1 1 auto;
}
h3,
h4,
p,
ul {
  margin: 0;
}
input:not([type='checkbox']),
select,
button {
  padding: 7px 10px;
  border-radius: 6px;
  border: 1px solid var(--line-strong);
  color: inherit;
  font: inherit;
  background: transparent;
}
input:not([type='checkbox']),
select {
  min-width: 0;
  flex: 1;
}
button,
summary {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button.primary {
  background: var(--accent);
  color: white;
}
.guard,
article {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px;
  display: grid;
  gap: 8px;
  min-width: 0;
}
.guard button {
  justify-self: start;
}
.reports {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(270px, 100%), 1fr));
  gap: 12px;
}
[role='alert'],
li {
  color: var(--danger, #b44229);
}
pre {
  white-space: pre-wrap;
  background: var(--accent-soft);
  padding: 8px;
  border-radius: 6px;
}
</style>
