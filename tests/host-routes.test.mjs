// host 路由契约测试：真实 HTTP server 直连 apply(ctx) 注册的 handler（stub webServer/credentials/connection）。
// 覆盖：size/bubble/usage-settings/migration/api-models/about、asset 静态与 traversal、auth fence、卸载与重载不重复注册。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test, run, installFatalHandlers, REPO_ROOT } from './harness.mjs'
import { startServer, sendJson } from './http-util.mjs'

installFatalHandlers()
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshw-routes-'))
const HOME = path.join(tmpRoot, 'home')
fs.mkdirSync(HOME, { recursive: true })
const { ensureMigrated } = await import('../lib/migrate.mjs')
// 先 seed 旧 size（含未知顶层字段）再让 host apply 触发迁移。
fs.writeFileSync(path.join(HOME, '.dshw-size.json'), JSON.stringify({ scale: 1.25, unknownTop: 'keep' }), 'utf8')
process.env.DSH_HOME = HOME
const hostMod = await import('../lib/index.js')

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8')
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')) }

function bootHost({ connection = null, deepseekAccount = null, plugin = hostMod } = {}) {
  const routes = []
  const taps = []
  const listeners = {}
  const disposers = []
  const values = new Map()
  const credentials = {
    values,
    resolve(ref) { return { value: values.get(ref) || '' } },
    async set(ref, v) { values.set(ref, String(v)); return true },
    async get(ref) { return values.get(ref) || '' },
    async unset(ref) { values.delete(ref) },
    async deleteRecord(ref) { values.delete(ref) },
  }
  const services = {
    webServer: {
      register(route) {
        routes.push(route)
        return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1) }
      },
      tapIndex(fn) { taps.push(fn); return () => {} },
    },
    credentials,
    connection,
    deepseekAccount,
  }
  const ctx = {
    webServer: services.webServer,
    credentials,
    get(name) { return services[name] === undefined ? null : services[name] },
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    },
    on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); return () => {} },
    logger: console,
  }
  const root = {
    effect: ctx.effect,
    inject(deps, cb) { cb(ctx) },
    on: ctx.on,
    get: ctx.get,
  }
  const apply = (plugin.default && plugin.default.apply) || plugin.apply || plugin.default
  const ret = apply(root)
  return {
    routes, taps, listeners, disposers, credentials, ret,
    cleanup() { for (const d of disposers.splice(0).reverse()) { try { d() } catch { /* ignore */ } } },
  }
}

function findRoute(routes, pathname) {
  for (const r of routes) {
    if (!r || typeof r.path !== 'string') continue
    if (r.kind === 'prefix' && (pathname === r.path || pathname.startsWith(r.path + '/'))) return r
    if ((r.kind === 'exact' || !r.kind) && pathname === r.path) return r
  }
  return null
}

async function startHostHttp(routes) {
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      const route = findRoute(routes, u.pathname)
      if (!route) {
        res.statusCode = 404
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        res.end('no route: ' + u.pathname)
        return
      }
      await route.handler(req, res)
    } catch (err) {
      try {
        if (!res.headersSent) { res.statusCode = 500; res.setHeader('content-type', 'text/plain') }
        res.end('route error: ' + String((err && err.message) || err))
      } catch { /* ignore */ }
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()) })
  const port = server.address().port
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    async close() {
      try { server.closeAllConnections?.() } catch { /* ignore */ }
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

/** 用 node:http 发请求（可伪造 Host/Origin 等 fetch 不允许的头）。 */
function rawHttp(base, method, pathname, { headers = {}, body = null, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(pathname, base)
    const data = body === null || body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body))
    const req = http.request({
      host: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: Object.assign(data !== null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}, headers),
      timeout: timeoutMs,
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('timeout', () => { try { req.destroy(new Error('client timeout')) } catch { /* ignore */ } })
    req.on('error', reject)
    if (data !== null) req.write(data)
    req.end()
  })
}

function cfgOf(body) {
  if (!body || typeof body !== 'object') return body
  for (const k of ['config', 'size', 'bubble']) if (body[k] && typeof body[k] === 'object') return body[k]
  return body
}
function settingsOf(body) {
  if (body && typeof body === 'object' && body.settings && typeof body.settings === 'object') return body.settings
  return body
}

async function bootReady(opts) {
  const h = bootHost(opts)
  await Promise.resolve()
  const web = await startHostHttp(h.routes)
  return { h, web, async close() { await web.close() } }
}

test('apply 注册关键路由、移除 tapIndex/index-inject、apply 时执行迁移', async () => {
  const { h, web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const exactPaths = h.routes.filter((r) => r.kind === 'exact' || !r.kind).map((r) => r.path)
    for (const p of [
      '/dsh-whale/widget.js', '/dsh-whale/size.json', '/dsh-whale/bubble.json', '/dsh-whale/usage-settings.json',
      '/dsh-whale/api-models.json', '/dsh-whale/migration.json', '/dsh-whale/token-usage.json',
      '/dsh-whale/last-turn.json', '/dsh-whale/about.json', '/dsh-whale/roles.json', '/dsh-whale/audio.json',
      '/dsh-whale/bubble-imgs.json', '/dsh-whale/usage-records.json', '/dsh-whale/balance-adjustments.json',
      '/dsh-whale/update-check.json', '/dsh-whale/mods-folder.json', '/dsh-whale/mods.json', '/dsh-whale/roles-folder.json',
    ]) {
      assert.ok(exactPaths.includes(p), `缺少路由 ${p}（已注册: ${exactPaths.join(', ')}）`)
    }
    assert.ok(h.routes.some((r) => r.kind === 'prefix' && r.path === '/dsh-whale/asset'), '缺少 /dsh-whale/asset prefix 路由')
    assert.equal(h.taps.length, 0, '不得再使用 tapIndex 注入')
    assert.equal((h.listeners['webserver/index-inject'] || []).length, 0, '不得再注册 webserver/index-inject')

    // apply 内已迁移：migration.json 有 version 2，旧 size 升级并保留未知字段
    const mig = await rawHttp(web.base, 'GET', '/dsh-whale/migration.json')
    assert.equal(mig.status, 200)
    assert.equal(mig.json.ok, true)
    assert.ok(mig.json.migration, 'migration.json 应含 migration 对象')
    assert.equal(mig.json.migration.version, 3)
    assert.equal(mig.json.migration.status, 'done')
    assert.ok(fs.existsSync(path.join(HOME, 'whale-widget', 'size.json')), 'v0.26：迁移后配置统一落在 whale-widget/size.json')
    assert.equal(fs.existsSync(path.join(HOME, '.dshw-size.json')), false, '迁移后旧根 .dshw-size.json 应已搬走')
    const size = await rawHttp(web.base, 'GET', '/dsh-whale/size.json')
    assert.equal(size.status, 200)
    const sc = cfgOf(size.json)
    assert.equal(sc.scale, 1.25)
    assert.equal(sc.unknownTop, 'keep', 'GET size 应保留未知顶层字段')
    assert.equal(sc.soundSet, 'duck', '没有保存按压音效组时使用小黄鸭')
    const library = (await rawHttp(web.base,'GET','/dsh-whale/audio.json')).json
    const duck = library.groups.find(g => g.id === sc.soundSet)
    assert.equal(duck.name,'小黄鸭')
    for (const [slot,file] of [['press','Ya1.mp3'],['release','Ya2.mp3']]) {
      const expected = fs.readFileSync(path.join(REPO_ROOT,'assets',file))
      for (const url of ['sound/'+slot+'.mp3?set='+sc.soundSet,'audio-fragment?id='+duck[slot]]) {
        const response = await rawBytes(web.base,'/dsh-whale/'+url)
        assert.equal(response.status,200)
        assert.ok(response.bytes.equals(expected),url)
      }
    }
    assert.equal(sc.opacity, 1, '迁移后 opacity 默认 1')
    assert.equal(sc.durationDefaultMs, 5000, '迁移后 durationDefaultMs 默认 5000')
    assert.ok(sc.mods && typeof sc.mods === 'object' && typeof sc.mods.enabled === 'object', 'mods 默认结构')
    assert.equal('codexStatsOn' in sc, false, '读取时不应凭空补出 codexStatsOn')

    // about.json 不含 Codex 字段/数据文件
    const about = await rawHttp(web.base, 'GET', '/dsh-whale/about.json')
    assert.equal(about.status, 200)
    assert.equal(/codex/i.test(JSON.stringify(about.json)), false, 'about.json 不应再出现 codex')
    assert.ok(about.json && (about.json.version || (about.json.about && about.json.about.version)), 'about.json 应保留版本字段')
  } finally { await close() }
})

test('size.json：部分 PUT 合并保留未知字段、opacity 夹紧、mods 深合并、未知新键保留', async () => {
  const { h, web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const r1 = await rawHttp(web.base, 'PUT', '/dsh-whale/size.json', { body: { opacity: 0.5, scale: 1.4 } })
    assert.equal(r1.status, 200, r1.text)
    assert.notEqual(r1.json.ok, false)
    let sc = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/size.json')).json)
    assert.equal(sc.opacity, 0.5)
    assert.equal(sc.scale, 1.4)
    assert.equal(sc.durationDefaultMs, 5000, 'PUT 未给字段沿用已有值')
    assert.equal(sc.unknownTop, 'keep', 'PUT 后未知顶层字段保留')
    // PUT 未给 scale 时沿用
    await rawHttp(web.base, 'PUT', '/dsh-whale/size.json', { body: { opacity: 0.8 } })
    sc = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/size.json')).json)
    assert.equal(sc.scale, 1.4, '部分 PUT 应沿用已有 scale')
    assert.equal(sc.opacity, 0.8)
    // opacity 越界：夹到 0.2–1（允许 400 或夹紧，但绝不能落盘越界值）
    const rHigh = await rawHttp(web.base, 'PUT', '/dsh-whale/size.json', { body: { opacity: 5 } })
    assert.ok([200, 400].includes(rHigh.status))
    sc = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/size.json')).json)
    assert.ok(sc.opacity <= 1 && sc.opacity >= 0.2, `opacity 越界后落盘值=${sc.opacity}`)
    const rLow = await rawHttp(web.base, 'PUT', '/dsh-whale/size.json', { body: { opacity: 0.01 } })
    assert.ok([200, 400].includes(rLow.status))
    sc = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/size.json')).json)
    assert.ok(sc.opacity >= 0.2 && sc.opacity <= 1, `opacity 越界后落盘值=${sc.opacity}`)
    // mods 深合并 + 新未知键保留
    await rawHttp(web.base, 'PUT', '/dsh-whale/size.json', {
      body: { mods: { enabled: { 'mod-a': true }, settings: { 'mod-a': { x: 1 } } }, customNew: 'v' },
    })
    sc = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/size.json')).json)
    assert.equal(sc.mods.enabled['mod-a'], true)
    assert.deepEqual(sc.mods.settings['mod-a'], { x: 1 })
    assert.equal(sc.customNew, 'v', 'PUT 新增未知字段保留')
    assert.equal(sc.unknownTop, 'keep', '旧未知字段仍保留')
  } finally { await close() }
})

test('bubble.json：v2/随机 entries/durationMs/choice 多选项/未知字段 passthrough；部分 PUT 保留 frames 等', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const items = [
      {
        id: 'b1', kind: 'custom',
        modules: [{ type: 'token', scope: 'today', showCost: true, showBreakdown: true, unknownModuleField: 'keep' }],
        durationMs: 8000, unknownItem: 'keep',
      },
      {
        id: 'b2', kind: 'random', durationMs: 0,
        entries: [
          { w: 2, item: { kind: 'normal', modules: [{ type: 'text', text: 'a' }], durationMs: 3000, unknownEntryItem: 'keep' } },
          { w: 1, item: { kind: 'custom', modules: [{ type: 'random', entries: [{ w: 1, text: 'x' }] }] } },
        ],
      },
      { id: 'b3', kind: 'choice', options: [{ text: '1' }, { text: '2' }, { text: '3' }, { text: '4' }, { text: '5' }], durationMs: 4000 },
    ]
    const full = {
      v: 2, items, lib: [], frames: [{ id: 'f1', name: '帧1' }], defaultFrameId: 'f1', tapAdvance: false,
      unknownTop: 'keep',
    }
    const r1 = await rawHttp(web.base, 'PUT', '/dsh-whale/bubble.json', { body: full })
    assert.equal(r1.status, 200, r1.text)
    assert.notEqual(r1.json.ok, false)
    const got = (await rawHttp(web.base, 'GET', '/dsh-whale/bubble.json')).json
    const b = cfgOf(got)
    assert.equal(b.v, 2)
    assert.deepEqual(b.items, items, 'items 应完整保留（含未知字段/多选项/entries/durationMs）')
    assert.deepEqual(b.frames, full.frames)
    assert.equal(b.defaultFrameId, 'f1')
    assert.equal(b.tapAdvance, false)
    assert.equal(b.unknownTop, 'keep')
    // 部分 PUT：只给 items，frames/defaultFrameId/tapAdvance 沿用
    const r2 = await rawHttp(web.base, 'PUT', '/dsh-whale/bubble.json', { body: { items: [] } })
    assert.equal(r2.status, 200, r2.text)
    const b2 = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/bubble.json')).json)
    assert.deepEqual(b2.items, [], 'items:[] 应按空保存')
    assert.deepEqual(b2.frames, full.frames, '缺省 frames 沿用已有值')
    assert.equal(b2.defaultFrameId, 'f1')
    assert.equal(b2.tapAdvance, false)
    assert.equal(b2.unknownTop, 'keep')
    // 非法 body → 400 ok:false
    const bad = await rawHttp(web.base, 'PUT', '/dsh-whale/bubble.json', { body: { items: 'nope' } })
    assert.equal(bad.status, 400)
    assert.equal(bad.json.ok, false)
    assert.ok(bad.json.error)
  } finally { await close() }
})

test('bubble.json：{config:{...}} 包装 PUT（settings 形状）与扁平 PUT 等价；GET 得到合并结果且 config 内无顶层 config 键', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 基线：先用扁平形状（内核形状）写入 frames/items/未知字段
    const base = {
      v: 2,
      items: [{ id: 'x1', kind: 'normal', modules: [{ type: 'text', text: 'base' }] }],
      lib: [], frames: [{ id: 'f1', name: '帧1' }], defaultFrameId: 'f1', tapAdvance: true, unknownTop: 'keep',
    }
    const r0 = await rawHttp(web.base, 'PUT', '/dsh-whale/bubble.json', { body: base })
    assert.equal(r0.status, 200, r0.text)

    // 包装形状（settings 面板）部分 PUT：只给 items，其余字段应沿用
    const wrappedItems = [{ id: 'w1', kind: 'custom', modules: [{ type: 'token', scope: 'today' }], durationMs: 5000, unknownItem: 'keep' }]
    const r1 = await rawHttp(web.base, 'PUT', '/dsh-whale/bubble.json', { body: { config: { v: 2, items: wrappedItems } } })
    assert.equal(r1.status, 200, r1.text)
    assert.notEqual(r1.json.ok, false)
    const r1cfg = cfgOf(r1.json)
    assert.equal(Object.prototype.hasOwnProperty.call(r1cfg, 'config'), false, 'PUT 响应 config 不应残留顶层 config 键')
    assert.deepEqual(r1cfg.items, wrappedItems, '包装 PUT 的 items 应合并生效')

    // GET：合并后的扁平 config（无顶层 config 键）；frames/defaultFrameId/tapAdvance/unknownTop 沿用基线
    const got = (await rawHttp(web.base, 'GET', '/dsh-whale/bubble.json')).json
    assert.equal(got.ok, true)
    const b = cfgOf(got)
    assert.equal(Object.prototype.hasOwnProperty.call(b, 'config'), false, 'GET config 不应出现顶层 config 键')
    assert.equal(b.v, 2)
    assert.deepEqual(b.items, wrappedItems)
    assert.deepEqual(b.frames, base.frames, '包装 PUT 缺省 frames 应沿用已有值')
    assert.equal(b.defaultFrameId, 'f1')
    assert.equal(b.tapAdvance, true)
    assert.equal(b.unknownTop, 'keep')

    // 包装形状全量 PUT：items/lib/frames 均按包装体保存，且不会把包装体整体存成 config.config
    const fullWrapped = {
      v: 2,
      items: [{ id: 'w2', kind: 'random', durationMs: 0, entries: [{ w: 1, item: { kind: 'normal', modules: [], unknownEntryItem: 'keep' } }] }],
      lib: [{ id: 'l1', name: 'lib1', frames: [] }],
      frames: [{ id: 'f2', name: '帧2' }], defaultFrameId: 'f2', tapAdvance: false, unknownTop: 'keep2',
    }
    const r2 = await rawHttp(web.base, 'PUT', '/dsh-whale/bubble.json', { body: { config: fullWrapped } })
    assert.equal(r2.status, 200, r2.text)
    const b2 = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/bubble.json')).json)
    assert.equal(Object.prototype.hasOwnProperty.call(b2, 'config'), false)
    assert.deepEqual(b2.items, fullWrapped.items)
    assert.deepEqual(b2.lib, fullWrapped.lib)
    assert.deepEqual(b2.frames, fullWrapped.frames)
    assert.equal(b2.defaultFrameId, 'f2')
    assert.equal(b2.tapAdvance, false)
    assert.equal(b2.unknownTop, 'keep2')
  } finally { await close() }
})

test('usage-settings.json：GET 默认补齐；PUT 部分合并保留未知字段且不影响其它设置', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const g0 = await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')
    assert.equal(g0.status, 200)
    assert.equal(g0.json.ok, true)
    const s0 = settingsOf(g0.json)
    assert.ok(s0.taskEnd && s0.alert && s0.budget && s0.events && s0.turnCost, '默认设置应齐全')
    assert.equal(s0.taskEnd.on, true)
    // 统一「泡泡自动关闭」默认值：alert/budget 默认自动关闭 6 秒（#316）；
    // 提问/授权默认关闭（等待泡泡常驻）、保留旧默认秒数 180、ttlSet=false（尚未由新控件保存）
    assert.equal(s0.alert.autoClose, true, 'alert 默认 autoClose:true')
    assert.equal(s0.alert.ttlSec, 6, 'alert 默认 ttlSec:6')
    assert.equal(s0.budget.autoClose, true, 'budget 默认 autoClose:true')
    assert.equal(s0.budget.ttlSec, 6, 'budget 默认 ttlSec:6')
    for (const k of ['question', 'approval']) {
      assert.equal(s0.events[k].autoClose, false, `events.${k}.autoClose 默认应关闭`)
      assert.equal(s0.events[k].ttlSec, 180, `events.${k}.ttlSec 默认应 180`)
      assert.equal(s0.events[k].ttlSet, false, `events.${k}.ttlSet 默认应 false`)
    }
    // 先写一个未知设置键（直接落盘使用账本，路由 PUT 可能白名单丢弃未知键，因此不强制——但已有未知键要保留）
    const p1 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { taskEnd: { on: false, sel: 'frag:cost_a' }, alert: { on: true, below: 7 } },
    })
    assert.equal(p1.status, 200, p1.text)
    assert.notEqual(p1.json.ok, false)
    const s1 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s1.autoRefreshTip,false)
    assert.equal(s1.taskEnd.on, false)
    assert.equal(s1.taskEnd.sel, 'frag:cost_a')
    assert.equal(s1.alert.below, 7)
    assert.equal(s1.alert.on, true)
    assert.equal(s1.budget.amount, 10, '未改动的 budget 保持默认')
    // 二次 PUT 只动 subagent：taskEnd 保持 false
    await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', { body: { subagent: { mute: false } } })
    const s2 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s2.subagent.mute, false)
    assert.equal(s2.taskEnd.on, false, 'PUT 未给字段沿用已有值')
    assert.equal(s2.alert.below, 7)
    // 账本里已有的未知设置字段要保留经过路由 PUT 后
    const usageFile = path.join(HOME, 'whale-widget', 'usage.json')
    const led = readJson(usageFile)
    led.settings = Object.assign({}, led.settings, { unknownSetting: 'keep' })
    writeJson(usageFile, led)
    await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', { body: { autoRefreshTip:false, wait: { charClose: true } } })
    const s3 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s3.autoRefreshTip,false)
    assert.equal(s3.wait.charClose, true)
    assert.equal(s3.unknownSetting, 'keep', '已有未知设置键应保留')
  } finally { await close() }
})

test('usage-settings.json：periodTip 默认值/部分更新/分钟数归一化；period_a 内置片段可加载', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const s0 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.ok(s0.periodTip, '应带 periodTip 默认值')
    assert.equal(s0.periodTip.systemNotify,false)
    for (const k of ['turnCost','question','approval']) assert.equal(s0.events[k].systemNotify,k==='turnCost')
    const notifyPatch = {periodTip:{systemNotify:true},events:{turnCost:{systemNotify:true},approval:{systemNotify:true}}}
    const notifyRes = await rawHttp(web.base,'PUT','/dsh-whale/usage-settings.json',{body:notifyPatch})
    assert.equal(notifyRes.status,200)
    assert.equal(s0.periodTip.on, true)
    assert.equal(s0.periodTip.switch.on, true)
    assert.equal(s0.periodTip.switch.soundOn, true)
    assert.equal(s0.periodTip.switch.sel, 'frag:period_a')
    assert.equal(s0.periodTip.switch.vol, 1)
    assert.equal(s0.periodTip.advance.on, true)
    assert.equal(s0.periodTip.advance.soundOn, true)
    assert.equal(s0.periodTip.advance.sel, 'frag:period_a')
    assert.deepEqual(s0.periodTip.advance.minutes, [10, 5, 3, 1])
    assert.equal(s0.periodTip.open.on, false)
    for (const k of ['switch', 'advance', 'open']) {
      assert.equal(s0.periodTip[k].autoClose, true, `periodTip.${k}.autoClose 默认应开启`)
      assert.equal(s0.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
    }
    const lines = [{ type: 'text', text: '高峰来了 {period}', size: 8, bold: true }]
    const p1 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { periodTip: { switch: { lines, frameId: 'frame_x' }, advance: { minutes: '5, 3 3 0 99 720 721 abc' } } },
    })
    assert.equal(p1.status, 200, p1.text)
    let s1 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.deepEqual(s1.periodTip.switch.lines, lines)
    assert.equal(s1.periodTip.switch.frameId, 'frame_x')
    assert.equal(s1.periodTip.systemNotify,true)
    assert.equal(s1.events.turnCost.systemNotify,true)
    assert.equal(s1.events.approval.systemNotify,true)
    assert.equal(s1.events.question.systemNotify,false)
    assert.deepEqual(s1.periodTip.advance.minutes, [720, 99, 5, 3], '无效项(0/721/abc)忽略、去重并降序')
    assert.equal(s1.periodTip.advance.soundOn, true, '未给的子字段沿用默认')
    assert.equal(s1.periodTip.open.on, false, '未给的子项保持默认')
    assert.equal(s1.periodTip.switch.autoClose, true, '未给自动关闭字段沿用默认 autoClose:true')
    assert.equal(s1.periodTip.switch.ttlSec, 7)
    assert.equal(s1.periodTip.advance.autoClose, true)
    assert.equal(s1.periodTip.advance.ttlSec, 30)
    await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', { body: { periodTip: { open: { on: true } } } })
    s1 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s1.periodTip.open.on, true)
    assert.deepEqual(s1.periodTip.switch.lines, lines, '其它子项保持不变')
    assert.deepEqual(s1.periodTip.advance.minutes, [720, 99, 5, 3])
    // PUT 子项自动关闭字段：autoClose:false / ttlSec:0 应保持（0 是合法值 = 不自动关闭），其它字段不丢
    const p2 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { periodTip: { switch: { autoClose: false, ttlSec: 0 } } },
    })
    assert.equal(p2.status, 200, p2.text)
    s1 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s1.periodTip.switch.autoClose, false, 'periodTip.switch.autoClose:false 应保存并读回')
    assert.equal(s1.periodTip.switch.ttlSec, 0, 'periodTip.switch.ttlSec:0 应保持（不得回落默认值）')
    assert.deepEqual(s1.periodTip.switch.lines, lines, '其它字段不丢：lines')
    assert.equal(s1.periodTip.switch.frameId, 'frame_x', '其它字段不丢：frameId')
    assert.equal(s1.periodTip.switch.sel, 'frag:period_a', '其它字段不丢：sel 沿用默认')
    assert.equal(s1.periodTip.switch.on, true, '其它字段不丢：on 沿用默认')
    assert.equal(s1.periodTip.switch.vol, 1, '其它字段不丢：vol 沿用默认')
    assert.equal(s1.periodTip.advance.autoClose, true, '未改动的子项沿用默认 autoClose')
    assert.equal(s1.periodTip.advance.ttlSec, 30)
    assert.equal(s1.periodTip.open.autoClose, true)
    assert.equal(s1.periodTip.open.ttlSec, 30)
    const p3 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { periodTip: { open: { autoClose: 'nope', ttlSec: -3 } } },
    })
    assert.equal(p3.status, 200, p3.text)
    s1 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s1.periodTip.open.autoClose, true, '非布尔 autoClose 应回落默认 true')
    assert.equal(s1.periodTip.open.ttlSec, 30)
    assert.equal(s1.periodTip.switch.autoClose, false, '校验其它子项不影响已保存的 switch.autoClose')
    assert.equal(s1.periodTip.switch.ttlSec, 0, '校验其它子项不影响已保存的 switch.ttlSec')
    const audio = (await rawHttp(web.base, 'GET', '/dsh-whale/audio.json')).json
    for (const id of ['pop_press','pop_release','ciallo','pet_press','pet_release','wula','minecraft_burp','deep_press','deep_release']) {
      assert.ok(audio.fragments.some(f => f.preset && f.id === id),id)
      const res=await rawHttp(web.base,'GET','/dsh-whale/audio-fragment?id='+id)
      assert.equal(res.status,200)
      assert.equal(res.headers['content-type'],'audio/wav')
      assert.equal(res.text.slice(0,4),'RIFF')
    }
    for (const id of ['pop','pet','deep','ciallo','wula']) {
      const group=audio.groups.find(g=>g.preset && g.id===id)
      for (const slot of ['press','release']) {
        const res=await rawHttp(web.base,'GET','/dsh-whale/sound/'+slot+'.mp3?set='+id)
        assert.equal(res.status,group[slot]?200:204)
        if(group[slot]) assert.equal(res.headers['content-type'],'audio/wav')
      }
    }
    const gallery=(await rawHttp(web.base,'GET','/dsh-whale/bubble-imgs.json')).json.images
    for(const id of ['bimg_13432933807881902','bimg_eat','bimg_money']) {
      const row=gallery.find(g=>g.id===id && g.builtin)
      assert.ok(row,id)
      const res=await rawHttp(web.base,'GET',row.url)
      assert.equal(res.headers['content-type'],'image/gif')
      assert.equal(res.text.slice(0,3),'GIF')
    }
    const frag = (audio.fragments || []).find((f) => f.id === 'period_a')
    assert.ok(frag, 'audio.json 应包含 period_a 预置片段')
    assert.equal(frag.name, '时段切换·默认')
    assert.equal(frag.preset, true)
    const snow = audio.fragments.find(f => f.id === 'entry_snow')
    assert.equal(snow.name, '雪铃轻摇')
    assert.equal(snow.preset, true)
    for (const key of ['glitch','stardust','firefly','osmanthus']) {
      assert.ok(!audio.fragments.some(f => f.id === 'entry_'+key))
      assert.ok(!fs.existsSync(path.join(REPO_ROOT,'assets','entry-'+key+'.wav')))
    }
    const chime = await rawHttp(web.base, 'GET', '/dsh-whale/audio-fragment?id=entry_snow')
    assert.equal(chime.status, 200)
    assert.equal(chime.headers['content-type'], 'audio/wav')
    const wav = await rawHttp(web.base, 'GET', '/dsh-whale/audio-fragment?id=period_a')
    assert.equal(wav.status, 200, wav.text)
    assert.match(String(wav.headers['content-type'] || ''), /audio\/(wav|x-wav|wave)/i)
  } finally { await close() }
})

test('usage-settings.json：question/approval 自动关闭旧数据兼容（autoClose:true 无 ttlSet 按关闭，不写盘）；ttlSet:true 保存后保持开启', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  const usageFile = path.join(HOME, 'whale-widget', 'usage.json')
  let original = null
  try { original = fs.readFileSync(usageFile, 'utf8') } catch { /* 尚无账本：下面用最小账本种子 */ }
  try {
    // 直接落盘模拟旧版本数据：question/approval 存过 autoClose:true、ttlSec:180（旧默认，内核从未消费）
    // 但没有 ttlSet:true；另带未知字段，验证读侧兼容只改读取结果、保留 ttlSec 与未知字段、不写盘。
    const led = original ? JSON.parse(original) : { date: '2026-12-16', events: [], history: {}, settings: {} }
    led.settings = led.settings && typeof led.settings === 'object' ? led.settings : {}
    led.settings.events = Object.assign({}, led.settings.events, {
      question: { autoClose: true, ttlSec: 180, legacyQuestionField: 'keep' },
      approval: { autoClose: true, ttlSec: 90, legacyApprovalField: 'keep' },
    })
    writeJson(usageFile, led)
    const rawBefore = readJson(usageFile)

    const g1 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(g1.events.question.autoClose, false, '旧数据 autoClose:true 但无 ttlSet:true → 按关闭处理')
    assert.equal(g1.events.question.ttlSet, false, '缺 ttlSet 时读回 false')
    assert.equal(g1.events.question.ttlSec, 180, '旧数据 ttlSec 保留')
    assert.equal(g1.events.question.legacyQuestionField, 'keep', '未知字段保留')
    assert.equal(g1.events.question.on, true, '其它默认字段齐全')
    assert.equal(g1.events.question.bubbleOn, true)
    assert.equal(g1.events.approval.autoClose, false, '旧数据 ttlSec 非默认时同样按关闭处理')
    assert.equal(g1.events.approval.ttlSet, false)
    assert.equal(g1.events.approval.ttlSec, 90, '旧数据 ttlSec 90 原样保留')
    assert.equal(g1.events.approval.legacyApprovalField, 'keep')
    assert.deepEqual(readJson(usageFile), rawBefore, 'GET 兼容处理不得写盘（raw 仍为 autoClose:true 且无 ttlSet）')
    assert.equal(readJson(usageFile).settings.events.question.autoClose, true)
    assert.equal('ttlSet' in readJson(usageFile).settings.events.question, false)
    assert.equal('ttlSet' in readJson(usageFile).settings.events.approval, false)

    // 新控件保存：显式 ttlSet:true 才保持 autoClose:true
    const p1 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { events: { question: { autoClose: true, ttlSet: true, ttlSec: 180 } } },
    })
    assert.equal(p1.status, 200, p1.text)
    assert.equal(settingsOf(p1.json).events.question.autoClose, true, 'PUT 响应应保持 autoClose:true')
    let g2 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(g2.events.question.autoClose, true, 'PUT {autoClose:true, ttlSet:true} → GET 保持 true')
    assert.equal(g2.events.question.ttlSet, true)
    assert.equal(g2.events.question.ttlSec, 180)
    assert.equal(g2.events.question.legacyQuestionField, 'keep', '新保存不应丢未知字段')
    assert.equal(g2.events.approval.autoClose, false, '未保存的 approval 仍按关闭处理')

    // 旧前端/旧数据回写：autoClose:true 但不带 ttlSet → 仍按关闭处理（ttlSec 照常更新保留）
    const p2 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { events: { approval: { autoClose: true, ttlSec: 120 } } },
    })
    assert.equal(p2.status, 200, p2.text)
    g2 = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(g2.events.approval.autoClose, false, '无 ttlSet 的 autoClose:true 仍按关闭')
    assert.equal(g2.events.approval.ttlSet, false)
    assert.equal(g2.events.approval.ttlSec, 120, 'ttlSec 更新并保留')
    assert.equal(g2.events.approval.legacyApprovalField, 'keep', '未知字段保留')
  } finally {
    if (original !== null) fs.writeFileSync(usageFile, original, 'utf8')
    else { try { fs.unlinkSync(usageFile) } catch { /* ignore */ } }
    await close()
  }
})

test('usage-settings.json：alert/budget 的 autoClose/ttlSec 往返（其它字段不丢）；resetEvents 回到新默认', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const before = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(before.alert.autoClose, true, 'alert 默认 autoClose:true')
    assert.equal(before.alert.ttlSec, 6, 'alert 默认 ttlSec:6')
    assert.equal(before.budget.autoClose, true, 'budget 默认 autoClose:true')
    assert.equal(before.budget.ttlSec, 6, 'budget 默认 ttlSec:6')
    // 写入非默认自动关闭字段
    const p1 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { alert: { autoClose: false, ttlSec: 12 }, budget: { autoClose: false, ttlSec: 9 } },
    })
    assert.equal(p1.status, 200, p1.text)
    let s = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s.alert.autoClose, false, 'alert autoClose:false 应读回')
    assert.equal(s.alert.ttlSec, 12, 'alert ttlSec:12 应读回')
    assert.equal(s.alert.on, before.alert.on, 'alert 其它字段不丢：on')
    assert.equal(s.alert.below, before.alert.below, 'alert 其它字段不丢：below')
    assert.equal(s.budget.autoClose, false, 'budget autoClose:false 应读回')
    assert.equal(s.budget.ttlSec, 9, 'budget ttlSec:9 应读回')
    assert.equal(s.budget.amount, before.budget.amount, 'budget 其它字段不丢：amount')
    // 再写回默认值：往返保持
    const p2 = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', {
      body: { alert: { autoClose: true, ttlSec: 6 }, budget: { autoClose: true, ttlSec: 6 } },
    })
    assert.equal(p2.status, 200, p2.text)
    s = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    assert.equal(s.alert.autoClose, true, 'alert autoClose 往返恢复 true')
    assert.equal(s.alert.ttlSec, 6)
    assert.equal(s.budget.autoClose, true, 'budget autoClose 往返恢复 true')
    assert.equal(s.budget.ttlSec, 6)
    assert.equal(s.alert.below, before.alert.below)
    assert.equal(s.budget.amount, before.budget.amount)

    const reset = await rawHttp(web.base, 'PUT', '/dsh-whale/usage-settings.json', { body: { resetEvents: true } })
    assert.equal(reset.status, 200, reset.text)
    s = settingsOf((await rawHttp(web.base, 'GET', '/dsh-whale/usage-settings.json')).json)
    for (const k of ['question', 'approval']) {
      assert.equal(s.events[k].autoClose, false, `resetEvents 后 events.${k}.autoClose 应回默认关闭`)
      assert.equal(s.events[k].ttlSec, 180, `resetEvents 后 events.${k}.ttlSec 应回默认 180`)
      assert.equal(s.events[k].ttlSet, false, `resetEvents 后 events.${k}.ttlSet 应回默认 false`)
    }
    for (const k of ['switch', 'advance', 'open']) {
      assert.equal(s.periodTip[k].autoClose, true, `resetEvents 后 periodTip.${k}.autoClose 应回默认开启`)
      assert.equal(s.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
    }
    assert.ok(Array.isArray(s.periodTip.switch.lines) && s.periodTip.switch.lines.length > 0, 'resetEvents 后 periodTip 默认文案应恢复')
  } finally { await close() }
})

test('migration.json：GET 状态 + POST rollback 恢复备份/状态 rolled-back + 非法参数', async () => {
  const { h, web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const mig0 = (await rawHttp(web.base, 'GET', '/dsh-whale/migration.json')).json
    const backupDir = mig0.migration.backupDir
    const base = path.basename(String(backupDir).replace(/[\\/]+$/, ''))
    assert.ok(base, '应记录 backupDir')
    // 修改 size 后回滚
    await rawHttp(web.base, 'PUT', '/dsh-whale/size.json', { body: { opacity: 0.5 } })
    assert.equal(readJson(path.join(HOME, 'whale-widget', 'size.json')).opacity, 0.5)
    const rb = await rawHttp(web.base, 'POST', '/dsh-whale/migration.json', { body: { action: 'rollback', backup: base } })
    assert.equal(rb.status, 200, rb.text)
    assert.equal(rb.json.ok, true)
    assert.ok(Array.isArray(rb.json.restored) && rb.json.restored.length > 0, '应返回 restored 清单')
    const rawSize = readJson(path.join(HOME, '.dshw-size.json'))
    assert.equal(rawSize.scale, 1.25, '回滚后 size 文件恢复为迁移前内容')
    assert.equal('opacity' in rawSize, false, '回滚应恢复迁移前原始文件')
    const mig1 = (await rawHttp(web.base, 'GET', '/dsh-whale/migration.json')).json
    assert.equal(mig1.migration.status, 'rolled-back')
    // 非法动作 / 不存在的备份
    const badAction = await rawHttp(web.base, 'POST', '/dsh-whale/migration.json', { body: { action: 'nope' } })
    assert.ok([400, 500].includes(badAction.status))
    assert.equal(badAction.json.ok, false)
    const badBackup = await rawHttp(web.base, 'POST', '/dsh-whale/migration.json', { body: { action: 'rollback', backup: 'no-such-backup-xyz' } })
    assert.ok([400, 404, 500].includes(badBackup.status))
    assert.equal(badBackup.json.ok, false)
  } finally { await close() }
})

test('asset 静态路由：client/widget/mods 正常返回，Content-Type 正确，traversal 与未知文件拒绝', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const client = await rawHttp(web.base, 'GET', '/dsh-whale/asset/whale-client.js')
    assert.equal(client.status, 200, client.text.slice(0, 200))
    assert.match(String(client.headers['content-type'] || ''), /javascript|ecmascript/i)
    assert.ok(client.text.includes('__ModuleLoader__'), 'asset/whale-client.js 应返回客户端脚本')
    assert.match(String(client.headers['cache-control'] || ''), /no-cache/i)

    const widget = await rawHttp(web.base, 'GET', '/dsh-whale/widget.js')
    assert.equal(widget.status, 200)
    assert.match(String(widget.headers['content-type'] || ''), /javascript|ecmascript/i)
    assert.ok(widget.text.includes('__dshWhaleKernel'), 'widget.js 应返回内核脚本')

    const assetKernel = await rawHttp(web.base, 'GET', '/dsh-whale/asset/whale-widget.js')
    assert.equal(assetKernel.status, 200)

    for (const p of ['/dsh-whale/asset/mods/audio-beat/index.js', '/dsh-whale/asset/mods/desktop-mode/mod.json', '/dsh-whale/asset/mods/typing-hands/mod.json']) {
      const r = await rawHttp(web.base, 'GET', p)
      assert.equal(r.status, 200, `${p} 应可访问: ${r.status}`)
    }

    const missing = await rawHttp(web.base, 'GET', '/dsh-whale/asset/no-such-file.js')
    assert.equal(missing.status, 404)
    assert.ok(missing.text.length < 500, '404 应为简短纯文本')

    // traversal 各种编码：都不能返回资产目录外的文件
    const attacks = [
      '/dsh-whale/asset/../package.json',
      '/dsh-whale/asset/..%2fpackage.json',
      '/dsh-whale/asset/%2e%2e/package.json',
      '/dsh-whale/asset/..%5cpackage.json',
      '/dsh-whale/asset/mods/../../package.json',
      '/dsh-whale/asset/../../lib/index.js',
      '/dsh-whale/asset/%2e%2e%2f%2e%2e%2flib%2findex.js',
      '/dsh-whale/asset/..%252f..%252fpackage.json',
    ]
    for (const p of attacks) {
      const r = await rawHttp(web.base, 'GET', p)
      assert.ok([400, 403, 404].includes(r.status), `${p} 应被拒绝，实际 ${r.status}`)
      assert.equal('"dsh-whale-widget"'.includes('dsh') && /"name"\s*:\s*"dsh-whale-widget"|export default|__ModuleLoader__/.test(r.text) && p.includes('lib/index'), false)
      assert.equal(/"name"\s*:\s*"dsh-whale-widget"|export default/.test(r.text), false, `${p} 泄漏了资产目录外内容`)
    }
    // 非白名单扩展名（通过路径穿越/直接请求）不提供
    const badExt = await rawHttp(web.base, 'GET', '/dsh-whale/asset/../tests/run.mjs')
    assert.ok([400, 403, 404].includes(badExt.status))
  } finally { await close() }
})

test('auth fence：缺 Host/cross-site/Origin 不同源 403；非本机写 403；非本机读在有宿主栅栏时委派；无栅栏时 403', async () => {
  // 情况 1：宿主栅栏存在（connection.requestRejection 允许）
  let connMode = null // null=放行
  const fenced = await bootReady({ connection: { requestRejection: () => connMode } })
  try {
    // 缺 Host：node:http 总会带 Host，用 header 覆盖为空不可行 → 用 cross-site / origin 不同源
    const cross = await rawHttp(fenced.web.base, 'GET', '/dsh-whale/size.json', { headers: { 'sec-fetch-site': 'cross-site' } })
    assert.equal(cross.status, 403, 'cross-site 读取应 403')
    const badOrigin = await rawHttp(fenced.web.base, 'GET', '/dsh-whale/size.json', { headers: { origin: 'http://evil.example' } })
    assert.equal(badOrigin.status, 403, 'Origin 与 Host 不同源应 403')
    const sameOrigin = await rawHttp(fenced.web.base, 'GET', '/dsh-whale/size.json', { headers: { origin: fenced.web.base, 'sec-fetch-site': 'same-origin' } })
    assert.equal(sameOrigin.status, 200, '同源读取应放行')
    // 非本机写：必须 403
    const remoteWrite = await rawHttp(fenced.web.base, 'PUT', '/dsh-whale/size.json', { headers: { host: 'evil.example' }, body: { opacity: 0.5 } })
    assert.equal(remoteWrite.status, 403, '非本机写应 403')
    // mods-folder 属于写路由：非本机 POST 同样 403
    const remoteOpen = await rawHttp(fenced.web.base, 'POST', '/dsh-whale/mods-folder.json', { headers: { host: 'evil.example' }, body: {} })
    assert.equal(remoteOpen.status, 403, '非本机打开 MOD 文件夹应 403')
    // 非本机读：栅栏可用时委派；栅栏返回 401 时照用其码
    connMode = 401
    const fenced401 = await rawHttp(fenced.web.base, 'GET', '/dsh-whale/size.json', { headers: { host: 'evil.example' } })
    assert.equal(fenced401.status, 401, '宿主栅栏拒绝码应透传')
    connMode = null
    const fencedOk = await rawHttp(fenced.web.base, 'GET', '/dsh-whale/size.json', { headers: { host: 'evil.example' } })
    assert.equal(fencedOk.status, 200, '栅栏放行时非本机只读可由宿主决定')
    // 栅栏抛异常 → fail-closed 403
    const thrown = await bootReady({ connection: { requestRejection: () => { throw new Error('fence boom') } } })
    try {
      const r = await rawHttp(thrown.web.base, 'GET', '/dsh-whale/size.json', { headers: { host: 'evil.example' } })
      assert.equal(r.status, 403, '栅栏抛异常应 fail-closed 403')
    } finally { await thrown.close() }
  } finally { await fenced.close() }

  // 情况 2：无宿主栅栏（旧宿主）：回环可读；非回环读 403
  const unfenced = await bootReady({ connection: null })
  try {
    const loop = await rawHttp(unfenced.web.base, 'GET', '/dsh-whale/size.json')
    assert.equal(loop.status, 200, '回环读取可用')
    const remote = await rawHttp(unfenced.web.base, 'GET', '/dsh-whale/size.json', { headers: { host: 'evil.example' } })
    assert.equal(remote.status, 403, '无栅栏时非回环读取应 403')
    // 写请求在回环下放行
    const w = await rawHttp(unfenced.web.base, 'PUT', '/dsh-whale/size.json', { body: { opacity: 0.9 } })
    assert.equal(w.status, 200)
  } finally { await unfenced.close() }
})

test('mods-folder.json：POST 仅本机、DSHW_NO_OPEN 模式返回目录；GET 405；目录存在', async () => {
  process.env.DSHW_NO_OPEN = '1'
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const dir = path.join(REPO_ROOT, 'assets', 'mods')
    assert.ok(fs.existsSync(path.join(dir, 'README.txt')), 'MOD 目录应包含制作规范 README.txt')
    const r = await rawHttp(web.base, 'POST', '/dsh-whale/mods-folder.json', { body: {} })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.opened, false, '测试模式不应真的打开文件管理器')
    assert.equal(r.json.path, dir, '应返回 MOD 目录的绝对路径')
    const g = await rawHttp(web.base, 'GET', '/dsh-whale/mods-folder.json')
    assert.equal(g.status, 405, '非 POST 应返回 405')
    // 打开文件夹不得用 windowsHide:true（会把 Explorer 窗口隐藏导致「没打开」）
    const hostSrc = fs.readFileSync(path.join(REPO_ROOT, 'lib', 'index.js'), 'utf8')
    const mf = hostSrc.indexOf('mods-folder.json')
    const tail = hostSrc.slice(mf, mf + 2600)
    assert.equal(tail.includes('windowsHide'), false, 'mods-folder 打开文件夹不应隐藏窗口')
    assert.ok(tail.includes("spawn(args[0], args[1]"), 'mods-folder 应使用 spawn 拉起系统文件管理器')
    assert.ok(tail.includes("stdio: 'ignore'"), 'spawn 应忽略 stdio，不阻塞宿主')
  } finally {
    delete process.env.DSHW_NO_OPEN
    await close()
  }
})

test('mods.json：GET 扫描 assets/mods 文件夹返回规范化清单（含 file/image 前缀）；非 GET 405', async () => {
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const r = await rawHttp(web.base, 'GET', '/dsh-whale/mods.json')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.ok, true)
    const ids = r.json.mods.map((m) => m.id)
    for (const id of ['typing-hands','desktop-mode','audio-beat']) {
      const mod=r.json.mods.find(m=>m.id===id)
      assert.equal(mod?.file,id+'/index.js')
    }
    assert.equal(r.json.mods.find(m=>m.id==='audio-beat').requiresDesktop,true)
    assert.ok(!ids.some(id=>id==='sample-pulse'||id.startsWith('demo-')))
    const post = await rawHttp(web.base, 'POST', '/dsh-whale/mods.json', { body: {} })
    assert.equal(post.status, 405, 'mods.json 非 GET 应 405')
  } finally { await close() }
})

test('热重载/卸载：cleanup 后路由清空，重新 apply 不重复注册', async () => {
  const h = bootHost({ connection: { requestRejection: () => null } })
  await Promise.resolve()
  const count1 = h.routes.length
  assert.ok(count1 > 10, '首次 apply 应注册路由')
  h.cleanup()
  assert.equal(h.routes.length, 0, 'cleanup 应释放全部已注册路由')
  // 重新 apply（同一 root 再次调用）
  const root = {
    effect(fn) { const d = fn(); if (typeof d === 'function') h.disposers.push(d) },
    inject(deps, cb) { cb({
      webServer: { register(r) { h.routes.push(r); return () => {} }, tapIndex() { return () => {} } },
      credentials: h.credentials,
      get(name) { return name === 'connection' ? { requestRejection: () => null } : name === 'credentials' ? h.credentials : null },
      effect(fn) { const d = fn(); if (typeof d === 'function') h.disposers.push(d) },
      on() { return () => {} },
    }) },
    on() { return () => {} },
    get() { return null },
  }
  const apply = (hostMod.default && hostMod.default.apply) || hostMod.apply || hostMod.default
  apply(root)
  assert.equal(h.routes.length, count1, '重新 apply 后路由数量应与首次一致（无重复注册）')
  const paths = h.routes.map((r) => `${r.kind}:${r.path}`)
  assert.equal(new Set(paths).size, paths.length, '不应有重复路由注册')
})

test('api-models.json：旧模型兼容读取；保存新模型→probe 走自定义 HTTP 带 key→列表不泄漏 key→delete-key/delete', async () => {
  const { h, web, close } = await bootReady({ connection: { requestRejection: () => null } })
  const upstream = await startServer((req, res) => {
    sendJson(res, 200, { data: { total: 12.5, currency: 'CNY' } })
  })
  try {
    // 内置 deepseek 始终在列表
    const list0 = await rawHttp(web.base, 'GET', '/dsh-whale/api-models.json')
    assert.equal(list0.status, 200, list0.text)
    assert.equal(list0.json.ok, true)
    assert.ok(Array.isArray(list0.json.models) && list0.json.models.some((m) => m.id === 'deepseek'), '应含内置 DeepSeek 模型')

    // 保存自定义模型（新 request/response 结构 + keyValue）
    const save = await rawHttp(web.base, 'POST', '/dsh-whale/api-models.json', {
      body: {
        action: 'save',
        keyValue: 'sk-route-secret',
        model: {
          id: 'm-local', name: '本地测试', provider: 'custom', currency: 'CNY', keyRef: 'M_LOCAL_KEY',
          allowCustomHost: true, baseUrl: upstream.url,
          request: {
            method: 'GET', url: upstream.url + '/balance', headers: [{ name: 'X-API-Key', value: '{{key}}' }],
            bodyType: 'none', timeoutMs: 5000, sendCredentials: true, redirect: 'error',
          },
          response: { balance: 'data.total', currency: 'data.currency' },
        },
      },
    })
    assert.equal(save.status, 200, save.text)
    assert.equal(save.json.ok, true, save.text)
    assert.equal(JSON.stringify(save.json).includes('sk-route-secret'), false, '响应不得回显密钥')
    assert.equal(h.credentials.values.get('M_LOCAL_KEY'), 'sk-route-secret', 'key 应存入 ctx.credentials')

    const list1 = await rawHttp(web.base, 'GET', '/dsh-whale/api-models.json')
    const saved = list1.json.models.find((m) => m.id === 'm-local')
    assert.ok(saved, '保存后列表应含新模型')
    assert.equal(saved.hasKey, true, '列表应标记 hasKey')
    assert.equal(JSON.stringify(list1.json).includes('sk-route-secret'), false, '列表不得泄漏密钥')

    // probe：真实访问 upstream，并带自定义头 X-API-Key
    const probe = await rawHttp(web.base, 'POST', '/dsh-whale/api-models.json', { body: { action: 'probe', id: 'm-local' } })
    assert.equal(probe.status, 200, probe.text)
    assert.equal(probe.json.ok, true, probe.text)
    const p = probe.json
    const bal = p.balance !== undefined ? p.balance : (p.result && p.result.balance)
    const cur = p.currency !== undefined ? p.currency : (p.result && p.result.currency)
    assert.equal(Number(bal), 12.5, `probe 余额应为 12.5: ${probe.text.slice(0, 300)}`)
    assert.equal(cur, 'CNY')
    assert.equal(JSON.stringify(probe.json).includes('sk-route-secret'), false, 'probe 错误/结果不得含密钥')
    assert.equal(saved.balance, 12.5)
    assert.equal(upstream.hits.length, 3, '保存回读、列表与 probe 应各请求一次')
    assert.equal(upstream.hits[0].headers['x-api-key'], 'sk-route-secret', '自定义 header X-API-Key 应带凭据')

    // delete-key：key 从 credentials 删除，列表 hasKey=false
    for (const showPlan of [false,true]) {
      const updated=await rawHttp(web.base,'POST','/dsh-whale/api-models.json',{body:{action:'model-settings',id:'m-local',showPlan}})
      assert.equal(updated.json.ok,true)
      const listed=await rawHttp(web.base,'GET','/dsh-whale/api-models.json')
      assert.equal(listed.json.models.find(x=>x.id==='m-local').settings.showPlan,showPlan)
    }

    const dk = await rawHttp(web.base, 'POST', '/dsh-whale/api-models.json', { body: { action: 'delete-key', keyRef: 'M_LOCAL_KEY' } })
    assert.equal(dk.status, 200, dk.text)
    assert.equal(dk.json.ok, true)
    assert.equal(h.credentials.values.has('M_LOCAL_KEY'), false, 'delete-key 应删除凭据')
    const list2 = await rawHttp(web.base, 'GET', '/dsh-whale/api-models.json')
    assert.equal(list2.json.models.find((m) => m.id === 'm-local').hasKey, false)

    // delete：模型移除
    const del = await rawHttp(web.base, 'POST', '/dsh-whale/api-models.json', { body: { action: 'delete', id: 'm-local' } })
    assert.equal(del.status, 200, del.text)
    assert.equal(del.json.ok, true)
    const list3 = await rawHttp(web.base, 'GET', '/dsh-whale/api-models.json')
    assert.equal(list3.json.models.some((m) => m.id === 'm-local'), false, 'delete 后模型应移除')
  } finally { await close(); await upstream.close() }
})

test('厂商预设：独立 DeepSeek、ModelGo、余额换算、鉴权、订阅和本地探活', async () => {
  const {h,web,close}=await bootReady({connection:{requestRejection:()=>null}})
  const orig=globalThis.fetch, calls=[]
  let kimi
  let multiple=false, wallet={currency:'USD',total_balance:'11.25'}
  globalThis.fetch=async (url,init)=>{
    const headers=new Headers(init.headers)
    calls.push({url,headers})
    const auth=headers.get('authorization')
    let data={data:[]}
    if(url.endsWith('/coding/v1/usages')) data=kimi
    if(url.includes('api.deepseek.com')) data={balance_infos:[auth==='Bearer ds2'?wallet:{currency:'USD',total_balance:'7.55'}]}
    if(url.includes('modelgo.')) data=headers.has('X-Tenant-Id')?{balance:'18.50',currency:'USD'}:
      {items:multiple?[{balance:1},{balance:2}]:[{balance:'12.75',currency:'CNY'}]}
    if(url.includes('novita.ai')) data={availableBalance:'14520'}
    if(url.includes('openrouter.ai')) data={data:{total_credits:50,total_usage:16}}
    if(url.endsWith('/subscription')) data={hard_limit_usd:10}
    if(url.endsWith('/billing/usage')) data={total_usage:150}
    if(url.endsWith('/token_plan/remains')) data={model_remains:[{current_interval_remaining_percent:80,current_weekly_remaining_percent:62,end_time:1800000000000}]}
    if(url.includes('bigmodel.cn')) data={data:{limits:[{type:'CREDIT_LIMIT',unit:3,percentage:14}]}}
    return Response.json(data)
  }
  const route='/dsh-whale/api-models.json'
  const post=async body=>(await rawHttp(web.base,'POST',route,{body})).json
  const list=async ()=>(await rawHttp(web.base,'GET',route)).json
  try {
    const {templates}=await list()
    const tpl=id=>templates.find(t=>t.id===id)
    const save=async (provider,keyValue,extra={})=>{
      const t=tpl(provider)
      const model={provider,keyRef:t.keyRef,currency:t.currency}
      if(t.derivedRequest.url) {
        model.request={...t.derivedRequest,sendCredentials:true}
        delete model.request.derivedFromLegacy
        model.response=t.derivedResponse
      }
      const r=await post({action:'save',keyValue,model:{...model,...extra}})
      assert.equal(r.ok,true,JSON.stringify(r.error))
      return r.models.find(m=>m.id===r.id)
    }
    assert.equal(tpl('deepseek').keyRef,'DEEPSEEK_API_KEY_2')
    const first=await save('deepseek','ds2',{matchIds:['work-v4']})
    assert.equal(first.balance,11.25)
    assert.equal(first.currency,'USD')
    const refreshWallet=async(currency,total_balance,expected)=>{
      wallet={currency,total_balance}
      const row=(await list()).models.find(m=>m.id===first.id)
      assert.equal(row.todayUsageCurrency,currency)
      assert.equal(row.todayUsage,expected)
    }
    await refreshWallet('CNY','1.50',0)
    await refreshWallet('CNY','1.30',0.2)
    await refreshWallet('USD','11.15',0.1)
    await refreshWallet('CNY','1.25',0.25)
    await refreshWallet('USD','11.15',0.1)
    assert.equal(first.canAdjustBalance,false)
    assert.deepEqual(first.matchIds,['work-v4'])
    const secondRef=(await list()).templates.find(t=>t.id==='deepseek').keyRef
    const other=await save('deepseek','ds3',{keyRef:secondRef})
    assert.equal(other.balance,7.55)
    assert.notEqual(first.id,other.id)
    for(const keyRef of ['DEEPSEEK_API_KEY',first.keyRef]){
      assert.equal((await post({action:'save',model:{provider:'deepseek',keyRef},keyValue:'overwrite'})).ok,false)
    }
    assert.equal(h.credentials.values.get(first.keyRef),'ds2')
    assert.equal(h.credentials.values.has('DEEPSEEK_API_KEY'),false)
    // #385 新旧格式同时存在时，不能把旧的共享 usage 当成当前 5h。
    kimi={usage:{remaining:'100',limit:'100',resetTime:'legacy'},usages:{
      limit_5h:{used_ratio:0.6951,reset_time:'2026-12-26T12:51:30Z'},
      limit_month_total:{used_ratio:'0.1512',reset_time:'2027-01-21T00:00:00Z'},
      limit_month_code:{used_ratio:0.4}
    }}
    const k=await save('kimi_coding','kk')
    const query=async()=> (await list()).models.find(m=>m.id===k.id).plan
    assert.equal(k.plan.ok,true,JSON.stringify(k.plan))
    assert.equal(k.plan.usedPct.toFixed(1),'69.5')
    assert.equal(k.plan.resetAt,kimi.usages.limit_5h.reset_time)
    assert.deepEqual(k.plan.windows.map(w=>[w.key,w.usedPct.toFixed(1),w.resetAt]),[
      ['rolling','69.5','2026-12-26T12:51:30Z'],['monthly','15.1','2027-01-21T00:00:00Z']
    ])
    delete kimi.usages.limit_5h
    kimi.usages.limit_month_total.used_ratio=0
    const singleWindow=await query()
    assert.equal(singleWindow.usedPct,0)
    assert.equal(singleWindow.windows.length,1)
    assert.equal(singleWindow.windows[0].key,'monthly')
    delete kimi.usages
    kimi.limits=[{window:{duration:300,timeUnit:'TIME_UNIT_MINUTE'},detail:{remaining:'30',limit:'100',resetTime:'rolling'}}]
    assert.equal((await query()).usedPct,70)
    delete kimi.limits
    assert.equal((await query()).resetAt,'legacy')
    kimi={custom:{pct:0.42}}
    const custom=await post({action:'save',model:{id:k.id,provider:'kimi_coding',keyRef:k.keyRef,
      quota:{json:{windows:[{key:'monthly',label:'月',percent:'custom.pct',scale:100}]}}}})
    assert.ok(custom.ok,custom.error)
    assert.equal((await query()).usedPct,42)
    const mg=await save('modelgo','mgpat_mock')
    assert.equal(mg.balance,12.75)
    assert.equal(calls.at(-1).headers.get('authorization'),'Bearer mgpat_mock')
    assert.equal((await post({action:'save',model:{provider:'modelgo'},keyValue:'mgk_wrong'})).ok,false)
    multiple=true
    assert.match((await post({action:'probe',id:mg.id})).error,/X-Tenant-Id/)
    const single=await save('modelgo_intl','mgpat_intl',{request:{...mg.request,url:tpl('modelgo_intl').balance.url,
      headers:[...mg.request.headers,{name:'X-Tenant-Id',value:'tnt_demo'}]}})
    assert.equal(single.balance,18.5)
    assert.equal(single.currency,'USD')
    assert.ok(Math.abs((await save('novita','n')).balance-1.452)<1e-9)
    assert.equal((await save('openrouter','r')).balance,34)
    const relay=await save('openai_compat','relay',{baseUrl:'https://gateway.example/v1',allowCustomHost:true})
    assert.equal(relay.balance,8.5)
    assert.equal(calls.at(-1).url,'https://gateway.example/v1/dashboard/billing/usage')
    for(const id of ['minimax_coding','minimax_coding_intl','gemini','anthropic','zhipu_glm_coding','ollama']){
      const row=await save(id,id==='ollama'?'':'test',{baseUrl:'http://127.0.0.1:11434/v1'})
      const probe=await post({action:'probe',id:row.id})
      assert.equal(probe.ok,true,JSON.stringify(probe))
      const {url,headers}=calls.at(-1)
      if(id.startsWith('minimax_')){
        assert.equal(url,'https://www.minimax.'+(id.endsWith('_intl')?'io':'cn')+'/v1/token_plan/remains')
        assert.equal(row.plan.usedPct,20)
        assert.equal(row.plan.weeklyUsedPct,38)
      }
      if(id==='gemini') {assert.equal(headers.get('x-goog-api-key'),'test');assert.ok(!url.includes('?'))}
      if(id==='anthropic') assert.equal(headers.get('anthropic-version'),'2023-06-01')
      if(id==='zhipu_glm_coding') {assert.equal(headers.get('authorization'),'test');assert.equal(row.plan.usedPct,14)}
      if(id==='ollama') {assert.equal(headers.has('authorization'),false);assert.equal(url,'http://127.0.0.1:11434/v1/models')}
    }
  } finally {
    globalThis.fetch=orig
    await close()
  }
})

// ===== v0.23 角色×泡泡框组合：rolesPayload 新字段 / role-combo / role-expression / role-expr.png / role-delete =====
const ROLES_DIR = path.join(HOME, 'whale-widget', 'roles')
const ROLES_JSON = path.join(ROLES_DIR, 'roles.json')
function resetRoles(roles) {
  fs.rmSync(ROLES_DIR, { recursive: true, force: true })
  fs.mkdirSync(ROLES_DIR, { recursive: true })
  writeJson(ROLES_JSON, { version: 1, roles })
}
// 二进制 GET（rawHttp 按 utf8 解码会破坏二进制字节，表情/角色图需逐字节比对）
function rawBytes(base, pathname, { headers = {}, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(pathname, base)
    const req = http.request({
      host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers, timeout: timeoutMs,
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const bytes = Buffer.concat(chunks)
        resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString('utf8') })
      })
    })
    req.on('timeout', () => { try { req.destroy(new Error('client timeout')) } catch { /* ignore */ } })
    req.on('error', reject)
    req.end()
  })
}
const TINY_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0x10, 0x20])
const TINY_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x05, 0x00, 0x99, 0xaa])
function dataUrl(mime, buf) { return 'data:' + mime + ';base64,' + buf.toString('base64') }
function roleOf(json, id) { return (json && Array.isArray(json.roles) ? json.roles : []).find((r) => r.id === id) }

test('roles.json v0.23：旧角色默认值(frameId/bx/by/expressions/audio)与脏数据规范化、has 双向校正', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: 'role_old', name: '旧角色', createdAt: 1 },
    {
      id: 'role_dirty', name: '脏数据', createdAt: 2, format: 'apng', frameId: 123, bx: '3', by: 7,
      expressions: {
        press: { on: 1, emojis: [' ok ', '', 9, '😀', 'a', 'b', 'c', 'd'], has: 'yes' },
        'bad key!': { on: true },
        cost: { on: true, emojis: 'not-array', has: true },
      },
      audio: { press: { set: 'x'.repeat(100), vol: 9 }, turnCost: { sel: 'a', vol: -1 }, bogus: { sel: 'z' } },
    },
  ])
  const { h, web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 新路由应已注册
    const exactPaths = h.routes.filter((r) => r.kind === 'exact' || !r.kind).map((r) => r.path)
    for (const p of ['/dsh-whale/role-combo.json', '/dsh-whale/role-expression.json', '/dsh-whale/role-expr.png']) {
      assert.ok(exactPaths.includes(p), `缺少 v0.23 路由 ${p}`)
    }
    const r = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.ok, true)
    // 旧角色（v0.22 索引只有 id/name/pinned/created/format）→ 组合字段全默认
    const winter = roleOf(r.json, 'default')
    assert.equal(winter.bx, -416)
    assert.equal(winter.by, -416)
    assert.equal(winter.expressions.bubble.has, true)
    assert.ok(winter.exprUrls.bubble)
    {
      const id = 'role_old'
      const old = roleOf(r.json, id)
      assert.ok(old, `应含角色 ${id}`)
      assert.equal(old.frameId, '', `${id}.frameId 默认 ''`)
      assert.equal(old.bx, null, `${id}.bx 默认 null`)
      assert.equal(old.by, null, `${id}.by 默认 null`)
      assert.deepEqual(old.expressions, {}, `${id}.expressions 默认 {}`)
      assert.deepEqual(old.exprUrls, {}, `${id}.exprUrls 默认 {}`)
      assert.equal(old.audio, null, `${id}.audio 默认 null`)
      assert.equal(old.format, 'png', `${id}.format 旧角色默认 png`)
      assert.equal(old.expressionLayer, 'both', `${id}.expressionLayer 旧角色默认 both`)
    }
    // 脏数据规范化：非字符串 frameId→''、非有限数 bx→null、有效 by 保留、非法 key 丢弃、emoji 清洗截断
    const dirty = roleOf(r.json, 'role_dirty')
    assert.ok(dirty, '应含 role_dirty')
    assert.equal(dirty.format, 'apng', '合法 format 保留')
    assert.equal(dirty.frameId, '', '非字符串 frameId 回落 ""')
    assert.equal(dirty.bx, null, '字符串 bx 回落 null')
    assert.equal(dirty.by, 7, '有限数 by 保留')
    assert.equal('bad key!' in dirty.expressions, false, '非法 key 不应进入 payload')
    assert.equal(dirty.expressionLayer, 'both', 'expressionLayer 缺省/非法 → both')
    assert.deepEqual(dirty.expressions.press, { on: true, emojis: ['ok', '😀', 'a', 'b', 'c', 'd'], has: false }, 'press 规范化（v0.25 上限 10）且无文件时 has=false')
    assert.deepEqual(dirty.expressions.cost, { on: true, emojis: [], has: false }, '索引 has=true 但磁盘无文件 → 读侧降级 has=false')
    assert.equal(dirty.exprUrls.press, undefined, 'has=false 不应生成 exprUrls.press')
    assert.equal(dirty.exprUrls.cost, undefined, '索引 has=true 但无文件：不应生成必 404 的 exprUrls.cost')
    assert.deepEqual(dirty.audio, { press: { set: 'x'.repeat(64), vol: 2 }, turnCost: { sel: 'a', vol: 0 } }, 'audio 白名单清洗/clamp/丢弃未知通道')
    // v0.25 评审 P2-6：无任何旧平铺资产的角色（role_old / role_dirty）不重建文件夹（避免用户手动删目录后以破图状态"复活"）
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_old')), false, '无旧资产角色不建 <id>/ 文件夹')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_dirty')), false, '无旧资产角色不建 <id>/ 文件夹（表情按需写入）')
    // 读侧双向校正：磁盘有文件 → has=true 且 exprUrls 出现（无论索引 has 是 true 还是非 true）
    // v0.25：role_dirty 无旧平铺资产（无图/无表情）→ 首次 GET 不重建文件夹（评审 P2-6：避免手动删目录后复活）；
    //   这里直接按新布局建目录写表情文件，验证「磁盘有文件 → has 双向校正」。
    fs.mkdirSync(path.join(ROLES_DIR, 'role_dirty', 'expr'), { recursive: true })
    fs.writeFileSync(path.join(ROLES_DIR, 'role_dirty', 'expr', 'press.png'), TINY_PNG)
    fs.writeFileSync(path.join(ROLES_DIR, 'role_dirty', 'expr', 'cost.png'), TINY_PNG)
    const r2 = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    const dirty2 = roleOf(r2.json, 'role_dirty')
    assert.deepEqual(dirty2.expressions.press, { on: true, emojis: ['ok', '😀', 'a', 'b', 'c', 'd'], has: true }, '索引非 true 但磁盘存在文件 → has=true')
    assert.equal(dirty2.exprUrls.press, '/dsh-whale/role-expr.png?id=role_dirty&key=press', '校正后应生成 exprUrls.press')
    assert.deepEqual(dirty2.expressions.cost, { on: true, emojis: [], has: true }, '索引 has=true 且文件在 → has=true')
    assert.equal(dirty2.exprUrls.cost, '/dsh-whale/role-expr.png?id=role_dirty&key=cost', '文件在时应生成 exprUrls.cost')
    assert.equal((await rawBytes(web.base, dirty2.exprUrls.cost)).status, 200, 'exprUrls.cost 应真实可读')
    // 再删文件：索引仍写 has=true，但读侧必须降级 false、不再给 exprUrl（不再出现「payload 给了 URL 但 GET 404」）
    fs.unlinkSync(path.join(ROLES_DIR, 'role_dirty', 'expr', 'cost.png'))
    const r3 = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    const dirty3 = roleOf(r3.json, 'role_dirty')
    assert.equal(dirty3.expressions.cost.has, false, '索引 has=true 但文件被删 → 读侧降级 has=false')
    assert.equal(dirty3.exprUrls.cost, undefined, '文件缺失时不得生成 exprUrls.cost')
    assert.equal(dirty3.expressions.press.has, true, '其它有文件的表情不受影响')
  } finally { await close() }
})

test('role-combo.json：各字段 PATCH/expressions 合并保留 has/默认角色/404/非法值容错/image 替换', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    {
      id: 'role_a', name: 'A', createdAt: 10, format: 'gif', frameId: '', bx: 1, by: 2,
      expressions: { press: { on: true, emojis: ['😀'], has: true } },
    },
    { id: 'role_b', name: 'B', createdAt: 11, frameId: 'kept', bx: 2, by: 3 },
  ])
  fs.writeFileSync(path.join(ROLES_DIR, 'role_a.gif'), Buffer.from('GIF89a-role-a-old-image'))
  fs.writeFileSync(path.join(ROLES_DIR, 'role_a__expr_press.png'), TINY_PNG)
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 1) 一次 PATCH 组合字段：name trim、frameId、bx/by 取整、expressions 合并（含已有 has 保留）、audio
    const p1 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: {
        id: 'role_a',
        patch: {
          audioOn:false, expressionsOn:false, entry:{effect:'snow',soundOn:true,sound:'frag:audio_test',vol:0.65}, collisionBox:{enabled:false}, qBounce: {mode:'custom',level:12.3},
          name: '  新名字  ', frameId: 'bubble-01', bx: 12.6, by: -3.4,
          expressions: { press: { on: true, emojis: ['😀', '✨'] }, cost: { on: false, emojis: ['💸'] } },
          audio: { press: { set: 'click1', vol: 0.8 }, turnCost: { sel: 'ding', vol: 1.5 } },
        },
      },
    })
    assert.equal(p1.status, 200, p1.text)
    assert.equal(p1.json.ok, true, p1.text)
    let a = roleOf(p1.json, 'role_a')
    assert.deepEqual(a.qBounce,{mode:'custom',level:12.3})
    assert.deepEqual(a.entry,{effect:'snow',soundOn:true,sound:'frag:audio_test',vol:0.65})
    assert.equal(a.collisionBox.enabled,false)
    assert.deepEqual(roleOf(p1.json,'role_b').qBounce,{mode:'classic',level:10})
    assert.equal(a.name, '新名字', 'name 应 trim 后保存')
    assert.equal(a.frameId, 'bubble-01', 'frameId 应保存')
    assert.equal(a.bx, 13, 'bx 应四舍五入取整')
    assert.equal(a.by, -3, 'by 应四舍五入取整')
    assert.equal(a.format, 'gif', '未替换 image 时 format 不变')
    assert.deepEqual(a.expressions.press, { on: true, emojis: ['😀', '✨'], has: true }, 'expressions 合并应保留 has')
    assert.deepEqual(a.expressions.cost, { on: false, emojis: ['💸'], has: false }, '新表情 key has 默认 false')
    assert.equal(a.exprUrls.press, '/dsh-whale/role-expr.png?id=role_a&key=press', 'press 保留 has 后应有 exprUrls')
    assert.equal(a.exprUrls.cost, undefined, 'cost 无图不应有 exprUrls')
    assert.deepEqual(a.audio, { press: { set: 'click1', vol: 0.8 }, turnCost: { sel: 'ding', vol: 1.5 } }, 'audio 应保存')
    // 落盘校验：索引里 has 也保留，组合字段确实持久化
    const rawA1 = readJson(ROLES_JSON).roles.find((x) => x.id === 'role_a')
    assert.equal(rawA1.frameId, 'bubble-01')
    assert.equal(rawA1.expressions.press.has, true, '索引中 has 应保留 true')
    assert.equal(rawA1.audio.turnCost.sel, 'ding')

    // 2) 再次 PATCH 只改 press 的 on/emojis：has 仍保留、cost 不丢（合并而非整体替换）
    const p2 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: { id: 'role_a', patch: { expressions: { press: { on: false, emojis: [] } } } },
    })
    assert.equal(p2.status, 200, p2.text)
    a = roleOf(p2.json, 'role_a')
    assert.equal(a.audioOn,false)
    assert.equal(a.expressionsOn,false)
    assert.equal(roleOf(p2.json,'role_b').audioOn,true)
    assert.equal(roleOf(p2.json,'role_b').expressionsOn,true)
    assert.deepEqual(a.qBounce,{mode:'custom',level:12.3})
    assert.deepEqual(a.entry,{effect:'snow',soundOn:true,sound:'frag:audio_test',vol:0.65})
    assert.equal(a.collisionBox.enabled,false)
    assert.deepEqual(a.expressions.press, { on: false, emojis: [], has: true }, 'PATCH 合并后 press.has 仍为 true')
    assert.deepEqual(a.expressions.cost, { on: false, emojis: ['💸'], has: false }, '未提交的 cost 记录应保留')
    assert.equal(a.exprUrls.press, '/dsh-whale/role-expr.png?id=role_a&key=press', 'has=true 时 on=false 仍给 exprUrls')

    for (const effect of ['glitch','ripple','sakura','firefly','maple','stardust','osmanthus','feather']) {
      const saved = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
        body: { id:'role_b', patch:{entry:{effect}} }
      })
      assert.equal(saved.status,200)
      assert.equal(roleOf(saved.json,'role_b').entry.effect,effect)
      const retired = ['glitch','firefly','osmanthus','stardust'].includes(effect)
      const soundId = retired ? 'entry_snow' : 'entry_'+effect
      assert.equal(roleOf(saved.json,'role_b').entry.sound,'frag:'+soundId)
      if (retired) {
        const old = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
          body:{id:'role_b',patch:{entry:{effect,sound:'frag:entry_'+effect}}}
        })
        assert.equal(roleOf(old.json,'role_b').entry.sound,'frag:entry_snow')
      }
      const clip=await rawHttp(web.base,'GET','/dsh-whale/audio-fragment?id=entry_'+effect)
      assert.equal(clip.status,200)
      assert.equal(clip.headers['content-type'],'audio/wav')
      assert.equal(clip.text.slice(0,4),'RIFF')
      if (retired) assert.equal(clip.text,(await rawHttp(web.base,'GET','/dsh-whale/audio-fragment?id=entry_snow')).text)
      assert.equal(readJson(ROLES_JSON).roles.find(r=>r.id==='role_b').entry.effect,effect)
      assert.equal(roleOf(saved.json,'role_a').entry.effect,'snow')
    }

    for (const entry of [{sound:'frag:audio_test',vol:0.4}, {effect:'bubble'}, {effect:'focus'}, {effect:'maple'}]) {
      const change = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
        body: { id:'role_b', patch:{entry} }
      })
      const actual = roleOf(change.json,'role_b').entry
      assert.equal(actual.sound,'frag:audio_test')
      assert.equal(actual.vol,0.4)
      if (entry.effect) assert.equal(actual.effect,entry.effect === 'maple' ? 'maple' : 'jelly')
    }

    // 3) default 角色：允许改名称/框/偏移/表情；image 替换返回 400 且不改图
    const pd = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: { id: 'default', patch: { name: ' 鲸鱼2 ', frameId: 'f2', bx: 5, by: 6, expressions: { press: { on: true, emojis: ['🐳'] } } } },
    })
    assert.equal(pd.status, 200, pd.text)
    const def = roleOf(pd.json, 'default')
    assert.equal(def.name, '鲸鱼2')
    assert.equal(def.frameId, 'f2')
    assert.equal(def.bx, 5)
    assert.equal(def.by, 6)
    assert.deepEqual(def.expressions.press, { on: true, emojis: ['🐳'], has: false })
    const pdImg = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: { id: 'default', patch: { image: dataUrl('image/png', TINY_PNG) } },
    })
    assert.equal(pdImg.status, 400, 'default 角色替换 image 应 400: ' + pdImg.text)
    assert.equal(pdImg.json.ok, false)
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'default.png')), false, 'default 不应写出角色图文件')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'default')), false, 'default 不应创建角色文件夹')
    assert.equal(roleOf(readJson(ROLES_JSON), 'default').name, '鲸鱼2', '被拒请求不应改动其它字段')

    // 4) 404：不存在的角色
    const p404 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_missing', patch: { name: 'x' } } })
    assert.equal(p404.status, 404, p404.text)
    assert.equal(p404.json.ok, false)

    // 5) 非法 image dataURL → 400，不落盘
    for (const badImage of ['data:text/html;base64,AAAA', 'not-a-url', 'data:image/png;base64,@@@']) {
      const pb = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_b', patch: { image: badImage } } })
      assert.equal(pb.status, 400, `非法 image(${badImage.slice(0, 24)}) 应 400`)
      assert.equal(pb.json.ok, false)
    }
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_b', 'image.png')), false, '非法 image 不应落盘（image.png）')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_b', 'image.gif')), false, '非法 image 不应落盘（image.gif）')
    // 方法不允许 / 坏 JSON
    assert.equal((await rawHttp(web.base, 'GET', '/dsh-whale/role-combo.json')).status, 405, 'role-combo 非 POST/PUT 应 405')
    assert.equal((await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: '{oops' })).status, 400, '坏 JSON 应 400')

    // 6) 非法值容错：name 空串不改、超长/非串 frameId 忽略、非数 bx 忽略、by=null 清字段；
    //    expressions 非法 key/非对象项忽略；audio 白名单 + vol clamp，空通道丢弃
    const pt = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: {
        id: 'role_b',
        patch: {
          name: '   ', frameId: 'f'.repeat(65), bx: 'abc', by: null,
          expressions: {
            'bad key': { on: true }, '': { on: true }, cost: 'oops',
            release: { on: 'yes', emojis: 'nope' },
            alert: { on: true, emojis: [' ', '🔔'] },
          },
          audio: { press: { set: 'x', vol: 5 }, question: { sel: 'q', vol: 'loud' }, bogus: { sel: 'z' }, approval: null },
        },
      },
    })
    assert.equal(pt.status, 200, pt.text)
    assert.equal(pt.json.ok, true, pt.text)
    const b = roleOf(pt.json, 'role_b')
    assert.equal(b.name, 'B', '空白 name 不应改名')
    assert.equal(b.frameId, 'kept', '超长 frameId 应忽略')
    assert.equal(b.bx, 2, '非数 bx 应忽略')
    assert.equal(b.by, null, 'by=null 应清除并回落 null')
    assert.equal('by' in readJson(ROLES_JSON).roles.find((x) => x.id === 'role_b'), false, 'by=null 应删除索引字段')
    assert.equal('bad key' in b.expressions, false, '非法 key 应忽略')
    assert.equal('cost' in b.expressions, false, '非对象表情项应忽略')
    assert.deepEqual(b.expressions.release, { on: true, emojis: [], has: false }, '非数组 emojis 回落 []，on 强制布尔')
    assert.deepEqual(b.expressions.alert, { on: true, emojis: ['🔔'], has: false }, 'emoji 白空格应过滤')
    assert.deepEqual(b.audio, { press: { set: 'x', vol: 2 }, question: { sel: 'q' } }, 'audio 白名单/clamp/丢弃无效字段')
    // audio:null 清空
    const pn = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_b', patch: { audio: null } } })
    assert.equal(pn.status, 200, pn.text)
    assert.equal(roleOf(pn.json, 'role_b').audio, null, 'audio=null 应清空')

    // 7) image 替换（v0.25 文件夹布局）：gif 旧图删除、写 <id>/image.png、format 变 png、GET 返回新字节；其它字段保留
    const pi = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_a', patch: { image: dataUrl('image/png', TINY_PNG) } } })
    assert.equal(pi.status, 200, pi.text)
    const ai = roleOf(pi.json, 'role_a')
    assert.equal(ai.format, 'png', 'image 替换后 format=png')
    assert.equal(ai.frameId, 'bubble-01', 'image 替换不应丢 frameId')
    assert.deepEqual(ai.expressions.press, { on: false, emojis: [], has: true }, 'image 替换不应丢表情记录')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_a', 'image.gif')), false, '旧 image.gif 应被删除')
    assert.deepEqual(fs.readFileSync(path.join(ROLES_DIR, 'role_a', 'image.png')), TINY_PNG, '应写出新 image.png 字节')
    const img1 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_a')
    assert.equal(img1.status, 200)
    assert.equal(img1.headers['content-type'], 'image/png')
    assert.deepEqual(img1.bytes, TINY_PNG, 'role-image 应返回替换后的字节')
    // 再次替换为 jpeg dataURL：也统一存为 image.png、GET 固定 image/png
    const pi2 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_a', patch: { image: dataUrl('image/jpeg', TINY_JPG) } } })
    assert.equal(pi2.status, 200, pi2.text)
    assert.equal(roleOf(pi2.json, 'role_a').format, 'png')
    assert.deepEqual(fs.readFileSync(path.join(ROLES_DIR, 'role_a', 'image.png')), TINY_JPG, 'jpeg 字节应写入 role_a/image.png')
    const img2 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_a')
    assert.equal(img2.status, 200)
    assert.equal(img2.headers['content-type'], 'image/png')
    assert.deepEqual(img2.bytes, TINY_JPG, 'role-image 应返回第二次替换的字节')
  } finally { await close() }
})

test('role-expression.json / role-expr.png：上传→payload→GET 字节与类型→remove→404；role-delete 清表情文件', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: 'role_x', name: 'X', createdAt: 10, format: 'gif' },
    { id: 'role_y', name: 'Y', createdAt: 11 },
    { id: 'role_x2', name: 'X2', createdAt: 12 },
  ])
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x.gif'), Buffer.from('GIF89a-role-x'))
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 1) 上传 PNG 表情 → payload has=true / exprUrls 正确 / 文件落盘字节一致
    const up = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_x', key: 'press', image: dataUrl('image/png', TINY_PNG) },
    })
    assert.equal(up.status, 200, up.text)
    assert.equal(up.json.ok, true, up.text)
    const x1 = roleOf(up.json, 'role_x')
    assert.deepEqual(x1.expressions.press, { on: false, emojis: [], has: true }, '上传后 press.has=true')
    assert.equal(x1.exprUrls.press, '/dsh-whale/role-expr.png?id=role_x&key=press', 'payload 应含 exprUrls.press')
    const exprFile = path.join(ROLES_DIR, 'role_x', 'expr', 'press.png')
    assert.deepEqual(fs.readFileSync(exprFile), TINY_PNG, '表情文件字节应与上传一致')
    // GET 二进制：状态 200、Content-Type image/png、no-store、逐字节相同（含非 UTF-8 字节）
    const g1 = await rawBytes(web.base, x1.exprUrls.press)
    assert.equal(g1.status, 200, g1.text)
    assert.equal(g1.headers['content-type'], 'image/png', '表情 GET Content-Type 应固定 image/png')
    assert.equal(g1.headers['cache-control'], 'no-store')
    assert.deepEqual(g1.bytes, TINY_PNG, 'GET 字节应与上传完全一致')

    // 2) 先 PATCH 配置 cost 的 on/emojis，再上传 jpeg：on/emojis 保留、has=true；jpeg 字节仍按 .png 文件存、GET 返回 image/png
    const pc = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: { id: 'role_x', patch: { expressions: { cost: { on: true, emojis: ['💰'] } } } },
    })
    assert.equal(pc.status, 200, pc.text)
    const upJ = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_x', key: 'cost', image: dataUrl('image/jpeg', TINY_JPG) },
    })
    assert.equal(upJ.status, 200, upJ.text)
    const x2 = roleOf(upJ.json, 'role_x')
    assert.deepEqual(x2.expressions.cost, { on: true, emojis: ['💰'], has: true }, '上传表情应保留已有 on/emojis')
    assert.equal(x2.exprUrls.cost, '/dsh-whale/role-expr.png?id=role_x&key=cost')
    assert.deepEqual(fs.readFileSync(path.join(ROLES_DIR, 'role_x', 'expr', 'cost.png')), TINY_JPG, 'jpeg 字节应存为 <id>/expr/<key>.png')
    const gJ = await rawBytes(web.base, x2.exprUrls.cost)
    assert.equal(gJ.status, 200)
    assert.equal(gJ.headers['content-type'], 'image/png', '非 png 上传也按 image/png 返回')
    assert.deepEqual(gJ.bytes, TINY_JPG, 'GET 字节应与 jpeg 上传一致')

    // 两帧 GIF，保存角色设置再读取，动图标记和原始字节都应保留。
    const frame=Buffer.from('21f904000a0000002c0000000001000100000202440100','hex')
    const gif=Buffer.concat([Buffer.from('47494638396101000100800000000000ffffff','hex'),frame,frame,Buffer.from([59])])
    const upAnim=await rawHttp(web.base,'POST','/dsh-whale/role-expression.json',{
      body:{id:'role_x',key:'typing',image:dataUrl('image/gif',gif)}
    })
    assert.equal(upAnim.status,200)
    const saved=await rawHttp(web.base,'POST','/dsh-whale/role-combo.json',{
      body:{id:'role_x',patch:{expressions:{typing:{on:true}}}}
    })
    const animUrl=roleOf(saved.json,'role_x').exprUrls.typing
    assert.match(animUrl,/animated=1/)
    const animResult=await rawBytes(web.base,animUrl)
    assert.equal(animResult.headers['content-type'],'image/gif')
    assert.deepEqual(animResult.bytes,gif)
    for(const name of ['money1','rice','sdqsz','petpet']){
      const image=await rawBytes(web.base,'/dsh-whale/bubble-img.png?id=bimg_'+name)
      assert.equal(image.headers['content-type'],'image/gif')
      assert.deepEqual(image.bytes,fs.readFileSync(path.join(REPO_ROOT,'assets','bubble-'+name+'.gif')))
    }
    const gallery=await rawHttp(web.base,'POST','/dsh-whale/bubble-img-upload.json',{
      body:{action:'upload',name:'表情',data:dataUrl('image/gif',gif)}
    })
    assert.ok(gallery.json.images.some(im=>im.id===gallery.json.uploadedId))
    assert.deepEqual((await rawBytes(web.base,'/dsh-whale/bubble-img.png?id='+gallery.json.uploadedId)).bytes,gif)

    // 3) 非法入参：坏 key / 未知角色 / 非法 image / 方法不允许
    const badKey = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_x', key: 'Bad Key!', image: dataUrl('image/png', TINY_PNG) },
    })
    assert.equal(badKey.status, 400, '非法 key 应 400: ' + badKey.text)
    const travKey = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_x', key: '../role_x', image: dataUrl('image/png', TINY_PNG) },
    })
    assert.equal(travKey.status, 400, '路径穿越 key 应 400')
    const noRole = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_missing', key: 'press', image: dataUrl('image/png', TINY_PNG) },
    })
    assert.equal(noRole.status, 404, '未知角色应 404')
    const badImg = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_x', key: 'alert', image: 'data:text/plain;base64,AAAA' },
    })
    assert.equal(badImg.status, 400, '非法 image 应 400')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x', 'expr', 'alert.png')), false, '非法 image 不应落盘')
    assert.equal((await rawHttp(web.base, 'GET', '/dsh-whale/role-expression.json')).status, 405, 'role-expression 非 POST/PUT 应 405')
    // GET 表情：未知 key / 路径穿越 id、key → 404
    for (const p of [
      '/dsh-whale/role-expr.png?id=role_x&key=nope',
      '/dsh-whale/role-expr.png?id=..%2F..%2Froles&key=press',
      '/dsh-whale/role-expr.png?id=role_x&key=..%2F..%2Fx',
      '/dsh-whale/role-expr.png',
    ]) {
      const gb = await rawBytes(web.base, p)
      assert.equal(gb.status, 404, `应 404: ${p}`)
      assert.equal(gb.text, 'expression unavailable')
    }

    // 4) remove：has=false、exprUrls 消失、文件删除、GET 404；重复 remove / 不存在的 key 幂等
    const rm = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_x', key: 'press', remove: true } })
    assert.equal(rm.status, 200, rm.text)
    assert.equal(rm.json.ok, true)
    const x3 = roleOf(rm.json, 'role_x')
    assert.deepEqual(x3.expressions.press, { on: false, emojis: [], has: false }, 'remove 后 has=false 且记录保留')
    assert.equal(x3.exprUrls.press, undefined, 'remove 后 exprUrls.press 消失')
    assert.equal(fs.existsSync(exprFile), false, 'remove 后表情文件应删除')
    const gRm = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_x&key=press')
    assert.equal(gRm.status, 404, 'remove 后 GET 应 404')
    assert.equal(gRm.text, 'expression unavailable')
    const rm2 = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_x', key: 'press', remove: true } })
    assert.equal(rm2.status, 200, '重复 remove 应幂等 200: ' + rm2.text)
    const rmIdle = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_x', key: 'idle', remove: true } })
    assert.equal(rmIdle.status, 200, '删除不存在的 key 应幂等 200: ' + rmIdle.text)
    const x4 = roleOf(rmIdle.json, 'role_x')
    assert.equal('idle' in x4.expressions, false, 'remove 不存在的 key 不应凭空新建记录')
    assert.deepEqual(x4.expressions.cost, { on: true, emojis: ['💰'], has: true }, 'remove press 不应影响 cost')

    // 5) role-delete（v0.25）：递归删整个 <id>/ 文件夹 + 清旧平铺残余，且不误删其它角色文件夹
    const upX = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_x', key: 'alert', image: dataUrl('image/png', TINY_PNG) } })
    assert.equal(upX.status, 200, upX.text)
    const upY = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_y', key: 'alert', image: dataUrl('image/png', TINY_PNG) } })
    assert.equal(upY.status, 200, upY.text)
    const upX2 = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_x2', key: 'alert', image: dataUrl('image/png', TINY_PNG) } })
    assert.equal(upX2.status, 200, upX2.text)
    // 文件夹内索引未记录的散表情 + 旧平铺残余各一份：role-delete 两种都要清
    fs.writeFileSync(path.join(ROLES_DIR, 'role_x', 'expr', 'orphan.png'), TINY_PNG)
    fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_orphan.png'), TINY_PNG)
    const del = await rawHttp(web.base, 'POST', '/dsh-whale/role-delete.json', { body: { id: 'role_x' } })
    assert.equal(del.status, 200, del.text)
    assert.equal(roleOf(del.json, 'role_x'), undefined, 'role-delete 应移除 role_x')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x')), false, 'role-delete 应递归删除整个 role_x 文件夹')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x__expr_orphan.png')), false, 'role-delete 应清理旧平铺 <id>__expr_*.png 残余')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_y')), true, '不应误删 role_y 文件夹')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_y', 'expr', 'alert.png')), true, '不应误删 role_y 的表情文件')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x2', 'expr', 'alert.png')), true, '不应因前缀相近误删 role_x2 的表情文件')
    assert.equal(roleOf(del.json, 'role_y').exprUrls.alert, '/dsh-whale/role-expr.png?id=role_y&key=alert', 'role_y 表情仍可用')
    assert.equal(roleOf(del.json, 'role_x2').exprUrls.alert, '/dsh-whale/role-expr.png?id=role_x2&key=alert', 'role_x2 表情仍可用')
    assert.equal((await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_x&key=alert')).status, 404, 'role-delete 后角色表情 GET 应 404')
    assert.equal((await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_y&key=alert')).status, 200, 'role_y 表情 GET 仍为 200')
  } finally { await close() }
})

test('v0.24b 加固：combo 脏 id 不越界写图 / role-expr 非法 key 404 / role-delete 撞名 id 不误删', async () => {
  const EVIL1 = '../evil'
  const EVIL2 = 'role/../../evil2'
  const COLLIDE1 = 'role_x__expr_foo'
  const COLLIDE2 = 'role_x__expr_bar'
  const LONG_KEY = 'a'.repeat(25)
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: EVIL1, name: '脏索引1', createdAt: 1 },
    { id: EVIL2, name: '脏索引2', createdAt: 2 },
    { id: 'role_x', name: 'X', createdAt: 10, format: 'gif' },
    { id: COLLIDE1, name: '撞名角色', createdAt: 11, expressions: { alert: { on: false, emojis: [], has: true } } },
    { id: COLLIDE2, name: '撞名角色2', createdAt: 12 },
  ])
  // 旧平铺布局（v0.25 首次读取时自动迁移）：撞名角色的角色图恰好叫 role_x__expr_foo.png / role_x__expr_bar.png（与 role_x 的表情文件同形）
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x.gif'), Buffer.from('GIF89a-role-x'))
  fs.writeFileSync(path.join(ROLES_DIR, COLLIDE1 + '.png'), TINY_JPG)
  fs.writeFileSync(path.join(ROLES_DIR, COLLIDE2 + '.png'), TINY_PNG)
  // 撞名角色自己的表情文件 role_x__expr_foo__expr_alert.png
  fs.writeFileSync(path.join(ROLES_DIR, COLLIDE1 + '__expr_alert.png'), TINY_JPG)
  // role_x 的散文件 orphan，以及非法 key 命名的文件（用来证明 GET/清理是按 key 正则判断，不是按文件存在性）
  // 注：不在根目录写合法 press 平铺文件 —— Windows 大小写不敏感，role_x__expr_press.png 与 role_x__expr_Press.png 会变成同一个文件；
  //     合法 press 改在步骤 2 通过 role-expression.json 上传到 role_x/expr/press.png
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_orphan.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_Press.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_BadKey.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_press_2.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_press-1.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_9press.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_x__expr_' + LONG_KEY + '.png'), TINY_PNG)
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 1) combo image 写图路径白名单：脏索引 id 不得把文件写出 whale-roles 目录
    for (const evilId of [EVIL1, EVIL2]) {
      const r = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
        body: { id: evilId, patch: { name: 'hacked', image: dataUrl('image/png', TINY_PNG) } },
      })
      assert.equal(r.status, 400, `脏索引 id ${evilId} 写图应 400: ${r.text}`)
      assert.equal(r.json.ok, false)
    }
    assert.equal(fs.existsSync(path.join(HOME, 'evil.png')), false, '不得越界写出 HOME/evil.png')
    assert.equal(fs.existsSync(path.join(HOME, 'evil2.png')), false, '不得越界写出 HOME/evil2.png')
    assert.equal(fs.existsSync(path.join(HOME, 'evil')), false, '不得创建越界目录')
    const idxAfter = readJson(ROLES_JSON).roles
    assert.equal(idxAfter.find((x) => x.id === EVIL1).name, '脏索引1', '被拒请求不得改脏索引角色')
    assert.equal(idxAfter.find((x) => x.id === EVIL2).name, '脏索引2', '被拒请求不得改脏索引角色')
    assert.equal(idxAfter.find((x) => x.id === EVIL2).format, undefined, '被拒请求不得改 format')
    const roleList = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    assert.deepEqual(roleOf(roleList.json, EVIL1).exprUrls, {}, '脏 id 不应给出可用 exprUrls')
    assert.deepEqual(roleOf(roleList.json, EVIL2).exprUrls, {}, '脏 id 不应给出可用 exprUrls')

    // 2) role-expr.png key 必须匹配表情 key 正则：文件存在但 key 不合法的请求一律 404
    const upPress = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_x', key: 'press', image: dataUrl('image/png', TINY_PNG) },
    })
    assert.equal(upPress.status, 200, '合法 key press 上传应 200: ' + upPress.text)
    const okPress = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_x&key=press')
    assert.equal(okPress.status, 200, '合法 key press（文件在）应 200')
    assert.deepEqual(okPress.bytes, TINY_PNG)
    for (const badKey of ['Press', 'press_2', 'press-1', '9press', LONG_KEY]) {
      assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x__expr_' + badKey + '.png')), true, `测试前置：${badKey} 对应的文件应存在`)
      const gb = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_x&key=' + badKey)
      assert.equal(gb.status, 404, `非法 key ${badKey} 即使文件存在也应 404: ${gb.text}`)
    }
    assert.equal((await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_x&key=')).status, 404, '空 key 应 404')

    // 3) role-delete 撞名 id：只清 role_x 文件夹/旧残余，不误删 role_x__expr_foo / role_x__expr_bar 的角色文件夹（图与表情）
    const del = await rawHttp(web.base, 'POST', '/dsh-whale/role-delete.json', { body: { id: 'role_x' } })
    assert.equal(del.status, 200, del.text)
    assert.equal(roleOf(del.json, 'role_x'), undefined, 'role_x 应被移除')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x')), false, 'role_x 整个角色文件夹应删除')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x.gif')), false, 'role_x 旧平铺角色图不应残留')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x', 'expr', 'press.png')), false, 'role_x 文件夹内 press 应随目录删除')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x__expr_BadKey.png')), true, '非法 key 命名的文件不属散文件清理范围')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x__expr_press_2.png')), true, '非法 key 命名的文件不属散文件清理范围')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x__expr_press-1.png')), true, '非法 key 命名的文件不属散文件清理范围')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x__expr_9press.png')), true, '数字开头的非法 key 文件不属散文件清理范围')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_x__expr_' + LONG_KEY + '.png')), true, '超长 key 命名的文件不属散文件清理范围')
    // 撞名角色完好（迁移后图片/表情都在各自角色文件夹内）
    assert.equal(fs.existsSync(path.join(ROLES_DIR, COLLIDE1, 'image.png')), true, '不得误删撞名角色 role_x__expr_foo 的角色图')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, COLLIDE2, 'image.png')), true, '不得误删撞名角色 role_x__expr_bar 的角色图')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, COLLIDE1, 'expr', 'alert.png')), true, '不得误删撞名角色的表情文件')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, COLLIDE1 + '.png')), false, '撞名角色旧平铺角色图应已迁入文件夹')
    const c1 = roleOf(del.json, COLLIDE1)
    assert.ok(c1, '撞名角色 role_x__expr_foo 应仍在列表')
    assert.equal(c1.name, '撞名角色')
    assert.equal(c1.exprUrls.alert, '/dsh-whale/role-expr.png?id=' + encodeURIComponent(COLLIDE1) + '&key=alert', '撞名角色表情仍可用')
    assert.equal((await rawBytes(web.base, c1.exprUrls.alert)).status, 200, '撞名角色表情 GET 应 200')
    const c1img = await rawBytes(web.base, '/dsh-whale/role-image.png?id=' + encodeURIComponent(COLLIDE1))
    assert.equal(c1img.status, 200, '撞名角色角色图 GET 应 200')
    assert.deepEqual(c1img.bytes, TINY_JPG, '撞名角色角色图字节应保持')
    assert.ok(roleOf(del.json, COLLIDE2), '撞名角色 role_x__expr_bar 应仍在列表')
    assert.equal((await rawBytes(web.base, '/dsh-whale/role-image.png?id=' + encodeURIComponent(COLLIDE2))).status, 200)

    // 4) 删除撞名角色本身：其角色文件夹（image.png 与 expr/alert.png）应清掉，role_x__expr_bar 不受影响
    const del2 = await rawHttp(web.base, 'POST', '/dsh-whale/role-delete.json', { body: { id: COLLIDE1 } })
    assert.equal(del2.status, 200, del2.text)
    assert.equal(roleOf(del2.json, COLLIDE1), undefined, '撞名角色应可被删除')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, COLLIDE1)), false, '撞名角色整个文件夹应删除')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, COLLIDE2, 'image.png')), true, 'role_x__expr_bar 不应受影响')
    assert.equal((await rawBytes(web.base, '/dsh-whale/role-image.png?id=' + encodeURIComponent(COLLIDE2))).status, 200)
  } finally { await close() }
})

// ===== v0.24c（评审 P2-9）：图片 dataURL 魔数校验 —— 拒绝伪装成图片的任意字节；GIF/WebP 魔数放行 =====
test('v0.24c 图片魔数：roles.json / role-combo / role-expression 拒绝非图片字节；GIF/WebP 魔数正常放行', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: 'role_img', name: '有图角色', createdAt: 1, format: 'png' },
  ])
  fs.writeFileSync(path.join(ROLES_DIR, 'role_img.png'), TINY_PNG)
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const NOT_IMAGE = Buffer.from('this-is-not-an-image-just-plain-text-bytes')
    assert.ok(NOT_IMAGE.length >= 12, '测试前置：假图片字节足够长（过长度检查）')

    // 1) role-combo 换图：MIME 正则合法（image/png + base64）但无图片魔数 → 400 invalid image data，不落盘、不改索引
    const badCombo = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: { id: 'role_img', patch: { image: dataUrl('image/png', NOT_IMAGE) } },
    })
    assert.equal(badCombo.status, 400, 'role-combo 非图片魔数应 400: ' + badCombo.text)
    assert.equal(badCombo.json.ok, false)
    assert.equal(badCombo.json.error, 'invalid image data', '错误码 invalid image data')
    assert.deepEqual(fs.readFileSync(path.join(ROLES_DIR, 'role_img', 'image.png')), TINY_PNG, '已存在的角色图（迁移到文件夹后）不应被假图片覆盖/删除')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_img.png')), false, '旧平铺角色图应已迁入文件夹')

    // 2) role-expression 上传：假图片字节 → 400，不落盘、索引 has 不置 true
    const badExpr = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_img', key: 'alert', image: dataUrl('image/png', NOT_IMAGE) },
    })
    assert.equal(badExpr.status, 400, 'role-expression 非图片魔数应 400: ' + badExpr.text)
    assert.equal(badExpr.json.error, 'invalid image data')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_img', 'expr', 'alert.png')), false, '假图片不应落盘')
    const afterBadExpr = roleOf((await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json, 'role_img')
    assert.equal(afterBadExpr.exprUrls.alert, undefined, '未落盘的表情不应出现在 exprUrls')

    // 3) roles.json 新建角色：假图片字节 → 400，不建角色、不写图
    const badCreate = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', {
      body: { name: '假图角色', image: dataUrl('image/png', NOT_IMAGE) },
    })
    assert.equal(badCreate.status, 400, 'roles.json 非图片魔数应 400: ' + badCreate.text)
    assert.equal(badCreate.json.error, 'invalid image data')
    const listAfterBad = roleOf((await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json, 'default')
    assert.ok(listAfterBad, '默认角色仍在')
    const allRoles = (await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json.roles
    assert.equal(allRoles.some((r) => r.name === '假图角色'), false, '假图不应创建出角色记录')

    // 4) WebP 魔数（RIFF....WEBP）在 role-expression 放行（不因魔数校验误伤合法格式）
    const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from('VP8 ', Buffer.from([0x00, 0x00, 0x00, 0x00]))])
    const upWebp = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', {
      body: { id: 'role_img', key: 'press', image: dataUrl('image/webp', WEBP) },
    })
    assert.equal(upWebp.status, 200, 'WebP 魔数应放行: ' + upWebp.text)
    assert.equal(roleOf(upWebp.json, 'role_img').exprUrls.press, '/dsh-whale/role-expr.png?id=role_img&key=press')
    const gWebp = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_img&key=press')
    assert.equal(gWebp.status, 200)
    assert.deepEqual(gWebp.bytes, WEBP, 'GET 字节应与上传一致')

    // 5) GIF 魔数在 roles.json 新建角色放行（旧动图角色导入路径不受影响）
    const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x3b])])
    const okGif = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', {
      body: { name: '动图角色', image: dataUrl('image/gif', GIF), format: 'gif' },
    })
    assert.equal(okGif.status, 200, 'GIF 魔数应放行: ' + okGif.text)
    const createdGif = okGif.json.roles.find((r) => r.name === '动图角色')
    assert.ok(createdGif, '应创建出 GIF 角色')
    assert.equal(createdGif.format, 'gif', 'format 保持 gif')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, createdGif.id, 'image.gif')), true, 'GIF 文件应落盘到 <id>/image.gif')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, createdGif.id + '.gif')), false, '不应再写旧平铺 GIF 文件')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, createdGif.id, 'role.json')), true, '新建 GIF 角色应同时写 role.json')
    assert.equal(readJson(path.join(ROLES_DIR, createdGif.id, 'role.json')).format, 'gif', 'role.json 里 format=gif')
    // 清理新建的 GIF 角色，避免影响其它用例
    await rawHttp(web.base, 'POST', '/dsh-whale/role-delete.json', { body: { id: createdGif.id } })
  } finally { await close() }
})

// ===== v0.25：角色按文件夹存储（每角色一目录）/ GIF 主图 / roles-folder / expressionLayer / emojis 上限 10 / 音效新通道 =====
function roleDir(id) { return path.join(ROLES_DIR, id) }
function roleImageFile(id, ext = 'png') { return path.join(ROLES_DIR, id, 'image.' + ext) }
function roleExprFile(id, key) { return path.join(ROLES_DIR, id, 'expr', key + '.png') }
const GIF_MAIN = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x3b])])

test('v0.25 迁移：旧平铺布局首次读取自动迁入 <id>/ 文件夹（role.json/image/expr/audio/bubble），幂等且不误搬撞名角色', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    {
      id: 'role_m1', name: '迁移GIF', createdAt: 10, format: 'gif', frameId: 'f_m1', bx: 12, by: -8,
      expressions: { press: { on: true, emojis: ['😀', '🎉'], has: true } },
      audio: { press: { set: 'duck', vol: 0.6 }, periodSwitch: { sel: 'frag:period_a', vol: 1.1 } },
      expressionLayer: 'front', unknownField: 'keep-m1',
    },
    { id: 'role_m2', name: '迁移PNG', createdAt: 11 },
    { id: 'role_m1__expr_foo', name: '撞名角色', createdAt: 12, format: 'png', expressions: { alert: { on: true, emojis: [], has: true } } },
  ])
  // 旧平铺：主图 + 合法表情文件（含索引未记录的 idle 散文件）+ 撞名角色自己的角色图/表情 + 非法 key 文件（应留在原地）
  fs.writeFileSync(path.join(ROLES_DIR, 'role_m1.gif'), GIF_MAIN)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_m1__expr_press.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_m1__expr_idle.png'), TINY_JPG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_m2.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_m1__expr_foo.png'), TINY_JPG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_m1__expr_foo__expr_alert.png'), TINY_PNG)
  fs.writeFileSync(path.join(ROLES_DIR, 'role_m1__expr_BadKey.png'), TINY_PNG)
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const r1 = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    assert.equal(r1.status, 200, r1.text)
    const m1 = roleOf(r1.json, 'role_m1')
    assert.ok(m1, '迁移后 role_m1 仍在列表')
    assert.equal(m1.name, '迁移GIF')
    assert.equal(m1.format, 'gif')
    assert.equal(m1.expressionLayer, 'front', 'expressionLayer 随角色保存')
    assert.equal(m1.bx, 12)
    assert.equal(m1.by, -8)
    assert.deepEqual(m1.expressions.press, { on: true, emojis: ['😀', '🎉'], has: true }, '表情按下标保留')
    assert.equal(m1.exprUrls.press, '/dsh-whale/role-expr.png?id=role_m1&key=press')
    // 文件夹结构：role.json / image.gif / expr/<key>.png / audio.json / bubble.json
    assert.ok(fs.existsSync(path.join(roleDir('role_m1'), 'role.json')), '应生成 role_m1/role.json')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_m1', 'gif')), GIF_MAIN, 'role_m1.gif 应迁为 role_m1/image.gif')
    assert.equal(fs.existsSync(roleImageFile('role_m1', 'png')), false, '不应多写 image.png')
    assert.deepEqual(fs.readFileSync(roleExprFile('role_m1', 'press')), TINY_PNG, 'press 表情应迁入 role_m1/expr/press.png')
    assert.deepEqual(fs.readFileSync(roleExprFile('role_m1', 'idle')), TINY_JPG, '索引未记录的合法散文件 idle 也应迁入 expr/')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_m1.gif')), false, '旧平铺主图应已移走')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_m1__expr_press.png')), false, '旧平铺表情应已移走')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_m1__expr_idle.png')), false, '旧平铺散表情应已移走')
    assert.equal(fs.existsSync(path.join(roleDir('role_m1'), 'expr', 'foo.png')), false, '不得把撞名角色的角色图当成 role_m1 的 foo 表情')
    const roleJson = readJson(path.join(roleDir('role_m1'), 'role.json'))
    assert.equal(roleJson.id, 'role_m1')
    assert.equal(roleJson.name, '迁移GIF')
    assert.equal(roleJson.format, 'gif')
    assert.equal(roleJson.frameId, 'f_m1')
    assert.equal(roleJson.bx, 12)
    assert.equal(roleJson.by, -8)
    assert.equal(roleJson.expressionLayer, 'front')
    assert.equal(roleJson.unknownField, 'keep-m1', 'role.json 应保留未知字段')
    assert.equal('exprUrls' in roleJson, false, 'role.json 不应写 exprUrls 派生字段')
    assert.deepEqual(roleJson.audio, { press: { set: 'duck', vol: 0.6 }, periodSwitch: { sel: 'frag:period_a', vol: 1.1 } }, 'role.json 保存 audio（含 periodSwitch）')
    assert.deepEqual(readJson(path.join(roleDir('role_m1'), 'audio.json')), { audio: { press: { set: 'duck', vol: 0.6 }, periodSwitch: { sel: 'frag:period_a', vol: 1.1 } } }, 'audio.json 快照')
    const bubbleJson = readJson(path.join(roleDir('role_m1'), 'bubble.json'))
    assert.equal(bubbleJson.frameId, 'f_m1')
    assert.equal(bubbleJson.resolvedFrameId, 'f_m1')
    assert.equal(bubbleJson.bx, 12)
    assert.equal(bubbleJson.by, -8)
    assert.equal(bubbleJson.frame, null, '找不到对应框对象时 frame=null')
    // role_m2：只有旧平铺图，也应建文件夹并写 role.json/audio.json/bubble.json
    assert.ok(fs.existsSync(path.join(roleDir('role_m2'), 'role.json')))
    assert.deepEqual(fs.readFileSync(roleImageFile('role_m2', 'png')), TINY_PNG)
    assert.ok(fs.existsSync(path.join(roleDir('role_m2'), 'audio.json')))
    assert.ok(fs.existsSync(path.join(roleDir('role_m2'), 'bubble.json')))
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_m2.png')), false, '旧平铺 PNG 应已移走')
    // 撞名角色：自己的角色图与表情迁入自己的文件夹，没有被当成 role_m1 的表情
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_m1__expr_foo.png')), false, '撞名角色旧平铺图应迁走')
    assert.deepEqual(fs.readFileSync(path.join(roleDir('role_m1__expr_foo'), 'image.png')), TINY_JPG, '撞名角色图应迁到自己的文件夹')
    assert.deepEqual(fs.readFileSync(path.join(roleDir('role_m1__expr_foo'), 'expr', 'alert.png')), TINY_PNG, '撞名角色表情应迁到自己的文件夹')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'role_m1__expr_BadKey.png')), true, '非法 key 文件不属迁移范围')
    // 读取可读性：role-image / role-expr（文件夹读取）
    const img = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_m1')
    assert.equal(img.status, 200)
    assert.equal(img.headers['content-type'], 'image/gif', 'GIF 主图 MIME 应为 image/gif')
    assert.equal(img.headers['cache-control'], 'no-store')
    assert.deepEqual(img.bytes, GIF_MAIN)
    const expr = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_m1&key=press')
    assert.equal(expr.status, 200)
    assert.equal(expr.headers['content-type'], 'image/png')
    assert.deepEqual(expr.bytes, TINY_PNG)
    const collideImg = await rawBytes(web.base, '/dsh-whale/role-image.png?id=' + encodeURIComponent('role_m1__expr_foo'))
    assert.equal(collideImg.status, 200)
    assert.deepEqual(collideImg.bytes, TINY_JPG)
    // 顶层 roles.json 仍是可读完整清单
    const top = readJson(ROLES_JSON)
    assert.ok(Array.isArray(top.roles))
    const topM1 = top.roles.find((x) => x.id === 'role_m1')
    assert.ok(topM1, '顶层 roles.json 兼容清单仍含 role_m1')
    assert.equal(topM1.name, '迁移GIF')
    assert.equal(topM1.unknownField, 'keep-m1', '顶层索引也应保留未知字段')
    // 幂等：再次 GET 不重复、内容与 mtime 不变（不重复写盘）
    const roleJsonPath = path.join(roleDir('role_m1'), 'role.json')
    const beforeRoleJson = fs.readFileSync(roleJsonPath, 'utf8')
    const beforeMtime = fs.statSync(roleJsonPath).mtimeMs
    const beforeTop = fs.readFileSync(ROLES_JSON, 'utf8')
    const r2 = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    assert.equal(r2.status, 200)
    assert.equal(r2.json.roles.filter((x) => x.id === 'role_m1').length, 1, '再次 GET 不应重复角色')
    assert.equal(fs.readFileSync(roleJsonPath, 'utf8'), beforeRoleJson, '再次 GET role.json 内容不变')
    assert.equal(fs.statSync(roleJsonPath).mtimeMs, beforeMtime, '再次 GET 不应重写 role.json')
    assert.equal(fs.readFileSync(ROLES_JSON, 'utf8'), beforeTop, '再次 GET 不应重写顶层 roles.json')
    // 旧平铺回退读：迁移后新放到根目录的旧平铺文件，image / expr 仍可读（未迁移旧布局兼容）
    fs.writeFileSync(path.join(ROLES_DIR, 'role_m1__expr_cost.png'), TINY_PNG)
    const legacyExpr = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=role_m1&key=cost')
    assert.equal(legacyExpr.status, 200, '旧平铺表情应回退可读')
    assert.deepEqual(legacyExpr.bytes, TINY_PNG)
    fs.writeFileSync(path.join(ROLES_DIR, 'role_flat_only.png'), TINY_JPG)
    const flatImg = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_flat_only')
    assert.equal(flatImg.status, 200, '未入库旧平铺角色图也应回退可读')
    assert.deepEqual(flatImg.bytes, TINY_JPG)
    // has 双向校正兼容旧平铺：给 role_m1 加 cost 表情记录时，根目录旧平铺文件使 has=true
    const pc = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_m1', patch: { expressions: { cost: { on: true, emojis: [] } } } } })
    assert.equal(pc.status, 200, pc.text)
    assert.equal(roleOf(pc.json, 'role_m1').expressions.cost.has, true, '旧平铺表情文件回退使 has=true')
    assert.equal(roleOf(pc.json, 'role_m1').exprUrls.cost, '/dsh-whale/role-expr.png?id=role_m1&key=cost')
  } finally { await close() }
})

test('v0.25 文件夹导入：手工放入 <id>/{role.json,image.png,expr/press.png} → 刷新自动入库、文件夹字段优先、id 强制目录名、再刷新不重复', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: 'role_imp2', name: '索引旧名', createdAt: 20 },
  ])
  // 新角色：不在顶层 roles.json 中；role.json 里故意写错 id，应被强制为目录名
  fs.mkdirSync(path.join(roleDir('role_imp'), 'expr'), { recursive: true })
  writeJson(path.join(roleDir('role_imp'), 'role.json'), {
    id: 'wrong_id', name: '导入角色', format: 'png', createdAt: 123, frameId: 'f_imp', bx: 10, by: 20,
    expressions: { press: { on: true, emojis: ['✨', '✨', '🌟'], has: true } },
    audio: { press: { set: 'duck', vol: 0.5 }, periodAdvance: { sel: 'frag:period_a', vol: 0.9 } },
    expressionLayer: 'back', unknownField: 'keep-import',
  })
  fs.writeFileSync(path.join(roleDir('role_imp'), 'image.png'), TINY_PNG)
  fs.writeFileSync(roleExprFile('role_imp', 'press'), TINY_JPG)
  // role_imp2：索引里已有同 id，文件夹 role.json 字段优先（name 用文件夹的）
  fs.mkdirSync(roleDir('role_imp2'), { recursive: true })
  writeJson(path.join(roleDir('role_imp2'), 'role.json'), { id: 'whatever', name: '文件夹名', format: 'png', createdAt: 21, expressions: { cost: { on: false, emojis: [], has: false } } })
  fs.writeFileSync(path.join(roleDir('role_imp2'), 'image.png'), TINY_PNG)
  // 干扰项：无 role.json 目录 / 非法目录名 / default 文件夹（都不应进列表或被当角色迁移）
  fs.mkdirSync(path.join(ROLES_DIR, 'not-a-role'), { recursive: true })
  fs.writeFileSync(path.join(ROLES_DIR, 'not-a-role', 'image.png'), TINY_PNG)
  fs.mkdirSync(path.join(ROLES_DIR, 'bad name'), { recursive: true })
  writeJson(path.join(ROLES_DIR, 'bad name', 'role.json'), { id: 'bad name', name: '非法目录', format: 'png', createdAt: 99 })
  fs.mkdirSync(path.join(ROLES_DIR, 'default'), { recursive: true })
  writeJson(path.join(ROLES_DIR, 'default', 'role.json'), { id: 'default', name: '伪默认', format: 'png', createdAt: 99 })
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const r1 = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    assert.equal(r1.status, 200, r1.text)
    const imp = roleOf(r1.json, 'role_imp')
    assert.ok(imp, '文件夹角色应被自动导入')
    assert.equal(roleOf(r1.json, 'wrong_id'), undefined, 'id 强制用目录名，不能出现 role.json 里写的 wrong_id')
    assert.equal(imp.id, 'role_imp')
    assert.equal(imp.name, '导入角色')
    assert.equal(imp.expressionLayer, 'back', '文件夹 role.json 的 expressionLayer 生效')
    assert.equal(imp.frameId, 'f_imp')
    assert.equal(imp.bx, 10)
    assert.equal(imp.by, 20)
    assert.deepEqual(imp.expressions.press, { on: true, emojis: ['✨', '🌟'], has: true }, 'emojis 去重保持顺序；has 按文件存在')
    assert.deepEqual(imp.exprUrls, { press: '/dsh-whale/role-expr.png?id=role_imp&key=press' })
    assert.deepEqual(imp.audio, { press: { set: 'duck', vol: 0.5 }, periodAdvance: { sel: 'frag:period_a', vol: 0.9 } }, 'periodAdvance 新通道保留')
    assert.equal(r1.json.roles.filter((x) => x.id === 'role_imp').length, 1, '导入后只出现一次')
    assert.equal(r1.json.roles.some((x) => x.name === '非法目录'), false, '非法目录名应忽略')
    assert.equal(roleOf(r1.json, 'default').name, '小鲸鱼(冬装)', 'default 文件夹不应覆盖内置默认角色')
    assert.equal(roleOf(r1.json, 'role_imp2').name, '文件夹名', '同 id 时文件夹 role.json 字段优先')
    assert.deepEqual(roleOf(r1.json, 'role_imp2').expressions.cost, { on: false, emojis: [], has: false })
    // 字节读取：role-image / role-expr
    const gi = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_imp')
    assert.equal(gi.status, 200)
    assert.equal(gi.headers['content-type'], 'image/png')
    assert.deepEqual(gi.bytes, TINY_PNG)
    const ge = await rawBytes(web.base, imp.exprUrls.press)
    assert.equal(ge.status, 200)
    assert.equal(ge.headers['content-type'], 'image/png', '表情统一 image/png')
    assert.deepEqual(ge.bytes, TINY_JPG)
    // 导入后：role.json 保留未知字段并写回规范 id；补全 audio.json/bubble.json；顶层清单已包含
    const rj = readJson(path.join(roleDir('role_imp'), 'role.json'))
    assert.equal(rj.id, 'role_imp', '回写 role.json 时 id 用目录名')
    assert.equal(rj.unknownField, 'keep-import', '未知字段保留')
    assert.equal('exprUrls' in rj, false, 'role.json 不写 exprUrls')
    assert.equal(rj.expressionLayer, 'back')
    assert.deepEqual(readJson(path.join(roleDir('role_imp'), 'audio.json')).audio, { press: { set: 'duck', vol: 0.5 }, periodAdvance: { sel: 'frag:period_a', vol: 0.9 } })
    assert.ok(fs.existsSync(path.join(roleDir('role_imp'), 'bubble.json')), '导入角色应补齐 bubble.json')
    const top = readJson(ROLES_JSON)
    assert.equal(top.roles.filter((x) => x.id === 'role_imp').length, 1, '导入后写入顶层兼容清单')
    assert.equal(top.roles.find((x) => x.id === 'role_imp').unknownField, 'keep-import')
    // 再刷新：不重复导入、不重写
    const before = fs.readFileSync(path.join(roleDir('role_imp'), 'role.json'), 'utf8')
    const mtime = fs.statSync(path.join(roleDir('role_imp'), 'role.json')).mtimeMs
    const r2 = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    assert.equal(r2.status, 200)
    assert.equal(r2.json.roles.filter((x) => x.id === 'role_imp').length, 1, '再次刷新不应重复导入')
    assert.equal(fs.readFileSync(path.join(roleDir('role_imp'), 'role.json'), 'utf8'), before)
    assert.equal(fs.statSync(path.join(roleDir('role_imp'), 'role.json')).mtimeMs, mtime, '再次刷新不应重写 role.json')
  } finally { await close() }
})

test('v0.25 保存后文件夹内容：role-combo/role-pin/role-expression 同步 role.json、audio.json、bubble.json；expressionLayer/emojis 上限 10/period 音效通道', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: 'role_save', name: '待保存', createdAt: 10, format: 'png' },
  ])
  fs.writeFileSync(path.join(ROLES_DIR, 'role_save.png'), TINY_PNG)
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 先配置 bubble 框库（自定义框 + 默认框），供 bubble.json 快照取「完整框对象」
    const frameObj = {
      id: 'frame_v25', name: 'v0.25 框', builtin: false, pinned: 0, createdAt: 123, textColor: '#203170',
      safe: { x: 10, y: 20, w: 300, h: 200 },
      slots: { big: { dx: 0, dy: 0, scale: 1, kind: 'svg', svgPreset: 'classic', svgCode: '<path d="M0 0h10v10z"/>', imgId: '', imgScale: 1, imgOpacity: 1, paint: { bgOn: true, bg: '#ffffff', bgAlpha: 1, lineOn: true, line: '#203170', lineW: 18, lineAlpha: 1, dashOn: false, dash: '0', cap: 'round', join: 'round' } } },
    }
    const bput = await rawHttp(web.base, 'PUT', '/dsh-whale/bubble.json', { body: { v: 2, items: [], lib: [], frames: [frameObj], defaultFrameId: 'frame_v25', tapAdvance: false } })
    assert.equal(bput.status, 200, bput.text)
    const savedFrame = cfgOf((await rawHttp(web.base, 'GET', '/dsh-whale/bubble.json')).json).frames.find((f) => f.id === 'frame_v25')
    assert.ok(savedFrame, 'bubble 配置应保存自定义框 frame_v25')
    // 1) combo PATCH：名称/框/偏移/表情/音效（含新通道）/expressionLayer
    const p1 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: {
        id: 'role_save',
        patch: {
          name: ' 保存测试 ', frameId: 'frame_v25', bx: 14.4, by: -7,
          expressions: { press: { on: true, emojis: ['😀', '🎉'] } },
          audio: {
            press: { set: 'duck', vol: 0.7 }, question: { sel: 'frag:q', vol: 1.2 },
            periodSwitch: { sel: 'frag:period_a', vol: 1.1 }, periodAdvance: { sel: 'frag:period_a', vol: 0.9 },
            bogus: { sel: 'x' }, approval: { vol: 'bad' },
          },
          expressionLayer: 'front',
        },
      },
    })
    assert.equal(p1.status, 200, p1.text)
    const a1 = roleOf(p1.json, 'role_save')
    assert.equal(a1.name, '保存测试')
    assert.equal(a1.frameId, 'frame_v25')
    assert.equal(a1.bx, 14)
    assert.equal(a1.by, -7)
    assert.equal(a1.expressionLayer, 'front')
    assert.deepEqual(a1.expressions.press, { on: true, emojis: ['😀', '🎉'], has: false })
    const expectAudio = { press: { set: 'duck', vol: 0.7 }, question: { sel: 'frag:q', vol: 1.2 }, periodSwitch: { sel: 'frag:period_a', vol: 1.1 }, periodAdvance: { sel: 'frag:period_a', vol: 0.9 } }
    assert.deepEqual(a1.audio, expectAudio, 'audio 白名单应保留 periodSwitch/periodAdvance，丢弃 bogus/非法 approval')
    // 文件夹三件套
    const rj1 = readJson(path.join(roleDir('role_save'), 'role.json'))
    assert.equal(rj1.id, 'role_save')
    assert.equal(rj1.name, '保存测试')
    assert.equal(rj1.frameId, 'frame_v25')
    assert.equal(rj1.bx, 14)
    assert.equal(rj1.by, -7)
    assert.equal(rj1.format, 'png')
    assert.equal(rj1.expressionLayer, 'front', 'role.json 保存 expressionLayer')
    assert.deepEqual(rj1.expressions.press, { on: true, emojis: ['😀', '🎉'], has: false })
    assert.deepEqual(rj1.audio, expectAudio, 'role.json 保存 audio')
    assert.equal('exprUrls' in rj1, false, 'role.json 不写 exprUrls')
    const aj1 = readJson(path.join(roleDir('role_save'), 'audio.json'))
    assert.deepEqual(aj1, { audio: expectAudio }, 'audio.json 快照 = {audio: 规范化后的角色音效}')
    const bj1 = readJson(path.join(roleDir('role_save'), 'bubble.json'))
    assert.equal(bj1.frameId, 'frame_v25')
    assert.equal(bj1.resolvedFrameId, 'frame_v25')
    assert.equal(bj1.bx, 14)
    assert.equal(bj1.by, -7)
    assert.deepEqual(bj1.frame, savedFrame, 'bubble.json.frame 应为对应框的完整对象副本')
    // 2) expressionLayer：非法值忽略；合法值更新并落 role.json
    const peBad = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_save', patch: { expressionLayer: 'middle' } } })
    assert.equal(peBad.status, 200, peBad.text)
    assert.equal(roleOf(peBad.json, 'role_save').expressionLayer, 'front', '非法 expressionLayer 应忽略')
    const peBack = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_save', patch: { expressionLayer: 'back' } } })
    assert.equal(peBack.status, 200, peBack.text)
    assert.equal(roleOf(peBack.json, 'role_save').expressionLayer, 'back')
    assert.equal(readJson(path.join(roleDir('role_save'), 'role.json')).expressionLayer, 'back', 'expressionLayer 更新落 role.json')
    const peBoth = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_save', patch: { expressionLayer: 'both' } } })
    assert.equal(roleOf(peBoth.json, 'role_save').expressionLayer, 'both')
    assert.equal(readJson(path.join(roleDir('role_save'), 'role.json')).expressionLayer, 'both')
    // default 角色同样可设 expressionLayer
    const peDef = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'default', patch: { expressionLayer: 'back' } } })
    assert.equal(peDef.status, 200, peDef.text)
    assert.equal(roleOf(peDef.json, 'default').expressionLayer, 'back', 'default 角色也可设 expressionLayer')
    assert.equal(readJson(ROLES_JSON).roles.find((x) => x.id === 'default').expressionLayer, 'back', 'default 的 expressionLayer 写入顶层索引')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'default')), false, 'default 仍不创建角色文件夹')
    // 3) emojis 上限 10 + 去重保序
    const pem = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', {
      body: { id: 'role_save', patch: { expressions: { cost: { on: true, emojis: ['a', 'b', 'a', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'] } } } },
    })
    assert.equal(pem.status, 200, pem.text)
    assert.deepEqual(roleOf(pem.json, 'role_save').expressions.cost.emojis, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], 'emojis 上限 10、去重保序')
    assert.deepEqual(readJson(path.join(roleDir('role_save'), 'role.json')).expressions.cost.emojis, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'])
    // 4) 框改为跟随保底（''）→ bubble.json 记录默认框 resolvedFrameId + 默认框对象；bx/by 清空
    const p2 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_save', patch: { frameId: '', bx: null, by: null } } })
    assert.equal(p2.status, 200, p2.text)
    const rj2 = readJson(path.join(roleDir('role_save'), 'role.json'))
    assert.equal(rj2.frameId, '')
    assert.equal('bx' in rj2, false, 'bx=null 应删除字段')
    assert.equal('by' in rj2, false, 'by=null 应删除字段')
    const bj2 = readJson(path.join(roleDir('role_save'), 'bubble.json'))
    assert.equal(bj2.frameId, '')
    assert.equal(bj2.resolvedFrameId, 'frame_v25', 'frameId 为空时应记默认框 resolvedFrameId')
    assert.deepEqual(bj2.frame, savedFrame, 'frameId 为空时 frame 为默认框对象')
    assert.equal(bj2.bx, null)
    assert.equal(bj2.by, null)
    // 找不到的框：resolvedFrameId 记为请求值、frame=null
    const p3 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_save', patch: { frameId: 'frame_missing' } } })
    assert.equal(p3.status, 200, p3.text)
    const bj3 = readJson(path.join(roleDir('role_save'), 'bubble.json'))
    assert.equal(bj3.frameId, 'frame_missing')
    assert.equal(bj3.resolvedFrameId, 'frame_missing')
    assert.equal(bj3.frame, null, '框不存在时 frame=null')
    await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_save', patch: { frameId: 'frame_v25', bx: 14, by: -7 } } })
    // 5) expression 上传/remove：同步 expr/<key>.png 与 role.json 的 has；audio.json/bubble.json 不受影响
    const audioBefore = fs.readFileSync(path.join(roleDir('role_save'), 'audio.json'), 'utf8')
    const bubbleBefore = fs.readFileSync(path.join(roleDir('role_save'), 'bubble.json'), 'utf8')
    const up = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_save', key: 'press', image: dataUrl('image/png', TINY_PNG) } })
    assert.equal(up.status, 200, up.text)
    assert.deepEqual(fs.readFileSync(roleExprFile('role_save', 'press')), TINY_PNG, '表情应写入 role_save/expr/press.png')
    let rj3 = readJson(path.join(roleDir('role_save'), 'role.json'))
    assert.deepEqual(rj3.expressions.press, { on: true, emojis: ['😀', '🎉'], has: true }, '上传后 role.json 的 press.has=true 且保留 on/emojis')
    assert.equal(fs.readFileSync(path.join(roleDir('role_save'), 'audio.json'), 'utf8'), audioBefore, '上传表情不应改 audio.json')
    assert.equal(fs.readFileSync(path.join(roleDir('role_save'), 'bubble.json'), 'utf8'), bubbleBefore, '上传表情不应改 bubble.json')
    const rm = await rawHttp(web.base, 'POST', '/dsh-whale/role-expression.json', { body: { id: 'role_save', key: 'press', remove: true } })
    assert.equal(rm.status, 200, rm.text)
    assert.equal(fs.existsSync(roleExprFile('role_save', 'press')), false, 'remove 应删除 expr/press.png')
    rj3 = readJson(path.join(roleDir('role_save'), 'role.json'))
    assert.equal(rj3.expressions.press.has, false, 'remove 后 role.json 的 press.has=false')
    assert.equal(rj3.expressions.press.on, true, 'remove 不应改 on')
    // 6) pin 同步 role.json
    const pin = await rawHttp(web.base, 'POST', '/dsh-whale/role-pin.json', { body: { id: 'role_save', pinned: true } })
    assert.equal(pin.status, 200, pin.text)
    const pinnedA = roleOf(pin.json, 'role_save')
    assert.equal(pinnedA.pinned, true)
    let rjPin = readJson(path.join(roleDir('role_save'), 'role.json'))
    assert.equal(rjPin.pinnedAt, pinnedA.pinnedAt, 'pin 后 role.json.pinnedAt 与 payload 一致')
    assert.ok(typeof rjPin.pinnedAt === 'number' && rjPin.pinnedAt > 0)
    const unpin = await rawHttp(web.base, 'POST', '/dsh-whale/role-pin.json', { body: { id: 'role_save', pinned: false } })
    assert.equal(unpin.status, 200, unpin.text)
    rjPin = readJson(path.join(roleDir('role_save'), 'role.json'))
    assert.equal(rjPin.pinnedAt, null, 'unpin 后 role.json.pinnedAt=null')
    // 7) audio:null 清空 → audio.json {audio:null}、payload audio null
    const pn = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_save', patch: { audio: null } } })
    assert.equal(pn.status, 200, pn.text)
    assert.equal(roleOf(pn.json, 'role_save').audio, null)
    assert.deepEqual(readJson(path.join(roleDir('role_save'), 'audio.json')), { audio: null }, 'audio=null 时 audio.json 记 {audio:null}')
  } finally { await close() }
})

test('v0.25 GIF/APNG 主图：role-combo 用 image/gif 写 <id>/image.gif（先写后删）；APNG 保持 format=apng 且写 image.png；换回静态 png 删旧图', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: 'role_gif', name: 'GIF角色', createdAt: 10, format: 'png' },
  ])
  fs.writeFileSync(path.join(ROLES_DIR, 'role_gif.png'), TINY_PNG)
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 基线：首次读取迁移旧平铺 png → role_gif/image.png
    const g0 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_gif')
    assert.equal(g0.status, 200)
    assert.equal(g0.headers['content-type'], 'image/png')
    assert.deepEqual(g0.bytes, TINY_PNG)
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), TINY_PNG)
    // png → gif
    const p1 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/gif', GIF_MAIN) } } })
    assert.equal(p1.status, 200, p1.text)
    const r1 = roleOf(p1.json, 'role_gif')
    assert.equal(r1.format, 'gif', 'GIF 主图后 format=gif')
    assert.equal(r1.url, '/dsh-whale/role-image.png?id=role_gif', 'url 仍为 role-image 形式')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'gif')), GIF_MAIN, '应写出 image.gif 字节')
    assert.equal(fs.existsSync(roleImageFile('role_gif', 'png')), false, '成功后应删旧 image.png')
    assert.equal(readJson(path.join(roleDir('role_gif'), 'role.json')).format, 'gif', 'role.json.format 同步 gif')
    const g1 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_gif')
    assert.equal(g1.status, 200)
    assert.equal(g1.headers['content-type'], 'image/gif', 'GIF 主图 GET 返回 image/gif')
    assert.equal(g1.headers['cache-control'], 'no-store')
    assert.deepEqual(g1.bytes, GIF_MAIN)
    // gif → png
    const p2 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', TINY_PNG) } } })
    assert.equal(p2.status, 200, p2.text)
    assert.equal(roleOf(p2.json, 'role_gif').format, 'png')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), TINY_PNG, '应写出 image.png 字节')
    assert.equal(fs.existsSync(roleImageFile('role_gif', 'gif')), false, '成功后应删旧 image.gif')
    const g2 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_gif')
    assert.equal(g2.headers['content-type'], 'image/png')
    assert.deepEqual(g2.bytes, TINY_PNG)
    assert.equal(readJson(path.join(roleDir('role_gif'), 'role.json')).format, 'png')
    // 显式 patch.format='gif' + GIF 魔数（MIME 为 png）→ 也按 gif 写
    const p3 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', GIF_MAIN), format: 'gif' } } })
    assert.equal(p3.status, 200, p3.text)
    assert.equal(roleOf(p3.json, 'role_gif').format, 'gif')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'gif')), GIF_MAIN)
    assert.equal(fs.existsSync(roleImageFile('role_gif', 'png')), false)
    // 从 gif 换成 APNG：dataURL mime=image/png + PNG 魔数 + patch.format='apng' → 写 image.png、删旧 image.gif、format 保持 'apng'
    const pApngFromGif = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', TINY_PNG), format: 'apng' } } })
    assert.equal(pApngFromGif.status, 200, pApngFromGif.text)
    assert.equal(roleOf(pApngFromGif.json, 'role_gif').format, 'apng', 'APNG 编辑后 format 应为 apng（不降级）')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), TINY_PNG, 'APNG 文件仍写 image.png')
    assert.equal(fs.existsSync(roleImageFile('role_gif', 'gif')), false, 'gif→apng 成功后应删旧 image.gif')
    assert.equal(readJson(path.join(roleDir('role_gif'), 'role.json')).format, 'apng', 'role.json.format=apng')
    const gApng = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_gif')
    assert.equal(gApng.status, 200)
    assert.equal(gApng.headers['content-type'], 'image/png', 'APNG 以 PNG 容器返回 image/png')
    assert.deepEqual(gApng.bytes, TINY_PNG)
    // 再换回静态 png（不带 format）→ format 回到 png
    const pStaticFromApng = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', TINY_PNG) } } })
    assert.equal(pStaticFromApng.status, 200, pStaticFromApng.text)
    assert.equal(roleOf(pStaticFromApng.json, 'role_gif').format, 'png', 'APNG 换回静态 png 后 format=png')
    assert.equal(readJson(path.join(roleDir('role_gif'), 'role.json')).format, 'png')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), TINY_PNG)
    // patch.format='gif' 但魔数是 PNG → 仍按 png
    const p4 = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', TINY_PNG), format: 'gif' } } })
    assert.equal(p4.status, 200, p4.text)
    assert.equal(roleOf(p4.json, 'role_gif').format, 'png')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), TINY_PNG)
    assert.equal(fs.existsSync(roleImageFile('role_gif', 'gif')), false)
    // 已是 png 时再设 APNG：200、format=apng、image.png、GET image/png
    const pApng = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', TINY_PNG), format: 'apng' } } })
    assert.equal(pApng.status, 200, pApng.text)
    assert.equal(roleOf(pApng.json, 'role_gif').format, 'apng')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), TINY_PNG)
    assert.equal(fs.existsSync(roleImageFile('role_gif', 'gif')), false)
    assert.equal((await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_gif')).headers['content-type'], 'image/png')
    // patch.format='apng' 但魔数不是 PNG（是 GIF）→ 不认作 apng，按原规则回落 png
    const pApngBadMagic = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', GIF_MAIN), format: 'apng' } } })
    assert.equal(pApngBadMagic.status, 200, pApngBadMagic.text)
    assert.equal(roleOf(pApngBadMagic.json, 'role_gif').format, 'png', 'format=apng 仅当 PNG 魔数时生效，否则回落 png')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), GIF_MAIN)
    await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/png', TINY_PNG) } } })
    // 非法 GIF 字节（魔数不符）→ 400，不改索引、不删旧图
    const pbad = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_gif', patch: { image: dataUrl('image/gif', Buffer.from('this-is-not-a-gif-file')) } } })
    assert.equal(pbad.status, 400, pbad.text)
    assert.equal(pbad.json.error, 'invalid image data')
    assert.equal(roleOf((await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json, 'role_gif').format, 'png', '非法 GIF 不应改 format')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_gif', 'png')), TINY_PNG, '非法 GIF 不应删/改旧图')
    assert.equal(fs.existsSync(roleImageFile('role_gif', 'gif')), false)
    // roles.json POST 新建 APNG 角色：format=apng、写 <id>/image.png、GET image/png
    const createdApng = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', { body: { name: 'APNG角色', image: dataUrl('image/png', TINY_PNG), format: 'apng' } })
    assert.equal(createdApng.status, 200, createdApng.text)
    const apngRole = createdApng.json.roles.find((r) => r.name === 'APNG角色')
    assert.ok(apngRole, '应创建出 APNG 角色')
    assert.equal(apngRole.format, 'apng', '新建 APNG 角色 format=apng')
    assert.deepEqual(fs.readFileSync(roleImageFile(apngRole.id, 'png')), TINY_PNG, 'APNG 新建应写 <id>/image.png')
    assert.equal(fs.existsSync(roleImageFile(apngRole.id, 'gif')), false)
    assert.equal(readJson(path.join(roleDir(apngRole.id), 'role.json')).format, 'apng')
    const gCreatedApng = await rawBytes(web.base, '/dsh-whale/role-image.png?id=' + encodeURIComponent(apngRole.id))
    assert.equal(gCreatedApng.status, 200)
    assert.equal(gCreatedApng.headers['content-type'], 'image/png')
    assert.deepEqual(gCreatedApng.bytes, TINY_PNG)
    // 编辑该 APNG 角色（仅改 name，不带 image）后 format 不应降级
    const pEditApng = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: apngRole.id, patch: { name: 'APNG角色改名' } } })
    assert.equal(pEditApng.status, 200, pEditApng.text)
    assert.equal(roleOf(pEditApng.json, apngRole.id).format, 'apng', '仅改其它字段不应让 apng 降级')
    await rawHttp(web.base, 'POST', '/dsh-whale/role-delete.json', { body: { id: apngRole.id } })
    assert.equal(fs.existsSync(roleDir(apngRole.id)), false, '删除 APNG 角色应删整个文件夹')
  } finally { await close() }
})

test('v0.25 image 写失败：500 image write failed，不改索引/不删旧图/不写 role.json（gif↔png 换格式先写后删）', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 },
    { id: 'role_fail', name: '写失败', createdAt: 10, format: 'png' },
  ])
  fs.writeFileSync(path.join(ROLES_DIR, 'role_fail.png'), TINY_PNG)
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const g0 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_fail')
    assert.equal(g0.status, 200)
    const roleJsonPath = path.join(roleDir('role_fail'), 'role.json')
    const beforeRoleJson = fs.readFileSync(roleJsonPath, 'utf8')
    // 用同名目录占位 image.gif，强制写 image.gif 失败（Windows/Linux 写目录均抛错）
    fs.mkdirSync(roleImageFile('role_fail', 'gif'))
    const pf = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_fail', patch: { name: '不应保存', image: dataUrl('image/gif', GIF_MAIN) } } })
    assert.equal(pf.status, 500, '写图失败应 500: ' + pf.text)
    assert.equal(pf.json.ok, false)
    assert.equal(pf.json.error, 'image write failed')
    const after = roleOf((await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json, 'role_fail')
    assert.equal(after.format, 'png', '写失败不应改 format')
    assert.equal(after.name, '写失败', '写失败不应落其它字段（name 保持旧值）')
    assert.equal(fs.readFileSync(roleJsonPath, 'utf8'), beforeRoleJson, '写失败不应改 role.json')
    assert.deepEqual(fs.readFileSync(roleImageFile('role_fail', 'png')), TINY_PNG, '写失败不应删/改旧 image.png')
    const g1 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=role_fail')
    assert.equal(g1.status, 200)
    assert.equal(g1.headers['content-type'], 'image/png')
    assert.deepEqual(g1.bytes, TINY_PNG, '写失败后旧图仍可读')
    fs.rmSync(roleImageFile('role_fail', 'gif'), { recursive: true, force: true })
    // 清理占位目录后正常替换为 gif 仍可用
    const pok = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_fail', patch: { image: dataUrl('image/gif', GIF_MAIN) } } })
    assert.equal(pok.status, 200, pok.text)
    assert.equal(roleOf(pok.json, 'role_fail').format, 'gif')
  } finally { await close() }
})

test('v0.25 roles-folder.json：POST + DSHW_NO_OPEN=1 → 200 {ok,path,opened:false}；非 POST 405；path 指向 whale-roles', async () => {
  resetRoles([{ id: 'default', name: '小鲸鱼', pinnedAt: 1, createdAt: 0 }])
  process.env.DSHW_NO_OPEN = '1'
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const r = await rawHttp(web.base, 'POST', '/dsh-whale/roles-folder.json', { body: {} })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.opened, false, 'DSHW_NO_OPEN=1 时不应真的弹窗')
    assert.equal(r.json.path, ROLES_DIR, 'path 应指向 whale-roles 根目录')
    assert.equal(fs.existsSync(ROLES_DIR), true)
    assert.equal(fs.statSync(ROLES_DIR).isDirectory(), true)
    assert.equal((await rawHttp(web.base, 'GET', '/dsh-whale/roles-folder.json')).status, 405, '非 POST 应 405')
    assert.equal((await rawHttp(web.base, 'PUT', '/dsh-whale/roles-folder.json', { body: {} })).status, 405, 'PUT 也应 405')
    assert.equal((await rawHttp(web.base, 'POST', '/dsh-whale/roles-folder.json', { body: {} })).json.opened, false)
    // 目录不存在时也应先 mkdir 再返回
    fs.rmSync(ROLES_DIR, { recursive: true, force: true })
    const r2 = await rawHttp(web.base, 'POST', '/dsh-whale/roles-folder.json', { body: {} })
    assert.equal(r2.status, 200, r2.text)
    assert.equal(r2.json.ok, true)
    assert.equal(r2.json.path, ROLES_DIR)
    assert.equal(r2.json.opened, false)
    assert.equal(fs.existsSync(ROLES_DIR), true, '路由应确保目录存在')
  } finally {
    delete process.env.DSHW_NO_OPEN
    await close()
  }
})

test('v0.26 角色字段 particleDensity / particleCount：默认 3/10、PATCH 合法值持久化、非法值忽略、新建默认', async () => {
  resetRoles([
    { id: 'default', name: '小鲸鱼', createdAt: 0 },
    { id: 'role_p', name: '粒子角色', createdAt: 1 },
  ])
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    // 旧角色缺省 → payload 补默认 3/10
    let r = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    let p = roleOf(r.json, 'role_p')
    assert.equal(p.particleDensity, 3, 'particleDensity 旧角色默认 3')
    assert.equal(p.particleCount, 10, 'particleCount 旧角色默认 10')
    // PATCH 合法值 + 与 expressionLayer 并存
    assert.equal(p.bubbleScale,100)
    assert.equal(p.collisionBox.enabled,true)
    assert.deepEqual(p.entry,{effect:'jelly',soundOn:false,sound:'frag:entry_deep',vol:0.15})
    assert.equal(p.expressionsOn,true)
    assert.equal(p.audioOn,true)
    const collisionBox={enabled:true,left:12.34,right:20,top:0,bottom:30}
    let res = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_p', patch: { collisionBox, bubbleScale: 128, particleDensity: 5, particleCount: 24, expressionLayer: 'front' } } })
    assert.equal(res.status, 200, res.text)
    assert.equal(res.json.ok, true)
    r = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    p = roleOf(r.json, 'role_p')
    assert.equal(p.particleDensity, 5); assert.equal(p.particleCount, 24); assert.equal(p.expressionLayer, 'front')
    const roleJson = readJson(path.join(ROLES_DIR, 'role_p', 'role.json'))
    assert.equal(p.bubbleScale,130)
    assert.equal(roleJson.bubbleScale,130)
    assert.equal(roleOf(r.json,'default').bubbleScale,100)
    assert.deepEqual(p.collisionBox,collisionBox)
    assert.deepEqual(roleJson.collisionBox,collisionBox)
    assert.equal(roleOf(r.json,'default').collisionBox.enabled,true)
    assert.equal(roleJson.particleDensity, 5, 'role.json 持久化 particleDensity')
    assert.equal(roleJson.particleCount, 24, 'role.json 持久化 particleCount')
    assert.equal(readJson(ROLES_JSON).roles.find((x) => x.id === 'role_p').particleDensity, 5, '顶层 roles.json 同步')
    // 非法/越界值忽略（保持原值 5/24），不因一字段非法整包失败
    res = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_p', patch: { particleDensity: 9, particleCount: 0 } } })
    assert.equal(res.status, 200, res.text)
    r = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    p = roleOf(r.json, 'role_p')
    assert.equal(p.particleDensity, 5, '越界 density 忽略')
    assert.equal(p.particleCount, 24, '越界 count 忽略')
    res = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'role_p', patch: { particleDensity: 2, particleCount: 4 } } })
    assert.equal(res.status, 200)
    r = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    p = roleOf(r.json, 'role_p')
    assert.equal(p.particleDensity, 2); assert.equal(p.particleCount, 4)
    // default 也可保存这两个字段（写顶层索引，不建文件夹）
    res = await rawHttp(web.base, 'POST', '/dsh-whale/role-combo.json', { body: { id: 'default', patch: { particleDensity: 4, particleCount: 12 } } })
    assert.equal(res.status, 200, res.text)
    r = await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')
    assert.equal(roleOf(r.json, 'default').particleDensity, 4); assert.equal(roleOf(r.json, 'default').particleCount, 12)
    // 新建角色（普通 image 上传）→ 默认 3/10
    res = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', { body: { name: '新粒子角色', image: dataUrl('image/png', TINY_PNG) } })
    assert.equal(res.status, 200, res.text)
    const fresh = res.json.roles.find((x) => x.name === '新粒子角色')
    assert.equal(fresh.expressionsOn,false)
    assert.equal(fresh.audioOn,false)
    assert.deepEqual(fresh.entry,{effect:'jelly',soundOn:false,sound:'frag:entry_deep',vol:0.15})
    assert.ok(fresh, '应创建新角色')
    assert.equal(fresh.particleDensity, 3, '新建默认 density 3')
    assert.equal(fresh.particleCount, 10, '新建默认 count 10')
  } finally { await close() }
})

test('DSH 插件元信息：图标入口一致且 PNG 不超过 256 KiB', () => {
  const pkg = readJson(path.join(REPO_ROOT, 'package.json'))
  assert.equal(pkg.exports['./icon'], pkg.icon)
  assert.ok(pkg.files.includes('locale/*.json'))
  for (const lang of ['zh','en']) {
    const meta = readJson(path.join(REPO_ROOT, pkg.exports['./locale/*.json'].replace('*',lang))).meta
    assert.ok(meta.title.trim() && meta.description.trim())
    if (lang === 'zh') {
      assert.equal(meta.title,'小鲸鱼余额挂件')
      assert.equal(meta.description,pkg.description)
    }
  }
  const icon = fs.readFileSync(path.join(REPO_ROOT, pkg.icon))
  assert.ok(icon.length <= 256 * 1024, 'DSH 不接受超过 256 KiB 的插件图标')
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(icon.readUInt32BE(16), icon.readUInt32BE(20), '图标应为正方形')
})

test('0.5.0 内置角色：冬装首装、双角色主图、冒泡表情、切入音效及另存', async () => {
  resetRoles([])
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const list = (await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json
    assert.deepEqual(list.roles.map(r => r.id), ['default', 'whale_classic'])
    const check = async (url, file) => {
      const res = await rawBytes(web.base, url)
      assert.equal(res.status, 200, url)
      assert.ok(res.bytes.equals(fs.readFileSync(path.join(REPO_ROOT, 'assets', file))), file)
    }
    for (const [i, role] of list.roles.entries()) {
      const base = i ? 'whale-classic' : 'whale-winter'
      const sound = i ? 'deep' : 'snow'
      assert.equal(role.name, i ? '小鲸鱼' : '小鲸鱼(冬装)')
      assert.equal(role.builtin, true)
      assert.equal(role.expressions.bubble.on, true)
      assert.deepEqual(role.entry, { effect: i ? 'jelly' : 'snow', soundOn: true, sound: 'frag:entry_' + sound, vol: 0.15 })
      await check(role.url, base + '.png')
      await check(role.exprUrls.bubble, base + '-bubble.png')
      await check('/dsh-whale/audio-fragment?id=entry_' + sound, 'entry-' + sound + '.wav')
      const del = await rawHttp(web.base, 'POST', '/dsh-whale/role-delete.json', { body: { id: role.id } })
      assert.equal(del.status, 400)
      const other = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', { body: { copyFrom: role.id, name: base } })
      const copy = other.json.roles.find(r => r.name === base)
      assert.ok(copy && !copy.builtin)
      await check(copy.url, base + '.png')
      await check(copy.exprUrls.bubble, base + '-bubble.png')
      assert.deepEqual(copy.entry, role.entry)
    }
  } finally { await close() }
})

test('v0.26 内置小鲸鱼另存：POST roles.json copyFrom:default → 内置图 + 克隆 default 表情/字段；default 记录与文件不动', async () => {
  resetRoles([
    {
      id: 'default', name: '小鲸鱼', createdAt: 0, frameId: 'frame_x', bx: -10, by: 20, expressionLayer: 'front',
      particleDensity: 4, particleCount: 12, audio: { press: { set: 'duck', vol: 1 } },
      expressions: { press: { on: true, emojis: ['😀', '🎉'], has: true }, cost: { on: false, emojis: [], has: false } },
    },
    { id: 'role_other', name: '其它角色', createdAt: 1 },
  ])
  // default 是内置角色：表情素材仍在旧平铺 default__expr_<key>.png
  fs.writeFileSync(path.join(ROLES_DIR, 'default__expr_press.png'), TINY_PNG)
  const defBuiltinImg = fs.readFileSync(path.join(REPO_ROOT, 'assets', 'whale-winter.png'))
  const { web, close } = await bootReady({ connection: { requestRejection: () => null } })
  try {
    const before = roleOf((await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json, 'default')
    // ① 不传 image：用内置图 → 新角色，克隆 default 表情文件/字段
    const r1 = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', { body: { name: '小鲸鱼副本', copyFrom: 'default' } })
    assert.equal(r1.status, 200, r1.text)
    assert.equal(r1.json.ok, true)
    const copy1 = r1.json.roles.find((x) => x.name === '小鲸鱼副本')
    assert.ok(copy1 && copy1.id !== 'default', '应新建非 default 角色')
    assert.equal(copy1.format, 'png', '内置默认图 → format png')
    assert.equal(copy1.frameId, 'frame_x', '继承 default frameId')
    assert.equal(copy1.bx, -10); assert.equal(copy1.by, 20)
    assert.equal(copy1.expressionLayer, 'front', '继承 expressionLayer')
    assert.equal(copy1.particleDensity, 4, '继承 particleDensity'); assert.equal(copy1.particleCount, 12, '继承 particleCount')
    assert.deepEqual(copy1.audio, { press: { set: 'duck', vol: 1 } }, '继承 default 音频设置')
    assert.deepEqual(copy1.expressions.press, { on: true, emojis: ['😀', '🎉'], has: true }, '克隆 press：on/emojis 保留且 has=true')
    assert.deepEqual(copy1.expressions.cost, { on: false, emojis: [], has: false }, '无素材的 cost：has=false')
    const img1 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=' + encodeURIComponent(copy1.id))
    assert.equal(img1.status, 200)
    assert.deepEqual(img1.bytes, defBuiltinImg, '新角色主图字节 = 内置默认图（whale-winter.png）')
    const expr1 = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=' + encodeURIComponent(copy1.id) + '&key=press')
    assert.equal(expr1.status, 200, '新角色 press 表情应可读')
    assert.deepEqual(expr1.bytes, TINY_PNG, '克隆的表情文件字节 = default 原文件')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, copy1.id, 'expr', 'press.png')), true, '表情复制进新角色文件夹')
    // ② 自定义图 + copyFrom default：用自定义图但仍克隆 default 表情/字段
    const GIF2 = Buffer.from('GIF89a-copy-from-custom-image', 'utf8')
    const r2 = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', { body: { name: '小鲸鱼换图副本', image: dataUrl('image/gif', GIF2), format: 'gif', copyFrom: 'default' } })
    assert.equal(r2.status, 200, r2.text)
    const copy2 = r2.json.roles.find((x) => x.name === '小鲸鱼换图副本')
    assert.ok(copy2 && copy2.id !== copy1.id)
    assert.equal(copy2.format, 'gif', '自定义 GIF → format gif')
    const img2 = await rawBytes(web.base, '/dsh-whale/role-image.png?id=' + encodeURIComponent(copy2.id))
    assert.deepEqual(img2.bytes, GIF2, '自定义图字节生效')
    const expr2 = await rawBytes(web.base, '/dsh-whale/role-expr.png?id=' + encodeURIComponent(copy2.id) + '&key=press')
    assert.equal(expr2.status, 200); assert.deepEqual(expr2.bytes, TINY_PNG, '换图时也克隆 default 表情')
    assert.equal(copy2.frameId, 'frame_x'); assert.equal(copy2.expressionLayer, 'front'); assert.equal(copy2.particleDensity, 4)
    // ③ default 记录（payload）与文件不变
    const after = roleOf((await rawHttp(web.base, 'GET', '/dsh-whale/roles.json')).json, 'default')
    assert.deepEqual(after, before, 'default payload 记录保持不变（不被编辑）')
    assert.deepEqual(fs.readFileSync(path.join(ROLES_DIR, 'default__expr_press.png')), TINY_PNG, 'default 表情素材文件不变')
    assert.equal(fs.existsSync(path.join(ROLES_DIR, 'default')), false, 'default 仍无角色文件夹')
    // ④ 不带 copyFrom 且无 image 仍拒绝（旧行为不变）
    const bad = await rawHttp(web.base, 'POST', '/dsh-whale/roles.json', { body: { name: '无图' } })
    assert.equal(bad.status, 400, '无 image 且无 copyFrom default → 400')
    assert.equal(bad.json.error, 'invalid image data')
  } finally { await close() }
})

test('桌面模式只接受本机 POST，状态查询不启动组件且不下发会话凭据', async () => {
  const {h,web,close} = await bootReady({connection:{requestRejection:()=>null}})
  const route='/dsh-whale/desktop.json'
  const post=action=>rawHttp(web.base,'POST',route,{body:{action}})
  try {
    assert.equal((await rawHttp(web.base,'GET',route)).status,405)
    assert.equal((await post('unknown')).status,400)
    const before=(await post('status')).json
    assert.equal(before.running,false)
    assert.equal(before.ready,false)
    assert.equal(typeof before.available,'boolean')
    for (const key of ['secret','port','path','anchor']) assert.equal(key in before,false)
    assert.equal((await post('tap')).json.ok,true)
    assert.equal((await post('stop')).json.running,false)
    const {desktopSupervisor}=await import('../lib/desktop/supervisor.mjs')
    const supervisor=desktopSupervisor({})
    try {
      let status
      await supervisor.handler({method:'POST',socket:{remoteAddress:'192.0.2.1'}},
        {writeHead(code){status=code},end(){}})
      assert.equal(status,403)
    } finally {supervisor.dispose()}
  } finally {h.cleanup();await close()}
})

test('#358 路由登记中断会立即回滚，原实例停用不影响重启后的路由', () => {
  const apply = hostMod.default.apply
  const active = new Set(), cleanups = [], listeners = new Set()
  let failAt = 0
  const ctx = {
    webServer: {register(r) {
      if (active.size + 1 === failAt) throw new Error('occupied')
      assert.ok(!active.has(r.path))
      active.add(r.path)
      return () => { active.delete(r.path) }
    }},
    credentials:{}, get(){return null},
    on(name, fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    effect(fn){cleanups.push(fn())}
  }
  const start=()=>apply({inject(deps,fn){fn(ctx)}})
  start()
  const count=active.size
  assert.ok(count>20)
  cleanups.pop()()
  for(const at of [1,Math.floor(count/2),count]){
    failAt=at
    assert.throws(start,/occupied/)
    assert.equal(active.size,0)
    assert.equal(listeners.size,0)
    const old=cleanups.pop()
    failAt=0
    start()
    old()
    assert.equal(active.size,count)
    cleanups.pop()()
    assert.equal(active.size,0)
  }
})

test('#353 无效设置不会被默认值覆盖，修复后可重新保存',async()=>{
  const {h,web,close}=await bootReady()
  const file=path.join(HOME,'whale-widget','size.json')
  const saved=fs.readFileSync(file)
  try{
    fs.writeFileSync(file,'{"scale":')
    assert.equal((await rawHttp(web.base,'GET','/dsh-whale/size.json')).status,500)
    const put=()=>rawHttp(web.base,'PUT','/dsh-whale/size.json',{body:{opacity:0.7}})
    assert.equal((await put()).json.ok,false)
    assert.equal(fs.readFileSync(file,'utf8'),'{"scale":')
    writeJson(file,{scale:1.3,unknown:'keep'})
    assert.equal((await put()).json.ok,true)
    assert.equal(readJson(file).unknown,'keep')
  } finally {fs.writeFileSync(file,saved); h.cleanup();await close()}
})

test('预警、预算分别保存币种，汇率按模型共享，锁冲突不得写旧路径',async()=>{
  const {h,web,close}=await bootReady()
  const dir=path.join(HOME,'whale-widget'),lock=path.join(dir,'usage.json.lock')
  const put=()=>rawHttp(web.base,'PUT','/dsh-whale/usage-settings.json',{body:{modelSettings:{
    id:'deepseek',usdRate:7.2,alert:{currency:'USD',below:3},budget:{currency:'CNY',amount:12}
  }}})
  try{
    const file=path.join(dir,'usage.json'),before=fs.readFileSync(file)
    fs.writeFileSync(lock,'busy')
    try {
      assert.equal((await put()).json.ok,false)
      assert.deepEqual(fs.readFileSync(file),before)
      assert.ok(!fs.existsSync(path.join(HOME,'.dshw-usage.json')))
    } finally {fs.unlinkSync(lock)}
    const result=(await put()).json
    assert.equal(result.ok,true)
    const settings=(await rawHttp(web.base,'GET','/dsh-whale/usage-settings.json')).json.settings
    assert.equal(settings.models.deepseek.usdRate,7.2)
    assert.equal(settings.alert.currency,'USD')
    assert.equal(settings.budget.currency,'CNY')
  } finally { h.cleanup();await close() }
})

test('#315 当前角色跨宿主实例保存，拒绝不存在的角色，删除后恢复默认', async()=>{
  resetRoles([{id:'default',name:'小鲸鱼'},{id:'role_fox',name:'狐狸',createdAt:1}])
  const url='/dsh-whale/roles.json'
  for (let i=0;i<2;i++) {
    const {h,web,close}=await bootReady({connection:{requestRejection:()=>null}})
    try {
      const get=async()=>(await rawHttp(web.base,'GET',url)).json.active
      const select=id=>rawHttp(web.base,'POST',url,{body:{action:'select',id}})
      if (!i) {
        assert.equal((await select('role_fox')).status,200)
        assert.equal((await select('nonexistent')).status,404)
        assert.equal(await get(),'role_fox')
      } else {
        assert.equal(await get(),'role_fox')
        const del=await rawHttp(web.base,'POST','/dsh-whale/role-delete.json',{body:{id:'role_fox'}})
        assert.equal(del.status,200)
        assert.equal(await get(),'default')
        assert.equal((await select('default')).status,200)
      }
    } finally { h.cleanup();await close() }
  }
})

test('#390 官方余额 Date 校时，配置持久化，关闭时手动和自动均不联网校准', async()=>{
  const {h,web,close}=await bootReady({connection:{requestRejection:()=>null}})
  const orig=globalThis.fetch
  const calls=[]
  globalThis.fetch=async (url,opts)=>{
    calls.push([url,opts?.method])
    return Response.json({balance_infos:[{currency:'CNY',total_balance:'33'}]},
      {headers:{date:new Date(Date.now()-365000).toUTCString()}})
  }
  const cfg=(method,body)=>rawHttp(web.base,method,'/dsh-whale/usage-settings.json',{body}).then(r=>r.json)
  const refresh=()=>rawHttp(web.base,'GET','/dsh-whale/balance.json?refresh=1').then(r=>r.json)
  try {
    h.credentials.values.set('DEEPSEEK_API_KEY','test-clock-key')
    const defaults=await cfg('GET')
    assert.equal(defaults.settings.networkClock,true)
    assert.equal(defaults.settings.clockProbe,false)
    assert.equal((await refresh()).clock.confirming,true)
    const b=await refresh()
    assert.equal(calls.length,2)
    assert.equal(b.clock.source,'balance')
    assert.ok(Math.abs(b.clock.offset+365000)<1500)
    assert.ok(Math.abs(Date.parse(b.updatedAt)-Date.now()+365000)<1500)
    await cfg('PUT',{networkClock:false,clockProbe:true})
    const saved=await cfg('GET')
    assert.equal(saved.settings.clockProbe,true)
    assert.equal(saved.clock.enabled,false)
    assert.equal((await cfg('POST',{action:'calibrateClock'})).checked,false)
    assert.equal(calls.length,2)
    await cfg('PUT',{networkClock:true,clockProbe:false})
    assert.equal((await cfg('POST',{action:'calibrateClock'})).checked,true)
    assert.equal(calls.at(-1)[1],'HEAD')
  } finally {globalThis.fetch=orig; h.cleanup(); await close()}
})

test('#312 账号登录与 API Key 两路都在余额和记账列表返回分币种钱包',async()=>{
  for (const withKey of [false,true]) {
    const account={getBalance:async()=>({status:'ready',value:[{currency:'CNY',balance:33}],bonusWallets:[{currency:'USD',balance:22}]})}
    const {h,web,close}=await bootReady({deepseekAccount:withKey?null:account,connection:{requestRejection:()=>null}})
    const orig=globalThis.fetch
    globalThis.fetch=async()=>Response.json({balance_infos:[{currency:'CNY',total_balance:'33'},{currency:'USD',total_balance:'22'}]})
    try {
      if(withKey) h.credentials.values.set('DEEPSEEK_API_KEY','test-wallet-key')
      const get=async path=>(await rawHttp(web.base,'GET','/dsh-whale/'+path+'.json')).json
      const balance=await get('balance')
      assert.equal(balance.ok,true,JSON.stringify(balance))
      assert.deepEqual(balance.wallets.map(w=>[w.currency,w.total]),[['CNY',33],['USD',22]])
      const model=(await get('api-models')).models.find(m=>m.builtin)
      assert.deepEqual(model.wallets,balance.wallets)
    } finally { globalThis.fetch=orig;h.cleanup();await close() }
  }
})

test('长图文提醒能写入并读回，超限返回 413 且保留旧内容', async () => {
  const {h,web,close}=await bootReady({connection:{requestRejection:()=>null}})
  try {
    const lines=Array.from({length:2},()=>({kind:'random',pool:Array.from({length:82},(_,i)=>({
      weight:i+1,parts:[{kind:'text',text:'带图随机语句 '+i},{kind:'image',id:'test-image'}]
    }))}))
    const put=body=>rawHttp(web.base,'PUT','/dsh-whale/usage-settings.json',{body})
    const local=await rawHttp(web.base,'POST','/dsh-whale/api-models.json',{body:{
      action:'save',model:{provider:'local',name:'test-local',matchIds:['test/local']}
    }})
    assert.ok(local.json.id,local.json.error)
    const item={lines,frameId:''}
    const saved=await put({turnCost:item,events:{question:item,approval:item},periodTip:{switch:item},
      modelSettings:{id:local.json.id,localTurn:item}})
    assert.equal(saved.status,200)
    for (const route of ['api-models','usage-settings','bubble']) {
      const res=await rawHttp(web.base,'POST','/dsh-whale/'+route+'.json',{body:{data:'x'.repeat(524288)}})
      assert.equal(res.status,413,route)
      assert.equal(res.json.ok,false)
      assert.match(res.json.error,/512 KiB/)
    }
    const s=(await rawHttp(web.base,'GET','/dsh-whale/usage-settings.json')).json.settings
    for (const cfg of [s.turnCost,s.events.question,s.events.approval,s.periodTip.switch,s.models[local.json.id].localTurn]) assert.deepEqual(cfg.lines,lines)
  } finally { h.cleanup();await close() }
})

test('凭据失败和配置原子替换失败不报成功、不新增模型、不破坏原文件',async()=>{
  const {h,web,close}=await bootReady({connection:{requestRejection:()=>null}})
  const rename=fs.renameSync
  const before=f=>fs.existsSync(f)?fs.readFileSync(f,'utf8'):null
  const file=n=>path.join(HOME,'whale-widget',n+'.json')
  const api=before(file('api')), bubble=before(file('bubble'))
  const save=body=>rawHttp(web.base,'POST','/dsh-whale/api-models.json',{body})
  try {
    for (const set of [async()=>false,async()=>{throw Error('offline')}]) {
      h.credentials.set=set
      const r=await save({action:'save',model:{provider:'deepseek',name:'rejected',keyRef:'REJECTED_TEST'},keyValue:'dummy'})
      assert.equal(r.status,400)
      assert.equal(r.json.keySaved,false)
      assert.equal(before(file('api')),api)
    }
    fs.renameSync=function(src,dst,...args){
      if ([file('api'),file('bubble')].includes(dst)) throw Object.assign(Error('disk full'),{code:'ENOSPC'})
      return rename(src,dst,...args)
    }
    const r=await save({action:'save',model:{provider:'local',name:'no-save',matchIds:['test/no-save']}})
    const b=await rawHttp(web.base,'PUT','/dsh-whale/bubble.json',{body:{items:[]}})
    for(const reply of [r,b]) {
      assert.equal(reply.status,500)
      assert.equal(reply.json.ok,false)
    }
    assert.equal(before(file('api')),api)
    assert.equal(before(file('bubble')),bubble)
    assert.ok(!fs.readdirSync(path.dirname(file('api'))).some(f=>/^(api|bubble)\.json\.tmp-/.test(f)))
  } finally { fs.renameSync=rename;h.cleanup();await close() }
})

test('迁移中断期间继续记账，重试、重启和追加事件不漏算或重复归档',async()=>{
  const dir=fs.mkdtempSync(path.join(tmpRoot,'retry-'))
  const original=process.env.DSH_HOME
  let ctx
  try {
    process.env.DSH_HOME=dir
    const plugin=await import('../lib/index.js?retry')
    const opts={plugin,connection:{requestRejection:()=>null}}
    const day=new Date().toISOString().slice(0,10)
    const write=(file,data)=>writeJson(path.join(dir,file),data)
    write('.dshw-usage.json',{date:day,events:[{tokens:20,ts:2,day}]})
    write('.dshw-usage-archive.json',{events:[{tokens:30,ts:1,day:'2022-02-01'}]})
    fs.writeFileSync(path.join(dir,'.dshw-bubble.json'),'{')
    ctx=await bootReady(opts)
    const get=async name=>(await rawHttp(ctx.web.base,'GET','/dsh-whale/'+name+'.json')).json
    const emit=(type,data)=>ctx.h.listeners['session/event'].forEach(fn=>fn({id:'retry'},{type,data}))
    function turn(turn){
      emit('assistant/message',{turn,usage:{inputTokens:10,outputTokens:5},message:{source:{model:'deepseek-chat'}}})
      emit('turn/end',{turn,reason:'stop'})
    }
    assert.equal((await get('migration')).migration.status,'failed')
    assert.equal((await get('token-usage')).all.total,50)
    turn(1)
    const ledger=path.join(dir,'whale-widget','usage.json')
    assert.equal(readJson(ledger).lifetime,undefined)
    assert.equal((await get('token-usage')).all.total,65)
    write('.dshw-bubble.json',{items:[]})
    for (let i=0;i<2;i++){
      const retry=await rawHttp(ctx.web.base,'POST','/dsh-whale/migration.json',{body:{action:'migrate'}})
      assert.equal(retry.json.ok,true)
      assert.equal(readJson(ledger).lifetime.all.total,65)
    }
    ctx.h.cleanup()
    await ctx.close()
    ctx=await bootReady(opts)
    assert.equal((await get('token-usage')).all.total,65)
    turn(2)
    assert.equal((await get('token-usage')).all.total,80)
  } finally {
    process.env.DSH_HOME=original
    if (ctx) {ctx.h.cleanup();await ctx.close()}
  }
})

await run({ name: 'host-routes' })
