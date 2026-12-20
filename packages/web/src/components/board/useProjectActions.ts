import { computed, ref } from 'vue'
import type { Project } from '@zephyr-kanban/core'
import { collaboration } from '../../collaboration.ts'
import { useBoardStore } from '../../stores/board.ts'
import { showToast } from '../../toast.ts'

export type ProjectPanel =
  | 'settings'
  | 'repos'
  | 'collaboration'
  | 'collaborationSettings'
  | 'knowledge'
  | 'documents'
  | 'release'
  | 'terminal'
  | 'git'
  | 'agent'
  | 'worktrees'
const labels: Record<ProjectPanel, string> = {
  settings: '项目设置',
  repos: '仓库与模块',
  collaboration: '多 Agent 协同',
  collaborationSettings: '多 Agent 协同设置',
  knowledge: '项目知识库',
  documents: '文档审阅',
  release: '发布本批',
  terminal: '新建终端',
  git: 'Git 管理',
  agent: '新建任务会话',
  worktrees: '工作树管理',
}

export function useProjectActions(open: (panel: ProjectPanel, project: Project) => void) {
  const store = useBoardStore()
  const pending = ref<ProjectPanel | null>(null)
  const target = ref<{ project: Project; repos: boolean } | null>(null)
  const choices = computed(() =>
    store.projects.filter(
      (project) =>
        project.status !== 'archived' &&
        (pending.value !== 'release' ||
          store.board?.cards.some(
            (card) =>
              card.projectId === project.id &&
              card.columnKey === 'release' &&
              card.mode !== 'work' &&
              !card.versionCardId &&
              card.type !== 'version',
          )),
    ),
  )

  function launch(panel: ProjectPanel, project: Project) {
    pending.value = null
    if (panel === 'settings' || panel === 'repos') {
      target.value = { project, repos: panel === 'repos' }
    } else if (panel === 'collaboration' || panel === 'collaborationSettings') {
      collaboration.value = { project: project.id, settings: panel === 'collaborationSettings' }
    } else {
      open(panel, project)
    }
  }

  function choose(panel: ProjectPanel) {
    pending.value = panel
    if (!choices.value.length) {
      pending.value = null
      showToast('暂无可操作的项目')
    }
  }

  function select(project: Project) {
    if (pending.value) launch(pending.value, project)
  }

  return { pending, choices, labels, target, launch, choose, select }
}
