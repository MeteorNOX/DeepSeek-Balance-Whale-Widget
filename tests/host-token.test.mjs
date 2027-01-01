// token 聚合契约测试：用真实 DSH_HOME（临时目录）+ 假 ctx 驱动 session/event，
// 验证 last-turn.json / token-usage.json 的 last / today / all 聚合口径。
// 口径：last = 最近结算轮（内存 lastTurn，含 usage 明细）；today/all 按账本 events（tokens=total、amount=cost）。
// reasoning ⊆ output，不重复计入 total；cacheWrite 计入 total（triage #369）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { recordWalletDelta } from '../lib/accounting.mjs'
import { withUsageLock } from '../lib/ledger-store.mjs'
import { test, run, installFatalHandlers, skip } from './harness.mjs'

installFatalHandlers()

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshw-token-'))
const HOME = path.join(tmpRoot, 'home')
fs.mkdirSync(HOME, { recursive: true })
process.env.DSH_HOME = HOME

function beijingDay(ts = Date.now()) { return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10) }
const TODAY = beijingDay()
const YESTERDAY = beijingDay(Date.now() - 86400000)
const HOUR = 3600 * 1000

// —— 预置账本：今日 3 条（两模型）+ 昨日 1 条，用于验证 today/all/byModel 聚合与日期过滤 ——
const SEED_TODAY = { total: 1800, amount: 0.75, chat: { total: 1500, amount: 0.5 }, reasoner: { total: 300, amount: 0.25 } }
const SEED_ALL = { total: 4800, amount: 2.25 }
const seedEvents = [
  { ts: Date.now() - 2 * HOUR, day: TODAY, model: 'deepseek-chat', cost: 0.42, tokens: 1000 },
  { ts: Date.now() - 1 * HOUR, day: TODAY, model: 'deepseek-chat', cost: 0.08, tokens: 500 },
  { ts: Date.now() - 30 * 60 * 1000, day: TODAY, model: 'deepseek-reasoner', cost: 0.25, tokens: 300 },
  { ts: Date.now() - 86400000, day: YESTERDAY, model: 'deepseek-chat', cost: 1.5, tokens: 3000 },
]
// v0.26：统一数据目录 whale-widget/usage.json
const ledgerFile = path.join(HOME, 'whale-widget', 'usage.json')
fs.mkdirSync(path.dirname(ledgerFile), { recursive: true })
fs.writeFileSync(ledgerFile, JSON.stringify({
  date: TODAY, lastBalance: null, todayUsage: 0, history: {}, events: seedEvents, accounting: { version: 1 },
}), 'utf8')

const hostMod = await import('../lib/index.js')
const apply = (hostMod.default && hostMod.default.apply) || hostMod.apply || hostMod.default

function bootHost() {
  const routes = []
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
  const webServer = {
    register(route) { routes.push(route); return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1) } },
    tapIndex() { return () => {} },
  }
  const services = { webServer, credentials, connection: { requestRejection: () => null } }
  const ctx = {
    webServer, credentials,
    get(name) { return services[name] === undefined ? null : services[name] },
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); return () => {} },
    logger: console,
  }
  const root = {
    effect: ctx.effect,
    inject(deps, cb) { cb(ctx) },
    on: ctx.on,
    get: ctx.get,
  }
  apply(root)
  return { routes, listeners, disposers, credentials, cleanup() { for (const d of disposers.splice(0).reverse()) { try { d() } catch { /* ignore */ } } } }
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
      if (!route) { res.statusCode = 404; res.end('no route: ' + u.pathname); return }
      await route.handler(req, res)
    } catch (err) {
      try { if (!res.headersSent) { res.statusCode = 500; res.setHeader('content-type', 'text/plain') } res.end('route error: ' + String((err && err.message) || err)) } catch { /* ignore */ }
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()) })
  const port = server.address().port
  return {
    base: `http://127.0.0.1:${port}`,
    async close() { try { server.closeAllConnections?.() } catch { /* ignore */ } await new Promise((r) => server.close(() => r())) },
  }
}

async function getJson(base, pathname) {
  const res = await fetch(base + pathname, { headers: { accept: 'application/json' } })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  assert.equal(res.status, 200, `${pathname} → HTTP ${res.status}: ${text.slice(0, 300)}`)
  assert.ok(json && typeof json === 'object', `${pathname} 应返回 JSON 对象: ${text.slice(0, 200)}`)
  return json
}

function approx(actual, expected, label) {
  assert.equal(typeof actual, 'number', `${label} 应为数字，实际 ${JSON.stringify(actual)}`)
  assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: 期望 ${expected}，实际 ${actual}`)
}

const h = bootHost()
const web = await startHostHttp(h.routes)

function emitSessionEvent(sessionId, type, data, time) {
  const fns = h.listeners['session/event'] || []
  assert.ok(fns.length > 0, 'host 应通过 ctx.on("session/event", ...) 订阅会话事件（用于 token 聚合）')
  for (const fn of fns) fn({ id: sessionId }, { type, data, time })
}

/** 模拟一轮 assistant/message + turn/end。 */
function emitTurn(sessionId, { turn, model, input = 0, cacheRead = 0, cacheWrite = 0, output = 0, reasoning = 0 }) {
  emitSessionEvent(sessionId, 'assistant/message', {
    turn,
    usage: { inputTokens: input, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: output, reasoningTokens: reasoning },
    message: { source: { model } },
  })
  emitSessionEvent(sessionId, 'turn/end', { turn, reason: 'stop' })
}

function expectShape(tokenKeys, obj, label) {
  for (const k of tokenKeys) {
    assert.ok(k in obj, `${label} 缺少字段 ${k}`)
    if (k === 'model') continue
    // currency 在 host 实际响应里是币种字符串（'CNY'），不是数字（见 160/173/214 行断言）；
    // 仅校验类型合理，不按数字口径。
    if (k === 'currency') {
      assert.ok(typeof obj[k] === 'string' || obj[k] === null, `${label}.currency 应为字符串或 null，实际 ${JSON.stringify(obj[k])}`)
      continue
    }
    if (typeof obj[k] !== 'number') assert.ok(obj[k] === null || obj[k] === 0, `${label}.${k} 应为 number 或 null，实际 ${JSON.stringify(obj[k])}`)
  }
}

const TOKEN_KEYS = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning', 'total', 'amount', 'currency']

test('token stats reuse unchanged ledger and detect external updates', async () => {
  const original = fs.readFileSync
  const bytes = original(ledgerFile)
  let reads = 0
  fs.readFileSync = function (file, ...args) {
    if (file === ledgerFile) reads++
    return original.call(this, file, ...args)
  }
  try {
    const get = () => getJson(web.base, '/dsh-whale/token-usage.json')
    const a = await get()
    const first = reads
    assert.deepEqual(await get(), a)
    assert.equal(reads, first)
    const copy = JSON.parse(bytes)
    copy.events.push({ day:TODAY, model:'extra', tokens:1234, cost:0 })
    fs.writeFileSync(ledgerFile, JSON.stringify(copy))
    assert.equal((await get()).all.total, a.all.total+1234)
    assert.ok(reads > first)
  } finally {
    fs.readFileSync = original
    fs.writeFileSync(ledgerFile, bytes)
  }
})

test('token-usage.json：初始结构稳定（last 空/today 按今日账本/all 全量/byModel 分模型）', async () => {
  const tu = await getJson(web.base, '/dsh-whale/token-usage.json')
  assert.equal(tu.ok, true, tu.error || 'ok 应为 true')
  assert.ok(typeof tu.note === 'string' && tu.note.length > 0, '应包含中文 note 说明口径')
  assert.ok(tu.last === null || typeof tu.last === 'object', 'last 应为 null 或对象')
  // today
  assert.ok(tu.today && typeof tu.today === 'object', '缺少 today')
  assert.equal(tu.today.date, TODAY, 'today.date 应为北京时间今日')
  assert.equal(tu.today.channels, 'all', 'today.channels 应为 "all"')
  expectShape(['total', 'amount', 'currency'], tu.today, 'today')
  assert.equal(tu.today.total, SEED_TODAY.total, 'today.total 应只汇总今日账本 tokens（不含昨日）')
  approx(tu.today.amount, SEED_TODAY.amount, 'today.amount')
  assert.equal(tu.today.currency, 'CNY')
  // byModel
  const bm = tu.today.byModel
  assert.ok(bm && typeof bm === 'object', 'today.byModel 应为对象')
  assert.equal(bm['deepseek-chat'].total, SEED_TODAY.chat.total, 'byModel[deepseek-chat].total')
  assert.equal(bm['deepseek-reasoner'].total, SEED_TODAY.reasoner.total, 'byModel[deepseek-reasoner].total')
  approx(bm['deepseek-chat'].amount, SEED_TODAY.chat.amount, 'byModel[deepseek-chat].amount')
  for (const k of ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning', 'total']) assert.ok(k in bm['deepseek-chat'], `byModel 缺字段 ${k}`)
  // all
  assert.ok(tu.all && typeof tu.all === 'object', '缺少 all')
  expectShape(['total', 'amount', 'currency'], tu.all, 'all')
  assert.equal(tu.all.total, SEED_ALL.total, 'all.total 应汇总全部账本 tokens')
  approx(tu.all.amount, SEED_ALL.amount, 'all.amount')
  assert.equal(tu.all.currency, 'CNY')
})

test('last-turn.json：无结算轮时结构稳定；一轮结束后新增 usage 明细、model 与聚合口径', async () => {
  const lf0 = await getJson(web.base, '/dsh-whale/last-turn.json')
  assert.equal(lf0.ok, true)

  // 第一轮：input 1000 + cacheRead 2000 + cacheWrite 300 + output 400（内含 reasoning 100）
  // total = input + cacheRead + cacheWrite + output = 3700；reasoning 不重复计。
  emitTurn('sess-A', { turn: 1, model: 'deepseek-chat', input: 1000, cacheRead: 2000, cacheWrite: 300, output: 400, reasoning: 100 })

  const lf = await getJson(web.base, '/dsh-whale/last-turn.json')
  assert.equal(lf.ok, true)
  assert.ok(lf.seq >= 1, 'seq 应递增')
  assert.equal(lf.turn, 1)
  assert.equal(lf.model, 'deepseek-chat', 'last-turn.json 应带 model')
  assert.ok(lf.usage && typeof lf.usage === 'object', 'last-turn.json 应带 usage 明细')
  assert.equal(lf.usage.input, 1000, 'usage.input')
  assert.equal(lf.usage.cacheRead, 2000, 'usage.cacheRead')
  assert.equal(lf.usage.cacheWrite, 300, 'usage.cacheWrite（#369 新增）')
  assert.equal(lf.usage.output, 400, 'usage.output')
  assert.equal(lf.usage.reasoning, 100, 'usage.reasoning')
  assert.equal(lf.usage.total, 3700, 'usage.total 应为 input+cacheRead+cacheWrite+output（reasoning 不重复计）')
  assert.equal(lf.tokens, 3700, '旧字段 tokens 应等于 usage.total')
  approx(lf.amount, lf.amount, 'amount')
  assert.ok(typeof lf.amount === 'number' && lf.amount > 0, '本轮 amount 应 > 0')
  assert.ok(typeof lf.ts === 'number' && lf.ts > 0, 'ts 应为时间戳')

  // token-usage.last 与 last-turn 一致
  const tu = await getJson(web.base, '/dsh-whale/token-usage.json')
  assert.ok(tu.last && typeof tu.last === 'object', '结算后 token-usage.last 应存在')
  assert.equal(tu.last.seq, lf.seq)
  assert.equal(tu.last.ts, lf.ts)
  assert.equal(tu.last.model, 'deepseek-chat')
  assert.equal(tu.last.input, 1000, 'last.input')
  assert.equal(tu.last.cacheRead, 2000, 'last.cacheRead')
  assert.equal(tu.last.cacheWrite, 300, 'last.cacheWrite')
  assert.equal(tu.last.output, 400, 'last.output')
  assert.equal(tu.last.reasoning, 100, 'last.reasoning')
  assert.equal(tu.last.total, 3700, 'last.total')
  approx(tu.last.amount, lf.amount, 'last.amount 应等于 last-turn.amount')
  assert.equal(tu.last.currency, 'CNY')

  // 账本已追加本轮事件：today/all 增量
  const led = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'))
  assert.equal(led.events.length, seedEvents.length + 1, 'turn/end 应向账本追加 1 条事件')
  const ev = led.events[led.events.length - 1]
  assert.equal(ev.model, 'deepseek-chat')
  assert.equal(ev.tokens, 3700, '账本事件 tokens 应为本轮 total')
  approx(ev.cost, lf.amount, '账本事件 cost 应为本轮 amount')
  assert.equal(ev.day, TODAY)

  assert.equal(tu.today.total, SEED_TODAY.total + 3700, 'today.total 应含本轮 tokens')
  approx(tu.today.amount, SEED_TODAY.amount + lf.amount, 'today.amount 应含本轮 amount')
  assert.equal(tu.today.byModel['deepseek-chat'].total, SEED_TODAY.chat.total + 3700, 'byModel[deepseek-chat].total 应含本轮')
  assert.equal(tu.all.total, SEED_ALL.total + 3700, 'all.total 应含本轮')
  approx(tu.all.amount, SEED_ALL.amount + lf.amount, 'all.amount 应含本轮')
})

test('多会话/多轮隔离：各自聚合、last 反映最后结算的会话轮次、seq 递增', async () => {
  emitSessionEvent('sess-A', 'session/title', {title:'整理文档'})
  emitSessionEvent('sess-B', 'session/title', {title:'修复界面'})
  emitSessionEvent('sess-B', 'tool/call', {name:'ask_user_question',callId:'p1'})
  // 会话 sess-B 第 1 轮（input 100 output 50）
  emitSessionEvent('sess-B', 'assistant/message', {
    turn: 1, usage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50, reasoningTokens: 20 },
    message: { source: { model: 'deepseek-reasoner' } },
  })
  // 尚未 turn/end：last 仍应是 sess-A 的 turn 1
  const before = await getJson(web.base, '/dsh-whale/token-usage.json')
  assert.equal(before.last.model, 'deepseek-chat', '未结算的新会话不应影响 last')
  assert.equal(before.last.total, 3700, '未结算的新会话不应改变 last.total')
  // 会话 sess-A 第 2 轮（input 10 output 20），先结算 A
  emitTurn('sess-A', { turn: 2, model: 'deepseek-chat', input: 10, output: 20, reasoning: 12 })
  const lfA = await getJson(web.base, '/dsh-whale/last-turn.json')
  assert.equal(lfA.sessionName, '整理文档')
  const pending = await getJson(web.base, '/dsh-whale/wait.json')
  assert.equal(pending.sessionName, '整理文档')
  assert.equal(pending.pending.sessionName, '修复界面')
  assert.equal(lfA.turn, 2, 'A 第 2 轮结算后 last 应为 turn 2')
  assert.equal(lfA.usage.total, 30, 'A 第 2 轮 total = 10+20')
  assert.equal(lfA.usage.reasoning, 12)
  const seqA = lfA.seq
  // 再结算 B 第 1 轮：last 应切到 B。
  // 注意：B 的 assistant/message(turn 1, input 100/output 50/reasoning 20) 已在第 234 行发过，
  // host 按 (session, turn) 聚合求和（多步轮次多次 assistant/message 要累加，旧基线亦然），
  // 所以这里只补 turn/end 结算，不能重复发 assistant/message（否则会重复计成 300）。
  emitSessionEvent('sess-B', 'turn/end', { turn: 1, reason: 'stop' })
  const lfB = await getJson(web.base, '/dsh-whale/last-turn.json')
  assert.equal(lfB.sessionName, '修复界面')
  assert.equal((await getJson(web.base, '/dsh-whale/wait.json')).pending, null)
  assert.equal(lfB.turn, 1, 'B 第 1 轮结算后 last 应为 B 的 turn 1（会话分桶不串账）')
  assert.equal(lfB.model, 'deepseek-reasoner')
  assert.equal(lfB.usage.total, 150, 'B total = 100+50（reasoning 不重复计）')
  assert.equal(lfB.seq, seqA + 1, 'seq 应逐轮递增')

  // 账本累计：seed(4) + A1 + A2 + B1 = 7 条
  const tu = await getJson(web.base, '/dsh-whale/token-usage.json')
  const led = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'))
  assert.equal(led.events.length, seedEvents.length + 3, '三轮结算应各追加 1 条事件')
  assert.equal(tu.today.total, SEED_TODAY.total + 3700 + 30 + 150, 'today.total 应累计三轮')
  assert.equal(tu.all.total, SEED_ALL.total + 3700 + 30 + 150, 'all.total 应累计三轮')
  assert.equal(tu.today.byModel['deepseek-reasoner'].total, SEED_TODAY.reasoner.total + 150, 'reasoner 今日累计')
  assert.equal(tu.today.byModel['deepseek-chat'].total, SEED_TODAY.chat.total + 3700 + 30, 'chat 今日累计')
  assert.equal(tu.last.model, 'deepseek-reasoner')
  assert.equal(tu.last.total, 150)
})

test('异常事件健壮性：缺 usage/缺 model/非数字字段/无 data 不崩溃、不污染聚合', async () => {
  const before = await getJson(web.base, '/dsh-whale/token-usage.json')
  const fns = h.listeners['session/event'] || []
  for (const fn of fns) {
    fn({ id: 'sess-C' }, { type: 'assistant/message', data: { turn: 1 } }) // 缺 usage
    fn({ id: 'sess-C' }, { type: 'assistant/message', data: null })
    fn(undefined, { type: 'turn/end', data: { turn: 9 } }) // 无 session id / 空聚合
    fn({ id: 'sess-C' }, { type: 'assistant/message', data: { turn: 'x', usage: {} } }) // 非法 turn
  }
  const after = await getJson(web.base, '/dsh-whale/token-usage.json')
  assert.equal(after.today.total, before.today.total, '畸形事件不应改变 today 聚合')
  assert.equal(after.all.total, before.all.total, '畸形事件不应改变 all 聚合')
  assert.equal(after.last.model, before.last.model, '畸形事件不应改写 last')
  const lf = await getJson(web.base, '/dsh-whale/last-turn.json')
  assert.equal(lf.ok, true)
})

test('系统通知：授权使用对应对话的标题，销毁后不残留', async () => {
  emitSessionEvent('sess-C', 'session/title', {title:'本地测试'})
  emitSessionEvent('sess-C', 'approval/asked', {id:'ok1'})
  emitSessionEvent('sess-A', 'session/title', {title:'另一对话'})
  const pending = async () => (await getJson(web.base, '/dsh-whale/wait.json')).pending
  assert.equal((await pending()).sessionName, '本地测试')
  for (const fn of h.listeners['session/disposed']) fn({id:'sess-C'})
  assert.equal(await pending(), null)
  emitSessionEvent('sess-C', 'approval/asked', {id:'ok2'})
  assert.equal((await pending()).sessionName, '')
})

test('消耗通知按会话计时，未轮询的主会话不被静音子智能体覆盖',async()=>{
  emitSessionEvent('main','session/title',{title:'主对话'})
  emitSessionEvent('main','turn/start',{turn:2},1000)
  for(const fn of h.listeners['subagent/start']) fn({id:'child'})
  emitSessionEvent('child','turn/start',{turn:1},1200)
  emitSessionEvent('main','assistant/message',{turn:2,usage:{inputTokens:20,cacheReadTokens:60,cacheWriteTokens:20,outputTokens:15},message:{source:{model:'deepseek-chat'}}})
  emitSessionEvent('main','turn/end',{turn:2},63500)
  const before=await getJson(web.base,'/dsh-whale/last-turn.json')
  assert.equal(before.durationMs,62500)
  assert.equal(before.usage.total,115)
  emitTurn('child',{turn:1,model:'deepseek-chat',input:10,output:50})
  assert.deepEqual(await getJson(web.base,'/dsh-whale/last-turn.json'),before)
  assert.equal((await getJson(web.base,'/dsh-whale/token-usage.json')).last.total,60)
})

test('本地模型按完整 ID 记节省，零消费也只发一条独立提示',async()=>{
  const post=postWidget
  const model={provider:'local',name:'测试本地',matchIds:['local/Qwen'],price:{miss:10,hit:1,out:20}}
  const created=await post('api-models',{model})
  assert.ok(created.ok,created.error)
  const id=created.models.find(m=>m.provider==='local').id
  assert.equal((await post('api-models',{model})).ok,false)
  assert.equal((await post('api-models',{model:{...model,matchIds:[]}})).ok,false)
  const write=patch=>post('usage-settings',{modelSettings:{id,localTurn:patch}})
  assert.ok((await write({on:true,systemNotify:true,ttlSec:8})).ok)
  assert.ok((await write({soundOn:true})).ok)
  const last=()=>getJson(web.base,'/dsh-whale/last-turn.json')
  const before=await last()
  emitTurn('local1',{turn:1,model:'LOCAL/qwen',input:1000,cacheRead:2000,cacheWrite:100,output:500,reasoning:20})
  const d=await last()
  assert.equal(d.seq,before.seq+1)
  assert.equal(d.localId,id)
  assert.equal(d.amount,0)
  assert.equal(d.saved,0.023)
  assert.equal(d.localTurn.systemNotify,true)
  assert.equal(d.localTurn.soundOn,true)
  assert.equal(d.localTurn.ttlSec,8)
  const saved=(await getJson(web.base,'/dsh-whale/api-models.json')).models.find(m=>m.id===id)
  assert.equal(saved.todaySaved,0.023)
  assert.equal(saved.todayUsage,0)
  emitSessionEvent('local1','assistant/message',{turn:2,message:{source:{model:'local/Qwen'}}})
  emitSessionEvent('local1','turn/end',{turn:2,reason:'stop'})
  assert.equal((await last()).saved,0)
  emitTurn('cloud',{turn:3,model:'deepseek-chat',input:200})
  assert.equal((await last()).localId,undefined)
  const about=await getJson(web.base,'/dsh-whale/about.json')
  assert.equal(about.catalog.local,1)
  assert.ok(about.mods.some(m=>m.needsDesktop && m.found))
  assert.ok(about.build.components.every(c=>c.found))
  assert.equal(about.plugin.packageVersion,about.version)
  assert.ok(!JSON.stringify(about).includes('local/Qwen'))
})

// auth fence：host 未导出纯函数时如实记为未测（HTTP 层已在 host-routes.test.mjs 用真实请求覆盖）。
const authExports = ['selfRejection', 'writeRejection', 'requestRejection', 'createAuthFence', 'authFence', 'hostFence']
  .filter((n) => typeof hostMod[n] === 'function')
if (authExports.length === 0) {
  skip('auth fence 纯函数单测', 'lib/index.js 未导出纯函数（selfRejection/writeRejection 等）；已在 host-routes.test.mjs 用真实 HTTP 请求覆盖 Host/Origin/cross-site/非本机写/无栅栏/栅栏抛错')
} else {
  test('auth fence 纯函数已导出（' + authExports.join(',') + '）', () => {
    assert.ok(authExports.length > 0)
  })
}

async function postWidget(path,body) {
  const r=await fetch(web.base+'/dsh-whale/'+path+'.json',{method:'POST',headers:{'Content-Type':'application/json',Origin:web.base},body:JSON.stringify(body)})
  return r.json()
}

test('#350 同一轮只有一个客户端可以领取通知，过期请求不影响新一轮',async()=>{
  const last=()=>getJson(web.base,'/dsh-whale/last-turn.json')
  const claim=claimSeq=>postWidget('last-turn',{claimSeq})
  const {seq,claimNotice}=await last()
  assert.equal(claimNotice,true)
  assert.equal((await claim(seq+1)).claimed,false)
  const replies=await Promise.all([claim(seq),claim(seq),claim(seq)])
  assert.equal(replies.filter(r=>r.claimed).length,1)
  assert.equal((await claim(seq)).claimed,false)
  emitTurn('more',{turn:4,model:'deepseek-chat',input:100})
  assert.equal((await claim(seq)).claimed,false)
  assert.equal((await claim((await last()).seq)).claimed,true)
})

test('#398 部分钱包读数恢复时只冲回最近一次下跌，保留历史消费和充值前的消费',()=>{
  const cur={delta:0}
  for(const v of [305,300,0,298]) recordWalletDelta(cur,v)
  assert.equal(cur.delta,7)
  for(const v of [450,447]) recordWalletDelta(cur,v)
  assert.equal(cur.delta,10)
})

test('#397 第三方返回消息但不提供 usage 时仍能领取结束音，不伪造明细',async()=>{
  const last=()=>getJson(web.base,'/dsh-whale/last-turn.json')
  const {seq}=await last()
  const count=JSON.parse(fs.readFileSync(ledgerFile)).events.length
  emitSessionEvent('no-usage','assistant/message',{turn:1,message:{source:{provider:'gateway',model:'unknown'}}})
  emitSessionEvent('no-usage','turn/end',{turn:1})
  const event=await last()
  assert.equal(event.seq,seq+1)
  assert.equal(event.soundOnly,true)
  assert.equal((await postWidget('last-turn',{claimSeq:event.seq})).claimed,true)
  assert.equal((await postWidget('last-turn',{claimSeq:event.seq})).claimed,false)
  assert.equal(JSON.parse(fs.readFileSync(ledgerFile)).events.length,count)
})

test('未额外绑定账号时 deepseek-official 会推送非零金额和 token 统计',async()=>{
  const last=()=>getJson(web.base,'/dsh-whale/last-turn.json')
  const {seq}=await last()
  const finish=provider=>{
    const message={source:{provider,model:'deepseek-flash'}}
    emitSessionEvent('flash-dsh','assistant/message',{turn:1,message,usage:{inputTokens:300,outputTokens:80}})
    emitSessionEvent('flash-dsh','turn/end',{turn:1})
  }
  finish('deepseek-official-proxy')
  const remote=await last()
  assert.equal(remote.seq,seq+1)
  assert.equal(remote.amount,0)
  assert.equal(remote.soundOnly,true)
  finish('deepseek-official')
  const next=await last()
  assert.equal(next.seq,seq+2)
  assert.equal(next.soundOnly,undefined)
  assert.ok(next.amount>0)
  assert.equal(next.tokens,380)
  const token=await getJson(web.base,'/dsh-whale/token-usage.json')
  assert.equal(token.last.amount,next.amount)
  assert.equal(token.last.total,380)
})

test('#271 #369 按来源拆分同名模型，本地不计费，缓存写入按同一渠道的输入价计算',async()=>{
  async function add(provider,matchIds,price) {
    const result=await postWidget('api-models',{model:{provider,name:matchIds[0],matchIds,price}})
    assert.ok(result.ok,result.error)
    return result.id
  }
  const local=await add('local',['deepseek-r1:7b'],{miss:5})
  const broad=await add('anthropic',['deepseek','claude'],{miss:100})
  const relay=await add('openai',['relay::deepseek-r1:7b','claude-fable-5-1'],{cur:'USD',rate:7,hit:0.25,miss:10,out:50})
  const usage=(provider,model,data)=>emitSessionEvent('mixed','assistant/message',{turn:1,usage:data,message:{source:{provider,model}}})
  const end=()=>emitSessionEvent('mixed','turn/end',{turn:1})
  const last=()=>getJson(web.base,'/dsh-whale/last-turn.json')
  const events=()=>JSON.parse(fs.readFileSync(ledgerFile)).events
  const {seq}=await last()
  usage('local-ollama','deepseek-r1:8b',{inputTokens:200})
  end()
  assert.equal(events().at(-1).cost,0)
  assert.equal(events().at(-1).tokens,200)
  assert.equal((await last()).seq,seq)
  usage('relay','deepseek-r1:7b',{inputTokens:1000})
  usage('LM Studio','deepseek-r1:7b',{inputTokens:2000})
  end()
  const rows=events().slice(-2)
  assert.deepEqual(rows.map(e=>[e.provider,e.cost,e.tokens]),[['relay',.07,1000],['lm studio',0,2000]])
  assert.equal((await last()).localId,undefined)
  const mixed=await last()
  assert.equal(mixed.amount,.07)
  assert.equal(mixed.provider,'relay')
  const daily=await getJson(web.base,'/dsh-whale/usage-records.json')
  assert.deepEqual(daily.today.models.filter(m=>m.model==='deepseek-r1:7b').map(m=>[m.provider,m.cost]),[['relay',.07],['lm studio',0]])
  usage('opencode','claude-fable-5-1',{uncachedInputTokens:4,cacheWriteTokens:15588,outputTokens:36})
  end()
  assert.equal((await last()).tokens,15628)
  assert.ok(Math.abs((await last()).amount-(15592*10+36*50)*7/1e6)<1e-8)
  usage('other','unknown',{inputTokens:20})
  end()
  assert.equal(events().at(-1).cost,0)
  const gateway=await add('local',['home::qwen3:8b'],{miss:10})
  usage('home','qwen3:8b',{inputTokens:300})
  end()
  assert.equal((await last()).localId,gateway)
  const byId=JSON.parse(fs.readFileSync(path.join(path.dirname(ledgerFile),'api.json'))).usage
  assert.equal(byId[gateway].saved,.003)
  assert.equal(byId[local].eventTokens,2000)
  assert.equal(byId[local].saved,.01)
  assert.equal(byId[relay].eventTokens,16628)
  assert.ok(!byId[broad]?.eventTokens)
})

test('DSH deepseek-official 官方 Flash 按内置价格结算，能领取本轮通知且不被中转泛匹配抢走',async()=>{
  const last=()=>getJson(web.base,'/dsh-whale/last-turn.json')
  const {seq}=await last()
  function finish(provider,turn){
    const message={source:{provider,model:'deepseek-flash'}}
    emitSessionEvent('official-source','assistant/message',{turn,message,usage:{
      uncachedInputTokens:292,cacheReadTokens:31232,outputTokens:10
    }})
    emitSessionEvent('official-source','turn/end',{turn})
  }
  finish('deepseek-official',1)
  const result=await last()
  assert.equal(result.seq,seq+1)
  assert.equal(result.provider,'deepseek-official')
  assert.equal(result.tokens,31534)
  const estimate=(292+31232*.02+10*4)/1e6
  assert.ok([estimate,estimate*2].some(n=>Math.abs(n-result.amount)<1e-8))
  const row=JSON.parse(fs.readFileSync(ledgerFile)).events.at(-1)
  assert.equal(row.cost,result.amount)
  assert.equal(row.provider,result.provider)
  assert.equal((await postWidget('last-turn',{claimSeq:result.seq})).claimed,true)
  assert.equal((await postWidget('last-turn',{claimSeq:result.seq})).claimed,false)
  finish('deepseek',2)
  assert.equal((await last()).seq,seq+2)
})

test('#400 DSH deepseek-account 账号登录按官方 Flash 结算，保留原始 provider 并领取本轮通知',async()=>{
  const last=()=>getJson(web.base,'/dsh-whale/last-turn.json')
  const {seq}=await last()
  const message={source:{provider:'deepseek-account',model:'deepseek-flash'}}
  emitSessionEvent('account-source','assistant/message',{turn:1,message,usage:{
    uncachedInputTokens:292,cacheReadTokens:31232,outputTokens:10
  }})
  emitSessionEvent('account-source','turn/end',{turn:1})
  const result=await last()
  assert.equal(result.seq,seq+1)
  assert.equal(result.provider,'deepseek-account')
  assert.equal(result.tokens,31534)
  const estimate=(292+31232*.02+10*4)/1e6
  assert.ok([estimate,estimate*2].some(n=>Math.abs(n-result.amount)<1e-8))
  const row=JSON.parse(fs.readFileSync(ledgerFile)).events.at(-1)
  assert.equal(row.provider,'deepseek-account')
  assert.equal(row.cost,result.amount)
  assert.ok(row.cost>0)
  const token=await getJson(web.base,'/dsh-whale/token-usage.json')
  assert.equal(token.last.amount,result.amount)
  assert.equal(token.last.total,31534)
  assert.equal((await postWidget('last-turn',{claimSeq:result.seq})).claimed,true)
  assert.equal((await postWidget('last-turn',{claimSeq:result.seq})).claimed,false)
})

test('#204 轮询间隔内的完成记录按序返回，旧轮次也可单独领取一次',async()=>{
  const last=q=>getJson(web.base,'/dsh-whale/last-turn.json'+q)
  const {seq}=await last('')
  emitTurn('session-A',{turn:1,model:'deepseek-chat',input:200})
  emitTurn('session-B',{turn:2,model:'deepseek-chat',input:400})
  const result=await last('?since='+seq)
  assert.equal(result.seq,seq+2)
  assert.deepEqual(result.events.map(e=>[e.seq,e.tokens]),[[seq+1,200],[seq+2,400]])
  assert.equal((await last('?since='+(seq+1))).events.length,1)
  assert.deepEqual((await last('?since='+(seq+2))).events,[])
  for (const claimSeq of [seq+2,seq+1]) {
    const claim=()=>postWidget('last-turn',{claimSeq})
    assert.equal((await Promise.all([claim(),claim()])).filter(r=>r.claimed).length,1)
  }
  assert.deepEqual((await last('?since='+seq+'&fresh=1')).events,[])
  assert.equal((await last('?since='+seq)).events.length,2)
})
test('#204 同名授权跨会话互不覆盖，提问按调用清除，窗口间共享领取状态',async()=>{
  const pending=async()=>(await getJson(web.base,'/dsh-whale/wait.json')).pendings.filter(w=>w.session.startsWith('wait-'))
  for(const sid of ['wait-A','wait-B']) {
    emitSessionEvent(sid,'session/title',{title:sid})
    emitSessionEvent(sid,'approval/asked',{id:'shared',turn:4})
  }
  const both=await pending()
  assert.deepEqual(both.map(w=>w.sessionName),['wait-A','wait-B'])
  assert.notEqual(both[0].key,both[1].key)
  const claim=()=>postWidget('wait',{claimWait:both[0].key})
  assert.equal((await Promise.all([claim(),claim()])).filter(r=>r.claimed).length,1)
  emitSessionEvent('wait-B','approval/resolved',{id:'shared'})
  emitSessionEvent('wait-A','tool/call',{name:'ask_user_question',callId:'q'})
  assert.deepEqual((await pending()).map(w=>[w.kind,w.claimed]),[['approval',true],['question',false]])
  emitSessionEvent('wait-A','tool/result',{callId:'q'})
  assert.deepEqual((await pending()).map(w=>w.sessionName),['wait-A'])
  emitSessionEvent('wait-A','turn/end',{turn:3})
  assert.equal((await pending()).length,1)
  emitSessionEvent('wait-A','turn/end',{turn:4})
  assert.deepEqual(await pending(),[])
})

test('#275 异常退出的进程可回收锁，仍存活的进程不会因时间过长丢锁',()=>{
  const dir=path.dirname(ledgerFile),lock=ledgerFile+'.lock'
  const mod=new URL('../lib/ledger-store.mjs',import.meta.url).href
  execFileSync(process.execPath,['--input-type=module','-e',
    'import {withUsageLock} from '+JSON.stringify(mod)+';withUsageLock('+JSON.stringify(dir)+',()=>process.exit(0))'
  ],{windowsHide:true})
  assert.ok(fs.existsSync(lock))
  withUsageLock(dir,()=>{
    const t=new Date(Date.now()-60000)
    fs.utimesSync(lock,t,t)
    assert.throws(()=>withUsageLock(dir,()=>assert.fail('不应取得锁')),/账本正忙/)
  })
  assert.ok(!fs.existsSync(lock))
})

test('#275 账本替换失败时保留原件，恢复写入后自动重试一次',async()=>{
  const original=fs.renameSync,before=fs.readFileSync(ledgerFile)
  try{
    fs.renameSync=function(src,dst){
      if(dst===ledgerFile) throw Object.assign(new Error('写入失败'),{code:'EIO'})
      return original(src,dst)
    }
    emitTurn('retry',{turn:1,model:'deepseek-chat',input:123})
    assert.deepEqual(fs.readFileSync(ledgerFile),before)
  }finally{fs.renameSync=original}
  const folder=path.join(path.dirname(ledgerFile),'pending-turns')
  assert.equal(fs.readdirSync(folder).length,1)
  for(let i=0;i<40 && fs.readdirSync(folder).length;i++) await new Promise(resolve=>setTimeout(resolve,50))
  const entries=JSON.parse(fs.readFileSync(ledgerFile)).events
  assert.equal(entries.length,JSON.parse(before).events.length+1)
  assert.equal(entries.at(-1).tokens,123)
  assert.deepEqual(fs.readdirSync(folder),[])
})

test('#275 隔离损坏的待写文件，其他轮次照常记入',()=>{
  const folder=path.join(path.dirname(ledgerFile),'pending-turns')
  const file='00000000-0000-0000-0000-000000000000.json'
  fs.writeFileSync(path.join(folder,file),'[')
  emitTurn('bad-batch',{turn:1,model:'deepseek-chat',input:125})
  assert.equal(JSON.parse(fs.readFileSync(ledgerFile)).events.at(-1).tokens,125)
  const names=fs.readdirSync(folder)
  assert.equal(names.length,1)
  assert.ok(names[0].startsWith(file+'.corrupt-'))
  assert.equal(fs.readFileSync(path.join(folder,names[0]),'utf8'),'[')
  fs.unlinkSync(path.join(folder,names[0]))
})

test('#275 锁被占用时暂存整轮，重启后提交一次，重复回放不另记',async()=>{
  const dir=path.dirname(ledgerFile)
  const folder=path.join(dir,'pending-turns'),lock=ledgerFile+'.lock'
  const before=fs.readFileSync(ledgerFile)
  fs.writeFileSync(lock,'busy')
  try{
    for(const model of ['deepseek-chat','deepseek-reasoner']){
      emitSessionEvent('busy','assistant/message',{turn:9,usage:{inputTokens:42},message:{source:{model}}})
    }
    emitSessionEvent('busy','turn/end',{turn:9})
    assert.deepEqual(fs.readFileSync(ledgerFile),before)
  }finally{fs.unlinkSync(lock)}
  const names=fs.readdirSync(folder)
  assert.equal(names.length,1)
  const f=path.join(folder,names[0]),pending=fs.readFileSync(f)
  assert.equal(JSON.parse(pending).length,2)
  h.cleanup()
  const reload=()=>{const h2=bootHost();h2.cleanup();return JSON.parse(fs.readFileSync(ledgerFile)).events}
  const entries=reload()
  assert.equal(entries.length,JSON.parse(before).events.length+2)
  assert.deepEqual(entries.slice(-2).map(e=>e.tokens),[42,42])
  const sum=()=>JSON.parse(fs.readFileSync(ledgerFile)).lifetime.all.total
  assert.equal(sum(),JSON.parse(before).lifetime.all.total+84)
  fs.writeFileSync(f,pending)
  assert.deepEqual(reload(),entries)
  assert.equal(sum(),JSON.parse(before).lifetime.all.total+84)
  assert.deepEqual(fs.readdirSync(folder),[])
})

test('永久累计：90 天与两万条同时归档，跨文件去重，今日、累计和模型明细在重启后不缩水',()=>{
  const home=path.dirname(ledgerFile), archive=path.join(home,'usage-archive.json')
  const old={day:'2000-01-01',ts:946684800000,tokens:72,model:'old',cost:0.25}
  const recent=Array.from({length:20002},(_,i)=>({day:TODAY,ts:Date.now()-30000+i,tokens:3,input:1,output:2,reasoning:1,model:'test',cost:0.0001}))
  fs.writeFileSync(ledgerFile,JSON.stringify({date:TODAY,events:[old,...recent]}))
  fs.writeFileSync(archive,JSON.stringify({events:[{...old,ts:old.ts-1},old]}))
  const pending=path.join(home,'pending-turns')
  fs.mkdirSync(pending,{recursive:true})
  fs.writeFileSync(path.join(pending,'00000000-0000-0000-0000-000000000001.json'),JSON.stringify([{...recent[0],ts:Date.now()}]))
  for(let i=0;i<2;i++){
    const host=bootHost()
    host.cleanup()
    const {events,lifetime:l}=JSON.parse(fs.readFileSync(ledgerFile))
    assert.equal(events.length,20000)
    assert.equal(l.all.total,20003*3+144)
    assert.equal(l.all.unclassified,144)
    assert.equal(l.daily[TODAY].total,20003*3)
    assert.equal(l.all.byModel.test.reasoning,20003)
    assert.equal(l.all.amount,2.5003)
    assert.equal(l.migration.overlap,1)
    assert.equal(l.indexed,events.length)
    if(i===0)fs.writeFileSync(archive,JSON.stringify({events:[]}))
  }
  assert.ok(fs.existsSync(archive+'.before-lifetime.bak'))
})

test('损坏的归档不被覆盖，新用量仍可写入，修复后可以重新迁移',async()=>{
  const root=path.dirname(ledgerFile), archive=path.join(root,'usage-archive.json')
  fs.writeFileSync(archive,'broken')
  const old={day:'2001-01-01',ts:978307200000,tokens:60}
  fs.writeFileSync(ledgerFile,JSON.stringify({date:TODAY,events:[old]}))
  const pending=path.join(root,'pending-turns','00000000-0000-0000-0000-000000000002.json')
  fs.writeFileSync(pending,JSON.stringify([{ts:Date.now(),day:TODAY,tokens:2}]))
  bootHost().cleanup()
  assert.equal(fs.readFileSync(archive,'utf8'),'broken')
  const ledger=JSON.parse(fs.readFileSync(ledgerFile))
  assert.equal(ledger.events.length,2)
  assert.equal(ledger.lifetime,undefined)
  fs.writeFileSync(archive,JSON.stringify({events:[{...old,ts:old.ts-1}]}))
  bootHost().cleanup()
  assert.equal(JSON.parse(fs.readFileSync(ledgerFile)).lifetime.all.total,122)
})

await run({ name: 'host-token' })
// 清理：结束时关 server（run 前 await 已保证全部测试执行完）
await web.close()
try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
