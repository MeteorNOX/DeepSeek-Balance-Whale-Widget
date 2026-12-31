// whale-client.js 静态 + 最小运行时（vm）验证（task-16 新契约）：
// 同步 __ModuleLoader__.load、id、无 ESM/JSX、inject 仅 slots、只注册 shell.overlay；
// 不注册 settings.section/settings.section.icon、不加载 whale-settings.js、无 __dshWhaleOpenSettings；
// 保留 MOD runtime（ensureMods 加载 whale-mods.js → factory → init）、事件总线与 bridge；
// 不碰 document.body、无 /dsh-whale/ 硬编码（BASE 计算除外）、factory 无副作用、teardown 清理完整。
import assert from 'node:assert/strict'
import vm from 'node:vm'
import fs from 'node:fs'
import { test, run, installFatalHandlers, ASSETS } from './harness.mjs'
import { stripComments, stripForStructure, countOccurrences, nodeCheck } from './static-util.mjs'

installFatalHandlers()
const CLIENT = `${ASSETS}/whale-client.js`
const src = fs.readFileSync(CLIENT, 'utf8')
const code = stripComments(src)
const struct = stripForStructure(src)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function fakeReact(hooks) {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (v) => [v, () => {}],
    useEffect: (fn) => { if (hooks) hooks.effects.push(fn) },
    useRef: (v) => (hooks && hooks.ref ? hooks.ref : { current: v }),
    useCallback: (f) => f,
    useMemo: (f) => f(),
  }
}

/** 创建最小沙箱；head.appendChild 会捕获脚本，并对 asset/whale-mods.js、widget.js 触发 onload。 */
function makeSandbox(opts = {}) {
  const captured = []
  const scripts = []
  const listeners = []
  const winEvents = []
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    URL,
    setTimeout,
    clearTimeout,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail } },
    location: { protocol: 'http:', href: 'http://127.0.0.1:1/dsh/' },
    navigator: { platform: '', userAgent: '' },
  }
  sandbox.window = sandbox
  sandbox.window.__ModuleLoader__ = { load(o) { captured.push(o) } }
  sandbox.window.addEventListener = (name, fn) => { listeners.push({ name, fn }) }
  sandbox.window.removeEventListener = (name, fn) => {
    const i = listeners.findIndex((l) => l.name === name && l.fn === fn)
    if (i >= 0) listeners.splice(i, 1)
  }
  sandbox.window.dispatchEvent = (ev) => {
    winEvents.push(ev)
    for (const l of [...listeners]) if (l.name === ev.type) l.fn(ev)
    return true
  }
  sandbox.window.localStorage = { getItem() { return null }, setItem() {}, removeItem() {} }
  sandbox.window.fetch = async () => ({ ok: true, status: 200, text: async () => '{}' })
  const head = {
    appendChild(el) {
      scripts.push(el)
      if (opts.onAppend) return opts.onAppend(el)
      return el
    },
  }
  sandbox.document = {
    baseURI: 'http://127.0.0.1:1/dsh/',
    head,
    documentElement: head,
    getElementById() { return null },
    querySelector() { return null },
    querySelectorAll() { return [] },
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        style: {},
        src: '',
        setAttribute() {},
        remove() {},
        click() {},
        appendChild() {},
        parentNode: null,
      }
    },
  }
  return { sandbox, captured, scripts, listeners, winEvents }
}

test('client: node --check 通过', () => {
  const r = nodeCheck(CLIENT)
  assert.equal(r.ok, true, r.stderr)
})

test('client: 同步调用 window.__ModuleLoader__.load，id=dsh-whale-widget', () => {
  assert.match(code, /window\.__ModuleLoader__\.load\(\s*\{/)
  assert.match(code, /id\s*:\s*['"]dsh-whale-widget['"]/)
  // load 调用应位于顶层 IIFE 内，而不是被包在异步回调/定时器里。
  const idx = code.indexOf('__ModuleLoader__.load(')
  assert.ok(idx > 0)
  const before = code.slice(0, idx)
  assert.equal(/setTimeout|Promise|async\s+function/.test(before), false, 'load 调用前不应有异步包装')
})

test('client: 无 ESM import/export、无 JSX', () => {
  assert.doesNotMatch(struct, /(^|\n)\s*import\s+/)
  assert.doesNotMatch(struct, /(^|\n)\s*export\s+/)
  assert.doesNotMatch(struct, /\bimport\s*\(/)
  assert.doesNotMatch(struct, /\bexport\s+(default|const|let|var|function|class)\b/)
  const jsx = struct.match(/<[A-Za-z][A-Za-z0-9.]*[\s/>]/g) || []
  assert.deepEqual(jsx, [], `疑似 JSX: ${jsx.join(',')}`)
})

test('client: inject 仅 slots（locale 随设置面板一起移除）', () => {
  assert.match(code, /inject\s*:\s*\[\s*['"]slots['"]\s*\]/)
  assert.doesNotMatch(code, /inject\s*:\s*\[[^\]]*['"]locale['"]/, '不应再注入 locale（设置面板已移除）')
})

test('client: 只注册 shell.overlay，不注册 settings.section / settings.section.icon', () => {
  // 恰好一次 inject + 一次 register，且都是 shell.overlay
  assert.equal(countOccurrences(code, 'slots.inject('), 1, 'slots.inject 应只有 1 处（shell.overlay）')
  assert.equal(countOccurrences(code, 'slots.register('), 1, 'slots.register 应只有 1 处（shell.overlay）')
  assert.match(code, /slots\.inject\(\s*['"]shell\.overlay['"]/)
  assert.match(code, /name\s*:\s*['"]shell\.overlay['"]/)
  assert.match(code, /id\s*:\s*['"]whale-widget['"]/)
  // 设置面板注册与标题彻底移除（源码 + 去注释代码均不得出现）
  assert.equal(countOccurrences(src, 'settings.section'), 0, '不应再出现 settings.section')
  assert.equal(countOccurrences(code, 'settings.section'), 0)
  assert.equal(countOccurrences(src, 'settings.section.icon'), 0)
  assert.equal(countOccurrences(src, '小鲸鱼余额挂件'), 0, '设置面板 label 应已移除')
  assert.equal(countOccurrences(src, '__dshWhaleOpenSettings'), 0, '不应再暴露/调用 __dshWhaleOpenSettings')
  assert.equal(countOccurrences(code, '__dshWhaleOpenSettings'), 0)
  // 不再有旧设置模态框相关实现
  for (const gone of ['openSettings', 'open-settings-modal', 'close-settings-modal', 'ensureSettings', 'WhaleSectionHost', 'WhaleIconHost']) {
    assert.equal(countOccurrences(src, gone), 0, `设置面板残留: ${gone}`)
  }
})

test('client: 不加载 whale-settings.js；按需加载 whale-mods.js 与 widget.js', () => {
  assert.equal(countOccurrences(src, 'whale-settings'), 0, 'client 不应引用 whale-settings.js')
  assert.equal(countOccurrences(code, 'whale-settings'), 0)
  assert.match(code, /loadScript\(\s*base\s*\+\s*['"]asset\/whale-mods\.js['"]\s*\)/, 'ensureMods 应加载 asset/whale-mods.js')
  assert.match(code, /loadScript\(\s*base\s*\+\s*['"]widget\.js['"]\s*\)/, 'overlay 应加载 widget.js')
  // ensureMods / useSettingsModule（仅确保 MOD runtime 加载，供 MOD 弹窗）保留
  assert.match(code, /function\s+ensureMods\s*\(/)
  assert.match(code, /function\s+useSettingsModule\s*\(/)
  assert.match(code, /__DSHWhaleModsFactory/)
  assert.match(code, /__DSHWhaleMods\s*=/)
  assert.match(code, /rt\.init\(\)/)
})

test('client: 不向 document.body 追加/操作应用 DOM', () => {
  assert.equal(countOccurrences(code, 'document.body.appendChild'), 0)
  assert.equal(countOccurrences(code, 'document.body.removeChild'), 0)
  assert.doesNotMatch(code, /document\.body\s*\./)
  assert.doesNotMatch(code, /appendChild\(\s*document\.body/)
})

test('client: 无 /dsh-whale/ 硬编码；BASE 用相对 URL 计算', () => {
  assert.equal(countOccurrences(code, '/dsh-whale/'), 0, '去注释后的代码不应含 /dsh-whale/ 字面量')
  assert.match(code, /new URL\(\s*['"]dsh-whale\/['"]\s*,\s*document\.baseURI\s*\)/)
  assert.match(code, /base\s*\+\s*['"]asset\//)
  assert.match(code, /base\s*\+\s*['"]widget\.js['"]/)
})

test('client: 不再引用旧 tapIndex / index-inject 注入', () => {
  assert.doesNotMatch(code, /tapIndex/)
  assert.doesNotMatch(code, /webserver\/index-inject/)
})

test('client: vm 同步加载 → load 被调用一次，factory 无副作用且导出 inject/apply', () => {
  const { sandbox, captured } = makeSandbox()
  sandbox.document = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'baseURI') return 'http://127.0.0.1:1/dsh/'
      throw new Error(`factory/load 阶段不应访问 document.${String(prop)}`)
    },
  })
  vm.runInNewContext(src, sandbox, { filename: 'whale-client.js' })
  assert.equal(captured.length, 1, 'load 未同步调用一次')
  assert.equal(typeof sandbox.window.__dshWhaleBase, 'undefined', 'load 阶段不应设置 __dshWhaleBase')

  const reqs = []
  const mod = captured[0].factory((name) => { reqs.push(name); return fakeReact() })
  assert.equal(reqs[0], 'react')
  assert.equal(mod.name, 'dsh-whale-widget')
  assert.deepEqual([...mod.inject], ['slots'])
  assert.equal(typeof mod.apply, 'function')
  assert.equal(typeof sandbox.window.__dshWhaleEventBus, 'undefined', 'factory 阶段不应创建事件总线')
  assert.equal(typeof sandbox.window.__dshWhaleBase, 'undefined', 'factory 阶段不应计算 base')
})

test('client: apply 只注册 shell.overlay 并登记 effect；暴露 base/bridge/overlay/事件总线，无 openSettings', () => {
  const { sandbox, captured, winEvents } = makeSandbox()
  vm.runInNewContext(src, sandbox, { filename: 'whale-client.js' })
  const mod = captured[0].factory(() => fakeReact())
  const registered = []
  const injected = []
  let effectFn = null
  const ctx = {
    slots: {
      inject(name, fn) { injected.push(name); return fn() },
      register(meta, comp) { registered.push({ meta, comp }); return () => {} },
      entries() { return [] },
    },
    effect(fn) { effectFn = typeof fn === 'function' ? fn() : null },
  }
  mod.apply(ctx)
  assert.deepEqual(injected, ['shell.overlay'])
  assert.equal(registered.length, 1)
  const overlay = registered[0]
  assert.equal(overlay.meta.name, 'shell.overlay')
  assert.equal(overlay.meta.id, 'whale-widget')
  assert.equal(typeof overlay.comp, 'function')
  assert.equal(typeof effectFn, 'function', 'ctx.effect 应登记清理函数')
  assert.equal(sandbox.window.__dshWhaleBase, 'http://127.0.0.1:1/dsh/dsh-whale/')
  assert.equal(typeof sandbox.window.__dshWhaleOpenSettings, 'undefined', '不应暴露 __dshWhaleOpenSettings')
  assert.equal(typeof sandbox.window.__dshWhaleEventBus.emit, 'function')
  assert.equal(typeof sandbox.window.__dshWhaleEventBus.on, 'function')
  assert.ok(sandbox.window.__dshWhaleOverlay && typeof sandbox.window.__dshWhaleOverlay.getContainer === 'function')
  // bridge：api / emit / subscribe / kernel / mods
  const bridge = sandbox.window.__dshWhaleBridge
  assert.ok(bridge && typeof bridge.api === 'function', 'apply 应暴露 __dshWhaleBridge.api')
  assert.equal(typeof bridge.emit, 'function')
  assert.equal(typeof bridge.subscribe, 'function')
  assert.equal(bridge.platform, 'web')
  assert.equal(bridge.kernel(), null)
  assert.equal(bridge.mods(), null)
  // bridge.emit：同时派发 window dshw:<name> 与 eventBus 事件
  const busSeen = []
  sandbox.window.__dshWhaleEventBus.on('settings-changed', (p) => busSeen.push(p))
  bridge.emit('settings-changed', { scopes: ['size'] })
  assert.deepEqual(busSeen, [{ scopes: ['size'] }], 'bridge.emit 应转发到 eventBus')
  assert.ok(winEvents.some((ev) => ev.type === 'dshw:settings-changed' && ev.detail && ev.detail.scopes[0] === 'size'), 'bridge.emit 应派发 window dshw:settings-changed')
  const subSeen = []
  const unsub = bridge.subscribe('settings-changed', (detail) => subSeen.push(detail))
  sandbox.window.dispatchEvent({ type: 'dshw:settings-changed', detail: { scopes: ['bubble'] } })
  assert.deepEqual(subSeen, [{ scopes: ['bubble'] }], 'bridge.subscribe 应收到 dshw:* 事件 detail')
  unsub()
  // 事件总线：handler 异常隔离
  const seen = []
  sandbox.window.__dshWhaleEventBus.on('x', () => { throw new Error('boom') })
  sandbox.window.__dshWhaleEventBus.on('x', (p) => seen.push(p))
  sandbox.window.__dshWhaleEventBus.emit('x', 42)
  assert.deepEqual(seen, [42], '单个 handler 抛错不应影响其它监听者')
  // teardown：清理全局句柄、解绑 overlay、调用 kernel.unmount / mods.dispose
  let unmounts = 0
  sandbox.window.__dshWhaleKernel = { unmount() { unmounts++ } }
  sandbox.window.__dshWhaleOverlay.getContainer = () => null
  effectFn()
  assert.equal(unmounts, 1, 'teardown 应调用 kernel.unmount')
  assert.equal(sandbox.window.__dshWhaleBase, undefined, 'teardown 应清理 __dshWhaleBase')
  assert.equal(sandbox.window.__dshWhaleBridge, undefined, 'teardown 应清理 __dshWhaleBridge')
  assert.equal(sandbox.window.__dshWhaleOverlay, undefined, 'teardown 应清理 __dshWhaleOverlay')
  assert.equal(sandbox.window.__dshWhaleEventBus, undefined, 'teardown 应清理自己创建的 eventBus')
})

test('client: render overlay → ensureMods 加载 whale-mods.js（factory→init→__DSHWhaleMods）；widget.js 加载后 kernel.mount；cleanup 卸载', async () => {
  const hooks = { effects: [] }
  const hostEl = { id: 'whale-host-el' }
  hooks.ref = { current: hostEl }
  let factoryDeps = null
  let initCalls = 0
  let disposeCalls = 0
  let mountCalls = []
  let unmountCalls = 0
  const { sandbox, captured, scripts } = makeSandbox({
    onAppend(el) {
      if (el.src.endsWith('asset/whale-mods.js')) {
        sandbox.window.__DSHWhaleModsFactory = (deps) => {
          factoryDeps = deps
          return {
            init() { initCalls++; return Promise.resolve([]) },
            dispose() { disposeCalls++ },
          }
        }
      } else if (el.src.endsWith('widget.js')) {
        sandbox.window.__dshWhaleKernel = {
          mount(el) { mountCalls.push(el) },
          unmount() { unmountCalls++ },
        }
      }
      if (typeof el.onload === 'function') el.onload()
      return el
    },
  })
  vm.runInNewContext(src, sandbox, { filename: 'whale-client.js' })
  const mod = captured[0].factory(() => fakeReact(hooks))
  const registered = []
  const ctx = {
    slots: {
      inject(name, fn) { return fn() },
      register(meta, comp) { registered.push({ meta, comp }); return () => {} },
      entries() { return [] },
    },
    effect() {},
  }
  mod.apply(ctx)
  const overlay = registered[0]
  // 直接调用函数组件体：收集两个 useEffect（ensureMods、kernel 加载）
  overlay.comp()
  assert.equal(hooks.effects.length, 2, 'WhaleOverlay 应登记 ensureMods 与 kernel 加载两个 effect')
  hooks.effects[0]() // ensureMods()
  const kernelCleanup = hooks.effects[1]() // loadScript(widget.js).then(mount)
  await sleep(20)
  // 加载顺序：先 whale-mods.js，再 widget.js（widget.js 由第三个 effect 触发；我们的 hooks 只收集到 2 个）
  const srcs = scripts.map((s) => s.src)
  assert.ok(srcs.some((u) => u.endsWith('/dsh-whale/asset/whale-mods.js')), `应加载 whale-mods.js，实际: ${srcs.join(',')}`)
  assert.ok(srcs.some((u) => u.endsWith('/dsh-whale/widget.js')), `应加载 widget.js，实际: ${srcs.join(',')}`)
  assert.equal(srcs.some((u) => u.includes('settings')), false, '不得加载 whale-settings.js')
  // ensureMods 结果
  assert.ok(factoryDeps, 'ensureMods 应调用 __DSHWhaleModsFactory')
  assert.equal(factoryDeps.base, 'http://127.0.0.1:1/dsh/dsh-whale/')
  assert.equal(typeof factoryDeps.api, 'function')
  assert.equal(factoryDeps.eventBus, sandbox.window.__dshWhaleEventBus)
  assert.equal(factoryDeps.platform, 'web')
  assert.equal(initCalls, 1, 'ensureMods 应调用 rt.init() 一次')
  assert.equal(sandbox.window.__DSHWhaleMods, sandbox.window.__dshWhaleBridge.mods(), 'bridge.mods() 应返回 runtime')
  // widget.js 加载后 kernel.mount(hostEl)
  assert.deepEqual(mountCalls, [hostEl], 'widget.js 加载后应调用 kernel.mount(hostEl)')
  // 清理
  if (typeof kernelCleanup === 'function') kernelCleanup()
  assert.equal(unmountCalls, 1, 'overlay effect cleanup 应调用 kernel.unmount')
  // 再次触发 ensureMods（第二次 effect 运行）：缓存 Promise，不重复加载脚本
  const before = scripts.length
  hooks.effects[0]()
  await sleep(10)
  assert.equal(scripts.length, before, 'ensureMods 已有 runtime 时不应重复加载 whale-mods.js')
})

await run({ name: 'client-static' })
