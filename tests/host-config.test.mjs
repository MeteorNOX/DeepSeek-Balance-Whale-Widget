// lib/config.mjs：size / bubble / api 归一化与合并（保留未知字段、默认值、部分更新语义）。
import assert from 'node:assert/strict'
import { test, run, installFatalHandlers } from './harness.mjs'

installFatalHandlers()
const cfg = await import('../lib/config.mjs')
const {
  normalizeSizeConfig, mergeSizeConfig,
  normalizeBubbleConfig, mergeBubbleConfig,
  normalizeApiModel, mergeApiModel, normalizeApiRegistry,
  USAGE_SETTINGS_DEFAULTS, normalizeUsageSettings, mergeUsageSettings,
} = cfg

function snapshot(v) { return JSON.parse(JSON.stringify(v)) }

/* ------------------------------ size ------------------------------ */

test('normalizeSizeConfig：空对象补默认 opacity/durationDefaultMs/mods', () => {
  const r = normalizeSizeConfig({})
  assert.equal(r.opacity, 1)
  assert.equal(r.durationDefaultMs, 5000)
  assert.equal(r.turnCostCloseMs,0)
  assert.equal(r.soundSet,'duck')
  assert.equal(normalizeSizeConfig({soundSet:''}).soundSet,'duck')
  assert.equal(normalizeSizeConfig({soundSet:'pet'}).soundSet,'pet')
  assert.equal(r.vol,0.05)
  assert.ok(r.mods && typeof r.mods === 'object')
  assert.deepEqual(r.mods.enabled, {'typing-hands':true,'desktop-mode':true,'audio-beat':false})
  assert.deepEqual(r.mods.settings, {})
})

test('normalizeSizeConfig：保留未知顶层键与已有字段，codexStatsOn 键保留（不再使用但不删）', () => {
  const r = normalizeSizeConfig({
    scale: 1.4, bubbleOn: false, vol: 0.5, codexStatsOn: true,
    unknownTop: 'keep', nested: { a: 1, b: [1, 2] }, opacity: 0.8, durationDefaultMs: 3000,
  })
  assert.equal(r.scale, 1.4)
  assert.equal(r.bubbleOn, false)
  assert.equal(r.vol, 0.5)
  assert.equal(r.codexStatsOn, true)
  assert.equal(r.unknownTop, 'keep')
  assert.deepEqual(r.nested, { a: 1, b: [1, 2] })
  assert.equal(r.opacity, 0.8)
  assert.equal(r.durationDefaultMs, 3000)
})

test('normalizeSizeConfig：opacity 夹到 0.2–1.0；durationDefaultMs 非负且 0 保留', () => {
  assert.equal(normalizeSizeConfig({ opacity: 0.05 }).opacity, 0.2)
  assert.equal(normalizeSizeConfig({ opacity: 0 }).opacity, 0.2)
  assert.equal(normalizeSizeConfig({ opacity: 9 }).opacity, 1)
  assert.equal(normalizeSizeConfig({ opacity: -3 }).opacity, 0.2)
  assert.equal(normalizeSizeConfig({ opacity: NaN }).opacity, 1)
  assert.equal(normalizeSizeConfig({ opacity: 'nope' }).opacity, 1)
  assert.equal(normalizeSizeConfig({ durationDefaultMs: 0 }).durationDefaultMs, 0)
  assert.equal(normalizeSizeConfig({ durationDefaultMs: 1234 }).durationDefaultMs, 1234)
  const neg = normalizeSizeConfig({ durationDefaultMs: -10 }).durationDefaultMs
  assert.ok(Number.isFinite(neg) && neg >= 0, `durationDefaultMs 应非负，实际 ${neg}`)
})

test('normalizeSizeConfig：mods 结构（enabled/settings）保留未知嵌套键', () => {
  const r = normalizeSizeConfig({
    mods: { enabled: { 'sample-pulse': true }, settings: { 'sample-pulse': { intensity: 0.4 }, extraMod: { a: 1 } }, customModsField: 'keep' },
  })
  assert.equal(r.mods.enabled['sample-pulse'], true)
  assert.equal(r.mods.settings['sample-pulse'].intensity, 0.4)
  assert.deepEqual(r.mods.settings.extraMod, { a: 1 })
  assert.equal(r.mods.customModsField, 'keep', 'mods 内未知字段应保留')
})

test('mergeSizeConfig：部分更新沿用已有值、未知顶层/嵌套键保留、mods 深合并、不改入参', () => {
  const base = {
    scale: 1.2, opacity: 0.8, durationDefaultMs: 6000,
    mods: { enabled: { a: true }, settings: { a: { x: 1 } }, customMods: 'keep' },
    unknownTop: 'keep', nested: { a: 1, b: 2 }, bubbleOn: true,
  }
  const baseSnap = snapshot(base)
  const out = mergeSizeConfig(base, { scale: 1.6, mods: { enabled: { b: true } }, newUnknown: 'added' })
  assert.equal(out.scale, 1.6)
  assert.equal(out.opacity, 0.8, 'patch 未给 opacity 应沿用当前值')
  assert.equal(out.durationDefaultMs, 6000, 'patch 未给 durationDefaultMs 应沿用当前值')
  assert.equal(out.bubbleOn, true)
  assert.equal(out.unknownTop, 'keep')
  assert.equal(out.newUnknown, 'added')
  assert.deepEqual(out.nested, { a: 1, b: 2 })
  assert.equal(out.mods.enabled.a, true, 'mods.enabled 应深合并保留 a')
  assert.equal(out.mods.enabled.b, true, 'mods.enabled 应合入 b')
  assert.deepEqual(out.mods.settings, { a: { x: 1 } }, 'patch 未给 mods.settings 时应保留')
  assert.equal(out.mods.customMods, 'keep', 'mods 内未知字段应保留')
  assert.deepEqual(base, baseSnap, 'mergeSizeConfig 不应修改入参')
})

test('mergeSizeConfig：patch 显式值覆盖（含 false/0）与越界归一化', () => {
  const out = mergeSizeConfig({ opacity: 0.9, durationDefaultMs: 4000, scale: 1, bubbleOn: true }, { opacity: 0.3, durationDefaultMs: 0, bubbleOn: false })
  assert.equal(out.opacity, 0.3)
  assert.equal(out.durationDefaultMs, 0)
  assert.equal(out.bubbleOn, false)
  const clamped = mergeSizeConfig({ opacity: 0.9 }, { opacity: 5 })
  assert.equal(clamped.opacity, 1)
})

/* ------------------------------ bubble ------------------------------ */

function sampleBubble() {
  return {
    v: 2,
    items: [
      {
        id: 'it1', kind: 'custom', name: '自定义A', durationMs: 2500, unknownItemField: 'keep',
        modules: [{ type: 'mysteryModule', foo: 'bar', nested: { x: 1 } }, { type: 'text', text: 'hi' }],
      },
      {
        id: 'it2', kind: 'choice',
        options: [
          { w: 1, item: { kind: 'custom', modules: [{ type: 'text', text: 'o1' }], durationMs: 1000 } },
          { w: 1, item: { kind: 'custom', modules: [{ type: 'text', text: 'o2' }] } },
          { w: 2, item: { kind: 'custom', modules: [{ type: 'text', text: 'o3' }] } },
          { w: 3, item: { kind: 'custom', modules: [{ type: 'text', text: 'o4' }] } },
        ],
      },
      {
        id: 'it3', kind: 'random', durationMs: 0,
        entries: [
          { w: 2, durationMs: 800, item: { kind: 'custom', modules: [{ type: 'text', text: 'r1' }], frameId: 'frame_classic' } },
          { w: 1, item: { kind: 'normal', modules: [{ type: 'token', scope: 'today', showCost: true, showBreakdown: true }] } },
        ],
      },
      { id: 'it4', kind: 'random' },
      { id: 'it5', kind: 'normal', modules: [{ type: 'text', text: 'old' }], frameId: 'frame_classic', frameOverride: { big: { bgOn: true, bg: '#fff' } } },
    ],
    lib: [{ id: 'lib1', kind: 'custom', modules: [{ type: 'text', text: 'lib' }], unknownLibField: 'keep' }],
    frames: [{ id: 'f1', name: '自定义框', slots: { big: { paint: { bgOn: true, bg: '#123456' } } } }],
    defaultFrameId: 'f1',
    tapAdvance: false,
    unknownTop: { deep: true },
  }
}

test('normalizeBubbleConfig：补 v:2，保留未知字段/未知模块/旧随机结构/choice 全量 options', () => {
  const src = sampleBubble()
  delete src.v
  const snap = snapshot(src)
  const r = normalizeBubbleConfig(src)
  assert.equal(r.v, 2)
  assert.equal(r.unknownTop.deep, true)
  assert.equal(r.items.length, 5)
  assert.equal(r.items[0].unknownItemField, 'keep')
  assert.equal(r.items[0].durationMs, 2500)
  const mystery = r.items[0].modules[0]
  assert.equal(mystery.type, 'mysteryModule')
  assert.equal(mystery.foo, 'bar')
  assert.deepEqual(mystery.nested, { x: 1 })
  const choice = r.items[1]
  assert.equal(choice.kind, 'choice')
  assert.equal(choice.options.length, 4, 'choice 选项不得被截断（#263）')
  assert.equal(choice.options[3].item.modules[0].text, 'o4')
  assert.equal(choice.options[0].item.durationMs, 1000)
  const rnd = r.items[2]
  assert.equal(rnd.kind, 'random')
  assert.equal(rnd.durationMs, 0)
  assert.equal(rnd.entries.length, 2)
  assert.equal(rnd.entries[0].w, 2)
  assert.equal(rnd.entries[0].durationMs, 800)
  assert.equal(rnd.entries[0].item.frameId, 'frame_classic')
  assert.equal(rnd.entries[1].item.modules[0].type, 'token')
  assert.equal(rnd.entries[1].item.modules[0].scope, 'today')
  assert.equal(rnd.entries[1].item.modules[0].showCost, true)
  assert.equal(rnd.entries[1].item.modules[0].showBreakdown, true)
  assert.equal(r.items[3].kind, 'random', '旧 {kind:random} 无 entries 兼容保留')
  assert.equal(r.items[4].frameId, 'frame_classic')
  assert.equal(r.items[4].frameOverride.big.bg, '#fff')
  assert.equal(r.lib[0].unknownLibField, 'keep')
  assert.equal(r.frames.length, 1)
  assert.equal(r.defaultFrameId, 'f1')
  assert.equal(r.tapAdvance, false)
  assert.deepEqual(src, snap, 'normalizeBubbleConfig 不应修改入参')
})

test('normalizeBubbleConfig：items/lib 为空数组时保持空（用户可清空，不塞默认）', () => {
  const r = normalizeBubbleConfig({ v: 2, items: [], lib: [] })
  assert.equal(r.v, 2)
  assert.deepEqual(r.items, [])
  assert.deepEqual(r.lib, [])
})

test('mergeBubbleConfig：部分字段更新沿用当前 frames/defaultFrameId/tapAdvance/lib 与未知顶层键', () => {
  const current = sampleBubble()
  const snap = snapshot(current)
  const newItems = [{ id: 'new1', kind: 'custom', modules: [{ type: 'text', text: 'new' }], durationMs: 1200 }]
  const out = mergeBubbleConfig(current, { items: newItems })
  assert.deepEqual(out.items, newItems)
  assert.equal(out.v, 2)
  assert.deepEqual(out.frames, current.frames, 'patch 未给 frames 应沿用当前')
  assert.equal(out.defaultFrameId, 'f1', 'patch 未给 defaultFrameId 应沿用当前')
  assert.equal(out.tapAdvance, false, 'patch 未给 tapAdvance 应沿用当前')
  assert.deepEqual(out.lib, current.lib, 'patch 未给 lib 应沿用当前')
  assert.deepEqual(out.unknownTop, { deep: true })
  assert.deepEqual(current, snap, 'mergeBubbleConfig 不应修改入参')
})

test('mergeBubbleConfig：显式 items:[]/lib:[] 清空生效；显式 tapAdvance/frames 覆盖', () => {
  const current = sampleBubble()
  const cleared = mergeBubbleConfig(current, { items: [], lib: [] })
  assert.deepEqual(cleared.items, [])
  assert.deepEqual(cleared.lib, [])
  assert.deepEqual(cleared.frames, current.frames)
  const frames2 = [{ id: 'f2', name: '新框', slots: { big: { paint: { bgOn: false } } } }]
  const out = mergeBubbleConfig(current, { frames: frames2, defaultFrameId: 'f2', tapAdvance: true })
  assert.equal(out.defaultFrameId, 'f2')
  assert.equal(out.tapAdvance, true)
  assert.equal(out.frames.length, 1)
  assert.equal(out.frames[0].id, 'f2')
  assert.deepEqual(out.items, current.items, 'patch 未给 items 应沿用当前')
})

/* ------------------------------ api models ------------------------------ */

function legacyModel() {
  return {
    id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', currency: 'CNY',
    keyRef: 'DEEPSEEK_API_KEY', builtin: true, allowCustomHost: false,
    baseUrl: 'https://api.deepseek.com',
    balance: { url: 'https://api.deepseek.com/user/balance', auth: 'Bearer {key}', json: { remaining: 'balance_infos[0].total_balance' } },
    unknownTop: 'keep', price: { input: 2, output: 8 },
  }
}

test('normalizeApiModel：旧模型字段与未知字段保留（balance/baseUrl/allowCustomHost/price）', () => {
  const src = legacyModel()
  const snap = snapshot(src)
  const r = normalizeApiModel(src)
  assert.equal(r.id, 'deepseek')
  assert.equal(r.name, 'DeepSeek')
  assert.equal(r.provider, 'deepseek')
  assert.equal(r.currency, 'CNY')
  assert.equal(r.keyRef, 'DEEPSEEK_API_KEY')
  assert.equal(r.baseUrl, 'https://api.deepseek.com')
  assert.equal(r.allowCustomHost, false)
  assert.equal(r.builtin, true)
  assert.deepEqual(r.balance, src.balance)
  assert.equal(r.unknownTop, 'keep')
  assert.deepEqual(r.price, { input: 2, output: 8 })
  assert.deepEqual(src, snap, 'normalizeApiModel 不应修改入参')
})

test('normalizeApiModel：新模型保留 request/response 未知字段与顶层未知字段', () => {
  const src = {
    id: 'm1', name: 'M', provider: 'custom', currency: 'CNY',
    request: {
      method: 'POST', url: 'https://host/balance',
      headers: [{ name: 'X-API-Key', value: '{{key}}' }],
      query: [{ name: 'q', value: 'v' }],
      bodyType: 'json', body: '{"a":1}', timeoutMs: 3000,
      sendCredentials: true, redirect: 'error', customReqField: 'keep',
    },
    response: { balance: 'data.balance', currency: 'data.currency', items: 'data.items', itemBalance: 'balance', itemCurrency: 'currency', customRespField: 'keep' },
    unknownTop: 'keep', alert: { on: true, below: 5 },
  }
  const r = normalizeApiModel(src)
  assert.equal(r.id, 'm1')
  assert.equal(r.request.method, 'POST')
  assert.equal(r.request.url, 'https://host/balance')
  assert.equal(r.request.customReqField, 'keep', 'request 内未知字段应保留')
  assert.equal(r.request.bodyType, 'json')
  assert.equal(r.request.sendCredentials, true)
  assert.equal(r.request.timeoutMs, 3000)
  assert.equal(r.response.balance, 'data.balance')
  assert.equal(r.response.balance, 'data.balance')
  assert.equal(r.response.items, 'data.items')
  assert.equal(r.response.itemBalance, 'balance')
  assert.equal(r.response.itemCurrency, 'currency')
  assert.equal(r.response.customRespField, 'keep', 'response 内未知字段应保留')
  assert.equal(r.unknownTop, 'keep')
  assert.deepEqual(r.alert, { on: true, below: 5 })
})

test('normalizeApiModel：新模型缺省 request/response 字段补默认（method GET、timeoutMs、sendCredentials false、redirect error）', () => {
  const r = normalizeApiModel({
    id: 'm2', name: 'M2', provider: 'custom', currency: 'USD',
    request: { url: 'https://host/balance' }, response: { balance: 'data.balance' },
  })
  assert.ok(r.request && typeof r.request === 'object')
  assert.equal(String(r.request.method).toUpperCase(), 'GET')
  assert.equal(r.request.url, 'https://host/balance')
  assert.equal(r.request.sendCredentials, false, '未显式允许时 sendCredentials 默认 false')
  assert.equal(r.request.redirect, 'error')
  assert.ok(Number.isFinite(Number(r.request.timeoutMs)) && Number(r.request.timeoutMs) > 0, '默认 timeoutMs 应为正数')
  assert.ok(Array.isArray(r.request.headers), 'headers 默认数组')
  assert.ok(Array.isArray(r.request.query), 'query 默认数组')
  assert.equal(r.response.balance, 'data.balance')
})

test('normalizeApiRegistry：models 归一化，usage 与未知顶层字段保留', () => {
  const r = normalizeApiRegistry({
    version: 1, models: [legacyModel(), { id: 'm1', name: 'M1', provider: 'custom', currency: 'CNY', unknownTop: 'k', request: { url: 'https://h', sendCredentials: false }, response: { balance: 'b' } }],
    usage: { deepseek: { day: '2026-12-15', lastBalance: 10 } }, unknownReg: 'keep',
  })
  assert.equal(r.version, 1)
  assert.equal(r.models.length, 2)
  assert.equal(r.models[0].id, 'deepseek')
  assert.equal(r.models[0].unknownTop, 'keep')
  assert.equal(r.models[1].unknownTop, 'k')
  assert.deepEqual(r.usage.deepseek, { day: '2026-12-15', lastBalance: 10 })
  assert.equal(r.unknownReg, 'keep')
  assert.equal(normalizeApiRegistry({}).models.length, 0)
  assert.ok(normalizeApiRegistry({}).usage && typeof normalizeApiRegistry({}).usage === 'object')
})

test('mergeApiModel：部分更新保留其余字段与未知字段', () => {
  const current = {
    id: 'm1', name: 'Old', provider: 'custom', currency: 'CNY',
    request: { method: 'GET', url: 'https://h', sendCredentials: false, headers: [], query: [], timeoutMs: 3000, bodyType: 'none', redirect: 'error' },
    response: { balance: 'data.b', currency: 'data.c' },
    unknownTop: 'keep', price: { input: 1, output: 2 },
  }
  const snap = snapshot(current)
  const out = mergeApiModel(current, { name: 'New', currency: 'USD' })
  assert.equal(out.id, 'm1')
  assert.equal(out.name, 'New')
  assert.equal(out.currency, 'USD')
  assert.equal(out.provider, 'custom')
  assert.equal(out.request.url, 'https://h')
  assert.equal(out.response.balance, 'data.b')
  assert.equal(out.unknownTop, 'keep')
  assert.deepEqual(out.price, { input: 1, output: 2 })
  assert.deepEqual(current, snap, 'mergeApiModel 不应修改入参')
})

/* ------------------------------ usage settings ------------------------------ */

test('normalizeUsageSettings：未知字段保留；空输入有对象结构', () => {
  const r = normalizeUsageSettings({ taskEnd: { on: true, sel: 'task-end-a' }, customKey: 'keep', nested: { a: 1 } })
  assert.equal(r.taskEnd.on, true)
  assert.equal(r.taskEnd.sel, 'task-end-a')
  assert.equal(r.customKey, 'keep')
  assert.deepEqual(r.nested, { a: 1 })
  assert.ok(normalizeUsageSettings(null) && typeof normalizeUsageSettings(null) === 'object')
})

test('mergeUsageSettings：patch 合并、未给字段沿用当前、未知字段保留、不改入参', () => {
  const current = {
    taskEnd: { on: true, sel: 'task-end-a' }, alert: { on: false, below: 5 },
    customKey: 'keep', nested: { a: 1, b: 2 },
  }
  const snap = snapshot(current)
  const out = mergeUsageSettings(current, { alert: { on: true, below: 10 }, newKey: 'added' })
  assert.deepEqual(out.taskEnd, { on: true, sel: 'task-end-a' })
  assert.deepEqual(out.alert, { on: true, below: 10 })
  assert.equal(out.customKey, 'keep')
  assert.deepEqual(out.nested, { a: 1, b: 2 })
  assert.equal(out.newKey, 'added')
  assert.deepEqual(current, snap, 'mergeUsageSettings 不应修改入参')
})

test('USAGE_SETTINGS_DEFAULTS：等待/提醒/时段提示的自动关闭默认值（统一控件）', () => {
  // 等待交互（question/approval）：默认关闭（等待泡泡常驻），保留旧默认秒数 180；ttlSet=false = 尚未由新控件保存
  for (const k of ['question', 'approval']) {
    assert.equal(USAGE_SETTINGS_DEFAULTS.events[k].autoClose, false, `events.${k}.autoClose 默认应关闭`)
    assert.equal(USAGE_SETTINGS_DEFAULTS.events[k].ttlSec, 180, `events.${k}.ttlSec 默认应保留 180`)
    assert.equal(USAGE_SETTINGS_DEFAULTS.events[k].ttlSet, false, `events.${k}.ttlSet 默认应 false`)
  }
  // alert / budget：默认自动关闭 6 秒（#316）
  assert.equal(USAGE_SETTINGS_DEFAULTS.alert.autoClose, true)
  assert.equal(USAGE_SETTINGS_DEFAULTS.alert.ttlSec, 6)
  assert.equal(USAGE_SETTINGS_DEFAULTS.budget.autoClose, true)
  assert.equal(USAGE_SETTINGS_DEFAULTS.budget.ttlSec, 6)
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(USAGE_SETTINGS_DEFAULTS.periodTip[k].autoClose, true, `periodTip.${k}.autoClose 默认应开启`)
    assert.equal(USAGE_SETTINGS_DEFAULTS.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
  }
  // events.taskEnd 是遗留项，不动（autoClose:true, ttlSec:3）
  assert.equal(USAGE_SETTINGS_DEFAULTS.events.taskEnd.autoClose, true)
  assert.equal(USAGE_SETTINGS_DEFAULTS.events.taskEnd.ttlSec, 3)
})

test('normalizeUsageSettings：新默认打底；旧数据缺 ttlSet 补 false；新控件 ttlSet/autoClose/ttlSec 与未知字段保留', () => {
  const r = normalizeUsageSettings({
    events: {
      question: { autoClose: true, ttlSec: 180, customQuestion: 'keep' },
      approval: { autoClose: true, ttlSet: true, ttlSec: 240 },
    },
    periodTip: { switch: { autoClose: false, ttlSec: 0, customSwitch: 'keep' } },
    customKey: 'keep',
  })
  // 默认打底
  assert.equal(r.events.question.on, true)
  assert.equal(r.events.question.soundOn, true)
  assert.equal(r.events.question.bubbleOn, true)
  assert.equal(r.alert.autoClose, true)
  assert.equal(r.alert.ttlSec, 6)
  assert.equal(r.budget.autoClose, true)
  assert.equal(r.budget.ttlSec, 6)
  assert.equal(r.periodTip.advance.autoClose, true)
  assert.equal(r.periodTip.advance.ttlSec, 30)
  assert.equal(r.periodTip.open.autoClose, true)
  assert.equal(r.periodTip.open.ttlSec, 30)
  // 旧数据缺 ttlSet：由默认补 false（读取侧据此把旧 autoClose:true 按关闭处理）；normalize 自身不改写存值
  assert.equal(r.events.question.autoClose, true, 'normalize 原样保留存值 autoClose')
  assert.equal(r.events.question.ttlSec, 180)
  assert.equal(r.events.question.ttlSet, false, '缺 ttlSet 应补默认 false')
  assert.equal(r.events.question.customQuestion, 'keep')
  // 新控件保存：ttlSet:true 与改过的 ttlSec 保留
  assert.equal(r.events.approval.autoClose, true)
  assert.equal(r.events.approval.ttlSet, true)
  assert.equal(r.events.approval.ttlSec, 240)
  assert.equal(r.events.approval.on, true, '未给字段沿用默认')
  // periodTip 子项显式值覆盖默认，未知字段保留
  assert.equal(r.periodTip.switch.autoClose, false)
  assert.equal(r.periodTip.switch.ttlSec, 0)
  assert.equal(r.periodTip.switch.customSwitch, 'keep')
  assert.equal(r.periodTip.switch.on, true, '未给字段沿用默认')
  assert.equal(r.customKey, 'keep')
  // 空输入也带新默认
  const d = normalizeUsageSettings(null)
  assert.equal(d.events.question.autoClose, false)
  assert.equal(d.events.question.ttlSet, false)
  assert.equal(d.periodTip.switch.ttlSec, 7)
})

test('mergeUsageSettings：自动关闭字段（ttlSet/autoClose/ttlSec）逐键合并透传，未给字段与未知字段保留', () => {
  const current = {
    events: {
      question: { on: true, autoClose: true, ttlSec: 180, ttlSet: true, bubbleOn: true, customQuestion: 'keep' },
      approval: { on: true, autoClose: false, ttlSec: 180, ttlSet: false, bubbleOn: true },
    },
    periodTip: {
      on: true,
      switch: { on: true, soundOn: true, autoClose: true, ttlSec: 6.5, frameId: 'f1', customSwitch: 'keep' },
      advance: { on: true, autoClose: true, ttlSec: 6.5 },
      open: { on: false, autoClose: true, ttlSec: 6.5 },
    },
    customKey: 'keep',
  }
  const snap = snapshot(current)
  const out = mergeUsageSettings(current, {
    events: {
      question: { autoClose: false, ttlSec: 0 },
      approval: { autoClose: true, ttlSet: true, ttlSec: 180 },
    },
    periodTip: { switch: { autoClose: false, ttlSec: 0 } },
  })
  assert.equal(out.events.question.autoClose, false)
  assert.equal(out.events.question.ttlSec, 0)
  assert.equal(out.events.question.ttlSet, true, '未给 ttlSet 沿用当前 true')
  assert.equal(out.events.question.on, true, '未给字段沿用当前')
  assert.equal(out.events.question.bubbleOn, true)
  assert.equal(out.events.question.customQuestion, 'keep', '未知字段保留')
  assert.equal(out.events.approval.autoClose, true, 'patch 显式 autoClose:true 应生效')
  assert.equal(out.events.approval.ttlSet, true, 'patch 显式 ttlSet:true 应透传')
  assert.equal(out.events.approval.ttlSec, 180)
  assert.equal(out.events.approval.on, true)
  assert.equal(out.periodTip.switch.autoClose, false)
  assert.equal(out.periodTip.switch.ttlSec, 0)
  assert.equal(out.periodTip.switch.frameId, 'f1', '其它字段保留')
  assert.equal(out.periodTip.switch.customSwitch, 'keep', '未知字段保留')
  assert.equal(out.periodTip.advance.autoClose, true, '未给子项沿用当前')
  assert.equal(out.periodTip.advance.ttlSec, 6.5)
  assert.equal(out.periodTip.open.autoClose, true)
  assert.equal(out.periodTip.open.ttlSec, 6.5)
  assert.equal(out.customKey, 'keep')
  assert.deepEqual(current, snap, 'mergeUsageSettings 不应修改入参')
})

await run({ name: 'host-config' })
