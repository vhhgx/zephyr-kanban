import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore } from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-project-'))
  directories.push(directory)
  return directory
}

describe('ProjectService.create document root', () => {
  it('auto-mounts <project>/docs as the only document root of a new project', () => {
    const projectPath = join(workspace(), 'atlas')
    mkdirSync(projectPath)
    const core = createKanbanCore(':memory:')

    const project = core.projects.create({ name: 'Atlas', path: projectPath })

    const roots = core.documents.roots(project.id)
    expect(roots).toHaveLength(1)
    expect(roots[0]).toMatchObject({ label: '项目文档', path: join(projectPath, 'docs') })
    expect(statSync(join(projectPath, 'docs')).isDirectory()).toBe(true)
    core.close()
  })

  it('exposes Markdown that already lives in <project>/docs to the review surface', () => {
    const projectPath = join(workspace(), 'atlas')
    mkdirSync(join(projectPath, 'docs'), { recursive: true })
    writeFileSync(join(projectPath, 'docs', 'spec.md'), '# Spec\n\n鉴权边界待确认。\n')
    const core = createKanbanCore(':memory:')

    const project = core.projects.create({ name: 'Atlas', path: projectPath })

    const files = core.documents.files(project.id)
    expect(files.map(file => file.path)).toEqual([join(projectPath, 'docs', 'spec.md')])
    expect(core.documents.startReview(project.id, join(projectPath, 'docs', 'spec.md')).markdown)
      .toContain('鉴权边界待确认')
    core.close()
  })

  it('still creates the project when <project>/docs cannot be created', () => {
    // path 指向一个已存在的普通文件：join(path, 'docs') 的 mkdirSync 必然以 ENOTDIR 失败。
    const filePath = join(workspace(), 'not-a-directory')
    writeFileSync(filePath, 'plain file\n')
    const core = createKanbanCore(':memory:')

    const project = core.projects.create({ name: 'Broken', path: filePath })

    expect(core.projects.list().map(item => item.id)).toContain(project.id)
    expect(core.documents.roots(project.id)).toEqual([])
    core.close()
  })
})

describe('ProjectService.setDevBranch validation', () => {
  it('applies the same ref rules as GitService so no value can be parsed as a git option', () => {
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Branchy', path: '/workspace/branchy' })

    // 该值会作为 argv 交给 git 的 merge / merge-tree / branch，`..`、结尾 `/`、`-` 开头都不合法
    expect(() => core.projects.setDevBranch(project.id, 'release/..')).toThrow('开发主分支名不合法')
    expect(() => core.projects.setDevBranch(project.id, 'release/')).toThrow('开发主分支名不合法')
    expect(() => core.projects.setDevBranch(project.id, '--upload-pack=evil')).toThrow('开发主分支名不合法')
    expect(() => core.projects.setDevBranch(project.id, 'release/2.0')).not.toThrow()
    expect(core.projects.setDevBranch(project.id, 'release/2.0').devBranch).toBe('release/2.0')
    expect(core.projects.setDevBranch(project.id, null).devBranch).toBeNull()
    core.close()
  })
})
