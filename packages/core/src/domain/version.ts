import type { ColumnKey } from './column.js'
import { DomainError, invariant } from './errors.js'

/** 版本号推进档位：大版本（不兼容变更）/ 小版本（向后兼容新功能）/ 修订（仅修缺陷）。 */
export type VersionBump = 'major' | 'minor' | 'patch'

/** 归一化后的版本号必须是完整三段（1.6.0）。 */
export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/

/** 用户可输入形态：允许省略后缀（1.6、1）并带 v 前缀（v1.6），归一化时统一补全。 */
const LOOSE_VERSION_PATTERN = /^\d+(\.\d+){0,2}$/

/** 尚无任何版本卡时的首个建议版本。 */
export const INITIAL_SUGGESTED_VERSION = '0.1.0'

function segments(version: string): readonly [number, number, number] {
  const parts = version.split('.').map(part => Number.parseInt(part, 10))
  invariant(parts.length === 3 && parts.every(Number.isInteger), 'validation', '版本号格式不正确')
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

/**
 * 版本号归一化：去掉 v 前缀、补全三段。
 * `1.6` → `1.6.0`，`v1.6` → `1.6.0`，`v1.6.2` → `1.6.2`。
 * 非法输入抛 validation 错误（中文信息，直接透给界面）。
 */
export function normalizeVersion(raw: string): string {
  const trimmed = raw.trim().replace(/^[vV]/, '').trim()
  if (!LOOSE_VERSION_PATTERN.test(trimmed)) {
    throw new DomainError('validation', '版本号格式不正确：请使用 1.6.0 这样的三段数字（可写成 1.6 或 v1.6）', { version: raw })
  }
  const parts = trimmed.split('.').map(part => Number.parseInt(part, 10))
  while (parts.length < 3) parts.push(0)
  return parts.join('.')
}

export function isNormalizedVersion(value: string): boolean {
  return VERSION_PATTERN.test(value)
}

/** 按档位推进：major → x+1.0.0，minor → x.y+1.0，patch → x.y.z+1。输入必须是归一化版本号。 */
export function bumpVersion(current: string, bump: VersionBump): string {
  invariant(isNormalizedVersion(current), 'validation', '版本号格式不正确：请使用 1.6.0 这样的三段数字', { version: current })
  const [major, minor, patch] = segments(current)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/** 语义化比较：a 比 b 新返回正数，相同返回 0，更旧返回负数。 */
export function compareVersions(a: string, b: string): number {
  const [aMajor, aMinor, aPatch] = segments(a)
  const [bMajor, bMinor, bPatch] = segments(b)
  return aMajor - bMajor || aMinor - bMinor || aPatch - bPatch
}

export interface VersionCardHint {
  /** 版本卡标题（归一化后的版本号）。 */
  readonly version: string
  /** 是否已发布（版本卡位于已上线列）。 */
  readonly released: boolean
}

/**
 * 项目内最新版本号：已发布的优先，其次未发布；同组内按语义化版本取最大。
 * 标题不合法的版本卡（理论不存在，创建时已校验）直接忽略。
 */
export function latestVersion(hints: readonly VersionCardHint[]): string | null {
  const usable = hints.filter(hint => isNormalizedVersion(hint.version))
  const released = usable.filter(hint => hint.released).sort((a, b) => compareVersions(b.version, a.version))
  const pending = usable.filter(hint => !hint.released).sort((a, b) => compareVersions(b.version, a.version))
  return released[0]?.version ?? pending[0]?.version ?? null
}

/**
 * 下一版建议值：取最新版本卡推进一档（小版本），没有版本卡时给 0.1.0。
 * 「一档」默认落在小版本：破坏性变更与纯修复都由用户在弹窗里显式选择。
 */
export function suggestNextVersion(hints: readonly VersionCardHint[]): string {
  const latest = latestVersion(hints)
  return latest === null ? INITIAL_SUGGESTED_VERSION : bumpVersion(latest, 'minor')
}

/** 版本卡只能存在于待发布列（发布时整体迁入已上线列由工作流完成）。 */
export function assertVersionCardColumn(columnKey: ColumnKey, cardId: string): void {
  invariant(columnKey === 'release', 'validation', '版本卡只能放在待发布列', { cardId, columnKey })
}
