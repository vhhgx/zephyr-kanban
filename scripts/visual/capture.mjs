#!/usr/bin/env node
// Capture the computed-style signature + a PNG screenshot for every state × viewport.
//
//   node scripts/visual/capture.mjs --out baseline
//   node scripts/visual/capture.mjs --out after --only card-detail --only settings
//
// Output: .visual/<label>/signature.json (index), .visual/<label>/state.json,
//         .visual/<label>/signature/<state>@<viewport>.json, .visual/<label>/<state>@<viewport>.png
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { CDP_PORT_BASE, OUT_DIR, VIEWPORTS, VIEWPORT_BY_NAME, WEB_ORIGIN, WEB_ROOT } from './config.mjs'
import { CdpClient, sleep, startChrome } from './lib/cdp.mjs'
import { readSeedManifest } from './lib/seedfile.mjs'
import { sourceFingerprint } from './lib/source.mjs'
import { COLLECT_SAMPLE, INSTALL_DETERMINISM_CSS, PRELUDE, SETTLE_PAGE, SIGNATURE_FN } from './lib/page.mjs'
import { STATES, stateByName } from './states.mjs'

const STABLE_SAMPLES = 4
const SAMPLE_INTERVAL_MS = 400
const MAX_SETTLE_MS = 30_000
const POST_READY_DELAY_MS = 1_500

function parseArgs(argv) {
  const options = { out: null, only: [], viewports: [], keep: false, headed: false, cdpPort: null }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--out') options.out = argv[++index]
    else if (arg === '--only') options.only.push(argv[++index])
    else if (arg === '--viewport') options.viewports.push(argv[++index])
    else if (arg === '--keep') options.keep = true
    else if (arg === '--headed') options.headed = true
    else if (arg === '--cdp-port') options.cdpPort = Number(argv[++index])
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return options
}

const USAGE = `Usage: node scripts/visual/capture.mjs --out <label> [options]

  --out <label>        required; writes to .visual/<label>
  --only <state>       capture only this state (repeatable)
  --viewport <name>    desktop | tablet | mobile (repeatable)
  --cdp-port <port>    fixed Chrome DevTools port
  --headed             run Chrome with a visible window
  --keep               keep previously captured files in the output directory
`

/** Minimal CDP session wrapper: one page in its own browser context. */
class PageSession {
  constructor(cdp, sessionId, targetId, contextId) {
    this.cdp = cdp
    this.sessionId = sessionId
    this.targetId = targetId
    this.contextId = contextId
  }

  send(method, params = {}) {
    return this.cdp.send(method, params, this.sessionId)
  }

  async evaluate(expression, { awaitPromise = true } = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      timeout: 60_000,
    })
    if (result.exceptionDetails !== undefined) {
      const detail = result.exceptionDetails
      const message = detail.exception?.description ?? detail.text ?? 'evaluation failed'
      throw new Error(message)
    }
    return result.result?.value
  }

  async waitFor(expression, label, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs
    let last = null
    for (;;) {
      try {
        const value = await this.evaluate(`(() => { try { return Boolean(${expression}) } catch (error) { return false } })()`)
        if (value === true) return true
        last = value
      } catch (cause) {
        last = cause.message
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label} (last: ${String(last)})`)
      await sleep(80)
    }
  }
}

async function openSession(cdp, viewport, { headed }) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: false })
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  const session = new PageSession(cdp, sessionId, targetId, browserContextId)
  await session.send('Page.enable')
  await session.send('Runtime.enable')
  await session.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: viewport.width,
    screenHeight: viewport.height,
    positionX: 0,
    positionY: 0,
  })
  await session.send('Emulation.setEmulatedMedia', {
    media: 'screen',
    features: [
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-color-scheme', value: 'light' },
    ],
  })
  await session.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' })
  await session.send('Emulation.setLocaleOverride', { locale: 'zh-CN' }).catch(() => { /* older Chrome */ })
  await session.send('Emulation.setScrollbarsHidden', { hidden: true }).catch(() => { /* older Chrome */ })
  if (headed) await session.send('Emulation.setVisibleSize', { width: viewport.width, height: viewport.height }).catch(() => {})
  return session
}

async function closeSession(cdp, session) {
  try { await cdp.send('Target.closeTarget', { targetId: session.targetId }) } catch { /* already gone */ }
  try { await cdp.send('Target.disposeBrowserContext', { browserContextId: session.contextId }) } catch { /* already gone */ }
}

/**
 * Collect the signature until it stops changing: the board store re-fetches
 * every 2s, so a single sample proves nothing. Requires STABLE_SAMPLES identical
 * samples (each at least SAMPLE_INTERVAL_MS apart) plus a stable resource count.
 */
async function collectStableSignature(session) {
  const deadline = Date.now() + MAX_SETTLE_MS
  let previous = null
  let current = null
  let stable = 0
  while (Date.now() < deadline) {
    const sample = await session.evaluate(COLLECT_SAMPLE)
    const quiet = sample.mutations === 0 && sample.pending === 0
    if (current !== null && current.sig === sample.sig && quiet) {
      stable += 1
      if (stable >= STABLE_SAMPLES) return { raw: sample.sig, samples: stable }
    } else {
      stable = 0
    }
    previous = current
    current = { sig: sample.sig, parsed: JSON.parse(sample.sig) }
    await sleep(SAMPLE_INTERVAL_MS)
  }
  throw new Error(
    `signature never stabilized after ${MAX_SETTLE_MS}ms (last length ${current?.sig.length ?? 0})\n` +
    describeInstability(previous?.parsed, current?.parsed),
  )
}

/** Diagnostic: which elements/properties changed between the last two samples. */
function describeInstability(before, after) {
  if (before === null || after === null) return '  (only one sample collected)'
  const lines = []
  if (JSON.stringify(before.viewport) !== JSON.stringify(after.viewport)) {
    lines.push(`  viewport ${JSON.stringify(before.viewport)} -> ${JSON.stringify(after.viewport)}`)
  }
  if (before.devicePixelRatio !== after.devicePixelRatio) {
    lines.push(`  devicePixelRatio ${before.devicePixelRatio} -> ${after.devicePixelRatio}`)
  }
  if (before.skipped !== after.skipped) lines.push(`  skipped ${before.skipped} -> ${after.skipped}`)
  if (before.elements.length !== after.elements.length) {
    lines.push(`  element count ${before.elements.length} -> ${after.elements.length}`)
  } else if (before.elements.some((element, index) => element.identity !== after.elements[index].identity)) {
    const index = before.elements.findIndex((element, position) => element.identity !== after.elements[position].identity)
    lines.push(`  element order changed at index ${index}: ${before.elements[index].identity} -> ${after.elements[index].identity}`)
  }
  if (lines.length === 0) {
    const beforeElements = JSON.stringify(before.elements)
    const afterElements = JSON.stringify(after.elements)
    if (beforeElements === afterElements) {
      lines.push('  element arrays are identical; the difference is outside the elements array')
    } else {
      const limit = Math.min(beforeElements.length, afterElements.length)
      let offset = 0
      while (offset < limit && beforeElements[offset] === afterElements[offset]) offset += 1
      lines.push(`  element JSON differs at offset ${offset} (${beforeElements.length} -> ${afterElements.length} bytes)`)
      lines.push(`    before: ${JSON.stringify(beforeElements.slice(Math.max(0, offset - 120), offset + 120))}`)
      lines.push(`    after : ${JSON.stringify(afterElements.slice(Math.max(0, offset - 120), offset + 120))}`)
    }
  }
  const afterByKey = new Map(after.elements.map(element => [element.identity, element]))
  for (const element of before.elements) {
    const counterpart = afterByKey.get(element.identity)
    if (counterpart === undefined) { lines.push(`  - ${element.identity} disappeared`); continue }
    if (JSON.stringify(element.box) !== JSON.stringify(counterpart.box)) {
      lines.push(`  ~ ${element.identity} box ${element.box.join(',')} -> ${counterpart.box.join(',')}`)
    }
    if (element.text !== counterpart.text) {
      lines.push(`  ~ ${element.identity} text ${JSON.stringify(element.textPreview)} -> ${JSON.stringify(counterpart.textPreview)}`)
    }
    for (const key of new Set([...Object.keys(element.style), ...Object.keys(counterpart.style)])) {
      if (element.style[key] !== counterpart.style[key]) {
        lines.push(`  ~ ${element.identity} style.${key}: ${element.style[key]} -> ${counterpart.style[key]}`)
      }
    }
    for (const key of new Set([...Object.keys(element.attrs), ...Object.keys(counterpart.attrs)])) {
      if (element.attrs[key] !== counterpart.attrs[key]) {
        lines.push(`  ~ ${element.identity} attrs.${key}: ${element.attrs[key]} -> ${counterpart.attrs[key]}`)
      }
    }
    if (lines.length > 25) break
  }
  const beforeKeys = new Set(before.elements.map(element => element.identity))
  for (const element of after.elements) {
    if (!beforeKeys.has(element.identity)) {
      lines.push(`  + ${element.identity} appeared`)
      if (lines.length > 25) break
    }
  }
  return lines.length === 0 ? '  (no element-level difference found)' : `unstable elements:\n${lines.slice(0, 25).join('\n')}`
}

async function captureOne({ cdp, state, viewport, seed, options, outputDir }) {
  const session = await openSession(cdp, viewport, options)
  const started = Date.now()
  // Which revision of packages/web/src this single state actually rendered.
  const sourceHash = sourceFingerprint().hash
  try {
    const url = `${WEB_ORIGIN}/${state.url === undefined ? '' : state.url(seed)}`
    await session.send('Page.navigate', { url })
    await session.waitFor(
      `location.href.startsWith(${JSON.stringify(WEB_ORIGIN)}) && document.readyState === 'complete' && document.querySelector('.app-shell') !== null`,
      'app shell',
      30_000,
    )
    await session.evaluate(PRELUDE)
    await session.evaluate(SIGNATURE_FN)

    let note = ''
    if (state.run !== undefined) {
      const script = `(async () => { const v = window.__visual; const ctx = { v, ids: ${JSON.stringify(seed.cards)}, seed: ${JSON.stringify({ projectId: seed.projectId, projectName: seed.projectName })} }; return (${state.run.toString()})(ctx) })()`
      note = String((await session.evaluate(script)) ?? '')
    }
    if (state.ready !== undefined) await session.waitFor(`document.querySelector(${JSON.stringify(state.ready)}) !== null`, state.ready)
    await session.evaluate(INSTALL_DETERMINISM_CSS)
    await session.evaluate(SETTLE_PAGE)
    // Late async work (Ark UI live regions, dialogs fetching their body) lands
    // after the first paint; give it a fixed window before sampling starts.
    await sleep(POST_READY_DELAY_MS)
    if (state.exclude !== undefined && state.exclude.length > 0) {
      await session.evaluate(`window.__visual.markExcluded(${JSON.stringify(state.exclude)})`)
    }
    const { raw, samples } = await collectStableSignature(session)

    const screenshot = await session.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    const pngPath = join(outputDir, `${state.name}@${viewport.name}.png`)
    writeFileSync(pngPath, Buffer.from(screenshot.data, 'base64'))

    if (state.teardown !== undefined) {
      const script = `(async () => { const v = window.__visual; return (${state.teardown.toString()})({ v }) })()`
      try { await session.evaluate(script) } catch (cause) {
        process.stderr.write(`  ! teardown for ${state.name} failed: ${cause.message}\n`)
      }
    }

    const parsed = JSON.parse(raw)
    const signaturePath = join(outputDir, 'signature', `${state.name}@${viewport.name}.json`)
    writeFileSync(signaturePath, `${JSON.stringify(parsed)}\n`)

    const entry = {
      state: state.name,
      viewport: viewport.name,
      width: viewport.width,
      height: viewport.height,
      url,
      elements: parsed.elements.length,
      skippedSubtrees: parsed.skipped,
      stableSamples: samples,
      signatureHash: createHash('sha256').update(raw).digest('hex').slice(0, 16),
      sourceHash,
      png: `${state.name}@${viewport.name}.png`,
      note,
      setupMs: Date.now() - started,
    }
    process.stdout.write(`  ${state.name}@${viewport.name}: ${entry.elements} elements, sig ${entry.signatureHash}${note === '' ? '' : ` (${note})`}\n`)
    return entry
  } finally {
    await closeSession(cdp, session)
  }
}

async function pickCdpPort(preferred) {
  if (preferred !== null && preferred !== undefined) return preferred
  for (let port = CDP_PORT_BASE; port < CDP_PORT_BASE + 40; port += 1) {
    try {
      await fetch(`http://127.0.0.1:${port}/json/version`)
    } catch {
      return port
    }
  }
  throw new Error(`no free CDP port in ${CDP_PORT_BASE}..${CDP_PORT_BASE + 40}`)
}

/**
 * Fail fast (seconds instead of 30s per state) when the visual vite server is
 * down or cannot transform the entry module — e.g. a broken snapshot, a syntax
 * error landing mid-edit, or a missing tsconfig in a frozen source copy.
 */
async function preflight() {
  let index
  try {
    index = await fetch(`${WEB_ORIGIN}/`)
  } catch (cause) {
    throw new Error(`visual vite server is not reachable at ${WEB_ORIGIN} (${cause.message}).\n` +
      `Start it with: pnpm exec vite --config scripts/visual/vite.visual.config.ts`)
  }
  if (!index.ok) throw new Error(`${WEB_ORIGIN}/ responded with HTTP ${index.status}`)
  const entry = await fetch(`${WEB_ORIGIN}/src/main.ts`)
  if (!entry.ok) {
    const body = await entry.text()
    const message = /"message":"([^"]+)"/.exec(body)?.[1] ?? body.slice(0, 400)
    throw new Error(`${WEB_ORIGIN}/src/main.ts failed to transform (HTTP ${entry.status}): ${message.replace(/\\n/g, ' ')}`)
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) { process.stdout.write(USAGE); return }
  if (options.out === null) {
    process.stderr.write(`capture: --out <label> is required\n\n${USAGE}`)
    process.exit(2)
  }
  await preflight()
  const seed = readSeedManifest()
  const states = options.only.length > 0 ? options.only.map(stateByName) : STATES
  const viewports = options.viewports.length > 0
    ? options.viewports.map(name => {
      const viewport = VIEWPORT_BY_NAME[name]
      if (viewport === undefined) throw new Error(`Unknown viewport "${name}"`)
      return viewport
    })
    : VIEWPORTS

  const outputDir = join(OUT_DIR, options.out)
  if (!options.keep) rmSync(outputDir, { recursive: true, force: true })
  mkdirSync(join(outputDir, 'signature'), { recursive: true })
  const entries = []
  let failures = 0
  // Recorded per capture so diff.mjs can prove both runs saw the same source.
  const sourceBefore = sourceFingerprint()

  const port = await pickCdpPort(options.cdpPort)
  const chrome = await startChrome({ port, headless: !options.headed })
  const cdp = await CdpClient.connect(chrome.browserWsUrl)
  // Ctrl-C must not leave a headless Chrome (and its /tmp profile) behind.
  const shutdown = async () => {
    cdp.close()
    await chrome.close()
    process.exit(130)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  process.stdout.write(`capture: ${states.length} state(s) × ${viewports.length} viewport(s) -> ${outputDir}\n`)
  process.stdout.write(`capture: serving ${WEB_ORIGIN} from ${WEB_ROOT} (source ${sourceBefore.hash})\n`)
  try {
    for (const state of states) {
      for (const viewport of viewports) {
        try {
          entries.push(await captureOne({ cdp, state, viewport, seed, options, outputDir }))
        } catch (cause) {
          failures += 1
          process.stderr.write(`  ✗ ${state.name}@${viewport.name} FAILED: ${cause.message}\n`)
        }
      }
    }
  } finally {
    process.off('SIGINT', shutdown)
    process.off('SIGTERM', shutdown)
    cdp.close()
    await chrome.close()
  }
  const sourceAfter = sourceFingerprint()
  if (sourceAfter.hash !== sourceBefore.hash) {
    process.stderr.write(`capture: ! packages/web/src changed during this capture (${sourceBefore.hash} -> ${sourceAfter.hash}); the result is not a single snapshot of the source\n`)
  }

  if (failures > 0) {
    process.stderr.write(`capture: ${failures} state/viewport combination(s) failed; no index written\n`)
    process.exit(1)
  }

  const index = {
    label: options.out,
    generatedAt: new Date().toISOString(),
    seedGeneratedAt: seed.generatedAt,
    projectId: seed.projectId,
    apiOrigin: seed.apiOrigin,
    webOrigin: WEB_ORIGIN,
    webRoot: WEB_ROOT,
    source: {
      ...sourceBefore,
      after: sourceAfter.hash,
      changedDuringCapture: sourceAfter.hash !== sourceBefore.hash,
    },
    viewports: viewports.map(viewport => ({ name: viewport.name, width: viewport.width, height: viewport.height })),
    states: states.map(state => ({ name: state.name, title: state.title })),
    entries,
  }
  writeFileSync(join(outputDir, 'signature.json'), `${JSON.stringify(index, null, 2)}\n`)
  writeFileSync(join(outputDir, 'state.json'), `${JSON.stringify({
    label: options.out,
    generatedAt: index.generatedAt,
    source: index.source,
    seed: {
      generatedAt: seed.generatedAt,
      projectId: seed.projectId,
      projectName: seed.projectName,
      repoPath: seed.repoPath,
      memoCreatedAt: seed.memoCreatedAt,
      revision: seed.revision,
    },
    viewports: index.viewports,
    states: states.map(state => ({ name: state.name, title: state.title, ready: state.ready ?? null, url: state.url === undefined ? '(default)' : '(deep link)' })),
    captures: entries.map(entry => ({
      key: `${entry.state}@${entry.viewport}`,
      elements: entry.elements,
      skippedSubtrees: entry.skippedSubtrees,
      signatureHash: entry.signatureHash,
      sourceHash: entry.sourceHash,
      png: entry.png,
      file: `signature/${entry.state}@${entry.viewport}.json`,
    })),
  }, null, 2)}\n`)

  process.stdout.write(`capture: wrote ${entries.length} signature(s) + screenshot(s) to ${outputDir}\n`)
}

main().catch(error => {
  process.stderr.write(`capture: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(1)
})
