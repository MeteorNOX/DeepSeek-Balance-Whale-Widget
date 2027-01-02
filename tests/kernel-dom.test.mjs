// 内核可运行性测试：Node vm + 最小 DOM/浏览器桩，真实加载 assets/whale-widget.js，
// 验证 mount 幂等 / container 内 layer 挂载 / unmount 清理 / 二次 mount 重建 / 等待 composer 阶段不初始化。
// 说明：这是「最小桩」，不模拟布局与真实浏览器事件循环；定时器/rAF 只登记不执行（避免异步死循环），
// 足以验证生命周期契约（资源登记与释放）。真实页面 E2E 未覆盖（见 refactor-notes/verification.md）。
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { test, run, ASSETS } from './harness.mjs'

const KERNEL_FILE = path.join(ASSETS, 'whale-widget.js')
const KERNEL_SRC = fs.readFileSync(KERNEL_FILE, 'utf8')
const BASE = 'http://127.0.0.1:14648/dsh-whale/'
const DOC_BASE = 'http://127.0.0.1:14648/'

function createEnv(opts = {}) {
  const routeOverrides = opts.routes || {}
  const sizeMode = opts.sizeMode || 'ok'
  const state = {
    fetchCalls: [],
    winListeners: new Map(), // type -> [fn]
    docListeners: new Map(),
    timers: new Map(),
    intervals: new Map(),
    rafs: new Map(),
    nextId: 1,
  observers: [],
  audio: [],
  audioStarts: [],
  logs: [],
    errors: [],
  }

  const rect = () => ({ left: 0, top: 0, right: 120, bottom: 120, width: 120, height: 120, x: 0, y: 0, toJSON() { return {} } })

  function makeCtx2d() {
    const noop = () => {}
    return {
      canvas: null,
      fillStyle: '', strokeStyle: '', lineWidth: 1, font: '12px sans-serif', globalAlpha: 1,
      textAlign: 'left', textBaseline: 'alphabetic', imageSmoothingEnabled: true,
      save: noop, restore: noop, scale: noop, translate: noop, rotate: noop, clearRect: noop,
      fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
      arc: noop, fill: noop, stroke: noop, clip: noop, drawImage: noop, fillText: noop, strokeText: noop,
      measureText: (t) => ({ width: String(t || '').length * 6 }),
      getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
      putImageData: noop, createImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      setLineDash: noop,
    }
  }

  function addListener(map, type, fn) {
    if (typeof fn !== 'function') return
    if (!map.has(type)) map.set(type, [])
    const arr = map.get(type)
    if (arr.indexOf(fn) < 0) arr.push(fn)
  }
  function removeListener(map, type, fn) {
    const arr = map.get(type)
    if (!arr) return
    const i = arr.indexOf(fn)
    if (i >= 0) arr.splice(i, 1)
  }
  function listenerCount(map) {
    let n = 0
    for (const arr of map.values()) n += arr.length
    return n
  }

  function makeEl(tagName) {
    const listeners = new Map()
    const attrs = new Map()
    const classes = new Set()
    const children = []
    const el = {
      nodeType: 1,
      tagName: String(tagName || 'div').toUpperCase(),
      nodeName: String(tagName || 'div').toUpperCase(),
      ownerDocument: null,
      parentNode: null,
      childNodes: children,
      options: tagName === 'select' ? children : undefined,
      _attrs: attrs,
      _listeners: listeners,
      _html: '',
      _text: '',
      value: '', checked: false, disabled: false, hidden: false, readOnly: false,
      width: 120, height: 120, naturalWidth: 0, naturalHeight: 0,
      offsetWidth: 120, offsetHeight: 120, clientWidth: 120, clientHeight: 120,
      scrollWidth: 120, scrollHeight: 120, scrollTop: 0, scrollLeft: 0,
      currentTime: 0, duration: 0, volume: 1, loop: false, paused: true,
      src: '', href: '', title: '', alt: '', type: '', name: '', placeholder: '', tabIndex: 0,
      get children() { return children.filter((n) => n.nodeType === 1) },
      get childElementCount() { return children.filter((n) => n.nodeType === 1).length },
      get firstChild() { return children[0] || null },
      get lastChild() { return children[children.length - 1] || null },
      get firstElementChild() { return children.filter((n) => n.nodeType === 1)[0] || null },
      get lastElementChild() { return children.filter((n) => n.nodeType === 1).slice(-1)[0] || null },
      get parentElement() { return el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null },
      get nextSibling() {
        if (!el.parentNode) return null
        const s = el.parentNode.childNodes || []
        return s[s.indexOf(el) + 1] || null
      },
      get previousSibling() {
        if (!el.parentNode) return null
        const s = el.parentNode.childNodes || []
        return s[s.indexOf(el) - 1] || null
      },
    }
    Object.defineProperty(el, 'className', {
      get() { return [...classes].join(' ') },
      set(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)) },
      enumerable: true, configurable: true,
    })
    Object.defineProperty(el, 'id', {
      get() { return attrs.get('id') || '' },
      set(v) { attrs.set('id', String(v)) },
      enumerable: true, configurable: true,
    })
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._html },
      set(v) { el._html = String(v == null ? '' : v); if (el._html === '') children.length = 0 },
      enumerable: true, configurable: true,
    })
    Object.defineProperty(el, 'outerHTML', {
      get() { return el._html || '<' + el.tagName.toLowerCase() + '></' + el.tagName.toLowerCase() + '>' },
      set() {},
      enumerable: true, configurable: true,
    })
    Object.defineProperty(el, 'textContent', {
      get() { return el._text },
      set(v) { el._text = String(v == null ? '' : v); children.length = 0 },
      enumerable: true, configurable: true,
    })
    Object.defineProperty(el, 'innerText', {
      get() { return el._text },
      set(v) { el._text = String(v == null ? '' : v) },
      enumerable: true, configurable: true,
    })
    el.classList = {
      add(...cs) { cs.forEach((c) => classes.add(c)) },
      remove(...cs) { cs.forEach((c) => classes.delete(c)) },
      toggle(c, force) {
        const on = force === undefined ? !classes.has(c) : !!force
        if (on) classes.add(c); else classes.delete(c)
        return on
      },
      contains(c) { return classes.has(c) },
      replace(a, b) { if (classes.has(a)) { classes.delete(a); classes.add(b) } },
      item(i) { return [...classes][i] || null },
      get length() { return classes.size },
      toString() { return [...classes].join(' ') },
    }
    el.style = {
      cssText: '',
      setProperty(name, value) { this[String(name).replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = value },
      removeProperty(name) { const k = String(name).replace(/-([a-z])/g, (m, c) => c.toUpperCase()); const old = this[k]; delete this[k]; return old || '' },
      getPropertyValue(name) { return this[String(name).replace(/-([a-z])/g, (m, c) => c.toUpperCase())] || '' },
    }
    el.dataset = {}
    el.getAttribute = (n) => (attrs.has(n) ? attrs.get(n) : null)
    el.setAttribute = (n, v) => { attrs.set(n, String(v)) }
    el.removeAttribute = (n) => { attrs.delete(n) }
    el.hasAttribute = (n) => attrs.has(n)
    el.getAttributeNames = () => [...attrs.keys()]
    el.appendChild = (node) => {
      if (!node) return node
      if (node.parentNode && node.parentNode.removeChild) { try { node.parentNode.removeChild(node) } catch { /* ignore */ } }
      node.parentNode = el
      children.push(node)
      return node
    }
    el.insertBefore = (node, ref) => {
      if (!node) return node
      if (node.parentNode && node.parentNode.removeChild) { try { node.parentNode.removeChild(node) } catch { /* ignore */ } }
      node.parentNode = el
      const i = ref ? children.indexOf(ref) : -1
      if (i >= 0) children.splice(i, 0, node); else children.push(node)
      return node
    }
    el.removeChild = (node) => {
      const i = children.indexOf(node)
      if (i >= 0) { children.splice(i, 1); node.parentNode = null }
      return node
    }
    el.replaceChild = (newNode, oldNode) => {
      const i = children.indexOf(oldNode)
      if (i >= 0) { children[i] = newNode; newNode.parentNode = el; oldNode.parentNode = null }
      return oldNode
    }
    el.remove = () => { if (el.parentNode && el.parentNode.removeChild) el.parentNode.removeChild(el) }
    el.append = (...nodes) => { nodes.forEach((n) => el.appendChild(typeof n === 'string' ? { nodeType: 3, textContent: n, parentNode: null } : n)) }
    el.prepend = (...nodes) => { nodes.slice().reverse().forEach((n) => el.insertBefore(n, children[0] || null)) }
    el.contains = (node) => {
      let p = node
      while (p) { if (p === el) return true; p = p.parentNode }
      return false
    }
    el.addEventListener = (type, fn) => addListener(listeners, type, fn)
    el.removeEventListener = (type, fn) => removeListener(listeners, type, fn)
    el.dispatchEvent = (ev) => {
      const type = ev && ev.type
      const arr = (listeners.get(type) || []).slice()
      for (const fn of arr) { try { fn.call(el, ev) } catch { /* ignore */ } }
      return true
    }
    el.matches = (sel) => matchesSelector(el, sel)
    el.closest = (sel) => {
      let p = el
      while (p) { if (p.nodeType === 1 && p.matches(sel)) return p; p = p.parentNode }
      return null
    }
    el.querySelector = (sel) => findOne(el, sel)
    el.querySelectorAll = (sel) => findAll(el, sel)
    el.getBoundingClientRect = rect
    el.getClientRects = () => [rect()]
    el.focus = () => {}
    el.blur = () => {}
    el.click = () => { el.dispatchEvent({ type: 'click', target: el, preventDefault() {}, stopPropagation() {} }) }
    el.select = () => {}
    el.setSelectionRange = () => {}
    el.scrollIntoView = () => {}
    el.scrollTo = () => {}
    el.scrollBy = () => {}
    el.play = () => { el.paused = false; return Promise.resolve() }
    el.pause = () => { el.paused = true }
    el.load = () => {}
    el.canPlayType = () => ''
    el.animate = () => ({ cancel() {}, finish() {}, onfinish: null })
    el.cloneNode = () => makeEl(el.tagName.toLowerCase())
    el.getContext = () => { if (!el._ctx2d) el._ctx2d = makeCtx2d(); return el._ctx2d }
    el.toDataURL = () => 'data:image/png;base64,AA=='
    el.toBlob = (cb) => { if (typeof cb === 'function') cb(null) }
    el.insertAdjacentHTML = () => {}
    el.setPointerCapture = () => {}
    el.releasePointerCapture = () => {}
    return el
  }

  function matchesSelector(el, sel) {
    if (!el || el.nodeType !== 1) return false
    sel = String(sel || '').trim()
    if (!sel) return false
    if (sel.includes(',')) return sel.split(',').some(part => matchesSelector(el,part))
    if (sel === '*') return true
    // 后代选择器：自右向左逐段匹配
    const parts = sel.split(/\s+/)
    if (parts.length > 1) {
      const last = parts[parts.length - 1]
      if (!matchesSimple(el, last)) return false
      let p = el.parentNode
      for (let i = parts.length - 2; i >= 0; i--) {
        while (p && p.nodeType === 1 && !matchesSimple(p, parts[i])) p = p.parentNode
        if (!p || p.nodeType !== 1) return false
        if (i > 0) p = p.parentNode
      }
      return true
    }
    return matchesSimple(el, sel)
  }
  function matchesSimple(el, part) {
    part = part.trim()
    if (!part || part === '*') return true
    // 只支持 tag/.class/#id/[attr] 的简单组合；带伪类/组合器的交给调用点兜底 false
    let rest = part
    const tagM = /^([A-Za-z][\w-]*)/.exec(rest)
    if (tagM) {
      if (el.tagName !== tagM[1].toUpperCase()) return false
      rest = rest.slice(tagM[0].length)
    }
    while (rest) {
      let m
      if (rest[0] === '#') {
        m = /^#([\w-]+)/.exec(rest)
        if (!m || el.id !== m[1]) return false
        rest = rest.slice(m[0].length)
      } else if (rest[0] === '.') {
        m = /^\.([\w-]+)/.exec(rest)
        if (!m || !el.classList.contains(m[1])) return false
        rest = rest.slice(m[0].length)
      } else if (rest[0] === '[') {
        m = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest)
        if (!m) return false
        if (!el.hasAttribute(m[1])) return false
        const want = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4])
        if (want !== undefined && el.getAttribute(m[1]) !== want) return false
        rest = rest.slice(m[0].length)
      } else {
        return false
      }
    }
    return true
  }
  function findAll(rootEl, sel) {
    const out = []
    const walk = (n) => {
      for (const c of n.childNodes || []) {
        if (c.nodeType !== 1) continue
        if (matchesSelector(c, sel)) out.push(c)
        walk(c)
      }
    }
    // 支持逗号分隔
    for (const one of String(sel).split(',')) {
      const s = one.trim()
      if (!s) continue
      const tmp = []
      const w2 = (n) => { for (const c of n.childNodes || []) { if (c.nodeType !== 1) continue; if (matchesSelector(c, s)) tmp.push(c); w2(c) } }
      w2(rootEl)
      for (const t of tmp) if (out.indexOf(t) < 0) out.push(t)
    }
    return out
  }
  function findOne(rootEl, sel) {
    const all = findAll(rootEl, sel)
    return all[0] || null
  }

  // ---- document ----
  const html = makeEl('html')
  const head = makeEl('head')
  const body = makeEl('body')
  html.appendChild(head); html.appendChild(body)
  const host = makeEl('div')
  host.setAttribute('data-whale-host', '')
  body.appendChild(host)

  const doc = {
    nodeType: 9,
    documentElement: html,
    head,
    body,
    baseURI: DOC_BASE,
    readyState: 'complete',
    hidden: false,
    visibilityState: 'visible',
    title: 'DSH',
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createElementNS: (ns, tag) => makeEl(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text == null ? '' : text), parentNode: null }),
    createDocumentFragment: () => { const f = makeEl('#document-fragment'); f.nodeType = 11; return f },
    createEvent: () => new FakeEvent('custom'),
    querySelector: (sel) => findOne(html, sel),
    querySelectorAll: (sel) => findAll(html, sel),
    getElementById: (id) => findOne(html, '#' + id),
    getElementsByTagName: (tag) => findAll(html, tag),
    addEventListener: (type, fn) => addListener(state.docListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(state.docListeners, type, fn),
    dispatchEvent: (ev) => { for (const fn of (state.docListeners.get(ev && ev.type) || []).slice()) { try { fn(ev) } catch { /* ignore */ } } return true },
    elementFromPoint: () => null,
    execCommand: () => false,
    createRange: () => ({ getClientRects:()=>[], selectNodeContents() {}, collapse() {}, setStart() {}, setEnd() {}, commonAncestorContainer: body }),
    getSelection: () => ({ removeAllRanges() {}, addRange() {}, toString: () => '', rangeCount: 0 }),
  }
  html.ownerDocument = doc; head.ownerDocument = doc; body.ownerDocument = doc; host.ownerDocument = doc
  // 给元素补 ownerDocument
  const origCreate = doc.createElement
  doc.createElement = (tag) => { const e = origCreate(tag); e.ownerDocument = doc; return e }

  class FakeEvent {
    constructor(type, init) {
      this.type = String(type || '')
      this.detail = init && init.detail
      this.bubbles = !!(init && init.bubbles)
      this.cancelable = !!(init && init.cancelable)
      this.defaultPrevented = false
      this.target = null
      this.currentTarget = null
    }
    preventDefault() { this.defaultPrevented = true }
    stopPropagation() {}
    stopImmediatePropagation() {}
  }

  class FakeMO {
    constructor(cb) { this.cb = cb; this.active = false; this.records = []; state.observers.push(this) }
    observe(target, options) { this.target = target; this.options = options; this.active = true }
    disconnect() { this.active = false }
    takeRecords() { return this.records }
  }
  class FakeRO {
    constructor(cb) { this.cb = cb; this.active = false; this.targets = []; state.observers.push(this) }
    observe(t) { if (t && !this.targets.includes(t)) this.targets.push(t); this.active = true }
    unobserve(t) { const i = this.targets.indexOf(t); if (i >= 0) this.targets.splice(i, 1) }
    disconnect() { this.active = false; this.targets = [] }
  }

  class FakeAC {
    constructor() {
      this.state = 'running'
      this.sampleRate = 44100
      this.destination = { connect() {}, disconnect() {} }
      state.audio.push(this)
    }
    suspend() { this.state = 'suspended'; return Promise.resolve() }
    resume() { this.state = 'running'; return Promise.resolve() }
    close() { this.state = 'closed'; this.closed = true; return Promise.resolve() }
    decodeAudioData(buf, ok) { try { if (typeof ok === 'function') ok({ duration: 0.1, length: 4410 }) } catch { /* ignore */ } return Promise.resolve({ duration: 0.1, length: 4410 }) }
    createBufferSource() {
      const ac = this
      return {
        connect(n) {
          // v0.15：按浏览器规范，把节点连到「另一个 AudioContext 的节点」会抛 InvalidAccessError。
          // 桩里补上这条约束，才能复现"闲置 1 分钟 AudioContext 被释放重建后旧 GainNode 失效"的回归。
          if (n && n._ac && n._ac !== ac) {
            const e = new Error("Failed to execute 'connect' on 'AudioNode': cannot connect to an AudioNode belonging to a different audio context.")
            e.name = 'InvalidAccessError'
            throw e
          }
        },
        disconnect() {},
        start() { state.audioStarts.push({ ctx: ac, state: ac.state }) },
        stop() {}, buffer: null, onended: null, loop: false, playbackRate: { value: 1, setValueAtTime() {} },
      }
    }
    createGain() {
      return { _ac: this, connect() {}, disconnect() {}, gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }
    }
    createBuffer(ch, len, rate) { return { duration: len / (rate || 44100), length: len, sampleRate: rate || 44100, numberOfChannels: ch || 1, getChannelData: () => new Float32Array(len || 1) } }
  }

  const storage = () => {
    const m = new Map()
    return {
      getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
      setItem: (k, v) => { m.set(String(k), String(v)) },
      removeItem: (k) => { m.delete(String(k)) },
      clear: () => m.clear(),
      key: (i) => [...m.keys()][i] || null,
      get length() { return m.size },
    }
  }

  function jsonResponse(data) {
    return {
      ok: true, status: 200, statusText: 'OK',
      headers: { get: () => null },
      json: () => Promise.resolve(data),
      text: () => Promise.resolve(JSON.stringify(data)),
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(64)),
      blob: () => Promise.resolve({}),
      clone() { return this },
    }
  }
  function notFound(pathname) {
    return {
      ok: false, status: 404, statusText: 'Not Found',
      headers: { get: () => null },
      json: () => Promise.resolve({ ok: false, error: 'not found: ' + pathname }),
      text: () => Promise.resolve('not found'),
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      clone() { return this },
    }
  }

  function defaultRoute(rel) {
    if (Object.prototype.hasOwnProperty.call(routeOverrides, rel)) return routeOverrides[rel]
    if (rel === 'size.json') {
      return {
        ok: true, scale: 1, sound: true, vol: 0.9, soundSet: 'duck', usageMode: 'ledger', peakMode: 'default',
        bubbleOn: true, pressOn: true, turnCostOn: true, turnCostCloseMs: 5000, scrollGapOn: false, scrollGapPx: 17,
        menuBtnHide: false, opacity: 1, durationDefaultMs: 5000, mods: { enabled: {}, settings: {} },
      }
    }
    if (rel === 'bubble.json') return { ok: true, v: 2, items: [], lib: {}, frames: [], defaultFrameId: '', tapAdvance: false }
    if (rel === 'api-models.json') return { ok: true, models: [], active: '' }
    if (rel === 'roles.json') return { ok: true, roles: [], active: '' }
    if (rel === 'audio.json') return { ok: true, sets: {}, active: '' }
    if (rel === 'bubble-imgs.json') return { ok: true, images: [] }
    if (rel === 'usage-settings.json') return { ok: true }
    if (rel === 'migration.json') return { ok: true, migration: { version: 2, status: 'done' } }
    if (rel === 'last-turn.json') return { ok: true, turn: 0, amount: 0, tokens: 0, ts: 0, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 } }
    if (rel === 'token-usage.json') {
      const z = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 }
      return { ok: true, last: null, today: { date: '2026-12-15', ...z, byModel: {}, amount: 0, currency: 'CNY', channels: 'all' }, all: { ...z, amount: 0, currency: 'CNY' }, note: '' }
    }
    if (rel === 'wait.json') return { ok: true, waiting: false, kind: '', id: '', session: '' }
    if (rel === 'balance.json') return { ok: true, balance: 0, currency: 'CNY' }
    return { ok: true }
  }

  function fakeFetch(input, init) {
    const raw = typeof input === 'string' ? input : (input && input.url) || String(input)
    let pathname = raw
    try { pathname = new URL(raw, DOC_BASE).pathname } catch { /* keep raw */ }
    const idx = pathname.indexOf('/dsh-whale/')
    const rel = idx >= 0 ? pathname.slice(idx + '/dsh-whale/'.length) : pathname.replace(/^\/+/, '')
    state.fetchCalls.push({ raw, rel, method: (init && init.method) || 'GET' })
    if (rel === 'usage-settings.json' && routeOverrides.delayedUsage)
      return routeOverrides.delayedUsage.then(jsonResponse)
    if (rel === 'wait.json' && init?.method==='POST' && routeOverrides.claimWait)
      return Promise.resolve(jsonResponse(routeOverrides.claimWait(JSON.parse(init.body).claimWait)))
    if (rel === 'roles.json' && init?.method==='POST' && routeOverrides.selectRole)
      return Promise.resolve(jsonResponse(routeOverrides.selectRole(JSON.parse(init.body))))
    if (rel === 'last-turn.json' && init?.method==='POST' && routeOverrides.claimTurn) {
      return Promise.resolve(jsonResponse(routeOverrides.claimTurn(JSON.parse(init.body).claimSeq)))
    }
    if (rel === 'size.json' && init && String(init.method || 'GET').toUpperCase() !== 'GET') return Promise.resolve(jsonResponse({ ok: true }))
    if (rel === 'size.json' && sizeMode === 'reject') return Promise.reject(new Error('size.json simulated failure'))
    if (rel === 'size.json' && sizeMode === 'pending') return new Promise(() => {})
    if (rel === 'asset/missing.js' || rel === 'missing') return Promise.resolve(notFound(pathname))
    return Promise.resolve(jsonResponse(defaultRoute(rel)))
  }

  const sandbox = {
    console: {
      log: (...a) => state.logs.push(['log', a.map(String).join(' ')]),
      info: (...a) => state.logs.push(['info', a.map(String).join(' ')]),
      warn: (...a) => state.logs.push(['warn', a.map(String).join(' ')]),
      error: (...a) => { const s = a.map((x) => (x && x.message) ? x.message : String(x)).join(' '); state.logs.push(['error', s]); state.errors.push(s) },
      debug: (...a) => state.logs.push(['debug', a.map(String).join(' ')]),
    },
    document: doc,
    navigator: { userAgent: 'node-vm', language: 'zh-CN', languages: ['zh-CN'], platform: 'Win32', onLine: true, clipboard: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } },
    location: { href: DOC_BASE, protocol: 'http:', host: '127.0.0.1:14648', hostname: '127.0.0.1', origin: 'http://127.0.0.1:14648', pathname: '/', search: '', hash: '' },
    history: { pushState() {}, replaceState() {}, back() {}, forward() {} },
    localStorage: storage(),
    sessionStorage: storage(),
    performance: { now: () => Date.now(), timing: {} },
    matchMedia: (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    getComputedStyle: () => new Proxy({ getPropertyValue: () => '' }, { get: (t, p) => (p in t ? t[p] : ''), set: () => true }),
    innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1,
    requestAnimationFrame: (fn) => { const id = state.nextId++; state.rafs.set(id, fn); return id },
    cancelAnimationFrame: (id) => { state.rafs.delete(id) },
    setTimeout: (fn, ms) => { const id = state.nextId++; state.timers.set(id, { fn, ms }); return id },
    clearTimeout: (id) => { state.timers.delete(id) },
    setInterval: (fn, ms) => { const id = state.nextId++; state.intervals.set(id, { fn, ms }); return id },
    clearInterval: (id) => { state.intervals.delete(id) },
    MutationObserver: FakeMO,
    ResizeObserver: FakeRO,
    AudioContext: FakeAC,
    webkitAudioContext: FakeAC,
    Audio: function () { return makeEl('audio') },
    Image: function () { return makeEl('img') },
    fetch: fakeFetch,
    Event: FakeEvent,
    CustomEvent: FakeEvent,
    KeyboardEvent: FakeEvent,
    MouseEvent: FakeEvent,
    PointerEvent: FakeEvent,
    WheelEvent: FakeEvent,
    AudioContext: FakeAC,
    AbortController: globalThis.AbortController,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    Blob: globalThis.Blob,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    queueMicrotask: globalThis.queueMicrotask,
    structuredClone: globalThis.structuredClone,
    crypto: { getRandomValues: (arr) => { for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256); return arr }, randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    open: () => null,
    close: () => {},
    alert: () => {},
    confirm: () => false,
    prompt: () => null,
    scrollTo: () => {},
    scrollBy: () => {},
    focus: () => {},
    blur: () => {},
    addEventListener: (type, fn) => addListener(state.winListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(state.winListeners, type, fn),
    dispatchEvent: (ev) => { for (const fn of (state.winListeners.get(ev && ev.type) || []).slice()) { try { fn(ev) } catch { /* ignore */ } } return true },
    __dshWhaleBase: BASE,
    __DSH_BOOT__: { baseUrl: '/', publicUrl: '/' },
    __dshWhaleEventBus: { emitted: [], emit(name, detail) { this.emitted.push({ name, detail }) }, on() { return () => {} }, once() { return () => {} } },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.globalThis = sandbox
  return {
    sandbox, state, doc, host, body, head, html,
    load() {
      const ctx = vm.createContext(sandbox)
      const src=opts.editorHooks ? KERNEL_SRC.replace('dshwWidgetApi = {',`
        window.editorHooks={loadSizeCfg,saveConfig,
          timed:ms=>sceneOpen('custom',()=>bubbleRenderModules([{type:'text',text:'TTL'}]),ms),
          snapFollowTick,viewport,snapCheck,rightGap,
          dropAt:(x,y)=>{
            drag={active:true,moved:true,startX:10,startY:10,origLeft:x,origTop:y,w:120,h:120}
            endDrag({clientX:10,clientY:10,target:root},true,false)
          },
          updateModels:m=>{apiModels=m;updateLiveBalanceRows()},
          spring:()=>pressSpring, configureQ:q=>{currentRole.qBounce=q},usageFillText,checkModelReminders,estimateMoney,
          hint:()=>{render();return lastHintText},modelWalletText,bubbleAmountText,role:()=>currentRole.id,
          mods:()=>whaleSysItem?.mods||[],dismissWaitBubble,checkBudget,syncBusinessClock,bubbleCountdownRegister,bubbleCountdownTick,bubbleCountdownText,bubbleIsPeakNow,usageTodayKeyStr,
          watchTurnAudio:fn=>{playTaskEndSound=fn;playLocalTurn=fn},
          planInfo:m=>{apiModels=[m];return [planWindowOptions(m.id),apiPlanUsedText(m.id,'all'),apiPlanLeftText(m.id,'monthly')]},
          loaded:()=>configLoaded&&!configBlocked,notice:()=>dshwvToastEl?.innerHTML||'',
          failApply:()=>{const saved=sizeCfgApply;sizeCfgApply=()=>{sizeCfgApply=saved;throw Error('test apply error')}},
          push:whaleSysPush,cost:showCostBubble,wait:showWaitBubble,resolve:hideWaitBubble,localMenu:m=>{apiModels=[m];openApiModelMenu(m.id);return apiModelMaskEl},openModels:templates=>{apiTemplates=templates;openApiModelPanel(null);return apiModelMaskEl},openModuleEditor,closeModuleEditor,img,hideBubble,confirmCrop,cropBg,systemNotice,applyRole,
          usageAlertBudgetEditor,bubblePaletteModule,bubbleRowContentOf,refresh,renderBubblePal,
          isShown:()=>bubbleShown,balance:()=>state.balance,
          show:m=>sceneOpen('custom',()=>bubbleRenderModules([m]),0)}
        dshwWidgetApi = {`) : KERNEL_SRC
      new vm.Script(src, { filename: 'whale-widget.js' }).runInContext(ctx)
      return sandbox.__dshWhaleKernel
    },
    listenerCounts: () => ({ window: listenerCount(state.winListeners), document: listenerCount(state.docListeners) }),
  }
}

function boot() {
  const env = createEnv()
  const kernel = env.load()
  return { env, kernel }
}

function bootMounted() {
  const { env, kernel } = boot()
  const handle = kernel.mount(env.host, { force: true })
  return { env, kernel, handle }
}

test('本地模型菜单：显示节省，系统授权、音量和编辑内容只写当前模型',async()=>{
  const env=createEnv({editorHooks:true})
  let requested=0
  env.sandbox.Notification=class {static permission='default';static async requestPermission(){requested++;return 'granted'}}
  const posts=[],fallback=env.sandbox.fetch
  env.sandbox.fetch=(url,init)=>{
    if (String(url).includes('usage-settings.json') && init?.method==='PUT') posts.push(JSON.parse(init.body))
    return fallback(url,init)
  }
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const mask=env.sandbox.editorHooks.localMenu({id:'mine',provider:'local',name:'本机',todaySaved:0.004})
  const summary=mask.querySelector('.dshwv-bubhint').textContent
  assert.match(summary,/余额 ∞.*今日已省.*0\.004/)
  assert.doesNotMatch(summary,/今日已用/)
  assert.ok(!mask.querySelectorAll('span').some(el=>el.textContent==='余额预警'))
  const change=(name,key,val)=>{
    const i=mask.querySelectorAll('input').find(el=>el.getAttribute('aria-label')===name)
    i[key]=val
    i.dispatchEvent({type:'change'})
  }
  change('系统提示','checked',true)
  change('提示音量','value','27')
  assert.equal(requested,1)
  assert.equal(posts[0].modelSettings.localTurn.systemNotify,true)
  assert.equal(posts[1].modelSettings.localTurn.vol,.27)
  mask.querySelectorAll('button').find(b=>b.textContent==='编辑提示内容').click()
  const save=env.host.querySelectorAll('button').find(b=>b.textContent==='保存' && !mask.contains(b) && b.closest('.dshwv-bubmask')?.style.zIndex==='30000')
  assert.ok(save)
  save.click()
  assert.ok(posts.at(-1).modelSettings.localTurn.lines.some(l=>l.text==='本轮已省'))
  assert.ok(posts.every(p=>p.modelSettings?.id==='mine' && !p.turnCost))
  kernel.unmount()
})
test('记账新增：DeepSeek 默认第一、自定义 HTTP 第二、其余混排，切换后不串用密钥和匹配词',()=>{
  const env=createEnv({editorHooks:true})
  const posts=[],fetch=env.sandbox.fetch
  env.sandbox.fetch=(url,init)=>{
    if (String(url).includes('api-models.json') && init?.method==='POST') posts.push(JSON.parse(init.body))
    return fetch(url,init)
  }
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  const entries=[
    ['z','智谱','zhi'],['local','本地模型','ben'],['modelgo','ModelGo','modelgo'],['custom','自定义 HTTP','zi'],
    ['deepseek','DeepSeek','deepseek'],['a','Anthropic Claude','anthropic']
  ].map(([id,name,sortKey])=>({id,name,sortKey,keyRef:id+'_KEY',noBalanceApi:id==='a',
    matchIds:id==='modelgo'?['modelgo']:[],derivedRequest:{url:id==='deepseek'?'https://api.deepseek.com/user/balance':''}}))
  const mask=env.sandbox.editorHooks.openModels(entries)
  const select=mask.querySelector('select')
  assert.equal(select.value,'deepseek')
  assert.deepEqual(Array.from(select.children,x=>x.value),['deepseek','custom','local','a','modelgo','z'])
  const label=mask.querySelector('.dshwv-field-help')
  assert.equal(label.textContent,'厂商模板')
  assert.equal(mask.querySelector('.dshwv-askq'),null)
  label.dispatchEvent({type:'mouseenter'})
  const hint=env.sandbox.document.querySelector('.dshwv-hintbox')
  assert.equal(hint.style.display,'block')
  label.click()
  label.dispatchEvent({type:'mouseleave'})
  assert.equal(hint.style.display,'block')
  assert.equal(label.getAttribute('aria-expanded'),'true')
  const next=mask.querySelectorAll('.dshwv-field-help').find(el=>el.textContent==='API key')
  next.click()
  assert.equal(label.getAttribute('aria-expanded'),'false')
  assert.equal(next.getAttribute('aria-expanded'),'true')
  next.click()
  assert.equal(next.getAttribute('aria-expanded'),'false')
  assert.equal(hint.style.display,'none')
  const inputs=()=>mask.querySelectorAll('input')
  assert.ok(inputs().some(i=>i.value==='https://api.deepseek.com/user/balance'))
  const key=inputs().find(i=>i.type==='password')
  key.value='unused'
  function choose(value){select.value=value;select.dispatchEvent({type:'change'})}
  choose('modelgo')
  assert.equal(key.value,'')
  assert.ok(inputs().some(i=>i.value==='modelgo'))
  choose('a')
  assert.ok(!inputs().some(i=>i.value==='modelgo'))
  const save=mask.querySelectorAll('button').find(b=>b.textContent==='保存')
  choose('custom')
  save.click()
  assert.equal(posts.length,0)
  choose('a')
  save.click()
  assert.equal(posts[0].model.provider,'a')
  assert.equal(posts[0].model.request,null)
  kernel.unmount()
})

test('kernel-dom: 加载后不自动挂载、不碰业务 DOM、不注册业务监听/定时器、不发请求', () => {
  const { env, kernel } = boot()
  assert.ok(kernel && typeof kernel.mount === 'function' && typeof kernel.unmount === 'function' && typeof kernel.isMounted === 'function', '应暴露 mount/unmount/isMounted')
  assert.equal(kernel.isMounted(), false, '加载后不应自动挂载')
  assert.equal(env.state.fetchCalls.length, 0, '加载后不应发 fetch')
  assert.equal(env.listenerCounts().window + env.listenerCounts().document, 0, '加载后不应注册 window/document 监听')
  assert.equal(env.state.timers.size + env.state.intervals.size + env.state.rafs.size, 0, '加载后不应建定时器')
  assert.equal(env.state.observers.filter((o) => o.active).length, 0, '加载后不应有活动 MutationObserver')
  assert.equal(env.body.children.length, 1, 'body 只应有宿主容器，不应追加挂件节点')
  assert.equal(env.head.children.length, 0, 'head 不应被注入 style')
  assert.equal(env.host.childNodes.length, 0, 'container 不应被触碰')
})

test('kernel-dom: mount(container,{force}) 幂等返回同一 handle；root 挂在 container 内 layer，不是 body', () => {
  const { env, kernel, handle } = bootMounted()
  assert.equal(kernel.isMounted(), true)
  assert.ok(handle && typeof handle.dispose === 'function', 'handle 应有 dispose()')
  assert.equal(handle.mounted, true)
  const again = kernel.mount(env.host, { force: true })
  assert.equal(again, handle, '重复 mount 应返回同一 handle')
  assert.equal(kernel.isMounted(), true)
  // root 在 container 内（layer 之下），body 下只有宿主容器
  const root = env.sandbox.__dshWhaleRoot
  assert.ok(root, '应设置 window.__dshWhaleRoot')
  assert.equal(root.className.split(/\s+/).includes('dshwv-root'), true, 'root 应为 .dshwv-root')
  assert.equal(env.host.contains(root), true, 'root 应挂进传入的 container')
  const layer = env.host.children.find((c) => c.classList.contains('dshwv-layer'))
  assert.ok(layer, 'container 内应有 .dshwv-layer 浮层容器')
  assert.equal(layer.contains(root), true)
  assert.notEqual(root.parentNode, env.body, 'root 不得直接挂到 document.body')
  assert.equal(root.closest('.dshwv-layer') === layer, true, 'root 应位于 layer 内')
  assert.equal(env.body.children.indexOf(root), -1, 'body 直接子节点不应含 root')
  assert.equal(env.body.children.length, 1, 'body 下只应有宿主容器')
  // 样式注入 head
  assert.ok(env.head.children.length >= 1, 'style 应注入 head')
  // 业务资源已登记（非 0）
  const counts = env.listenerCounts()
  assert.ok(counts.window + counts.document > 0, '应注册 window/document 级监听')
  assert.ok(env.state.timers.size + env.state.intervals.size > 0, '应建立业务定时器')
  assert.ok(env.state.fetchCalls.length > 0, '应读取配置接口')
  // widget API
  assert.equal(typeof kernel.widget.triggerPress, 'function')
  assert.equal(typeof kernel.widget.getState, 'function')
  assert.equal(kernel.widget.getRoot() === root, true, 'getRoot() 应返回 root')
  assert.equal(kernel.widget.getState() && kernel.widget.getState().mounted === true, true, 'getState().mounted 应为 true')
  // 清理
  kernel.unmount()
})

test('kernel-dom: unmount 清理 DOM/监听/定时器/MO/AudioContext/全局标记；幂等；isMounted()=false', () => {
  const { env, kernel } = bootMounted()
  const handle = kernel.mount(env.host, { force: true })
  const root = env.sandbox.__dshWhaleRoot
  assert.ok(root)
  kernel.unmount()
  assert.equal(kernel.isMounted(), false, 'unmount 后 isMounted 应为 false')
  assert.equal(handle.mounted, false, 'handle.mounted 应为 false')
  assert.equal(env.sandbox.__dshWhaleRoot, undefined, '__dshWhaleRoot 应被清理')
  assert.equal(env.host.childNodes.length, 0, 'container 内 root/layer 应被移除')
  assert.equal(env.head.children.length, 0, '注入的 style 应被移除')
  assert.equal(env.body.children.length, 1, 'body 不应残留挂件节点（仅宿主容器）')
  assert.equal(env.body.contains(root), false)
  const counts = env.listenerCounts()
  assert.equal(counts.window, 0, 'window 级监听应全部摘除')
  assert.equal(counts.document, 0, 'document 级监听应全部摘除')
  assert.equal(env.state.timers.size, 0, 'setTimeout 应全部清理')
  assert.equal(env.state.intervals.size, 0, 'setInterval 应全部清理')
  assert.equal(env.state.rafs.size, 0, 'rAF 应全部取消')
  assert.equal(env.state.observers.filter((o) => o.active).length, 0, 'MutationObserver 应全部 disconnect')
  assert.equal(env.state.audio.every((a) => a.state === 'closed' || a.state === 'suspended'), true, 'AudioContext 应 close/suspend')
  assert.equal(env.sandbox.__dshWhaleInit, undefined, '__dshWhaleInit 标记应清理')
  assert.equal(env.sandbox.__dshwCustBound, false, '一次性守卫应复位')
  // 幂等：再次 unmount / handle.dispose 不抛
  assert.doesNotThrow(() => kernel.unmount())
  assert.doesNotThrow(() => handle.dispose())
})

test('kernel-dom: unmount 后可再次 mount（新 handle、完整重建、无重复节点），再次 unmount 仍干净', () => {
  const { env, kernel } = boot()
  const h1 = kernel.mount(env.host, { force: true })
  assert.equal(kernel.isMounted(), true)
  kernel.unmount()
  assert.equal(kernel.isMounted(), false)
  const h2 = kernel.mount(env.host, { force: true })
  assert.notEqual(h2, h1, 'remount 应返回新 handle')
  assert.equal(kernel.isMounted(), true)
  assert.ok(h2 && typeof h2.dispose === 'function')
  const root2 = env.sandbox.__dshWhaleRoot
  assert.ok(root2, 'remount 后应重新设置 __dshWhaleRoot')
  assert.equal(env.host.contains(root2), true)
  const layers = env.host.children.filter((c) => c.classList.contains('dshwv-layer'))
  assert.equal(layers.length, 1, 'remount 后应只有一个 layer（无重复节点）')
  assert.equal(env.head.children.length, 1, 'remount 后应只有一个 style 元素')
  const counts = env.listenerCounts()
  assert.ok(counts.window > 0, 'remount 后应重新注册监听')
  assert.ok(env.state.intervals.size > 0, 'remount 后应重新建立定时器')
  kernel.unmount()
  assert.equal(env.host.childNodes.length, 0, '第二次 unmount 后 container 应清空')
  assert.equal(env.head.children.length, 0)
  assert.equal(env.listenerCounts().window + env.listenerCounts().document, 0)
  assert.equal(env.state.intervals.size + env.state.timers.size + env.state.rafs.size, 0)
})

test('kernel-dom: 未命中 composer 时进入等待（不初始化、不碰业务 DOM、仅等待 observer+轮询），unmount 清等待资源', () => {
  const { env, kernel } = boot()
  const handle = kernel.mount(env.host, {})
  assert.ok(handle && typeof handle.dispose === 'function')
  assert.equal(kernel.isMounted(), true, '等待阶段 isMounted 也应为 true')
  assert.equal(kernel.mount(env.host, {}), handle, '等待阶段重复 mount 仍返回同一 handle')
  assert.equal(env.head.children.length, 0, '等待阶段不应注入 style')
  assert.equal(env.host.childNodes.length, 0, '等待阶段不应挂任何 DOM')
  assert.equal(env.body.children.length, 1, '等待阶段不应往 body 增节点')
  assert.equal(env.sandbox.__dshWhaleRoot, undefined, '等待阶段不应初始化 root')
  assert.equal(env.state.fetchCalls.length, 0, '等待阶段不应发业务请求')
  const winDoc = env.listenerCounts()
  assert.equal(winDoc.window + winDoc.document, 0, '等待阶段不应注册业务级 window/document 监听')
  const activeMO = env.state.observers.filter((o) => o.active)
  assert.equal(activeMO.length, 1, '等待阶段应仅有 1 个等待 MutationObserver')
  assert.equal(env.state.intervals.size, 1, '等待阶段应仅有 1 个兜底轮询 interval')
  kernel.unmount()
  assert.equal(kernel.isMounted(), false)
  assert.equal(env.state.observers.filter((o) => o.active).length, 0, 'unmount 应断开等待 observer')
  assert.equal(env.state.intervals.size, 0, 'unmount 应清等待轮询')
  assert.equal(env.state.timers.size, 0)
  assert.equal(env.host.childNodes.length, 0)
})

test('kernel-dom: 不传/传无效 container 时回退到 [data-whale-host]（仍不挂 body）', () => {
  const { env, kernel } = boot()
  const handle = kernel.mount(null, { force: true })
  assert.ok(handle)
  const root = env.sandbox.__dshWhaleRoot
  assert.ok(root, '应初始化 root')
  assert.equal(env.host.contains(root), true, '应挂到 [data-whale-host] 宿主内')
  assert.notEqual(root.parentNode, env.body, '不得直接挂 body')
  assert.equal(env.body.children.indexOf(root), -1, 'body 直接子节点不应含 root')
  assert.equal(env.body.children.length, 1)
  kernel.unmount()
  assert.equal(env.host.childNodes.length, 0)
})

test('kernel-dom: 老弹窗渐显渐隐（资源管理遮罩 fade-in，关闭 fade-out 后再隐藏，卸载清理定时器）', () => {
  const { env, kernel } = boot()
  const handle = kernel.mount(env.host, { force: true })
  const resBtn = env.host.querySelectorAll('.dshwv-usage-more').find((b) => b.textContent === '管理')
  assert.ok(resBtn, '应存在资源管理「管理」按钮')
  const fire = (id) => { const t = env.state.timers.get(id); env.state.timers.delete(id); t.fn() }
  const newTimer = (before, ms) => [...env.state.timers.entries()].find(([id, t]) => !before.has(id) && t.ms === ms)

  const before = new Set(env.state.timers.keys())
  resBtn.click()
  const mask = env.host.querySelector('.dshwv-resmask')
  assert.ok(mask, '点击后应创建资源管理遮罩')
  assert.equal(mask.style.display, 'flex', '打开时遮罩应显示')
  assert.equal(mask.classList.contains('dshwv-fade-in'), true, '打开时遮罩应带渐显类')
  const fadeIn = newTimer(before, 190)
  assert.ok(fadeIn, '渐显应登记 190ms 收尾定时器')
  fire(fadeIn[0])
  assert.equal(mask.classList.contains('dshwv-fade-in'), false, '渐显收尾后应移除渐显类')

  const before2 = new Set(env.state.timers.keys())
  mask.click()
  assert.equal(mask.classList.contains('dshwv-fade-out'), true, '关闭时遮罩应带渐隐类')
  assert.equal(mask.style.display, 'flex', '渐隐期间遮罩应仍可见')
  const fadeOut = newTimer(before2, 140)
  assert.ok(fadeOut, '渐隐应登记 140ms 收尾定时器')
  fire(fadeOut[0])
  assert.equal(mask.style.display, 'none', '渐隐结束后遮罩应隐藏')
  assert.equal(mask.classList.contains('dshwv-fade-out'), false, '渐隐结束后应移除渐隐类')

  // 渐隐/渐显定时器受 unmount 管理
  resBtn.click()
  assert.ok(env.state.timers.size > 0, '打开后应存在渐显定时器')
  handle.dispose()
  assert.equal(env.state.timers.size, 0, 'unmount 应清理渐显渐隐定时器')
})

test('kernel-dom: MOD 管理弹窗与老弹窗共用渐显渐隐（遮罩 flex 居中，关闭 fade-out 后再隐藏）', async () => {
  const { env, kernel } = boot()
  const handle = kernel.mount(env.host, { force: true })
  const flush = () => new Promise((r) => setTimeout(r, 0))
  const fire = (id) => { const t = env.state.timers.get(id); env.state.timers.delete(id); t.fn() }
  const newTimer = (before, ms) => [...env.state.timers.entries()].find(([id, t]) => !before.has(id) && t.ms === ms)
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  assert.ok(menuBtn, '应存在菜单按钮')
  menuBtn.click()
  await flush()
  const modBtn = env.host.querySelectorAll('.dshwv-menu .dshwv-roleimport').find((b) => b.textContent === 'MOD 管理')
  assert.ok(modBtn, '菜单中应有 MOD 管理按钮')

  const before = new Set(env.state.timers.keys())
  modBtn.click()
  const mask = env.body.querySelector('.dshwv-modmask')
  assert.ok(mask, '点击 MOD 管理后应创建遮罩')
  const drawer = mask.querySelector('.dshwv-moddrawer')
  assert.ok(drawer, 'MOD 弹窗应是遮罩的直接子元素（复用 .dshwv-fade-in > * 动画）')
  assert.equal(mask.style.display, 'flex', '打开时 MOD 遮罩应为 flex 居中显示')
  assert.equal(mask.classList.contains('dshwv-fade-in'), true, '打开时 MOD 遮罩应带渐显类')
  const fadeIn = newTimer(before, 190)
  assert.ok(fadeIn, 'MOD 渐显应登记 190ms 收尾定时器')
  fire(fadeIn[0])
  assert.equal(mask.classList.contains('dshwv-fade-in'), false, '渐显收尾后应移除渐显类')

  const before2 = new Set(env.state.timers.keys())
  mask.click()
  assert.equal(mask.classList.contains('dshwv-fade-out'), true, '关闭时 MOD 遮罩应带渐隐类')
  assert.equal(mask.style.display, 'flex', '渐隐期间 MOD 遮罩应仍可见')
  const fadeOut = newTimer(before2, 140)
  assert.ok(fadeOut, 'MOD 渐隐应登记 140ms 收尾定时器')
  fire(fadeOut[0])
  assert.equal(mask.style.display, 'none', '渐隐结束后 MOD 遮罩应隐藏')
  assert.equal(mask.classList.contains('dshwv-fade-out'), false, '渐隐结束后应移除渐隐类')
  handle.dispose()
})

test('kernel-dom: 菜单补读尺寸配置不按旧锚点移动挂件；设置变更仍恢复锚点（右键菜单不再位移）', async () => {
  const { env, kernel } = boot()
  // 关闭吸附，避免关闭菜单时吸附改写位置干扰断言
  env.sandbox.localStorage.setItem('dshw-snap', JSON.stringify({ v: 3, mode: 'off' }))
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'right', hDist: 100, vAnchor: 'bottom', vDist: 100 }))
  const handle = kernel.mount(env.host, { force: true })
  const root = env.sandbox.__dshWhaleRoot
  const flush = () => new Promise((r) => setTimeout(r, 0))
  await flush()
  assert.equal(root.style.left, '1220px', '首次加载应按锚点落位')
  assert.equal(root.style.top, '680px', '首次加载应按锚点落位')
  assert.equal(kernel.widget.getState().position.h, null, 'off 档启动即解除横向锚点（自由摆放）')
  assert.equal(kernel.widget.getState().position.v, null, 'off 档启动即解除纵向锚点（自由摆放）')

  // 模拟：挂件已不在旧锚点上（例如拖动/尺寸调整后的状态尚未写回锚点）
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'right', hDist: 300, vAnchor: 'bottom', vDist: 300 }))
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  assert.ok(menuBtn, '应存在菜单按钮')
  menuBtn.click() // 打开菜单 → resyncSizeCfg → 补读 size.json
  await flush()
  menuBtn.click() // 关闭菜单 → snapCheck/express
  assert.equal(root.style.left, '1220px', '打开/关闭菜单不应按旧锚点移动挂件')
  assert.equal(root.style.top, '680px', '打开/关闭菜单不应按旧锚点移动挂件')

  // 设置变更事件仍应恢复新锚点
  env.sandbox.dispatchEvent(new env.sandbox.CustomEvent('dshw:settings-changed', { detail: { scopes: ['position'] } }))
  assert.equal(root.style.left, '1020px', '设置变更后应恢复新锚点')
  assert.equal(root.style.top, '480px', '设置变更后应恢复新锚点')
  assert.equal(kernel.widget.getState().position.h, null, 'off 档恢复位置后仍解除横向锚点')
  assert.equal(kernel.widget.getState().position.v, null, 'off 档恢复位置后仍解除纵向锚点')

  // 文字层缩放比随挂件宽度同步写入 --dshw-k
  // v0.17：根盒=角色盒（默认 610×610 设计尺寸）；画布宽 = 角色盒宽 × 1026 / 610，故 --dshw-k = 120/610
  const k = Number(root.style.getPropertyValue('--dshw-k'))
  assert.ok(Math.abs(k - 120 / 610) < 1e-9, '--dshw-k 应等于画布宽 / 1026 = 角色盒宽 / 610')
  // 反向缩放比与 --dshw-k 互逆（文字模块底色圆角/内边距以此补偿，保持原有屏幕像素外观）
  const inv = Number(root.style.getPropertyValue('--dshw-inv'))
  assert.ok(Math.abs(inv - 610 / 120) < 1e-9, '--dshw-inv 应等于 1026 / 画布宽 = 610 / 角色盒宽')
  handle.dispose()
})

// ===== v0.8：bongo 对齐的吸附与翻转（对话界面中线 / 对话栏上下沿 / 点击遮罩关闭） =====
function addRectFixture(env, attrs, rect) {
  const el = env.doc.createElement('div')
  for (const k of Object.keys(attrs || {})) el.setAttribute(k, attrs[k])
  el.getBoundingClientRect = () => ({
    left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height,
    width: rect.width, height: rect.height, x: rect.left, y: rect.top, toJSON() { return {} },
  })
  el.getClientRects = () => [el.getBoundingClientRect()]
  env.body.appendChild(el)
  for (const observer of env.state.observers) {
    if (observer.active && observer.target === env.body && observer.options?.childList) {
      observer.cb([{ type: 'childList', target: env.body, addedNodes: [el], removedNodes: [] }])
    }
  }
  return el
}
const flushTicks = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }

test('kernel-dom: v0.8 翻转线按对话界面中线（非窗口中线）+ 45%/55% 迟滞', async () => {
  const env = createEnv()
  // 对话界面：left=300, width=800 → 中线 700；窗口中线是 720（左侧列表栏 300px 被排除）
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 800, height: 900 })
  // 初始：左锚 626、顶锚 100 → 图像中心 = 626 + 120 - 35.67 ≈ 710.33
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 626, vAnchor: 'top', vDist: 100 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  // 旧规则（窗口中线 720）会翻；新规则在对话界面 45% 线 660 之外，不翻
  assert.equal(root.classList.contains('dshwv-left'), false, '图像中心 710 在对话界面中线 700 的迟滞带外应保持不翻（旧窗口中线 720 会翻）')
  // 左移到中心 484（≤ 对话界面中线 - 5% = 660）→ 翻转
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 400, vAnchor: 'top', vDist: 100 }))
  env.sandbox.dispatchEvent(new env.sandbox.CustomEvent('dshw:settings-changed', { detail: { scopes: ['position'] } }))
  await flushTicks()
  assert.equal(root.classList.contains('dshwv-left'), true, '图像中心 484 应翻（<= 对话界面 45% 线 660）')
  handle.dispose()
})

test('kernel-dom: v0.8 上下吸附贴对话栏上/下沿（默认 5% 开启），并落盘卡片锚点', async () => {
  // 1) 初始 bottom 锚点：盒底 840 落在对话栏下沿 820 的 B 范围（45px）内 → 菜单关时吸到输入栏下沿
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'right', hDist: 20, vAnchor: 'bottom', vDist: 60 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(root.style.top, '720px', '初始按视口 bottom 锚点恢复')
  // 桩里的 getBoundingClientRect 恒为 0..120；按当前 style 回读，模拟真实布局跟随 state
  root.getBoundingClientRect = () => {
    const l = parseFloat(root.style.left) || 0
    const t = parseFloat(root.style.top) || 0
    return { left: l, top: t, right: l + 120, bottom: t + 120, width: 120, height: 120, x: l, y: t, toJSON() { return {} } }
  }
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  menuBtn.click(); await flushTicks()
  // 点菜单外空白（document pointerdown）→ closeMenu → snapCheck
  env.doc.dispatchEvent({ type: 'pointerdown', target: env.body, button: 0, pointerType: 'mouse', clientX: 5, clientY: 5, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  assert.equal(root.style.top, '700px', '盒底进入对话栏下沿范围 → 吸到输入栏下沿（820 - 120）')
  assert.equal(kernel.widget.getState().position.v, 'cardBottom', '竖向锚点应记为 cardBottom')
  const pos = JSON.parse(env.sandbox.localStorage.getItem('dshw-pos'))
  assert.equal(pos.vAnchor, 'cardBottom', 'dshw-pos 应保存卡片锚点')
  // 设置弹窗预览：画出对话界面/对话栏，翻转线落在对话界面中线（300 + 1140/2 = 870）对应位置
  menuBtn.click(); await flushTicks()
  const snapCustomBtn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '自定义')
  assert.ok(snapCustomBtn, '应存在吸附与翻转「自定义」按钮')
  snapCustomBtn.click(); await flushTicks()
  const pv = env.host.querySelector('.dshwv-snappreview')
  assert.ok(pv, '应存在吸附预览框')
  assert.ok(pv.querySelector('.dshwv-snapchat'), '预览应画出对话界面区域')
  assert.ok(pv.querySelector('.dshwv-snapcard'), '预览应画出对话栏轮廓')
  const flipHandle = pv.querySelector('.dshwv-snaphandle-flip')
  assert.ok(flipHandle, '应有翻转线拖柄')
  const expectFx = 870 * (210 / 1440)
  assert.ok(Math.abs(parseFloat(flipHandle.style.left) - expectFx) < 2, '翻转线预览位置应按对话界面中线（870）映射，而非窗口中线（720）')
  handle.dispose()

  // 2) 直接以 cardTop 锚点恢复（刷新/重进）：top = 对话栏上沿 700 - 120 = 580
  const env2 = createEnv()
  addRectFixture(env2, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  const card2 = addRectFixture(env2, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  env2.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'right', hDist: 20, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel2 = env2.load()
  const handle2 = kernel2.mount(env2.host, { force: true })
  await flushTicks()
  const root2 = env2.sandbox.__dshWhaleRoot
  assert.equal(root2.style.top, '580px', 'cardTop 锚点应按当前对话栏上沿恢复')
  assert.equal(kernel2.widget.getState().position.v, 'cardTop')
  // 对话栏暂时不可用（宽高为 0）时保留卡片锚点期望；恢复后应重新贴回新上沿（评审 P2-1）
  card2.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() { return {} } })
  env2.sandbox.dispatchEvent(new env2.sandbox.CustomEvent('resize'))
  await flushTicks()
  assert.equal(kernel2.widget.getState().position.v, 'cardTop', '对话栏暂时不可用不应丢失卡片锚点')
  assert.equal(root2.style.top, '580px', '对话栏不可用期间保持当前高度')
  await triggerSnapCheck(env2)
  assert.equal(kernel2.widget.getState().position.v, 'cardTop', '对话栏不可用时关菜单也不应清掉卡片锚点')
  assert.equal(root2.style.top, '580px')
  card2.getBoundingClientRect = () => ({ left: 300, top: 640, right: 1420, bottom: 760, width: 1120, height: 120, x: 300, y: 640, toJSON() { return {} } })
  env2.sandbox.dispatchEvent(new env2.sandbox.CustomEvent('resize'))
  await flushTicks()
  assert.equal(kernel2.widget.getState().position.v, 'cardTop')
  assert.equal(root2.style.top, '520px', '对话栏恢复后应重新贴到新上沿（640 - 120）')
  handle2.dispose()
})

test('kernel-dom: v0.10 吸附配置迁移 v3/v4/v5 → v6：enabled/F/每项 on+px，旧档位与四边字段废弃', async () => {
  const env = createEnv()
  env.sandbox.localStorage.setItem('dshw-snap', JSON.stringify({
    v: 3, mode: 'ratio',
    ratio: { L: 25, T: 0, R: 30, B: 15, F: 60 },
    px: { L: 120, T: 0, R: 120, B: 90, F: 720 },
  }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const saved = JSON.parse(env.sandbox.localStorage.getItem('dshw-snap'))
  assert.equal(saved.v, 6, '应迁移为 v6')
  assert.equal(saved.enabled, true, 'v3 mode ratio → 吸附全局开启')
  assert.equal(saved.F, 50, 'v3 的 F 是旧窗口基准，重置为对话界面中线 50%')
  assert.deepEqual(saved.items.pageLeft, { on: true, px: 36 }, '旧四边宽度废弃：每项默认开启、36px')
  assert.deepEqual(saved.items.chatRight, { on: true, px: 36 })
  assert.deepEqual(saved.items.point, { on: true, px: 36 })
  assert.equal(saved.mode, undefined, '不再保存比例/像素/关闭档位')
  assert.equal(saved.range, undefined, '不再保存全局单一 range')
  assert.equal(saved.ratio, undefined)
  assert.equal(saved.px, undefined)
  handle.dispose()
  // v4 px 档（px.F=180）→ v6：按当前对话界面宽 1140 换算成 F≈16%，旧 L/T/R/B 丢弃、每项 36
  const env2 = createEnv()
  addRectFixture(env2, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  env2.sandbox.localStorage.setItem('dshw-snap', JSON.stringify({
    v: 4, mode: 'px',
    ratio: { L: 25, T: 5, R: 30, B: 5, F: 62 },
    px: { L: 120, T: 36, R: 150, B: 36, F: 180 },
  }))
  const kernel2 = env2.load()
  const handle2 = kernel2.mount(env2.host, { force: true })
  await flushTicks()
  const saved2 = JSON.parse(env2.sandbox.localStorage.getItem('dshw-snap'))
  assert.equal(saved2.v, 6)
  assert.equal(saved2.enabled, true)
  assert.equal(saved2.F, 16, '旧 px.F=180 按对话界面宽 1140 换算为 15.79% → 16%')
  assert.deepEqual(saved2.items.cardTop, { on: true, px: 36 })
  assert.equal(saved2.mode, undefined)
  assert.equal(saved2.px, undefined, '不再保存 px 档字段')
  handle2.dispose()
  // v5 单一 range=48 → v6：所有候选 48px；mode/ratio.F 保留为 enabled/F
  const env3 = createEnv()
  addRectFixture(env3, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 800, height: 900 })
  env3.sandbox.localStorage.setItem('dshw-snap', JSON.stringify({ v: 5, mode: 'ratio', range: 48, ratio: { F: 55 }, px: { F: -1 } }))
  const kernel3 = env3.load()
  const handle3 = kernel3.mount(env3.host, { force: true })
  await flushTicks()
  const saved3 = JSON.parse(env3.sandbox.localStorage.getItem('dshw-snap'))
  assert.equal(saved3.v, 6)
  assert.equal(saved3.enabled, true)
  assert.equal(saved3.F, 55, '保留 v5 比例翻转线 55%')
  assert.equal(saved3.items.pageLeft.px, 48, 'v5 单一 range 48 铺到每项')
  assert.equal(saved3.items.point.px, 48)
  assert.equal(saved3.range, undefined)
  assert.equal(saved3.ratio, undefined)
  handle3.dispose()
  // v5 mode off → v6：enabled=false，F 保留，候选开关/范围仍保留默认
  const env4 = createEnv()
  env4.sandbox.localStorage.setItem('dshw-snap', JSON.stringify({ v: 5, mode: 'off', range: 36, ratio: { F: 70 }, px: { F: -1 } }))
  const kernel4 = env4.load()
  const handle4 = kernel4.mount(env4.host, { force: true })
  await flushTicks()
  const saved4 = JSON.parse(env4.sandbox.localStorage.getItem('dshw-snap'))
  assert.equal(saved4.v, 6)
  assert.equal(saved4.enabled, false, '旧关闭档 → 吸附全局开关关闭')
  assert.equal(saved4.F, 70)
  assert.deepEqual(saved4.items.pageLeft, { on: true, px: 36 })
  handle4.dispose()
})

test('kernel-dom: v0.8 点击遮罩：吸附与翻转设置 / 自定义泡泡无修改直接关，有修改弹「放弃未保存的更改?」', async () => {
  const env = createEnv()
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  // 注：kernel 里还有一个同 class 的「存为可选模块」提示遮罩（moduleNamePromptMask），
  // 所以确认框要取 DOM 顺序最后一个 .dshwv-confirmmask（真正的 showConfirm 弹窗）。
  const lastConfirm = () => {
    const arr = env.host.querySelectorAll('.dshwv-confirmmask')
    return arr[arr.length - 1]
  }
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  menuBtn.click(); await flushTicks()
  // 打开「吸附与翻转设置」
  const snapOpenBtn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '自定义')
  assert.ok(snapOpenBtn, '应存在吸附与翻转「自定义」按钮')
  snapOpenBtn.click(); await flushTicks()
  const snapMask = env.host.querySelector('.dshwv-snapmask')
  assert.ok(snapMask, '应存在吸附与翻转遮罩')
  assert.equal(snapMask.style.display, 'flex', '弹窗应打开')
  // 无修改点遮罩 → 直接关闭（不弹确认框）
  snapMask.click(); await flushTicks()
  assert.equal(snapMask.classList.contains('dshwv-fade-out'), true, '无修改点遮罩应直接进入关闭')
  assert.notEqual(lastConfirm() && lastConfirm().style.display, 'flex', '无修改不应弹确认框')
  // 重新打开弹窗，改一个数值后点遮罩 → 弹确认框
  snapOpenBtn.click(); await flushTicks()
  const snapNumInputs = env.host.querySelectorAll('.dshwv-snapnum')
  assert.equal(snapNumInputs.length, 10, 'v0.10 设置弹窗：9 个吸附点各一个范围数值框 + 翻转线 F')
  const firstNum = snapNumInputs[0]
  firstNum.value = String(Number(firstNum.value || 0) + 3)
  firstNum.dispatchEvent({ type: 'input', target: firstNum, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  snapMask.click(); await flushTicks()
  const confirmMask = lastConfirm()
  assert.equal(confirmMask.style.display, 'flex', '有修改点遮罩应弹确认框')
  assert.equal(snapMask.classList.contains('dshwv-fade-out'), false, '确认前弹窗不应关闭')
  const confirmYes = confirmMask.querySelectorAll('button').find((b) => b.textContent === '确定' || b.textContent === '删除')
  assert.ok(confirmYes, '确认框应有确定按钮')
  confirmYes.click(); await flushTicks()
  assert.equal(snapMask.classList.contains('dshwv-fade-out'), true, '确认放弃后应关闭弹窗')

  // 自定义泡泡主窗口：无修改点遮罩直接关；有修改先确认
  const bubbleOpenBtn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '按压泡泡设置')
  assert.ok(bubbleOpenBtn, '应存在「按压泡泡设置」按钮')
  bubbleOpenBtn.click(); await flushTicks()
  const bubbleMask = env.host.querySelector('.dshwv-bubmask')
  assert.ok(bubbleMask, '应存在自定义泡泡遮罩')
  assert.equal(bubbleMask.style.display, 'flex', '自定义泡泡窗口应打开')
  bubbleMask.click(); await flushTicks()
  assert.equal(bubbleMask.classList.contains('dshwv-fade-out'), true, '无修改点遮罩应直接关闭自定义泡泡窗口')
  // 重新打开，点「+ 添加泡泡」制造修改，再点遮罩
  bubbleOpenBtn.click(); await flushTicks()
  const addBtn = env.host.querySelectorAll('.dshwv-bubadd').find((b) => String(b.textContent || '').indexOf('添加泡泡') >= 0)
  assert.ok(addBtn, '应存在 + 添加泡泡按钮')
  addBtn.click(); await flushTicks()
  bubbleMask.click(); await flushTicks()
  const confirmMask2 = lastConfirm()
  assert.equal(confirmMask2.style.display, 'flex', '有修改点遮罩应弹确认框')
  assert.equal(bubbleMask.classList.contains('dshwv-fade-out'), false, '确认前自定义泡泡窗口不应关闭')
  handle.dispose()
})

test('kernel-dom: v0.8 单泡编辑窗口（W2）点遮罩：无修改直接关，有修改弹确认', async () => {
  const env = createEnv()
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const lastConfirm = () => {
    const arr = env.host.querySelectorAll('.dshwv-confirmmask')
    return arr[arr.length - 1]
  }
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  menuBtn.click(); await flushTicks()
  const bubbleOpenBtn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '按压泡泡设置')
  assert.ok(bubbleOpenBtn, '应存在「按压泡泡设置」按钮')
  bubbleOpenBtn.click(); await flushTicks(8)
  const bubbleMasks = env.host.querySelectorAll('.dshwv-bubmask')
  // DOM 顺序：bubbleMask(W1)、bubbleItemMask(W2)、moduleMask(W3)
  const w1Mask = bubbleMasks[0]
  const w2Mask = bubbleMasks[1]
  assert.equal(w1Mask.style.display, 'flex', 'W1 自定义泡泡窗口应打开')
  const chip = w1Mask.querySelectorAll('.dshwv-bubchip').find((b) => String(b.textContent || '').indexOf('首次点击') >= 0)
  assert.ok(chip, 'W1 应有首次点击内容入口')
  chip.click(); await flushTicks()
  assert.equal(w2Mask.style.display, 'flex', 'W2 单泡编辑窗口应打开')
  // 无修改点遮罩 → 直接关
  w2Mask.click(); await flushTicks()
  assert.equal(w2Mask.classList.contains('dshwv-fade-out'), true, 'W2 无修改点遮罩应直接关闭')
  assert.notEqual(lastConfirm().style.display, 'flex', 'W2 无修改不应弹确认框')
  // 打开并取消 W2（未修改）后，W1 的未保存判定不应被规范化改动污染：点 W1 遮罩应直接关、不弹确认
  w1Mask.click(); await flushTicks()
  assert.equal(w1Mask.classList.contains('dshwv-fade-out'), true, '打开又取消 W2 后 W1 仍无修改，点遮罩应直接关')
  assert.notEqual(lastConfirm().style.display, 'flex', 'W1 不应因打开过 W2 而误弹确认框')
  // 重新打开 W1/W2，改「泡泡自动关闭」勾选制造修改，再点遮罩 → 弹确认
  bubbleOpenBtn.click(); await flushTicks(8)
  const chip2 = w1Mask.querySelectorAll('.dshwv-bubchip').find((b) => String(b.textContent || '').indexOf('首次点击') >= 0)
  assert.ok(chip2, '重开 W1 后应有首次点击内容入口')
  chip2.click(); await flushTicks()
  const autoRow = w2Mask.querySelectorAll('.dshwv-autoclose')[0]
  assert.ok(autoRow, 'W2 应有泡泡自动关闭控件')
  const autoChk = autoRow.querySelectorAll('.dshwv-check')[0]
  assert.ok(autoChk, 'W2 自动关闭应有勾选框')
  // 桩的 click() 不自动派发 change；按浏览器顺序改 checked 后手动派发 change
  autoChk.checked = !autoChk.checked
  autoChk.dispatchEvent({ type: 'change', target: autoChk, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  w2Mask.click(); await flushTicks()
  const confirmMask = lastConfirm()
  assert.equal(confirmMask.style.display, 'flex', 'W2 有修改点遮罩应弹确认框')
  assert.equal(w2Mask.classList.contains('dshwv-fade-out'), false, '确认前 W2 不应关闭')
  const confirmYes = confirmMask.querySelectorAll('button').find((b) => b.textContent === '确定' || b.textContent === '删除')
  confirmYes.click(); await flushTicks()
  assert.equal(w2Mask.classList.contains('dshwv-fade-out'), true, '确认放弃后 W2 应关闭')
  handle.dispose()
})

test('kernel-dom: v0.8 W2 切换 左右栏 后未保存修改与取消范围覆盖整步（评审 P1-2）', async () => {
  const env = createEnv({routes:{'bubble.json':{ok:true,config:{items:[
    {kind:'normal'}, {kind:'columns',options:[{item:{kind:'normal'}},{item:{kind:'custom',modules:[]}}],cuts:[50]}
  ]}}}})
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const lastConfirm = () => {
    const arr = env.host.querySelectorAll('.dshwv-confirmmask')
    return arr[arr.length - 1]
  }
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  menuBtn.click(); await flushTicks()
  const bubbleOpenBtn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '按压泡泡设置')
  bubbleOpenBtn.click(); await flushTicks(8)
  const masks = env.host.querySelectorAll('.dshwv-bubmask')
  const w1Mask = masks[0]
  const w2Mask = masks[1]
  assert.equal(w1Mask.style.display, 'flex')
  // 第 2 次点击为分栏泡：W1 里直接显示「左侧」按钮
  const chip2 = w1Mask.querySelectorAll('.dshwv-bubchip').find((b) => String(b.textContent || '').indexOf('左侧') === 0)
  assert.ok(chip2, 'W1 应有分栏泡的左侧编辑入口')
  chip2.click(); await flushTicks()
  assert.equal(w2Mask.style.display, 'flex', 'W2 应打开编辑第2次点击')
  // 先验证未修改场景：从 A 切到 B 再点遮罩 → 不应误判脏（切换不能重置基线，也不能因规范化误报）
  const bClean = w2Mask.querySelectorAll('.dshwv-bubchip-btn').find((b) => String(b.textContent || '').indexOf('右侧') === 0)
  assert.ok(bClean, 'W2 应有 右侧切换按钮')
  bClean.click(); await flushTicks()
  w2Mask.click(); await flushTicks()
  assert.equal(w2Mask.classList.contains('dshwv-fade-out'), true, '未修改时切 左右栏 后点遮罩应直接关')
  assert.notEqual(lastConfirm().style.display, 'flex', '未修改切 左右栏 不应误弹确认')
  // 重新打开 A，修改后再切 B
  const chip2b = w1Mask.querySelectorAll('.dshwv-bubchip').find((b) => String(b.textContent || '').indexOf('左侧') === 0)
  assert.ok(chip2b)
  chip2b.click(); await flushTicks()
  // 修改 A 泡：切换自动关闭
  const aAuto = w2Mask.querySelectorAll('.dshwv-autoclose')[0]
  assert.ok(aAuto, 'W2 应有自动关闭控件')
  const aChk = aAuto.querySelectorAll('.dshwv-check')[0]
  aChk.checked = !aChk.checked
  aChk.dispatchEvent({ type: 'change', target: aChk, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  // 切到 右侧（不改 B）
  const bBtn = w2Mask.querySelectorAll('.dshwv-bubchip-btn').find((b) => String(b.textContent || '').indexOf('右侧') === 0)
  assert.ok(bBtn, 'W2 应有 右侧切换按钮')
  bBtn.click(); await flushTicks()
  assert.equal(w2Mask.style.display, 'flex')
  // 点遮罩：A 的修改仍未保存 → 应弹确认（旧实现切 B 时重置基线与快照，会误判无修改直接关）
  w2Mask.click(); await flushTicks()
  assert.equal(lastConfirm().style.display, 'flex', '切换 左右栏 后 A 的修改仍应判为有修改')
  assert.equal(w2Mask.classList.contains('dshwv-fade-out'), false, '确认前 W2 不应关闭')
  // 确认放弃 → 整步还原到首次打开 W2 前（A 的修改也丢弃）
  const yes = lastConfirm().querySelectorAll('button').find((b) => b.textContent === '确定' || b.textContent === '删除')
  yes.click(); await flushTicks()
  assert.equal(w2Mask.classList.contains('dshwv-fade-out'), true, '确认后 W2 关闭')
  // W1 不应残留未保存修改：点遮罩直接关、不弹确认
  w1Mask.click(); await flushTicks()
  assert.equal(w1Mask.classList.contains('dshwv-fade-out'), true, '放弃 W2 后 W1 不应残留未保存修改')
  handle.dispose()
})

test('kernel-dom: v0.8 遮罩关闭要求按下也在遮罩上；避让滚动条计入脏并可取消还原（评审 P1-1/P2-4）', async () => {
  const env = createEnv()
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const lastConfirm = () => {
    const arr = env.host.querySelectorAll('.dshwv-confirmmask')
    return arr[arr.length - 1]
  }
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  menuBtn.click(); await flushTicks()
  const snapOpenBtn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '自定义')
  snapOpenBtn.click(); await flushTicks()
  const snapMask = env.host.querySelector('.dshwv-snapmask')
  const snapCard = env.host.querySelector('.dshwv-snapwin')
  assert.equal(snapMask.style.display, 'flex')
  const gapChk = snapCard.querySelectorAll('.dshwv-check')[0]
  const gapInp = snapCard.querySelectorAll('.dshwv-number')[0]
  assert.ok(gapChk && gapInp, '吸附弹窗应有避让滚动条开关与宽度')
  assert.equal(gapChk.checked, false)
  // 在弹窗内按下、click 却落到遮罩（拖选文字/拖线/按住按钮拖出）→ 不应关闭、不应弹确认
  snapMask.dispatchEvent({ type: 'pointerdown', target: gapChk })
  snapMask.click(); await flushTicks()
  assert.equal(snapMask.classList.contains('dshwv-fade-out'), false, '按下在弹窗内时 click 遮罩不应关闭弹窗')
  assert.notEqual(lastConfirm().style.display, 'flex', '按下在弹窗内时不应弹确认')
  // 真正按在遮罩空白再 click → 无修改直接关
  snapMask.dispatchEvent({ type: 'pointerdown', target: snapMask })
  snapMask.click(); await flushTicks()
  assert.equal(snapMask.classList.contains('dshwv-fade-out'), true, '按下与 click 都在遮罩上应直接关闭')
  // 重新打开；只改避让滚动条 → 也计入有修改，点遮罩应弹确认
  snapOpenBtn.click(); await flushTicks()
  gapChk.checked = true
  gapChk.dispatchEvent({ type: 'change', target: gapChk, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  assert.equal(gapInp.disabled, false, '勾选后宽度输入可用')
  snapMask.click(); await flushTicks()
  assert.equal(lastConfirm().style.display, 'flex', '只改避让滚动条也应算有修改 → 弹确认')
  // 确认框点「取消」→ 弹窗保持；再点弹窗「取消」→ 确认放弃 → 避让滚动条还原为未勾选
  const confirmNo = lastConfirm().querySelectorAll('button').find((b) => b.textContent === '取消')
  confirmNo.click(); await flushTicks()
  assert.equal(snapMask.classList.contains('dshwv-fade-out'), false, '确认框取消后弹窗保持')
  const snapCancelBtn = snapCard.querySelectorAll('.dshwv-snapbtn').find((b) => b.textContent === '取消')
  snapCancelBtn.click(); await flushTicks()
  assert.equal(lastConfirm().style.display, 'flex', '弹窗取消按钮在有修改时也先确认')
  const yes = lastConfirm().querySelectorAll('button').find((b) => b.textContent === '确定' || b.textContent === '删除')
  yes.click(); await flushTicks()
  assert.equal(snapMask.classList.contains('dshwv-fade-out'), true, '确认放弃后关闭弹窗')
  snapOpenBtn.click(); await flushTicks()
  assert.equal(gapChk.checked, false, '取消后避让滚动条应还原为未勾选')
  assert.equal(gapInp.disabled, true, '还原后宽度输入应重新置灰')
  handle.dispose()
})

test('kernel-dom: v0.8 W1 旧 kind:random（无 entries）打开不误判脏，点遮罩直接关（评审 P2-3）', async () => {
  const env = createEnv({
    routes: {
      'bubble.json': { ok: true, v: 2, items: [{ kind: 'random' }], lib: {}, frames: [], defaultFrameId: '', tapAdvance: false },
    },
  })
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const lastConfirm = () => {
    const arr = env.host.querySelectorAll('.dshwv-confirmmask')
    return arr[arr.length - 1]
  }
  const menuBtn = env.host.querySelector('.dshwv-menu-btn')
  menuBtn.click(); await flushTicks()
  const bubbleOpenBtn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '按压泡泡设置')
  bubbleOpenBtn.click(); await flushTicks(8)
  const w1Mask = env.host.querySelectorAll('.dshwv-bubmask')[0]
  assert.equal(w1Mask.style.display, 'flex', '自定义泡泡窗口应打开')
  w1Mask.click(); await flushTicks()
  assert.equal(w1Mask.classList.contains('dshwv-fade-out'), true, '旧随机步骤渲染补齐 entries 后不应被误判为有修改')
  assert.notEqual(lastConfirm().style.display, 'flex', '未修改不应弹确认框')
  handle.dispose()
})

// ===== v0.9：bongo 式磁吸 / 紧跟随 / 首帧原位出现 =====
function fireNamedTimer(env, ms) {
  const e = [...env.state.timers.entries()].find(([, t]) => t.ms === ms)
  if (!e) return false
  env.state.timers.delete(e[0])
  e[1].fn()
  return true
}
function fireNamedInterval(env, ms) {
  const e = [...env.state.intervals.entries()].find(([, t]) => t.ms === ms)
  if (!e) return false
  e[1].fn()
  return true
}
function flushRafs(env) {
  for (const [id, fn] of [...env.state.rafs.entries()]) {
    env.state.rafs.delete(id)
    try { fn() } catch { /* ignore */ }
  }
}
// v0.11：弹簧动画按帧推进（桩里的 rAF 要手动喂时间戳）；跑完所有在途 rAF 直到静止
function settleSpring(env, steps = 300) {
  let t = 100000
  for (let i = 0; i < steps && env.state.rafs.size; i++) {
    const list = [...env.state.rafs.entries()]
    env.state.rafs.clear()
    t += 16.7
    for (const [, fn] of list) { try { fn(t) } catch { /* ignore */ } }
  }
}
function patchRootRect(env, root) {
  root.getBoundingClientRect = () => {
    const l = parseFloat(root.style.left) || 0
    const t = parseFloat(root.style.top) || 0
    return { left: l, top: t, right: l + 120, bottom: t + 120, width: 120, height: 120, x: l, y: t, toJSON() { return {} } }
  }
}
async function triggerSnapCheck(env) {
  const mb = env.host.querySelector('.dshwv-menu-btn')
  mb.click()
  await flushTicks()
  env.doc.dispatchEvent({ type: 'pointerdown', target: env.body, button: 0, pointerType: 'mouse', clientX: 5, clientY: 5, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
}

test('kernel-dom: stable card follow reuses candidates and unrelated mutations do not rescan', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, {left:300,top:0,width:1140,height:900})
  addRectFixture(env, { 'data-composer-card': '' }, {left:300,top:700,width:1120,height:120})
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({v:2,hAnchor:'right',hDist:20,vAnchor:'cardTop',vFallback:'top',vDist:580}))
  const orig = env.doc.querySelectorAll
  let scans = 0
  env.doc.querySelectorAll = sel => { if (sel.includes('data-composer-card')) scans++; return orig(sel) }
  const kernel = env.load()
  const handle = kernel.mount(env.host,{force:true})
  await flushTicks()
  fireNamedTimer(env,140)
  settleSpring(env)
  const before = scans
  assert.ok(before > 0)
  addRectFixture(env, {class:'message'}, {left:0,top:0,width:10,height:10})
  for (let i=0; i<20; i++) { fireNamedInterval(env,50); flushRafs(env) }
  assert.equal(scans,before)
  addRectFixture(env, { 'data-composer-card': '' }, {left:300,top:610,width:1120,height:120})
  settleSpring(env)
  assert.equal(scans,before+1)
  assert.equal(kernel.widget.getState().position.top,490)
  handle.dispose()
})

test('kernel-dom: v0.11 首帧先隐藏、140ms 后原位显示；RO/50ms 探针触发后走弹簧平滑跟随（bongo 同款，不再靠 CSS 过渡）', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  const card = addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'right', hDist: 20, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(root.style.visibility, 'hidden', '首帧应隐藏，等配置/锚点/卡片稳定')
  assert.equal(kernel.widget.getState().revealed, false)
  assert.equal(root.style.top, '580px', '隐藏期间已按卡片上沿算好最终位置')
  assert.ok(fireNamedTimer(env, 140), '应登记 140ms 延迟出现定时器（bongo initialReveal）')
  assert.equal(root.style.visibility, '', '140ms 后原位显示')
  assert.equal(kernel.widget.getState().revealed, true)
  assert.equal(root.style.top, '580px', '显示时仍在原位，不播放从默认位置滑来的过渡')
  // v0.17：reveal 用 .dshwv-noflipanim 类抑制 img/pop 的翻转过渡；rAF 里去掉该类
  assert.equal(root.classList.contains('dshwv-noflipanim'), true, '显示前先挂 noflipanim（首帧不播翻转过渡）')
  flushRafs(env)
  assert.equal(root.classList.contains('dshwv-noflipanim'), false, '显示后去掉 noflipanim（恢复翻转过渡）')
  const ro = env.state.observers.find((o) => o.targets && o.targets.includes(env.doc.documentElement))
  assert.ok(ro && ro.active, '应建立 ResizeObserver 并观察 documentElement')
  assert.ok(ro.targets.includes(card), 'ResizeObserver 应观察当前活动卡片')
  // 模拟任务条/输入框长高：卡片上沿 700→640、高 120→160；RO 回调内算出新目标（不等下一帧/1s）
  card.getBoundingClientRect = () => ({ left: 300, top: 640, right: 1420, bottom: 800, width: 1120, height: 160, x: 300, y: 640, toJSON() { return {} } })
  ro.cb()
  assert.equal(kernel.widget.getState().position.top, 520, 'RO 回调内应把目标更新为 640-120=520')
  assert.equal(root.style.top, '580px', '目标一变先不瞬移：交给弹簧逐帧追（平滑跟随）')
  assert.ok(env.state.rafs.size > 0, '应已调度弹簧 rAF 帧')
  settleSpring(env)
  assert.equal(root.style.top, '520px', '弹簧跑完后落到 640-120=520')
  assert.equal(env.state.rafs.size, 0, '弹簧收敛后不再留 rAF')
  // 探针兜底：无 RO 回调（如纯样式/transform 变化）时，50ms 探针也能跟上
  card.getBoundingClientRect = () => ({ left: 300, top: 620, right: 1420, bottom: 740, width: 1120, height: 120, x: 300, y: 620, toJSON() { return {} } })
  assert.ok(fireNamedInterval(env, 50), '应有 50ms 卡片探针（bongo 50ms）')
  settleSpring(env)
  assert.equal(root.style.top, '500px', '50ms 探针应跟上卡片上沿 620 → 500')
  assert.equal(kernel.widget.getState().position.v, 'cardTop')
  assert.ok(env.state.observers.some((o) => o.active), '应建立 MutationObserver 等布局观察器')
  handle.dispose()
})

test('kernel-dom: v0.9 卡片锚点未就绪时不提前显示（140ms 到点仍等卡片出现，避免先显示再跳）', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'right', hDist: 20, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(root.style.visibility, 'hidden')
  assert.equal(root.style.top, '580px', '隐藏期间暂按回退位置排布')
  assert.ok(fireNamedTimer(env, 140), '应登记 140ms 延迟出现定时器')
  assert.equal(root.style.visibility, 'hidden', '卡片锚点尚未解析：140ms 到点也不应显示在回退位置')
  assert.ok([...env.state.timers.values()].some((t) => t.ms === 80), '应继续等卡片（80ms 重试）')
  // 卡片出现时上沿在 660（与回退 top 580 不同）→ 显示前应先落到 660-120=540，再显示
  addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 660, width: 1120, height: 120 })
  assert.ok(fireNamedTimer(env, 80), '卡片出现后应触发原位显示')
  assert.equal(root.style.visibility, '', '卡片就绪后显示')
  assert.equal(root.style.top, '540px', '显示前已按当前卡片上沿落到 540，不会先出现在 580 再跳')
  handle.dispose()
})

test('kernel-dom: v0.9 对话界面边界锚点未就绪时不提前显示（等真实对话界面出现再原位显示）', async () => {
  const env = createEnv()
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'chatLeft', hDist: 4, hFallback: 'left', hFallbackDist: 4, vAnchor: 'top', vDist: 300 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(root.style.visibility, 'hidden')
  assert.ok(fireNamedTimer(env, 140))
  assert.equal(root.style.visibility, 'hidden', '真实对话界面未出现前不应先按视口回退位置显示')
  assert.ok([...env.state.timers.values()].some((t) => t.ms === 80), '应继续等对话界面（80ms 重试）')
addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 800, height: 900 })
assert.ok(fireNamedTimer(env, 80))
assert.equal(root.style.visibility, '', '对话界面出现后显示')
assert.equal(root.style.left, '300px', '显示前已按对话界面左边界（贴边 0 间隙）落位')
assert.equal(root.style.top, '300px')
handle.dispose()
})

test('kernel-dom: v0.9 bongo 磁吸：上沿中心点最优先 + 卡片相对横向锚点随卡片宽度/位置变化', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  const card = addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  // 图像中心 860（卡片中心）、盒底 700（卡片上沿）→ 应命中上沿中心点；初始位置略有偏差（775/580）
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 775, vAnchor: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  patchRootRect(env, root)
  await triggerSnapCheck(env)
  settleSpring(env)
  let st = kernel.widget.getState()
  assert.equal(st.position.v, 'cardTop', '上沿中心点归为 cardTop 锚点')
  assert.ok(st.position.cardH && st.position.cardH.mode === 'ratio' && Math.abs(st.position.cardH.value - 0.5) < 0.02, '卡片中心点应记 ratio≈0.5 横向锚点')
  // v0.17：碰撞箱=角色盒 → 盒中心 = 图像中心；未翻时 left = 860 - 120/2 = 800
  assert.ok(Math.abs(parseFloat(root.style.left) - (860 - 120 / 2)) < 1.5, '角色盒中心应对齐卡片中心 860（left=800）')
  assert.equal(root.style.top, '580px')
  // 卡片宽度/位置变化：left 200、width 1240 → 中心 820；上沿 680
  card.getBoundingClientRect = () => ({ left: 200, top: 680, right: 1440, bottom: 780, width: 1240, height: 100, x: 200, y: 680, toJSON() { return {} } })
  assert.ok(fireNamedInterval(env, 50))
  await flushTicks()
  settleSpring(env)
  st = kernel.widget.getState()
  assert.equal(root.style.top, '560px', '卡片上沿变 680 后应紧跟（680-120）')
  assert.ok(Math.abs(parseFloat(root.style.left) - (820 - 120 / 2)) < 1.5, '角色盒中心应随卡片相对锚点跟到新中心 820（left=760）')
  handle.dispose()
})

test('kernel-dom: v0.9/v0.11 bongo 磁吸：视口四边 + 对话界面左右边界（v0.11 起左右贴边 0 间隙）与下边界偏置', async () => {
  async function snapAt(opts) {
    const env = createEnv()
    if (opts.chat !== false) addRectFixture(env, { 'data-conversation-region': 'chat' }, opts.chat || { left: 300, top: 0, width: 800, height: 900 })
    env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: opts.left, vAnchor: 'top', vDist: opts.top }))
    const kernel = env.load()
    const handle = kernel.mount(env.host, { force: true })
    await flushTicks()
    const root = env.sandbox.__dshWhaleRoot
    patchRootRect(env, root)
    await triggerSnapCheck(env)
    settleSpring(env)
    const st = kernel.widget.getState()
    const res = { left: parseFloat(root.style.left), top: parseFloat(root.style.top), st, env, handle }
    return res
  }
  // 对话界面 300..1100（右侧 1100 与视口 1440 不同 → chatLeft/chatRight 都参与）
  let r = await snapAt({ left: 310, top: 300 })
  assert.equal(Math.round(r.left), 300, '对话界面左边界：贴边 300（v0.11 起不再留 4px 空隙）')
  assert.equal(r.st.position.h, 'chatLeft')
  r.handle.dispose()
  r = await snapAt({ left: 970, top: 300 })
  assert.equal(Math.round(r.left), 980, '对话界面右边界：1100 - 120 = 980（贴边）')
  assert.equal(r.st.position.h, 'chatRight')
  r.handle.dispose()
  // 底边偏置：盒底 880 距视口底 20；左侧 500 不近任何竖边 → 吸下边界，top=780
  r = await snapAt({ left: 500, top: 760 })
  assert.equal(Math.round(r.top), 780, '视口下边界：top = 900 - 120 = 780')
  assert.equal(r.st.position.v, 'bottom')
  r.handle.dispose()
  // 无对话界面（回退视口）：页面左边界 0（贴边）
  r = await snapAt({ chat: false, left: 10, top: 300 })
  assert.equal(Math.round(r.left), 0, '页面左边界 0（贴边；v0.11 起不再 4px）')
  assert.equal(r.st.position.h, 'left')
  assert.equal(r.st.position.hOff, 0)
  r.handle.dispose()
  // 无对话界面：页面右边界 vw-120 = 1320（贴边）
  r = await snapAt({ chat: false, left: 1310, top: 300 })
  assert.equal(Math.round(r.left), 1320, '页面右边界 1320（贴边）')
  assert.equal(r.st.position.h, 'right')
  assert.equal(r.st.position.hOff, 0)
  r.handle.dispose()
})

test('kernel-dom: v0.9 size.json 读取失败仍按保存锚点原位显示（不先在默认右下角出现再跳）', async () => {
  const env = createEnv({ sizeMode: 'reject' })
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 775, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(root.style.visibility, 'hidden', '配置失败也先等 140ms 稳定')
  assert.equal(root.style.top, '580px', '初始化已按保存的卡片上沿锚点（580）排布，不是默认下边界 780')
  assert.equal(root.style.left, '775px')
  assert.ok(fireNamedTimer(env, 140), '失败路径也应调度延迟出现')
  assert.equal(root.style.visibility, '', '失败路径仍原位显示')
  assert.equal(root.style.top, '580px', '显示在保存的吸附位，不闪到默认右下角')
  assert.equal(kernel.widget.getState().position.v, 'cardTop')
  handle.dispose()
})

test('kernel-dom: v0.9 size.json 挂起时 1800ms 兜底也按保存锚点原位显示', async () => {
  const env = createEnv({ sizeMode: 'pending' })
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 775, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(root.style.visibility, 'hidden')
  assert.equal(root.style.top, '580px', '配置未到也已按保存锚点排布')
  assert.ok(fireNamedTimer(env, 1800), '配置挂起应有 1800ms 兜底定时器')
  assert.ok(fireNamedTimer(env, 140), '兜底后仍走 140ms 稳定延迟')
  assert.equal(root.style.visibility, '', '配置挂起也能显示')
  assert.equal(root.style.top, '580px', '兜底显示仍在保存的吸附位')
  assert.equal(kernel.widget.getState().position.v, 'cardTop')
  handle.dispose()
})

test('kernel-dom: v0.9 卡片锚点长期未就绪：2200ms 截止后按回退位置显示，不永久隐藏；卡片出现后自动贴回', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'right', hDist: 20, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(root.style.visibility, 'hidden')
  assert.ok(fireNamedTimer(env, 140))
  assert.equal(root.style.visibility, 'hidden', '卡片未出现先等待')
  assert.ok([...env.state.timers.values()].some((t) => t.ms === 80))
  assert.ok(fireNamedTimer(env, 2200), '应有最长等待 2200ms 截止定时器（不能无限隐藏）')
  assert.equal(root.style.visibility, '', '到点按回退位置显示，不永久隐藏')
  assert.equal(root.style.top, '580px')
  assert.equal(kernel.widget.getState().position.v, 'cardTop', '显示后仍保留卡片锚点期望')
  // 卡片出现：50ms 探针跟随贴回当前上沿（660 - 120 = 540）
  addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 660, width: 1120, height: 120 })
  assert.ok(fireNamedInterval(env, 50))
  settleSpring(env)
  assert.equal(root.style.top, '540px', '卡片出现后自动贴回当前卡片上沿')
  handle.dispose()
})

test('kernel-dom: v0.9/v0.11 已显示后对话界面暂不可用不跳到视口边；回来贴回新的 chat 边界（v0.11：贴边）', async () => {
  const env = createEnv()
  const chat = addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 800, height: 900 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'chatLeft', hDist: 4, hFallback: 'left', hFallbackDist: 304, vAnchor: 'top', vDist: 300 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.ok(fireNamedTimer(env, 140))
  assert.equal(root.style.visibility, '')
  assert.equal(root.style.left, '300px')
  // 对话界面暂时消失（切走/卸载）
  chat.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() { return {} } })
  assert.ok(fireNamedInterval(env, 50))
  assert.equal(root.style.left, '300px', 'chat 暂不可用保留原位，不跳到视口左 0')
  assert.equal(kernel.widget.getState().position.h, 'chatLeft')
  await triggerSnapCheck(env)
  assert.equal(root.style.left, '300px', '关菜单也不按视口回退磁吸')
  assert.equal(kernel.widget.getState().position.h, 'chatLeft')
  // 对话界面回来且左边界变为 200
  chat.getBoundingClientRect = () => ({ left: 200, top: 0, right: 1000, bottom: 900, width: 800, height: 900, x: 200, y: 0, toJSON() { return {} } })
  assert.ok(fireNamedInterval(env, 50))
  settleSpring(env)
  assert.equal(root.style.left, '200px', 'chat 回来后贴回新的 chat.left（v0.11 贴边）')
  handle.dispose()
})

async function openSnapWin(env) {
  const mb = env.host.querySelector('.dshwv-menu-btn')
  mb.click(); await flushTicks()
  const btn = env.host.querySelectorAll('.dshwv-roleimport').find((b) => b.textContent === '自定义')
  btn.click(); await flushTicks()
  return env.host.querySelector('.dshwv-snapwin')
}

test('kernel-dom: v0.11 设置弹窗：吸附全局开关默认收起 + 瀑布流 9 项 + 比例翻转线 + 预览拖线/圆点（输入框上下沿不可拖）+ 重置', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 800, height: 900 })
  addRectFixture(env, { 'data-composer-card': '' }, { left: 320, top: 700, width: 760, height: 120 })
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const snapWin = await openSnapWin(env)
  assert.ok(snapWin, '应打开吸附与翻转设置')
  // 说明长文与档位单选已移除
  assert.equal(snapWin.querySelector('.dshwv-snaprulehint'), null, '菜单中不应再有吸附规则长说明')
  assert.equal(snapWin.querySelector('.dshwv-snapmodes'), null, '不应再有三档单选（比例翻转线/像素翻转线/关闭）')
  // 吸附全局开关：复用提示与音效设置的折叠入口
  const header = snapWin.querySelector('[data-snap-fold="global"]')
  assert.ok(header, '应有「吸附全局开关」折叠入口')
  const flipRowEl = snapWin.querySelector('.dshwv-snapfliprow')
  assert.ok(flipRowEl, '应有翻转线行')
  const winKids = [...snapWin.children]
  assert.ok(winKids.indexOf(flipRowEl) < winKids.indexOf(header), 'v0.12：翻转线（对话界面）排在吸附全局开关小节上面')
  assert.ok(winKids.indexOf(header) < winKids.indexOf(snapWin.querySelector('.dshwv-snapgrid')), '吸附全局开关小节排在预览上面')
  assert.equal(header.className, 'dshwv-menu-row', '复用 dshwvFoldEntry 的入口行样式')
  const headerChk = header.querySelector('.dshwv-check')
  assert.ok(headerChk && headerChk.checked === true, '全局开关默认勾选')
  const cands = snapWin.querySelector('.dshwv-snapcands')
  assert.ok(cands, '应有吸附点区域')
  const foldBody = cands.parentNode
  assert.equal(foldBody.getAttribute('data-open'), '0', 'v0.11：吸附全局开关小节默认收起')
  assert.equal(snapWin.querySelectorAll('.dshwv-snapcol').length, 0, '不再有固定的左右两列容器（改瀑布流）')
  assert.equal(cands.querySelectorAll('.dshwv-snapitem').length, 9, '9 个吸附点直接流进瀑布流容器')
  // 点入口行展开 → 小节内容出现（data-open=1）；再点收起
  header.click(); await flushTicks()
  assert.equal(foldBody.getAttribute('data-open'), '1', '点入口行展开吸附点小节')
  header.click(); await flushTicks()
  assert.equal(foldBody.getAttribute('data-open'), '0', '再点收起')
  header.click(); await flushTicks()
  assert.equal(foldBody.getAttribute('data-open'), '1', '再次展开，后续用例可见/可点')
  const labels = [...snapWin.querySelectorAll('.dshwv-snapitem')].map((r) => r.querySelector('.dshwv-snapitemlabel').textContent)
  assert.deepEqual(labels, ['输入框上边缘中点', '整体页面左侧', '整体页面右侧', '输入框上边缘', '输入框下边缘', '整体页面上边缘', '整体页面下边缘', '对话页面左侧', '对话页面右侧'], 'v0.12：输入框上边缘中点为第一个内容')
  for (const key of ['pageLeft', 'pageRight', 'pageTop', 'pageBottom', 'cardTop', 'cardBottom', 'chatLeft', 'chatRight', 'point']) {
    const item = snapWin.querySelector('.dshwv-snapitem[data-snap-item="' + key + '"]')
    assert.ok(item, '应有吸附点 ' + key)
    assert.equal(item.querySelector('.dshwv-check').checked, key !== 'pageTop', key + ' 默认勾选')
    const inp = snapWin.querySelector('.dshwv-snapnum[data-snap-key="' + key + '"]')
    assert.ok(inp, key + ' 应有独立范围输入框')
    assert.equal(inp.value, '36', key + ' 默认范围 36px')
    assert.equal(inp.min, '4')
    assert.equal(inp.max, '120')
  }
  // 只保留比例翻转线
  const fInp = snapWin.querySelector('.dshwv-snapfliprow .dshwv-snapnum')
  assert.ok(fInp, '应有翻转线数值框')
  assert.equal(fInp.value, '50')
  assert.equal(fInp.min, '0')
  assert.equal(fInp.max, '100')
  assert.equal(String(snapWin.querySelector('.dshwv-snapfliprow').textContent).includes('比例翻转线'), false, '不再有档位选项文字')
  // 预览：范围手柄（输入框上/下边缘除外）+ 上沿中心点 + 翻转线
  const pv = snapWin.querySelector('.dshwv-snappreview')
  assert.ok(pv.querySelector('.dshwv-snapchat') && pv.querySelector('.dshwv-snapcard'))
  assert.ok(pv.querySelector('.dshwv-snappoint'), '预览应画上沿中心点')
  assert.equal(pv.querySelectorAll('.dshwv-snaprange-handle').length, 6)
  for (const key of ['pageLeft', 'pageRight', 'pageBottom', 'chatLeft', 'chatRight', 'point']) {
    assert.ok(pv.querySelector('.dshwv-snaprange-handle[data-snap-key="' + key + '"]'), '预览应有 ' + key + ' 可拖手柄')
  }
  assert.equal(pv.querySelector('.dshwv-snaprange-handle[data-snap-key="cardTop"]'), null, '输入框上边缘在预览中不提供拖拽')
  assert.equal(pv.querySelector('.dshwv-snaprange-handle[data-snap-key="cardBottom"]'), null, '输入框下边缘在预览中不提供拖拽')
  assert.ok(pv.querySelector('.dshwv-snapcard'), '输入框轮廓/范围色块仍画出')
  assert.ok(pv.querySelector('.dshwv-snaphandle-flip[data-snap-key="F"]'), '翻转线手柄可拖')
  // 范围逐键输入不被中途夹写（3→36），change 才规范化
  const pL = snapWin.querySelector('.dshwv-snapnum[data-snap-key="pageLeft"]')
  pL.value = '3'; pL.dispatchEvent({ type: 'input', target: pL, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  assert.equal(pL.value, '3', '逐键输入 3 不应被立即改写成 4')
  pL.value = '36'; pL.dispatchEvent({ type: 'input', target: pL, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  assert.equal(pL.value, '36', '继续输入 6 应得到 36（不是 46）')
  pL.value = '0'; pL.dispatchEvent({ type: 'input', target: pL, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  assert.equal(pL.value, '0', '输入过程允许中间值 0')
  pL.dispatchEvent({ type: 'change', target: pL, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  assert.equal(pL.value, '4', 'change/blur 后规范化为最小 4')
  pL.value = '36'; pL.dispatchEvent({ type: 'input', target: pL, preventDefault() {}, stopPropagation() {} }); pL.dispatchEvent({ type: 'change', target: pL, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  // 拖动预览里的范围线：整体页面左侧 +5px（预览 210px 宽对应 1440 → +34.29px → 70）
  let hL = pv.querySelector('.dshwv-snaprange-handle[data-snap-key="pageLeft"]')
  hL.dispatchEvent({ type: 'pointerdown', clientX: 100, clientY: 100, pointerType: 'mouse', button: 0, buttons: 1, preventDefault() {}, stopPropagation() {} })
  env.doc.dispatchEvent({ type: 'pointermove', clientX: 105, clientY: 100, pointerType: 'mouse', buttons: 1, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  assert.equal(pL.value, '70', '向右拖 5px 预览线：36 + 5/(210/1440) ≈ 70px')
  env.doc.dispatchEvent({ type: 'pointerup', clientX: 105, clientY: 100, pointerType: 'mouse', preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  // 拖动翻转线：对话界面宽 800 → 预览宽 210；右移 10px → F + 10/(800×210/1440)×100 ≈ +8.57 → 59%
  const hF = pv.querySelector('.dshwv-snaphandle-flip')
  hF.dispatchEvent({ type: 'pointerdown', clientX: 100, clientY: 100, pointerType: 'mouse', button: 0, buttons: 1, preventDefault() {}, stopPropagation() {} })
  env.doc.dispatchEvent({ type: 'pointermove', clientX: 110, clientY: 100, pointerType: 'mouse', buttons: 1, preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  assert.equal(fInp.value, '59', '右拖翻转线 10px：F 从 50% 增到约 59%')
  env.doc.dispatchEvent({ type: 'pointerup', clientX: 110, clientY: 100, pointerType: 'mouse', preventDefault() {}, stopPropagation() {} })
  await flushTicks()
  // 单项开关：取消「对话页面左侧」→ 对应手柄消失；点文字再开 → 回来
  const cbRow = snapWin.querySelector('.dshwv-snapitem[data-snap-item="chatLeft"]')
  const cbChk = cbRow.querySelector('.dshwv-check')
  cbChk.checked = false; cbChk.dispatchEvent({ type: 'change', target: cbChk, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  assert.equal(pv.querySelector('.dshwv-snaprange-handle[data-snap-key="chatLeft"]'), null, '关闭的吸附点不画范围手柄/不参与吸附')
  cbRow.querySelector('.dshwv-snapitemlabel').click(); await flushTicks()
  assert.equal(cbChk.checked, true, '点名称可重新开启')
  assert.ok(pv.querySelector('.dshwv-snaprange-handle[data-snap-key="chatLeft"]'), '重新开启后手柄回来')
  // 吸附全局开关关闭：候选控件禁用/预览提示/无范围手柄，但翻转线仍可拖
  headerChk.checked = false; headerChk.dispatchEvent({ type: 'change', target: headerChk, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  assert.equal(cands.style.opacity, '.55', '全局关闭后候选区变淡')
  assert.equal(pL.disabled, true, '全局关闭后范围输入框禁用')
  assert.equal(cbChk.disabled, true, '全局关闭后候选勾选框禁用')
  assert.equal(fInp.disabled, false, '翻转线不受吸附全局开关影响')
  assert.equal(pv.querySelectorAll('.dshwv-snaprange-handle').length, 0, '全局关闭时不画范围手柄')
  assert.ok(pv.querySelector('.dshwv-snapoffnote'), '预览提示吸附已关闭（翻转仍生效）')
  assert.ok(pv.querySelector('.dshwv-snaphandle-flip'), '全局关闭后翻转线仍可拖')
  headerChk.checked = true; headerChk.dispatchEvent({ type: 'change', target: headerChk, preventDefault() {}, stopPropagation() {} }); await flushTicks()
  assert.equal(pL.disabled, false)
  assert.equal(pv.querySelectorAll('.dshwv-snaprange-handle').length, 6)
  // 重置：9 项全开 36px、F=50、全局开
  const resetBtn = snapWin.querySelectorAll('.dshwv-snapbtn-no').find((b) => b.textContent === '重置')
  resetBtn.click(); await flushTicks()
  assert.equal(fInp.value, '50', '重置 F=50')
  assert.equal(pL.value, '36', '重置后该项范围 36')
  for (const key of ['pageLeft', 'pageRight', 'pageTop', 'pageBottom', 'cardTop', 'cardBottom', 'chatLeft', 'chatRight', 'point']) {
    assert.equal(snapWin.querySelector('.dshwv-snapnum[data-snap-key="' + key + '"]').value, '36', '重置后 ' + key + ' 范围 36')
    assert.equal(snapWin.querySelector('.dshwv-snapitem[data-snap-item="' + key + '"] .dshwv-check').checked, key !== 'pageTop')
  }
  assert.equal(headerChk.checked, true, '重置后全局开启')
  snapWin.querySelector('.dshwv-snapbtn-ok').click(); await flushTicks()
  const saved = JSON.parse(env.sandbox.localStorage.getItem('dshw-snap'))
  assert.equal(saved.v, 6)
  assert.equal(saved.enabled, true)
  assert.equal(saved.F, 50)
  assert.equal(saved.items.pageLeft.px, 36)
  assert.equal(saved.items.chatLeft.on, true)
  assert.equal(saved.range, undefined)
  assert.equal(saved.ratio, undefined)
  handle.dispose()
})

test('kernel-dom: v0.10 每项开关与范围独立生效（pageLeft：关闭/px4 不吸，px10 吸）；全局关闭则自由摆放且翻转仍生效', async () => {
  const defaults = () => ({
    v: 6, enabled: true, F: 50, items: {
      pageLeft: { on: true, px: 36 }, pageRight: { on: true, px: 36 }, pageTop: { on: true, px: 36 }, pageBottom: { on: true, px: 36 },
      cardTop: { on: true, px: 36 }, cardBottom: { on: true, px: 36 }, chatLeft: { on: true, px: 36 }, chatRight: { on: true, px: 36 }, point: { on: true, px: 36 },
    },
  })
  async function snapAtLeft(cfg) {
    const env = createEnv()
    env.sandbox.localStorage.setItem('dshw-snap', JSON.stringify(cfg))
    env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 10, vAnchor: 'top', vDist: 300 }))
    const kernel = env.load()
    const handle = kernel.mount(env.host, { force: true })
    await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  patchRootRect(env, root)
  await triggerSnapCheck(env)
  settleSpring(env)
  const res = { left: parseFloat(root.style.left), st: kernel.widget.getState(), env, handle }
  return res
}
// pageLeft 开启但范围 4px：盒左 10 距目标 0 = 10px > 4 → 不吸（其它候选也都不在 36px 内）→ 自由
let cfg = defaults(); cfg.items.pageLeft.px = 4
let r = await snapAtLeft(cfg)
assert.equal(Math.round(r.left), 10, 'pageLeft 范围 4px：10px 距离不吸，停在松手处')
assert.equal(r.st.position.h, null, '未吸任何候选 → 自由')
r.handle.dispose()
// pageLeft 范围 10px：10px ≤ 10 → 吸到页面左边缘 0（v0.11 贴边 0 间隙）
cfg = defaults(); cfg.items.pageLeft.px = 10
r = await snapAtLeft(cfg)
assert.equal(Math.round(r.left), 0, 'pageLeft 范围 10px：10px 距离吸到 0（贴边）')
assert.equal(r.st.position.h, 'left')
r.handle.dispose()
// pageLeft 关闭（px 仍 36）：即使 10px 也不吸
cfg = defaults(); cfg.items.pageLeft.on = false
  r = await snapAtLeft(cfg)
  assert.equal(Math.round(r.left), 10, 'pageLeft 关闭后不吸')
  assert.equal(r.st.position.h, null)
  r.handle.dispose()
  // 全局关闭：卡片锚点解除为自由；翻转仍按对话界面中线生效；卡片移动不再跟随
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  const card = addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 400, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  assert.equal(kernel.widget.getState().position.v, 'cardTop')
  assert.equal(root.style.top, '580px')
  assert.equal(root.classList.contains('dshwv-left'), true, '左侧位置：图像中心在对话界面中线左侧 → 翻转')
  const snapWin = await openSnapWin(env)
  const header = snapWin.querySelector('[data-snap-fold="global"]')
  const headerChk = header.querySelector('.dshwv-check')
  headerChk.checked = false; headerChk.dispatchEvent({ type: 'change', target: headerChk, preventDefault() {}, stopPropagation() {} }); await flushTicks()
snapWin.querySelector('.dshwv-snapbtn-ok').click(); await flushTicks()
settleSpring(env)
let st = kernel.widget.getState()
  assert.equal(st.position.h, null, '全局关闭：解除横向锚点')
  assert.equal(st.position.v, null, '全局关闭：解除卡片纵向锚点')
  assert.equal(root.style.left, '400px', '关闭后停在原地（自由）')
  assert.equal(root.style.top, '580px')
  assert.equal(root.classList.contains('dshwv-left'), true, '全局关闭后翻转仍生效')
  const saved = JSON.parse(env.sandbox.localStorage.getItem('dshw-snap'))
  assert.equal(saved.enabled, false)
  assert.equal(saved.F, 50)
  assert.equal(saved.items.cardTop.on, true, '全局关闭不清空各项开关/范围')
  assert.equal(saved.items.cardTop.px, 36)
  // 卡片再长高/上移：自由状态不跟随（50ms 探针触发也不动）
  card.getBoundingClientRect = () => ({ left: 300, top: 640, right: 1420, bottom: 760, width: 1120, height: 120, x: 300, y: 640, toJSON() { return {} } })
  assert.ok(fireNamedInterval(env, 50))
  await flushTicks()
  assert.equal(root.style.top, '580px', '全局关闭后卡片移动不再跟随（自由摆放）')
  assert.equal(root.classList.contains('dshwv-left'), true, '翻转仍生效')
  handle.dispose()
})

test('kernel-dom: v0.10 读档锚点指向已关闭的吸附点：自动解除为自由原地，不偷偷跟随（cardTop 关闭）', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  const card = addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  const items = {}
  for (const k of ['pageLeft', 'pageRight', 'pageTop', 'pageBottom', 'cardBottom', 'chatLeft', 'chatRight', 'point']) items[k] = { on: true, px: 36 }
  items.cardTop = { on: false, px: 36 }
  env.sandbox.localStorage.setItem('dshw-snap', JSON.stringify({ v: 6, enabled: true, F: 50, items }))
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 400, vAnchor: 'cardTop', vFallback: 'top', vDist: 580 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  const st = kernel.widget.getState().position
  assert.equal(root.style.top, '580px', '原地不动')
  assert.equal(root.style.left, '400px')
  assert.equal(st.v, null, 'cardTop 已关闭 → 只解除纵轴卡片锚点')
  assert.equal(st.h, 'left', '横轴 pageLeft 仍启用 → 保留左锚点（不连坐）')
  assert.equal(root.classList.contains('dshwv-left'), true, '解除锚点不影响翻转')
  card.getBoundingClientRect = () => ({ left: 300, top: 640, right: 1420, bottom: 760, width: 1120, height: 120, x: 300, y: 640, toJSON() { return {} } })
  assert.ok(fireNamedInterval(env, 50))
  await flushTicks()
  assert.equal(root.style.top, '580px', '自由后卡片上移不再跟随')
  handle.dispose()
})

test('kernel-dom: v0.10 按轴释放旧锚点：关 pageTop 保留整体/对话页面左锚；关 pageLeft 保留 top 锚（不连坐另一轴）', async () => {
  const keys = ['pageLeft', 'pageRight', 'pageTop', 'pageBottom', 'cardTop', 'cardBottom', 'chatLeft', 'chatRight', 'point']
  function cfgExcept(off) {
    const items = {}
    for (const k of keys) items[k] = { on: !off.includes(k), px: 36 }
    return { v: 6, enabled: true, F: 50, items }
  }
  async function boot(cfg, pos, withChat) {
    const env = createEnv()
    if (withChat) addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 800, height: 900 })
    env.sandbox.localStorage.setItem('dshw-snap', JSON.stringify(cfg))
    env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify(pos))
    const kernel = env.load()
    const handle = kernel.mount(env.host, { force: true })
    await flushTicks()
    return { root: env.sandbox.__dshWhaleRoot, st: kernel.widget.getState().position, handle }
  }
  // 仅 pageTop 关闭：左锚（整体页面左）保留，纵轴 top 释放；位置原地不动
  let r = await boot(cfgExcept(['pageTop']), { v: 2, hAnchor: 'left', hDist: 4, vAnchor: 'top', vDist: 300 }, false)
  assert.equal(r.st.h, 'left', '关 pageTop 不应连坐 pageLeft 横锚')
  assert.equal(r.st.v, null, 'pageTop 关闭 → 纵轴 top 释放')
assert.equal(r.root.style.left, '0px'); assert.equal(r.root.style.top, '300px')
r.handle.dispose()
  // 仅 pageTop 关闭 + chatLeft：对话页面左锚保留（不能被 pageTop 关闭连坐）
  r = await boot(cfgExcept(['pageTop']), { v: 2, hAnchor: 'chatLeft', hDist: 4, vAnchor: 'top', vDist: 300 }, true)
  assert.equal(r.st.h, 'chatLeft', '关 pageTop 不应连坐 chatLeft 横锚')
  assert.equal(r.st.v, null)
assert.equal(r.root.style.left, '300px'); assert.equal(r.root.style.top, '300px')
  r.handle.dispose()
  // 仅 pageLeft 关闭：纵轴 top 保留，横轴 left 释放
  r = await boot(cfgExcept(['pageLeft']), { v: 2, hAnchor: 'left', hDist: 4, vAnchor: 'top', vDist: 300 }, false)
  assert.equal(r.st.h, null, 'pageLeft 关闭 → 横轴 left 释放')
  assert.equal(r.st.v, 'top', '关 pageLeft 不应连坐 pageTop 纵锚')
assert.equal(r.root.style.left, '0px'); assert.equal(r.root.style.top, '300px')
  r.handle.dispose()
})

test('kernel-dom: body pointer notification skips transparent pixels inside the role', async () => {
  const env = createEnv()
  const create = env.doc.createElement
  env.doc.createElement = tag => {
    const el = create(tag)
    if (tag === 'canvas') el.getContext().getImageData = (x,y,w,h) => {
      const data=new Uint8ClampedArray(w*h*4)
      for(let i=0;i<w*h;i++) if(y+Math.floor(i/w)>=305) data[i*4+3]=255
      return { data }
    }
    return el
  }
  env.sandbox.Image = function () {
    return { naturalWidth:610, naturalHeight:610, set src(url) { setTimeout(() => this.onload?.(),0) } }
  }
  const kernel = env.load()
  const handle = kernel.mount(env.host,{force:true})
  await flushTicks()
  const img = env.sandbox.__dshWhaleRoot.querySelector('.dshwv-img')
  img.getBoundingClientRect = () => ({ left:100, top:200, width:120, height:120 })
  const presses = []
  env.sandbox.addEventListener('dshw:body-pointerdown', e => presses.push(e.detail.pointerId))
  // #366  即使下面是角色的实心像素，也不能截获其他插件的原生按钮。
  const foreign=env.doc.createElement('button')
  env.body.appendChild(foreign)
  const intercepted=[]
  for(const type of ['pointerdown','click','contextmenu','touchstart']){
    env.doc.dispatchEvent({type,target:foreign,button:0,pointerType:'mouse',pointerId:9,
      clientX:160,clientY:300,touches:[{identifier:1,clientX:160,clientY:300}],
      preventDefault(){intercepted.push(type)},stopPropagation(){intercepted.push(type)}})
  }
  assert.deepEqual(intercepted,[])
  env.sandbox.whalePet={send(){}}
  env.doc.elementFromPoint=()=>foreign
  assert.equal(kernel.desktopControl('hit',{x:160,y:300}),false)
  const shape=img.parentNode.children.find(el=>el.getAttribute('class')==='dshwv-hit').children[0]
  assert.equal(shape.getAttribute('d'),'M0 305H610V610H0Z')
  env.doc.elementFromPoint=()=>shape
  assert.equal(kernel.desktopControl('hit',{x:160,y:300}),true)
  env.doc.elementFromPoint=()=>foreign
  for (const [pointerId,clientY] of [[1,220],[2,300]]) {
    env.doc.dispatchEvent({ type:'pointerdown', target:img, button:0, pointerType:'mouse', pointerId,
      clientX:160, clientY, preventDefault(){}, stopPropagation(){} })
  }
  assert.deepEqual(presses,[2])
  env.doc.dispatchEvent({type:'pointerup',target:foreign,pointerId:9,clientX:160,clientY:300,
    preventDefault(){intercepted.push('up')},stopPropagation(){intercepted.push('up')}})
  assert.deepEqual(intercepted,[])
  assert.equal(kernel.desktopControl('hit',{x:0,y:0}),true,'另一个指针松开不结束原拖动')
  env.doc.dispatchEvent({type:'pointercancel',target:img,pointerId:2})
  assert.equal(kernel.desktopControl('hit',{x:0,y:0}),false,'取消拖动后恢复穿透')
  handle.dispose()
})

test('拖到桌面时原位渐隐，失去捕获及松手都不再回弹或改写原锚点',async()=>{
  const env=createEnv()
  const storage=env.sandbox.localStorage
  storage.setItem('dshw-pos',JSON.stringify({v:2,hAnchor:'left',hDist:360,vAnchor:'top',vDist:230}))
  const kernel=env.load()
  const handle=kernel.mount(env.host,{force:true})
  await flushTicks()
  const root=env.sandbox.__dshWhaleRoot
  patchRootRect(env,root)
  fireNamedTimer(env,140)
  settleSpring(env)
  assert.notEqual(root.style.visibility,'hidden')
  const shape=root.querySelector('.dshwv-img').parentNode.children.find(el=>el.getAttribute('class')==='dshwv-hit').children[0]
  const start=root.getBoundingClientRect()
  const saved=storage.getItem('dshw-pos')
  const pointer=(type,x,y,buttons)=>env.doc.dispatchEvent({type,target:shape,pointerType:'mouse',pointerId:7,
    button:0,buttons,clientX:x,clientY:y,preventDefault(){},stopPropagation(){}})
  pointer('pointerdown',start.left+60,start.top+60,1)
  pointer('pointermove',1439,899,1)
  assert.equal(kernel.desktopControl('dragging'),true)
  assert.match(root.style.transform,/translate3d/)
  const corner=root.style.transform
  assert.equal(kernel.desktopControl('freezeDrag',7),true)
  root.dispatchEvent({type:'lostpointercapture',target:root,pointerId:7})
  pointer('pointermove',120,140,1)
  pointer('pointerup',120,140,0)
  settleSpring(env)
  assert.equal(root.style.transform,corner)
  assert.notEqual(root.style.visibility,'hidden')
  kernel.desktopControl('away')
  assert.equal(root.style.visibility,'hidden')
  assert.equal(root.classList.contains('dshwv-dragging'),false)
  assert.equal(kernel.desktopControl('dragging'),false)
  assert.equal(root.style.transform,'')
  assert.deepEqual(root.getBoundingClientRect().left,start.left)
  assert.deepEqual(root.getBoundingClientRect().top,start.top)
  root.dispatchEvent({type:'lostpointercapture',target:root,pointerId:7})
  pointer('pointerup',1439,899,0)
  kernel.desktopControl('back')
  await flushTicks()
  settleSpring(env)
  assert.equal(root.style.visibility,'')
  assert.equal(root.getBoundingClientRect().left,start.left)
  assert.equal(root.getBoundingClientRect().top,start.top)
  assert.equal(storage.getItem('dshw-pos'),saved)
  handle.dispose()
})

test('kernel-dom: v0.12 四角吸附：横纵边界同时靠近 → 角吸附点（右下/左下/左上/右上）双轴锚定，拉宽窗口跟着右边缘走；只靠一轴仍是单轴', async () => {
  async function boot(pos, mutateCfg) {
    const env = createEnv()
    const cfg = { v: 6, enabled: true, F: 50, items: {} }
    for (const k of ['pageLeft', 'pageRight', 'pageTop', 'pageBottom', 'cardTop', 'cardBottom', 'chatLeft', 'chatRight', 'point']) cfg.items[k] = { on: true, px: 36 }
    if (mutateCfg) mutateCfg(cfg)
    env.sandbox.localStorage.setItem('dshw-snap', JSON.stringify(cfg))
    env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: pos.left, vAnchor: 'top', vDist: pos.top }))
    const kernel = env.load()
    const handle = kernel.mount(env.host, { force: true })
    await flushTicks()
    const root = env.sandbox.__dshWhaleRoot
    patchRootRect(env, root)
    await triggerSnapCheck(env)
    settleSpring(env)
    return { env, handle, root, st: kernel.widget.getState().position }
  }
  // 右下角：left=1315（距页右目标 1320 = 5px）、top=775（盒底 895，距下边 900 = 5px）→ 同时落在右/下吸附区内 → 角
  let r = await boot({ left: 1315, top: 775 })
  assert.equal(r.st.h, 'right', '右下角：保存右侧横向锚点（h=right）')
  assert.equal(r.st.v, 'bottom', '右下角：保存下侧纵向锚点（v=bottom）')
  assert.equal(r.root.style.left, '1320px', '右下角：贴右边 0 间隙')
  assert.equal(r.root.style.top, '780px', '右下角：贴下边 0 间隙')
  const saved = JSON.parse(r.env.sandbox.localStorage.getItem('dshw-pos'))
  assert.equal(saved.hAnchor, 'right', '落盘同时保存 right 横锚')
  assert.equal(saved.vAnchor, 'bottom', '落盘同时保存 bottom 纵锚')
  // 用户场景：拉宽窗口 → right 锚生效，挂件跟着右边缘一起走（以前只吸到下边界所以不动）
  r.env.sandbox.innerWidth = 1600
  r.env.sandbox.dispatchEvent(new r.env.sandbox.CustomEvent('resize'))
  await flushTicks()
  settleSpring(r.env)
  assert.equal(r.root.style.left, '1480px', '拉宽窗口到 1600 → 挂件贴新右边缘：1600 - 120')
  assert.equal(r.root.style.top, '780px', '仍贴下边')
  r.handle.dispose()
  // 左下角
  r = await boot({ left: 5, top: 775 })
  assert.equal(r.st.h, 'left'); assert.equal(r.st.v, 'bottom')
  assert.equal(r.root.style.left, '0px'); assert.equal(r.root.style.top, '780px')
  r.handle.dispose()
  // 左上角（上边界目标 y = max(4, 标题栏带) = 4）
  r = await boot({ left: 5, top: 5 })
  assert.equal(r.st.h, 'left'); assert.equal(r.st.v, 'top')
  assert.equal(r.root.style.left, '0px'); assert.equal(r.root.style.top, '4px')
  r.handle.dispose()
  // 右上角
  r = await boot({ left: 1315, top: 5 })
  assert.equal(r.st.h, 'right'); assert.equal(r.st.v, 'top')
  assert.equal(r.root.style.left, '1320px'); assert.equal(r.root.style.top, '4px')
  r.handle.dispose()
  // 只靠近右边界、纵向远离 → 单轴（h=right, v=null），不误判角
  r = await boot({ left: 1315, top: 600 })
  assert.equal(r.st.h, 'right'); assert.equal(r.st.v, null, '只靠近一轴不构成角')
  r.handle.dispose()
  // 关闭 pageBottom → 右下只吸右侧，不构成角（相邻任一边关掉，角也不生效）
  r = await boot({ left: 1315, top: 775 }, (cfg) => { cfg.items.pageBottom.on = false })
  assert.equal(r.st.h, 'right'); assert.equal(r.st.v, null, 'pageBottom 关闭 → 右下角不成立')
  assert.equal(r.root.style.left, '1320px'); assert.equal(r.root.style.top, '775px')
  r.handle.dispose()
})

test('kernel-dom: v0.12 吸附点指示只在靠近时渐显（is-near），四角落点出现并高亮；松手清空', async () => {
  const env = createEnv()
  // 桩里 Image 不会触发 onload → 命中图未就绪；让 probe 走 onerror → hitFailed=true → isWhaleHit 退回 img 矩形
  env.sandbox.Image = function () {
    const o = {}
    Object.defineProperty(o, 'src', { set() { setTimeout(function () { try { if (typeof o.onerror === 'function') o.onerror() } catch (err) {} }, 0) } })
    return o
  }
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 1315, vAnchor: 'top', vDist: 775 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  patchRootRect(env, root)
  const img = root.querySelector('.dshwv-img')
  img.getBoundingClientRect = () => ({ left: 0, top: 0, right: 2000, bottom: 2000, width: 2000, height: 2000, x: 0, y: 0, toJSON() { return {} } })
  const ev = (type, x, y, extra) => Object.assign({ type, target: img, button: 0, pointerType: 'mouse', clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} }, extra || {})
  const originalLeft = root.style.left
  const originalTop = root.style.top
  const pool = env.host.querySelectorAll('.dshwv-snapdot')
  assert.equal(pool.length,17)
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  await flushTicks()
  // 拖 4px：drag.moved = true → 在右下角同时靠近右/下边界 → 角吸附点出现并高亮
  env.doc.dispatchEvent(ev('pointermove', 1404, 854, { buttons: 1 }))
  await flushTicks()
  assert.equal(root.style.left,originalLeft)
  assert.equal(root.style.top,originalTop)
  assert.match(root.style.transform,/^translate3d\(/)
  const dot = (key) => env.host.querySelector('.dshwv-snapdot[data-snap-key="' + key + '"]')
  const dR = dot('pageRight'), dB = dot('pageBottom'), dL = dot('pageLeft'), dT = dot('pageTop')
  assert.ok(dR && dR.classList.contains('is-near'), '靠近右边界：pageRight 指示点 is-near（渐显）')
  assert.ok(dB && dB.classList.contains('is-near'), '靠近下边界：pageBottom 指示点 is-near')
  assert.ok(dL && !dL.classList.contains('is-near'), '远离的左边界指示点不加 is-near（CSS 基础 opacity:0 → 不显示）')
  assert.ok(dT && !dT.classList.contains('is-near'), '远离的上边界指示点不显示')
  const dC = dot('corner-viewport-right-viewport-bottom')
  assert.ok(dC, '右下角同时靠近 → 出现角吸附指示点')
  assert.ok(dC.classList.contains('is-near') && dC.classList.contains('is-active'), '角指示点命中：is-near + is-active')
  assert.equal(dR.classList.contains('is-active'), false, '命中角时单边指示点不高亮')
  // 移到中间（远离所有边界）→ 没有任何 is-near 点
  env.doc.dispatchEvent(ev('pointermove', 1004, 300, { buttons: 1 }))
  await flushTicks()
  assert.equal(env.host.querySelectorAll('.dshwv-snapdot.is-near').length, 0, '远离所有吸附点 → 没有渐显的点')
  // Release hides the pool, preserving node identity for subsequent drags.
  env.doc.dispatchEvent(ev('pointerup', 1004, 300))
  await flushTicks()
  assert.equal(root.style.transform,'')
  assert.equal(env.host.querySelector('.dshwv-snapdots').style.visibility,'hidden')
  assert.equal(dot('pageRight'),dR)
  assert.equal(env.host.querySelectorAll('.dshwv-snapdot').length,pool.length)
  const card = addRectFixture(env, {'data-composer-card':''}, {left:200,top:600,width:1000,height:120})
  settleSpring(env)
  let reads = 0
  const getRect = card.getBoundingClientRect
  card.getBoundingClientRect = () => { reads++; return getRect() }
  env.doc.dispatchEvent(ev('pointerdown',1004,300))
  reads = 0
  for (let i=1;i<=20;i++) env.doc.dispatchEvent(ev('pointermove',1004+i,300+i,{buttons:1}))
  assert.equal(reads,0,'steady drag uses cached card coordinates')
  assert.equal(dot('pageRight'),dR)
  const ro = env.state.observers.find(o=>o.targets?.includes(card))
  assert.ok(ro)
  ro.cb()
  assert.ok(reads>0)
  reads=0
  env.doc.dispatchEvent(ev('pointerup',1024,320))
  assert.ok(reads>0,'recheck geometry at drop')
  assert.equal(root.style.transform,'')
  handle.dispose()
})

test('kernel-dom: v0.13 主菜单=独立窗口：顶部标题栏可拖动、整块夹进视口（挂件贴顶也不顶出 DSH）、重开回自动落位', async () => {
  const env = createEnv()
  env.sandbox.localStorage.setItem('dshw-snap',JSON.stringify({v:6,enabled:true,F:50,items:{pageTop:{on:true,px:36}}}))
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: 200, vAnchor: 'top', vDist: 0 }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  patchRootRect(env, root)
  assert.equal(root.style.top, '0px', '挂件贴顶（top=0）')
  const mb = env.host.querySelector('.dshwv-menu-btn')
  mb.getBoundingClientRect = () => ({ left: 400, top: 0, right: 426, bottom: 26, width: 26, height: 26, x: 400, y: 0, toJSON() { return {} } })
  mb.click(); await flushTicks()
  const menu = env.host.querySelector('.dshwv-menu')
  assert.ok(menu.classList.contains('dshwv-menu-open'), '菜单已打开')
  const head = menu.querySelector('.dshwv-menuhead')
  assert.ok(head, '菜单有标题栏（拖动把手）')
  assert.equal(menu.children[0], head, '标题栏在菜单最上面')
  assert.ok(head.querySelector('.dshwv-menuhead-title') && head.querySelector('.dshwv-menuhead-close'), '标题 + 关闭按钮')
  const mRect = () => {
    const l = parseFloat(menu.style.left) || 0
    const t = parseFloat(menu.style.top) || 0
    return { left: l, top: t, right: l + 120, bottom: t + 120, width: 120, height: 120, x: l, y: t, toJSON() { return {} } }
  }
  menu.getBoundingClientRect = mRect
  assert.equal(menu.style.bottom, 'auto', '不再用 bottom 锚定（会顶出界面）')
  assert.equal(menu.style.left,'326px','翻转后优先在挂件右侧弹出')
  assert.equal(menu.style.top,'56px','侧边弹出不越过标题栏')
  assert.ok(parseFloat(menu.style.top) >= 56 && parseFloat(menu.style.top) + 120 <= 900 - 8, '整块菜单在视口内')
  assert.equal(menu.style.maxHeight, '560px', '最大高度 560（bongo 同款）')
  // 标题栏拖动：菜单单独移动，挂件不动
  const ev = (type, x, y, extra) => Object.assign({ type, button: 0, pointerType: 'mouse', clientX: x, clientY: y, target: head, preventDefault() {}, stopPropagation() {} }, extra || {})
  head.dispatchEvent(ev('pointerdown', 346, 66))
  env.doc.dispatchEvent(ev('pointermove', 396, 166, { target: env.doc }))
  await flushTicks()
  assert.equal(menu.style.left, '376px', '拖动后菜单右移 50')
  assert.equal(menu.style.top, '156px', '拖动后菜单下移 100')
  assert.ok(menu.classList.contains('dshwv-menu-dragging'), '拖动中无过渡')
  assert.equal(root.style.left, '200px', '拖动菜单不影响挂件位置')
  assert.equal(root.style.top, '0px')
  // 拖出视口外 → 仍被夹在视口内
  env.doc.dispatchEvent(ev('pointermove', 5000, -5000, { target: env.doc }))
  assert.equal(menu.style.left, '1312px', '左夹在 vw-8-mw = 1312')
  assert.equal(menu.style.top, '56px', '顶夹在安全区 56')
  env.doc.dispatchEvent(ev('pointerup', 5000, -5000, { target: env.doc }))
  await flushTicks()
  assert.equal(menu.classList.contains('dshwv-menu-dragging'), false, '松手结束拖动')
  // 开着菜单时窗口尺寸变化 → 重夹（用户位置保留）
  env.sandbox.innerWidth = 1000; env.sandbox.innerHeight = 500
  env.sandbox.dispatchEvent(new env.sandbox.CustomEvent('resize'))
  await flushTicks()
  assert.ok(parseFloat(menu.style.left) <= 1000 - 8 - 120, '窗口缩小后菜单仍夹在视口内')
  assert.ok(parseFloat(menu.style.top) >= 56 && parseFloat(menu.style.top) <= 500 - 8 - 120, '纵向也在视口内')
  assert.equal(menu.style.maxHeight, '436px', '窗口变矮 → 最大高度随视口收缩（500-56-8）')
  // 标题栏 × 关闭菜单；重开回到自动落位（不保留上次拖动位置，bongo 同款）
  menu.querySelector('.dshwv-menuhead-close').click(); await flushTicks()
  assert.equal(menu.classList.contains('dshwv-menu-open'), false, '标题栏 × 可关闭菜单')
  mb.click(); await flushTicks()
  assert.equal(menu.style.left, '326px', '重开回到挂件右侧')
  assert.equal(root.style.top, '4px', '关闭菜单时贴顶挂件吸到上边界 4px')
  assert.equal(menu.style.top, '56px', '重开仍避开标题栏')
  handle.dispose()
})

test('kernel-dom: v0.14 未打开过的角色/音效下拉在首次关菜单时不再闪现（dshwDropAnimClose 回归修复）；真打开过的仍正常渐隐', async () => {
  const env = createEnv()
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const mb = env.host.querySelector('.dshwv-menu-btn')
  const menu = env.host.querySelector('.dshwv-menu')
  const rolePanel = env.host.querySelector('.dshwv-rolelist')
  const audioPanel = env.host.querySelector('.dshwv-audiolist')
  assert.ok(rolePanel && audioPanel, '角色/音效下拉挂在视口层（position:fixed，未定位前在左上角）')
  assert.equal(rolePanel.style.display || '', '', '初始 inline display 为空（靠 CSS display:none 隐藏）')
  assert.equal(audioPanel.style.display || '', '', '音效下拉初始 inline display 也为空')
  const blankDown = () => env.doc.dispatchEvent({ type: 'pointerdown', target: env.body, button: 0, pointerType: 'mouse', clientX: 5, clientY: 5, preventDefault() {}, stopPropagation() {} })
  // 复现用户路径：刷新后第一次 打开菜单（角色/音效下拉从未打开）→ 点空白处关菜单
  mb.click(); await flushTicks()
  assert.ok(menu.classList.contains('dshwv-menu-open'), '菜单已打开')
  blankDown(); await flushTicks()
  assert.equal(menu.classList.contains('dshwv-menu-open'), false, '点空白处菜单收起')
  assert.equal(rolePanel.classList.contains('dshwv-fade-closing'), false, '未打开过的角色下拉不得播收起动画（否则左上角闪一下）')
  assert.equal(rolePanel.classList.contains('dshwv-rolelist-open'), false)
  assert.equal(rolePanel.style.display, 'none', '未打开过的角色下拉直接保持隐藏')
  assert.equal(audioPanel.classList.contains('dshwv-fade-closing'), false, '未打开过的音效下拉同样不闪')
  assert.equal(audioPanel.style.display, 'none', '音效下拉直接保持隐藏')
  // 跑掉所有在途的 120ms 定时器（含其它模块自己的）：未打开过的角色下拉也不应冒出收起动画
  while ([...env.state.timers.values()].some((t) => t.ms === 120)) fireNamedTimer(env, 120)
  await flushTicks()
  assert.equal(rolePanel.classList.contains('dshwv-fade-closing'), false, '没有为没打开过的角色下拉登记收起动画')
  assert.equal(rolePanel.style.display, 'none', '跑完定时器后仍保持隐藏')
  // 再次操作：同样不闪
  mb.click(); await flushTicks(); blankDown(); await flushTicks()
  assert.equal(rolePanel.classList.contains('dshwv-fade-closing'), false)
  assert.equal(rolePanel.style.display, 'none')
  // 真打开过角色下拉：关闭菜单时仍走原有的渐隐收起（从原位置淡出）
  mb.click(); await flushTicks()
  const roleBtn = env.host.querySelector('.dshwv-rolebtn')
  roleBtn.click(); await flushTicks()
  assert.ok(rolePanel.classList.contains('dshwv-rolelist-open'), '角色下拉已打开')
  assert.equal(rolePanel.style.display, 'block')
  blankDown(); await flushTicks()
  assert.ok(rolePanel.classList.contains('dshwv-fade-closing'), '打开过的角色下拉仍正常播放渐隐收起')
  assert.equal(rolePanel.style.display, 'block', '渐隐期间仍在原位置显示')
  while ([...env.state.timers.values()].some((t) => t.ms === 120)) fireNamedTimer(env, 120)
  await flushTicks()
  assert.equal(rolePanel.classList.contains('dshwv-fade-closing'), false)
  assert.equal(rolePanel.style.display, 'none', '渐隐结束 display:none')
  handle.dispose()
})

test('kernel-dom: 主菜单优先上方、其次左右、最后下方，按钮对齐和两侧优先级跟随翻转', async () => {
  async function boot(left, top, width=1440) {
    const env = createEnv()
    env.sandbox.innerWidth = width
    env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'left', hDist: left, vAnchor: 'top', vDist: top }))
    const kernel = env.load()
    const handle = kernel.mount(env.host, { force: true })
    await flushTicks()
    const root = env.sandbox.__dshWhaleRoot
    patchRootRect(env, root)
    const mb = env.host.querySelector('.dshwv-menu-btn')
    mb.getBoundingClientRect = () => {
      const x = left + (root.classList.contains('dshwv-left') ? 4 : 90)
      return { left:x, right:x+26, top:top+4, bottom:top+30, width:26, height:26 }
    }
    const menu = env.host.querySelector('.dshwv-menu')
    menu.offsetWidth = 320; menu.offsetHeight = 560; menu.scrollHeight = 560
    mb.click(); await flushTicks()
    assert.ok(menu.classList.contains('dshwv-menu-open'))
    const x=parseFloat(menu.style.left), y=parseFloat(menu.style.top)
    const m = { left:x, top:y, right:x+320, bottom:y+560, width:320, height:560 }
    const r = { left, top, right:left+120, bottom:top+120 }
    assert.ok(m.left>=8 && m.right<=width-8 && m.top>=56 && m.bottom<=892)
    assert.ok(m.left>=r.right || m.right<=r.left || m.top>=r.bottom || m.bottom<=r.top)
    handle.dispose()
    return {m, origin:menu.style.transformOrigin}
  }
  // 双侧和下方都足够时，默认向左，镜像后向右。
  assert.equal((await boot(490,0)).m.left,616)
  assert.equal((await boot(940,0)).m.left,614)
  // 上方有空间时仍然最优先，菜单外边缘与同侧按钮对齐。
  const mirrored = await boot(490,780)
  assert.equal(mirrored.m.top,214)
  assert.equal(mirrored.m.left,494)
  assert.equal(mirrored.origin,'bottom left')
  const normal = await boot(940,780)
  assert.equal(normal.m.top,214)
  assert.equal(normal.m.right,1056)
  assert.equal(normal.origin,'bottom right')
  // 只有窄视口左右都放不下时才向下展开。
  assert.equal((await boot(160,0,440)).m.top,126)
  assert.equal((await boot(200,400)).m.left,326)
  assert.equal((await boot(1100,400)).m.left,774)

})

test('kernel-dom: v0.15 闲置 1 分钟 AudioContext 被释放重建后，第一次点按仍能出声（旧 GainNode 跨 context 失效回归）', async () => {
  const fragResp = {
    ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
    json: () => Promise.resolve({ ok: true }),
    text: () => Promise.resolve(''), arrayBuffer: () => Promise.resolve(new ArrayBuffer(200)), clone() { return this },
  }
  const env = createEnv({
    routes: {
      'audio.json': {
        ok: true, active: 'duck',
        groups: [{ id: 'duck', name: '小黄鸭', preset: true, press: 'p1', release: 'r1' }],
        fragments: [{ id: 'p1', name: 'press', file: 'p1' }, { id: 'r1', name: 'release', file: 'r1' }],
      },
    },
  })
  // 片段音频用带 200 字节负载的假响应（默认 jsonResponse 的 arrayBuffer 只有 64 字节，会被判为无效音频）
  const origFetch = env.sandbox.fetch
  env.sandbox.fetch = function (input, init) {
    if (String(input || '').indexOf('audio-fragment') >= 0) return Promise.resolve(fragResp)
    return origFetch(input, init)
  }
  // 桩里 Image 不触发 onload → 让 probe 走 onerror → hitFailed=true → isWhaleHit 退回 img 矩形，才能模拟点按鲸鱼
  env.sandbox.Image = function () {
    const o = {}
    Object.defineProperty(o, 'src', { set() { setTimeout(function () { try { if (typeof o.onerror === 'function') o.onerror() } catch (err) {} }, 0) } })
    return o
  }
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  patchRootRect(env, root)
  const img = root.querySelector('.dshwv-img')
  img.getBoundingClientRect = () => ({ left: 0, top: 0, right: 2000, bottom: 2000, width: 2000, height: 2000, x: 0, y: 0, toJSON() { return {} } })
  const ev = (type, x, y) => ({ type, target: img, button: 0, pointerType: 'mouse', clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} })
  const audioWarns = () => env.state.logs.filter((l) => String(l[1]).indexOf('音频') >= 0).length
  // ① 首次点按：正常出声（旧 AudioContext 里建 GainNode）
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks()
  assert.ok(env.state.audioStarts.length >= 1, '首次点按应出声（有 BufferSource.start）')
  assert.equal(env.state.audio[env.state.audio.length - 1].state, 'running', '首次点按用的 AudioContext 是 running')
  const ctxA = env.state.audio[env.state.audio.length - 1]
  assert.ok(env.state.audioStarts.some((s) => s.ctx === ctxA), '首次点按的声音走 AudioContext A')
  // ② 模拟"长时间不管挂件"：静默满 1 分钟 → 定时器到点释放（suspend + close）AudioContext
  const ctxCount = env.state.audio.length
  assert.ok(fireNamedTimer(env, 60000), '应有 60s 静默释放 AudioContext 的定时器')
  assert.equal(ctxA.state, 'closed', '静默满 1 分钟后旧 AudioContext 应已 close')
  const startsBefore = env.state.audioStarts.length
  const warnsBefore = audioWarns()
  // ③ 再点按：dshwvAudio() 重建 AudioContext；GainNode 必须跟着新 context 重建，否则 src.connect(旧 gain) 抛
  //    InvalidAccessError → 静默无声（修复前正是如此；之后开关一次菜单重建 pressAudio 才恢复）
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks()
  assert.ok(env.state.audio.length > ctxCount, '应重建一个新的 AudioContext')
  const ctxB = env.state.audio[env.state.audio.length - 1]
  assert.notEqual(ctxB, ctxA)
  assert.ok(env.state.audioStarts.length > startsBefore, '重建后的第一次点按应能出声（新 context 上出现 BufferSource.start）')
  assert.ok(env.state.audioStarts.slice(startsBefore).every((s) => s.ctx === ctxB), '重建后的声音都使用新 AudioContext')
  assert.equal(env.state.logs.filter((l) => String(l[1]).indexOf('音频加载/解码失败') >= 0).length, warnsBefore, '不应出现音频起播失败告警（无跨 context connect 异常）')
  // ④ 再点一次也正常（GainNode 已缓存到新 context，不必每次重建）
  const startsBefore2 = env.state.audioStarts.length
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks()
  assert.ok(env.state.audioStarts.length > startsBefore2, '后续点按继续正常出声')
  assert.equal(env.state.audio.length, ctxCount + 1, '后续点按复用新 AudioContext，不再反复新建')
  handle.dispose()
})

test('kernel-dom: v0.16 连点挂件：强制余额刷新（?refresh=1）有 3s 最小间隔，点按音效/按压反馈不受影响', async () => {
  const fragResp = {
    ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
    json: () => Promise.resolve({ ok: true }),
    text: () => Promise.resolve(''), arrayBuffer: () => Promise.resolve(new ArrayBuffer(200)), clone() { return this },
  }
  const env = createEnv({
    routes: {
      'audio.json': {
        ok: true, active: 'duck',
        groups: [{ id: 'duck', name: '小黄鸭', preset: true, press: 'p1', release: 'r1' }],
        fragments: [{ id: 'p1', name: 'press', file: 'p1' }, { id: 'r1', name: 'release', file: 'r1' }],
      },
    },
  })
  const origFetch = env.sandbox.fetch
  env.sandbox.fetch = function (input, init) {
    if (String(input || '').indexOf('audio-fragment') >= 0) return Promise.resolve(fragResp)
    return origFetch(input, init)
  }
  env.sandbox.Image = function () {
    const o = {}
    Object.defineProperty(o, 'src', { set() { setTimeout(function () { try { if (typeof o.onerror === 'function') o.onerror() } catch (err) {} }, 0) } })
    return o
  }
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  patchRootRect(env, root)
  const img = root.querySelector('.dshwv-img')
  img.getBoundingClientRect = () => ({ left: 0, top: 0, right: 2000, bottom: 2000, width: 2000, height: 2000, x: 0, y: 0, toJSON() { return {} } })
  const whaleBody = root.querySelector('.dshwv-body')
  // vm 内可控时钟（Date.now）——用来跨过 3s 最小间隔，不必真的等 3 秒
  vm.runInContext('globalThis.__fakeNow = 5000000; Date.now = function () { return globalThis.__fakeNow }', env.sandbox)
  const forced = () => env.state.fetchCalls.filter((c) => c.rel === 'balance.json' && String(c.raw).indexOf('refresh=1') >= 0).length
  const ev = (type, x, y) => ({ type, target: img, button: 0, pointerType: 'mouse', clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} })
  const f0 = forced()
  // ① 第一次点按：应按原逻辑发一次强制刷新，并按原有音效/按压反馈
  const sound0 = env.state.audioStarts.length
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  assert.equal(whaleBody.style.transform, 'scaleY(0.88) scaleX(1.05)', '点按仍有按压挤压反馈（不受节流影响）')
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks(8)
  assert.equal(forced() - f0, 1, '第一次点按应发 1 次强制余额刷新（?refresh=1）')
  assert.ok(env.state.audioStarts.length > sound0, '第一次点按应有按压/松开音效')
  // ② 0.3s、0.6s 后连点：不再发强制刷新；但点按音效照常
  env.sandbox.__fakeNow = 5000300
  const sound1 = env.state.audioStarts.length
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  assert.equal(whaleBody.style.transform, 'scaleY(0.88) scaleX(1.05)', '被节流的点按仍有按压反馈')
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks(8)
  assert.equal(forced() - f0, 1, '0.3s 后连点：应被最小间隔节流（不发 ?refresh=1）')
  assert.ok(env.state.audioStarts.length > sound1, '被节流的点按仍有音效（不影响点按）')
  env.sandbox.__fakeNow = 5000600
  const sound2 = env.state.audioStarts.length
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks(8)
  assert.equal(forced() - f0, 1, '0.6s 后再次连点：仍被节流')
  assert.ok(env.state.audioStarts.length > sound2, '再次连点仍有点按音效')
  // ③ 满 3s 后：允许再发一次强制刷新
  env.sandbox.__fakeNow = 5003001
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks(8)
  assert.equal(forced() - f0, 2, '满 3s 后再点按 → 重新允许强制刷新')
  // ④ 紧接着（同毫秒）再点：再次被节流
  env.doc.dispatchEvent(ev('pointerdown', 1400, 850))
  env.doc.dispatchEvent(ev('pointerup', 1400, 850))
  await flushTicks(8)
  assert.equal(forced() - f0, 2, '刚刷新完再点：3s 内不再重复发强制刷新')
  handle.dispose()
})

test('kernel-dom: custom collision insets affect page edges only', async () => {
  const collisionBox = { enabled: true, left: 10, right: 10, top: 5, bottom: 25 }
  for (const card of [false, true]) {
    const env = createEnv({ routes: { 'roles.json': { ok: true, roles: [{ id: 'default', collisionBox }], active: 'default' } } })
    addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
    addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
    env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify(card
      ? { v: 2, hAnchor: 'card', cardXMode: 'ratio', cardXVal: 0.5, vAnchor: 'cardTop', vFallback: 'top', vDist: 0, pointSnap: true }
      : { v: 2, hAnchor: 'right', hDist: 0, vAnchor: 'bottom', vDist: 0 }))
    const kernel = env.load()
    const handle = kernel.mount(env.host, { force: true })
    await flushTicks()
    const st = kernel.widget.getState()
    assert.equal(st.position.left, card ? 800 : 1332)
    assert.equal(st.position.top, card ? 580 : 810)
    assert.equal(st.hit.w, 610)
    assert.equal(st.hit.h, 610)
    assert.equal(String(env.sandbox.__dshWhaleRoot.style.getPropertyValue('--dshw-by')), '-416')
    handle.dispose()
  }
})

test('kernel-dom: v0.17 非方角色：img load 测角色盒（610×400 → 300×610）→ applyPetLayout 变量、命中图 hitW×hitH、点吸附夹紧按角色盒', async () => {
  const env = createEnv()
  addRectFixture(env, { 'data-conversation-region': 'chat' }, { left: 300, top: 0, width: 1140, height: 900 })
  addRectFixture(env, { 'data-composer-card': '' }, { left: 300, top: 700, width: 1120, height: 120 })
  // 保存为「上沿中心点」卡片锚点：角色盒中心对齐卡片中心 860、盒底贴卡片上沿 700
  env.sandbox.localStorage.setItem('dshw-pos', JSON.stringify({ v: 2, hAnchor: 'card', cardXMode: 'ratio', cardXVal: 0.5, vAnchor: 'cardTop', vFallback: 'top', vDist: 0, pointSnap: true }))
  const kernel = env.load()
  const handle = kernel.mount(env.host, { force: true })
  await flushTicks()
  const root = env.sandbox.__dshWhaleRoot
  const img = root.querySelector('.dshwv-img')
  assert.ok(img, '应有角色图 img')
  // —— 默认 610×610：与 v0.16 兼容（根盒 120×120 → 点吸附 left=860-60=800、top=700-120=580；--dshw-k=120/610） ——
  let st = kernel.widget.getState()
  assert.equal(st.box.w, 610, '默认角色设计宽 610')
  assert.equal(st.box.h, 610, '默认角色设计高 610')
  assert.equal(st.hit.w, 610, '默认命中图宽 610')
  assert.equal(st.hit.h, 610, '默认命中图高 610')
  assert.equal(root.style.left, '800px', '默认方角色：点吸附 left = 860 - 60')
  assert.equal(root.style.top, '580px', '默认方角色：点吸附 top = 700 - 120')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-cwr')) - 610 / 1026) < 1e-9, '默认 --dshw-cwr = 610/1026')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-chr')) - 610 / 1026) < 1e-9, '默认 --dshw-chr = 610/1026')
  assert.equal(String(root.style.getPropertyValue('--dshw-bx')), '-416', '默认泡泡偏移 bx=-416（旧画布左上）')
  assert.equal(String(root.style.getPropertyValue('--dshw-by')), '-416', '默认泡泡偏移 by=-416（旧画布左上）')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-k')) - 120 / 610) < 1e-9, '默认 610 角色盒：--dshw-k = 根盒宽 / 610（旧版 120/1026 口径已按画布宽换算）')

  // 模拟真实浏览器的布局反馈：角色盒按 610×400 比例显示为 122×80
  function setRootBox(w, h) {
    root.offsetWidth = w
    root.offsetHeight = h
    root.getBoundingClientRect = () => {
      const l = parseFloat(root.style.left) || 0
      const t = parseFloat(root.style.top) || 0
      return { left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON() { return {} } }
    }
  }
  // —— 非方宽角色 610×400（根盒 122×80） ——
  setRootBox(122, 80)
  img.naturalWidth = 610
  img.naturalHeight = 400
  img.dispatchEvent({ type: 'load' })
  await flushTicks()
  st = kernel.widget.getState()
  assert.equal(st.box.w, 610, '宽角色设计宽 610（长边 610）')
  assert.equal(st.box.h, 400, '宽角色设计高 400')
  assert.equal(st.hit.w, 610, '命中图宽 = 角色设计宽 610')
  assert.equal(st.hit.h, 400, '命中图高 = 角色设计高 400（不再是 610×610）')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-cwr')) - 610 / 1026) < 1e-9, '--dshw-cwr = 610/1026')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-chr')) - 400 / 1026) < 1e-9, '--dshw-chr = 400/1026')
  assert.equal(String(root.style.getPropertyValue('--dshw-bx')), '-416', '610×400：bx=-416')
  assert.equal(String(root.style.getPropertyValue('--dshw-by')), '-626', '610×400：by=400-1026=-626')
  // 点吸附：角色盒中心 860 → left = 860 - 122/2 = 799；盒底贴卡片上沿 700 → top = 700 - 80 = 620
  assert.equal(root.style.left, '799px', '610×400：点吸附 left = 860 - 角色盒宽/2（122/2）')
  assert.equal(root.style.top, '620px', '610×400：卡片上沿吸附 top = 700 - 角色盒高 80')
  assert.equal(st.position.left, 799, 'state.left 与落位一致')
  assert.equal(st.position.top, 620, 'state.top 与落位一致')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-k')) - 122 / 610) < 1e-9, '610 宽角色盒：--dshw-k = 根盒宽/610 = 0.2')

  // —— 非方竖角色：自然 600×1220 → fit 300×610（长边 610）；根盒 60×122 ——
  setRootBox(60, 122)
  img.naturalWidth = 600
  img.naturalHeight = 1220
  img.dispatchEvent({ type: 'load' })
  await flushTicks()
  st = kernel.widget.getState()
  assert.equal(st.box.w, 300, '600×1220 → 角色设计宽 300')
  assert.equal(st.box.h, 610, '600×1220 → 角色设计高 610（长边 610）')
  assert.equal(st.hit.w, 300, '竖角色命中图宽 300')
  assert.equal(st.hit.h, 610, '竖角色命中图高 610')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-cwr')) - 300 / 1026) < 1e-9, '--dshw-cwr = 300/1026')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-chr')) - 610 / 1026) < 1e-9, '--dshw-chr = 610/1026')
  assert.equal(String(root.style.getPropertyValue('--dshw-bx')), '-726', '300×610：bx=300-1026=-726')
  assert.equal(String(root.style.getPropertyValue('--dshw-by')), '-416', '300×610：by=610-1026=-416')
  // 点吸附：中心 860 → left = 860 - 60/2 = 830；盒底贴 700 → top = 700 - 122 = 578
  assert.equal(root.style.left, '830px', '300×610：点吸附 left = 860 - 根盒宽/2（60/2）')
  assert.equal(root.style.top, '578px', '300×610：卡片上沿吸附 top = 700 - 根盒高 122')
  assert.equal(st.position.left, 830, 'state.left 与落位一致')
  assert.equal(st.position.top, 578, 'state.top 与落位一致')
  assert.ok(Math.abs(Number(root.style.getPropertyValue('--dshw-k')) - 60 / 300) < 1e-9, '300 宽角色盒：--dshw-k = 60/300 = 0.2')
  handle.dispose()
})


test('kernel-dom: 静音轻按复用本体变形，归属隔离保护手动按压', async () => {
  const {env,kernel}=bootMounted()
  const body=kernel.widget.getRoot().querySelector('.dshwv-body')
  const before=env.state.audioStarts.length
  assert.equal(kernel.widget.triggerPress({silent:true,light:true,source:'typing-hands'}),true)
  assert.equal(body.style.transform,'scaleY(0.96) scaleX(1.02)')
  assert.equal(kernel.widget.triggerRelease({source:'different-mod'}),false)
  assert.equal(body.style.transform,'scaleY(0.96) scaleX(1.02)')
  assert.equal(kernel.widget.triggerRelease({source:'typing-hands'}),true)
  assert.equal(body.style.transform,'scaleY(1) scaleX(1)')
  for(let i=0;i<20;i++) await Promise.resolve()
  assert.equal(env.state.audioStarts.length,before,'静音按下和松开均不应播放音效')
  kernel.widget.triggerPress()
  assert.equal(body.style.transform,'scaleY(0.88) scaleX(1.05)')
  assert.equal(kernel.widget.triggerPress({silent:true,light:true,source:'typing-hands'}),false)
  assert.equal(kernel.widget.triggerRelease({source:'typing-hands'}),false)
  assert.equal(body.style.transform,'scaleY(0.88) scaleX(1.05)')
  kernel.widget.triggerRelease()
  assert.equal(body.style.transform,'scaleY(1) scaleX(1)')
  kernel.unmount()
})

test('kernel-dom: 打字音效预热、四路轮播、短淡出和混音峰值保护', async () => {
  const env=createEnv()
  const stops=[], fades=[], starts=[], shapers=[]
  const AC=env.sandbox.AudioContext
  class TypingContext extends AC {
    currentTime=3
    createBufferSource() {
      const src=super.createBufferSource(), start=src.start
      src.start=(time,offset)=>{ starts.push({src,offset}); start() }
      src.stop=time=>stops.push({src,time})
      return src
    }
    createGain() {
      const g=super.createGain()
      g.gain.linearRampToValueAtTime=(value,time)=>fades.push({value,time})
      g.connect=target=>{ target.input=g }
      return g
    }
    createWaveShaper() {
      const shaper={connect(){}}
      shapers.push(shaper)
      return shaper
    }
  }
  env.sandbox.AudioContext=env.sandbox.webkitAudioContext=TypingContext
  const fetch=env.sandbox.fetch
  env.sandbox.fetch=(url,opts)=>String(url).includes('asset/hit.wav')
    ? Promise.resolve({ok:true,status:200,arrayBuffer:async()=>new ArrayBuffer(200)})
    : fetch(url,opts)
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const sel='builtin:hit', before=env.state.audioStarts.length
  kernel.widget.playSound({sel,warmOnly:true})
  await flushTicks(8)
  assert.equal(env.state.audioStarts.length,before)
  for(let i=0;i<4;i++) kernel.widget.playSound({sel,vol:1,polyphonic:true})
  assert.equal(env.state.audioStarts.length,before+4)
  assert.equal(stops.length,0)
  kernel.widget.playSound({sel,vol:1,polyphonic:true})
  assert.equal(env.state.audioStarts.length,before+5)
  assert.ok(starts.every(hit=>hit.offset===0))
  assert.deepEqual(stops,[{src:starts[0].src,time:3.004}])
  assert.deepEqual(fades,[{value:0,time:3.004}])
  assert.equal(shapers.length,1)
  const {curve,input}=shapers[0]
  const mix=x=>curve[Math.round((x*input.gain.value+1)*(curve.length-1)/2)]
  assert.ok(Math.abs(mix(.89)-.89)<.001)
  assert.ok(mix(3.56)<=1 && mix(3.56)>.9)
  assert.equal(mix(-3.56),-mix(3.56))
  kernel.unmount()
})

test('desktop: 输入框暂时卸载时保留回归点，新位置出现后更新',async()=>{
  const env=createEnv()
  const win=env.sandbox
  Object.assign(win,{screenX:120,screenY:40,outerWidth:win.innerWidth+16,outerHeight:win.innerHeight+44})
  const first=addRectFixture(env,{'data-composer-card':''},{left:300,top:700,width:800,height:110})
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  assert.equal(env.host.querySelector('.dshwv-menuhome'),null)
  const anchor=()=>({...kernel.desktopControl('anchor')})
  assert.deepEqual(anchor(),{x:828,y:784})
  first.remove()
  assert.deepEqual(anchor(),{x:828,y:784})
  addRectFixture(env,{'data-composer-card':''},{left:200,top:600,width:600,height:110})
  assert.deepEqual(anchor(),{x:628,y:684})
  kernel.unmount()
})

test('desktop: 标题栏可返回，Q 弹设置立即应用且不写入角色',async()=>{
  const env=createEnv()
  env.sandbox.whalePet={}
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  let home=0
  env.sandbox.addEventListener('dshw:desktop-home',()=>home++)
  env.host.querySelector('.dshwv-menuhome').click()
  assert.equal(home,1)
  const edits=[]
  const syncBounce=kernel.desktopControl('bouncePanel',{settings:{qMode:'custom',qLevel:5.5},commit:(key,value)=>edits.push([key,value])})
  assert.equal(kernel.desktopControl('bounce'),6)
  const panel=env.host.querySelector('.dshwv-desktop-q')
  const rows=Array.from(panel.parentNode.children)
  const sep=rows.findIndex(row=>row.classList.contains('dshwv-menu-sep'))
  assert.ok(sep>=2)
  assert.equal(rows[sep-2].children[0].textContent,'气泡全局开关')
  assert.equal(rows[sep-1].children[0].textContent,'隐藏菜单按钮')
  assert.equal(rows[sep+1],panel)
  assert.equal(panel.children[0].children[0].textContent,'桌面模式Q弹效果')
  assert.equal(panel.children[2].children[0].textContent,'横向晃动幅度')
  assert.equal(panel.children[3].children[0].textContent,'桌面反转选项')
  const flipped=()=>kernel.widget.getRoot().classList.contains('dshwv-left')
  const place=x=>kernel.desktopControl('place',{x:x*env.sandbox.innerWidth-50,y:100,width:100,height:100})
  place(.2);assert.equal(flipped(),true)
  place(.52);assert.equal(flipped(),true)
  place(.8);assert.equal(flipped(),false)
  place(.48);assert.equal(flipped(),false)
  syncBounce({flipMode:'always'});place(.8);assert.equal(flipped(),true)
  syncBounce({flipMode:'never'});place(.2);assert.equal(flipped(),false)
  syncBounce({qMode:'custom',qLevel:5.5})
  assert.equal(panel.querySelectorAll('.dshwv-comboqvalue').length,2)
  const level=panel.querySelector('.dshwv-comboqlevel').querySelector('input')
  const sway=panel.children[2].querySelector('input')
  assert.equal(kernel.desktopControl('sway'),100)
  assert.deepEqual([sway.min,sway.max,sway.step,sway.value],['0','20','1','10'])
  assert.deepEqual([level.min,level.max,level.step,level.value],['0','15','1','6'])
  for(const pct of [0,35,100,200]){
    syncBounce({qMode:'custom',qLevel:5.5,swayPct:pct})
    assert.equal(sway.value,String(Math.round(pct/10)))
    assert.equal(kernel.desktopControl('sway'),Math.round(pct/10)*10)
  }
  sway.value='16'
  sway.dispatchEvent({type:'input'})
  assert.equal(kernel.desktopControl('sway'),160)
  assert.equal(edits.length,0)
  sway.dispatchEvent({type:'change'})
  level.value='13'
  level.dispatchEvent({type:'input'})
  assert.equal(kernel.desktopControl('bounce'),13)
  level.dispatchEvent({type:'change'})
  const mode=panel.querySelector('select')
  mode.value='classic'
  mode.dispatchEvent({type:'change'})
  assert.equal(level.disabled,true)
  assert.equal(kernel.desktopControl('bounce'),10)
  assert.deepEqual(edits,[['swayPct',160],['qLevel',13],['qMode','classic']])
  assert.equal(kernel.desktopControl('sway'),160)
  assert.equal(kernel.desktopControl('settle',{value:.001,velocity:0}),0)
  assert.equal(kernel.desktopControl('settle',{value:.08,velocity:0}),.08)
  assert.ok(!env.state.fetchCalls.some(call=>/role(s|[-/])/.test(call.rel) && call.method!=='GET'))
  kernel.unmount()
})

async function reminderWindow(routes,reminders,clock=Date.now(),editorHooks=false) {
  const env=createEnv({routes,editorHooks})
  env.sandbox.Date=class extends Date { static now(){return clock} }
  if (reminders) env.sandbox.whalePet={}
  const kernel=env.load()
  kernel.mount(env.host,{force:true,reminders})
  await flushTicks()
  assert.deepEqual(env.state.errors,[])
  const tick=async(ms=1000)=>{
    for(const t of [...env.state.intervals.values()]) if(t.ms===ms) t.fn()
    await flushTicks()
    fireNamedTimer(env,30)
  }
  const snap=()=>JSON.parse(JSON.stringify(kernel.desktopControl('reminders')))
  return {env,kernel,tick,snap,advance:ms=>{clock+=ms},box:env.host.querySelector('.dshwv-pop')}
}

test('#403 恢复窗口时未执行的定时器立即结算，常驻泡泡可继续显示',async()=>{
  const p=await reminderWindow({},null,Date.now(),true)
  const h=p.env.sandbox.editorHooks
  h.timed(5000)
  p.advance(5100)
  p.env.sandbox.dispatchEvent({type:'focus'})
  assert.equal(h.isShown(),false)
  assert.equal(p.box.style.visibility,'hidden')
  h.timed(0)
  p.advance(60000)
  p.env.sandbox.dispatchEvent({type:'focus'})
  assert.equal(h.isShown(),true)
  assert.equal(p.box.style.visibility,'')
  p.kernel.unmount()
})
test('#397 无报价的远程模型只播放任务结束音，不弹零元提示',async()=>{
  const p=await reminderWindow({'last-turn.json':{ok:true,seq:421,turn:3,amount:0,soundOnly:true}},null,Date.now(),true)
  let n=0
  p.env.sandbox.editorHooks.watchTurnAudio(()=>n++)
  await p.tick();await p.tick()
  assert.equal(n,1)
  assert.equal(p.snap().items.length,0)
  p.kernel.unmount()
})
test('#398 自定义余额行不必关闭再打开即可刷新',async()=>{
  const p=await reminderWindow({},null,Date.now(),true), h=p.env.sandbox.editorHooks
  h.show({type:'balance',modelId:'relay'})
  h.updateModels([{id:'relay',balance:38,currency:'CNY'}])
  assert.ok(p.box.querySelectorAll('.dshwv-trow').some(el=>el.textContent.includes('38.00')))
  p.kernel.unmount()
})
test('打字轻按使用角色自定义弹簧，连续打字不会把目标锁在按下状态',async()=>{
  const p=await reminderWindow({},null,Date.now(),true),h=p.env.sandbox.editorHooks
  h.configureQ({mode:'custom',level:0})
  assert.equal(p.kernel.desktopControl('typingImpulse'),true)
  assert.equal(h.spring(),null)
  h.configureQ({mode:'custom',level:13})
  p.kernel.desktopControl('typingImpulse')
  assert.equal(h.spring().level,13)
  assert.equal(h.spring().target,0)
  const v=h.spring().velocity
  p.kernel.desktopControl('typingImpulse')
  assert.ok(h.spring().velocity>v)
  assert.equal(h.spring().target,0)
  p.kernel.unmount()
})
test('#399 避让侧栏只改变显示位置，允许拖回文档区和页面右下角，本次展开不抢回',async()=>{
  const env=createEnv({editorHooks:true})
  const rect={left:960,top:0,width:480,height:900}
  addRectFixture(env,{'data-rightbar-col':'true'},rect)
  addRectFixture(env,{'data-conversation-region':'chat'},{left:200,top:0,width:750,height:900})
  const storage=env.sandbox.localStorage
  storage.setItem('dshw-pos', JSON.stringify({v:2,hAnchor:'right',hDist:0,vAnchor:'bottom',vDist:0}))
  const k=env.load()
  k.mount(env.host,{force:true})
  await flushTicks()
  const h=env.sandbox.editorHooks
  const pos=()=>k.widget.getState().position
  const initial=pos()
  const open=env.host.querySelectorAll('.dshwv-roleimport').find(b=>b.textContent==='自定义')
  open.click()
  const row=env.host.querySelectorAll('.dshwv-snapfliprow')[1]
  const toggle=row.querySelector('input')
  assert.equal(toggle.checked,false)
  assert.ok(row.querySelector('.dshwv-askq'))
  toggle.checked=true
  toggle.dispatchEvent({type:'change',target:toggle})
  env.host.querySelector('.dshwv-snapbtn-ok').click()
  assert.equal(JSON.parse(storage.getItem('dshw-snap')).avoidSidebar,true)
  assert.equal(h.viewport().w,1440)
  h.snapFollowTick()
  assert.equal(pos().left,950-120-h.rightGap())
  assert.equal(pos().top,initial.top)
  h.snapCheck()
  assert.equal(pos().h,'right')
  rect.width=0
  h.snapFollowTick()
  assert.equal(pos().left,initial.left)
  rect.width=480
  h.snapFollowTick()
  h.dropAt(1100,400)
  assert.equal(pos().left,1100)
  h.dropAt(1320,780)
  assert.equal(pos().h,'right')
  assert.equal(pos().left,initial.left)
  rect.left=900
  h.snapFollowTick()
  assert.equal(pos().left,initial.left)
  rect.width=0
  h.snapFollowTick()
  rect.width=540
  h.snapFollowTick()
  assert.equal(pos().left,900-120-h.rightGap())
  h.dropAt(420,400)
  rect.left=850
  h.snapFollowTick()
  assert.equal(pos().left,420)
  k.unmount()
})
test('表情跟随提示栈，穿过无图层、过期层和关闭动作回退，按压与松开不追加轻按',async()=>{
  let now=Date.now()
  const env=createEnv({editorHooks:true})
  env.sandbox.Date=class extends Date { static now(){return now} }
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const h=env.sandbox.editorHooks
  const keys=['cost','alert','press','release','bubble','turnEnd','question']
  h.applyRole({id:'faces',expressions:Object.fromEntries(keys.map(k=>[k,{on:true,imgSrc:k+'.png'}]))})
  Object.assign(h.img,{complete:true,naturalWidth:610,naturalHeight:610})
  h.img.dispatchEvent({type:'load'})



  assert.ok(fireNamedTimer(env,740), '完成果冻切入后再触发提示')
  const base=h.img.src
  const body=kernel.widget.getRoot().querySelector('.dshwv-body')
  const box=env.host.querySelector('.dshwv-pop')
  const rest='scaleY(1) scaleX(1)'
  function pulse(face){
    assert.equal(h.img.src,face)
    assert.equal(body.style.transform,'scaleY(0.96) scaleX(1.02)')
    assert.ok(fireNamedTimer(env,85))
    assert.equal(body.style.transform,rest)
    assert.equal(fireNamedTimer(env,85),false)
  }
  const sounds=env.state.audioStarts.length
  h.push({kind:'alert',rank:2,ttlMs:0})
  pulse('alert.png')
  h.cost(0.02)
  pulse('cost.png')
  now+=1700
  assert.ok(fireNamedTimer(env,1600))
  assert.equal(h.img.src,'cost.png')
  h.push({kind:'alert',period:'switch',ttlMs:0})
  assert.equal(h.img.src,'cost.png')
  assert.equal(body.style.transform,rest)
  now+=3400
  assert.ok(fireNamedTimer(env,3300))
  pulse('alert.png')
  h.wait('question',{id:'first'})
  pulse('question.png')
  now+=2300
  assert.ok(fireNamedTimer(env,2200))
  assert.equal(h.img.src,'question.png')
  h.push({kind:'alert',period:'advance',ttlMs:0})
  assert.equal(h.img.src,'question.png')
  h.resolve()
  pulse('alert.png')
  box.click()
  box.click()
  assert.equal(body.style.transform,rest)
  box.click()
  pulse(base)
  assert.equal(env.state.audioStarts.length,sounds)
  h.cost(0.1)
  assert.equal(h.img.src,'cost.png')
  kernel.widget.triggerPress({silent:true})
  assert.equal(h.img.src,'press.png')
  assert.equal(fireNamedTimer(env,85),false)
  kernel.widget.triggerRelease()
  assert.equal(h.img.src,'release.png')
  assert.ok(fireNamedTimer(env,500))
  assert.equal(h.img.src,'cost.png')
  assert.equal(fireNamedTimer(env,85),false)
  box.click()
  pulse(base)
  kernel.unmount()
})
test('随机语句表情在覆盖和恢复时不重抽，任务结束图可作为消耗提示的后备',async()=>{
  const env=createEnv({editorHooks:true})
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const h=env.sandbox.editorHooks
  h.applyRole({id:'faces',expressions:{turnEnd:{on:true,imgSrc:'end.png'},alert:{on:true,imgSrc:'alert.png'}}})
  Object.assign(h.img,{complete:true,naturalWidth:610,naturalHeight:610})
  h.img.dispatchEvent({type:'load'})



  assert.ok(fireNamedTimer(env,740), '完成果冻切入后再触发提示')
  const box=env.host.querySelector('.dshwv-pop')
  h.cost(0.25)
  assert.equal(h.img.src,'end.png')
  h.push({kind:'alert',ttlMs:0,mods:[{type:'random',lineExpressions:true,lines:[
    {w:1,t:'A',exprId:'one'},{w:1,t:'B',exprId:'two'}]}]})
  const picked=h.img.src
  assert.match(picked,/id=(one|two)$/)
  h.push({kind:'alert',period:'switch',ttlMs:0})
  assert.equal(h.img.src,picked)
  h.push({kind:'alert',ttlMs:0})
  assert.equal(h.img.src,'alert.png')
  box.click()
  assert.equal(h.img.src,picked)
  box.click()
  while(fireNamedTimer(env,120)) {}
  assert.equal(h.img.src,picked)
  box.click()
  assert.equal(h.img.src,'end.png')
  kernel.unmount()
})
test('提示栈：新提示覆盖旧提示，被盖住的提问不会抢回前台，中间到期直接退出',async()=>{
  const routes={
    'usage-settings.json':{ok:true,settings:{events:{question:{on:true,bubbleOn:true,autoClose:true,ttlSet:true,ttlSec:3}},alert:{on:true,below:10,autoClose:false}}},
    'balance.json':{ok:true,totalBalance:2},
    'wait.json':{ok:true,pending:{kind:'question',id:'q1'}}
  }
  const page=await reminderWindow(routes)
  await page.tick()
  assert.deepEqual(page.snap().items.map(i=>i.kind),['wait','alert'])
  routes['last-turn.json']={ok:true,seq:400,turn:1,amount:1}
  await page.tick()
  await page.tick()
  assert.deepEqual(page.snap().items.map(i=>i.kind),['cost','wait','alert'])
  assert.equal(page.snap().items[2].end,0)
  page.advance(3100)
  assert.ok(fireNamedTimer(page.env,3000))
  await page.tick()
  assert.deepEqual(page.snap().items.map(i=>i.kind),['cost','alert'])
  assert.equal(page.snap().dismissed,'q1')
  page.box.click()
  assert.deepEqual(page.snap().items.map(i=>i.kind),['alert'])
  page.kernel.unmount()
})
test('本地模型：独立开关覆盖全局消耗设置，交接仍保留节省金额和截止时间',async()=>{
  const localTurn={on:true,ttlSec:11,bubbleOn:true,autoClose:true}
  const info={ok:true,seq:108,turn:1,amount:0,saved:0.002,localId:'local01',localTurn}
  const routes={'size.json':{turnCostOn:false},'last-turn.json':info,
    'usage-settings.json':{ok:true,settings:{models:{local01:{localTurn}}}}}
  const page=await reminderWindow(routes)
  await page.tick()
  const saved=page.snap()
  assert.equal(saved.items.length,1)
  assert.equal(saved.items[0].localId,'local01')
  assert.equal(saved.items[0].amount,0.002)
  assert.equal(saved.items[0].end-page.env.sandbox.Date.now(),11000)
  const desktop=await reminderWindow(routes,saved)
  await desktop.tick()
  assert.deepEqual(desktop.snap().items,saved.items)
  desktop.box.click()
  info.seq++
  info.localTurn={on:false}
  await desktop.tick()
  assert.deepEqual(desktop.snap().items,[])
  desktop.kernel.unmount()
  page.kernel.unmount()
})
test('桌面交接：已关闭的余额、预算、消耗、等待提示不重播，新轮次和新挂起仍提示',async()=>{
  const routes={
    'usage-settings.json':{ok:true,settings:{alert:{on:true,below:10},budget:{on:true,amount:3}}},
    'balance.json':{ok:true,totalBalance:5,todayUsage:4},
    'last-turn.json':{ok:true,seq:123,turn:5,amount:.125},
    'wait.json':{ok:true,pending:{kind:'question',id:'one'}}
  }
  const page=await reminderWindow(routes)
  await page.tick()
  assert.deepEqual(page.snap().items.map(i=>i.kind),['wait','cost','alert','alert'])
  for(let i=0;i<4;i++) page.box.click()
  const saved=page.snap()
  assert.equal(saved.seq,123)
  assert.equal(saved.dismissed,'one')
  assert.equal(saved.below,true)
  assert.ok(saved.budget)
  assert.deepEqual(saved.items,[])
  page.kernel.desktopControl('away')
  const desktop=await reminderWindow(routes,saved)
  await desktop.tick()
  assert.deepEqual(desktop.snap().items,[])
  assert.equal(desktop.box.classList.contains('dshwv-pop-open'),false)
  routes['last-turn.json'].seq++
  routes['wait.json'].pending={kind:'approval',id:'two'}
  await desktop.tick()
  assert.deepEqual(desktop.snap().items.map(i=>i.kind),['wait','cost'])
  desktop.box.click()
  desktop.box.click()
  await page.tick()
  assert.equal(page.snap().seq,123)
  page.kernel.desktopControl('back',{reminders:desktop.snap()})
  await flushTicks()
  await page.tick()
  assert.equal(page.snap().seq,124)
  assert.equal(page.snap().dismissed,'two')
  assert.deepEqual(page.snap().items,[])
  desktop.kernel.unmount()
  page.kernel.unmount()
})

test('桌面交接：接续未关闭提示的原截止时间，过期不再显示，余额恢复后可再次触发',async()=>{
  const routes={
    'usage-settings.json':{ok:true,settings:{alert:{on:true,below:10,ttlSec:30}}},
    'balance.json':{ok:true,totalBalance:4},
    'last-turn.json':{ok:true,seq:42,turn:2,amount:1}
  }
  const page=await reminderWindow(routes)
  await page.tick()
  const saved=page.snap()
  assert.deepEqual(saved.items.map(i=>i.kind),['cost','alert'])
  saved.items[0].end=Date.now()+8000
  const desktop=await reminderWindow(routes,saved)
  await desktop.tick()
  assert.deepEqual(desktop.snap().items.map(i=>i.kind),['cost','alert'])
  assert.ok(Math.abs(desktop.snap().items[0].end-saved.items[0].end)<100)
  desktop.box.click()
  while (fireNamedTimer(desktop.env,120)) {}
  const back=desktop.snap()
  assert.ok(back.items[0].end>Date.now())
  assert.equal(back.items[0].kind,'alert')
  assert.equal(back.items[0].end,saved.items[1].end)
  back.items[0].end=page.env.sandbox.Date.now()-1
  page.kernel.desktopControl('back',{reminders:back})
  await flushTicks()
  await page.tick()
  assert.deepEqual(page.snap().items,[])
  routes['balance.json'].totalBalance=20
  await page.tick(60000)
  assert.equal(page.snap().below,false)
  routes['balance.json'].totalBalance=3
  await page.tick(60000)
  assert.equal(page.snap().items[0].kind,'alert')
  desktop.kernel.unmount()
  page.kernel.unmount()
})

test('桌面交接：自定义模型预警和预算自动关闭后不重播，另一模型仍独立触发',async()=>{
  const cfg={alert:{on:true,below:10,ttlSec:7},budget:{on:true,amount:2,ttlSec:8}}
  const models=[{id:'m1',balance:4,todayUsage:3},{id:'m2',balance:12,todayUsage:1}]
  const routes={
    'usage-settings.json':{ok:true,settings:{alert:{on:true,below:5},models:{m1:cfg,m2:cfg}}},
    'balance.json':{ok:true,totalBalance:25},
    'api-models.json':{ok:true,models}
  }
  const page=await reminderWindow(routes)
  await page.tick()
  assert.deepEqual(page.snap().items.map(i=>i.modelId),['m1','m1'])
  assert.deepEqual(page.snap().items.map(i=>i.rank),[1,2])
  while (fireNamedTimer(page.env,120)) {}
  page.advance(7000)
  assert.ok(fireNamedTimer(page.env,7000))
  assert.deepEqual(page.snap().items.map(i=>i.rank),[1])
  page.advance(1000)
  assert.ok(fireNamedTimer(page.env,8000))
  assert.deepEqual(page.snap().items,[])
  models[1].balance=7
  const desktop=await reminderWindow(routes,page.snap(),page.env.sandbox.Date.now())
  await desktop.tick()
  assert.deepEqual(desktop.snap().items.map(i=>i.modelId),['m2'])
  page.kernel.desktopControl('back',{reminders:desktop.snap()})
  await flushTicks()
  assert.deepEqual(page.snap().items.map(i=>i.modelId),['m2'])
  desktop.kernel.unmount()
  page.kernel.unmount()
})

test('桌面交接：链接走主进程，锁拍提示只生成一个粒子并遵守角色上限',async()=>{
  const env=createEnv({editorHooks:true})
  const sent=[]
  env.sandbox.whalePet={send:(key,value)=>sent.push([key,value])}
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  env.sandbox.editorHooks.applyRole({id:'default',particleCount:1})
  env.sandbox.editorHooks.show({type:'link',text:'示例网页',url:'https://example.org/'})
  const row=env.host.querySelectorAll('.dshwv-trow').find(r=>r.title==='https://example.org/')
  row.click()
  assert.deepEqual(sent.filter(([key])=>key==='openLink'),[['openLink','https://example.org/']])
  assert.equal(row.classList.contains('dshwv-live-link'),true)
  assert.notEqual(row.style.pointerEvents,'auto')
  env.doc.elementFromPoint=()=>row
  assert.equal(kernel.desktopControl('hit',{x:0,y:0}),true)
  env.sandbox.editorHooks.hideBubble()
  row.click()
  assert.equal(kernel.desktopControl('hit',{x:0,y:0}),false)
  assert.equal(sent.filter(([key])=>key==='openLink').length,1,'#381 关闭后残留的链接不能再次打开')
  for(let i=0;i<2;i++){
    kernel.desktopControl('rhythmLock')
    const particles=env.host.querySelectorAll('.dshwv-emoji-p')
    assert.equal(particles.length,1)
    assert.match(particles[0].textContent,/^(🎵|🎶)❗$/u)
  }
  kernel.unmount()
})

test('泡泡统计：模块范围、当轮快照和桌面交接',async()=>{
  const settings={turnCost:{lines:['cacheHit','turnDuration','turnTokens','todayTokens'].map(type=>({type}))}}
  const routes={
    'usage-settings.json':{ok:true,settings},
    'token-usage.json':{ok:true,today:{total:98765}},
    'last-turn.json':{ok:true,seq:7,turn:2,amount:.05,durationMs:62500,usage:{input:20,cacheRead:60,cacheWrite:20,output:15,total:115}}
  }
  const page=await reminderWindow(routes)
  await page.tick()
  const snap=page.snap()
  assert.deepEqual(snap.items[0].stats,{cache_hit:'60.00%',turn_duration:'1 分 2 秒',turn_tokens:'115'})
  const desktop=await reminderWindow(routes,snap)
  await desktop.tick()
  assert.deepEqual(desktop.snap().items[0].stats,snap.items[0].stats)
  const rows=desktop.box.querySelectorAll('.dshwv-trow').map(r=>r.textContent)
  assert.deepEqual(rows,['缓存命中 60.00%','上轮用时 1 分 2 秒','上轮 115 tokens','今日 98765 tokens'])
  desktop.kernel.unmount()
  page.kernel.unmount()
  const env=createEnv({editorHooks:true,routes})
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const h=env.sandbox.editorHooks
  h.renderBubblePal()
  assert.equal(h.bubblePaletteModule('turnDuration'),null)
  assert.equal(h.bubbleRowContentOf(h.bubblePaletteModule('todayTokens')).txt,'今日 98765 tokens')
  h.usageAlertBudgetEditor('cost')
  for(const {type} of settings.turnCost.lines) {
    assert.equal(h.bubblePaletteModule(type).type,type)
    const types=env.host.querySelectorAll('.dshwv-palchip').map(n=>n.getAttribute('data-pal'))
    assert.equal(types.includes('todayTokens'),false)
    assert.ok(types.includes(type==='todayTokens'?'token':type))
    assert.ok(types.includes('subscription'))
  }
  kernel.unmount()
})

test('官方 Flash 每轮提示按事件冻结本轮用量，今日及累计独立读取，交接后仍保留上一条',async()=>{
  const events=[1,2].map(seq=>({ok:true,seq,turn:seq,provider:'deepseek-official',model:'deepseek-flash',
    amount:seq/10,tokens:seq*100,usage:{input:seq*90,output:seq*10,total:seq*100},claimNotice:true}))
  const lines=[{type:'token',scope:'last',tpl:'{scope} {turn_tokens} {input} {turn_amount}'},
    {type:'token',scope:'today',tpl:'{scope} {today_tokens} {today_input}'},
    {type:'token',scope:'all',tpl:'{scope} {all_tokens} {all_input}'}]
  const claimed=new Set()
  const routes={
    'usage-settings.json':{ok:true,settings:{turnCost:{lines},events:{turnCost:{on:true,bubbleOn:true,soundOn:false,systemNotify:true}}}},
    'last-turn.json':{...events[1],events},
    'token-usage.json':{ok:true,last:{total:999},today:{total:400,input:315},all:{total:8500,input:6000}},
    claimTurn:seq=>{const claimedNow=!claimed.has(seq);claimed.add(seq);return {ok:true,claimed:claimedNow}}
  }
  const page=await reminderWindow(routes)
  let n=0
  page.env.sandbox.Notification=class {static permission='granted';constructor(){n++}}
  await page.tick()
  const rows=p=>p.box.querySelectorAll('.dshwv-trow').map(r=>r.textContent)
  assert.equal(n,2)
  while (fireNamedTimer(page.env,120)) {} // 包含泡泡切换动画及其他同长度的定时器
  assert.deepEqual(rows(page),['本轮 200 180 ¥0.20','今日 400 315','累计 8500 6000'])
  const snap=page.snap()
  snap.items.shift()
  const desktop=await reminderWindow(routes,snap)
  await desktop.tick()
  assert.deepEqual(rows(desktop),['本轮 100 90 ¥0.10','今日 400 315','累计 8500 6000'])
  desktop.kernel.unmount()
  page.kernel.unmount()
})

test('自动刷新提示：关闭只更新余额，重新开启后变化照常冒泡',async()=>{
  const settings={autoRefreshTip:false}
  const balance={ok:true,totalBalance:100}
  const env=createEnv({editorHooks:true,routes:{'usage-settings.json':{ok:true,settings},'balance.json':balance}})
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const h=env.sandbox.editorHooks
  balance.totalBalance=90
  h.refresh(false)
  await flushTicks()
  assert.equal(h.balance(),90)
  assert.equal(h.isShown(),false)
  settings.autoRefreshTip=true
  balance.totalBalance=80
  h.refresh(false)
  await flushTicks()
  assert.equal(h.isShown(),true)
  kernel.unmount()
})

test('#385 Kimi 气泡只提供 5h 和月额度，按各自窗口取已用和剩余',async()=>{
  const page=await reminderWindow({},null,Date.now(),true)
  const [opts,used,left]=page.env.sandbox.editorHooks.planInfo({id:'kimi',provider:'kimi_coding',plan:{ok:true,windows:[
    {key:'rolling',label:'5h',usedPct:69.51},{key:'monthly',label:'月',usedPct:15.12}
  ]}})
  assert.equal(opts.map(o=>o[0]).join(','),'all,rolling,monthly')
  assert.equal(used,'5h 69.5% · 月 15.1%')
  assert.equal(left,'月 84.9%')
  page.kernel.unmount()
})

test('#350 两个页面同时或错开轮询，每轮只播放一次并发送一次通知，气泡分别更新',async()=>{
  const info={ok:true,claimNotice:true,seq:702,turn:1,amount:.16}
  const routes={'last-turn.json':info,'usage-settings.json':{ok:true,settings:{events:{turnCost:{systemNotify:true}}}}}
  const a=await reminderWindow(routes,null,Date.now(),true)
  const b=await reminderWindow(routes,null,Date.now(),true)
  let sounds=0,notifications=0
  const claimed=new Set()
  for(const p of [a,b]){
    const win=p.env.sandbox
    win.editorHooks.watchTurnAudio(()=>{sounds++})
    win.Notification=class { static permission='granted';constructor(){notifications++} }
  }
  routes.claimTurn=seq=>{
    const ok=!claimed.has(seq)
    claimed.add(seq)
    return {ok:true,claimed:ok}
  }
  await Promise.all([a.tick(),b.tick()])
  assert.deepEqual([sounds,notifications],[1,1])
  for(const p of [a,b])assert.ok(p.snap().items.some(i=>i.kind==='cost'))
  info.seq++
  info.localId='local01'
  info.saved=.1
  info.localTurn={on:true,systemNotify:true,soundOn:true,bubbleOn:true}
  await b.tick()
  a.advance(1500)
  await a.tick()
  assert.deepEqual([sounds,notifications],[2,2])
  assert.equal(claimed.size,2)
  a.kernel.unmount()
  b.kernel.unmount()
})

  test('系统通知：默认仅每轮消耗开启，系统通知独立于气泡，后台轮询和切换桌面按事件去重',async()=>{
  const settings={events:{},periodTip:{on:true,switch:{on:true}}}
  const routes={
    'usage-settings.json':{ok:true,settings},
    'last-turn.json':{ok:true,seq:8,turn:3,amount:.15,sessionName:'财务核对'},
    'wait.json':{ok:true,pending:{kind:'question',id:'p1'}}
  }
  const page=await reminderWindow(routes)
  const notices=[]
  page.env.sandbox.Notification=class {
    static permission='granted'
    constructor(title,opts){notices.push({title,...opts})}
  }
  const entry=page.env.host.querySelectorAll('.dshwv-roleimport').find(b=>b.textContent==='音效/提示泡泡设置')
  entry.click()
  await flushTicks()
  const checks=page.env.host.querySelectorAll('input').filter(x=>/系统提示$/.test(x.getAttribute('aria-label')))
  assert.equal(checks.length,4)
  assert.deepEqual(checks.map(c=>c.checked),[true,false,false,false])
  await page.tick()
  assert.deepEqual(notices.map(n=>n.title),['每轮消耗提示'])
  notices.length=0
  for(const key of ['turnCost','approval','question']) settings.events[key]={systemNotify:true,bubbleOn:false}
  routes['last-turn.json'].seq++
  routes['wait.json'].sessionName='另一个对话'
  routes['wait.json'].pending={kind:'approval',id:'p2',sessionName:'一个长于十二个字符的对话名称\n授权'}
  page.env.doc.hidden=true
  await page.tick()
  await page.tick()
  assert.deepEqual(notices.map(n=>n.title).sort(),['授权提示','每轮消耗提示'])
  assert.ok(notices.every(n=>n.silent))
  assert.match(notices.find(n=>n.title==='授权提示').body,/^对话「一个长于十二个字符的对话名称 授权」\n正在等待你的授权$/)
  assert.match(notices.find(n=>n.title==='每轮消耗提示').body,/^对话「财务核对」\n本轮消耗/)
  assert.ok(notices.every(n=>n.icon.endsWith('/image.png?v=2')),notices[0].icon)
  const desktop=await reminderWindow(routes,page.snap())
  const sent=[]
  const role=desktop.env.host.querySelector('.dshwv-img')
  Object.assign(role,{complete:true,naturalWidth:500,naturalHeight:300})
  desktop.env.sandbox.whalePet.send=(kind,info)=>sent.push([kind,info])
  await desktop.tick()
  assert.deepEqual(sent,[])
  routes['wait.json'].pending={kind:'question',id:'p3'}
  await desktop.tick()
  assert.deepEqual(sent.map(([kind,n])=>[kind,n.title]),[['notice','提问提示']])
  assert.equal(sent[0][1].body,'对话「另一个对话」\n正在等待你的回答')
  assert.match(sent[0][1].icon,/^data:image\/png;base64,/)
  role.complete=false
  desktop.env.sandbox.Image=function(){return {set src(v){this.onerror()}}}
  routes['wait.json'].pending={kind:'question',id:'p4',sessionName:''}
  await desktop.tick()
  assert.equal(sent[1][1].body,'当前对话\n正在等待你的回答')
  assert.equal(sent[1][1].icon,'')
  desktop.kernel.unmount()
  page.kernel.unmount()
})

test('角色台词：编辑器保存当前角色，切换后分栏立即更新，保留全局内容',async()=>{
  const roles = [{id:'default',name:'冬装'}, {id:'whale_classic',name:'普通款'}]
  const routes = {
    'roles.json': {ok:true,roles,active:'default'},
    'role-lines.json': {ok:true,version:1,enabled:false,updatedAt:0,
      roles:{whale_classic:{lines:[{text:'普通款台词'}]}}},
  }
  const env=createEnv({editorHooks:true,routes})
  const fetch=env.sandbox.fetch
  env.sandbox.fetch=async (url,init)=>{
    if (String(url).endsWith('role-lines.json') && init?.method==='PUT') {
      routes['role-lines.json']={...JSON.parse(init.body),ok:true,updatedAt:1}
    }
    return fetch(url,init)
  }
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const h=env.sandbox.editorHooks
  const click=label=>env.host.querySelectorAll('button').find(b=>b.textContent===label).click()
  assert.equal(h.bubblePaletteModule('random').randomSource,'role')
  let saved
  h.openModuleEditor({type:'random',lines:[]},m=>{saved=m})
  const source=env.host.querySelector('select[aria-label="语句来源"]')
  assert.equal(source.value,'global')
  source.value='role'
  source.dispatchEvent({type:'change'})
  click('角色台词')
  await flushTicks()
  assert.match(env.host.querySelector('#dshw-role-lines-title').textContent,/冬装/)
  env.host.querySelector('#dshw-role-lines-text').value='冬装台词'
  env.host.querySelector('input[aria-label="启用角色台词"]').checked=true
  click('保存角色台词')
  await flushTicks()
  assert.equal(routes['role-lines.json'].roles.default.lines[0].text,'冬装台词')
  h.closeModuleEditor(true)
  assert.equal(saved.randomSource,'role')
  const modules=[saved,{type:'random',lines:[{parts:[{type:'text',t:'固定内容'}]}]}]
  h.show({type:'columns',step:{kind:'columns',options:modules.map(m=>({item:{modules:[m]}}))}})
  const rows=()=>kernel.widget.getRoot().querySelectorAll('.dshwv-trow').map(r=>r.textContent)
  assert.ok(rows().includes('冬装台词'))
  h.applyRole(roles[1])
  assert.ok(rows().includes('普通款台词'))
  assert.ok(rows().includes('固定内容'))
  assert.ok(!rows().includes('冬装台词'))
  kernel.unmount()
})

test('随机池：拖动三种内容并保存，表情按行显示，禁用保留图片，关闭恢复角色',async()=>{
  const env=createEnv({editorHooks:true})
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const hooks=env.sandbox.editorHooks
  let saved
  const mod={type:'random',lines:[{w:2,exprId:'face',exprAnimated:true,
    parts:[{type:'text',t:'OK'},{type:'break'},{type:'image',imgId:'photo'}]}]}
  hooks.openModuleEditor(mod,m=>{saved=m})
  const toggle=env.host.querySelector('.dshwv-pool-switch input')
  assert.equal(toggle.checked,false)
  const show=value=>{toggle.checked=value;toggle.dispatchEvent({type:'change'})}
  show(true)
  assert.match(env.host.querySelector('.dshwv-pool-face img').src,/id=face/)
  show(false)
  assert.equal(env.host.querySelector('.dshwv-pool-face'),null)
  show(true)
  const drag=(from,to)=>{
    const cells=env.host.querySelectorAll('.dshwv-pool-cell')
    assert.equal(cells.length,3)
    cells.forEach((c,i)=>{c.getBoundingClientRect=()=>({left:i*90,right:i*90+80,top:0,bottom:30})})
    const g=cells[from].querySelector('.dshwv-pool-grip')
    for(const type of ['pointerdown','pointermove','pointerup']){
      g.dispatchEvent({type,button:0,pointerId:1,clientX:(type==='pointerdown'?from:to)*90+30,clientY:10,preventDefault(){},stopPropagation(){}})
    }
  }
  drag(2,0)
  drag(2,1)
  drag(2,0)
  assert.deepEqual(Array.from(mod.lines[0].parts,p=>p.type),['text','image','break'])
  hooks.closeModuleEditor(true)
  assert.equal(saved.lines[0].exprId,'face')
  assert.equal(saved.lineExpressions,true)
  const base=hooks.img.src
  hooks.show(saved)
  assert.match(hooks.img.src,/id=face&animated=1/)
  hooks.hideBubble()
  assert.equal(hooks.img.src,base)
  saved.lineExpressions=false
  hooks.show(saved)
  assert.equal(hooks.img.src,base)
  kernel.unmount()
})

test('随机池：表情列走角色裁剪，等待导入后保存，允许替换动图和移除',async()=>{
  const env=createEnv({editorHooks:true})
  const pending=[]
  const baseFetch=env.sandbox.fetch
  env.sandbox.fetch=(url,init)=>{
    if(!String(url).endsWith('bubble-img-upload.json')) return baseFetch(url,init)
    return new Promise(resolve=>pending.push({data:JSON.parse(init.body).data,finish:id=>resolve({
      json:async()=>({ok:true,images:[{id}],uploadedId:id})
    })}))
  }
  env.sandbox.FileReader=class {
    readAsArrayBuffer(f){this.result=f.bytes;this.onload()}
    readAsDataURL(f){this.result=f.url;this.onload()}
  }
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  const hooks=env.sandbox.editorHooks
  let saved
  const mod={type:'random',lineExpressions:true,lines:[{w:1,t:'legacy'}]}
  hooks.openModuleEditor(mod,m=>{saved=m})
  env.sandbox.Image=class {
    set src(v){this.naturalWidth=200;this.naturalHeight=150;this.onload()}
  }
  function choose(file){
    const input=env.host.querySelector('.dshwv-pool-face input')
    input.files=[file]
    input.dispatchEvent({type:'change'})
  }
  choose({name:'face.png',bytes:[0,1],url:'data:image/png;base64,STATIC'})
  assert.equal(hooks.cropBg.src,hooks.img.src)
  hooks.confirmCrop()
  assert.equal(pending[0].data,'data:image/png;base64,AA==')
  hooks.closeModuleEditor(true)
  assert.equal(saved,undefined)
  pending[0].finish('img1')
  await flushTicks()
  assert.equal(mod.lines[0].exprId,'img1')
  assert.equal(mod.lines[0].parts[0].t,'legacy')
  choose({name:'anim.apng',bytes:[137,80,78,71,13,10,26,10,0,0,0,0,97,99,84,76,0,0,0,0],
    url:'data:image/apng;base64,ANIM'})
  assert.equal(pending[1].data,'data:image/png;base64,ANIM')
  pending[1].finish('img2')
  await flushTicks()
  assert.equal(mod.lines[0].exprId,'img2')
  assert.equal(mod.lines[0].exprAnimated,true)
  env.host.querySelector('.dshwv-pool-remove').click()
  hooks.closeModuleEditor(true)
  assert.equal(saved.lines[0].exprId,undefined)
  kernel.unmount()
})

test('系统通知：仅用户勾选时申请权限，恢复默认后仍可单独保存，时段按子项发送',async()=>{
  const settings={periodTip:{on:true,advance:{on:false}}}
  const env=createEnv({editorHooks:true,routes:{'usage-settings.json':{ok:true,settings},
    'wait.json':{ok:true,sessionName:'时段测试'}}})
  let permissionCalls=0,patch
  const delivered=[]
  env.sandbox.Notification=class {
    static permission='default'
    static async requestPermission(){permissionCalls++;return this.permission='granted'}
    constructor(title,opts){delivered.push({title,...opts})}
  }
  const base=env.sandbox.fetch
  env.sandbox.fetch=(url,init)=>{
    if(String(url).endsWith('usage-settings.json') && init.method==='PUT'){
      patch=JSON.parse(init.body)
      Object.assign(settings,patch)
    }
    return base(url,init)
  }
  const kernel=env.load()
  kernel.mount(env.host,{force:true})
  await flushTicks()
  env.host.querySelectorAll('.dshwv-roleimport').find(b=>b.textContent==='音效/提示泡泡设置').click()
  const checks=env.host.querySelectorAll('input').filter(x=>/系统提示$/.test(x.getAttribute('aria-label')))
  const card=checks[0].closest('.dshwv-bubcard')
  const click=label=>card.querySelectorAll('button').find(b=>b.textContent===label).click()
  const enable=ck=>{ck.checked=true;ck.dispatchEvent({type:'change'})}
  assert.equal(permissionCalls,0)
  checks.forEach(enable)
  assert.equal(permissionCalls,1)
  click('恢复默认')
  assert.deepEqual(checks.map(c=>c.checked),[true,false,false,false])
  const refreshCheck=card.querySelectorAll('input').find(c=>c.id==='dshwv-auto-refresh-tip')
  assert.equal(refreshCheck.checked,false)
  const probe=card.querySelectorAll('input').find(c=>c.id==='dshwv-clock-probe')
  assert.equal(probe.checked,false)
  probe.checked=true
  refreshCheck.checked=false
  enable(checks[1])
  enable(checks[3])
  click('保存')
  await flushTicks()
  assert.equal(patch.autoRefreshTip,false)
  assert.equal(patch.networkClock,true)
  assert.equal(patch.clockProbe,true)
  assert.equal(patch.events.question.systemNotify,true)
  assert.equal(patch.events.approval.systemNotify,false)
  assert.equal(patch.events.turnCost.systemNotify,true)
  assert.equal(patch.periodTip.systemNotify,true)
  settings.periodTip.advance.on=false
  const {systemNotice,applyRole}=env.sandbox.editorHooks
  applyRole({id:'dog',name:'小狗'})
  systemNotice('switch',{period:'高峰'})
  systemNotice('advance',{period:'空闲',minutes:5})
  await flushTicks()
  assert.deepEqual(delivered.map(n=>n.title),['时段切换提示'])
  assert.equal(delivered[0].body,'对话「时段测试」\n当前为高峰时段')
  assert.match(delivered[0].icon,/role-image\.png\?id=dog$/)
  kernel.unmount()
})

test('#353 启动遇到 HTTP 错误及无效 JSON 时退避重试，成功后才允许保存',async()=>{
  const env=createEnv({editorHooks:true})
  const real=env.sandbox.fetch
  let reads=0
  env.sandbox.fetch=async(url,opts)=>{
    if(String(url).includes('size.json') && opts?.method!=='PUT'){
      reads++
      if(reads===1)return {ok:false,status:500,json:async()=>({scale:2})}
      if(reads===2)return {ok:true,json:async()=>{throw new SyntaxError('bad JSON')}}
      if(reads===3)return {ok:true,json:async()=>[]}
    }
    return real(url,opts)
  }
  const k=env.load()
  k.mount(env.host,{force:true})
  await flushTicks()
  const hook=env.sandbox.editorHooks
  const puts=()=>env.state.fetchCalls.filter(c=>c.rel==='size.json'&&c.method==='PUT').length
  for(const delay of [300,800,2000]){
    hook.saveConfig()
    assert.equal(puts(),0)
    assert.ok(fireNamedTimer(env,delay))
    await flushTicks()
  }
  assert.equal(reads,4)
  assert.ok(puts()>0)
  assert.equal(hook.loaded(),true)
  k.unmount()
})

test('#353 应用异常与读取错误区分，重新读取成功前不提交默认值',async()=>{
  const env=createEnv({editorHooks:true})
  const k=env.load()
  k.mount(env.host,{force:true})
  await flushTicks()
  const hook=env.sandbox.editorHooks
  hook.failApply()
  await hook.loadSizeCfg()
  assert.match(hook.notice(),/设置应用失败/)
  assert.equal(hook.loaded(),false)
  assert.equal(hook.saveConfig(),null)
  await hook.loadSizeCfg()
  assert.equal(hook.loaded(),true)
  k.unmount()
})

test('#309 #288 美元预警、预算和多钱包切换，桌面交接保留币种',async()=>{
  const cfg={alert:{on:true,below:5},budget:{on:true,amount:10},models:{deepseek:{}}}
  const routes={'usage-settings.json':{ok:true,settings:cfg},'balance.json':{ok:true,totalBalance:1.7,currency:'USD',todayUsage:2,todayUsageCurrency:'USD'}}
  const page=await reminderWindow(routes)
  await page.tick()
  assert.deepEqual(page.snap().items,[],'无汇率不能比较美元和人民币')
  cfg.models.deepseek.usdRate=7
  await page.tick(60000)
  assert.deepEqual(page.snap().items.map(i=>i.rank),[1],'1.70 美元高于 5 元，2 美元超过 10 元预算')
  page.box.click()
  cfg.alert.currency='USD'
  await page.tick(60000)
  const snap=page.snap()
  assert.equal(snap.items[0].extra.currency,'USD')
  assert.ok(page.box.querySelectorAll('.dshwv-trow').some(e=>e.textContent.includes('$5')))
  const desk=await reminderWindow(routes,snap)
  await desk.tick()
  assert.equal(desk.snap().items.length,1)
  desk.kernel.unmount()
  routes['balance.json'].currency='CNY'
  routes['balance.json'].totalBalance=36
  await page.tick(60000)
  assert.equal(page.snap().below,false)
  page.kernel.unmount()
})

test('自定义渠道按设定币种比较，旧模板只替换紧邻金额占位符的符号',async()=>{
  const env=createEnv({editorHooks:true})
  const k=env.load()
  k.mount(env.host,{force:true})
  await flushTicks()
  const h=env.sandbox.editorHooks
  assert.equal(h.usageFillText('¥ {cost} / ¥100 / {currency}',null,null,3,null,{currency:'USD'}),'$ 3 / ¥100 / $')
  const model={id:'test',currency:'USD',configuredCurrency:'CNY',price:{rate:7}}
  const cfg={alert:{on:true,below:5},budget:{on:true,amount:2,currency:'USD'}}
  h.checkModelReminders(model,cfg,1.7,'USD',13,'CNY')
  assert.equal(k.desktopControl('reminders').items.length,0)
  h.checkModelReminders(model,cfg,0.5,'USD',14,'CNY')
  assert.deepEqual(Array.from(k.desktopControl('reminders').items,i=>i.rank),[1,2])
  k.unmount()
})

test('#204 两窗口收到多轮消耗和同名挂起，最新在前，处理或关闭一条不会吞掉其余提示',async()=>{
  const events=[1,2].map(seq=>({ok:true,turn:seq,seq,claimNotice:true,amount:seq/10,sessionName:'轮'+seq,usage:{total:seq*200}}))
  const pendings=['A','B'].map(key=>({kind:'approval',id:'same',key,sessionName:key}))
  const claimed=new Set()
  const claim=key=>{const ok=!claimed.has(key);claimed.add(key);return {ok:true,claimed:ok}}
  const routes={'usage-settings.json':{ok:true,settings:{events:{approval:{on:true,systemNotify:true},turnCost:{systemNotify:true}}}},
    'last-turn.json':{...events[1],events},'wait.json':{ok:true,pendings},claimWait:claim,claimTurn:claim}
  const pages=await Promise.all([1,2].map(()=>reminderWindow(routes,null,Date.now(),true)))
  let n=0,audio=0
  for(const p of pages){
    p.env.sandbox.Notification=class {static permission='granted';constructor(){n++}}
    p.env.sandbox.editorHooks.watchTurnAudio(()=>{audio++})
  }
  await Promise.all(pages.map(p=>p.tick()))
  assert.deepEqual([claimed.size,n,audio],[4,4,2])
  for(const p of pages){
    const items=p.snap().items
    assert.deepEqual(items.map(i=>i.sessionName),['B','A','轮2','轮1'])
    assert.notDeepEqual(items[2].stats,items[3].stats)
  }
  const [a,b]=pages
  a.env.sandbox.editorHooks.dismissWaitBubble()
  assert.equal(a.snap().items[0].pendingId,'A')
  await a.tick()
  assert.equal(a.snap().items[0].pendingId,'A')
  const desk=await reminderWindow(routes,a.snap())
  await desk.tick()
  assert.deepEqual(desk.snap().items.map(i=>i.sessionName),['A','轮2','轮1'])
  desk.kernel.unmount()
  pendings.pop()
  await b.tick()
  assert.equal(b.snap().items[0].pendingId,'A')
  pendings.pop()
  for (const p of pages) {
    await p.tick()
    assert.deepEqual(p.snap().items.map(i=>i.kind),['cost','cost'])
    p.kernel.unmount()
  }
  assert.deepEqual([n,audio],[4,2])
})
test('#312 主副钱包、零余额、旧字段与切换主币种',async()=>{
  const wallets=[{currency:'CNY',total:33},{currency:'USD',total:22}]
  const balance={ok:true,totalBalance:33,currency:'CNY',todayUsage:12,todayUsageCurrency:'CNY',wallets}
  const p=await reminderWindow({'balance.json':balance},null,Date.now(),true)
  const h=p.env.sandbox.editorHooks
  await p.tick()
  assert.ok(h.hint().includes('$ 22.00'),h.hint())
  assert.equal(h.bubbleAmountText(),'¥ 33.00 / $ 22.00')
  assert.equal(h.modelWalletText({balance:33,currency:'CNY',wallets}),'¥ 33.00 / $ 22.00')
  Object.assign(balance,{totalBalance:22,currency:'USD',wallets:[{currency:'USD',total:22},{currency:'CNY',total:0,balance:99},{currency:'cny',total:1}]})
  await p.tick(60000)
  assert.ok(h.hint().endsWith('¥ 0.00'),h.hint())
  balance.wallets=[{currency:'CNY',balance:5}]
  await p.tick(60000)
  assert.ok(h.hint().endsWith('¥ 5.00'),h.hint())
  balance.wallets=[{currency:'USD',total:22}]
  await p.tick(60000)
  assert.ok(!h.hint().includes(' · '),h.hint())
  p.kernel.unmount()
})
test('#394 倒计时只在文字或配色改变时写 DOM，跨峰谷仍更新', async () => {
  const p = await reminderWindow({}, null, Date.parse('2026-12-28T08:59:58+08:00'), true)
  const h = p.env.sandbox.editorHooks
  const writes = []
  const classes = ['dshwv-trow', 'dshwv-rgb', 'dshwv-rgb-candy']
  const classList = Object.assign(classes, {
    contains: c => classes.includes(c),
    add(c) { writes.push(c); if (!classes.includes(c)) classes.push(c) },
    remove(c) { writes.push(c); if (classes.includes(c)) classes.splice(classes.indexOf(c), 1) },
  })
  let text = '00:00:02', color = ''
  const el = {
    isConnected: true, classList,
    get textContent() { return text },
    set textContent(v) { writes.push('text'); text = v },
    style: {
      get color() { return color },
      set color(v) { writes.push('color'); color = v === '#ff0000' ? 'rgb(255, 0, 0)' : v },
    },
  }
  try {
    const mod = { type: 'nextpeak', offRgb: 'candy', peakColor: '#ff0000' }
    h.bubbleCountdownRegister(el, mod)
    h.bubbleCountdownTick()
    assert.deepEqual(writes, [])
    p.advance(1000)
    h.bubbleCountdownTick()
    assert.equal(text, '00:00:01')
    assert.deepEqual(writes, ['text'])
    p.advance(1000)
    h.bubbleCountdownTick()
    assert.equal(text, '03:00:00')
    assert.equal(color, 'rgb(255, 0, 0)')
    assert.deepEqual([...classes], ['dshwv-trow'])
    writes.length = 0
    h.bubbleCountdownTick()
    assert.deepEqual(writes, [])
    mod.peakRgb = 'aurora'
    h.bubbleCountdownTick()
    assert.equal(color, '')
    assert.deepEqual([...classes], ['dshwv-trow', 'dshwv-rgb', 'dshwv-rgb-aurora'])
  } finally { p.kernel.unmount() }
})
test('#390 校准纠正快 6 分 05 秒的时钟，倒计时保留最后一秒，跨日使用北京时间',async()=>{
  const settings={periodTip:{on:true,advance:{on:true,minutes:[10,5,3,1]}}}
  const routes={'usage-settings.json':{ok:true,settings},'balance.json':{ok:true,totalBalance:22,isPeak:true}}
  const p=await reminderWindow(routes,null,Date.parse('2026-12-28T09:06:04+08:00'),true)
  const h=p.env.sandbox.editorHooks
  try {
    await p.tick()
    p.env.sandbox.performance.now=()=>p.env.sandbox.Date.now()
    const c={source:'balance',enabled:true,offset:-365000,ageMs:0}
    h.syncBusinessClock(c)
    assert.equal(h.bubbleIsPeakNow(),false)
    assert.equal(h.bubbleCountdownText(),'00:00:01')
    await p.tick()
    assert.equal(p.snap().items.length,0)
    p.advance(1000)
    assert.equal(h.bubbleIsPeakNow(),true)
    assert.equal(h.bubbleCountdownText(),'03:00:00')
    p.advance(15*3600000-1000)
    h.syncBusinessClock(c)
    assert.equal(h.usageTodayKeyStr(),'2026-12-28')
    p.advance(1000)
    assert.equal(h.usageTodayKeyStr(),'2026-12-29')
  } finally { p.kernel.unmount() }
})

test('#289 校正移除前台和排队中的预算，按模型隔离，跨日清空，交接保留触发信息',async()=>{
  // 固定在非提前提醒时段，避免混入另一条有效的时段气泡。
  const time=Date.parse('2026-12-28T10:00:00+08:00')
  const budget={on:true,amount:10,autoClose:false}
  const balance={ok:true,totalBalance:33,currency:'CNY',todayUsage:12,todayUsageCurrency:'CNY'}
  const routes={'usage-settings.json':{ok:true,settings:{budget,models:{deepseek:{budget}}}},'balance.json':balance}
  const p=await reminderWindow(routes,null,time,true)
  const h=p.env.sandbox.editorHooks
  await p.tick()
  const first=p.snap()
  assert.equal(first.items[0].extra.actual,12)
  assert.match(h.mods().at(-1).text,/\d\d:\d\d 已用 ¥ 12.00 .*预算 ¥ 10.00/)
  const desk=await reminderWindow(routes,first,time,true)
  await desk.tick()
  assert.deepEqual(desk.snap().items,first.items)
  balance.todayUsage=6.02
  await desk.tick(60000)
  assert.deepEqual(desk.snap().items,[])
  desk.kernel.unmount()
  const m={id:'other',name:'其它',currency:'CNY'}
  h.checkBudget(m,budget,13,'CNY')
  assert.deepEqual(p.snap().items.map(i=>i.modelId),['other',''])
  await p.tick(60000)
  assert.deepEqual(p.snap().items.map(i=>i.modelId),['other'])
  h.checkBudget(m,budget,null,'CNY')
  assert.equal(p.snap().items.length,1)
  h.checkBudget(m,{on:false},13,'CNY')
  assert.equal(p.snap().items.length,0)
  balance.todayUsage=12
  await p.tick(60000)
  assert.equal(p.snap().items.length,1)
  p.advance(86400000)
  await p.tick()
  assert.equal(p.snap().items.length,0)
  p.kernel.unmount()
})
test('#315 选择角色后，在空的页面存储中恢复同一角色，桌面交接的选择优先',async()=>{
  const roles={ok:true,roles:[{id:'default'},{id:'fox',name:'狐狸'}],active:''}
  const routes={'roles.json':roles,selectRole:body=>{assert.equal(body.action,'select');roles.active=body.id;return {ok:true}}}
  const p=await reminderWindow(routes,null,Date.now(),true)
  p.env.sandbox.editorHooks.applyRole(roles.roles[1])
  await flushTicks()
  assert.equal(roles.active,'fox')
  p.kernel.unmount()
  const b=await reminderWindow(routes,null,Date.now(),true)
  assert.equal(b.env.sandbox.editorHooks.role(),'fox')
  assert.equal(b.env.sandbox.localStorage.getItem('dshw-role'),'fox')
  b.kernel.unmount()
  const d=createEnv({routes,editorHooks:true})
  d.sandbox.whalePet={}
  d.sandbox.localStorage.setItem('dshw-role','default')
  const k=d.load()
  k.mount(d.host,{force:true})
  await flushTicks()
  assert.equal(d.sandbox.editorHooks.role(),'default')
  k.unmount()
})

test('#204 没有浏览器历史的窗口跳过已领记录，随后照常接收新轮次',async()=>{
  const data={ok:true,seq:48,turn:6,amount:1,events:[]}
  const p=await reminderWindow({'last-turn.json':data})
  await p.tick()
  assert.equal(p.snap().seq,48)
  assert.equal(p.snap().items.length,0)
  data.seq++
  data.events=[{ok:true,seq:49,turn:7,amount:2}]
  await p.tick()
  assert.equal(p.snap().items[0].amount,2)
  p.kernel.unmount()
})

test('#289 用量设置晚于余额加载，启动和桌面交接时立即重新核对预算',async()=>{
  const settings={budget:{on:true,amount:10,autoClose:false}}
  const balance={ok:true,totalBalance:33,currency:'CNY',todayUsage:12,todayUsageCurrency:'CNY'}
  let finish
  const delayed=()=>new Promise(resolve=>{finish=()=>resolve({ok:true,settings})})
  const routes={'balance.json':balance,delayedUsage:delayed()}
  const page=await reminderWindow(routes)
  assert.equal(page.snap().items.length,0)
  finish()
  await flushTicks()
  const snapshot=page.snap()
  assert.deepEqual(snapshot.items.map(i=>i.rank),[1])
  page.kernel.unmount()
  balance.todayUsage=6.02
  routes.delayedUsage=delayed()
  const desk=await reminderWindow(routes,snapshot)
  finish()
  await flushTicks()
  assert.deepEqual(desk.snap().items,[])
  assert.equal(desk.snap().budget,null)
  desk.kernel.unmount()
})
await run({ name: 'kernel-dom' })
