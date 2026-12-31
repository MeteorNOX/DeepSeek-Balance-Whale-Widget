// MOD 运行时行为测试：Node vm + 最小 fake 环境（window/document/eventBus/api/loadScript/kernel）。
// 覆盖：加载/注册/list/setEnabled 持久化/事件隔离/异常 setup 自动禁用/清理/不可用能力/示例 MOD/重试/缺 define/dispose/二次 init。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test, run, installFatalHandlers, REPO_ROOT } from './harness.mjs'
import { mergeSizeConfig } from '../lib/config.mjs'

installFatalHandlers()
const ASSETS = path.join(REPO_ROOT, 'assets')
const MODS_SRC = fs.readFileSync(path.join(ASSETS, 'whale-mods.js'), 'utf8')
const MODS_DIR = path.join(ASSETS, 'mods')
// Synthetic press listener for the runtime contract tests only.
const SAMPLE_SRC = `window.__DSHWhaleMods.define('sample-pulse',{
  setup(ctx){ctx.on('press',()=>ctx.widget.triggerBeat({intensity:ctx.settings.get('intensity')}))}
})`
const BASE = 'http://127.0.0.1:1/dsh-whale/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 扫描 assets/mods/<id>/mod.json，模拟宿主 GET mods.json 的输出（host 自己会解析相对 image）。 */
function readBuiltinManifest() {
  const out = []
  for (const d of fs.readdirSync(MODS_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const mf = path.join(MODS_DIR, d.name, 'mod.json')
    if (!fs.existsSync(mf)) continue
    const raw = JSON.parse(fs.readFileSync(mf, 'utf8'))
    const item = Object.assign({}, raw, { id: d.name, file: d.name + '/' + (raw.entry || 'index.js') })
    delete item.entry
    if (typeof item.image === 'string' && item.image) {
      const img = item.image.trim()
      if (!/^data:image\//i.test(img) && !/^https?:\/\//i.test(img)) {
        if (/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(img) && img.indexOf('..') < 0) item.image = d.name + '/' + img
        else delete item.image
      }
    }
    out.push(item)
  }
  return out
}

function modSrc(id, body) {
  return `(function (root) { root.__DSHWhaleMods.define(${JSON.stringify(id)}, { ${body} }); })(window);`
}

/** vm 沙箱内创建的对象/数组原型属于另一 realm，deepStrictEqual 前需转为本 realm 普通值。 */
function plain(v) { return JSON.parse(JSON.stringify(v)) }

function makeStorage() {
  const m = new Map()
  return {
    getItem(k) { return m.has(k) ? m.get(k) : null },
    setItem(k, v) { m.set(String(k), String(v)) },
    removeItem(k) { m.delete(k) },
    key(i) { return [...m.keys()][i] === undefined ? null : [...m.keys()][i] },
    get length() { return m.size },
    dump() { return Object.fromEntries(m) },
  }
}

function makeEnv(opts = {}) {
  const {
    initialSize = { scale: 1, mods: { enabled: {}, settings: {} }, unknownTop: 'keep' },
    platform = 'web',
    manifest = null,
    scripts = {},
    dom = false,
    audio = false,
    storage = null,
    kernel = true,
    failManifest = false,
    failScriptOnce = null,
    configure = null,
  } = opts
  const state = { size: JSON.parse(JSON.stringify(initialSize)) }
  const writes = []
  const loadCalls = []
  const winEvents = []
  const logs = []
  const beats = []
  const testData = { setupCalls: 0, cleanupCalls: 0, seen: [], timerFired: 0, uiMounted: 0, uiCleanup: 0, read: null, storageKeys: null }
  let failWrites = false
  let manifestFails = failManifest
  let currentManifest = manifest || readBuiltinManifest().concat(PULSE_META)
  let flakyFailed = false
  const busHandlers = new Map()
  const busEmitted = []
  const bus = {
    on(ev, fn) {
      if (!busHandlers.has(ev)) busHandlers.set(ev, [])
      busHandlers.get(ev).push(fn)
      return () => { const a = busHandlers.get(ev) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) }
    },
    off(ev, fn) { const a = busHandlers.get(ev) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) },
    emit(ev, payload) { busEmitted.push({ ev, payload }); for (const fn of [...(busHandlers.get(ev) || [])]) fn(payload) },
  }

  async function api(p, o) {
    const method = (o && o.method) || 'GET'
    if (/mods\.json$/.test(String(p))) {
      if (manifestFails) throw new Error('manifest load failed (test)')
      return { ok: true, mods: JSON.parse(JSON.stringify(currentManifest)) }
    }
    const key = String(p).replace(/^.*size\.json$/, 'size.json')
    if (key === 'size.json') {
      if (method === 'PUT') {
        if (failWrites) return { ok: false, error: 'write failed (test)' }
        const body = JSON.parse(JSON.stringify(o.body || {}))
        writes.push(body)
        state.size = body
        return Object.assign({ ok: true }, state.size)
      }
      return JSON.parse(JSON.stringify(state.size))
    }
    return { ok: true }
  }

  async function loadScript(url) {
    loadCalls.push(url)
    const rel = String(url).includes('/asset/mods/') ? String(url).split('/asset/mods/')[1] : String(url).split('/').pop()
    if (failScriptOnce && (rel === failScriptOnce || rel.split('/').pop() === failScriptOnce) && !flakyFailed) {
      flakyFailed = true
      throw new Error('transient load failure (test)')
    }
    let src = scripts[rel]
    if (src === undefined) src = scripts[rel.split('/').pop()]
    if (src === undefined && rel === 'sample-pulse/index.js') src = SAMPLE_SRC
    if (src === undefined) throw new Error('unexpected mod script: ' + url)
    vm.runInContext(src, sandbox)
  }

  const sandbox = {
    console: {
      log: (...a) => logs.push(a.map(String).join(' ')),
      info: (...a) => logs.push(a.map(String).join(' ')),
      warn: (...a) => logs.push(a.map(String).join(' ')),
      error: (...a) => logs.push(a.map(String).join(' ')),
      debug: () => {},
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
    CustomEvent: function (type, init) { return { type, detail: init && init.detail } },
    dispatchEvent(ev) { winEvents.push(ev); return true },
    addEventListener() {}, removeEventListener() {},
    __test: testData,
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  if (dom) {
    sandbox.document = {
      createElement() {
        return { style: {}, children: [], appendChild() {}, removeChild() {}, addEventListener() {}, setAttribute() {}, remove() {}, ownerDocument: null }
      },
      addEventListener() {}, removeEventListener() {},
    }
  }
  if (audio) {
    sandbox.AudioContext = function AudioContext() {
      this.close = () => Promise.resolve()
      this.createOscillator = () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, setValueAtTime() {} } })
      this.createGain = () => ({ connect() {}, gain: { value: 0 } })
      this.destination = {}
      this.currentTime = 0
      this.state = 'running'
      this.resume = () => Promise.resolve()
    }
  }
  if (kernel) sandbox.__dshWhaleKernel = { widget: { triggerBeat(o) { beats.push(o); return true } } }
  if (configure) configure(sandbox)

  vm.createContext(sandbox)
  vm.runInContext(MODS_SRC, sandbox)
  const factory = sandbox.__DSHWhaleModsFactory
  assert.equal(typeof factory, 'function', 'whale-mods.js 应定义 window.__DSHWhaleModsFactory')
  const runtime = factory({ base: BASE, api, eventBus: bus, platform, storage, loadScript, scriptTimeoutMs: 300 })
  return {
    sandbox, runtime, state, writes, loadCalls, winEvents, logs, beats, testData, busHandlers, busEmitted, api,
    exposed: sandbox.__DSHWhaleMods,
    setFailWrites(v) { failWrites = !!v },
    setFailManifest(v) { manifestFails = !!v },
    setManifest(v) { currentManifest = Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : [] },
  }
}

const PULSE_META = {
  image:'data:image/svg+xml;base64,PHN2Zy8+', id: 'sample-pulse', file: 'sample-pulse/index.js', name: '示例：按压脉冲', defaultEnabled: false, order: 10,
  capabilities: ['window'], platforms: ['web', 'desktop'], hasCustomUi: true,
  settingsSchema: { intensity: { type: 'number', min: 0, max: 1, step: 0.05, default: 0.25, label: '脉冲强度' } },
  settingsDefaults: { intensity: 0.25 },
}

test('init：manifest 经 mods.json 加载、runtime 暴露 define、list 字段齐全、通知仅一次 init、二次 init 幂等', async () => {
  const env = makeEnv()
  const notifs = []
  const off = env.runtime.subscribe((snap, detail) => notifs.push({ len: snap.length, detail }))
  assert.equal(typeof env.runtime.define, 'function', 'window.__DSHWhaleMods 必须暴露 define(id, def) 供 MOD 脚本注册')
  for (const k of ['init', 'list', 'get', 'setEnabled', 'isEnabled', 'emit', 'subscribe', 'mountSettings', 'updateSetting', 'clearSettings', 'refresh', 'dispose']) {
    assert.equal(typeof env.runtime[k], 'function', `runtime 缺少 ${k}`)
  }
  assert.equal(env.exposed, env.runtime, 'factory 应尽早把 runtime 挂到 window.__DSHWhaleMods')

  const l = await env.runtime.init()
  assert.equal(env.loadCalls.length, 0, '清单经 mods.json 读取，未启用任何 MOD 时不应加载脚本')
  assert.equal(Array.isArray(l), true)
  assert.equal(l.length, readBuiltinManifest().length+1, '实际清单和测试夹具均已加载')
  const e = l.find((x) => x.id === 'sample-pulse')
  assert.ok(e, '应加载测试夹具')
  assert.equal(e.id, 'sample-pulse')
  assert.equal(e.file, 'sample-pulse/index.js')
  assert.equal(e.name, '示例：按压脉冲')
  assert.equal(e.defaultEnabled, false)
  assert.equal(e.enabled, false)
  assert.equal(e.active, false)
  assert.equal(e.status, 'disabled')
  assert.equal(e.available, true)
  assert.equal(e.hasCustomUi, true)
  assert.equal(e.order, 10)
  assert.deepEqual(plain(e.capabilities), ['window'])
  assert.ok(Array.isArray(e.platforms) && e.platforms.includes('web'))
  assert.deepEqual(plain(e.settingsDefaults), { intensity: 0.25 })
  assert.equal(e.settings.intensity, 0.25)
  assert.ok(e.settingsSchema && typeof e.settingsSchema.intensity === 'object')

  assert.equal(notifs.length, 1, 'init 期间中间通知应抑制，仅发一次 init')
  assert.equal(notifs[0].detail.type, 'init')
  assert.equal(notifs[0].len, l.length)
  assert.ok(env.winEvents.some((ev) => ev.type === 'dshw:mods-changed' && ev.detail && ev.detail.type === 'init'), '应派发 window dshw:mods-changed init')
  assert.ok(env.busEmitted.some((x) => x.ev === 'mods-changed' && x.payload && x.payload.type === 'init'), '应派发 eventBus mods-changed init')

  const l2 = await env.runtime.init()
  assert.equal(l2.length, l.length)
  assert.equal(env.loadCalls.length, 0, '二次 init 不应重复加载脚本')
  off()
})

test('sample-pulse：启用→setup/持久化→press 触发 triggerBeat→设置读写/夹紧/非法/回滚→禁用清理→幂等', async () => {
  const env = makeEnv()
  const notifs = []
  env.runtime.subscribe((s, d) => notifs.push(d))
  await env.runtime.init()

  const r = await env.runtime.setEnabled('sample-pulse', true)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.enabled, true)
  assert.equal(r.active, true)
  assert.equal(r.status, 'active')
  let e = env.runtime.get('sample-pulse')
  assert.equal(e.status, 'active')
  assert.equal(e.active, true)
  assert.equal(e.enabled, true)
  assert.equal(e.hasCustomUi, true)
  assert.ok(env.loadCalls.some((u) => u.endsWith('asset/mods/sample-pulse/index.js')), '启用时应加载 sample-pulse/index.js')
  assert.ok(notifs.some((d) => d.type === 'enabled' && d.id === 'sample-pulse' && d.enabled === true), '应有 enabled(starting) 通知')
  assert.ok(notifs.some((d) => d.type === 'status' && d.id === 'sample-pulse' && d.status === 'active'), '应有 status(active) 通知')

  // 持久化：GET size → 合并 mods → PUT 全量；保留未知顶层字段；默认值不落盘
  assert.equal(env.writes.length, 1, '启用应写盘一次')
  let w = env.writes[0]
  assert.equal(w.mods.enabled['sample-pulse'], true)
  assert.equal(w.unknownTop, 'keep', 'PUT 应保留未知顶层字段')
  assert.equal(w.scale, 1)
  assert.equal(w.mods.settings && w.mods.settings['sample-pulse'] ? ('intensity' in w.mods.settings['sample-pulse']) : false, false, '默认值不应写入 mods.settings')
  assert.equal(env.state.size.mods.enabled['sample-pulse'], true, 'host 上 enabled 应为 true')

  // press → 默认强度 0.25
  env.runtime.emit('press', { x: 1 })
  assert.equal(env.beats.length, 1, 'press 应触发 triggerBeat')
  assert.equal(env.beats[0].intensity, 0.25)

  // 设置：0.6 生效并落盘
  const s1 = await env.runtime.updateSetting('sample-pulse', 'intensity', 0.6)
  assert.equal(s1.ok, true, JSON.stringify(s1))
  assert.equal(s1.changed, true)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 0.6)
  assert.equal(env.writes.length, 2)
  w = env.writes[1]
  assert.equal(w.mods.settings['sample-pulse'].intensity, 0.6)
  assert.equal(w.mods.enabled['sample-pulse'], true)
  env.runtime.emit('press', {})
  assert.equal(env.beats[1].intensity, 0.6)
  assert.ok(notifs.some((d) => d.type === 'settings' && d.id === 'sample-pulse' && d.key === 'intensity' && d.value === 0.6), '应有 settings 通知')

  // 夹紧：5 → 1
  const s2 = await env.runtime.updateSetting('sample-pulse', 'intensity', 5)
  assert.equal(s2.ok, true)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 1)
  // 非法值不改内存、不写盘
  const beforeWrites = env.writes.length
  const s3 = await env.runtime.updateSetting('sample-pulse', 'intensity', 'abc')
  assert.equal(s3.ok, false)
  assert.ok(s3.error)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 1)
  assert.equal(env.writes.length, beforeWrites)
  // 同值重复 → changed:false 不写盘
  const s4 = await env.runtime.updateSetting('sample-pulse', 'intensity', 1)
  assert.equal(s4.ok, true)
  assert.equal(s4.changed, false)
  assert.equal(env.writes.length, beforeWrites)

  // 写失败 → 回滚内存 + rollback 通知
  env.setFailWrites(true)
  const s5 = await env.runtime.updateSetting('sample-pulse', 'intensity', 0.4)
  assert.equal(s5.ok, false, JSON.stringify(s5))
  assert.equal(s5.rolledBack, true)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 1, '写失败应回滚设置值')
  assert.ok(notifs.some((d) => d.type === 'rollback'), '应有 rollback 通知')
  env.setFailWrites(false)

  // 禁用：清理 press 订阅，不再触发
  const r2 = await env.runtime.setEnabled('sample-pulse', false)
  assert.equal(r2.ok, true)
  assert.equal(r2.enabled, false)
  e = env.runtime.get('sample-pulse')
  assert.equal(e.status, 'disabled')
  assert.equal(e.active, false)
  assert.equal((env.busHandlers.get('press') || []).length, 0, '停用后 press 订阅应清理')
  const beatCount = env.beats.length
  env.runtime.emit('press', {})
  assert.equal(env.beats.length, beatCount, '停用后 press 不应再触发')
  assert.equal(env.state.size.mods.enabled['sample-pulse'], false)

  // 幂等：同状态再调 → changed:false，不写盘
  const cnt = env.writes.length
  const r3 = await env.runtime.setEnabled('sample-pulse', false)
  assert.equal(r3.ok, true)
  assert.equal(r3.changed, false)
  assert.equal(env.writes.length, cnt, '幂等调用不应写盘')
})

test('异常 setup 自动禁用且事件/状态隔离；事件仅投递给监听者；启用/禁用清理定时器与订阅', async () => {
  const manifest = [
    { id: 'm-bad', file: 'm-bad.js', name: '坏 MOD', defaultEnabled: true, order: 1, capabilities: ['window'], platforms: ['web'] },
    { id: 'm-good', file: 'm-good.js', name: '好 MOD', defaultEnabled: false, order: 2, capabilities: ['window'], platforms: ['web'] },
    { id: 'm-storage', file: 'm-storage.js', name: '存储 MOD', defaultEnabled: false, order: 3, capabilities: ['window', 'storage'], platforms: ['web'] },
  ]
  const scripts = {
    'm-bad.js': modSrc('m-bad', `setup: function () { throw new Error('boom-setup-marker'); }`),
    'm-good.js': modSrc('m-good', `setup: function (ctx) {
      var T = window.__test;
      T.setupCalls++;
      var off = ctx.on('ping', function (p) { T.seen.push(p); });
      ctx.setTimeout(function () { T.timerFired++; }, 40);
      return function () { T.cleanupCalls++; try { off(); } catch (e) {} };
    }`),
    'm-storage.js': modSrc('m-storage', `setup: function (ctx) {
      var T = window.__test;
      ctx.storage.set('n', 5);
      T.read = ctx.storage.get('n', 0);
      T.storageKeys = ctx.storage.keys();
    }`),
  }
  const storage = makeStorage()
  const env = makeEnv({ manifest, scripts, storage })
  const l = await env.runtime.init()
  assert.equal(l.length, 3)
  // 默认启用的坏 MOD：setup 抛错 → 自动禁用，lastError 记录，写回 false
  const bad = env.runtime.get('m-bad')
  assert.equal(bad.status, 'error')
  assert.equal(bad.enabled, false)
  assert.equal(bad.active, false)
  assert.equal(bad.available, true)
  assert.match(String(bad.lastError || ''), /boom-setup-marker/)
  assert.equal(env.state.size.mods.enabled['m-bad'], false, '自动禁用应写回 enabled=false')
  assert.ok(env.writes.some((w) => w.mods.enabled['m-bad'] === false), '应有写回 false 的 PUT')
  // 列表排序 order 升序
  assert.deepEqual(Array.from(l, (e) => e.id), ['m-bad', 'm-good', 'm-storage'])

  // 好 MOD 未启用：ping 不投递
  env.runtime.emit('ping', { v: 1 })
  assert.equal(env.testData.seen.length, 0)
  // 启用好 MOD：setup 一次、监听 ping
  const r = await env.runtime.setEnabled('m-good', true)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(env.testData.setupCalls, 1)
  assert.equal(env.runtime.get('m-good').status, 'active')
  env.runtime.emit('ping', { v: 2 })
  assert.deepEqual(env.testData.seen, [{ v: 2 }])
  // 坏 MOD 状态不受影响
  assert.equal(env.runtime.get('m-bad').status, 'error')
  // 停用：清理回调一次、ping 订阅移除、定时器被清除（等 80ms 不触发）
  const r2 = await env.runtime.setEnabled('m-good', false)
  assert.equal(r2.ok, true)
  assert.equal(env.testData.cleanupCalls, 1)
  assert.equal((env.busHandlers.get('ping') || []).length, 0)
  env.runtime.emit('ping', { v: 3 })
  assert.equal(env.testData.seen.length, 1, '停用后不应再投递')
  await sleep(80)
  assert.equal(env.testData.timerFired, 0, '停用时应清理 MOD 定时器')

  // 存储 MOD：storage 后端 + 命名空间
  const rs = await env.runtime.setEnabled('m-storage', true)
  assert.equal(rs.ok, true, JSON.stringify(rs))
  assert.equal(env.testData.read, 5)
  assert.deepEqual(plain(env.testData.storageKeys), ['n'])
  assert.equal(storage.dump()['dsh-whale:mods:m-storage:n'], '5', 'storage 键应带命名空间')
  await env.runtime.setEnabled('m-storage', false)

  // 再次启用坏 MOD：仍失败、不抛、保持 error
  const rb = await env.runtime.setEnabled('m-bad', true)
  assert.equal(rb.ok, false)
  assert.equal(rb.status, 'error')
  assert.equal(rb.autoDisabled, true)
  assert.match(String(rb.error || ''), /boom/)
  assert.equal(env.runtime.get('m-bad').enabled, false)
  assert.equal(env.runtime.get('m-bad').status, 'error')
  // 未知 id
  const rn = await env.runtime.setEnabled('nope', true)
  assert.equal(rn.ok, false)
  assert.match(String(rn.error || ''), /nope/)
})

test('不可用能力/平台不匹配/非法 file：列 unavailable 且带原因；enable 拒绝不写盘；能力齐全时可启用', async () => {
  const entries = [
    { id: 'cap-dom', file: 'noop.js', name: 'DOM', capabilities: ['dom'], platforms: ['web'] },
    { id: 'cap-audio', file: 'noop.js', name: 'Audio', capabilities: ['audio'], platforms: ['web'] },
    { id: 'cap-electron', file: 'noop.js', name: 'E', capabilities: ['electron'], platforms: ['web'] },
    { id: 'cap-native', file: 'noop.js', name: 'N', capabilities: ['native'], platforms: ['web'] },
    { id: 'cap-global', file: 'noop.js', name: 'G', capabilities: ['global-input'], platforms: ['web'] },
    { id: 'cap-sysaudio', file: 'noop.js', name: 'S', capabilities: ['system-audio'], platforms: ['web'] },
    { id: 'cap-desk', file: 'noop.js', name: 'D', capabilities: ['desktop-window'], platforms: ['web'] },
    { id: 'cap-unknown', file: 'noop.js', name: 'U', capabilities: ['warp-drive'], platforms: ['web'] },
    { id: 'plat-linux', file: 'noop.js', name: 'L', capabilities: [], platforms: ['linux'] },
    { id: 'bad-file', file: '../evil.js', name: 'BF', capabilities: [], platforms: ['web'] },
  ]
  const env = makeEnv({ manifest: entries })
  const l = await env.runtime.init()
  assert.equal(l.length, entries.length)
  for (const id of ['cap-dom', 'cap-audio', 'cap-electron', 'cap-native', 'cap-global', 'cap-sysaudio', 'cap-desk', 'cap-unknown', 'plat-linux', 'bad-file']) {
    const e = env.runtime.get(id)
    assert.equal(e.available, false, `${id} 应不可用`)
    assert.equal(e.status, 'unavailable', `${id} status 应为 unavailable`)
    assert.equal(e.enabled, false)
    assert.equal(e.active, false)
    assert.ok(typeof e.unavailableReason === 'string' && e.unavailableReason.length > 0, `${id} 应有中文原因`)
    assert.ok(Array.isArray(e.unavailableReasons) && e.unavailableReasons.length > 0, `${id} 应有 unavailableReasons 数组`)
  }
  // 永久不支持能力原因应说明本版未支持
  assert.match(env.runtime.get('cap-electron').unavailableReason, /Electron|未接入/)
  assert.match(env.runtime.get('cap-native').unavailableReason, /原生|未接入/)
  assert.match(env.runtime.get('cap-global').unavailableReason, /全局|未接入/)
  assert.match(env.runtime.get('cap-sysaudio').unavailableReason, /系统音频|未接入/)
  assert.match(env.runtime.get('cap-desk').unavailableReason, /桌面|未接入/)
  assert.match(env.runtime.get('plat-linux').unavailableReason, /平台|linux/)
  assert.match(env.runtime.get('bad-file').unavailableReason, /file|文件/)

  const writes0 = env.writes.length
  const loads0 = env.loadCalls.length
  const r = await env.runtime.setEnabled('cap-electron', true)
  assert.equal(r.ok, false)
  assert.equal(r.available, false)
  assert.equal(r.enabled, false)
  assert.equal(r.status, 'unavailable')
  assert.ok(typeof r.error === 'string' && r.error.length > 0)
  assert.equal(env.runtime.get('cap-electron').enabled, false, '不可用 MOD 不应改变状态')
  assert.equal(env.writes.length, writes0, '不可用 MOD enable 不应写盘')
  assert.equal(env.loadCalls.length, loads0, '不可用 MOD enable 不应加载脚本')
  // 不可用 MOD 允许关闭（幂等 ok）
  const rf = await env.runtime.setEnabled('cap-electron', false)
  assert.equal(rf.ok, true)
  assert.equal(rf.enabled, false)

  // 能力齐全的环境：dom + audio + storage + window
  const domEnv = makeEnv({
    manifest: [
      { id: 'cap-dom', file: 'caps.js', name: 'DOM', capabilities: ['dom', 'window'], platforms: ['web'] },
      { id: 'cap-audio', file: 'caps.js', name: 'Audio', capabilities: ['audio', 'window'], platforms: ['web'] },
      { id: 'plat-linux', file: 'caps.js', name: 'L', capabilities: [], platforms: ['linux'] },
    ],
    scripts: { 'caps.js': modSrc('cap-dom', 'setup: function () {}') + '\n' + modSrc('cap-audio', 'setup: function () {}') },
    dom: true, audio: true,
  })
  await domEnv.runtime.init()
  assert.equal(domEnv.runtime.get('cap-dom').available, true, 'dom 可用时应 available')
  assert.equal(domEnv.runtime.get('cap-audio').available, true, 'AudioContext 可用时应 available')
  assert.equal(domEnv.runtime.get('cap-audio').status, 'disabled')
  assert.equal(domEnv.runtime.get('plat-linux').available, false, '平台不匹配仍不可用')
  const rd = await domEnv.runtime.setEnabled('cap-dom', true)
  assert.equal(rd.ok, true, JSON.stringify(rd))
  assert.equal(domEnv.runtime.get('cap-dom').status, 'active')
  const ra = await domEnv.runtime.setEnabled('cap-audio', true)
  assert.equal(ra.ok, true, JSON.stringify(ra))
  assert.equal(domEnv.runtime.get('cap-audio').status, 'active')
})

test('加载健壮性：manifest 失败→init 不 reject 返回 [] 且可重试；脚本瞬时失败自动重试；脚本未 define 报错并自动禁用', async () => {
  // manifest 失败可重试
  const env = makeEnv({ failManifest: true })
  const l0 = await env.runtime.init()
  assert.equal(l0.length, 0, 'manifest 加载失败时 init 应 resolve []')
  assert.ok(env.logs.some((s) => /manifest|清单|加载/.test(s)), '应记录告警日志')
  env.setFailManifest(false)
  const l1 = await env.runtime.init()
  assert.equal(l1.length, readBuiltinManifest().length+1, '再次 init 应重试加载 manifest 成功')
  assert.equal(env.runtime.get('sample-pulse').status, 'disabled')

  // 脚本第一次加载失败 → 自动重试一次成功
  const manifest = [
    { id: 'm-flaky', file: 'flaky.js', name: 'flaky', defaultEnabled: false, order: 1, capabilities: ['window'], platforms: ['web'] },
    { id: 'm-nodefine', file: 'nodefine.js', name: 'nodefine', defaultEnabled: false, order: 2, capabilities: ['window'], platforms: ['web'] },
  ]
  const scripts = {
    'flaky.js': modSrc('m-flaky', 'setup: function () { window.__test.setupCalls++; }'),
    'nodefine.js': '/* loaded but never calls define */',
  }
  const env2 = makeEnv({ manifest, scripts, failScriptOnce: 'flaky.js' })
  await env2.runtime.init()
  const r = await env2.runtime.setEnabled('m-flaky', true)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(env2.runtime.get('m-flaky').status, 'active')
  assert.equal(env2.testData.setupCalls, 1)
  const flakyLoads = env2.loadCalls.filter((u) => u.endsWith('flaky.js')).length
  assert.equal(flakyLoads, 2, '脚本瞬时失败应重试一次（共 2 次加载）')

  const rn = await env2.runtime.setEnabled('m-nodefine', true)
  assert.equal(rn.ok, false)
  assert.equal(rn.status, 'error')
  assert.equal(rn.autoDisabled, true)
  assert.match(String(rn.error || ''), /未调用 define/)
  const e = env2.runtime.get('m-nodefine')
  assert.equal(e.enabled, false)
  assert.equal(e.status, 'error')
  assert.match(String(e.lastError || ''), /define/)
  assert.equal(env2.state.size.mods.enabled['m-nodefine'], false, '缺 define 应写回 false')
})

test('dispose：通知一次 dispose、清空 MOD/订阅/UI/定时器、之后不响应；再次 init 复用 defs 不重载脚本', async () => {
  const manifest = [
    { id: 'm-good', file: 'm-good.js', name: '好 MOD', defaultEnabled: true, order: 1, capabilities: ['window'], platforms: ['web'], hasCustomUi: true },
    { id: 'm-ui', file: 'm-ui.js', name: 'UI MOD', defaultEnabled: true, order: 2, capabilities: ['window'], platforms: ['web'], hasCustomUi: true },
  ]
  const scripts = {
    'm-good.js': modSrc('m-good', `setup: function (ctx) {
      var T = window.__test;
      T.setupCalls++;
      var off = ctx.on('ping', function (p) { T.seen.push(p); });
      ctx.setTimeout(function () { T.timerFired++; }, 40);
      return function () { T.cleanupCalls++; try { off(); } catch (e) {} };
    }`),
    'm-ui.js': modSrc('m-ui', `setup: function () {},
      renderSettings: function (container, ctx) {
        var T = window.__test;
        T.uiMounted++;
        container.appendChild({});
        return function () { T.uiCleanup++; };
      }`),
  }
  const env = makeEnv({ manifest, scripts })
  const notifs = []
  env.runtime.subscribe((s, d) => notifs.push({ len: s.length, d }))
  const l = await env.runtime.init()
  assert.equal(l.length, 2)
  assert.equal(env.runtime.get('m-good').status, 'active')
  assert.equal(env.runtime.get('m-ui').status, 'active')
  assert.equal(env.testData.setupCalls, 1)
  env.runtime.emit('ping', { a: 1 })
  assert.equal(env.testData.seen.length, 1)

  // 挂载自定义 UI
  const container = { appendChild() { return {} } }
  const unmount = env.runtime.mountSettings('m-ui', container)
  assert.equal(typeof unmount, 'function', 'mountSettings 应返回清理函数')
  assert.equal(env.testData.uiMounted, 1)
  const offSub = env.runtime.subscribe((s, d) => notifs.push({ len: s.length, d }))

  // dispose
  env.runtime.dispose()
  assert.equal(env.runtime.list().length, 0, 'dispose 后 list() 应为 []')
  assert.equal(env.runtime.get('m-good'), null, 'dispose 后 get() 应为 null')
  assert.equal(env.runtime.isEnabled('m-good'), false, 'dispose 后 isEnabled() 应为 false')
  assert.equal(env.runtime.mountSettings('m-ui', container), null, 'dispose 后 mountSettings() 应为 null')
  assert.equal(env.testData.uiCleanup, 1, 'dispose 应清理已挂载 UI')
  assert.ok(env.testData.cleanupCalls >= 1, 'dispose 应执行 MOD setup 返回的清理函数')
  assert.equal((env.busHandlers.get('ping') || []).length, 0, 'dispose 应清理事件订阅')
  const disposeEvents = env.winEvents.filter((ev) => ev.type === 'dshw:mods-changed' && ev.detail && ev.detail.type === 'dispose')
  assert.equal(disposeEvents.length, 1, 'dispose 应仅派发一次 dispose 通知')
  assert.equal(disposeEvents[0].detail.snapshot.length, 0)
  assert.ok(notifs.some((n) => n.d.type === 'dispose' && n.len === 0), '订阅者应收到 dispose 通知')
  assert.ok(env.busEmitted.some((x) => x.ev === 'mods-changed' && x.payload && x.payload.type === 'dispose'), 'eventBus 应收到 dispose')
  // 之后不再响应
  const seenBefore = env.testData.seen.length
  env.runtime.emit('ping', { a: 2 })
  assert.equal(env.testData.seen.length, seenBefore, 'dispose 后事件不再投递')
  const rx = await env.runtime.setEnabled('m-good', true)
  assert.equal(rx.ok, false, 'dispose 后 setEnabled 应失败')
  await sleep(80)
  assert.equal(env.testData.timerFired, 0, 'dispose 应清理定时器')
  offSub()

  // 再次 init：defs 复用，不重载脚本
  const loadsBefore = env.loadCalls.length
  const l2 = await env.runtime.init()
  assert.equal(l2.length, 2)
  assert.equal(env.loadCalls.length, loadsBefore, '再次 init 应复用已加载 defs，不重载脚本')
  assert.equal(env.runtime.get('m-good').status, 'active', '再次 init 应按持久化 enabled 重新启用')
  assert.equal(env.testData.setupCalls, 2)
})

test('kernel 缺失时示例 MOD 的 triggerBeat 返回 false 不抛错', async () => {
  const env = makeEnv({ kernel: false })
  await env.runtime.init()
  const r = await env.runtime.setEnabled('sample-pulse', true)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.doesNotThrow(() => env.runtime.emit('press', {}))
  assert.equal(env.runtime.get('sample-pulse').status, 'active')
  assert.equal(env.beats.length, 0)
})

test('image 归一化：data URL / https / 相对路径保留，非法（..、绝对、协议、超长、坏扩展）置空；list 带 image', async () => {
  const base = { defaultEnabled: false, capabilities: ['window'], platforms: ['web'] }
  const manifest = [
    { ...base, id: 'm-data', file: 'm-data.js', order: 1, name: 'data', image: 'data:image/png;base64,iVBORw0KGgo=' },
    { ...base, id: 'm-data-svg', file: 'm-data-svg.js', order: 2, name: 'svg', image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
    { ...base, id: 'm-http', file: 'm-http.js', order: 3, name: 'http', image: 'https://example.com/icons/a.png' },
    { ...base, id: 'm-rel', file: 'm-rel.js', order: 4, name: 'rel', image: 'icons/a.png' },
    { ...base, id: 'm-rel-trim', file: 'm-rel-trim.js', order: 5, name: 'trim', image: '  icons/b.webp  ' },
    { ...base, id: 'm-dotdot', file: 'm-dotdot.js', order: 6, name: 'dotdot', image: '../secret.png' },
    { ...base, id: 'm-abs', file: 'm-abs.js', order: 7, name: 'abs', image: '/abs.png' },
    { ...base, id: 'm-proto', file: 'm-proto.js', order: 8, name: 'proto', image: 'javascript:alert(1)' },
    { ...base, id: 'm-badext', file: 'm-badext.js', order: 9, name: 'badext', image: 'icons/a.txt' },
    { ...base, id: 'm-long', file: 'm-long.js', order: 10, name: 'long', image: 'icons/' + 'a'.repeat(520) + '.png' },
    { ...base, id: 'm-bad-data', file: 'm-bad-data.js', order: 11, name: 'baddata', image: 'data:text/html;base64,PHNjcmlwdD4=' },
    { ...base, id: 'm-none', file: 'm-none.js', order: 12, name: 'none' },
  ]
  const env = makeEnv({ manifest })
  await env.runtime.init()
  const byId = Object.fromEntries(env.runtime.list().map((e) => [e.id, e]))
  assert.equal(byId['m-data'].image, 'data:image/png;base64,iVBORw0KGgo=')
  assert.equal(byId['m-data-svg'].image, 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')
  assert.equal(byId['m-http'].image, 'https://example.com/icons/a.png')
  assert.equal(byId['m-rel'].image, 'icons/a.png')
  assert.equal(byId['m-rel-trim'].image, 'icons/b.webp')
  for (const bad of ['m-dotdot', 'm-abs', 'm-proto', 'm-badext', 'm-long', 'm-bad-data', 'm-none']) {
    assert.equal(byId[bad].image, '', `${bad} 的 image 应为空（非法或缺失）`)
  }
  assert.equal('image' in byId['m-none'], true, 'list 条目应始终带 image 字段')
  // 测试夹具的清单 image 也应通过归一化
  const env2 = makeEnv()
  await env2.runtime.init()
  const sample = env2.runtime.list().find((e) => e.id === 'sample-pulse')
  assert.ok(sample && typeof sample.image === 'string' && sample.image.startsWith('data:image/svg+xml'), '示例 MOD 应保留清单 image')
})

test('clearSettings：恢复默认/清空持久化覆盖、通知、幂等、未知 id、写失败回滚', async () => {
  const env = makeEnv({ initialSize: { scale: 1, mods: { enabled: {}, settings: {} }, unknownTop: 'keep' } })
  const notifs = []
  env.runtime.subscribe((s, d) => notifs.push(d))
  await env.runtime.init()
  let r = await env.runtime.setEnabled('sample-pulse', true)
  assert.equal(r.ok, true, JSON.stringify(r))
  const s1 = await env.runtime.updateSetting('sample-pulse', 'intensity', 0.7)
  assert.equal(s1.ok, true)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 0.7)
  const writesBefore = env.writes.length

  // 清空：回到默认 0.25，落盘移除覆盖，通知 settings(cleared)
  const c1 = await env.runtime.clearSettings('sample-pulse')
  assert.equal(c1.ok, true, JSON.stringify(c1))
  assert.equal(c1.changed, true)
  assert.equal(c1.cleared, true)
  assert.deepEqual([...c1.keys], ['intensity'])
  assert.equal(c1.settings.intensity, 0.25)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 0.25, '内存设置应回默认')
  assert.equal(env.runtime.get('sample-pulse').active, true, 'clearSettings 不应停用/重载 MOD')
  assert.equal(env.writes.length, writesBefore + 1, 'clearSettings 应写盘一次')
  let w = env.writes[env.writes.length - 1]
  assert.equal(w.unknownTop, 'keep', '清空设置时 PUT 仍应保留未知顶层字段')
  assert.equal(w.mods.enabled['sample-pulse'], true, '清空设置不应改变 enabled')
  const persistedSet = w.mods.settings && w.mods.settings['sample-pulse']
  assert.equal(Boolean(persistedSet && ('intensity' in persistedSet)), false, '覆盖应被移除（默认值不落盘）')
  assert.ok(notifs.some((d) => d.type === 'settings' && d.id === 'sample-pulse' && d.cleared === true && Array.isArray(d.keys) && d.keys.includes('intensity')), '应有 settings(cleared) 通知')
  assert.ok(notifs.some((d) => d.type === 'settings' && d.id === 'sample-pulse' && d.cleared === true && d.settings && d.settings.intensity === 0.25), 'settings 通知应带清空后的默认值')
  assert.ok(env.winEvents.some((ev) => ev.type === 'dshw:settings' && ev.detail && ev.detail.id === 'sample-pulse' && ev.detail.key === null && ev.detail.source === 'clear' && ev.detail.value && ev.detail.value.intensity === 0.25), '应派发 dshw:settings(clear) 事件')
  assert.ok(env.busEmitted.some((e) => e.ev === 'settings' && e.payload && e.payload.source === 'clear'), '应经 eventBus 发布 settings(clear) 事件')
  env.runtime.emit('press', {})
  assert.equal(env.beats.length, 1)
  assert.equal(env.beats[0].intensity, 0.25, '清空后 press 应使用默认强度')

  // 幂等：已无覆盖 → changed:false、不写盘
  const writesAfterClear = env.writes.length
  const c2 = await env.runtime.clearSettings('sample-pulse')
  assert.equal(c2.ok, true)
  assert.equal(c2.changed, false)
  assert.equal(c2.cleared, true)
  assert.equal(env.writes.length, writesAfterClear, '无覆盖时不应写盘')

  // 未知 id：安全返回 ok:false，不抛错、不写盘
  const c3 = await env.runtime.clearSettings('nope')
  assert.equal(c3.ok, false)
  assert.match(String(c3.error), /未知|nope/)
  assert.equal(env.writes.length, writesAfterClear)

  // 写失败：回滚覆盖与内存设置，返回 ok:false + rolledBack
  await env.runtime.updateSetting('sample-pulse', 'intensity', 0.8)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 0.8)
  env.setFailWrites(true)
  const c4 = await env.runtime.clearSettings('sample-pulse')
  assert.equal(c4.ok, false, JSON.stringify(c4))
  assert.equal(c4.rolledBack, true)
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 0.8, '写失败应回滚设置值')
  env.setFailWrites(false)
  assert.ok(notifs.some((d) => d.type === 'rollback'), '写失败应有 rollback 通知')

  // 恢复后再次清空成功
  const c5 = await env.runtime.clearSettings('sample-pulse')
  assert.equal(c5.ok, true, JSON.stringify(c5))
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 0.25)
  assert.equal(env.exposed.clearSettings, env.runtime.clearSettings, 'window.__DSHWhaleMods 应暴露 clearSettings')
})

test('clearSettings 墓碑经宿主 mergeSizeConfig 回放后旧覆盖不复活（deepMerge 场景）', async () => {
  // mod-dev 说明：宿主 lib/config.mjs 的 size 合并是 deepMerge，省略 key 删不掉旧覆盖，
  // 所以 clearSettings 必须写 mods.settings[id] = null 墓碑；这里用宿主真实 mergeSizeConfig 回放验证。
  const oldSize = {
    scale: 1,
    mods: { enabled: { 'sample-pulse': true }, settings: { 'sample-pulse': { intensity: 0.75 } } },
    unknownTop: 'keep',
  }
  const env = makeEnv({ initialSize: oldSize })
  await env.runtime.init()
  assert.equal(env.runtime.get('sample-pulse').settings.intensity, 0.75, '初始应读到旧覆盖')
  const before = env.writes.length
  const c = await env.runtime.clearSettings('sample-pulse')
  assert.equal(c.ok, true, JSON.stringify(c))
  assert.equal(env.writes.length, before + 1, 'clearSettings 应写盘一次')
  const put = env.writes[env.writes.length - 1]
  assert.equal(put.mods.settings['sample-pulse'], null, '清空应写 null 墓碑（而非省略 key / delete）')

  // 回放：宿主 mergeSizeConfig 把 PUT body 叠到旧 size 上
  const merged = mergeSizeConfig(JSON.parse(JSON.stringify(oldSize)), put)
  assert.equal(merged.mods.settings['sample-pulse'], null, '合并后墓碑应保留，旧覆盖不得复活')
  assert.equal(merged.mods.enabled['sample-pulse'], true, 'enabled 应保留')
  assert.equal(merged.unknownTop, 'keep', '未知顶层字段应保留')
  // 宿主 normalize 后 mods.settings 中的 null 不应被清理成旧对象
  assert.equal(Boolean(merged.mods.settings['sample-pulse'] && merged.mods.settings['sample-pulse'].intensity === 0.75), false)

  // 新 runtime 用合并后的 size 重新 init → 旧覆盖不再生效，回默认 0.25
  const env2 = makeEnv({ initialSize: merged })
  await env2.runtime.init()
  const e = env2.runtime.get('sample-pulse')
  assert.equal(e.settings.intensity, 0.25, '回放后应使用默认值而非旧覆盖')
})

test('refresh：重新拉取 mods.json，按新清单重建列表并重启启用项；失败保留原列表', async () => {
  const manifestA = [
    { id: 'm-a', file: 'm-a.js', name: 'A', defaultEnabled: false, order: 1, capabilities: ['window'], platforms: ['web'] },
    { id: 'm-b', file: 'm-b.js', name: 'B', defaultEnabled: false, order: 2, capabilities: ['window'], platforms: ['web'] },
  ]
  const scripts = {
    'm-a.js': modSrc('m-a', 'setup: function (ctx) { window.__test.setupCalls++; return function () { window.__test.cleanupCalls++; }; }'),
    'm-b.js': modSrc('m-b', 'setup: function () {}'),
    'm-c.js': modSrc('m-c', 'setup: function () {}'),
  }
  const env = makeEnv({ manifest: manifestA, scripts })
  const notifs = []
  env.runtime.subscribe((s, d) => notifs.push(d))
  await env.runtime.init()
  const r = await env.runtime.setEnabled('m-a', true)
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(env.runtime.get('m-a').status, 'active')
  const setupsBefore = env.testData.setupCalls
  // 新清单：m-a 保留并仍启用，m-b 被移除，m-c 新增
  env.setManifest([
    manifestA[0],
    { id: 'm-c', file: 'm-c.js', name: 'C', defaultEnabled: false, order: 3, capabilities: ['window'], platforms: ['web'] },
  ])
  const l = await env.runtime.refresh()
  assert.deepEqual(Array.from(l, (e) => e.id), ['m-a', 'm-c'])
  assert.equal(env.runtime.get('m-b'), null, '被移除的 MOD 应从列表消失')
  assert.equal(env.runtime.get('m-a').status, 'active', '仍存在的启用 MOD 刷新后应保持启用')
  assert.equal(env.testData.setupCalls, setupsBefore + 1, '刷新应重启启用中的 MOD')
  assert.ok(env.testData.cleanupCalls >= 1, '刷新应清理旧的 MOD 会话')
  assert.ok(notifs.some((d) => d.type === 'refresh'), '应发出 refresh 通知')

  // 清单拉取失败：refresh reject，列表保持原样
  env.setFailManifest(true)
  await assert.rejects(() => env.runtime.refresh())
  assert.deepEqual(Array.from(env.runtime.list(), (e) => e.id), ['m-a', 'm-c'], '刷新失败不应破坏现有列表')
  assert.equal(env.runtime.get('m-a').status, 'active')
  env.setFailManifest(false)
})

test('schema 表单：text 单行、textarea 多行、range 滑块、number 数字并夹取；range 校验同 number', async () => {
  function makeMiniDom() {
    const doc = { activeElement: null, createElement(tag) { return makeEl(tag, doc) } }
    function makeEl(tag, d) {
      const el = {
        tagName: String(tag).toUpperCase(), children: [], style: {}, attrs: {}, listeners: {},
        className: '', value: '', type: '', parentNode: null, textContent: '',
        appendChild(c) { c.parentNode = el; el.children.push(c); return c },
        removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); c.parentNode = null; return c },
        setAttribute(k, v) { el.attrs[k] = String(v) },
        removeAttribute(k) { delete el.attrs[k] },
        addEventListener(t, f) { (el.listeners[t] = el.listeners[t] || []).push(f) },
        removeEventListener() {},
        remove() { if (el.parentNode) el.parentNode.removeChild(el) },
        ownerDocument: d,
      }
      return el
    }
    return { doc, makeEl }
  }
  const manifest = [{
    id: 'm-form', file: 'm-form.js', name: 'form', defaultEnabled: false, order: 1,
    capabilities: ['window'], platforms: ['web'], hasCustomUi: false,
    settingsSchema: {
      title: { type: 'text', label: '标题' },
      note: { type: 'textarea', label: '备注' },
      count: { type: 'number', label: '数量' },
      vol: { type: 'range', min: 0, max: 10, step: 1, label: '音量' },
      flag: { type: 'boolean', label: '开关' },
      mode: { type: 'select', options: ['a', 'b'], label: '模式' },
    },
    settingsDefaults: { title: 'hi', note: 'n', count: 3, vol: 4, flag: false, mode: 'a' },
  }]
  const env = makeEnv({ manifest, scripts: { 'm-form.js': modSrc('m-form', 'setup: function () {}') } })
  await env.runtime.init()
  const mini = makeMiniDom()
  const container = mini.makeEl('div', mini.doc)
  const cleanup = env.runtime.mountSettings('m-form', container)
  assert.equal(typeof cleanup, 'function')
  await sleep(20)
  const rootEl = container.children[0]
  assert.equal(rootEl.className, 'dshw-mod-schema-form')
  const controls = rootEl.children.map((row) => row.children[1])
  assert.equal(controls[0].tagName, 'INPUT')
  assert.equal(controls[0].type, 'text', "type:'text' 应渲染单行 input")
  assert.equal(controls[1].tagName, 'TEXTAREA', "type:'textarea' 应渲染 textarea")
  assert.equal(controls[2].type, 'number')
  assert.equal(controls[3].type, 'range', "type:'range' 应渲染滑块")
  assert.equal(controls[3].min, '0')
  assert.equal(controls[3].max, '10')
  assert.equal(controls[4].type, 'checkbox')
  assert.equal(controls[5].tagName, 'SELECT')
  // range 校验：越界夹取到 min/max
  const r1 = await env.runtime.updateSetting('m-form', 'vol', 99)
  assert.equal(r1.ok, true, JSON.stringify(r1))
  assert.equal(env.runtime.get('m-form').settings.vol, 10)
  const r2 = await env.runtime.updateSetting('m-form', 'vol', -5)
  assert.equal(r2.ok, true)
  assert.equal(env.runtime.get('m-form').settings.vol, 0)
  cleanup()
})


function handsFixture(controlledFrames = false) {
  function events(target = {}) {
    const listeners = new Map()
    target.addEventListener = (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) }
    target.removeEventListener = (type, fn) => listeners.get(type)?.delete(fn)
    target.fire = (type, event = {}) => { for (const fn of [...(listeners.get(type) || [])]) fn(event) }
    target.listenerCount = () => [...listeners.values()].reduce((n, set) => n + set.size, 0)
    return target
  }
  function element() {
    const attrs = {}
    return events({
      style: { setProperty(k,v) { this[k] = v } }, children: [], parentNode: null,
      setAttribute(k,v) { attrs[k] = v }, getAttribute(k) { return attrs[k] },
      appendChild(el) { if (el.parentNode) el.parentNode.removeChild(el); this.children.push(el); el.parentNode = this; return el },
      removeChild(el) { this.children.splice(this.children.indexOf(el),1); el.parentNode = null },
      getBoundingClientRect() { return this.rect || {left:100,top:200,width:140,height:100} },
      setPointerCapture() {}
    })
  }
  const host = element(), widget = element(), doc = events({createElement: element, body: host, visibilityState:'visible', querySelector() { return null }})
  const body=element()
  widget.querySelector=sel=>sel==='.dshwv-body'?body:null
  const intervals = new Map()
  const frames = new Map()
  let frameTime = 1000
  let next = 0
  const src = fs.readFileSync(path.join(MODS_DIR,'typing-hands','index.js'),'utf8')
  const env = makeEnv({scripts: {'typing-hands/index.js':src}, configure(s) {
    events(s)
    s.document = doc
    s.__dshWhaleOverlay = {getContainer: () => host}
    s.__dshWhaleKernel.widget.getRoot = () => widget
    s.getComputedStyle = () => ({display:'block',visibility:'visible',opacity:'1'})
    s.setInterval = (fn) => { const id = ++next; intervals.set(id,fn); return id }
    s.clearInterval = (id) => intervals.delete(id)
    if (controlledFrames) {
      s.requestAnimationFrame = (fn) => { const id = ++next; frames.set(id,fn); return id }
      s.cancelAnimationFrame = (id) => frames.delete(id)
    }
  }})
  const overlay = () => [...widget.children,...host.children].find(el => el.className === 'dshw-typing-hands')
  const hand = (side) => overlay()?.children[side + 1]
  function advanceFrame() {
    frameTime += 1000/60
    const pending = [...frames.values()]
    frames.clear()
    for (const fn of pending) fn(frameTime)
  }
  return {env, host, widget, doc, intervals, frames, advanceFrame, overlay, hand, element}
}

test('typing-hands：清单可用且默认开启，默认值与 schema 一致', async () => {
  const m = readBuiltinManifest().find(x => x.id === 'typing-hands')
  assert.ok(m)
  assert.equal(m.defaultEnabled,true)
  assert.deepEqual(m.capabilities,['window','dom'])
  assert.deepEqual(m.platforms,['web','desktop'])
  for (const [key, field] of Object.entries(m.settingsSchema)) assert.deepEqual(m.settingsDefaults[key],field.default)
  const {env, overlay} = handsFixture()
  await env.runtime.init()
  assert.equal(env.runtime.get('typing-hands').available,true)
  assert.ok(overlay()); env.runtime.dispose()
})

test('typing-hands：真实运行时加载双手、定位跟随、隐藏根节点尺寸为零', async () => {
  const f = handsFixture()
  await f.env.runtime.init()
  assert.equal((await f.env.runtime.setEnabled('typing-hands',true)).ok,true)
  assert.equal(f.env.runtime.get('typing-hands').status,'active')
  assert.equal(f.overlay().children.length,3)
  assert.equal(f.hand(0).getAttribute('data-side'),'left')
  assert.equal(f.hand(1).getAttribute('data-side'),'right')
  assert.equal(f.hand(0).style.width,'21px')
  f.widget.rect = {left:20,top:30,width:200,height:150}
  for (const fn of f.intervals.values()) fn()
  assert.equal(f.hand(0).style.width,'30px')
  f.widget.rect = {left:0,top:0,width:0,height:0}
  f.doc.fire('visibilitychange')
  for (const fn of f.intervals.values()) fn()
  assert.equal(f.overlay().style.display,'none')
  f.env.runtime.dispose()
})

test('typing-hands: size and flip observers replace scroll and periodic layout reads', async () => {
  const f = handsFixture()
  let resize, flip, disposed = 0
  class Observer {
    observe(el) { assert.equal(el,f.widget) }
    disconnect() { disposed++ }
  }
  f.env.sandbox.ResizeObserver = class extends Observer { constructor(cb) { super(); resize = cb } }
  f.env.sandbox.MutationObserver = class extends Observer { constructor(cb) { super(); flip = cb } }
  await f.env.runtime.init()
  await f.env.runtime.setEnabled('typing-hands',true)
  assert.equal(f.intervals.size,0)
  f.widget.rect = {left:20,top:30,width:200,height:150}
  f.env.sandbox.fire('scroll')
  assert.equal(f.hand(0).style.width,'21px')
  resize()
  assert.equal(f.hand(0).style.width,'30px')
  f.widget.classList = {contains: () => true}
  flip()
  assert.equal(f.overlay().style['--dshw-th-turn'],'-1')
  f.env.runtime.dispose()
  assert.equal(disposed,2)
})

test('typing-hands：键位左右分工、多键、重复与松开', async () => {
  const f = handsFixture()
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.updateSetting('typing-hands','typingAngleMode','position-split')
  f.doc.fire('keydown',{code:'KeyA'})
  f.doc.fire('keydown',{code:'KeyA',repeat:true})
  f.doc.fire('keydown',{code:'KeyS'})
  f.doc.fire('keydown',{code:'KeyL'})
  assert.equal(f.hand(0).getAttribute('data-down'),'true')
  assert.equal(f.hand(1).getAttribute('data-down'),'true')
  f.doc.fire('keyup',{code:'KeyA'})
  await sleep(80)
  assert.equal(f.hand(0).getAttribute('data-down'),'true')
  f.doc.fire('keyup',{code:'KeyS'}); f.doc.fire('keyup',{code:'KeyL'})
  await sleep(80)
  assert.equal(f.hand(0).getAttribute('data-down'),'false')
  assert.equal(f.hand(1).getAttribute('data-down'),'false')
  f.env.runtime.dispose()
})

test('typing-hands：失焦、隐藏和 pagehide 释放所有按键', async () => {
  const f = handsFixture()
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  for (const action of [() => f.env.sandbox.fire('blur'), () => { f.doc.visibilityState='hidden'; f.doc.fire('visibilitychange') }, () => f.env.sandbox.fire('pagehide')]) {
    f.doc.fire('keydown',{code:'KeyA'}); f.doc.fire('keydown',{code:'KeyL'})
    action()
    assert.equal(f.hand(0).getAttribute('data-down'),'false')
    assert.equal(f.hand(1).getAttribute('data-down'),'false')
  }
  f.env.runtime.dispose()
})

test('typing-hands：设置实时更新、持久化、过滤与恢复默认', async () => {
  const f = handsFixture()
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.updateSetting('typing-hands','handWidthPct',20)
  assert.equal(f.hand(0).style.width,'28px')
  assert.equal(f.env.state.size.mods.settings['typing-hands'].handWidthPct,20)
  await f.env.runtime.updateSetting('typing-hands','filterShortcutKeys',true)
  f.doc.fire('keydown',{code:'KeyA',ctrlKey:true})
  assert.equal(f.hand(0).getAttribute('data-down'),'false')
  await f.env.runtime.updateSetting('typing-hands','skinColor','invalid')
  assert.equal(f.hand(0).style['--th-skin'],'#FFEDE6')
  await f.env.runtime.clearSettings('typing-hands')
  assert.equal(f.hand(0).style.width,'21px')
  assert.equal(f.env.state.size.mods.settings['typing-hands'],null)
  f.env.runtime.dispose()
})

test('typing-hands：连续启停及刷新清理 DOM、监听、定时器', async () => {
  const f = handsFixture()
  await f.env.runtime.init()
  await f.env.runtime.setEnabled('typing-hands',false)
  const baseDoc = f.doc.listenerCount(), baseWin = f.env.sandbox.listenerCount()
  for (let i=0;i<3;i++) {
    await f.env.runtime.setEnabled('typing-hands',true)
    assert.equal(f.widget.children.length,1)
    assert.equal(f.intervals.size,1)
    f.doc.fire('keydown',{code:'KeyA'}); f.doc.fire('keyup',{code:'KeyA'})
    await f.env.runtime.setEnabled('typing-hands',false)
    assert.equal(f.widget.children.length,0)
    assert.equal(f.intervals.size,0)
    assert.equal(f.doc.listenerCount(),baseDoc)
    assert.equal(f.env.sandbox.listenerCount(),baseWin)
  }
  await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.refresh()
  assert.equal(f.widget.children.length,1)
  assert.equal(f.intervals.size,1)
  f.env.runtime.dispose()
  assert.equal(f.widget.children.length,0)
  assert.equal(f.intervals.size,0)
})
test('typing-hands：设置预览与单项重置、保存和取消', async () => {
  const f = handsFixture()
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  const container = f.element()
  const cleanup = f.env.runtime.mountSettings('typing-hands',container)
  const all = (el) => [el,...el.children.flatMap(all)]
  const button = (label) => all(container).find(el => el.textContent === label)
  assert.ok(button('保存')); assert.ok(button('取消')); assert.ok(button('重置'))
  const preview = all(container).find(el => el.getAttribute('aria-label') === '手手范围编辑预览')
  assert.ok(preview, '预览必须保留在设置菜单内部')
  assert.notEqual(preview.hidden,true)
  const setting = key => all(container).filter(el => el.getAttribute('data-setting')===key)
  assert.equal(setting('travelMinPct').length,0)
  assert.equal(setting('handWidthPct').length,1)
  assert.equal(setting('handWidthPct')[0].value,'15.00')
  assert.equal(setting('travelMaxPct').length+setting('anchor').length,0)
  function drag(name,x,y) {
    const handle=all(preview).find(el=>el.getAttribute('data-handle')===name)
    handle.fire('pointerdown',{preventDefault(){},pointerId:1,clientX:0,clientY:0})
    handle.fire('pointermove',{pointerId:1,clientX:x,clientY:y})
    handle.fire('pointerup',{})
  }
  drag('center',14,10)
  assert.equal(setting('handAxisPct')[0].value,'53.76')
  assert.equal(setting('handCenterYPct')[0].value,'105.00')
  drag('axis',-14,25)
  assert.equal(setting('handCenterYPct')[0].value,'105.00')
  drag('height',25,-10)
  assert.equal(setting('handAxisPct')[0].value,'43.76')
  drag('right',70,0)
  assert.equal(setting('handSpreadPct')[0].value,'100.00')
  drag('left',14,0)
  assert.equal(setting('handSpreadPct')[0].value,'80.00')
  drag('bottom',0,3.78)
  assert.equal(setting('pressDistancePct')[0].value,'125.00')
  const mode=setting('typingAngleMode')[0], random=setting('handTypingAngleDeg')[0].parentNode.parentNode.parentNode
  assert.equal(random.inert,true)
  mode.value='random'; mode.fire('change'); assert.equal(random.inert,false)
  mode.value='off'; mode.fire('change')
  assert.equal(random.inert,true)
  const sound=setting('typingSound')[0], audioPanel=setting('typingSoundSel')[0].parentNode.parentNode.parentNode
  const sections=all(container).filter(el=>el.getAttribute('aria-expanded')!==undefined)
  assert.deepEqual(sections.map(el=>el.getAttribute('aria-expanded')),['false','false','false'])
  sections[2].fire('click')
  assert.equal(sections[2].getAttribute('aria-expanded'),'true')
  assert.equal(sound.checked,false)
  assert.equal(audioPanel.inert,true)
  sound.checked=true; sound.fire('change')
  assert.equal(audioPanel.inert,false)
  const bar=setting('handWidthPct')[0].slider
  assert.equal(bar.step,'1')
  bar.value='17'; bar.fire('input')
  assert.equal(setting('handWidthPct')[0].value,'17.00')
  setting('handWidthPct')[0].value='16.237'
  setting('handWidthPct')[0].fire('change')
  assert.equal(setting('handWidthPct')[0].value,'16.24')
  const footer=button('保存').parentNode
  assert.deepEqual(footer.children.slice(-3).map(x=>x.textContent),['取消','重置','保存'])
  button('保存').fire('click')
  await sleep(30)
  cleanup()
  await f.env.runtime.setEnabled('typing-hands',false)
  await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.refresh()
  assert.equal(f.env.runtime.get('typing-hands').settings.handWidthPct,16.24)
  const close=f.env.runtime.mountSettings('typing-hands',container)
  assert.equal(setting('typingSound')[0].checked,true)
  button('重置').fire('click')
  button('取消').fire('click')
  assert.equal(setting('handWidthPct')[0].value,'16.24')
  button('重置').fire('click')
  button('保存').fire('click')
  await sleep(20)
  assert.equal(f.env.runtime.get('typing-hands').settings.handWidthPct,15)
  close(); f.env.runtime.dispose()
})

test('typing-hands：本体按压只压扁双手，释放后恢复', async () => {
  const f = handsFixture(true)
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  const initial = f.hand(0).children[2].style.transform
  f.doc.fire('pointerdown',{button:0,pointerId:1,clientX:120,clientY:220})
  for (let i=0;i<8;i++) f.advanceFrame()
  assert.equal(f.hand(0).children[2].style.transform,initial)
  f.env.sandbox.fire('dshw:body-pointerdown',{detail:{pointerId:1}})
  for (let i=0;i<8;i++) f.advanceFrame()
  const transform = f.hand(0).children[2].style.transform
  assert.equal(f.hand(0).children[2].style.transformOrigin,'50% 100%')
  assert.match(transform,/translate3d\(0,0px,0\)/)
  assert.notEqual(transform,'translate3d(0,0px,0) scale(1,1)')
  f.env.sandbox.fire('pointerup',{pointerId:1})
  for (let i=0;i<60;i++) f.advanceFrame()
  assert.match(f.hand(0).children[2].style.transform,/translate3d\(0,0px,0\)/)
  f.env.runtime.dispose()
})

test('typing-hands：连点重触发弹簧、双层残影和失焦取消动画', async () => {
  const f = handsFixture(true)
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.updateSetting('typing-hands','typingAngleMode','position-split')
  const left = f.hand(0)
  const motion = left.children[2]
  f.doc.fire('keydown',{code:'KeyA'})
  for (let i=0;i<4;i++) f.advanceFrame()
  const first = motion.style.transform
  assert.match(first,/translate3d/)
  assert.ok(Number(left.children[1].style.opacity)>0)
  f.doc.fire('keyup',{code:'KeyA'})
  f.doc.fire('keydown',{code:'KeyS'})
  const samples = []
  const phases = []
  for (let i=0;i<10;i++) {
    f.advanceFrame(); samples.push(motion.style.transform); phases.push(left.getAttribute('data-down'))
  }
  assert.ok(new Set(samples).size>2, '连点应继续改变位移与压缩')
  assert.ok(phases.includes('false') && phases.at(-1)==='true', '连点应回到中点再压下')
  f.doc.fire('keyup',{code:'KeyS'})
  f.env.sandbox.fire('blur')
  assert.equal(f.frames.size,0)
  assert.equal(left.getAttribute('data-down'),'false')
  assert.equal(left.children[1].style.opacity,'0')
  f.env.runtime.dispose()
  assert.equal(f.frames.size,0)
})


test('typing-hands：镜像中心但不交换键盘左右，下压距离可调且无旧边界', async () => {
  const f=handsFixture(true)
  let flipped=false
  f.widget.classList={contains: () => flipped}
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.updateSetting('typing-hands','typingAngleMode','position-split')
  await f.env.runtime.updateSetting('typing-hands','handAxisPct',41)
  const before=[0,1].map(i=>parseFloat(f.hand(i).style.left))
  const turn = f.overlay().style
  assert.equal(turn['--dshw-th-turn'],'1')
  assert.equal(turn['--th-offset'],'-9%')
  assert.equal(turn['--th-recenter'],'9%')
  flipped=true
  for (const fn of f.intervals.values()) fn()
  assert.equal(turn['--dshw-th-turn'],'-1')
  assert.equal(turn['--th-offset'],'-9%')
  assert.equal(turn['--th-recenter'],'-9%')
  assert.ok(Math.abs(parseFloat(f.hand(0).style.left)-(140-before[1]))<1e-8)
  assert.ok(Math.abs(parseFloat(f.hand(1).style.left)-(140-before[0]))<1e-8)
  f.doc.fire('keydown',{code:'KeyA'})
  assert.equal(f.hand(0).getAttribute('data-down'),'true')
  assert.equal(f.hand(1).getAttribute('data-down'),'false')
  await f.env.runtime.updateSetting('typing-hands','pressDistancePct',250)
  for(let i=0;i<20;i++) {
    f.advanceFrame()
    const y=Number(f.hand(0).children[2].style.transform.match(/translate3d\(0,([^p]+)px/)[1])
    if (i===19) assert.ok(y>15)
  }
  await f.env.runtime.updateSetting('typing-hands','pressDistancePct',0)
  assert.match(f.hand(0).children[2].style.transform,/translate3d\(0,0px,0\)/)
  f.env.runtime.dispose()
})

test('typing-hands：静音轻按、独立音效开关、菜单输入排除和失焦清理', async () => {
  const f=handsFixture(true), calls=[]
  const widget=f.env.sandbox.__dshWhaleKernel.widget
  widget.triggerPress=opts=>{calls.push(['press',plain(opts)]);return true}
  widget.triggerRelease=opts=>{calls.push(['release',plain(opts)]);return true}
  widget.playSound=opts=>{calls.push(['sound',plain(opts)]);return true}
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  f.doc.fire('keydown',{code:'KeyA'})
  assert.ok(!calls.some(c=>c[0]==='sound'))
  assert.ok(!calls.some(c=>c[0]==='press'))
  const body=f.widget.querySelector('.dshwv-body')
  const samples=[]
  for (let i=0;i<10;i++) {
    f.doc.fire('keydown',{code:'Digit'+i})
    for(let j=0;j<4;j++) { f.advanceFrame(); samples.push(body.style.scale) }
  }
  assert.ok(new Set(samples).size>8)
  assert.ok(samples.some((v,i)=>i>0 && parseFloat(v)<parseFloat(samples[i-1])))
  await f.env.runtime.updateSetting('typing-hands','typingBodyPress',false)
  assert.equal(body.style.scale,'')
  await f.env.runtime.updateSetting('typing-hands','typingSound',true)
  await f.env.runtime.updateSetting('typing-hands','typingVolumePct',42.75)
  calls.length=0
  f.doc.fire('keydown',{code:'KeyL'})
  assert.deepEqual(calls,[['sound',{sel:'builtin:hit',vol:.4275,polyphonic:true}]])
  f.doc.fire('keydown',{code:'KeyS',target:{closest:s=>s.includes('.dshwv-moddrawer')}})
  assert.equal(calls.length,1)
  f.env.sandbox.fire('blur')
  assert.equal(body.style.scale,'')
  f.env.runtime.dispose()
})

test('typing-hands：左右手独立取随机角度，同手重击也重新取样', async () => {
  const f=handsFixture(true)
  await f.env.runtime.init(); await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.updateSetting('typing-hands','typingAngleMode','random')
  vm.runInContext('Math.random = () => [0.1,0.8,0.9][globalThis.roll++]',f.env.sandbox)
  f.env.sandbox.roll=0
  f.doc.fire('keydown',{code:'KeyA'})
  f.doc.fire('keydown',{code:'KeyL'})
  f.advanceFrame()
  const offset=i=>parseFloat(f.hand(i).style.transform.split('translate3d(')[1])
  assert.ok(offset(0)<0 && offset(1)>0)
  f.doc.fire('keydown',{code:'KeyS'})
  f.advanceFrame()
  assert.ok(offset(0)>0 && offset(1)>0)
  assert.equal(f.env.sandbox.roll,3)
  f.env.runtime.dispose()
})

test('桌面手手：DSH 只转发动作和位置，去重、长按、松开及失焦复位',async()=>{
  const f=handsFixture(true)
  f.doc.documentElement={hasAttribute:name=>name==='data-whale-away'}
  await f.env.runtime.init()
  await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.updateSetting('typing-hands','typingAngleMode','position-split')
  const actions=()=>f.env.winEvents.filter(e=>e.type==='dshw:hand-tap').map(e=>plain(e.detail))
  f.doc.fire('keydown',{code:'KeyL'})
  f.doc.fire('keydown',{code:'KeyL',repeat:true})
  f.doc.fire('keydown',{code:'KeyL'})
  f.doc.fire('keyup',{code:'KeyL'})
  f.doc.fire('keydown',{code:'KeyL'})
  f.env.sandbox.fire('blur')
  assert.deepEqual(actions(),[
    {side:1,down:true,x:.58,same:false},{side:1,down:false},
    {side:1,down:true,x:.58,same:true},{reset:true}
  ])
  assert.equal(f.frames.size,0)
  f.env.runtime.dispose()
})

async function desktopHandsFixture(mode,level=10) {
  const f=handsFixture(true), s=f.env.sandbox
  s.whalePet={}
  s.__dshWhaleKernel.desktopControl=(action,data)=>action==='bounce'?level:data.value
  await f.env.runtime.init()
  await f.env.runtime.setEnabled('typing-hands',true)
  await f.env.runtime.updateSetting('typing-hands','typingAngleMode',mode)
  f.tap=detail=>s.fire('dshw:desktop-hands',{detail})
  f.bands=(...held)=>f.tap(Array.from({length:13},(_,i)=>held.filter(n=>n===i).length))
  f.down=i=>f.hand(i).getAttribute('data-down')==='true'
  f.offset=i=>parseFloat(f.hand(i).style.transform.split('translate3d(')[1])
  f.body=f.widget.querySelector('.dshwv-body')
  return f
}

test('桌面手手：分区左右分工、同时长按、中区交替、松手精确归零',async()=>{
  const f=await desktopHandsFixture('position-split')
  f.doc.fire('pointerdown',{button:0})
  f.doc.fire('keydown',{code:'KeyA'})
  assert.equal(f.frames.size,0)
  f.bands(12)
  assert.ok(!f.down(0) && f.down(1) && f.offset(1)>0)
  f.bands(0,12)
  assert.ok(f.down(0) && f.offset(0)<0)
  f.advanceFrame()
  assert.ok(parseFloat(f.body.style.scale)>1)
  await sleep(90)
  f.bands(12)
  assert.ok(!f.down(0) && f.down(1))
  f.bands()
  for(let i=0;i<100;i++) f.advanceFrame()
  assert.equal(f.frames.size,0)
  assert.equal(f.body.style.scale,'1 1')
  assert.equal(f.offset(1),0)
  f.bands(6)
  assert.ok(f.down(1))
  f.bands()
  f.bands(6)
  assert.ok(f.down(0))
  f.tap(null)
  assert.ok(!f.down(0) && !f.down(1))
  f.env.runtime.dispose()
})

test('桌面手手：关闭角度、按位置、独立随机和同键连按，Q 弹 0 时本体静止',async()=>{
  for(const mode of ['off','position','random']){
    const f=await desktopHandsFixture(mode,0)
    const s=f.env.sandbox
    s.roll=0
    vm.runInContext('Math.random=()=>[.2,.9,.6][globalThis.roll++]',s)
    f.tap({down:true,side:0,x:.1})
    f.tap({down:true,side:1,x:.9})
    if(mode==='off') assert.ok(f.offset(0)===0 && f.offset(1)===0)
    else assert.ok(f.offset(0)<0 && f.offset(1)>0)
    f.advanceFrame()
    assert.equal(f.body.style.scale,'1 1')
    f.tap({down:false,side:1})
    f.tap({down:true,side:1,x:.9,same:true})
    assert.equal(s.roll,mode==='random'?2:0)
    f.env.runtime.dispose()
  }
})

test('桌面手手：律动时只动手手，长按不拦截节拍，退出后恢复打字轻按',async()=>{
  const f=await desktopHandsFixture('position-split')
  const s=f.env.sandbox
  function beatAllowed(){
    let prevented=false
    s.fire('dshw:rhythm-press',{detail:true,preventDefault(){prevented=true}})
    return !prevented
  }
  const initial=f.body.style.scale
  s.__dshwRhythmMusic=s.__dshwRhythmHandsOnly=true
  f.bands(0)
  f.tap({side:1,x:.9,down:true})
  f.advanceFrame()
  assert.ok(f.down(0) && f.down(1))
  assert.equal(f.body.style.scale,initial)
  assert.equal(beatAllowed(),true)
  s.__dshwRhythmHandsOnly=false
  assert.equal(beatAllowed(),false)
  f.tap(null)
  s.__dshwRhythmMusic=false
  f.bands(0)
  f.advanceFrame()
  assert.ok(parseFloat(f.body.style.scale)>1)
  f.env.runtime.dispose()
})

test('律动依赖桌面模式，禁用联动与写失败回滚均保留律动设置',async()=>{
  const manifest=readBuiltinManifest().filter(m=>m.id!=='typing-hands').map(m=>m.id==='desktop-mode'?{...m,capabilities:['window']}:m)
  const scripts={
    'desktop-mode/index.js':"window.__DSHWhaleMods.define('desktop-mode',{setup(){}})",
    'audio-beat/index.js':fs.readFileSync(path.join(MODS_DIR,'audio-beat','index.js'),'utf8')
  }
  const env=makeEnv({dom:true,manifest,scripts})
  const rt=env.runtime
  await rt.init()
  assert.equal(rt.get('desktop-mode').enabled,true)
  assert.equal(rt.get('audio-beat').enabled,false)
  await rt.setEnabled('desktop-mode',false)
  assert.equal(rt.get('audio-beat').available,false)
  assert.match((await rt.setEnabled('audio-beat',true)).error,/桌面模式/)
  assert.equal(env.loadCalls.length,1)
  assert.ok((await rt.setEnabled('desktop-mode',true)).ok)
  assert.equal(rt.get('audio-beat').available,true)
  assert.ok((await rt.setEnabled('audio-beat',true)).ok)
  assert.equal(rt.get('audio-beat').active,true)
  assert.equal(rt.get('audio-beat').settings.typingHandsOnly,true)
  await rt.updateSetting('audio-beat','typingHandsOnly',true)
  assert.equal(env.state.size.mods.settings['audio-beat'].typingHandsOnly,true)
  await rt.updateSetting('audio-beat','audioBeatLead',-40)
  env.setFailWrites(true)
  assert.equal((await rt.setEnabled('desktop-mode',false)).rolledBack,true)
  await sleep(10)
  assert.equal(rt.get('audio-beat').active,true)
  env.setFailWrites(false)
  await rt.setEnabled('desktop-mode',false)
  assert.equal(rt.get('audio-beat').active,false)
  assert.equal(rt.get('audio-beat').available,false)
  assert.equal(env.state.size.mods.enabled['audio-beat'],false)
  await rt.setEnabled('desktop-mode',true)
  assert.equal(rt.get('audio-beat').enabled,false)
  assert.equal(rt.get('audio-beat').settings.audioBeatLead,-40)
  assert.equal(rt.get('audio-beat').settings.typingHandsOnly,true)
  rt.dispose()
  const stale=makeEnv({dom:true,manifest,scripts,initialSize:{mods:{enabled:{'desktop-mode':false,'audio-beat':true}}}})
  await stale.runtime.init()
  assert.equal(stale.runtime.get('audio-beat').enabled,false)
  assert.equal(stale.loadCalls.length,0)
  stale.runtime.dispose()
})

test('手手、残影与设置预览共用超椭圆，拖动中心点保持正圆', () => {
  const hands = fs.readFileSync(path.join(MODS_DIR,'typing-hands','index.js'),'utf8')
  assert.ok(hands.includes('.dshw-th-ball,.dshw-th-trail{border-radius:50%;corner-shape:superellipse(1.5)'))
  assert.ok(!hands.includes('32% / 40%'))
  assert.match(hands, /var balls=.*border-radius:50%;corner-shape:superellipse\(1\.5\)/)
  assert.match(hands, /var center=handle.*border-radius:50%;corner-shape:round/)
})

await run({ name: 'mod-runtime' })
