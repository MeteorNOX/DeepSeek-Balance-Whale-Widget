// 统一「泡泡自动关闭」控件（v0.7）与宿主默认值/旧数据兼容的回归测试。
// 零依赖：只使用 node:assert / node:fs / node:vm 与 tests/harness.mjs、tests/static-util.mjs。
// 思路：能从源码抽出的纯函数/控件直接在 vm 里执行（自写最小 DOM 桩，不依赖浏览器），
// 大函数（usageAlertBudgetEditor / openSoundSettingsPanel 等）做去注释后的静态结构断言。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test, run, installFatalHandlers, ASSETS, LIB } from './harness.mjs'
import { stripComments, extractFunctionBody } from './static-util.mjs'

installFatalHandlers()

const { USAGE_SETTINGS_DEFAULTS } = await import('../lib/config.mjs')

const KERNEL = path.join(ASSETS, 'whale-widget.js')
const HOST = path.join(LIB, 'index.js')
const widgetSrc = fs.readFileSync(KERNEL, 'utf8')
const code = stripComments(widgetSrc) // 去注释保留字符串：做「代码里是否还有某标识/文案」扫描
const hostSrc = fs.readFileSync(HOST, 'utf8')
const hostCode = stripComments(hostSrc)

/* ============================== 通用工具 ============================== */

/** 跨 vm realm 的对象/数组转成本 realm 的普通值，便于 assert.deepEqual 比较。 */
function plain(v) { return JSON.parse(JSON.stringify(v)) }

/** 抽取函数声明（含参数列表与函数体）；找不到直接让测试失败并说明缺哪个函数。 */
function extractFunction(name, source = code) {
  const body = extractFunctionBody(source, name)
  const sig = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)`).exec(source)
  assert.ok(body && sig, `去注释源码中应存在函数 ${name}（实现被移动/改名了？）`)
  return sig[0] + body
}

/** 抽取 `var NAME = {...}` 对象字面量（按花括号配平，忽略字符串与注释）。 */
function extractAssignedObject(name, source = code) {
  const m = new RegExp(`var\\s+${name}\\s*=\\s*\\{`).exec(source)
  assert.ok(m, `去注释源码中应存在对象字面量 var ${name} = { ... }`)
  const start = source.indexOf('{', m.index)
  let depth = 0
  let state = 'code'
  for (let j = start; j < source.length; j++) {
    const c = source[j]
    const c2 = source[j + 1]
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; j++; continue }
      if (c === '/' && c2 === '*') { state = 'block'; j++; continue }
      if (c === "'" || c === '"' || c === '`') { state = c; continue }
      if (c === '{') depth++
      else if (c === '}') { depth--; if (depth === 0) return source.slice(m.index, j + 1) }
    } else if (state === 'line') {
      if (c === '\n') state = 'code'
    } else if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; j++ }
    } else {
      if (c === '\\') { j++; continue }
      if (c === state) state = 'code'
    }
  }
  assert.fail(`var ${name} 的对象字面量未闭合`)
}

/** 在隔离 vm 上下文里执行若干源码片段，返回上下文（函数/var 直接挂在 ctx 上）。 */
function runVm(snippets, globals = {}) {
  const ctx = vm.createContext(Object.assign({ console }, globals))
  vm.runInContext(snippets.filter(Boolean).join('\n'), ctx)
  return ctx
}

/** 最小 DOM 桩：够 dshwvAutoCloseRow / renderBubbleItemAutoClose 使用，并支持事件派发。 */
function makeDom() {
  function makeEl(tag) {
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      style: {},
      children: [],
      listeners: Object.create(null),
      attrs: Object.create(null),
      className: '',
      textContent: '',
      title: '',
      type: '',
      value: '',
      disabled: false,
      checked: false,
      appendChild(child) { this.children.push(child); return child },
      insertBefore(child, ref) {
        const i = ref ? this.children.indexOf(ref) : -1
        if (i >= 0) this.children.splice(i, 0, child)
        else this.children.push(child)
        return child
      },
      removeChild(child) {
        const i = this.children.indexOf(child)
        if (i >= 0) this.children.splice(i, 1)
        return child
      },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) },
      dispatchEvent(ev) {
        const type = ev && ev.type
        for (const fn of (this.listeners[type] || []).slice()) {
          fn(Object.assign({ target: this, preventDefault() {}, stopPropagation() {} }, ev))
        }
      },
      setAttribute(k, v) { this.attrs[k] = String(v) },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null },
      querySelectorAll() { return [] },
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
      closest() { return null },
    }
    Object.defineProperty(node, 'innerHTML', {
      get() { return '' },
      set(v) { if (v === '') node.children.length = 0 },
    })
    return node
  }
  return {
    el: makeEl,
    document: {
      createElement: makeEl,
      addEventListener() {},
      removeEventListener() {},
      head: makeEl('head'),
      querySelectorAll() { return [] },
    },
  }
}

/** 取统一控件的 6 个 DOM 子节点（顺序即界面顺序）。 */
function autoCloseParts(row) {
  assert.equal(row.children.length, 6, '统一控件应依次挂载：复选框、标签、分输入、分钟、秒输入、秒')
  const [ck, lab, minInp, mLab, secInp, sLab] = row.children
  return { ck, lab, minInp, mLab, secInp, sLab }
}

/** 模拟用户勾选/取消复选框（浏览器先改 checked 再派发 change）。 */
function setChecked(ck, on) {
  ck.checked = !!on
  ck.dispatchEvent({ type: 'change' })
}

/** 模拟用户在数字输入框里输入/提交。 */
function setNumber(inp, value, type = 'input') {
  inp.value = String(value)
  inp.dispatchEvent({ type })
}

/** 构建一个只含默认值表 + bubbleAutoCloseDefSec + dshwvAutoCloseRow 的沙箱。 */
function autoCloseCtx() {
  const dom = makeDom()
  const ctx = runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('bubbleAutoCloseDefSec'),
    extractFunction('dshwvAutoCloseRow'),
  ], { document: dom.document })
  return { ctx, dom }
}

/** 从真实 USAGE_ALERT_TTL / USAGE_PERIOD_MIN_DEFAULT 声明抽取原文，避免测试里重复硬编码。 */
function extractVarDecl(name) {
  const m = new RegExp(`var\\s+${name}\\s*=\\s*[^\\n;]+`).exec(code)
  assert.ok(m, `去注释源码中应存在 var ${name} = ...`)
  return m[0]
}

/* ============================== 1. 默认值表 ============================== */

test('默认值表 BUBBLE_AUTO_CLOSE_DEFAULTS：9 类泡泡的 on/sec 与约定一致', () => {
  const ctx = runVm([extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS')])
  const D = plain(ctx.BUBBLE_AUTO_CLOSE_DEFAULTS)
  assert.deepEqual(D, {
    alert: { on: true, sec: 6 },
    budget: { on: true, sec: 6 },
    cost: { on: false, sec: 180 },
    question: { on: false, sec: 180 },
    approval: { on: false, sec: 180 },
    periodSwitch: { on: true, sec: 7 },
    periodAdvance: { on: true, sec: 30 },
    periodOpen: { on: true, sec: 30 },
    bubble: { on: true, sec: 5 },
  })
  assert.equal(Object.keys(D).length, 9, '默认值表应覆盖 9 类泡泡')
})

test('bubbleAutoCloseDefSec：按类型取整秒默认（6.5 秒显示为 7 秒）；未知 key 回落 alert', () => {
  const ctx = runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('bubbleAutoCloseDefSec'),
  ])
  const def = ctx.bubbleAutoCloseDefSec
  assert.equal(def('alert'), 6)
  assert.equal(def('budget'), 6)
  assert.equal(def('cost'), 180)
  assert.equal(def('question'), 180)
  assert.equal(def('approval'), 180)
  for (const k of ['periodSwitch', 'periodAdvance', 'periodOpen']) {
    assert.equal(def(k), k === 'periodSwitch' ? 7 : 30)
  }
  assert.equal(def('bubble'), 5)
  assert.equal(def('unknown-key'), 6, '未知 key 应回落 alert 的 6 秒')
})

test('时段使用独立秒数，其他提醒沿用兜底值', () => {
  const ttl = /var\s+USAGE_ALERT_TTL\s*=\s*(\d+)/.exec(code)
  assert.ok(ttl, '去注释源码中应存在 USAGE_ALERT_TTL')
  assert.equal(Number(ttl[1]), 6500, 'USAGE_ALERT_TTL 应为 6500ms')
  const ctx = runVm([extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS')])
  const D = ctx.BUBBLE_AUTO_CLOSE_DEFAULTS
  for (const k of ['periodSwitch', 'periodAdvance', 'periodOpen']) {
    assert.equal(D[k].sec * 1000, k === 'periodSwitch' ? 7000 : 30000)
    assert.ok(Number.isInteger(D[k].sec))
  }
  assert.equal(D.alert.sec, 6)
  assert.equal(D.budget.sec, 6)
})

/* ============================== 2. 统一控件 dshwvAutoCloseRow ============================== */

test('控件结构：checkbox + 「泡泡自动关闭：」+ 分/秒输入（左对齐）+ 单位；65 秒拆成 1 分 5 秒', () => {
  const { ctx } = autoCloseCtx()
  const state = { on: true, sec: 65 }
  const ctl = ctx.dshwvAutoCloseRow(state, 'cost')
  const row = ctl.el
  assert.equal(row.tagName, 'DIV')
  assert.equal(row.className, 'dshwv-autoclose')
  assert.match(row.style.cssText, /padding:2px 0 6px/)
  assert.equal(ctl.ck.style.margin,'0')
  const { ck, lab, minInp, mLab, secInp, sLab } = autoCloseParts(row)
  // 复选框
  assert.equal(ck.tagName, 'INPUT')
  assert.equal(ck.type, 'checkbox')
  assert.equal(ck.checked, true)
  assert.match(String(ck.title), /自动关闭/, '复选框 title 应说明自动关闭用途')
  assert.match(String(ck.title), /常驻/, '复选框 title 应说明取消勾选=常驻')
  // 标签与单位文案
  assert.equal(lab.tagName, 'SPAN')
  assert.equal(lab.textContent, '泡泡自动关闭：')
  assert.equal(mLab.textContent, '分钟')
  assert.equal(sLab.textContent, '秒')
  // 分/秒输入框
  assert.equal(minInp.tagName, 'INPUT')
  assert.equal(minInp.type, 'number')
  assert.equal(minInp.min, '0')
  assert.equal(minInp.step, '1')
  assert.equal(minInp.style.textAlign, 'left', '分钟输入框应左对齐')
  assert.equal(minInp.disabled, false)
  assert.equal(secInp.tagName, 'INPUT')
  assert.equal(secInp.type, 'number')
  assert.equal(secInp.min, '0')
  assert.equal(secInp.step, '1')
  assert.equal(secInp.style.textAlign, 'left', '秒输入框应左对齐')
  assert.equal(secInp.disabled, false)
  // 65 秒 → 1 分 5 秒
  assert.equal(minInp.value, '1')
  assert.equal(secInp.value, '5')
  assert.equal(mLab.style.opacity, '', '开启时单位不置灰')
  assert.equal(sLab.style.opacity, '')
  // state 应被就地读写，返回值引用同一对象
  assert.equal(ctl.state, state)
  assert.deepEqual(plain(state), { on: true, sec: 65 })
  assert.equal(ctl.ck, ck)
  assert.equal(ctl.minInp, minInp)
  assert.equal(ctl.secInp, secInp)
  assert.equal(typeof ctl.paint, 'function')
  assert.equal(typeof ctl.finalSec, 'function')
})

test('初始值换算：7 秒→0/7、180 秒→3/0；关闭态归零、输入禁用、单位 opacity .45', () => {
  const { ctx } = autoCloseCtx()
  // 7 秒
  let ctl = ctx.dshwvAutoCloseRow({ on: true, sec: 7 }, 'alert')
  let p = autoCloseParts(ctl.el)
  assert.equal(p.minInp.value, '0')
  assert.equal(p.secInp.value, '7')
  assert.equal(p.ck.checked, true)
  // 180 秒
  ctl = ctx.dshwvAutoCloseRow({ on: true, sec: 180 }, 'cost')
  p = autoCloseParts(ctl.el)
  assert.equal(p.minInp.value, '3')
  assert.equal(p.secInp.value, '0')
  assert.equal(p.ck.checked, true)
  // 关闭态：即使传入非零 sec 也应归零显示且输入禁用
  const offState = { on: false, sec: 999 }
  ctl = ctx.dshwvAutoCloseRow(offState, 'question')
  p = autoCloseParts(ctl.el)
  assert.deepEqual(plain(offState), { on: false, sec: 0 }, '关闭态应把 state.sec 归零')
  assert.equal(p.ck.checked, false)
  assert.equal(p.minInp.disabled, true)
  assert.equal(p.secInp.disabled, true)
  assert.equal(p.minInp.value, '0')
  assert.equal(p.secInp.value, '0')
  assert.equal(p.mLab.style.opacity, '.45')
  assert.equal(p.sLab.style.opacity, '.45')
})

test('取消勾选：state.on=false、state.sec=0、输入 disabled 且 0/0、单位 .45、触发 onChange', () => {
  const { ctx } = autoCloseCtx()
  const calls = []
  const state = { on: true, sec: 65 }
  const ctl = ctx.dshwvAutoCloseRow(state, 'cost', {
    onChange: (s) => calls.push(plain(s)),
  })
  const { ck, minInp, secInp, mLab, sLab } = autoCloseParts(ctl.el)
  setChecked(ck, false)
  assert.deepEqual(plain(state), { on: false, sec: 0 }, '取消勾选后 state 应为关闭且归零')
  assert.equal(ck.checked, false)
  assert.equal(minInp.disabled, true)
  assert.equal(secInp.disabled, true)
  assert.equal(minInp.value, '0')
  assert.equal(secInp.value, '0')
  assert.equal(mLab.style.opacity, '.45', '分钟单位应置灰')
  assert.equal(sLab.style.opacity, '.45', '秒单位应置灰')
  assert.deepEqual(calls, [{ on: false, sec: 0 }], '取消勾选应触发一次 onChange')
  assert.equal(ctl.finalSec(), 0, '关闭态 finalSec 必须返回 0')
  assert.equal(state.sec, 0)
})

test('关闭后重新勾选：恢复该类型默认秒数（alert=6、question=180、periodSwitch=7）并触发 onChange', () => {
  const { ctx } = autoCloseCtx()
  const cases = [
    { key: 'alert', expect: 6, min: '0', sec: '6' },
    { key: 'question', expect: 180, min: '3', sec: '0' },
    { key: 'approval', expect: 180, min: '3', sec: '0' },
    { key: 'periodSwitch', expect: 7, min: '0', sec: '7' },
  ]
  for (const c of cases) {
    const calls = []
    const state = { on: false, sec: 0 }
    const ctl = ctx.dshwvAutoCloseRow(state, c.key, { onChange: (s) => calls.push(plain(s)) })
    const { ck, minInp, secInp, mLab, sLab } = autoCloseParts(ctl.el)
    assert.equal(ck.checked, false, `${c.key} 初始应关闭`)
    setChecked(ck, true)
    assert.deepEqual(plain(state), { on: true, sec: c.expect }, `${c.key} 重新勾选应恢复默认 ${c.expect} 秒`)
    assert.equal(minInp.value, c.min, `${c.key} 分钟显示`)
    assert.equal(secInp.value, c.sec, `${c.key} 秒显示`)
    assert.equal(minInp.disabled, false)
    assert.equal(secInp.disabled, false)
    assert.equal(mLab.style.opacity, '', `${c.key} 开启后分钟单位不置灰`)
    assert.equal(sLab.style.opacity, '')
    assert.deepEqual(calls, [{ on: true, sec: c.expect }], `${c.key} 重新勾选应触发 onChange`)
  }
})

test('关闭再开启不沿用旧值：65 秒 → 关 → 开 → 恢复该类型默认 6 秒', () => {
  const { ctx } = autoCloseCtx()
  const calls = []
  const state = { on: true, sec: 65 }
  const ctl = ctx.dshwvAutoCloseRow(state, 'alert', { onChange: (s) => calls.push(plain(s)) })
  const { ck, minInp, secInp } = autoCloseParts(ctl.el)
  setChecked(ck, false)
  assert.deepEqual(plain(state), { on: false, sec: 0 })
  setChecked(ck, true)
  assert.deepEqual(plain(state), { on: true, sec: 6 }, '重新开启应按类型默认恢复，而不是沿用旧值 65')
  assert.equal(minInp.value, '0')
  assert.equal(secInp.value, '6')
  assert.deepEqual(calls, [{ on: false, sec: 0 }, { on: true, sec: 6 }])
})

test('开启时输入 0/0：input 先回写 0；change 提交与 finalSec 都夹到至少 1 秒', () => {
  const { ctx } = autoCloseCtx()
  // 路径 A：change 提交
  const stateA = { on: true, sec: 10 }
  const ctlA = ctx.dshwvAutoCloseRow(stateA, 'alert')
  const pA = autoCloseParts(ctlA.el)
  setNumber(pA.minInp, 0, 'input')
  setNumber(pA.secInp, 0, 'input')
  assert.deepEqual(plain(stateA), { on: true, sec: 0 }, 'input 事件不夹取，只如实回写')
  setNumber(pA.secInp, 0, 'change')
  assert.deepEqual(plain(stateA), { on: true, sec: 1 }, 'change 提交时 0 分 0 秒应夹到 1 秒')
  assert.equal(pA.minInp.value, '0')
  assert.equal(pA.secInp.value, '1', '提交后输入框应回显夹取后的 0 分 1 秒')
  assert.equal(ctlA.finalSec(), 1)
  // 路径 B：未提交，直接 finalSec（保存兜底）
  const stateB = { on: true, sec: 10 }
  const ctlB = ctx.dshwvAutoCloseRow(stateB, 'alert')
  const pB = autoCloseParts(ctlB.el)
  setNumber(pB.minInp, 0, 'input')
  setNumber(pB.secInp, 0, 'input')
  assert.deepEqual(plain(stateB), { on: true, sec: 0 })
  assert.equal(ctlB.finalSec(), 1, 'finalSec 应对开启态 0 秒兜底为 1')
  assert.deepEqual(plain(stateB), { on: true, sec: 1 }, 'finalSec 兜底后应写回 state.sec')
  assert.equal(pB.minInp.value, '0')
  assert.equal(pB.secInp.value, '1', 'finalSec 兜底后应重绘输入框')
  // 关闭态 finalSec 仍为 0
  setChecked(pB.ck, false)
  assert.equal(ctlB.finalSec(), 0)
  assert.deepEqual(plain(stateB), { on: false, sec: 0 })
})

test('分/秒输入换算：1 分 0 秒→60 秒、0 分 30 秒→30 秒、1 分 5 秒→65 秒', () => {
  const { ctx } = autoCloseCtx()
  const state = { on: true, sec: 1 }
  const ctl = ctx.dshwvAutoCloseRow(state, 'bubble')
  const { minInp, secInp } = autoCloseParts(ctl.el)
  // 1 分 0 秒
  setNumber(minInp, 1, 'input')
  setNumber(secInp, 0, 'input')
  assert.deepEqual(plain(state), { on: true, sec: 60 })
  setNumber(secInp, 0, 'change')
  assert.equal(ctl.finalSec(), 60)
  // 0 分 30 秒
  setNumber(minInp, 0, 'input')
  setNumber(secInp, 30, 'input')
  assert.deepEqual(plain(state), { on: true, sec: 30 })
  setNumber(minInp, 0, 'change')
  assert.equal(ctl.finalSec(), 30)
  assert.equal(secInp.value, '30')
  // 1 分 5 秒
  setNumber(minInp, 1, 'input')
  setNumber(secInp, 5, 'input')
  assert.deepEqual(plain(state), { on: true, sec: 65 })
  setNumber(minInp, 1, 'change')
  assert.equal(ctl.finalSec(), 65)
  assert.equal(minInp.value, '1')
  assert.equal(secInp.value, '5')
})

test('opts.defSec 可覆盖恢复默认秒数（自定义泡泡用全局 durationDefaultMs 换算）', () => {
  const { ctx } = autoCloseCtx()
  // 显式 defSec=12：bubble 类型默认是 5，但这里应恢复 12
  let state = { on: false, sec: 0 }
  let ctl = ctx.dshwvAutoCloseRow(state, 'bubble', { defSec: 12 })
  let p = autoCloseParts(ctl.el)
  setChecked(p.ck, true)
  assert.deepEqual(plain(state), { on: true, sec: 12 })
  assert.equal(p.minInp.value, '0')
  assert.equal(p.secInp.value, '12')
  // 非法 defSec（0）应回落类型默认 5
  state = { on: false, sec: 0 }
  ctl = ctx.dshwvAutoCloseRow(state, 'bubble', { defSec: 0 })
  p = autoCloseParts(ctl.el)
  setChecked(p.ck, true)
  assert.deepEqual(plain(state), { on: true, sec: 5 }, 'defSec<1 应忽略并回落类型默认')
})

/* ============================== 3. 等待交互自动关闭配置 ============================== */

function waitConfigCtx() {
  return runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('bubbleAutoCloseDefSec'),
    extractFunction('waitEventAutoCloseOf'),
    'var usageSet = null',
    extractFunction('waitEventCfg'),
    extractFunction('waitEventTtlMs'),
    extractFunction('soundEventDefaults'),
    extractFunction('soundEventCfg'),
    extractFunction('soundEventOut'),
    // waitEventTtlMs 会把结果夹到 setTimeout 安全上限；未注入会抛 ReferenceError 被 catch 吞成 0
    `${extractVarDecl('BUBBLE_TTL_MAX_MS')};`,
  ])
}

test('waitEventAutoCloseOf：空配置与旧数据（autoClose:true 但缺 ttlSet）一律关闭', () => {
  const ctx = waitConfigCtx()
  const ac = ctx.waitEventAutoCloseOf
  assert.deepEqual(plain(ac({})), { on: false, sec: 0 })
  assert.deepEqual(plain(ac(null)), { on: false, sec: 0 })
  assert.deepEqual(plain(ac(undefined)), { on: false, sec: 0 })
  // 旧版本默认存过 autoClose:true / ttlSec:180，但没写 ttlSet:true → 按关闭（等待泡泡保持常驻）
  assert.deepEqual(plain(ac({ autoClose: true, ttlSec: 180 })), { on: false, sec: 0 }, '旧数据缺 ttlSet 应按关闭')
  assert.deepEqual(plain(ac({ autoClose: true, ttlSet: false, ttlSec: 180 })), { on: false, sec: 0 })
  assert.deepEqual(plain(ac({ autoClose: false, ttlSet: true, ttlSec: 5 })), { on: false, sec: 0 }, 'autoClose:false 应关闭')
  assert.deepEqual(plain(ac({ autoClose: false, ttlSet: true, ttlSec: 0 })), { on: false, sec: 0 })
})

test('waitEventAutoCloseOf：显式 ttlSet:true 才开启；ttlSec 0/缺失回退默认 180', () => {
  const ctx = waitConfigCtx()
  const ac = ctx.waitEventAutoCloseOf
  assert.deepEqual(plain(ac({ autoClose: true, ttlSet: true, ttlSec: 5 })), { on: true, sec: 5 })
  assert.deepEqual(plain(ac({ autoClose: true, ttlSet: true, ttlSec: 0 })), { on: true, sec: 180 }, 'ttlSec=0 应回退默认 180')
  assert.deepEqual(plain(ac({ autoClose: true, ttlSet: true })), { on: true, sec: 180 }, '缺 ttlSec 应回退默认 180')
  assert.deepEqual(plain(ac({ autoClose: true, ttlSet: true, ttlSec: -3 })), { on: true, sec: 180 }, '负 ttlSec 应回退默认 180')
  assert.deepEqual(plain(ac({ autoClose: true, ttlSet: true, ttlSec: '5' })), { on: true, sec: 5 }, '字符串秒数按数值解析')
  assert.deepEqual(plain(ac({ autoClose: true, ttlSet: true, ttlSec: 3.6 })), { on: true, sec: 4 }, '小数秒四舍五入')
})

test('waitEventTtlMs：默认/旧数据 → 0（常驻）；显式开启 → 秒×1000；ttlSec 0 回退 180000', () => {
  const ctx = waitConfigCtx()
  const ttl = (events) => {
    ctx.usageSet = events === null ? null : { events }
    return ctx.waitEventTtlMs
  }
  // 无 usageSet / 空 events：两类等待都常驻
  ttl(null)
  assert.equal(ctx.waitEventTtlMs('question'), 0, '默认 question 常驻')
  assert.equal(ctx.waitEventTtlMs('approval'), 0, '默认 approval 常驻')
  ttl({})
  assert.equal(ctx.waitEventTtlMs('question'), 0)
  assert.equal(ctx.waitEventTtlMs('approval'), 0)
  // 旧数据 autoClose:true 无 ttlSet → 仍 0
  ttl({ question: { autoClose: true, ttlSec: 180 } })
  assert.equal(ctx.waitEventTtlMs('question'), 0, '旧数据 autoClose:true 无 ttlSet 应保持常驻')
  // 显式开启
  ttl({ question: { autoClose: true, ttlSet: true, ttlSec: 5 } })
  assert.equal(ctx.waitEventTtlMs('question'), 5000)
  assert.equal(ctx.waitEventTtlMs('approval'), 0, '未配置的 approval 仍常驻')
  ttl({ approval: { autoClose: true, ttlSet: true, ttlSec: 180 } })
  assert.equal(ctx.waitEventTtlMs('approval'), 180000)
  ttl({ question: { autoClose: true, ttlSet: true, ttlSec: 0 } })
  assert.equal(ctx.waitEventTtlMs('question'), 180000, 'ttlSec=0 应回退默认 180 秒')
  ttl({ question: { autoClose: false, ttlSet: true, ttlSec: 5 } })
  assert.equal(ctx.waitEventTtlMs('question'), 0, 'autoClose:false 应常驻')
  ttl({ question: { autoClose: true, ttlSet: true, ttlSec: 0.2 } })
  assert.equal(ctx.waitEventTtlMs('question'), 180000, '小于 1 秒的 ttlSec 取整为 0 后回退默认 180 秒')
  // 未知 kind 按 question 处理
  ttl({ question: { autoClose: true, ttlSet: true, ttlSec: 2 } })
  assert.equal(ctx.waitEventTtlMs('weird'), 2000)
  // 钳制：超大秒数夹到 setTimeout 安全上限 BUBBLE_TTL_MAX_MS（2^31-1 ms），避免溢出后立即触发
  assert.equal(ctx.BUBBLE_TTL_MAX_MS, 2147483647, 'BUBBLE_TTL_MAX_MS 应为 2^31-1')
  ttl({ question: { autoClose: true, ttlSet: true, ttlSec: 999999999 } })
  assert.equal(ctx.waitEventTtlMs('question'), ctx.BUBBLE_TTL_MAX_MS, '超大 ttlSec 应夹到 2147483647ms')
  ttl({ question: { autoClose: true, ttlSet: true, ttlSec: 2147484 } })
  assert.equal(ctx.waitEventTtlMs('question'), 2147483647, '2147484 秒 × 1000 超上限 → 钳到 2147483647')
  ttl({ question: { autoClose: true, ttlSet: true, ttlSec: 2147483 } })
  assert.equal(ctx.waitEventTtlMs('question'), 2147483000, '未超上限的秒数不应被改动')
})

test('soundEventDefaults/soundEventCfg：question/approval 默认关闭；旧 autoClose:true 无 ttlSet 按关闭', () => {
  const ctx = waitConfigCtx()
  const defs = plain(ctx.soundEventDefaults())
  assert.equal(defs.question.autoClose, false, 'question 默认关闭自动关闭')
  assert.equal(defs.question.ttlSec, 180, 'question 保留旧默认秒数 180')
  assert.equal(defs.question.ttlSet, false, 'question 默认 ttlSet:false（尚未由新控件保存）')
  assert.equal(defs.question.on, true)
  assert.equal(defs.question.soundOn, true)
  assert.equal(defs.question.sel, 'frag:ask_a')
  assert.equal(defs.question.bubbleOn, true)
  assert.equal(defs.approval.autoClose, false)
  assert.equal(defs.approval.ttlSec, 180)
  assert.equal(defs.approval.ttlSet, false)
  assert.equal(defs.approval.sel, 'frag:approve_a')
  // turnCost 不得再长出 autoClose / ttlSec / soundOn 死键
  for (const k of ['autoClose', 'ttlSec', 'soundOn']) {
    assert.equal(k in defs.turnCost, false, `soundEventDefaults().turnCost 不应包含 ${k}`)
  }
  assert.equal(defs.turnCost.volSet, false)
  assert.equal(defs.turnCost.bubbleOn, true)

  // 空 usageSet → 回落默认
  ctx.usageSet = null
  let cfg = plain(ctx.soundEventCfg('question'))
  assert.equal(cfg.autoClose, false)
  assert.equal(cfg.ttlSet, false)
  assert.equal(cfg.ttlSec, 180)
  assert.equal(cfg.on, true)
  // 旧数据：autoClose:true 但缺 ttlSet
  ctx.usageSet = { events: { question: { autoClose: true, ttlSec: 180 } } }
  cfg = plain(ctx.soundEventCfg('question'))
  assert.equal(cfg.autoClose, false, '旧 autoClose:true 无 ttlSet 应按关闭')
  assert.equal(cfg.ttlSet, false)
  assert.equal(cfg.ttlSec, 180, '旧 ttlSec 保留')
  // 新控件显式保存
  ctx.usageSet = { events: { question: { autoClose: true, ttlSet: true, ttlSec: 5 } } }
  cfg = plain(ctx.soundEventCfg('question'))
  assert.equal(cfg.autoClose, true)
  assert.equal(cfg.ttlSet, true)
  assert.equal(cfg.ttlSec, 5)
  // autoClose:false + ttlSet:true → 关闭，ttlSet 归一为 false
  ctx.usageSet = { events: { approval: { autoClose: false, ttlSet: true, ttlSec: 30 } } }
  cfg = plain(ctx.soundEventCfg('approval'))
  assert.equal(cfg.autoClose, false)
  assert.equal(cfg.ttlSet, false)
  assert.equal(cfg.ttlSec, 30)
  // 非法 ttlSec 回落默认 180
  ctx.usageSet = { events: { question: { autoClose: true, ttlSet: true, ttlSec: -5 } } }
  cfg = plain(ctx.soundEventCfg('question'))
  assert.equal(cfg.ttlSec, 180)
  assert.equal(cfg.autoClose, true, '非法 ttlSec 不影响 autoClose 读取')
})

test('soundEventOut：等待事件保存载荷带 autoClose/ttlSet/ttlSec；turnCost 不写死键', () => {
  const ctx = waitConfigCtx()
  const base = {
    on: true, soundOn: true, sel: 'frag:ask_a', vol: 1,
    autoClose: true, ttlSet: true, ttlSec: 5, bubbleOn: true,
  }
  // 显式开启：保存载荷 = autoClose:true + ttlSet:true + ttlSec
  let out = plain(ctx.soundEventOut(base, true))
  assert.equal(out.autoClose, true)
  assert.equal(out.ttlSet, true)
  assert.equal(out.ttlSec, 5)
  assert.equal(out.on, true)
  assert.equal(out.sel, 'frag:ask_a')
  assert.equal(out.soundOn, true)
  assert.equal(out.bubbleOn, true)
  assert.equal('volSet' in out, false, '等待事件的保存载荷不应带 volSet')
  // 旧 cfg（autoClose:true 但 ttlSet 非 true）→ 载荷必须写 autoClose:false / ttlSet:false
  out = plain(ctx.soundEventOut(Object.assign({}, base, { ttlSet: false }), true))
  assert.equal(out.autoClose, false, 'ttlSet 不为 true 时不应保存 autoClose:true')
  assert.equal(out.ttlSet, false)
  assert.equal(out.ttlSec, 5, 'ttlSec 仍照常保存')
  // autoClose:false → autoClose/ttlSet 都 false
  out = plain(ctx.soundEventOut(Object.assign({}, base, { autoClose: false }), true))
  assert.equal(out.autoClose, false)
  assert.equal(out.ttlSet, false)
  // turnCost（withBind=false）：只带 vol / volSet / bubbleOn，不得写 autoClose/ttlSec/on/sel/soundOn
  const tc = plain(ctx.soundEventOut({
    vol: 0.8, volSet: true, bubbleOn: true,
    autoClose: true, ttlSet: true, ttlSec: 5, on: true, sel: 'frag:ask_a', soundOn: true,
  }, false))
  assert.deepEqual(tc, { vol: 0.8, volSet: true, bubbleOn: true, systemNotify:false })
  assert.equal(ctx.soundEventOut({...base,systemNotify:true},true).systemNotify,true)
})

/* ============================== 4. 自定义泡泡 W2 统一控件 ============================== */

function w2Ctx() {
  const dom = makeDom()
  const ctx = runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('bubbleAutoCloseDefSec'),
    extractFunction('dshwvAutoCloseRow'),
    extractFunction('bubbleIsChoice'),
    extractFunction('bubbleChoiceOptions'),
    extractFunction('bubbleEditTarget'),
    extractFunction('renderBubbleItemAutoClose'),
    `var bubbleItemAutoEl = null; var bubbleEditItems = []; var bubbleEditItemIdx = 0;
     var bubbleEditSide = -1; var bubbleEditRandEntry = -1; var durationDefaultMs = 5000;`,
  ], { document: dom.document })
  return { ctx, dom }
}

/** 渲染 W2 控件并返回 { step, row, parts }。 */
function renderW2(ctx, dom, items, { idx = 0, side = -1, randEntry = -1 } = {}) {
  ctx.bubbleItemAutoEl = ctx.bubbleItemAutoEl || dom.el('div')
  ctx.bubbleEditItems = items
  ctx.bubbleEditItemIdx = idx
  ctx.bubbleEditSide = side
  ctx.bubbleEditRandEntry = randEntry
  ctx.renderBubbleItemAutoClose()
  const row = ctx.bubbleItemAutoEl.children[0]
  assert.ok(row, 'renderBubbleItemAutoClose 应把统一控件挂到 bubbleItemAutoEl')
  return { row, parts: autoCloseParts(row) }
}

test('W2 统一控件：单选步骤目标写 target.durationMs；关闭→开启恢复全局默认', () => {
  const { ctx, dom } = w2Ctx()
  const step = { kind: 'custom', modules: [], durationMs: 65000 }
  const { parts } = renderW2(ctx, dom, [step])
  assert.equal(ctx.bubbleEditTarget(), step, '单选步骤的目标就是步骤本身')
  assert.equal(parts.ck.checked, true)
  assert.equal(parts.minInp.value, '1', '65 秒应显示 1 分')
  assert.equal(parts.secInp.value, '5', '65 秒应显示 5 秒')
  // 取消勾选 → 常驻（durationMs=0）
  setChecked(parts.ck, false)
  assert.equal(step.durationMs, 0, '取消勾选应写 target.durationMs=0（常驻）')
  assert.equal(parts.minInp.disabled, true)
  assert.equal(parts.secInp.disabled, true)
  assert.equal(parts.minInp.value, '0')
  assert.equal(parts.secInp.value, '0')
  assert.equal(parts.mLab.style.opacity, '.45')
  assert.equal(parts.sLab.style.opacity, '.45')
  // 重新勾选 → 恢复全局默认 5000ms（5 秒）
  setChecked(parts.ck, true)
  assert.equal(step.durationMs, 5000, '关闭→开启应恢复当前全局默认 durationDefaultMs')
  assert.equal(parts.minInp.value, '0')
  assert.equal(parts.secInp.value, '5')
  assert.equal(parts.minInp.disabled, false)
})

test('分栏在不同编辑页共用整泡自动关闭时间', () => {
  const { ctx, dom } = w2Ctx()
  // —— 并列：编辑 B 泡（side=1），B 没设过 durationMs，但步骤级有 1500ms（历史数据）——
  const choiceStep = {
    kind: 'columns',
    durationMs: 1500,
    options: [
      { w: 1, item: { kind: 'custom', modules: [], durationMs: 3000 } },
      { w: 1, item: { kind: 'custom', modules: [] } },
    ],
  }
  const c = renderW2(ctx, dom, [choiceStep], { side: 1 })
  assert.equal(ctx.bubbleEditTarget(), choiceStep.options[1].item, '并列步骤的目标应为当前侧 item')
  assert.equal(c.parts.ck.checked, true, '步骤级 1500ms 应生效（开启态）')
  assert.equal(c.parts.minInp.value, '0')
  assert.equal(c.parts.secInp.value, '2', '1500ms 按整秒显示为 2 秒')
  assert.equal('durationMs' in choiceStep.options[1].item, false, '仅显示历史步骤级时长，不应写死到目标 item')
  setChecked(c.parts.ck, false)
  assert.equal(choiceStep.durationMs,0)
  const left = renderW2(ctx,dom,[choiceStep],{side:0})
  assert.equal(left.parts.ck.checked,false)
  setChecked(left.parts.ck,true)
  assert.equal(choiceStep.durationMs,5000)
  assert.equal(choiceStep.options[0].item.durationMs,3000)
})
test('W2 统一控件：未设 durationMs 跟随全局 durationDefaultMs；全局为 0 时关闭、开启恢复 5 秒', () => {
  const { ctx, dom } = w2Ctx()
  // A. 全局 0，目标未设 durationMs → 关闭态，且渲染不写死 durationMs
  ctx.durationDefaultMs = 0
  const stepA = { kind: 'custom', modules: [] }
  let r = renderW2(ctx, dom, [stepA])
  assert.equal(r.parts.ck.checked, false, '全局 0 且目标未设时长 → 控件关闭')
  assert.equal(r.parts.minInp.disabled, true)
  assert.equal(r.parts.secInp.disabled, true)
  assert.equal(r.parts.minInp.value, '0')
  assert.equal(r.parts.secInp.value, '0')
  assert.equal('durationMs' in stepA, false, '仅渲染不应把跟随全局的状态写死到配置')
  setChecked(r.parts.ck, true)
  assert.equal(stepA.durationMs, 5000, '全局为 0 时开启应回退 5 秒')
  assert.equal(r.parts.secInp.value, '5')
  // B. 全局 5000，目标显式 durationMs=0（常驻）→ 关闭态；开启恢复全局默认 5 秒
  ctx.durationDefaultMs = 5000
  const stepB = { kind: 'custom', modules: [], durationMs: 0 }
  r = renderW2(ctx, dom, [stepB])
  assert.equal(r.parts.ck.checked, false, '显式 0 = 常驻，应显示关闭')
  setChecked(r.parts.ck, true)
  assert.equal(stepB.durationMs, 5000, '开启恢复全局默认 5000ms')
  // C. 全局 0，目标显式 durationMs=12000 → 存储值优先于全局
  ctx.durationDefaultMs = 0
  const stepC = { kind: 'custom', modules: [], durationMs: 12000 }
  r = renderW2(ctx, dom, [stepC])
  assert.equal(r.parts.ck.checked, true)
  assert.equal(r.parts.minInp.value, '0')
  assert.equal(r.parts.secInp.value, '12')
  // 关→开：全局 0 时恢复 5 秒（而不是旧值 12 秒）
  setChecked(r.parts.ck, false)
  assert.equal(stepC.durationMs, 0)
  setChecked(r.parts.ck, true)
  assert.equal(stepC.durationMs, 5000)
})

/* ============================== 5. durationMs 保存/载入/运行时链路 ============================== */

test('分栏保存宽度、单独内容、时长，不写入权重', () => {
  const ctx = runVm([
    extractFunction('frameFieldsOf'),
    extractFunction('bubbleIsChoice'),
    extractFunction('bubbleChoiceOptions'),
    extractFunction('bubbleCuts'),
    extractFunction('bubbleRowKeyOf'),
    extractFunction('bubbleIsImgMod'),
    extractFunction('bubbleRowsOf'),
    extractFunction('bubbleRowsFlat'),
    extractFunction('bubbleRowsCanon'),
    extractFunction('bubbleDefaultModules'),
    extractFunction('bubbleStepToSaved'),
    'function bubbleDefaultFirstModules(){ return [] } function bubbleDefaultSecondModules(){ return [] }',
  ])
  // 单选（自定义）步骤
  const custom = plain(ctx.bubbleStepToSaved({ kind: 'custom', modules: [{ type: 'text', text: 'a' }], durationMs: 2500 }))
  assert.equal(custom.durationMs, 2500, '单选步骤应保留 durationMs')
  assert.deepEqual(custom.modules, [{ type: 'text', text: 'a' }])
  // 未设置 durationMs 不得凭空写 0 / 默认值
  const noDur = plain(ctx.bubbleStepToSaved({ kind: 'custom', modules: [] }))
  assert.equal('durationMs' in noDur, false, '未设置时长不应写死 durationMs')
  // 并列：步骤级 + 选项级（option 与 item 两处）
  const choice = plain(ctx.bubbleStepToSaved({
    kind:'columns',durationMs:1500,frameId:'a',cuts:[32,65],
    options:[700,0,3000].map((durationMs,i)=>({item:{kind:'custom',durationMs,modules:[{type:'text',text:String(i)}]}}))
  }))
  assert.equal(choice.durationMs,1500)
  assert.deepEqual(choice.cuts,[32,65])
  assert.equal(choice.frameId,'a')
  assert.deepEqual(choice.options.map(x=>x.item.durationMs),[700,0,3000])
  assert.deepEqual(choice.options.map(x=>x.item.modules[0].text),['0','1','2'])
  assert.ok(choice.options.every(x=>!('w' in x)))
  const module = {type:'random',lines:[{w:3,parts:[{type:'image',imgId:'im',imgScale:.3},{type:'text',t:'{session}',bold:true}]}]}
  const saved = plain(ctx.bubbleStepToSaved({kind:'custom',modules:[module],durationMs:1700}))
  assert.deepEqual(saved.modules,[module])
  assert.equal(saved.durationMs,1700)
})

test('旧版整泡权重按顺序展开，模块内权重及后续点击保持原样',()=>{
  const ctx=runVm(['frameFieldsOf','bubbleCuts','bubbleReadSteps','applyBubbleCfgSeq'].map(n=>extractFunction(n)))
  const item = n=>({kind:'custom',modules:[{type:'random',lines:[{w:n,t:'内容'}]}]})
  const before = [{kind:'choice',frameId:'base',durationMs:1500,options:[
    {w:90,item:item(1)},{w:1,frameId:'b',durationMs:0,item:item(2)},
    {w:2,item:{kind:'random',entries:[{item:item(3)},{item:{...item(4),durationMs:670}}]}}]},item(5)]
  ctx.bubbleCfg={items:before}
  ctx.applyBubbleCfgSeq()
  const list=plain(ctx.bubbleSeq)
  assert.deepEqual(list.map(s=>s.modules[0].lines[0].w),[1,2,3,4,5])
  assert.deepEqual(list.map(s=>s.durationMs),[1500,0,1500,670,undefined])
  assert.deepEqual(list.map(s=>s.frameId),['base','b','base','base',undefined])
  assert.equal(before.length,2)
  assert.ok(list.every(s=>s.kind==='custom' && !('w' in s)))
})
test('拖放两次组成三栏，第四栏不替换，拖出中间栏后左右内容保留',()=>{
  const ctx=runVm(['bubbleIsChoice','bubbleChoiceOptions','bubbleCuts','bubbleColumnItem','frameFieldsOf',
    'bubblePairDrop','bubbleSideSplitDrop','bubbleUnpairStep'].map(n=>extractFunction(n)),
    {renderBubbleEditor(){},dshwvToast(){}})
  ctx.bubbleEditItems = [...'ABCD'].map(text=>({kind:'custom',modules:[{type:'text',text}]}))
  ctx.bubblePairDrop(1,0,'pairR')
  ctx.bubblePairDrop(1,0,'pairR')
  ctx.bubblePairDrop(1,0,'pairR')
  assert.equal(ctx.bubbleEditItems.length,2)
  assert.equal(ctx.bubbleEditItems[0].options.length,3)
  assert.deepEqual(plain(ctx.bubbleCuts({options:[1,2,3],cuts:[99,-5]})),[60,80])
  ctx.bubbleSideSplitDrop(0,1,0,'after')
  ctx.bubbleUnpairStep(0)
  assert.deepEqual(ctx.bubbleEditItems.map(s=>s.modules[0].text),['A','C','B','D'])
})
test('泡泡浮窗取消恢复字段，删除仅触发移除，保存及外部关闭保留修改', () => {
  const dom = makeDom()
  const ctx = runVm([extractFunction('qEditActions'), 'var qeditCtx; function qeditClose(){ qeditCtx = null }'], {document:dom.document})
  for (const index of [0,1,2,3]) {
    const host = dom.el('div')
    const item = { t:'old' }
    let removed = false, refreshed = false
    ctx.qeditCtx = {}
    ctx.qEditActions(host,item,()=>{ refreshed = true },()=>{ removed = true })
    item.t = 'new'
    item.bold = true
    if (index === 3) ctx.qeditClose()
    else host.children[0].children[index].dispatchEvent({type:'click'})
    assert.equal(ctx.qeditCtx,null)
    assert.equal(removed,index === 1)
    assert.equal(refreshed,index === 0)
    assert.deepEqual(item,index === 0 ? {t:'old'} : {t:'new',bold:true})
  }
})

test('随机语句/图片换行保留图文顺序，只有换行不可保存', () => {
  const ctx = runVm(['randomPoolValid','randomParts','bubbleRandomContent','bubbleModuleText','bubblePickLine'].map(n=>extractFunction(n)), {
    randomSentenceText:t=>t || '',
  })
  const parts = [{type:'break'}]
  const mod = {type:'random',lines:[{w:3,parts}]}
  assert.equal(ctx.randomPoolValid(mod),false)
  parts.unshift({type:'text',t:'A'},{type:'image',imgId:'p'})
  parts.push({type:'text',t:'B'})
  assert.equal(ctx.randomPoolValid(mod),true)
  assert.equal(ctx.bubbleModuleText(mod),'A\nB')
})

test('随机语句按整条权重抽取，同一次展示重绘保持图文不变，兼容旧文本样式', () => {
  let draw = 0.8
  const ctx = runVm(['randomParts','randomPoolValid','bubblePickLine','bubbleRandomContent','bubbleRowContentOf'].map(n => extractFunction(n)), {
    Math: {max:Math.max,random:()=>draw},
  })
  const line = {w:3,parts:[{type:'image',imgId:'pic'}, {type:'text',t:'hello'}]}
  const mod = {type:'random',lines:[{w:7,t:'old',bold:true},line]}
  assert.equal(ctx.randomPoolValid(mod),true)
  const scene = {}
  assert.equal(ctx.bubbleRowContentOf(mod,scene).line,line)
  draw = 0.1
  assert.equal(ctx.bubbleRowContentOf(mod,scene).line,line)
  const old = ctx.bubbleRowContentOf(mod,{}).line
  assert.deepEqual(plain(ctx.randomParts(old)),[{type:'text',t:'old',bold:true}])
  for (const parts of [[],[{type:'image',imgId:''}],[{type:'text',t:' '}]]) {
    assert.ok(!ctx.randomPoolValid({type:'random',lines:[{w:3,parts}]}))
  }
})

test('随机语句混合引用默认与模型占位符，保留未知标记', () => {
  const ctx = runVm([extractFunction('randomSentenceText')], {
    bubbleIsModelMod: m => !!m.modelId,
    bubbleContentTokenMap: m => ({balance_ds:'12',balance:m.modelId,expense_ds:'5',countdown:'01:30'}),
  })
  assert.equal(ctx.randomSentenceText('{balance_ds}/{balance}/{today}/{countdown}/{unknown}',[{type:'balance',modelId:'A'}]), '12/A/--/01:30/{unknown}')
  assert.equal(ctx.randomSentenceText('{balance} {today}'), '12 5')
})

test('openBubbleEditorWithCache：choice options（含单选项）与 random entries 的 durationMs 载入编辑器', () => {
  const dom = makeDom()
  const ctx = runVm([
    extractFunction('frameFieldsOf'),
    extractFunction('bubbleIsChoice'),
    extractFunction('bubbleChoiceOptions'),
    extractFunction('bubbleChoiceWeight'),
    extractFunction('bubbleReadSteps'),
    extractFunction('bubbleCloneModule'),
    'function bubbleDefaultFirstModules(){return [{type:"balance"}]}',
    'function bubbleNormalizeStepAll(){}',
    extractFunction('openBubbleEditorWithCache'),
    `var bubbleCfg = null; var bubbleLib = []; var bubbleTapAdvance = false;
     var bubbleTapAdvChk = { checked: false }; var bubbleEditItems = []; var bubbleEditorSnap = null;
     var bubbleEditSelIdx = 0; var bubbleMask = {}; var bubbleEditItemIdx = -1; var bubbleEditSide = -1;
     function closeRolePanel(){} function closeAudioGroupPanel(){} function renderBubbleEditor(){}
     function framesNow(){ return { frames: [], defaultFrameId: '' } } function frameLibToggle(){} function frameLibRefresh(){}
     function dshwFadeShow(){} function bubbleDefaultQueue(){ return [] } function bubbleDefaultSecondModules(){ return [] }`,
  ], { document: dom.document })
  ctx.bubbleCfg = {
    items: [
      {
        kind: 'choice',
        durationMs: 1500,
        options: [
          { w: 1, item: { kind: 'custom', modules: [], durationMs: 700 } },
          { w: 2, item: { kind: 'custom', modules: [], durationMs: 900 } },
        ],
      },
      // 单选项并列步骤：载入后应折叠成单选 custom 步骤，并保留时长
      { kind: 'choice', options: [{ w: 1, item: { kind: 'custom', modules: [], durationMs: 4000 } }] },
      // 随机：item 级 900 优先于条目级 800；步骤级 1200 另存；
      // 另含 normal 条目（v0.7：不得塞空 modules，交给 bubbleEditEnsureModules 补默认内容）
      {
        kind: 'random',
        durationMs: 1200,
        entries: [
          { w: 1, durationMs: 800, item: { kind: 'custom', modules: [], durationMs: 900 } },
          { w: 1, item: { kind: 'normal' } },
          { w: 1, item: { kind: 'normal', durationMs: 3000 } },
        ],
      },
      { kind: 'custom', modules: [{ type: 'text', text: 'x' }], durationMs: 2500 },
      { kind: 'custom', modules: [] },
    ],
  }
  ctx.openBubbleEditorWithCache()
  const items = plain(ctx.bubbleEditItems)
  assert.equal(items.length,8)
  assert.deepEqual(items.map(x=>x.durationMs),[700,900,4000,900,1200,3000,2500,undefined])
  assert.equal(items[6].modules[0].text,'x')
})

/* ============================== 6. 静态回归：旧控件删除 / 保存分支 / W2 接线 / {time} ============================== */

test('旧控件已删除：去注释源码不再出现 autoCloseRow/tcCloseBuf/closeMsFromBuf/tcAc/bubbleDurationCtl/时长ms/条目时长 等', () => {
  const banned = [
    ['旧函数 autoCloseRow', /\bautoCloseRow\s*\(/],
    ['旧缓冲 tcCloseBuf', /\btcCloseBuf\b/],
    ['旧函数 closeMsFromBuf', /\bcloseMsFromBuf\b/],
    ['旧控件 tcAc', /\btcAc\b/],
    ['旧函数 bubbleDurationCtl', /\bbubbleDurationCtl\b/],
    ['旧文案 时长ms', /时长ms/],
    ['旧文案 条目时长', /条目时长/],
    ['旧预警/预算控件 acChk', /\bacChk\b/],
    ['旧预警/预算控件 gAc', /\bgAc\b/],
    ['旧预警/预算控件 gSec', /\bgSec\b/],
  ]
  for (const [label, re] of banned) {
    assert.equal(re.test(code), false, `去注释源码中不应再出现 ${label}`)
  }
})

test('usageAlertBudgetEditor：统一控件 + finalSec + 各保存分支载荷（period/wait/cost/alert）', () => {
  const body = extractFunctionBody(code, 'usageAlertBudgetEditor')
  assert.ok(body, '应能抽到 usageAlertBudgetEditor 函数体')
  const has = (re, msg) => assert.match(body, re, msg)
  // 标题下挂统一控件、保存读 finalSec
  has(/var acCtl\s*=\s*dshwvAutoCloseRow\(acState,\s*key\)/, '标题下应通过 dshwvAutoCloseRow(acState, key) 构建统一控件')
  has(/card\.appendChild\(acCtl\.el\)/, '统一控件应挂到卡片上')
  has(/var acSec\s*=\s*acCtl\.finalSec\(\)/, '保存分支应取 acCtl.finalSec() 作为最终秒数')
  has(/var acOn\s*=\s*acState\.on\s*===\s*true/, '开启状态应读 acState.on')
  // 初始值换算
  has(/var acDef\s*=\s*BUBBLE_AUTO_CLOSE_DEFAULTS\[key\]\s*\|\|\s*BUBBLE_AUTO_CLOSE_DEFAULTS\.alert/, '初始值应查默认值表')
  has(/var acCostMs\s*=\s*Math\.max\(0,\s*Math\.round\(Number\(turnCostCloseMs\)\s*\|\|\s*0\)\)/, 'cost 初始值应读 turnCostCloseMs')
  has(/acState\s*=\s*\{\s*on:\s*acCostMs\s*>\s*0,\s*sec:\s*acCostMs\s*>\s*0\s*\?\s*Math\.round\(acCostMs\s*\/\s*1000\)\s*:\s*0\s*\}/, 'cost 初始值应为毫秒→秒换算')
  has(/var acWait\s*=\s*waitEventAutoCloseOf\(cfg\)/, 'wait 初始值应走 waitEventAutoCloseOf（旧数据兼容）')
  has(/acState\s*=\s*\{\s*on:\s*acWait\.on,\s*sec:\s*acWait\.on\s*\?\s*\(acWait\.sec\s*>\s*0\s*\?\s*acWait\.sec\s*:\s*acDef\.sec\)\s*:\s*0\s*\}/, 'wait 初始值换算')
  has(/var acPOn\s*=\s*cfg\.autoClose\s*!==\s*false/, 'period 初始开关应为 autoClose !== false')
  has(/var acPSec\s*=\s*Math\.round\(Number\(cfg\.ttlSec\)\s*\|\|\s*0\)/, 'period 初始秒数应读 ttlSec')
  has(/acState\s*=\s*\{\s*on:\s*acPOn,\s*sec:\s*acPOn\s*\?\s*\(acPSec\s*>\s*0\s*\?\s*acPSec\s*:\s*acDef\.sec\)\s*:\s*0\s*\}/, 'period 初始值换算')
  has(/var acROn\s*=\s*cfg\.autoClose\s*!==\s*false/, 'alert/budget 初始开关应为 autoClose !== false')
  has(/var acRSec\s*=\s*Math\.round\(Number\(cfg\.ttlSec\)\s*\|\|\s*0\)/, 'alert/budget 初始秒数应读 ttlSec')
  has(/acState\s*=\s*\{\s*on:\s*acROn,\s*sec:\s*acROn\s*\?\s*\(acRSec\s*>\s*0\s*\?\s*acRSec\s*:\s*acDef\.sec\)\s*:\s*0\s*\}/, 'alert/budget 初始值换算')
  // period 保存分支：patch 与回传对象都带 autoClose/ttlSec
  has(/var edited = \{ lines: lines, frameId: pickedFrameId, autoClose: acOn, ttlSec: acSec \}/, '共用的编辑结果须携带 autoClose、ttlSec')
  has(/patchP\[periodKind\] = edited/, 'period 使用完整编辑结果')
  has(/saveUsageSettings\(\{\s*periodTip:\s*patchP\s*\}\)/, 'period 保存应 PUT periodTip 补丁')
  has(/edited\.ttlSet = true\s+patchEv\[waitKind\] = edited/, 'wait 额外写入 ttlSet')
  has(/saveUsageSettings\(\{\s*events:\s*patchEv\s*\}\)/, 'wait 保存应 PUT events 补丁')
  has(/if \(!saved \|\| editorClosed\) return\s+if \(commit\) commit\(\)\s+cleanup\(\)\s+if \(commit && onSave\) onSave\(edited\)/, '成功后才提交、关闭和回传完整编辑结果')
  has(/waitBubbleRearmTtl\(waitKind\)/, 'wait 保存后应调 waitBubbleRearmTtl(waitKind) 重设计时')
  // cost 保存分支：时长落 .dshw-size.json（setTurnCostClose），内容 PUT 不塞 autoClose/ttlSec 死键
  has(/turnCostCloseDefer\s*=\s*false/, 'cost 保存应先结束时长缓冲')
  has(/setTurnCostClose\(acSec\)/, 'cost 保存应调 setTurnCostClose(acSec) 落 .dshw-size.json')
  assert.equal(/turnCost:\s*\{\s*lines:\s*lines,\s*frameId:\s*pickedFrameId,\s*autoClose/.test(body), false,
    'cost 的内容 PUT 不应把 autoClose 塞进 turnCost（真实落点是 turnCostCloseMs）')
  assert.equal(/turnCost:\s*\{\s*lines:\s*lines,\s*frameId:\s*pickedFrameId,\s*ttlSec/.test(body), false,
    'cost 的内容 PUT 不应把 ttlSec 塞进 turnCost')
  // alert/budget 保存分支：onSave 对象带 autoClose/ttlSec（由调用方写回 settings/models）；
  // 编辑器本身不得直接改写 usageSet.alert/budget（落点由 onSave 调用方决定，避免模型覆盖路径被写错）
  has(/var o\s*=\s*\{\s*on:\s*chk\.checked,\s*lines:\s*lines,\s*frameId:\s*pickedFrameId,\s*autoClose:\s*acOn,\s*ttlSec:\s*acSec\s*\}/, 'alert/budget onSave 对象应带 autoClose/ttlSec')
  assert.equal(/usageSet\.(alert|budget)\s*=/.test(body), false, 'usageAlertBudgetEditor 不应直接写 usageSet.alert/budget（由 onSave 调用方决定落点）')
})

test('alert/budget 按模型保存链路（openModelAlertBudget）透传 autoClose/ttlSec', () => {
  const body = extractFunctionBody(code, 'openModelAlertBudget')
  assert.ok(body, '应能抽到 openModelAlertBudget 函数体')
  assert.match(body, /usageAlertBudgetEditor\(key,\s*function\s*\(o\)\s*\{/, '应通过 usageAlertBudgetEditor 的 onSave 回调保存')
  assert.match(body, /autoClose:\s*o\.autoClose\s*!==\s*false/, '保存对象应带 autoClose')
  assert.match(body, /ttlSec:\s*o\.ttlSec\s*!=\s*null\s*\?\s*o\.ttlSec\s*:\s*6/, '保存对象应带 ttlSec（缺省 6 秒）')
  assert.match(body, /patch\[key\]\s*=\s*next/, '模型设置补丁应带上 alert/budget 对象')
  assert.match(body, /postApiModels\(patch/, '应通过 api-models 路由保存模型设置')
})

test('W2 接线：bubbleItemAutoEl / renderBubbleItemAutoClose / openBubbleItem 调用 / 取消快照', () => {
  assert.match(code, /var bubbleItemAutoEl = null/, '应有 bubbleItemAutoEl 容器变量')
  assert.match(code, /bubbleItemAutoEl = document\.createElement\('div'\)/, '应创建 W2 控件容器')
  assert.match(code, /bubbleItemCard\.appendChild\(bubbleItemAutoEl\)/, '容器应挂在 W2 标题下方')
  const openBody = extractFunctionBody(code, 'openBubbleItem')
  assert.ok(openBody, '应能抽到 openBubbleItem')
  assert.match(openBody, /renderBubbleItemAutoClose\(\)/, 'openBubbleItem 应按当前编辑目标重建统一控件')
  assert.match(openBody, /bubbleItemSnap = JSON\.parse\(JSON\.stringify\(step\)\)/, '打开 W2 应拍整步快照（取消可还原 durationMs）')
  const renderBody = extractFunctionBody(code, 'renderBubbleItemAutoClose')
  assert.ok(renderBody, '应能抽到 renderBubbleItemAutoClose')
  assert.match(renderBody,/var target = step/,'分栏共用同一个关闭时间')
  assert.match(renderBody, /dshwvAutoCloseRow\(st,\s*'bubble',\s*\{/, 'W2 应复用统一控件（key=bubble）')
  assert.match(renderBody, /target\.durationMs = n \* 1000/, '开启时应把秒换算成毫秒写 target.durationMs')
  assert.match(renderBody, /target\.durationMs = 0/, '关闭时应写 target.durationMs=0（常驻）')
  assert.match(renderBody, /bubbleItemAutoEl\.appendChild\(ctl\.el\)/, '应把控件挂进 bubbleItemAutoEl')
  // W2 侧栏不再有旧的时长输入控件
  const sideBody = extractFunctionBody(code, 'renderBubbleItemSideSwitch')
  assert.ok(sideBody, '应能抽到 renderBubbleItemSideSwitch')
  assert.equal(sideBody.includes('durationMs'), false, 'W2 侧栏不再直接操作 durationMs')
  assert.equal(sideBody.includes('durationDefaultMs'), false, 'W2 侧栏不再有旧时长控件')
})

test('时段三菜单不再显示 {time} 说明；usageFillText 保留运行时 {time} 兼容替换', () => {
  // 用户可见的 {time} 说明文案不得再出现（含去注释源码；整份源码里也不应有这些旧说明）
  const forbidden = ['占位符：{time}', '{time} = 切换时刻', '{time}=切换时刻']
  for (const bad of forbidden) {
    assert.equal(code.includes(bad), false, `去注释源码不应再出现旧说明「${bad}」`)
    assert.equal(widgetSrc.includes(bad), false, `整份源码（含注释）不应再出现旧说明「${bad}」`)
  }
  // 去注释源码里不应再有 {time} 字面量（运行时代码用 /\{time\}/ 正则写法，不含未转义字面量）
  assert.equal(code.includes('{time}'), false, '去注释源码不应再出现 {time} 说明/字面量')
  const ptBubbleRow = extractFunctionBody(code, 'ptBubbleRow')
  assert.ok(ptBubbleRow, '应能抽到 ptBubbleRow')
  assert.equal(ptBubbleRow.includes('{time}'), false, '时段提示按钮 title 不应再提 {time}')
  // usageFillText 仍保留运行时 {time} 兼容替换
  const fillBody = extractFunctionBody(code, 'usageFillText')
  assert.ok(fillBody, '应能抽到 usageFillText')
  assert.match(fillBody, /\\\{time\\\}/, 'usageFillText 应保留 {time} 兼容替换（正则写法）')
  assert.match(fillBody, /replace\(\s*\/\\\{time\\\}\/g/, 'usageFillText 应实际执行 {time} 的全局替换')
  // 分钟数输入框（提前提醒）左对齐
  const panelBody = extractFunctionBody(code, 'openSoundSettingsPanel')
  assert.ok(panelBody, '应能抽到 openSoundSettingsPanel')
  assert.match(panelBody, /minInp\.style\.textAlign\s*=\s*'left'/, '提前提醒分钟数输入框应左对齐')
})

test('usageFillText 行为：旧内容里的 {time} 仍按 extra.time 替换（缺省为空），其余占位符不受影响', () => {
  const ctx = runVm([
    extractFunction('currencySymbol'),
    extractFunction('usageFillText'),
    'function soundSessionLabel(){ return "当前对话" }',
  ])
  const fill = ctx.usageFillText
  assert.equal(fill('{time} 切换到 {period}', null, null, null, null, { time: '09:30', period: '高峰' }), '09:30 切换到 高峰')
  assert.equal(fill('{time} 切换'), ' 切换', '{time} 缺省应替换为空串')
  assert.equal(fill('{minutes} 分钟后到 {period}', null, null, null, null, { minutes: 5, period: '高峰' }), '5 分钟后到 高峰')
  assert.equal(fill('{session}', null, null, null, '对话A'), '对话A', 'session 参数应替换 {session}')
  assert.equal(fill('{session}'), '当前对话', '未传 session 时回落 soundSessionLabel()')
  assert.equal(fill('¥{cost}', null, null, '1.23'), '¥1.23')
  assert.equal(fill('¥{cost} / {currency}{cost}',null,null,'1.23',null,{currency:'USD'}),'$1.23 / $1.23')
  assert.equal(fill('余额 {below} / 预算 {amount}', 5, 10), '余额 5 / 预算 10')
})

test('openSoundSettingsPanel：cost/period/wait/alert 与统一控件的同步、保存、恢复默认链路', () => {
  const body = extractFunctionBody(code, 'openSoundSettingsPanel')
  assert.ok(body, '应能抽到 openSoundSettingsPanel 函数体')
  // 默认秒数统一取默认值表
  assert.ok(body.includes("BUBBLE_AUTO_CLOSE_DEFAULTS.cost.on ? bubbleAutoCloseDefSec('cost') : 0"))
  assert.match(body, /turnCostCloseMs\s*=\s*TC_CLOSE_DEFAULT_SEC\s*\*\s*1000/, '恢复默认应把 turnCostCloseMs 设为默认秒数×1000（只改内存）')
  // 成本编辑器保存回调：同步自动关闭快照，避免面板「取消」回滚刚保存的时长
  assert.match(body, /snapTurnCostCloseMs\s*=\s*Math\.max\(0,\s*Math\.round\(Number\(o\.ttlSec\)\s*\|\|\s*0\)\)\s*\*\s*1000/, 'cost onSave 应同步自动关闭快照')
  assert.match(body, /if \(o\.autoClose === false\) snapTurnCostCloseMs = 0/, 'cost onSave 关闭态应把快照归零')
  // 等待事件内容编辑器保存回调：同步 autoClose/ttlSet/ttlSec 进面板缓冲
  assert.match(body, /if \(typeof o\.autoClose === 'boolean'\) \{ cfg\.autoClose = o\.autoClose; cfg\.ttlSet = o\.ttlSet === true \}/, 'wait onSave 应同步 autoClose/ttlSet')
  assert.match(body, /if \(o\.ttlSec != null && isFinite\(Number\(o\.ttlSec\)\)\) cfg\.ttlSec = Math\.max\(0, Number\(o\.ttlSec\)\)/, 'wait onSave 应同步 ttlSec')
  // 时段内容编辑器保存回调（ptEditSaved）：同步 autoClose/ttlSec 进 ptBuf
  assert.match(body, /if \(typeof o\.autoClose === 'boolean'\) ptBuf\[kind\]\.autoClose = o\.autoClose/, 'ptEditSaved 应同步 autoClose')
  assert.match(body, /if \(o\.ttlSec != null && isFinite\(Number\(o\.ttlSec\)\)\) ptBuf\[kind\]\.ttlSec = Math\.max\(0, Number\(o\.ttlSec\)\)/, 'ptEditSaved 应同步 ttlSec')
  // 恢复默认：时段三项回默认后带 autoClose/ttlSec
  assert.match(body, /var ptDef = usagePeriodNorm\(usagePeriodDefaults\(\)\)/, '时段恢复默认应经 usagePeriodNorm(usagePeriodDefaults())')
  // 保存载荷：events 用 soundEventOut（带 autoClose/ttlSet/ttlSec）；periodTip 发 ptBuf（带 autoClose/ttlSec）
  assert.match(body, /question:\s*soundEventOut\(sndBuf\.question,\s*true\)/, 'eventsPayload 应通过 soundEventOut 生成 question 载荷')
  assert.match(body, /approval:\s*soundEventOut\(sndBuf\.approval,\s*true\)/, 'eventsPayload 应通过 soundEventOut 生成 approval 载荷')
  assert.match(body, /turnCost:\s*soundEventOut\(sndBuf\.turnCost,\s*false\)/, 'eventsPayload 的 turnCost 不应带 autoClose/ttlSec')
  assert.match(body, /periodTip:\s*ptBuf/, 'saveAll 的 periodTip 载荷应带面板缓冲（含 autoClose/ttlSec）')
  assert.match(body, /if \(!saved \|\| closed\) return/, '主面板保存失败应保留缓冲')
  // 面板保存后按最新配置重设等待泡泡的自动关闭计时（恢复默认可能把 question/approval 改回常驻）
  assert.match(body, /waitBubbleRearmTtl\('question'\); waitBubbleRearmTtl\('approval'\)/, 'saveAll 后应重设 question/approval 的等待自动关闭计时')
  // 旧面板自动关闭控件已删
  for (const bad of ['tcCloseBuf', 'closeMsFromBuf', 'autoCloseRow']) {
    assert.equal(body.includes(bad), false, `openSoundSettingsPanel 内不应再出现旧标识 ${bad}`)
  }
})

test('时段提示运行时：usagePeriodDefaults/Norm 带 autoClose/ttlSec；usageRemindTtlMs 按配置换算毫秒', () => {
  const ctx = runVm([
    extractFunction('usagePeriodDefaultLines'),
    extractFunction('usagePeriodMinutesOf'),
    extractFunction('usagePeriodDefaults'),
    extractFunction('usagePeriodNorm'),
    extractFunction('usageRemindTtlMs'),
    `${extractVarDecl('USAGE_ALERT_TTL')}; ${extractVarDecl('USAGE_PERIOD_MIN_DEFAULT')};`,
  ])
  const ttl = ctx.USAGE_ALERT_TTL
  assert.equal(ttl, 6500)
  const defs = plain(ctx.usagePeriodDefaults())
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(defs[k].autoClose, true, `usagePeriodDefaults().${k}.autoClose 默认应开启`)
    assert.equal(defs[k].ttlSec, k === 'switch' ? 7 : 30)
    assert.equal(defs[k].ttlSec * 1000, k === 'switch' ? 7000 : 30000)
  }
  // 归一化：缺省沿用默认；显式 false/0 保留；非法值回落默认
  let norm = plain(ctx.usagePeriodNorm({}))
  assert.equal(norm.on, true)
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(norm[k].autoClose, true, `空配置归一化后 ${k}.autoClose 应默认开启`)
    assert.equal(norm[k].ttlSec, k === 'switch' ? 7 : 30)
  }
  assert.deepEqual(norm.advance.minutes, [10, 5, 3, 1], '提前分钟数默认应归一化为 [10,5,3,1]')
  norm = plain(ctx.usagePeriodNorm({
    switch: { autoClose: false, ttlSec: 0 },
    advance: { autoClose: 'nope', ttlSec: -3 },
    open: { ttlSec: 'abc' },
  }))
  assert.equal(norm.switch.autoClose, false, '显式 autoClose:false 应保留')
  assert.equal(norm.switch.ttlSec, 0, '显式 ttlSec:0 应保留（0 = 不自动关闭）')
  assert.equal(norm.advance.autoClose, true, '非布尔 autoClose 应回落默认 true')
  assert.equal(norm.advance.ttlSec, 30)
  assert.equal(norm.open.autoClose, true)
  assert.equal(norm.open.ttlSec, 30)
  norm = plain(ctx.usagePeriodNorm({ switch: { ttlSec: 12 }, open: { autoClose: false, ttlSec: 30 } }))
  assert.equal(norm.switch.ttlSec, 12, '显式 ttlSec 应保留')
  assert.equal(norm.switch.autoClose, true)
  assert.equal(norm.open.autoClose, false)
  assert.equal(norm.open.ttlSec, 30)

  // usageRemindTtlMs：提醒/预算/时段运行时停留毫秒
  // 注：现有实现（git HEAD 既有行为）在 autoClose!==false 且 ttlSec<=0 时返回 USAGE_ALERT_TTL(6500)，
  // 与函数上方注释「ttlSec<=0 → 不自动关闭(0)」不一致；统一控件关闭时会写 autoClose:false（走 0 分支），
  // 旧数据 {autoClose:true, ttlSec:0} 仍按 6500ms。lead 裁决保持既有实现、不顺手改；
  // 因此这里只钉无歧义路径（autoClose:false→0；6/6.5 秒→6000/6500；缺省→6500），不钉该历史歧义分支。
  const ms = ctx.usageRemindTtlMs
  assert.equal(ms({ autoClose: false, ttlSec: 6 }), 0, 'autoClose:false → 常驻（0）')
  assert.equal(ms({ autoClose: false, ttlSec: 0 }), 0)
  assert.equal(ms({ autoClose: true, ttlSec: 6 }), 6000, 'alert/budget 默认 6 秒 → 6000ms')
  assert.equal(ms({ autoClose: true, ttlSec: 6.5 }), 6500, 'period 显式传入 6.5 秒 → 6500ms')
  assert.equal(ms({ ttlSec: 5 }), 5000, '缺 autoClose 视为开启')
  assert.equal(ms({}), ttl, '旧配置缺 ttlSec 应回落 USAGE_ALERT_TTL')
  assert.equal(ms({ autoClose: true }), ttl, '缺 ttlSec 应回落 USAGE_ALERT_TTL')
  // 运行时时段气泡把换算结果交给队列
  const showPeriod = extractFunctionBody(code, 'showPeriodTipBubble')
  assert.ok(showPeriod, '应能抽到 showPeriodTipBubble')
  assert.match(showPeriod, /usagePeriodNorm\(usageSet && usageSet\.periodTip\)/, '时段气泡应先归一化 periodTip')
  assert.match(showPeriod, /ttlMs:\s*usageRemindTtlMs\(cfg\)/, '时段气泡 ttlMs 应按 usageRemindTtlMs(cfg) 计算')
})

test('时段默认使用 7/30/30 秒，旧配置的 6.5 秒仍取整成 7 秒', () => {

  const front = runVm([
    extractFunction('usagePeriodDefaultLines'),
    extractFunction('usagePeriodMinutesOf'),
    extractFunction('usagePeriodDefaults'),
    extractFunction('usagePeriodNorm'),
    `${extractVarDecl('USAGE_PERIOD_MIN_DEFAULT')};`,
  ])
  const defs = plain(front.usagePeriodDefaults())
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(defs[k].ttlSec, k === 'switch' ? 7 : 30)
    assert.equal(defs[k].ttlSec * 1000, k === 'switch' ? 7000 : 30000)
  }
  assert.equal(plain(front.usagePeriodNorm({})).switch.ttlSec, 7)
  const host = hostDefaultsCtx()
  const hu = plain(host.usageSettingsDefaults())
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(hu.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
    assert.equal(USAGE_SETTINGS_DEFAULTS.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
  }

  // —— 控件整秒口径：6.5 秒在控件里显示/提交为 7 秒；关闭→开启（恢复默认）也恢复为 7 秒 ——
  const ac = autoCloseCtx()
  const onState = { on: true, sec: 6.5 }
  const onCtl = ac.ctx.dshwvAutoCloseRow(onState, 'periodSwitch')
  const onParts = autoCloseParts(onCtl.el)
  assert.equal(onParts.minInp.value, '0')
  assert.equal(onParts.secInp.value, '7', '6.5 秒在控件里按整秒显示为 7 秒')
  assert.equal(onState.sec, 7, '控件初始化时把 6.5 秒规整为整秒 7')
  assert.equal(onCtl.finalSec(), 7, 'period 编辑器保存取 finalSec = 7')
  const offState = { on: false, sec: 0 }
  const offCtl = ac.ctx.dshwvAutoCloseRow(offState, 'periodSwitch')
  setChecked(autoCloseParts(offCtl.el).ck, true)
  assert.deepEqual(plain(offState), { on: true, sec: 7 }, '时段默认关闭→开启应恢复 7 秒（切换提示默认时长）')

  // —— usageAlertBudgetEditor 的 period 分支：初始值把 cfg.ttlSec 取整；保存用 acCtl.finalSec() 写入 patchP.ttlSec ——
  const body = extractFunctionBody(code, 'usageAlertBudgetEditor')
  assert.ok(body, '应能抽到 usageAlertBudgetEditor 函数体')
  assert.match(body, /var acPSec\s*=\s*Math\.round\(Number\(cfg\.ttlSec\)\s*\|\|\s*0\)/, 'period 初始秒数应把 cfg.ttlSec 取整（6.5→7）')
  assert.match(body, /acState\s*=\s*\{\s*on:\s*acPOn,\s*sec:\s*acPOn\s*\?\s*\(acPSec\s*>\s*0\s*\?\s*acPSec\s*:\s*acDef\.sec\)\s*:\s*0\s*\}/,
    'period 初始 state 用取整后的 acPSec（按子项使用默认秒数）')
  assert.match(body, /var acSec\s*=\s*acCtl\.finalSec\(\)/, 'period 保存应取控件 finalSec（整秒）')
  assert.match(body, /var edited = \{[^}]*ttlSec:\s*acSec[^}]*\}[\s\S]*patchP\[periodKind\] = edited/, '保存载荷的 ttlSec 应写入整秒 acSec（6.5→7）')

  const tableCtx = runVm([extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS')])
  assert.equal(tableCtx.BUBBLE_AUTO_CLOSE_DEFAULTS.periodSwitch.sec, 7)
})

/* ============================== 7. wait 运行时 ============================== */

test('wait 运行时：waitEventTtlMs 被 whaleSysOpenItem / whaleSysPush / showWaitBubble 使用（行为 + 静态）', () => {
  const ctx = runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('bubbleAutoCloseDefSec'),
    extractFunction('waitEventAutoCloseOf'),
    'var usageSet = null',
    extractFunction('waitEventCfg'),
    extractFunction('waitEventTtlMs'),
    `var whaleSysItem = null; var whaleSysQueue = []; var bubbleScene = null; var bubbleOn = true;
     var bubbleBox = {}; var textBox = {}; var turnCostCloseMs = 5000; var USAGE_ALERT_TTL = 6500;
     var whaleSysStickyTimer = null; var waitShown = false; var costBubbleActive = false; var whaleSysTimer = null;
     var __scene = []; var __rearms = [];
     function sceneOpen(kind, render, ttl){ __scene.push({ kind: kind, ttl: ttl }) }
     function waitBubbleRearmTtl(k){ __rearms.push(k); return true }
     function bubbleCostMods(){ return [] } function bubbleWaitMods(){ return [] } function bubbleRenderModules(){}
     function hideUsageAlertBubble(){} function whaleSysSwapNext(){ return false }
     function whaleSysQueueInsert(item){ whaleSysQueue.push(item); return 0 } function whaleSysTick(){}`,
    // waitEventTtlMs 现在会夹到 BUBBLE_TTL_MAX_MS；必须把该常量注入 vm，否则 ReferenceError 被 catch 吞成 0
    `${extractVarDecl('BUBBLE_TTL_MAX_MS')};`,
    extractFunction('whaleSysPickLines'),
    extractFunction('whaleSysPrepare'),
    extractFunction('whaleSysOpenItem'),
    extractFunction('whaleSysPush'),
    extractFunction('showWaitBubble'),
  ])
  const lastScene = () => plain(ctx.__scene[ctx.__scene.length - 1])
  // 1) 默认（自动关闭关闭）→ wait 气泡 ttl=0（常驻）
  ctx.usageSet = {}
  ctx.whaleSysOpenItem({ kind: 'wait', waitKind: 'question' })
  assert.deepEqual(lastScene(), { kind: 'wait', ttl: 0 }, '默认开启 whaleSysOpenItem 的 wait 应常驻（ttl=0）')
  assert.equal(ctx.whaleSysItem.ttlMs, 0)
  // 2) 显式开启 5 秒 → ttl=5000
  ctx.usageSet = { events: { approval: { autoClose: true, ttlSet: true, ttlSec: 5 } } }
  ctx.whaleSysOpenItem({ kind: 'wait', waitKind: 'approval' })
  assert.deepEqual(lastScene(), { kind: 'wait', ttl: 5000 }, '显式开启后 wait 应按 ttlSec 布自动关闭')
  assert.equal(ctx.whaleSysItem.ttlMs, 5000)
  // 3) 旧数据 autoClose:true 无 ttlSet → ttl=0
  ctx.usageSet = { events: { question: { autoClose: true, ttlSec: 180 } } }
  ctx.whaleSysOpenItem({ kind: 'wait', waitKind: 'question' })
  assert.deepEqual(lastScene(), { kind: 'wait', ttl: 0 }, '旧数据缺 ttlSet 应保持常驻')
  // 4) showWaitBubble：默认常驻
  ctx.usageSet = {}
  ctx.whaleSysItem = null; ctx.bubbleScene = null; ctx.whaleSysQueue.length = 0; ctx.__scene.length = 0
  ctx.showWaitBubble('question', { id: 'q1' })
  assert.deepEqual(lastScene(), { kind: 'wait', ttl: 0 }, 'showWaitBubble 默认应常驻（ttl=0）')
  assert.equal(ctx.whaleSysItem.waitKind, 'question')
  assert.equal(ctx.whaleSysItem.pendingId, 'q1')
  // 5) showWaitBubble：显式开启
  ctx.usageSet = { events: { approval: { autoClose: true, ttlSet: true, ttlSec: 5 } } }
  ctx.whaleSysItem = null; ctx.bubbleScene = null; ctx.whaleSysQueue.length = 0; ctx.__scene.length = 0
  ctx.showWaitBubble('approval', { id: 'a1' })
  assert.deepEqual(lastScene(), { kind: 'wait', ttl: 5000 }, 'showWaitBubble 显式开启应布 5 秒自动关闭')
  assert.equal(ctx.whaleSysItem.ttlMs, 5000)
  // 5b) 同类同一 pendingId 每秒重复上报 → 不重设计时器（避免旧定时器被反复清掉/延后）
  ctx.whaleSysItem = { kind: 'wait', waitKind: 'approval', pendingId: 'a1' }
  ctx.bubbleScene = { kind: 'wait' }
  ctx.__scene.length = 0
  ctx.showWaitBubble('approval', { id: 'a1' })
  assert.equal(ctx.__scene.length, 0, '同一 pendingId 不重开')
  ctx.showWaitBubble('approval', { id: 'a1-new' })
  assert.deepEqual(lastScene(), {kind:'wait',ttl:5000}, '新 pending 独立选择表情并重设计时')
  assert.equal(ctx.whaleSysItem.pendingId, 'a1-new')
  // 6) 正在显示 question、切到 approval（不同类原地替换）→ sceneOpen 用新类型的 ttl
  ctx.whaleSysItem = { kind: 'wait', waitKind: 'question', pendingId: 'q2' }
  ctx.bubbleScene = { kind: 'wait' }
  ctx.__scene.length = 0
  ctx.showWaitBubble('approval', { id: 'a2' })
  assert.deepEqual(lastScene(), { kind: 'wait', ttl: 5000 }, '换类型时 showWaitBubble 应按新类型 ttl 重开')
  assert.equal(ctx.whaleSysItem.waitKind, 'approval')
  // 7) whaleSysPush 的换类型分支同样读 waitEventTtlMs
  ctx.whaleSysItem = { kind: 'wait', waitKind: 'question', pendingId: 'q3' }
  ctx.bubbleScene = { kind: 'wait' }
  ctx.__scene.length = 0
  ctx.usageSet = { events: { approval: { autoClose: true, ttlSet: true, ttlSec: 5 } } }
  const pushed = ctx.whaleSysPush({ kind: 'wait', waitKind: 'approval', pendingId: 'a3' })
  assert.equal(pushed, true)
  assert.deepEqual(lastScene(), { kind: 'wait', ttl: 5000 }, 'whaleSysPush 换类型应按 waitEventTtlMs 重开')
  assert.equal(ctx.whaleSysItem.waitKind, 'approval')
  assert.equal(ctx.whaleSysItem.ttlMs, 5000)

  // 静态：三个函数体都必须调用 waitEventTtlMs
  for (const fn of ['whaleSysOpenItem', 'whaleSysPush', 'showWaitBubble']) {
    const body = extractFunctionBody(code, fn)
    assert.ok(body, `应能抽到 ${fn}`)
    assert.match(body, /waitEventTtlMs\(/, `${fn} 应通过 waitEventTtlMs 读取等待自动关闭配置`)
  }
  // waitEventTtlMs 结果应夹到 BUBBLE_TTL_MAX_MS
  const ttlBody = extractFunctionBody(code, 'waitEventTtlMs')
  assert.match(ttlBody, /Math\.min\(BUBBLE_TTL_MAX_MS,/, 'waitEventTtlMs 应夹到 BUBBLE_TTL_MAX_MS')
})

test('bubbleAutoClose 的 wait 分支：自动关闭时记住 waitDismissedId（防止每秒轮询重弹）', () => {
  const ctx = runVm([
    `var bubbleTtlTimer = 1; var bubbleScene = null; var whaleSysItem = null;
     var waitPendingId = ''; var waitDismissedId = ''; var dismissedWaits = new Set(); var __calls = [];
     function bubbleTtlClear(){ __calls.push('clear') }
     function whaleSysSwapNext(){ return false }
     function hideCostBubble(){ __calls.push('hideCostBubble') }
     function hideUsageAlertBubble(){ __calls.push('hideUsageAlertBubble') }
     function hideWaitBubble(){ __calls.push('hideWaitBubble') }
     function hideBubble(){ __calls.push('hideBubble') }`,
    extractFunction('bubbleAutoClose'),
  ])
  // 1) 正在显示等待泡，且 whaleSysItem 带 pendingId → 记下该 id 并收起
  ctx.bubbleScene = { kind: 'wait' }
  ctx.whaleSysItem = { kind: 'wait', waitKind: 'question', pendingId: 'p1' }
  ctx.waitPendingId = 'p1'
  ctx.bubbleAutoClose()
  assert.equal(ctx.waitDismissedId, 'p1', '自动关闭等待泡后应记录 waitDismissedId 防止轮询重弹')
  assert.equal(ctx.__calls.includes('hideWaitBubble'), true, '应走 hideWaitBubble 收起等待泡')
  assert.equal(ctx.__calls.includes('hideBubble'), false, '不应误走普通 hideBubble')
  assert.equal(ctx.bubbleTtlTimer, null, 'TTL 计时器应清空')
  // 2) whaleSysItem 已空时回退 waitPendingId
  ctx.__calls.length = 0
  ctx.waitDismissedId = ''
  ctx.whaleSysItem = null
  ctx.bubbleScene = { kind: 'wait' }
  ctx.waitPendingId = 'p2'
  ctx.bubbleAutoClose()
  assert.equal(ctx.waitDismissedId, 'p2', 'whaleSysItem 为空时应回退 waitPendingId')
  assert.equal(ctx.__calls.includes('hideWaitBubble'), true)
  // 3) whaleSysItem.pendingId 优先于 waitPendingId
  ctx.waitDismissedId = ''
  ctx.whaleSysItem = { kind: 'wait', waitKind: 'approval', pendingId: 'p3' }
  ctx.waitPendingId = 'p-old'
  ctx.bubbleAutoClose()
  assert.equal(ctx.waitDismissedId, 'p3', 'whaleSysItem.pendingId 应优先')
  // 4) 非 wait 场景不受影响：cost/alert/null 各自走原收起逻辑，不写 waitDismissedId
  ctx.waitDismissedId = 'keep'
  ctx.whaleSysItem = null
  ctx.__calls.length = 0
  ctx.bubbleScene = { kind: 'cost' }
  ctx.bubbleAutoClose()
  assert.equal(ctx.waitDismissedId, 'keep', '非 wait 场景不应改 waitDismissedId')
  assert.equal(ctx.__calls.includes('hideCostBubble'), true)
  ctx.bubbleScene = { kind: 'alert' }
  ctx.bubbleAutoClose()
  assert.equal(ctx.__calls.includes('hideUsageAlertBubble'), true)
  ctx.bubbleScene = null
  ctx.bubbleAutoClose()
  assert.equal(ctx.__calls.includes('hideBubble'), true, '普通场景应走 hideBubble')
  assert.equal(ctx.waitDismissedId, 'keep')

  // 静态：pollWaitState 跳过已点掉/已自动关闭的挂起；挂起解除时复位标记；dismissWaitBubble 也记 id
  const poll = extractFunctionBody(code, 'pollWaitState')
  assert.ok(poll, '应能抽到 pollWaitState')
  assert.deepEqual([...ctx.dismissedWaits], ['p1','p2','p3'])
  assert.match(poll, /waitPendingId !== waitDismissedId && .*?!dismissedWaits.has\(waitPendingId\)[\s\S]*?showWaitBubble\(/, '已收起的挂起不得再触发 showWaitBubble')
  assert.match(poll, /waitPendingId = waitDismissedId = ''/, '挂起解除时应复位 waitPendingId/waitDismissedId')
  const dismiss = extractFunctionBody(code, 'dismissWaitBubble')
  assert.ok(dismiss, '应能抽到 dismissWaitBubble')
  assert.match(dismiss, /waitDismissedId = id; dismissedWaits.add[(]id[)]/, '用户点掉等待泡时也应记录当前气泡 id')
})

test('waitBubbleRearmTtl：当前显示等待泡时按最新配置重设定时器；0=清计时器；超大值夹到 BUBBLE_TTL_MAX_MS', () => {
  const ctx = runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('bubbleAutoCloseDefSec'),
    extractFunction('waitEventAutoCloseOf'),
    'var usageSet = null',
    extractFunction('waitEventCfg'),
    extractFunction('waitEventTtlMs'),
    `${extractVarDecl('BUBBLE_TTL_MAX_MS')};`,
    `var bubbleScene = null; var whaleSysItem = null; var bubbleTtlTimer = null;
     var __armed = []; var __cleared = 0; var __timers = []; var __nextId = 1;
     function bubbleAutoClose(){}
     function bubbleTtlArmed(ms){ __armed.push(ms) }
     function bubbleTtlClear(){ __cleared++ }
     function setTimeout(fn, ms){ var t = { id: __nextId++, fn: fn, ms: ms }; __timers.push(t); return t.id }
     function clearTimeout(){ __cleared++ }`,
    extractFunction('waitBubbleRearmTtl'),
  ])
  const rearm = ctx.waitBubbleRearmTtl
  // 1) 当前不是等待场景 → 不处理
  ctx.bubbleScene = { kind: 'cost' }
  assert.equal(rearm('question'), false, '非等待场景不应重设计时器')
  assert.equal(ctx.__timers.length, 0)
  assert.equal(ctx.__armed.length, 0)
  // 2) 等待场景但类型不匹配 → 不处理（当前显示 question 时对 approval rearm 无效）
  ctx.bubbleScene = { kind: 'wait', ttlMs: 0 }
  ctx.whaleSysItem = { kind: 'wait', waitKind: 'question', pendingId: 'q1', ttlMs: 0 }
  assert.equal(rearm('approval'), false, '当前显示 question 时 approval 的 rearm 不应生效')
  assert.equal(ctx.__timers.length, 0)
  // 3) 同一类型开启 5 秒 → 重设 5000ms 计时器并同步 ttlMs
  ctx.usageSet = { events: { question: { autoClose: true, ttlSet: true, ttlSec: 5 } } }
  assert.equal(rearm('question'), true)
  assert.equal(ctx.bubbleScene.ttlMs, 5000, 'bubbleScene.ttlMs 应更新为新时长')
  assert.equal(ctx.whaleSysItem.ttlMs, 5000, '队列项 ttlMs 应同步')
  assert.deepEqual(plain(ctx.__armed), [5000], '应同步自动关闭截止时刻')
  assert.equal(ctx.__timers.length, 1)
  assert.equal(ctx.__timers[0].ms, 5000)
  assert.equal(ctx.__timers[0].fn, ctx.bubbleAutoClose, '计时器回调应是 bubbleAutoClose')
  // 4) 配置改成关闭（ttl=0）→ 清计时器，场景与队列项 ttlMs 归零
  ctx.usageSet = {}
  const clearedBefore = ctx.__cleared
  assert.equal(rearm('question'), true)
  assert.equal(ctx.bubbleScene.ttlMs, 0)
  assert.equal(ctx.whaleSysItem.ttlMs, 0)
  assert.equal(ctx.bubbleTtlTimer, null)
  assert.ok(ctx.__cleared > clearedBefore, 'ttl=0 时应 clearTimeout 并清截止时刻')
  assert.equal(ctx.__timers.length, 1, 'ttl=0 时不应再布新计时器')
  // 5) 超大秒数 → 夹到 BUBBLE_TTL_MAX_MS（避免 setTimeout 溢出后立即触发）
  ctx.usageSet = { events: { question: { autoClose: true, ttlSet: true, ttlSec: 999999999 } } }
  assert.equal(rearm('question'), true)
  assert.equal(ctx.bubbleScene.ttlMs, ctx.BUBBLE_TTL_MAX_MS, 'bubbleScene.ttlMs 应夹到上限')
  assert.equal(ctx.whaleSysItem.ttlMs, ctx.BUBBLE_TTL_MAX_MS)
  assert.equal(ctx.__timers[ctx.__timers.length - 1].ms, ctx.BUBBLE_TTL_MAX_MS, 'setTimeout 延迟应夹到上限')
  assert.equal(ctx.__armed[ctx.__armed.length - 1], ctx.BUBBLE_TTL_MAX_MS)
  // 6) whaleSysItem 为空但场景仍是 wait → 按传入 kind 重设，不炸
  ctx.whaleSysItem = null
  ctx.usageSet = { events: { approval: { autoClose: true, ttlSet: true, ttlSec: 3 } } }
  assert.equal(rearm('approval'), true)
  assert.equal(ctx.bubbleScene.ttlMs, 3000)
  assert.equal(ctx.__timers[ctx.__timers.length - 1].ms, 3000)
  // 静态：实现里必须夹到 BUBBLE_TTL_MAX_MS
  const rearmBody = extractFunctionBody(code, 'waitBubbleRearmTtl')
  assert.match(rearmBody, /Math\.min\(BUBBLE_TTL_MAX_MS,/, 'waitBubbleRearmTtl 应夹到 BUBBLE_TTL_MAX_MS')
})

test('sceneOpen 与 bubbleTtlArmed：自动关闭毫秒数夹到 BUBBLE_TTL_MAX_MS；0/负值视为常驻', () => {
  // —— bubbleTtlArmed：写入截止时刻时夹到上限 ——
  const armedCtx = runVm([
    `${extractVarDecl('BUBBLE_TTL_MAX_MS')};`,
    'var bubbleTtlDeadline = 0;',
    extractFunction('bubbleTtlArmed'),
  ])
  const t0 = Date.now()
  armedCtx.bubbleTtlArmed(5000)
  const t1 = Date.now()
  assert.ok(armedCtx.bubbleTtlDeadline >= t0 + 5000 && armedCtx.bubbleTtlDeadline <= t1 + 5000,
    'bubbleTtlArmed(5000) 应写入 now+5000 的截止时刻')
  const t2 = Date.now()
  armedCtx.bubbleTtlArmed(99999999999)
  const t3 = Date.now()
  assert.equal(armedCtx.bubbleTtlDeadline >= t2 + 2147483647 && armedCtx.bubbleTtlDeadline <= t3 + 2147483647, true,
    'bubbleTtlArmed 超大值应夹到 BUBBLE_TTL_MAX_MS（now+2147483647）')
  assert.ok(armedCtx.bubbleTtlDeadline - Date.now() <= 2147483647, '截止时刻距现在不得超过上限')
  armedCtx.bubbleTtlArmed(0)
  assert.equal(armedCtx.bubbleTtlDeadline, 0, '0 = 常驻，截止时刻应清零')
  armedCtx.bubbleTtlArmed(-5)
  assert.equal(armedCtx.bubbleTtlDeadline, 0, '负值 = 常驻，截止时刻应清零')

  // —— sceneOpen：入口处夹到上限，并把夹取后的值交给计时器/事件/场景 ——
  const ctx = runVm([
    `${extractVarDecl('BUBBLE_TTL_MAX_MS')};`,
    `var bubbleShown = false; var bubbleScene = null; var costBubbleActive = false; var bubbleRandomActive = false;
     var lastHintText = null; var bubbleTtlTimer = null; var bubbleSwapTimer = null;
     var __armed = []; var __cleared = 0; var __timers = []; var __emits = []; var __nextId = 1; var __rendered = 0;
     var gifEl = { style: {} }; var textBox = { style: {} }; var bubbleBox = { classList: { add(){}, remove(){} } };
     function sysFrameIdOf(){ return '' } function frameById(){ return null } function applyDefaultFrame(){}
     function applyBubbleFrameFor(){} function bubbleClearAll(){} function bubbleClearModuleRows(){}
     function bubbleTtlArmed(ms){ __armed.push(ms) } function bubbleTtlClear(){ __cleared++ }
     function bubbleAutoClose(){} function dshwEmit(name, payload){ __emits.push({ name: name, payload: payload }) }
     function setTimeout(fn, ms){ var t = { id: __nextId++, fn: fn, ms: ms }; __timers.push(t); return t.id }
     function clearTimeout(){}`,
    extractFunction('sceneOpen'),
  ])
  const open = (kind, ttl) => {
    ctx.bubbleShown = false
    ctx.bubbleScene = null
    ctx.bubbleTtlTimer = null
    ctx.__armed.length = 0
    ctx.__timers.length = 0
    ctx.__emits.length = 0
    ctx.__rendered = 0
    ctx.sceneOpen(kind, function () { ctx.__rendered++ }, ttl)
    return {
      scene: plain(ctx.bubbleScene),
      armed: plain(ctx.__armed),
      timers: plain(ctx.__timers.map((t) => t.ms)),
      emit: plain(ctx.__emits[ctx.__emits.length - 1]),
      rendered: ctx.__rendered,
    }
  }
  // 正常值：5000ms 原样生效
  let r = open('wait', 5000)
  assert.equal(r.scene.kind, 'wait')
  assert.equal(r.scene.ttlMs, 5000)
  assert.deepEqual(r.armed, [5000])
  assert.deepEqual(r.timers, [5000])
  assert.equal(r.rendered, 1, 'sceneOpen 应调用渲染回调')
  assert.deepEqual(r.emit, { name: 'bubble', payload: { kind: 'wait', ttlMs: 5000, open: true } })
  // 超大值：入口夹到 BUBBLE_TTL_MAX_MS，场景/计时器/截止时刻/事件全部使用夹取后的值
  r = open('wait', 99999999999)
  assert.equal(r.scene.ttlMs, 2147483647, 'sceneOpen 应把超大 ttlMs 夹到上限')
  assert.deepEqual(r.armed, [2147483647])
  assert.deepEqual(r.timers, [2147483647])
  assert.deepEqual(r.emit.payload, { kind: 'wait', ttlMs: 2147483647, open: true })
  // 0 / 负值 / 非法值：常驻（不布计时器、不写截止时刻、事件 ttlMs=0）
  for (const bad of [0, -5, 'abc', NaN]) {
    r = open('wait', bad)
    assert.equal(r.scene.ttlMs, 0, `ttlMs=${String(bad)} 应视为常驻`)
    assert.deepEqual(r.armed, [], `ttlMs=${String(bad)} 不应写自动关闭截止时刻`)
    assert.deepEqual(r.timers, [], `ttlMs=${String(bad)} 不应布 setTimeout`)
    assert.equal(r.emit.payload.ttlMs, 0)
  }
  // 静态：入口夹取与 bubbleTtlArmed 的夹取都存在
  const sceneBody = extractFunctionBody(code, 'sceneOpen')
  assert.match(sceneBody, /ttlMs = \(ttlMs > 0\) \? Math\.min\(BUBBLE_TTL_MAX_MS, Math\.round\(Number\(ttlMs\) \|\| 0\)\) : 0/, 'sceneOpen 入口应夹到 BUBBLE_TTL_MAX_MS')
  const armedBody = extractFunctionBody(code, 'bubbleTtlArmed')
  assert.match(armedBody, /Math\.min\(BUBBLE_TTL_MAX_MS, Math\.round\(Number\(ttlMs\) \|\| 0\)\)/, 'bubbleTtlArmed 应夹到 BUBBLE_TTL_MAX_MS')
})

test('bubbleShowSeqNext：默认时长、常驻与分栏时长', () => {
  const ctx = runVm([
    extractFunction('bubbleIsChoice'),
    `var bubbleSeq = []; var bubbleSeqIdx = 0; var durationDefaultMs = 5000; var bubbleRandomLines = null;
     var __scenes = [];
     function hideBubble(){ __scenes.push({ kind: '__hide', ttl: 0 }) }
     function applyBubbleFrameFor(){}
     function sceneOpen(kind, render, ttl){ __scenes.push({ kind: kind, ttl: ttl }) }
     function bubbleRenderDefault(){} function bubbleRenderModules(){} function bubbleRenderRandom(){} function pickRandomLines(){ return [] }
    `,
    extractFunction('bubbleShowSeqNext'),
  ])
  const runStep = (step, globalMs) => {
    ctx.bubbleSeq = [step]
    ctx.bubbleSeqIdx = 0
    ctx.durationDefaultMs = globalMs
    ctx.__scenes.length = 0
    ctx.bubbleShowSeqNext()
    return plain(ctx.__scenes[ctx.__scenes.length - 1])
  }
  // 未设时长 → 用全局 durationDefaultMs
  assert.deepEqual(runStep({ kind: 'custom', modules: [] }, 5000), { kind: 'custom', ttl: 5000 })
  assert.deepEqual(runStep({ kind: 'custom', modules: [] }, 0), { kind: 'custom', ttl: 0 }, '全局 0 → 常驻')
  assert.deepEqual(runStep({ kind: 'custom', modules: [] }, 8000), { kind: 'custom', ttl: 8000 })
  // durationDefaultMs 缺失/非法 → 兜底 5000（旧代码会得到 undefined/NaN 或误关）
  assert.deepEqual(runStep({ kind: 'custom', modules: [] }, undefined), { kind: 'custom', ttl: 5000 }, 'durationDefaultMs 缺失应兜底 5000')
  assert.deepEqual(runStep({ kind: 'custom', modules: [] }, NaN), { kind: 'custom', ttl: 5000 }, 'durationDefaultMs 非法应兜底 5000')
  // 步骤级 durationMs 优先于全局
  assert.deepEqual(runStep({ kind: 'custom', modules: [], durationMs: 2500 }, 5000), { kind: 'custom', ttl: 2500 })
  assert.deepEqual(runStep({ kind: 'custom', modules: [], durationMs: 0 }, 5000), { kind: 'custom', ttl: 0 }, '显式 0 优先于全局 → 常驻')
  assert.deepEqual(runStep({kind:'columns',durationMs:1500,options:[{item:{durationMs:500}},{item:{}}]},5000),
    {kind:'custom',ttl:1500})
  const body = extractFunctionBody(code, 'bubbleShowSeqNext')
  assert.match(body, /if \(durMs === null\) durMs = \(typeof durationDefaultMs === 'number' && isFinite\(durationDefaultMs\)\) \? durationDefaultMs : 5000/, 'bubbleShowSeqNext 应对 durationDefaultMs 做 5000 兜底')
})

/* ============================== 8. 宿主默认值与旧数据兼容 ============================== */

function hostDefaultsCtx() {
  return runVm([
    extractFunction('waitDefaultLines', hostCode),
    extractFunction('periodDefaultLines', hostCode),
    extractFunction('periodMinutesNorm', hostCode),
    extractFunction('nonNegSecOr', hostCode),
    extractFunction('soundEventsDefaults', hostCode),
    extractFunction('usageSettingsDefaults', hostCode),
  ])
}

test('每轮消耗模板：首装、恢复默认、无配置回退使用同一份四行内容', () => {
  const defaults=hostDefaultsCtx().usageSettingsDefaults().turnCost
  const client=runVm([extractFunction('usageTurnCostDefaultLines'),extractFunction('usageTurnCostLines')], {usageSet:{}})
  const plain=v=>JSON.parse(JSON.stringify(v))
  const lines=plain(defaults.lines)
  assert.equal(defaults.frameId,'')
  assert.deepEqual(lines.map(m=>m.text||m.tpl),['上一轮对话消耗:','{turn_tokens_short} tokens','{turn_amount}','今日已用 {expense_ds}'])
  assert.deepEqual(plain(client.usageTurnCostDefaultLines()),lines)
  assert.deepEqual(plain(client.usageTurnCostLines()),lines)
  client.usageSet.turnCost={lines:[{type:'text',text:'我的模板'}]}
  assert.equal(client.usageTurnCostLines()[0].text,'我的模板')
})

function hostReadCtx() {
  return runVm([
    `var __ledger = { settings: {} };
     function readUsageLedger(){ return __ledger }
     function readApiRegistry(){ return { models: [] } }
     var API_BUILTIN_ID = 'deepseek';`,
    extractFunction('waitDefaultLines', hostCode),
    extractFunction('periodDefaultLines', hostCode),
    extractFunction('periodMinutesNorm', hostCode),
    extractFunction('nonNegSecOr', hostCode),
    extractFunction('soundEventsDefaults', hostCode),
    extractFunction('usageSettingsDefaults', hostCode),
    extractFunction('readUsageSettings', hostCode),
  ])
}

test('host 默认值：soundEventsDefaults 与 usageSettingsDefaults（抽取执行）', () => {
  const ctx = hostDefaultsCtx()
  const ev = plain(ctx.soundEventsDefaults())
  // question/approval：默认关闭（等待泡泡常驻），保留旧默认秒数 180，ttlSet:false
  for (const [k, sel] of [['question', 'frag:ask_a'], ['approval', 'frag:approve_a']]) {
    assert.equal(ev[k].autoClose, false, `soundEventsDefaults().${k}.autoClose 默认应 false`)
    assert.equal(ev[k].ttlSec, 180, `soundEventsDefaults().${k}.ttlSec 默认应 180`)
    assert.equal(ev[k].ttlSet, false, `soundEventsDefaults().${k}.ttlSet 默认应 false`)
    assert.equal(ev[k].on, true)
    assert.equal(ev[k].soundOn, true)
    assert.equal(ev[k].sel, sel)
    assert.equal(ev[k].bubbleOn, true)
    assert.ok(Array.isArray(ev[k].lines) && ev[k].lines.length > 0, `soundEventsDefaults().${k} 应带默认内容 lines`)
  }
  // turnCost 不得带 autoClose/ttlSec/soundOn 死键
  for (const k of ['autoClose', 'ttlSec', 'soundOn']) {
    assert.equal(k in ev.turnCost, false, `soundEventsDefaults().turnCost 不应包含 ${k}`)
  }
  assert.equal(ev.turnCost.volSet, false)
  assert.equal(ev.turnCost.bubbleOn, true)
  // usageSettingsDefaults
  const u = plain(ctx.usageSettingsDefaults())
  assert.equal(u.taskEnd.on, true)
  assert.equal(u.taskEnd.sel, 'frag:cost_a')
  assert.equal(u.alert.autoClose, true, 'alert 默认 autoClose:true')
  assert.equal(u.alert.ttlSec, 6, 'alert 默认 ttlSec:6')
  assert.equal(u.budget.autoClose, true, 'budget 默认 autoClose:true')
  assert.equal(u.budget.ttlSec, 6, 'budget 默认 ttlSec:6')
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(u.periodTip[k].autoClose, true, `periodTip.${k}.autoClose 默认应 true`)
    assert.equal(u.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
  }
  assert.equal(u.periodTip.on, true)
  assert.equal(u.periodTip.switch.on, true)
  assert.equal(u.periodTip.advance.on, true)
  assert.equal(u.periodTip.open.on, false, 'open 子项默认关（保持既有默认）')
  assert.deepEqual(u.periodTip.advance.minutes, [10, 5, 3, 1])
  assert.equal(u.events.question.autoClose, false)
  assert.equal(u.events.question.ttlSec, 180)
  assert.equal(u.events.question.ttlSet, false)
  assert.equal(u.events.turnCost.autoClose, undefined)
})

test('host readUsageSettings：空账本返回新默认（question/approval 关闭、alert/budget 6 秒、periodTip 7/30/30 秒）', () => {
  const ctx = hostReadCtx()
  ctx.__ledger.settings = {}
  const d = plain(ctx.readUsageSettings())
  for (const k of ['question', 'approval']) {
    assert.equal(d.events[k].autoClose, false, `空账本 events.${k}.autoClose 应默认 false`)
    assert.equal(d.events[k].ttlSec, 180, `空账本 events.${k}.ttlSec 应默认 180`)
    assert.equal(d.events[k].ttlSet, false, `空账本 events.${k}.ttlSet 应默认 false`)
    assert.equal(d.events[k].on, true)
  }
  assert.equal(d.alert.autoClose, true)
  assert.equal(d.alert.ttlSec, 6)
  assert.equal(d.budget.autoClose, true)
  assert.equal(d.budget.ttlSec, 6)
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(d.periodTip[k].autoClose, true, `空账本 periodTip.${k}.autoClose 应默认 true`)
    assert.equal(d.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
  }
  assert.equal(d.periodTip.on, true)
  assert.equal(d.periodTip.open.on, false)
  assert.deepEqual(d.periodTip.advance.minutes, [10, 5, 3, 1])
  // 内置模型沿用顶层 alert/budget
  assert.equal(d.models.deepseek.alert.autoClose, true)
  assert.equal(d.models.deepseek.alert.ttlSec, 6)
  assert.equal(d.models.deepseek.budget.autoClose, true)
  assert.equal(d.models.deepseek.budget.ttlSec, 6)
})

test('host readUsageSettings：question/approval 旧 autoClose:true 无 ttlSet → 按关闭；保留 ttlSec/未知字段；不写盘', () => {
  const ctx = hostReadCtx()
  ctx.__ledger.settings = {
    events: {
      // 旧版本默认：autoClose:true、ttlSec:180（内核从未消费）但没有 ttlSet:true
      question: { autoClose: true, ttlSec: 180, legacyQuestionField: 'keep' },
      approval: { autoClose: true, ttlSec: 90, legacyApprovalField: 'keep' },
    },
  }
  const before = JSON.stringify(ctx.__ledger)
  const d = plain(ctx.readUsageSettings())
  assert.equal(d.events.question.autoClose, false, '旧数据 autoClose:true 无 ttlSet → 读侧按关闭')
  assert.equal(d.events.question.ttlSet, false, '缺 ttlSet 时读回 false')
  assert.equal(d.events.question.ttlSec, 180, '旧 ttlSec 应保留')
  assert.equal(d.events.question.legacyQuestionField, 'keep', '未知字段应保留')
  assert.equal(d.events.question.on, true, '其它默认字段应补齐')
  assert.equal(d.events.question.bubbleOn, true)
  assert.equal(d.events.approval.autoClose, false, 'approval 旧数据同样按关闭')
  assert.equal(d.events.approval.ttlSet, false)
  assert.equal(d.events.approval.ttlSec, 90, '旧 ttlSec 90 应保留')
  assert.equal(d.events.approval.legacyApprovalField, 'keep')
  assert.equal(JSON.stringify(ctx.__ledger), before, '读侧兼容处理不得写盘（磁盘仍为旧 autoClose:true 且无 ttlSet）')
})

test('host readUsageSettings：显式 ttlSet:true 才算开启；ttlSec 0 保留；非法 ttlSec/autoClose 归一化', () => {
  const ctx = hostReadCtx()
  // 新控件保存：autoClose:true + ttlSet:true → 保持开启
  ctx.__ledger.settings = {
    events: {
      question: { autoClose: true, ttlSet: true, ttlSec: 5 },
      approval: { autoClose: true, ttlSet: true, ttlSec: 0 },
    },
  }
  let d = plain(ctx.readUsageSettings())
  assert.equal(d.events.question.autoClose, true, '显式 ttlSet:true 时 autoClose 应保持 true')
  assert.equal(d.events.question.ttlSet, true)
  assert.equal(d.events.question.ttlSec, 5)
  assert.equal(d.events.approval.autoClose, true)
  assert.equal(d.events.approval.ttlSet, true)
  assert.equal(d.events.approval.ttlSec, 0, 'ttlSec:0 是合法值，应保留（不得回落 180）')
  // autoClose:false + ttlSet:true → 关闭，ttlSet 归一为 false
  ctx.__ledger.settings = {
    events: {
      question: { autoClose: false, ttlSet: true, ttlSec: 30 },
      approval: { autoClose: false, ttlSet: false, ttlSec: 180 },
    },
  }
  d = plain(ctx.readUsageSettings())
  assert.equal(d.events.question.autoClose, false)
  assert.equal(d.events.question.ttlSet, false, 'autoClose:false 时 ttlSet 应归一为 false')
  assert.equal(d.events.question.ttlSec, 30, '关闭时 ttlSec 仍保留')
  assert.equal(d.events.approval.autoClose, false)
  assert.equal(d.events.approval.ttlSet, false)
  // 非法值：非数值/负 ttlSec 回落 180；非 true 的 autoClose 归一为 false
  ctx.__ledger.settings = {
    events: {
      question: { autoClose: true, ttlSet: true, ttlSec: 'abc' },
      approval: { autoClose: 'yes', ttlSet: true, ttlSec: -5 },
    },
  }
  d = plain(ctx.readUsageSettings())
  assert.equal(d.events.question.autoClose, true)
  assert.equal(d.events.question.ttlSet, true)
  assert.equal(d.events.question.ttlSec, 180, '非数值 ttlSec 应回落默认 180')
  assert.equal(d.events.approval.autoClose, false, '非布尔 true 的 autoClose 应归一为 false')
  assert.equal(d.events.approval.ttlSet, false)
  assert.equal(d.events.approval.ttlSec, 180, '负 ttlSec 应回落默认 180')
})

test('host readUsageSettings：periodTip 子项 autoClose/ttlSec 归一化（缺省 7/30/30 秒、显式 false/0 保留、非法回落）', () => {
  const ctx = hostReadCtx()
  ctx.__ledger.settings = {
    periodTip: {
      on: true,
      switch: { lines: [{ type: 'text', text: '旧切换文案' }], frameId: 'frame_x' },
      advance: { minutes: '5, 3 3 0 99', customAdvance: 'keep' },
      open: { lines: [] },
    },
  }
  let d = plain(ctx.readUsageSettings())
  for (const k of ['switch', 'advance', 'open']) {
    assert.equal(d.periodTip[k].autoClose, true, `旧数据缺 autoClose 时 ${k} 应回落默认 true`)
    assert.equal(d.periodTip[k].ttlSec, k === 'switch' ? 7 : 30)
  }
  assert.equal(d.periodTip.switch.frameId, 'frame_x', '其它字段应保留')
  assert.equal(d.periodTip.switch.lines[0].text, '旧切换文案')
  assert.equal(d.periodTip.advance.customAdvance, 'keep', '未知字段应保留')
  assert.deepEqual(d.periodTip.advance.minutes, [99, 5, 3], '提前分钟数应归一化（去重降序、无效丢弃）')
  // 显式 false/0 保留；非法值回落默认
  ctx.__ledger.settings = {
    periodTip: {
      on: true,
      switch: { autoClose: false, ttlSec: 0, extraSwitch: 'keep' },
      advance: { autoClose: 'nope', ttlSec: -3 },
      open: { autoClose: true, ttlSec: 12, lines: [{ type: 'text', text: 'open' }] },
    },
  }
  d = plain(ctx.readUsageSettings())
  assert.equal(d.periodTip.switch.autoClose, false, '显式 autoClose:false 应保留')
  assert.equal(d.periodTip.switch.ttlSec, 0, '显式 ttlSec:0 应保留')
  assert.equal(d.periodTip.switch.extraSwitch, 'keep')
  assert.equal(d.periodTip.advance.autoClose, true, '非布尔 autoClose 应回落默认 true')
  assert.equal(d.periodTip.advance.ttlSec, 30)
  assert.equal(d.periodTip.open.autoClose, true)
  assert.equal(d.periodTip.open.ttlSec, 12, '显式 ttlSec 应保留')
  // 缺子项时其它子项保持默认，不互相影响
  ctx.__ledger.settings = { periodTip: { switch: { autoClose: false, ttlSec: 0 } } }
  d = plain(ctx.readUsageSettings())
  assert.equal(d.periodTip.switch.autoClose, false)
  assert.equal(d.periodTip.advance.autoClose, true)
  assert.equal(d.periodTip.advance.ttlSec, 30)
  assert.equal(d.periodTip.open.autoClose, true)
  assert.equal(d.periodTip.open.ttlSec, 30)
})

test('host readUsageSettings：alert/budget 自动关闭字段透传；events.turnCost 死键读时丢弃；未知键保留', () => {
  const ctx = hostReadCtx()
  ctx.__ledger.settings = {
    customSetting: 'keep',
    alert: { autoClose: false, ttlSec: 12, below: 7, extraAlert: 'keep' },
    budget: { autoClose: true, ttlSec: 9, extraBudget: 'keep' },
    events: {
      turnCost: { autoClose: true, ttlSec: 5, vol: 1, bubbleOn: true },
      customEvent: { foo: 'bar' },
    },
  }
  const before = JSON.stringify(ctx.__ledger)
  const d = plain(ctx.readUsageSettings())
  assert.equal(d.alert.autoClose, false, 'alert autoClose:false 应读回')
  assert.equal(d.alert.ttlSec, 12, 'alert ttlSec:12 应读回')
  assert.equal(d.alert.below, 7, 'alert 其它字段应保留')
  assert.equal(d.alert.extraAlert, 'keep', 'alert 未知字段应保留')
  assert.equal(d.budget.autoClose, true)
  assert.equal(d.budget.ttlSec, 9)
  assert.equal(d.budget.extraBudget, 'keep')
  // events.turnCost 的 autoClose/ttlSec 是已摘除的死键 → 读时丢弃，其它字段保留
  assert.equal('autoClose' in d.events.turnCost, false, '读侧应丢弃 events.turnCost.autoClose 死键')
  assert.equal('ttlSec' in d.events.turnCost, false, '读侧应丢弃 events.turnCost.ttlSec 死键')
  assert.equal(d.events.turnCost.vol, 1)
  assert.equal(d.events.turnCost.bubbleOn, true)
  // 未知/未来事件键与未知设置键保留
  assert.deepEqual(d.events.customEvent, { foo: 'bar' })
  assert.equal(d.customSetting, 'keep')
  assert.equal(JSON.stringify(ctx.__ledger), before, '读侧处理不得写盘或改内存账本')
})

test('host 静态：lib/index.js 的默认值与 readUsageSettings 兼容分支存在（防被重构掉）', () => {
  const soundBody = extractFunctionBody(hostCode, 'soundEventsDefaults')
  assert.ok(soundBody, '应能抽到 host soundEventsDefaults')
  assert.match(soundBody, /question:\s*\{[^}]*autoClose:\s*false,\s*ttlSec:\s*180,\s*ttlSet:\s*false/, 'host question 默认应 autoClose:false/ttlSec:180/ttlSet:false')
  assert.match(soundBody, /approval:\s*\{[^}]*autoClose:\s*false,\s*ttlSec:\s*180,\s*ttlSet:\s*false/, 'host approval 默认应 autoClose:false/ttlSec:180/ttlSet:false')
  const usageBody = extractFunctionBody(hostCode, 'usageSettingsDefaults')
  assert.ok(usageBody, '应能抽到 host usageSettingsDefaults')
  assert.match(usageBody, /alert:\s*\{[\s\S]*?autoClose:\s*true,\s*ttlSec:\s*6\b/, 'host alert 默认应 autoClose:true/ttlSec:6')
  assert.match(usageBody, /budget:\s*\{[\s\S]*?autoClose:\s*true,\s*ttlSec:\s*6\b/, 'host budget 默认应 autoClose:true/ttlSec:6')
  const periodDefaults = usageBody.match(/autoClose:\s*true,\s*ttlSec:\s*(?:7|30)\b/g) || []
  assert.equal(periodDefaults.length, 3, 'host periodTip 三个子项默认都应 autoClose:true/ttlSec:7 或 30')
  const readBody = extractFunctionBody(hostCode, 'readUsageSettings')
  assert.ok(readBody, '应能抽到 host readUsageSettings')
  assert.match(readBody, /if \(ev\.autoClose === true && ev\.ttlSet !== true\) ev\.autoClose = false/, '应存在旧 autoClose:true 无 ttlSet 按关闭的兼容分支')
  assert.match(readBody, /ev\.ttlSet = ev\.autoClose === true && ev\.ttlSet === true/, 'ttlSet 应仅在 autoClose 真正开启时保留 true')
  assert.match(readBody, /ev\.ttlSec = nonNegSecOr\(ev\.ttlSec, defWaitTtl\[k\]\)/, 'ttlSec 非法值应回落默认 180')
  assert.match(readBody, /if \(typeof it\.autoClose !== 'boolean'\) it\.autoClose = base\[k\]\.autoClose/, 'periodTip 子项 autoClose 非布尔应回落默认')
  assert.match(readBody, /it\.ttlSec = nonNegSecOr\(it\.ttlSec, base\[k\]\.ttlSec\)/, 'periodTip 子项 ttlSec 非法值应回落默认')
  assert.match(readBody, /delete d\.events\.turnCost\.autoClose/, '读侧应丢弃 events.turnCost.autoClose 死键')
  assert.match(readBody, /delete d\.events\.turnCost\.ttlSec/, '读侧应丢弃 events.turnCost.ttlSec 死键')
})

/* ============================== 9. 跨端默认值一致性 ============================== */

test('跨端默认一致：前端默认值表 ↔ 前端 soundEventDefaults/usagePeriodDefaults ↔ host ↔ lib/config.mjs', () => {
  const front = runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('soundEventDefaults'),
    extractFunction('usagePeriodDefaultLines'),
    extractFunction('usagePeriodMinutesOf'),
    extractFunction('usagePeriodDefaults'),
    `${extractVarDecl('USAGE_PERIOD_MIN_DEFAULT')};`,
  ])
  const host = hostDefaultsCtx()
  const D = plain(front.BUBBLE_AUTO_CLOSE_DEFAULTS)
  const fev = plain(front.soundEventDefaults())
  const fpt = plain(front.usagePeriodDefaults())
  const hev = plain(host.soundEventsDefaults())
  const hu = plain(host.usageSettingsDefaults())
  const cfg = USAGE_SETTINGS_DEFAULTS

  // —— 等待交互（question/approval）：默认关闭 + 180 秒 + ttlSet:false ——
  for (const [k, sel] of [['question', 'frag:ask_a'], ['approval', 'frag:approve_a']]) {
    assert.deepEqual(D[k], { on: false, sec: 180 }, `前端默认值表 ${k} 应为 {on:false, sec:180}`)
    const variants = [
      ['前端 soundEventDefaults', fev[k]],
      ['host soundEventsDefaults', hev[k]],
      ['lib/config.mjs USAGE_SETTINGS_DEFAULTS', cfg.events[k]],
    ]
    for (const [label, ev] of variants) {
      assert.equal(ev.autoClose, false, `${label} ${k}.autoClose 应默认关闭`)
      assert.equal(ev.ttlSec, 180, `${label} ${k}.ttlSec 应默认 180`)
      assert.equal(ev.ttlSet, false, `${label} ${k}.ttlSet 应默认 false`)
      assert.equal(ev.on, true, `${label} ${k}.on 应默认开`)
      assert.equal(ev.soundOn, true, label + k)
      assert.equal(ev.sel, sel, `${label} ${k}.sel 应默认 ${sel}`)
      assert.equal(ev.bubbleOn, true, `${label} ${k}.bubbleOn 应默认开`)
    }
  }

  // —— alert / budget：默认开 + 6 秒 ——
  for (const k of ['alert', 'budget']) {
    assert.deepEqual(D[k], { on: true, sec: 6 }, `前端默认值表 ${k} 应为 {on:true, sec:6}`)
    assert.equal(hu[k].autoClose, true, `host ${k}.autoClose 应默认 true`)
    assert.equal(hu[k].ttlSec, 6, `host ${k}.ttlSec 应默认 6`)
    assert.equal(cfg[k].autoClose, true, `config ${k}.autoClose 应默认 true`)
    assert.equal(cfg[k].ttlSec, 6, `config ${k}.ttlSec 应默认 6`)
  }


  for (const [key, kind] of [['periodSwitch', 'switch'], ['periodAdvance', 'advance'], ['periodOpen', 'open']]) {
    assert.deepEqual(D[key], { on:true, sec:kind === 'switch' ? 7 : 30 })
    assert.equal(D[key].sec, fpt[kind].ttlSec)
    assert.equal(fpt[kind].autoClose, true, `前端 usagePeriodDefaults().${kind}.autoClose 应 true`)
    assert.equal(fpt[kind].ttlSec, kind === 'switch' ? 7 : 30)
    assert.equal(hu.periodTip[kind].autoClose, true, `host periodTip.${kind}.autoClose 应 true`)
    assert.equal(hu.periodTip[kind].ttlSec, kind === 'switch' ? 7 : 30)
    assert.equal(cfg.periodTip[kind].autoClose, true, `config periodTip.${kind}.autoClose 应 true`)
    assert.equal(cfg.periodTip[kind].ttlSec, kind === 'switch' ? 7 : 30)
  }

  // —— cost / bubble：前端默认值表（cost 的真实存储是 .dshw-size.json 的 turnCostCloseMs，180 秒为恢复默认） ——
  assert.deepEqual(D.cost, { on: false, sec: 180 })
  assert.deepEqual(D.bubble, { on: true, sec: 5 }, '自定义泡泡全局为 0 时开启应回退 5 秒')
  // 前端表与「恢复默认」的取值口径：cost 的默认秒数由 bubbleAutoCloseDefSec('cost') 提供（=180）
  const frontDef = runVm([
    extractAssignedObject('BUBBLE_AUTO_CLOSE_DEFAULTS'),
    extractFunction('bubbleAutoCloseDefSec'),
  ])
  assert.equal(frontDef.bubbleAutoCloseDefSec('cost'), D.cost.sec)
  assert.equal(frontDef.bubbleAutoCloseDefSec('bubble'), D.bubble.sec)
})

test('v0.13 时段切换提示延后 500ms 再弹（等峰谷状态刷新；延后到期时把新时段同步进 state.isPeak）', () => {
  assert.match(code, /var PERIOD_SWITCH_TIP_DELAY_MS = 500/, '延时常量 500ms')
  const sch = extractFunctionBody(code, 'schedulePeriodSwitchTip')
  assert.ok(sch, '应有 schedulePeriodSwitchTip')
  assert.match(sch, /setTimeout\(function \(\) \{/, '用 setTimeout 延后')
  assert.match(sch, /\}, PERIOD_SWITCH_TIP_DELAY_MS\)/, '到期 500ms 后弹')
  assert.match(sch, /state\.isPeak = pk/, '延后到期时把新时段同步进 state.isPeak（峰谷时段模块按新时段渲染）')
  assert.match(sch, /firePeriodTip\('switch', \{ period: pk \? '高峰' : '空闲', time: periodTimeLabel\(periodTipSwitchAt\) \}\)/, '到期后用新时段/切换时刻弹提示')
  assert.match(sch, /if \(periodTipSwitchTimer\) \{ clearTimeout\(periodTipSwitchTimer\); periodTipSwitchTimer = 0 \}/, '重复调度先清旧定时器')
  const tick = extractFunctionBody(code, 'periodTipTick')
  assert.match(tick, /if \(curPeak !== periodTipLastPeak\) \{[\s\S]{0,300}schedulePeriodSwitchTip\(curPeak, tSlice\)/, '检测到切换 → 走延后调度')
  assert.equal(/if \(curPeak !== periodTipLastPeak\) \{[\s\S]{0,300}firePeriodTip\('switch'/.test(tick), false, '切换瞬间不再直接 firePeriodTip（延后到 0.5s 后）')
  assert.match(code, /try \{ if \(periodTipSwitchTimer\) \{ clearTimeout\(periodTipSwitchTimer\); periodTipSwitchTimer = 0 \} \} catch \(err\) \{\}/, '卸载时清理延后定时器')
})

await run({ name: 'auto-close' })
