import type { KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

interface RoutingDecisionFilters {
  projectId?: string
  purpose?: string
  mode?: string
  adapter?: string
  limit?: string
  offset?: string
}

/** 用途清单的单一来源：与 core 的 `ROUTABLE_PURPOSES` 保持一致，避免前端硬编码。 */
const PURPOSES = [
  { value: 'development', label: '开发实现', hint: '拖入开发中后的编码执行' },
  { value: 'rework', label: '返工修复', hint: '评论触发的代码返工' },
  { value: 'document-edit', label: '文档批改', hint: '文档审阅卡的评论批改' },
  { value: 'requirement-draft', label: '需求成文', hint: '需求讨论整理为规格' },
  { value: 'task-split', label: '拆任务', hint: '把功能拆成任务卡' },
  { value: 'project-audit', label: '项目审计', hint: '多模型审查的 audit 角色' },
  { value: 'audit-arbiter', label: '审查仲裁', hint: '多模型审查的 arbiter 角色' },
  { value: 'memo-digest', label: '备忘整理', hint: '点击「AI 整理」时生成摘要和清单' },
  // 编排角色不是「可配置用途」：adapter 由主 agent 计划决定，这里只供日志筛选。
  { value: 'orchestration', label: '编排角色', hint: 'master / worker 分派（日志筛选用）' },
  { value: 'orchestration-synth', label: '编排汇总', hint: 'synth 汇总（日志筛选用）' },
] as const

const DIFFICULTIES = [
  { value: 'light', label: '轻量', hint: '单文件、无验收清单、历史无返工' },
  { value: 'standard', label: '标准', hint: '多文件、有 checklist、常规返工' },
  { value: 'heavy', label: '重型', hint: '跨模块、历史返工 ≥ 1、允许拆 worker' },
] as const

export function registerRoutingRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get<{ Querystring: RoutingDecisionFilters }>('/api/v1/routing-decisions', async request => {
    const parsedLimit = request.query.limit === undefined ? null : Number.parseInt(request.query.limit, 10)
    const parsedOffset = request.query.offset === undefined ? null : Number.parseInt(request.query.offset, 10)
    const limit = parsedLimit !== null && Number.isFinite(parsedLimit)
      ? Math.max(1, Math.min(500, parsedLimit))
      : undefined
    const offset = parsedOffset !== null && Number.isFinite(parsedOffset)
      ? Math.max(0, parsedOffset)
      : undefined
    const decisions = core.routing.listDecisions({
      ...(request.query.projectId === undefined ? {} : { projectId: request.query.projectId }),
      ...(request.query.purpose === undefined ? {} : { purpose: request.query.purpose as never }),
      ...(request.query.mode === undefined ? {} : { mode: request.query.mode as never }),
      ...(request.query.adapter === undefined ? {} : { adapter: request.query.adapter }),
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    })
    return { decisions }
  })

  // 用途与难度档清单：设置页据此渲染，避免硬编码（文档 §7）。
  // adapter 的可选项由 /api/v1/runtime 提供，这里只给用途维度。
  server.get('/api/v1/routing/purposes', async () => ({
    purposes: PURPOSES,
    difficulties: DIFFICULTIES,
  }))
}
