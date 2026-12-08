import { join } from 'node:path'
import { ATTACHMENTS_SUBDIR, KNOWLEDGE_SUBDIR, WORKTREES_SUBDIR, ZEPHYR_DIR } from '../domain/git.js'

/** 项目知识目录默认位置：<项目>/.zephyr/knowledge。 */
export function knowledgeDirectoryFor(projectPath: string): string {
  return join(projectPath, ZEPHYR_DIR, KNOWLEDGE_SUBDIR)
}

/** 项目工作树根目录：<项目>/.zephyr/worktrees。 */
export function worktreesDirectoryFor(projectPath: string): string {
  return join(projectPath, ZEPHYR_DIR, WORKTREES_SUBDIR)
}

/** 项目附件根目录：<项目>/.zephyr/attachments。 */
export function attachmentsDirectoryFor(projectPath: string): string {
  return join(projectPath, ZEPHYR_DIR, ATTACHMENTS_SUBDIR)
}
