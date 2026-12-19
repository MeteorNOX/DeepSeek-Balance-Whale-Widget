import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import vm from 'node:vm'

const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const host = source('lib/desktop-window.mjs')
const index = source('lib/index.js')
const widget = source('assets/whale-widget.js')

function section(text, start, end) {
  const i = text.indexOf(start)
  const j = text.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, start)
  return text.slice(i, j)
}

function clock() {
  let now = 1700000000000
  const timers = new Set()
  return {
    Date: { now: () => now },
    setTimeout(fn, ms) {
      const timer = { fn, at: now + ms, unref() {} }
      timers.add(timer)
      return timer
    },
    clearTimeout(timer) { timers.delete(timer) },
    advance(ms) {
      const end = now + ms
      for (;;) {
        const next = [...timers].sort((a, b) => a.at - b.at)[0]
        if (!next || next.at > end) break
        now = next.at
        timers.delete(next)
        next.fn()
      }
      now = end
    },
  }
}

// 注入内存文件、时钟和管道。不会拉起 PowerShell 或访问真实配置。
function fixture(enabled = false, origin = 'http://127.0.0.1:3080', speechPort) {
  const children = []
  const env = {
    ...clock(), path, URL, Buffer, createInterface, randomBytes, timingSafeEqual,
    process: { platform: 'win32', arch: 'x64', pid: 1, env: {} },
    fs: {
      existsSync: () => true, mkdirSync() {}, renameSync() {},
      readFileSync: () => JSON.stringify({ enabled, speechPort }),
      writeFileSync(_, json) { env.saved = JSON.parse(json) },
    },
    spawn(exe, args, opts) {
      const child = Object.assign(new EventEmitter(), {
        exe, args, opts, stdin: new PassThrough(), stdout: new PassThrough(),
        kill() { this.killed = true },
        ready() { this.stdout.write('whale:ready:0\r\n') },
      })
      children.push(child)
      return child
    },
  }
  vm.runInNewContext(host.slice(host.indexOf('const COOKIE')).replaceAll('export function', 'function'), env)
  const desktop = env.createDesktopWindow({ port: 3080, getOrigin: () => origin }, 'mock-home', 'mock-root')
  const request = cookie => ({ headers: { host: new URL(origin).host, cookie }, socket: { remoteAddress: '127.0.0.1' } })
  const web = request()
  const cmd = (req, action, data = {}) => desktop.command(req, { action, generation: desktop.status(req).generation, ...data })
  const launch = () => {
    assert.equal(cmd(web, 'open', { seq: 4, role: 'blue' }), 200)
    const child = children.at(-1)
    const cookie = child.opts.env.DSHW_WINDOW_AUTH_COOKIE
    assert.ok(cookie && !child.args.join(' ').includes(cookie))
    return { child, native: request(cookie), cookie }
  }
  return { env, desktop, children, web, cmd, launch, request }
}

test('普通路由要求 DSH 认证，窗口页面只对本次子进程开放', async () => {
  const { desktop, web, launch, cmd, request } = fixture()
  const routes = []
  const context = {
    desktop, URL, process: { env: {} },
    ctx: {
      webServer: { register: route => routes.push(route) },
      get: () => ({ requestRejection: req => req.signedIn ? null : 401 }),
    },
  }
  vm.runInNewContext(section(index, '    const TRUSTED_AUTHORITIES =', '    const desktop = createDesktopWindow'), context)
  vm.runInNewContext(section(index, '    function registerRoute(route)', '    let imageBytes'), context)
  for (const page of ['window.html', 'api-models.json']) {
    context.registerRoute({ path: '/dsh-whale/' + page, handler: () => 'ok' })
  }
  const [shell, api] = routes
  assert.equal(shell.auth(web), 'deny')
  assert.equal(api.auth(web), 'required')
  const res = { end() {} }
  assert.equal(await api.handler(web, res), undefined)
  assert.equal(res.statusCode, 401)
  assert.equal(await api.handler({ ...web, signedIn: true }, res), 'ok')
  assert.doesNotMatch(index, /['"]Set-Cookie['"]/i)
  const { native, cookie, child } = launch()
  assert.equal(shell.auth(native), 'anonymous')
  assert.equal(await api.handler(native), 'ok')
  assert.equal(await api.handler({ ...native, headers: { ...native.headers, 'sec-fetch-site': 'cross-site' } }, res), undefined)
  assert.equal(res.statusCode, 403)
  assert.equal(api.auth(request(cookie + '; ' + cookie)), 'required')
  assert.equal(api.auth({ ...native, socket: { remoteAddress: '192.0.2.5' } }), 'required')
  for (const change of [{ host: '127.0.0.1:8793' }, { origin: 'https://example.com' }]) {
    assert.equal(api.auth({ ...native, headers: { ...native.headers, ...change } }), 'required')
  }
  child.ready()
  assert.equal(cmd(native, 'close'), 200)
  assert.equal(shell.auth(native), 'deny')
  child.emit('exit')
  assert.notEqual(launch().cookie, cookie)
  assert.equal(api.auth(native), 'required')
})

test('拒绝非回环监听地址、凭据和路径，支持 IPv6 回环', () => {
  for (const origin of ['https://example.com', 'http://127.0.0.1:3080/path', 'http://user@127.0.0.1:3080']) {
    const f = fixture(false, origin)
    assert.equal(f.desktop.local(f.web), false)
    assert.equal(f.cmd(f.web, 'open'), 503)
    assert.equal(f.children.length, 0)
  }
  const f = fixture(false, 'http://[::1]:3080')
  assert.equal(f.desktop.authorized(f.launch().native), true)
})

test('启动等待、首个有效区域、心跳失效与强制关闭', () => {
  const { env, desktop, web, cmd, launch } = fixture()
  const { child, native } = launch()
  assert.equal(desktop.status(web).active, true)
  assert.equal(desktop.status(native).active, false)
  env.advance(29000)
  child.ready()
  assert.equal(desktop.status(web).active, false)
  assert.equal(desktop.status(native).memory.seq, 4)
  assert.equal(cmd(web, 'claim', { seq: 5 }), 409)
  assert.equal(cmd(native, 'claim', { seq: 5 }), 200)
  assert.equal(cmd(native, 'claim', { seq: 5 }), 409)
  assert.equal(cmd(native, 'topmost', { on: true }), 200)
  assert.equal(child.stdin.read().toString(), 'topmost:1\n')
  env.advance(5000)
  child.ready()
  env.advance(6501)
  assert.equal(desktop.status(web).active, true)
  assert.equal(desktop.status(web).memory.seq, 5)
  assert.equal(desktop.authorized(native), false)
  assert.equal(cmd(web, 'open'), 409)
  env.advance(2500)
  assert.ok(child.killed)
  child.emit('exit')
  const next = launch()
  child.ready()
  assert.equal(desktop.status(web).phase, 'starting')
  env.advance(30001)
  assert.equal(desktop.status(web).error, 'START_TIMEOUT')
  assert.equal(desktop.authorized(next.native), false)
})

test('插件卸载取消待启动定时器并保留下次启动配置', () => {
  const f = fixture(true)
  f.desktop.dispose()
  f.env.advance(30000)
  assert.equal(f.children.length, 0)
  const g = fixture(true)
  g.env.advance(1500)
  g.children[0].ready()
  g.desktop.dispose()
  g.children[0].emit('exit')
  assert.equal(g.env.saved, undefined)
})

test('切换窗口同步角色、等待音和字幕关闭标记，丢弃旧端迟到的写入', () => {
  const { desktop, web, cmd, launch } = fixture()
  assert.equal(desktop.status(web).speech, false)
  assert.equal(cmd(web, 'speech', { on: true }), 200)
  const { child, native } = launch()
  assert.equal(cmd(web, 'claim', { waitSound: 'approval:1' }), 200)
  child.ready()
  assert.equal(desktop.status(native).memory.role, 'blue')
  assert.equal(desktop.status(native).speech, true)
  assert.equal(cmd(native, 'claim', { waitSound: 'approval:1' }), 409)
  assert.equal(cmd(native, 'remember', { role: 'green', speechDismissed: '2', waitDismissed: '1' }), 200)
  assert.equal(cmd(web, 'remember', { role: 'old', generation: 0 }), 409)
  child.emit('exit')
  const { memory } = desktop.status(web)
  assert.equal(memory.speechDismissed, '2')
  assert.equal(memory.waitDismissed, '1')
  assert.equal(memory.role, 'green')
})

test('进程启动失败和渲染失败均可恢复', () => {
  const f = fixture()
  const first = f.launch()
  first.child.emit('error', new Error('spawn'))
  first.child.emit('close')
  assert.equal(f.desktop.status(f.web).phase, 'closed')
  const second = f.launch()
  second.child.ready()
  second.child.stdout.write('whale:failed\n')
  assert.equal(f.desktop.status(f.web).active, true)
  assert.equal(f.desktop.authorized(second.native), false)
})

test('字幕端口校验、保存和切换不改变开关，也不沿用旧服务的关闭标记', () => {
  const { desktop, web, env, cmd, launch } = fixture()
  assert.equal(desktop.status(web).speechPort, 8793)
  for (const port of [0, 65536, 1.1, '9000', null, 'localhost:9000']) {
    assert.equal(cmd(web, 'speechPort', { port }), 400)
    assert.equal(fixture(false, undefined, port).desktop.status(web).speechPort, 8793)
  }
  assert.equal(env.saved, undefined)
  assert.equal(cmd(web, 'speechPort', { port: 1 }), 200)
  assert.equal(env.saved.speech, false)
  const { child, native } = launch()
  child.ready()
  assert.equal(desktop.status(native).speechPort, 1)
  assert.equal(cmd(native, 'speech', { on: true }), 200)
  assert.equal(cmd(native, 'remember', { speechDismissed: 'A' }), 200)
  assert.equal(cmd(native, 'speechPort', { port: 65535 }), 200)
  assert.equal(env.saved.speech, true)
  assert.equal(env.saved.speechPort, 65535)
  assert.equal(desktop.status(web).memory.speechDismissed, '')
  assert.equal(fixture(false, undefined, env.saved.speechPort).desktop.status(web).speechPort, 65535)
})

function browser() {
  const w = {
    ...clock(), AbortController, window: {}, root: { style: {} },
    presenterActive: true, presenterGeneration: 0, dshwInNativeWindow: false,
    localWidget: true, configLoaded: true, speechEnabled: false, speechPort: 8793,
    bubbleOn: true, bubbleBox: {}, textBox: {}, bubbleShown: false, bubbleScene: null,
    waitShown: false, costBubbleActive: false, turnCostCloseMs: 0,
    bubbleRoundOn: false, bubbleSeqIdx: 0, bubbleRandomActive: false,
    bubbleRandomLines: null, lastHintText: null, bubbleLiveMods: null,
    bubbleClearAll() {}, bubbleCloseVisual() { w.waitShown = false },
    sceneOpen(kind, render) {
      w.bubbleScene = { kind }
      w.bubbleShown = true
      w.waitShown = kind === 'wait'
      w.costBubbleActive = kind === 'cost'
      render()
    },
    bubbleRenderModules(mods) { w.text = mods[0]?.text },
    bubbleRenderCostMods() {}, bubbleRenderWaitMods() {},
    rememberPresentation(data) { w.remembered = data },
    bubbleShowSeqNext() { w.overwritten = true },
    fetch() { throw Error('unexpected fetch') },
  }
  const source = [
    section(widget, 'function isLocalWidgetPage(', 'function localToggle('),
    section(widget, 'function bubbleNext()', 'function showCostBubble('),
    section(widget, 'var USAGE_ALERT_TTL =', '// ===== v761（#161 C5）：等待交互'),
    section(widget, 'function hideWaitBubble()', '// v777（用户反馈「授权提示'),
    section(widget, 'function clearPresentation()', 'function modelNoticeKeys('),
    section(widget, 'function setPresenter(', 'function renderWindowStatus('),
    section(widget, 'var SPEECH_TTL =', "window.addEventListener('pagehide', stopSpeechPolling)"),
  ].join('\n')
  vm.runInNewContext(source, w)
  w.say = (rev, text) => w.speechApply({ ok: true, rev, text, ts: w.Date.now() * 1e6, state: 'speaking' })
  return w
}

function menuBrowser() {
  const w = browser()
  function element() {
    return {
      style: {}, appendChild(child) { child.parentNode = this }, setAttribute() {}, focus() {}, select() {},
      addEventListener(name, fn) { this[name] = fn },
    }
  }
  Object.assign(w, {
    windowBusy: false, windowRequestId: 0, menuBox: element(), document: { createElement: element },
    dshwvToast(message) { w.toast = message },
  })
  vm.runInNewContext([
    section(widget, 'function menuLabel(', 'var scaleInput ='),
    section(widget, 'function localToggle(', '// —— Codex 本机统计开关'),
    section(widget, 'function renderWindowStatus(', 'async function windowRequest('),
    section(widget, 'async function changeWindowSetting(', 'async function syncWindowStatus('),
  ].join('\n'), w)
  return w
}

test('字幕开关独立保存，关闭立即停止轮询并恢复提醒，重开沿用端口', async () => {
  const { desktop, web, env, cmd } = fixture()
  const w = menuBrowser()
  const calls = []
  w.fetch = (url, { signal }) => new Promise(resolve => {
    calls.push({ url, signal })
    signal.addEventListener('abort', () => resolve({ ok: false }))
  })
  w.windowRequest = data => {
    assert.equal(cmd(web, data.action, data), 200)
    return desktop.status(web)
  }
  w.renderWindowStatus(desktop.status(web))
  assert.equal(w.speechToggle.checked, false)
  assert.equal(w.speechState.textContent, '已关闭')
  await w.changeWindowSetting('speechPort', 9123)
  assert.equal(calls.length, 0)

  const toggle = async on => {
    w.speechToggle.checked = on
    const saved = w.speechToggle.change()
    assert.equal(w.speechState.textContent, '保存中')
    await saved
    assert.equal(env.saved.speech, on)
    assert.equal(env.saved.speechPort, 9123)
    assert.equal(w.speechState.textContent, on ? '已开启' : '已关闭')
  }
  await toggle(true)
  assert.equal(calls[0].url, 'http://127.0.0.1:9123/speech.json')
  w.say('A', 'hello')
  w.whaleSysPush({ kind: 'alert', rank: 1, mods: [{ text: 'budget' }] })
  const off = toggle(false)
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(w.whaleSysItem.kind, 'alert')
  await off
  w.advance(20000)
  w.renderWindowStatus(desktop.status(web))
  assert.equal(calls.length, 1)
  await toggle(true)
  assert.equal(calls[1].url, calls[0].url)
  await toggle(false)
})

test('开启字幕保存失败时回到关闭状态，不访问语音服务', async () => {
  const { desktop, web } = fixture()
  const w = menuBrowser()
  let polls = 0
  w.fetch = () => { polls++ }
  w.windowRequest = async () => { throw Error('unavailable') }
  w.syncWindowStatus = () => w.renderWindowStatus(desktop.status(web))
  w.renderWindowStatus(desktop.status(web))
  w.speechToggle.checked = true
  await w.speechToggle.change()
  assert.match(w.toast, /设置未生效/)
  assert.equal(w.speechToggle.checked, false)
  assert.equal(w.speechToggle.disabled, false)
  assert.equal(w.speechState.textContent, '已关闭')
  assert.equal(polls, 0)
})

test('端口输入支持回车提交、Esc 撤销，状态轮询保留草稿', () => {
  const w = menuBrowser()
  w.changeWindowSetting = (action, value) => { w.saved = { action, value } }
  const input = w.speechPortInput
  const key = key => input.keydown({ key, preventDefault() {}, stopPropagation() {} })
  for (const invalid of ['', '-1', '0', '2.5', '1e3', '65536', '127.0.0.1:3000']) {
    input.value = invalid
    w.speechPortApply.click()
    assert.equal(w.saved, undefined)
    assert.match(w.toast, /65535/)
  }
  input.value = '9100'
  input.input()
  assert.equal(w.speechPortApply.disabled, false)
  w.syncSpeechPort(9000)
  assert.equal(input.value, '9100')
  key('Escape')
  assert.equal(input.value, '9000')
  assert.equal(w.speechPortApply.disabled, true)
  input.value = '9100'
  key('Enter')
  assert.deepEqual(w.saved, { action: 'speechPort', value: 9100 })
})

test('切换端口立即取消旧轮询并从新服务获取当前字幕', async () => {
  const w = browser()
  w.speechPortInput = { value: '8793' }
  w.speechEnabled = true
  const calls = []
  w.fetch = (url, options) => new Promise(resolve => calls.push({ url, options, resolve }))
  w.say('old', 'previous')
  w.speechDismissedRev = 'A'
  const previous = w.speechPoll()
  w.syncSpeechPort(9123)
  w.updateSpeechPolling()
  assert.equal(calls[0].url, 'http://127.0.0.1:8793/speech.json?since=old')
  assert.equal(calls[0].options.signal.aborted, true)
  assert.equal(w.bubbleShown, false)
  assert.equal(w.speechPortInput.value, '9123')
  assert.equal(calls[1].url, 'http://127.0.0.1:9123/speech.json')
  assert.equal(calls[1].options.credentials, 'omit')
  calls[0].resolve({ ok: true, json: async () => ({ ok: true, state: 'speaking', text: 'late', rev: 3, ts: w.Date.now() * 1e6 }) })
  await previous
  assert.equal(w.bubbleShown, false)
  w.say('A', 'new')
  assert.equal(w.text, 'new')
  w.stopSpeechPolling()
  calls[1].resolve({ ok: false })
  assert.match(index, /http:\/\/127\.0\.0\.1:\*\/speech\.json/)
})

test('授权期间仅保留最新字幕，点击按该条版本收起，先前的费用恢复', () => {
  const w = browser()
  w.whaleSysPush({ kind: 'cost', rank: 3, amount: 1 })
  w.advance(30)
  w.say('A', 'first')
  w.whaleSysPush({ kind: 'wait', rank: 4, waitKind: 'approval' })
  w.say('B', 'second')
  w.say('C', 'third')
  assert.equal(w.bubbleScene.kind, 'wait')
  assert.equal(w.whaleSysQueue.map(item => item.kind).join(','), 'speech,cost')
  w.hideWaitBubble()
  assert.equal(w.text, 'third')
  w.showBubble()
  assert.equal(w.overwritten, undefined)
  w.bubbleNext()
  assert.equal(w.remembered.speechDismissed, 'C')
  assert.equal(w.bubbleScene.kind, 'cost')
  w.say('C', 'third')
  assert.equal(w.bubbleScene.kind, 'cost')
  w.say('D', 'next')
  assert.equal(w.text, 'next')
})

test('字幕服务断开或无响应时独立计时到期，提醒继续展示', async () => {
  const w = browser()
  w.say(0, 'hello')
  w.whaleSysPush({ kind: 'alert', rank: 1, mods: [{ text: 'budget' }] })
  w.speechEnabled = true
  let signal
  w.fetch = (_, options) => new Promise((resolve, reject) => {
    signal = options.signal
    signal.addEventListener('abort', () => reject(new Error('timeout')))
  })
  const pending = w.speechPoll()
  w.advance(10001)
  assert.equal(signal.aborted, true)
  await pending
  w.advance(110000)
  assert.equal(w.text, 'budget')
  assert.equal(w.whaleSysItem.kind, 'alert')
  w.stopSpeechPolling()
})

test('过期、无效时间或停止说话都会清除等待中的字幕', () => {
  for (const patch of [{ ts: 'invalid' }, { ts: 0 }, { state: 'idle' }, { ts: 1e21 }]) {
    const w = browser()
    w.whaleSysPush({ kind: 'wait', waitKind: 'question' })
    w.say(1, 'queued')
    w.speechApply({ ok: true, state: 'speaking', text: 'old', rev: 2, ...patch })
    assert.equal(w.whaleSysQueue.length, 0)
    assert.equal(w.whaleSysItem.kind, 'wait')
    w.hideWaitBubble()
    assert.equal(w.bubbleShown, false)
  }
})

test('默认关闭，远端页面和非展示端不轮询，取消后忽略晚到的字幕', async () => {
  const w = browser()
  assert.equal(w.isLocalWidgetPage(new URL('https://example.org')), false)
  assert.equal(w.isLocalWidgetPage(new URL('http://localhost:3080')), true)
  let resolve, opts
  w.fetch = (_, options) => { opts = options; return new Promise(r => { resolve = r }) }
  w.updateSpeechPolling()
  w.speechEnabled = true
  w.localWidget = false
  w.updateSpeechPolling()
  w.localWidget = true
  w.presenterActive = false
  w.updateSpeechPolling()
  assert.equal(opts, undefined)
  w.presenterActive = true
  const pending = w.speechPoll()
  assert.equal(opts.credentials, 'omit')
  assert.equal(opts.redirect, 'error')
  w.stopSpeechPolling()
  assert.equal(opts.signal.aborted, true)
  resolve({ ok: true, json: async () => ({ ok: true, state: 'speaking', text: 'late', rev: 1, ts: w.Date.now() * 1e6 }) })
  await pending
  assert.equal(w.bubbleShown, false)
  assert.equal(w.speechPollTimer, null)
})

test('切换展示端只执行一次，先关菜单再隐藏，恢复尺寸后重新定位', () => {
  const w = browser()
  const calls = []
  Object.assign(w, {
    drag: null, menuOpen: true, dshwvAudioSuspendNow() {},
    closeMenu() { calls.push('close:' + (w.root.style.display || 'visible')) },
    adoptPresentation() {}, applyAnchorPos() { calls.push('anchor:' + (w.root.style.display || 'visible')) },
    settle() {}, loadSizeCfg() {}, loadUsageSettings() {}, loadBubbleCfg() {}, loadAudio() {},
  })
  w.setPresenter(false, {})
  w.setPresenter(false, {})
  assert.equal(w.root.style.display, 'none')
  w.setPresenter(true, {})
  assert.deepEqual(calls, ['close:visible', 'anchor:visible'])
})

test('已打开独立窗口时新加载的页内挂件立即让出展示权', () => {
  const w = browser()
  Object.assign(w, { presenterActive: null, drag: null, menuOpen: false, dshwvAudioSuspendNow() {} })
  w.setPresenter(false, {})
  assert.equal(w.window.__dshwNativeYield, true)
  assert.equal(w.root.style.display, 'none')
})

test('页面快照排除全屏遮罩和空区域，保留提示条和可见鲸鱼', () => {
  const html = source('assets/window.html')
  const node = (name, left, top, right, bottom) => ({
    classList: [name], getBoundingClientRect: () => ({ left, top, right, bottom }),
  })
  const whale = Object.assign(node('dshwv-img', 2.5, 3, 40, 50), { complete: true, naturalWidth: 200 })
  const nodes = [whale, node('dshwv-toast', 50, 70, 100, 90), node('dshwv-usage-mask', 0, 0, 120, 100)]
  const window = { innerWidth: 120, innerHeight: 100, __dshWhaleRoot: { querySelector: () => whale } }
  vm.runInNewContext(section(html, 'window.__dshwGetWindowRegion =', '</script>'), {
    window, document: { querySelectorAll: () => nodes },
    getComputedStyle: n => ({ visibility: 'visible', opacity: n.opacity ?? 1 }),
  })
  assert.equal(window.__dshwGetWindowRegion(), '120,100;2.5,3,40,50;50,70,100,90')
  whale.opacity = 0
  assert.equal(window.__dshwGetWindowRegion(), '')
})
