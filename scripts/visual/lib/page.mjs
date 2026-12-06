// In-page helpers + the computed-style signature collector.
//
// PRELUDE installs `window.__visual`; every state script runs inside the page
// and uses those helpers. SIGNATURE_EXPR returns the serialized signature.

export const PRELUDE = String.raw`(() => {
  if (window.__visual !== undefined) return true
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const qa = sel => Array.from(document.querySelectorAll(sel))
  const q = sel => {
    const el = document.querySelector(sel)
    if (el === null) throw new Error('visual: element not found: ' + sel)
    return el
  }
  const byText = (sel, text) => {
    const el = qa(sel).find(node => (node.textContent || '').includes(text))
    if (el === undefined) throw new Error('visual: no ' + sel + ' containing ' + JSON.stringify(text))
    return el
  }
  const click = sel => { q(sel).click(); return true }
  const clickText = (sel, text) => { byText(sel, text).click(); return true }
  const ctxmenu = (el, x, y) => {
    const rect = el.getBoundingClientRect()
    const cx = x === undefined ? Math.round(rect.left + Math.min(rect.width - 4, 24)) : x
    const cy = y === undefined ? Math.round(rect.top + Math.min(Math.max(rect.height - 4, 4), 24)) : y
    el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, view: window, button: 2, buttons: 2, clientX: cx, clientY: cy,
    }))
    return { x: cx, y: cy }
  }
  const ctxmenuSel = (sel, x, y) => ctxmenu(q(sel), x, y)
  const until = async (predicate, label, timeout = 12000) => {
    const deadline = Date.now() + timeout
    let lastError = null
    for (;;) {
      try {
        const value = await predicate()
        if (value) return value
        lastError = null
      } catch (cause) { lastError = cause }
      if (Date.now() > deadline) {
        throw new Error('visual: timed out waiting for ' + label + (lastError === null ? '' : ' (' + lastError.message + ')'))
      }
      await sleep(50)
    }
  }
  const untilSelector = (sel, timeout) => until(() => document.querySelector(sel) !== null, sel, timeout)
  const untilText = (sel, text, timeout) => until(() => qa(sel).some(node => (node.textContent || '').includes(text)), sel + ' ~ ' + text, timeout)
  const markExcluded = selectors => {
    let count = 0
    for (const sel of selectors) {
      for (const el of qa(sel)) { el.setAttribute('data-visual-skip', '1'); count += 1 }
    }
    return count
  }
  // Quietness probes: DOM mutations (did Vue patch anything?) and in-flight
  // fetches (is anything still loading?). The board's 2s poll re-fetches with
  // identical data and therefore produces zero mutations, which makes
  // "no mutations for N samples" the right settle signal — a growing resource
  // count would never settle by design.
  let mutations = 0
  const observer = new MutationObserver(records => { mutations += records.length })
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  const originalFetch = window.fetch
  let pending = 0
  window.fetch = function (...args) {
    pending += 1
    return originalFetch.apply(this, args).finally(() => { pending -= 1 })
  }
  const takeQuiet = () => {
    const result = { mutations: mutations, pending: pending }
    mutations = 0
    return result
  }
  window.__visual = { sleep, q, qa, byText, click, clickText, ctxmenu, ctxmenuSel, until, untilSelector, untilText, markExcluded, takeQuiet }
  return true
})()`

/** Determinism CSS: kill animations/transitions/caret and scroll behaviour. */
export const DETERMINISM_CSS = `
*, *::before, *::after {
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  animation-iteration-count: 1 !important;
  animation-play-state: paused !important;
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  caret-color: transparent !important;
  scroll-behavior: auto !important;
}
html, body { scroll-behavior: auto !important; }
::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
`

export const INSTALL_DETERMINISM_CSS = `(() => {
  const id = 'visual-determinism-style'
  let style = document.getElementById(id)
  if (style === null) {
    style = document.createElement('style')
    style.id = id
    document.head.appendChild(style)
  }
  style.textContent = ${JSON.stringify(DETERMINISM_CSS)}
  return true
})()`

/** Wait for fonts + two animation frames so layout is final. */
export const SETTLE_PAGE = `(async () => {
  if (document.fonts !== undefined && document.fonts.ready !== undefined) await document.fonts.ready
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return true
})()`

/**
 * Subtrees excluded from every signature.
 *
 * `#__live-region__` is Ark UI's screen-reader announcement node: a 1×1px
 * absolutely positioned span that is filled *asynchronously* (e.g. the
 * DatePicker announces the selected date ~2s after mount). It is invisible, has
 * no layout influence and its content arrives on an unpredictable schedule, so
 * it can never be part of a deterministic baseline. It is the only exclusion.
 */
export const EXCLUDED_SELECTORS = ['#__live-region__']

const SKIP_TAGS = new Set(['HEAD', 'SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'BASE'])

const STYLE_PROPERTIES = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'width', 'height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'border-radius',
  'background-color', 'background-image',
  'color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing',
  'text-align', 'text-transform', 'text-decoration', 'text-decoration-line', 'text-decoration-color',
  'opacity', 'transform', 'overflow', 'overflow-x', 'overflow-y',
  'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap',
  'grid-template-columns', 'box-shadow', 'visibility', 'white-space', 'text-overflow',
]

const COMPARED_ATTRIBUTES = [
  'id', 'role', 'aria-label', 'aria-expanded', 'aria-haspopup', 'aria-disabled', 'aria-checked',
  'aria-selected', 'aria-hidden', 'title', 'type', 'placeholder', 'href', 'disabled',
  'data-state', 'data-type', 'data-priority', 'data-column', 'data-project-status', 'data-mode',
]

/** Serialized page function: returns an array of element records. */
export const SIGNATURE_FN = `window.__visual.signature = () => {
  const SKIP_TAGS = new Set(${JSON.stringify([...SKIP_TAGS])})
  const EXCLUDED = ${JSON.stringify(EXCLUDED_SELECTORS)}
  const PROPS = ${JSON.stringify(STYLE_PROPERTIES)}
  const ATTRS = ${JSON.stringify(COMPARED_ATTRIBUTES)}

  const round = value => value.replace(/-?\\d+\\.\\d+/g, match => {
    const rounded = Math.round(Number(match) * 1000) / 1000
    return rounded === 0 ? '0' : String(rounded)
  })

  const hash = text => {
    let a = 0x811c9dc5
    let b = 0xc2b2ae35
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      a = Math.imul(a ^ code, 16777619) >>> 0
      b = Math.imul(b ^ code, 2246822519) >>> 0
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0') + ':' + text.length
  }

  const ownText = element => {
    let text = ''
    for (const node of element.childNodes) {
      if (node.nodeType === 3) text += node.nodeValue
    }
    return text.replace(/\\s+/g, ' ').trim()
  }

  const records = []
  let skipped = 0

  const walk = (element, path) => {
    if (element.hasAttribute('data-visual-skip')) { skipped += 1; return }
    if (element.nodeType !== 1 || SKIP_TAGS.has(element.tagName)) return
    if (EXCLUDED.some(selector => element.matches(selector))) { skipped += 1; return }
    const siblings = element.parentElement === null
      ? [element]
      : Array.from(element.parentElement.children).filter(node => node.tagName === element.tagName)
    const index = siblings.indexOf(element) + 1
    const own = element.tagName.toLowerCase() + '[' + index + ']'
    const here = path === '' ? own : path + '>' + own

    const classes = Array.from(element.classList).filter(name => name !== '').sort()
    const attributes = {}
    for (const name of ATTRS) {
      const value = element.getAttribute(name)
      if (value !== null && value !== '') attributes[name] = value.slice(0, 200)
    }
    const style = {}
    const computed = window.getComputedStyle(element)
    for (const property of PROPS) {
      const value = computed.getPropertyValue(property)
      style[property] = round(String(value).trim())
    }
    const rect = element.getBoundingClientRect()
    const text = ownText(element)
    records.push({
      identity: element.tagName.toLowerCase() + (classes.length === 0 ? '' : '.' + classes.join('.')) + '#' + here,
      path: here,
      tag: element.tagName.toLowerCase(),
      classes,
      box: [round(String(rect.x)), round(String(rect.y)), round(String(rect.width)), round(String(rect.height))].map(Number),
      text: hash(text),
      textPreview: text.slice(0, 120),
      attrs: attributes,
      style,
    })

    for (const child of element.children) walk(child, here)
  }

  walk(document.documentElement, '')
  return { elements: records, skipped: skipped, viewport: [window.innerWidth, window.innerHeight], devicePixelRatio: window.devicePixelRatio }
}`

/**
 * One sample = the full signature plus the quietness probes. Returned as an
 * object so the mutation/pending counters stay outside the signature string.
 */
export const COLLECT_SAMPLE = `(() => {
  const sig = JSON.stringify(window.__visual.signature())
  const quiet = window.__visual.takeQuiet()
  return { sig: sig, mutations: quiet.mutations, pending: quiet.pending }
})()`
