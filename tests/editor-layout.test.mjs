// 提醒编辑器的标题帮助、额外占位符、复制和设置项顺序。
// 零依赖：只使用 node:assert / node:fs / node:vm 与 tests/harness.mjs、tests/static-util.mjs。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test, run, installFatalHandlers, ASSETS } from './harness.mjs'
import { stripComments, extractFunctionBody } from './static-util.mjs'

installFatalHandlers()

const KERNEL = path.join(ASSETS, 'whale-widget.js')
const widgetSrc = fs.readFileSync(KERNEL, 'utf8')
const code = stripComments(widgetSrc)

/* ============================== 通用工具 ============================== */

function extractFunction(name, source = code) {
  const body = extractFunctionBody(source, name)
  const sig = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)`).exec(source)
  assert.ok(body && sig, `去注释源码中应存在函数 ${name}（实现被移动/改名了？）`)
  return sig[0] + body
}

function runVm(snippets, globals = {}) {
  const ctx = vm.createContext(Object.assign({ console }, globals))
  vm.runInContext(snippets.filter(Boolean).join('\n'), ctx)
  return ctx
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** 最小 DOM 桩：够 dshwvPlaceholderRow / dshwvCopyText 使用，支持事件派发与 innerHTML/属性记录。 */
function makeDom() {
  const state = { appended: [], detached: [], execCalls: [], execResult: true, created: [] }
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
      tabIndex: 0,
      _html: '',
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
        const prevented = []
        const base = Object.assign({
          target: this,
          preventDefault() { prevented.push(true) },
          stopPropagation() { this._stopped = true },
        }, ev)
        for (const fn of (this.listeners[type] || []).slice()) fn(base)
        return { prevented: prevented.length > 0, stopped: !!base._stopped }
      },
      setAttribute(k, v) { this.attrs[k] = String(v) },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null },
      querySelectorAll() { return [] },
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
      closest() { return null },
      select() { this.selected = true },
      focus() { this.focused = true },
      setSelectionRange(a, b) { this.range = [a, b] },
    }
    Object.defineProperty(node, 'innerHTML', {
      get() { return node._html },
      set(v) {
        node._html = String(v == null ? '' : v)
        if (node._html === '') node.children.length = 0
      },
      enumerable: true,
      configurable: true,
    })
    return node
  }
  const doc = {
    createElement(tag) {
      const el = makeEl(tag)
      state.created.push(el)
      return el
    },
    execCommand(cmd) {
      state.execCalls.push(cmd)
      return state.execResult
    },
    addEventListener() {},
    removeEventListener() {},
    head: makeEl('head'),
    body: makeEl('body'),
    querySelectorAll() { return [] },
  }
  return { state, doc, makeEl }
}

/** 构建只含「简介/占位符/复制」相关函数的沙箱（toast 与 body 挂载用记录桩）。 */
function layoutCtx(opts = {}) {
  const dom = makeDom()
  const toasts = []
  const copied = []
  let clipboard = null
  if (opts.clipboard === 'ok') {
    clipboard = { writeText(t) { copied.push(String(t)); return Promise.resolve() } }
  } else if (opts.clipboard === 'reject') {
    clipboard = { writeText(t) { copied.push(String(t)); return Promise.reject(new Error('denied')) } }
  }
  if (opts.execResult === false) dom.state.execResult = false
  const sandbox = {
    document: dom.doc,
    __toasts: toasts,
    __appended: dom.state.appended,
    __detached: dom.state.detached,
    dshwvToast(msg, kind, ms) { toasts.push({ msg: String(msg), kind: kind || '', ms: ms }) },
    dshwBodyAppend(el) { dom.state.appended.push(el) },
    dshwBodyDetach(el) { dom.state.detached.push(el) },
  }
  if (clipboard) sandbox.navigator = { clipboard }
  const ctx = runVm([
    extractFunction('usageEditorIntroText'),
    extractFunction('usageEditorPlaceholders'),
    extractFunction('dshwvCopyText'),
    extractFunction('dshwvPlaceholderRow'),
  ], sandbox)
  return { ctx, dom, toasts, copied }
}

/** 在 vm 里执行一个表达式（方便取数组/对象做本 realm 深比较）。 */
function evalIn(ctx, expr) {
  return vm.runInContext(expr, ctx)
}

const KNOWN_KEYS = ['alert', 'budget', 'cost', 'question', 'approval', 'periodSwitch', 'periodAdvance', 'periodOpen']

/* ============================== 1. 简介文案 ============================== */

test('内容编辑器简介 usageEditorIntroText：8 个模式都有「这个窗口编辑的是什么」的说明', () => {
  const { ctx } = layoutCtx()
  const textOf = (key) => String(ctx.usageEditorIntroText(key))
  for (const key of KNOWN_KEYS) {
    const t = textOf(key)
    assert.ok(t.length >= 16, `${key} 简介过短：${t}`)
    assert.ok(t.includes('泡泡'), `${key} 简介应提到以泡泡显示：${t}`)
    assert.ok(t.includes('可选模块'), `${key} 简介应提到内容由可选模块拼成：${t}`)
    assert.ok(t.includes('拖动模块即可排序或并排'), `${key} 简介应提到排序/并排：${t}`)
    assert.equal(t.includes('{time}'), false, `${key} 简介不得再提 {time}`)
  }
  // 关键事实：各模式分别说明触发/显示时机
  assert.ok(textOf('alert').includes('余额预警') && textOf('alert').includes('余额 ≤ 设定阈值'))
  assert.ok(textOf('alert').includes('触发条件在下方设置'))
  assert.ok(textOf('budget').includes('今日预算') && textOf('budget').includes('今日已用 ≥ 预算阈值'))
  assert.ok(textOf('budget').includes('触发条件在下方设置'))
  assert.ok(textOf('cost').includes('每轮对话结束后'))
  assert.ok(textOf('question').includes('等待你回答提问'))
  assert.ok(textOf('approval').includes('等待你批准授权'))
  assert.ok(textOf('periodSwitch').includes('峰谷时段切换时'))
  assert.ok(textOf('periodAdvance').includes('还剩设定的分钟数时'))
  assert.ok(textOf('periodOpen').includes('打开 DSH 后') && textOf('periodOpen').includes('显示一次'))
  // 未知 key 有兜底文案，不返回空
  assert.ok(textOf('__unknown__').includes('可选模块'))
})

/* ============================== 2. 可用占位符清单 ============================== */

test('可用占位符 usageEditorPlaceholders：每个窗口只列该窗口实际会替换的占位符，且不含 {time}', () => {
  const { ctx } = layoutCtx()
  const itemsOf = (key) => JSON.parse(JSON.stringify(ctx.usageEditorPlaceholders(key)))
  const tokensOf = (key) => itemsOf(key).map((x) => x.token)
  assert.deepEqual(tokensOf('alert'), ['{below}', '{currency}'])
  assert.deepEqual(tokensOf('budget'), ['{amount}', '{currency}'])
  assert.deepEqual(tokensOf('cost'), ['{cost}', '{currency}'])
  assert.deepEqual(tokensOf('question'), ['{session}'])
  assert.deepEqual(tokensOf('approval'), ['{session}'])
  assert.deepEqual(tokensOf('periodSwitch'), ['{period}'])
  assert.deepEqual(tokensOf('periodAdvance'), ['{period}', '{minutes}'])
  assert.deepEqual(tokensOf('periodOpen'), ['{period}'])
  assert.deepEqual(tokensOf('__unknown__'), [])
  for (const key of KNOWN_KEYS) {
    const items = itemsOf(key)
    assert.ok(Array.isArray(items) && items.length >= 1, `${key} 应有占位符（如无则为 []）`)
    for (const it of items) {
      assert.match(it.token, /^\{[a-z]+\}$/, `${key} 占位符格式应形如 {name}：${it.token}`)
      assert.ok(typeof it.desc === 'string' && it.desc.length >= 2, `${key} 的 ${it.token} 应有说明`)
      assert.notEqual(it.token, '{time}', '按上一轮要求，{time} 不再列入可用占位符')
    }
    assert.equal(new Set(items.map((x) => x.token)).size, items.length, `${key} 占位符不应重复`)
  }
  // 说明文字的关键口径
  const d = (key, token) => itemsOf(key).find((x) => x.token === token).desc
  assert.ok(d('alert', '{below}').includes('余额阈值'))
  assert.ok(d('budget', '{amount}').includes('预算阈值'))
  assert.ok(d('cost', '{cost}').includes('本轮消耗金额'))
  assert.ok(d('question', '{session}').includes('当前对话名'))
  assert.ok(d('question', '{session}').includes('12 字符'))
  assert.ok(d('periodSwitch', '{period}').includes('当前时段'))
  assert.ok(d('periodAdvance', '{period}').includes('下一时段'))
  assert.ok(d('periodAdvance', '{minutes}').includes('提前分钟数'))
  assert.ok(d('periodOpen', '{period}').includes('当前时段'))
})

/* ============================== 3. 占位符行 DOM 与复制 ============================== */

test('dshwvPlaceholderRow：空清单返回 null；每项 = 占位符 + 无边框复制图标 + 说明', () => {
  const { ctx, dom } = layoutCtx({ clipboard: 'ok' })
  assert.equal(ctx.dshwvPlaceholderRow(null), null)
  assert.equal(ctx.dshwvPlaceholderRow([]), null)
  const row = ctx.dshwvPlaceholderRow([
    { token: '{below}', desc: '余额阈值' },
    { token: '{minutes}', desc: '提前分钟数' },
  ])
  assert.ok(row, '有占位符时应返回一行')
  assert.equal(row.className, 'dshwv-phrow')
  assert.equal(row.children.length, 3, '应有：标签 + 2 个占位符项')
  assert.equal(row.children[0].textContent, '额外可用占位符')
  for (const [idx, expect] of [[1, '{below}'], [2, '{minutes}']]) {
    const item = row.children[idx]
    assert.equal(item.className, 'dshwv-phitem')
    assert.equal(item.children.length, 3, '每项应有：占位符本体 + 复制按钮 + 说明')
    const [tok, cp, desc] = item.children
    assert.equal(tok.textContent, expect)
    assert.equal(tok.getAttribute('data-token'), expect)
    assert.equal(tok.getAttribute('role'), 'button')
    assert.match(tok.title, /点击复制/)
    assert.match(tok.style.cssText, /cursor:pointer/)
    assert.equal(cp.tagName, 'BUTTON')
    assert.equal(cp.type, 'button')
    assert.equal(cp.className, 'dshwv-phcopy')
    assert.equal(cp.getAttribute('data-copy-token'), expect)
    // 无边框按钮：透明底 + 无边框，仅图标（两个叠放的圆角方框）
    assert.match(cp.style.cssText, /border:0/)
    assert.match(cp.style.cssText, /background:transparent/)
    assert.equal(cp.textContent, '', '复制按钮应只有图标、没有文字')
    assert.match(cp.innerHTML, /<svg[\s\S]*<rect[\s\S]*<path[\s\S]*<\/svg>/, '复制图标应为两个叠放的方框（rect + path）')
    assert.equal(cp.getAttribute('aria-label').includes(expect), true)
    assert.ok(desc.textContent.length >= 2)
    assert.equal(desc.className, 'dshwv-phdesc')
  }
  // 创建的元素走 document.createElement（可被 DOM 守护正常管理）
  assert.ok(dom.state.created.length >= 8)
})

test('dshwvPlaceholderRow：点击占位符 / 复制按钮 / 键盘 Enter 都复制到剪贴板并 toast', async () => {
  const { ctx, copied, toasts } = layoutCtx({ clipboard: 'ok' })
  const row = ctx.dshwvPlaceholderRow([
    { token: '{below}', desc: '余额阈值' },
    { token: '{cost}', desc: '本轮消耗金额' },
  ])
  const item1 = row.children[1]
  const item2 = row.children[2]
  const [tok1, cp1] = item1.children
  const [tok2, cp2] = item2.children
  // 1) 点占位符本体
  const r1 = tok1.dispatchEvent({ type: 'click' })
  assert.equal(r1.stopped, true, '点击占位符应 stopPropagation，避免被上层点击处理误伤')
  await tick()
  assert.deepEqual(copied, ['{below}'])
  assert.equal(toasts[0].kind, 'ok')
  assert.ok(toasts[0].msg.includes('{below}'))
  // 2) 点右侧复制按钮
  cp2.dispatchEvent({ type: 'click' })
  await tick()
  assert.deepEqual(copied, ['{below}', '{cost}'])
  assert.ok(toasts[1].msg.includes('{cost}'))
  // 3) 键盘 Enter / 空格
  const r3 = tok1.dispatchEvent({ type: 'keydown', key: 'Enter' })
  await tick()
  assert.equal(r3.prevented, true, 'Enter 应 preventDefault')
  assert.deepEqual(copied, ['{below}', '{cost}', '{below}'])
  tok2.dispatchEvent({ type: 'keydown', key: ' ' })
  await tick()
  assert.deepEqual(copied, ['{below}', '{cost}', '{below}', '{cost}'])
  // 4) 其它按键不触发复制
  tok1.dispatchEvent({ type: 'keydown', key: 'a' })
  await tick()
  assert.equal(copied.length, 4)
  // 5) 鼠标悬停复制按钮：透明度变化（无边框按钮的轻量交互）
  cp1.dispatchEvent({ type: 'mouseenter' })
  assert.equal(cp1.style.opacity, '1')
  cp1.dispatchEvent({ type: 'mouseleave' })
  assert.equal(cp1.style.opacity, '.65')
})

test('dshwvCopyText：clipboard 成功；被拒/不可用时回退 execCommand；失败给出提示', async () => {
  // 1) clipboard 成功
  {
    const { ctx, copied, toasts } = layoutCtx({ clipboard: 'ok' })
    ctx.dshwvCopyText('{below}', '已复制占位符：{below}')
    await tick()
    assert.deepEqual(copied, ['{below}'])
    assert.equal(toasts.length, 1)
    assert.equal(toasts[0].kind, 'ok')
    assert.equal(toasts[0].msg, '已复制占位符：{below}')
  }
  // 2) clipboard 被拒 → 回退 textarea + execCommand（并走 dshwBodyAppend/Detach 登记）
  {
    const { ctx, dom, copied, toasts } = layoutCtx({ clipboard: 'reject' })
    ctx.dshwvCopyText('{cost}', '已复制：{cost}')
    await tick()
    assert.deepEqual(copied, ['{cost}'], '应先尝试 clipboard')
    assert.deepEqual(dom.state.execCalls, ['copy'], 'clipboard 被拒后应回退 execCommand(copy)')
    assert.equal(dom.state.appended.length, 1, '回退应创建一个 textarea 并走 dshwBodyAppend 登记')
    assert.equal(dom.state.appended[0].tagName, 'TEXTAREA')
    assert.equal(dom.state.appended[0].value, '{cost}', 'textarea 内容应为待复制文本')
    assert.equal(dom.state.appended[0].selected, true, '应 select 文本')
    assert.deepEqual(dom.state.detached, dom.state.appended, '复制后应走 dshwBodyDetach 摘除')
    assert.equal(toasts[toasts.length - 1].kind, 'ok')
    assert.equal(toasts[toasts.length - 1].msg, '已复制：{cost}')
  }
  // 3) 无 clipboard 且 execCommand 失败 → 明确失败提示（不假装成功）
  {
    const { ctx, toasts } = layoutCtx({ clipboard: null, execResult: false })
    ctx.dshwvCopyText('{below}', 'ok')
    await tick()
    assert.equal(toasts.length, 1)
    assert.equal(toasts[0].kind, 'err')
    assert.ok(toasts[0].msg.includes('复制失败'))
    assert.ok(toasts[0].msg.includes('Ctrl+C'))
  }
})

/* ============================== 4. 编辑器布局顺序（静态） ============================== */

test('usageAlertBudgetEditor：简介与额外占位符只出现在标题后的问号中，触发条件和自动关闭仍在主面板', () => {
  const body = extractFunctionBody(code, 'usageAlertBudgetEditor')
  assert.ok(body, '应能提取 usageAlertBudgetEditor')
  const at = (needle) => {
    const i = body.indexOf(needle)
    assert.ok(i >= 0, `usageAlertBudgetEditor 应包含：${needle}`)
    return i
  }
  const iTitle = at('card.appendChild(title)')
  const iCond = at('card.appendChild(condBox)')
  const iAc = at('card.appendChild(acCtl.el)')
  const iPal = at('card.appendChild(secPal)')
  assert.ok(at('title.appendChild(helpBtn)') < iTitle)
  assert.ok(iTitle < iCond && iCond < iAc && iAc < iPal)
  assert.doesNotMatch(code,/可拖动下方模块入框/)
  assert.doesNotMatch(body,/card\.appendChild\((introEl|phRow)\)/)
  assert.match(body,/dshwvAskDot\(function \(\) \{ return usageEditorHelp/)
  const help = extractFunctionBody(code,'usageEditorHelp')
  assert.ok(help.includes('usageEditorIntroText(key)'))
  assert.ok(help.includes('dshwvPlaceholderRow(usageEditorPlaceholders(key, local))'))
  assert.ok(body.includes('var acCtl = dshwvAutoCloseRow(acState, key)'), '统一自动关闭控件仍应使用 dshwvAutoCloseRow')
  assert.equal((body.match(/card\.appendChild\(acCtl\.el\)/g) || []).length, 1, '自动关闭控件只应挂载一次')
  // 旧说明/旧占位符文案不应回流（内容编辑窗口内不得再出现这些）
  for (const forbidden of [
    'secCond',
    'wHint',
    'pHint',
    '占位符：{time}',
    '{time} = 切换时刻',
    '提示开关、音效与音量在',
    '触发条件(余额低于该值时提醒)',
    '每轮消耗提示(内容里用 {cost} 引用本轮消耗金额)',
  ]) {
    assert.equal(body.includes(forbidden), false, `usageAlertBudgetEditor 不应再包含旧文案/旧元素：${forbidden}`)
  }
  // ？可选模块 的「?」说明里占位符解释已移到上方占位符行，不再重复
  for (const dup of [
    '{cost} 在触发时替换为本轮消耗金额',
    '{session} 在挂起时替换为当前对话名',
    '{below} / {amount} 在触发时替换为实际数值',
  ]) {
    assert.equal(body.includes(dup), false, `？可选模块 帮助里不应再重复占位符说明：${dup}`)
  }
  // 触发条件控件仍只给 alert/budget（chk/numInp 仅在非 cost/wait/period 时创建，condBox 也只在同一条件下挂载）
  assert.equal((body.match(/card\.appendChild\(condBox\)/g) || []).length, 1, '触发条件盒只应挂载一次')
  assert.ok(body.includes('if (!isCost && !isWait && !isPeriod)'), '触发条件仍只属于 alert/budget')
  // cost 的隐藏遗留输入框仍保留原有禁用态语义
  assert.ok(body.includes('turnCostCloseInput.disabled = false'))
})

test('编辑窗口仍保留：9 窗口统一控件 + 保存分支（此前的 v0.7 行为未被布局调整破坏）', () => {
  const body = extractFunctionBody(code, 'usageAlertBudgetEditor')
  assert.ok(body)
  // 8 个内容编辑模式（第 9 个是 W2 自定义泡泡，见 auto-close.test.mjs）
  for (const key of KNOWN_KEYS) {
    assert.ok(
      body.includes(`'${key}'`) || (key === 'alert' && body.includes("'alert'")) || (key === 'budget' && body.includes("'budget'")),
      `usageAlertBudgetEditor 应仍能识别 ${key}`,
    )
  }
  // 各保存分支的载荷仍含 autoClose / ttlSec
  assert.ok(body.includes('patchP[periodKind] = edited'))
  assert.ok(body.includes('patchEv[waitKind] = edited') && body.includes('edited.ttlSet = true'))
  assert.ok(body.includes('setTurnCostClose(acSec)'))
  assert.ok(body.includes('autoClose: acOn, ttlSec: acSec'))
  // 统一控件在保存时仍取 finalSec
  assert.ok(body.includes('var acSec = acCtl.finalSec()'))
  // 标题保持原样
  assert.ok(body.includes("'自定义提示（每轮消耗 · 内容）'"))
})

await run({ name: 'editor-layout' })
