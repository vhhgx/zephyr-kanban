#!/usr/bin/env node
// Compare two capture directories element-by-element.
//
//   node scripts/visual/diff.mjs baseline after
//   node scripts/visual/diff.mjs .visual/baseline .visual/after --only card-detail --summary
//
// Exit code: 0 when identical, 1 when anything differs (including a state that
// exists in one capture but not the other), 2 on usage errors.
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { OUT_DIR } from './config.mjs'

const MAX_ELEMENTS_PER_KEY = 40

/**
 * Equality is decided from the signature *files*, never from the hash recorded
 * in the index: a capture directory whose files were touched (or whose index was
 * copied) must not be able to report "identical".
 */
function readSignature(dir, key) {
  const text = readFileSync(join(dir, 'signature', `${key}.json`), 'utf8')
  return { hash: createHash('sha256').update(text).digest('hex'), parsed: JSON.parse(text) }
}

function parseArgs(argv) {
  const options = { only: [], summary: false, positional: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--only') options.only.push(argv[++index])
    else if (arg === '--summary') options.summary = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg.startsWith('-')) throw new Error(`Unknown argument: ${arg}`)
    else options.positional.push(arg)
  }
  return options
}

const USAGE = `Usage: node scripts/visual/diff.mjs <baseline> <after> [options]

  <baseline> <after>   capture label (baseline, after) or a path to a capture dir
  --only <state>       compare only this state (repeatable)
  --summary            print per-state difference counts only
`

function resolveCapture(target) {
  const asPath = isAbsolute(target) ? target : resolve(process.cwd(), target)
  if (existsSync(join(asPath, 'signature.json'))) return asPath
  const asLabel = join(OUT_DIR, target)
  if (existsSync(join(asLabel, 'signature.json'))) return asLabel
  throw new Error(`cannot find a capture at "${target}" (looked at ${asPath} and ${asLabel})`)
}

function loadIndex(dir) {
  const index = JSON.parse(readFileSync(join(dir, 'signature.json'), 'utf8'))
  const entries = new Map()
  for (const entry of index.entries) entries.set(`${entry.state}@${entry.viewport}`, entry)
  return { index, entries }
}

function describe(value) {
  if (value === undefined) return '(absent)'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined) return '(absent)'
  return text.length > 120 ? `${text.slice(0, 117)}…` : text
}

function compareElements(before, after) {
  const differences = []
  const afterByKey = new Map(after.map(element => [element.identity, element]))
  const matched = new Set()
  const removed = []
  for (const element of before) {
    const counterpart = afterByKey.get(element.identity)
    if (counterpart === undefined) { removed.push(element); continue }
    matched.add(element.identity)
    differences.push(...compareElement(element, counterpart))
  }
  const added = after.filter(element => !matched.has(element.identity))

  // Secondary match: pair up unmatched elements that share tag + classes, so a
  // pure re-numbering is reported as "moved" instead of remove + add noise.
  const bucket = list => {
    const map = new Map()
    for (const element of list) {
      const key = `${element.tag}|${[...element.classes].sort().join('.')}`
      map.set(key, [...(map.get(key) ?? []), element])
    }
    return map
  }
  const removedBuckets = bucket(removed)
  const addedBuckets = bucket(added)
  const moved = []
  for (const [key, list] of removedBuckets) {
    const counterparts = addedBuckets.get(key)
    if (list.length !== 1 || counterparts === undefined || counterparts.length !== 1) continue
    moved.push({ key, before: list[0], after: counterparts[0] })
  }
  const movedRemoved = new Set(moved.map(entry => entry.before.identity))
  const movedAdded = new Set(moved.map(entry => entry.after.identity))
  return {
    differences,
    removed: removed.filter(element => !movedRemoved.has(element.identity)),
    added: added.filter(element => !movedAdded.has(element.identity)),
    moved,
  }
}

function compareElement(before, after) {
  const out = []
  if (before.identity !== after.identity) out.push({ property: 'identity', before: before.identity, after: after.identity })
  if (JSON.stringify(before.box) !== JSON.stringify(after.box)) {
    out.push({ property: 'box', before: before.box.join(','), after: after.box.join(',') })
  }
  if (before.text !== after.text) {
    out.push({ property: 'text', before: `${before.text} ${describe(before.textPreview)}`, after: `${after.text} ${describe(after.textPreview)}` })
  }
  for (const key of new Set([...Object.keys(before.attrs), ...Object.keys(after.attrs)])) {
    if (before.attrs[key] !== after.attrs[key]) {
      out.push({ property: `attrs.${key}`, before: before.attrs[key], after: after.attrs[key] })
    }
  }
  for (const key of new Set([...Object.keys(before.style), ...Object.keys(after.style)])) {
    if (before.style[key] !== after.style[key]) {
      out.push({ property: `style.${key}`, before: before.style[key], after: after.style[key] })
    }
  }
  return out.map(difference => ({ element: before.identity, ...difference }))
}

/** Collapse the flat difference list into one entry per element. */
function groupByElement(differences) {
  const groups = new Map()
  for (const difference of differences) {
    const group = groups.get(difference.element) ?? { element: difference.element, differences: [] }
    group.differences.push(difference)
    groups.set(difference.element, group)
  }
  return [...groups.values()]
}

function reportKey(key, before, after, options) {
  const beforeElements = before.elements
  const afterElements = after.elements
  const result = compareElements(beforeElements, afterElements)
  const total = result.differences.length + result.removed.length + result.added.length + result.moved.length
  if (options.summary) {
    if (total === 0) return 0
    process.stdout.write(`  ${key}: ${result.differences.length} changed, ${result.moved.length} moved, ${result.removed.length} removed, ${result.added.length} added (${beforeElements.length} -> ${afterElements.length} elements)\n`)
    return total
  }
  if (total === 0) return 0

  process.stdout.write(`\n${key}  (before ${beforeElements.length} elements, after ${afterElements.length} elements)\n`)
  if (before.skippedSubtrees !== after.skippedSubtrees) {
    process.stdout.write(`  ! excluded subtrees: ${before.skippedSubtrees} -> ${after.skippedSubtrees}\n`)
  }
  const changed = groupByElement(result.differences)
  const shown = changed.slice(0, MAX_ELEMENTS_PER_KEY)
  for (const entry of shown) {
    process.stdout.write(`  ~ ${entry.element}\n`)
    for (const difference of entry.differences) {
      process.stdout.write(`      ${difference.property}: ${describe(difference.before)} -> ${describe(difference.after)}\n`)
    }
  }
  if (changed.length > shown.length) {
    process.stdout.write(`  … ${changed.length - shown.length} more changed element(s)\n`)
  }
  for (const entry of result.moved.slice(0, MAX_ELEMENTS_PER_KEY)) {
    process.stdout.write(`  → moved ${entry.before.tag}${entry.before.classes.length === 0 ? '' : `.${entry.before.classes.join('.')}`}\n`)
    process.stdout.write(`      path: ${entry.before.path} -> ${entry.after.path}\n`)
  }
  for (const element of result.removed.slice(0, MAX_ELEMENTS_PER_KEY)) {
    process.stdout.write(`  - removed ${element.identity}\n`)
  }
  if (result.removed.length > MAX_ELEMENTS_PER_KEY) process.stdout.write(`  … ${result.removed.length - MAX_ELEMENTS_PER_KEY} more removed\n`)
  for (const element of result.added.slice(0, MAX_ELEMENTS_PER_KEY)) {
    process.stdout.write(`  + added ${element.identity}\n`)
  }
  if (result.added.length > MAX_ELEMENTS_PER_KEY) process.stdout.write(`  … ${result.added.length - MAX_ELEMENTS_PER_KEY} more added\n`)
  return total
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) { process.stdout.write(USAGE); return }
  if (options.positional.length !== 2) {
    process.stderr.write(`diff: two capture arguments are required\n\n${USAGE}`)
    process.exit(2)
  }
  const [beforeDir, afterDir] = options.positional.map(resolveCapture)
  const before = loadIndex(beforeDir)
  const after = loadIndex(afterDir)

  const problems = []
  const beforeKeys = new Set(before.entries.keys())
  const afterKeys = new Set(after.entries.keys())
  for (const key of beforeKeys) if (!afterKeys.has(key)) problems.push(`missing in after: ${key}`)
  for (const key of afterKeys) if (!beforeKeys.has(key)) problems.push(`missing in before: ${key}`)

  const filter = options.only.length > 0 ? new Set(options.only) : null
  const keys = [...beforeKeys].filter(key => afterKeys.has(key))
    .filter(key => filter === null || filter.has(key.split('@')[0]))
    .sort()

  if (filter !== null) {
    const present = new Set([...beforeKeys, ...afterKeys].map(key => key.split('@')[0]))
    for (const state of filter) if (!present.has(state)) problems.push(`state "${state}" was not captured in either directory`)
  }

  process.stdout.write(`diff: ${beforeDir}\ndiff: ${afterDir}\n`)
  if (before.index.seedGeneratedAt !== undefined && before.index.seedGeneratedAt !== after.index.seedGeneratedAt) {
    problems.push(`the two captures come from different seed runs (${before.index.seedGeneratedAt} vs ${after.index.seedGeneratedAt}); ids and card codes will differ`)
  }
  if (before.index.projectId !== undefined && before.index.projectId !== after.index.projectId) {
    problems.push('the two captures reference different project ids')
  }
  const beforeSource = before.index.source
  const afterSource = after.index.source
  // A run is "dirty" when packages/web/src changed while it was running. Only a
  // dirty run makes per-state source hashes ambiguous — comparing two different
  // *stable* revisions is the normal refactor workflow and stays fully
  // comparable.
  const dirty = index => index.source !== undefined
    && index.source.changedDuringCapture === true
  const beforeDirty = dirty(before.index)
  const afterDirty = dirty(after.index)
  if (beforeSource === undefined || afterSource === undefined) {
    process.stdout.write('diff: ! source fingerprints unavailable (capture written by an older harness); concurrent edits cannot be detected\n')
  } else if (beforeSource.hash === afterSource.hash) {
    process.stdout.write(`diff: same source in both captures (${beforeSource.hash}, ${beforeSource.files} files)\n`)
    if (beforeSource.changedDuringCapture === true || afterSource.changedDuringCapture === true) {
      process.stdout.write('diff: ! but packages/web/src changed while a capture was running; affected pairs are reported as NOT COMPARABLE\n')
    }
  } else {
    process.stdout.write(`diff: source differs between captures (${beforeSource.hash} -> ${afterSource.hash})${beforeDirty || afterDirty ? ', and at least one run was edited mid-flight' : '; pairs stay comparable'}\n`)
  }

  let totalDifferences = 0
  let identical = 0
  let incomparable = 0
  for (const key of keys) {
    const beforeEntry = before.entries.get(key)
    const afterEntry = after.entries.get(key)
    // Ambiguous only when the two entries rendered different source revisions
    // *and* something was edited while a capture was running.
    if ((beforeDirty || afterDirty)
      && beforeEntry.sourceHash !== undefined && afterEntry.sourceHash !== undefined
      && beforeEntry.sourceHash !== afterEntry.sourceHash) {
      incomparable += 1
      process.stdout.write(`diff: ~ ${key} NOT COMPARABLE: source ${beforeEntry.sourceHash} vs ${afterEntry.sourceHash}\n`)
      continue
    }
    const beforeSignature = readSignature(beforeDir, key)
    const afterSignature = readSignature(afterDir, key)
    if (beforeSignature.hash === afterSignature.hash) { identical += 1; continue }
    const count = reportKey(key, beforeSignature.parsed, afterSignature.parsed, options)
    totalDifferences += count
    if (count === 0) identical += 1
  }

  if (options.summary) process.stdout.write('\n')
  process.stdout.write(`diff: ${keys.length} state/viewport pair(s): ${identical} identical, ${keys.length - identical - incomparable} different, ${incomparable} not comparable\n`)
  for (const problem of problems) process.stdout.write(`diff: ! ${problem}\n`)
  if (totalDifferences > 0 || problems.length > 0 || incomparable > 0) {
    process.stdout.write(`diff: FAIL (${totalDifferences} difference(s), ${incomparable} incomparable pair(s), ${problems.length} structural problem(s))\n`)
    process.exit(1)
  }
  if (filter !== null && keys.length === 0) {
    process.stdout.write('diff: no state matched the --only filter\n')
    process.exit(2)
  }
  process.stdout.write('diff: OK — no differences\n')
}

main()
