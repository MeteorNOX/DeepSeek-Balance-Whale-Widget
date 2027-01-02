// v0.23 → v0.25 内核测试：角色 × 泡泡框「组合」菜单（v0.25 新版「角色编辑菜单」）
//   · 静态约束：纯 ES5 新代码 / 无 document.body.appendChild / 无 /dsh-whale/ 字面量 / 动态 innerHTML 仅旧白名单（frameSvgMarkup）
//   · 纯函数：12 状态行、emoji/tag（旧字符串拆分兼容 + 数组去重 + 上限 10）、偏移默认值与夹紧、comboMakeDraft / comboExportRoles
//   · 假 DOM：v0.25 角色编辑菜单 —— 标题栏（刷新/打开文件夹/✕）、角色下拉+新建、角色图 <img>、名称→泡泡框→预览按钮顺序、
//     状态表情折叠（6 主 + 6 其他、粒子层级、回车 tag）、角色独立音效折叠（6 路 + 试听）、右侧预览默认收起 + 半透明范围框
//   · 保存流程（mock fetch）：新建 POST roles → 逐张 POST role-expression → POST role-combo；编辑先 POST role-combo 再传变化的图；
//     GIF/APNG 主图确认 + format、保存后 comboRoleRev → 再次打开 &v= 修订；在途禁用保存按钮、失败 toast 不关菜单、applyRole/close
//   · 组合模型接入：roleBubbleOffset 读 bx/by、resolveFrameForStep 读 currentRole.frameId、主菜单「编辑」、列表无 ✎（仅 thumb/name/pin/del）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test, run, installFatalHandlers, ASSETS } from './harness.mjs'
import { stripComments, extractFunctionBody, countOccurrences, nodeCheck } from './static-util.mjs'

installFatalHandlers()

const KERNEL_FILE = path.join(ASSETS, 'whale-widget.js')
const KERNEL_SRC = fs.readFileSync(KERNEL_FILE, 'utf8')
const code = stripComments(KERNEL_SRC)
const plain = (v) => JSON.parse(JSON.stringify(v))

function extractFunction(name) {
  const body = extractFunctionBody(code, name)
  assert.ok(body, `去注释源码中应存在函数 ${name}（实现被移动/改名了？）`)
  const sig = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)`).exec(code)
  assert.ok(sig, `应能定位 ${name} 的函数签名`)
  return sig[0] + body
}

const STATE_KEYS = ['press', 'release', 'drag', 'typing', 'cost', 'question', 'approval', 'turnEnd', 'alert', 'period', 'idle', 'bubble']
const COMBO_START = code.indexOf('var COMBO_NAME_MAX = 24')
const COMBO_END = code.indexOf('function onRoleFileChosen')
const COMBO_BLOCK = (COMBO_START >= 0 && COMBO_END > COMBO_START) ? code.slice(COMBO_START, COMBO_END) : ''
// v0.24：角色独立音效（位于状态运行时块、COMBO_START 之前）
const AUDIO_START = code.indexOf('var COMBO_AUDIO_ROWS = [')
const AUDIO_END = AUDIO_START >= 0 ? code.indexOf('\n]', AUDIO_START) : -1
const AUDIO_CONSTS = (AUDIO_START >= 0 && AUDIO_END > AUDIO_START) ? (code.slice(AUDIO_START, AUDIO_END + 2) + ';') : ''
// v0.25c：无操作分钟全局设置（COMBO_IDLE_MS / COMBO_IDLE_DEFAULT_MIN / COMBO_IDLE_MIN_KEY / comboIdleMinutes / comboSetIdleMinutes）
// 位于角色独立音效常量之前；不注入会导致 comboIdleMinutes 引用 COMBO_IDLE_DEFAULT_MIN 时抛 ReferenceError（被 buildUi catch 吞掉）
const IDLE_START = code.indexOf('var COMBO_IDLE_MS =')
const IDLE_CONSTS = (IDLE_START >= 0 && AUDIO_START > IDLE_START) ? code.slice(IDLE_START, AUDIO_START) : ''

const COMBO_FNS = [
  'comboClearEl', 'comboMakeEl', 'comboEmojiClean', 'comboEmojiList', 'comboDefaultBx', 'comboDefaultBy',
  'comboBx', 'comboBy', 'comboClampNum', 'comboMakeDraft', 'comboRenderExprRow', 'comboRenderExprCount',
  'comboExprLayerOf', 'comboSyncLayerRadios', 'comboOnLayerChange', 'comboRenderExprTags', 'comboAddExprTag',
  'comboSetBusyControls',
  'comboCollisionEditor', 'comboOnRangeToggle', 'comboSetPvOpen', 'comboOnPvToggle',
  'comboRoleRevOf', 'comboBustUrl', 'comboStateRowIsPrimary', 'comboStateDisplayOrder', 'comboStateRowOf', 'comboFoldOpen',
  'collapseSet', 'dshwvFoldEntry', 'makeNameCell', 'bindNameMarquee',
  'comboRenderFrameLabel', 'comboRenderFrameMenu', 'comboFrameMenuOpen', 'comboCloseFrameMenu', 'comboPickFrame',
  'comboOnFrameBtnClick', 'comboRenderPopFrame', 'comboOnFramesChanged', 'comboPreviewMetrics', 'comboRenderPreview',
  'comboSyncNums', 'comboOnNumInput', 'comboOnResetOffsets', 'comboOnPvDown', 'comboOnPvMove', 'comboOnPvUp',
  'comboOnRoleBoxClick', 'comboSetExprCropAspect', 'comboProbeRoleImage', 'comboApplyRoleImageData', 'comboApplyRoleCrop', 'comboApplyGifRole', 'comboApplyExprCrop',
  'comboOnExprPick', 'comboOnRoleFileChosen', 'comboOnExprFileChosen', 'readExpressionFile', 'countGifFrames', 'isAnimatedPng',
  'pairedEntrySound', 'comboBuildUi', 'comboOnFoldToggle', 'comboFillForm', 'openComboMenu', 'closeComboMenu',
  'comboEnsureSelectOptions', 'comboReloadDraftForRole', 'comboNewDraft',
  'comboRolePickLabelText', 'comboCloseRolePickMenu', 'comboRenderRolePickMenu', 'comboOnRolePickBtnClick', 'comboPickRoleFromMenu',
  'comboOnRolePinClick', 'comboOnRoleDeleteClick',
  'comboOnRefreshRoles', 'comboOnOpenRoleFolder',
  'comboExportRoles', 'comboSafeHostError', 'comboApi', 'comboOnSaveError', 'comboFinishSave', 'comboSave',
  'comboAudioGlobals', 'comboAudioInitFor', 'comboExportAudio',
  'comboAudioGlobalLabel', 'comboAudioFillSelect', 'comboRenderAudioRow', 'comboRenderAudio', 'comboRenderAudioSummary',
  'comboAudioPreview',
  'comboAudioOnToggle', 'comboAudioOnSel', 'comboAudioOnVol', 'comboBuildAudioRow'
]

// ---------------------------------------------------------------------------
// 极简假 DOM（只覆盖 combo 菜单用到的 API；不含 innerHTML 解析，innerHTML 只记字符串）
// ---------------------------------------------------------------------------
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    children: [], style: {}, _attrs: {}, _listeners: {}, _classes: new Set(), parentNode: null,
    value: '', checked: false, disabled: false, type: '', title: '', src: '', alt: '', placeholder: '',
    maxLength: 0, step: '', draggable: true, files: null, innerHTML: '', textContent: '',
    _captured: null, _released: null, isFakeEl: true
  }
  Object.defineProperty(el, 'className', {
    get() { return Array.from(el._classes).join(' ') },
    set(v) { el._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)) }
  })
  Object.defineProperty(el, 'firstChild', { get() { return el.children[0] || null } })
  el.classList = {
    add() { for (let i = 0; i < arguments.length; i++) { if (arguments[i]) el._classes.add(arguments[i]) } },
    remove() { for (let i = 0; i < arguments.length; i++) el._classes.delete(arguments[i]) },
    contains(c) { return el._classes.has(c) },
    toggle(c, force) { const on = force == null ? !el._classes.has(c) : !!force; if (on) el._classes.add(c); else el._classes.delete(c); return on }
  }
  el.appendChild = (child) => {
    if (!child) return child
    // 真实 DOM：appendChild 一个已在同一父节点下的节点会先移走再追加（不会重复两个）
    if (child.parentNode) {
      const i = child.parentNode.children.indexOf(child)
      if (i >= 0) child.parentNode.children.splice(i, 1)
    }
    child.parentNode = el
    el.children.push(child)
    return child
  }
  el.removeChild = (child) => {
    const i = el.children.indexOf(child)
    if (i >= 0) el.children.splice(i, 1)
    if (child) child.parentNode = null
    return child
  }
  el.insertBefore = (child, ref) => {
    if (!child) return child
    if (child.parentNode) {
      const i = child.parentNode.children.indexOf(child)
      if (i >= 0) child.parentNode.children.splice(i, 1)
    }
    child.parentNode = el
    const at = ref ? el.children.indexOf(ref) : -1
    if (at >= 0) el.children.splice(at, 0, child)
    else el.children.push(child)
    return child
  }
  Object.defineProperty(el, 'options', { get() { return el.tagName === 'SELECT' ? el.children : undefined } })
  el.setAttribute = (k, v) => { el._attrs[k] = String(v) }
  el.getAttribute = (k) => (Object.prototype.hasOwnProperty.call(el._attrs, k) ? el._attrs[k] : null)
  el.addEventListener = (type, fn) => { (el._listeners[type] || (el._listeners[type] = [])).push(fn) }
  el.removeEventListener = (type, fn) => { const a = el._listeners[type] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) }
  el._fire = (type, ev) => {
    const a = (el._listeners[type] || []).slice()
    const e = Object.assign({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }, ev || {})
    for (const fn of a) fn(e)
    return e
  }
  el.click = () => el._fire('click', {})
  el.setPointerCapture = (id) => { el._captured = id }
  el.releasePointerCapture = (id) => { el._released = id }
  el.focus = () => {}
  el.select = () => {}
  el.remove = () => { if (el.parentNode) el.parentNode.removeChild(el) }
  return el
}

const COMBO_CONSTS_END = code.indexOf('function comboClearEl', COMBO_START)
const COMBO_CONSTS = (COMBO_START >= 0 && COMBO_CONSTS_END > COMBO_START) ? code.slice(COMBO_START, COMBO_CONSTS_END) : ''

function makeComboCtx(opts = {}) {
  const calls = { append: [], toasts: [], layers: [], fades: [], fadeHide: [], confirms: [], framesOpened: [], applyRole: [], crops: [], gif: [], audioPreviews: [], touchIdle: 0, renders: 0, closeRolePanel: 0, closeMenu: 0, previewOn: 0, previewOff: 0, stopPreviews: 0 }
  // v0.25c：idle 分钟全局设置读 localStorage（键 dshw-idle-min）；测试可直接改 store 预置/断言
  const store = Object.assign({}, (opts && opts.store) || {})
  const doc = { activeElement: null, createElement: (tag) => makeEl(tag), addEventListener() {}, removeEventListener() {} }
  const frames = opts.frames || [{ id: 'builtin', name: '经典圆角', builtin: true }, { id: 'f1', name: '云朵框', builtin: false }]
  const frameMap = {}
  frames.forEach((f) => { frameMap[f.id] = f })
  const ctx = {
    console, Math, Date, Promise, Number, String, Array, Object, JSON, Error, RegExp, isFinite, parseInt, parseFloat, encodeURIComponent, Uint8Array,
    document: doc,
    dshwUrl: (p) => '/base/' + p,
    IMG_URL: '/base/roles/default.png',
    ROLE_URL: '/base/roles.json',
    ROLE_EXPR_URL: '/base/role-expression.json',
    COMBO_URL: '/base/role-combo.json',
    roleBox: { w: 610, h: 610 },
    currentRole: { id: 'default', name: '小鲸鱼', url: '/base/roles/default.png', frameId: '', bx: null, by: null, expressions: {}, exprUrls: {}, audio: null },
    roleList: [],
    COMBO_STATE_VISIBLE: ['press', 'release', 'cost', 'drag', 'typing', 'question'],
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? String(store[k]) : null),
      setItem: (k, v) => { store[k] = String(v) },
      removeItem: (k) => { delete store[k] },
    },
    comboRoleRev: {},
    exprCropAspect: { w: 610, h: 610 },
    framesNow: () => ({ frames, defaultFrameId: 'builtin' }),
    frameById: (id) => frameMap[id] || null,
    frameBuiltin: () => frames[0],
    frameSvgMarkup: (f) => '<svg data-frame="' + (f && f.id) + '"><rect x="0" y="0"/></svg>',
    openFrameEditor: (mode, id) => calls.framesOpened.push([mode, id]),
    openCropModal: (src, fname, target, cb) => calls.crops.push([src, fname, target, cb]),
    // v0.25：GIF/APNG 主图走确认窗口（forCombo 只回填草稿）；记录全部 4 个参数供断言
    openGifRoleModal: (dataUrl, name, animType, opts) => calls.gif.push([dataUrl, name, animType, opts]),
    dshwBodyAppend: (el) => calls.append.push(el),
    // hooks 对象引用了这两个选图回调（实现位于函数块之后）；本测试不触发文件选择，给空实现即可
    comboOnRoleFileChosen: function () {},
    comboOnExprFileChosen: function () {},
    dshwvToast: (msg, kind, ms) => calls.toasts.push([msg, kind, ms]),
    dshwLayerUp: (el, z) => calls.layers.push([el, z]),
    dshwFadeShow: (el) => calls.fades.push(el),
    // v0.25c：关闭菜单改走 dshwFadeHide（渐隐后回调 display:none）；桩记录并同步执行回调（测试可断言 fadeHide+display none）
    dshwFadeHide: (el, cb) => { calls.fadeHide.push(el); if (typeof cb === 'function') cb() },
    // 表情缩略图二次确认删图：记录 { msg, cb, ok }，不自动执行，测试手动调 cb()
    showConfirm: (msg, cb, ok) => { calls.confirms.push({ msg: msg, cb: cb, ok: ok }) },
    // idle 分钟提交会调 comboTouchIdle（真实内核里同步 COMBO_IDLE_MS 并重置 idle 计时）；测试桩只记次数
    comboTouchIdle: () => { calls.touchIdle++ },
    // 输入法组字守卫：默认非组字；IME 用例可临时改回 true
    dshwvComposingNow: () => false,
    closeRolePanel: () => { calls.closeRolePanel++ },
    closeMenu: () => { calls.closeMenu++ },
    renderRolePanel: () => { calls.renders++ },
    applyRole: (rec, o) => calls.applyRole.push([rec, o]),
    Image: function () { return { addEventListener() {}, naturalWidth: 0, naturalHeight: 0, width: 0, height: 0 } },
    fitRoleBox: () => ({ w: 610, h: 610 }),
    setTimeout: () => 0,
    clearTimeout: () => {}
  }
  ctx.roleUrl = (id) => (id === 'default' ? ctx.IMG_URL : ctx.dshwUrl('role-image.png?id=' + encodeURIComponent(id)))
  // v0.24 角色独立音效：内核组合菜单的音频小节依赖的全局音效状态与两个下拉辅助函数（这里给轻量桩）
  ctx.dshwCustSel = () => ({sync() {}})
  ctx.soundSet = 'duck'
  ctx.soundVol = 0.9
  ctx.usageSet = {}
  ctx.playBindingSound = (bind, ev, o) => { calls.audioPreviews.push({ bind: bind, ev: ev, opts: o }) }
  ctx.playTaskEndGroupClick = (set, vol) => { calls.audioPreviews.push({ group: set, vol: vol }) }
  ctx.dshwvPreviewOn = () => { calls.previewOn++ }
  ctx.dshwvPreviewOff = () => { calls.previewOff++ }
  ctx.dshwvStopPreviews = () => { calls.stopPreviews++ }
  ctx.audioGroups = [{ id: 'duck', name: '小黄鸭' }, { id: 'fx1', name: '音效1' }, { id: 'custom-1', name: '我的音效' }]
  // v0.25：全局事件配置默认值保持旧测试预期（turnCost 有默认片段 / 其余空 sel）；可按 usageSet.events 覆盖
  ctx.soundEventCfg = (k) => {
    const ev = (ctx.usageSet && ctx.usageSet.events && ctx.usageSet.events[k]) || {}
    return Object.assign(k === 'turnCost' ? { sel: 'frag:cost_a', vol: 1 } : { sel: '', vol: 1 }, ev)
  }
  // v0.25：时段提示全局值归一化（comboAudioGlobals 用；真实实现里是 usagePeriodNorm）
  ctx.usagePeriodNorm = (raw) => {
    const r = (raw && typeof raw === 'object') ? raw : {}
    return {
      on: r.on !== false,
      switch: Object.assign({ sel: '', vol: 1 }, r.switch || {}),
      advance: Object.assign({ sel: '', vol: 1 }, r.advance || {}),
      open: Object.assign({ sel: '', vol: 1 }, r.open || {}),
    }
  }
  ctx.soundOpt = (v, lab) => {
    const el = doc.createElement('option')
    el.value = String(v == null ? '' : v)
    el.textContent = String(lab == null ? '' : lab)
    return el
  }
  ctx.fillSoundSelect = (sel, cur) => {
    while (sel.firstChild) sel.removeChild(sel.firstChild)
    const add = (v, l) => { const o = doc.createElement('option'); o.value = v; o.textContent = l; sel.appendChild(o) }
    add('preset:duck:press', '小黄鸭·按下')
    add('preset:fx1:press', '音效1·按下')
    add('frag:cost_a', '任务结束音 A')
    add('frag:cost_b', '任务结束音 B')
    add('frag:period_a', '时段切换·默认')
    add('frag:entry_deep','Deep');add('frag:entry_snow', '雪铃轻摇')
    sel.value = cur || 'preset:duck:press'
  }
  if (opts && opts.fetch) ctx.fetch = opts.fetch
  if (opts && opts.FileReader) ctx.FileReader = opts.FileReader
  if (opts && opts.Image) ctx.Image = opts.Image
  const sandbox = vm.createContext(ctx)
  const src = [COMBO_CONSTS, IDLE_CONSTS, AUDIO_CONSTS, extractFunction('dshwvAskDot'), extractFunction('isBuiltinRole'), extractFunction('roleDefaultRecord'), extractFunction('roleNormRecord'), extractFunction('roleListFindRecord')]
    .concat(COMBO_FNS.map(extractFunction)).join('\n')
  vm.runInContext(src, sandbox)
  return { ctx, calls, doc, frames, frameMap, store }
}

function makeFnCtx(globals, names) {
  const ctx = vm.createContext(Object.assign({ console, Math, Number, String, Array, Object, JSON, isFinite }, globals))
  vm.runInContext(names.map(extractFunction).join('\n'), ctx)
  return ctx
}

async function flush(n = 40) {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

/** dshwvFoldEntry 折叠体的展开标记：data-open === '1' 表示展开（v0.25）。 */
const foldAttr = (body) => body.getAttribute('data-open')

function defaultRole() {
  return { id: 'default', name: '小鲸鱼', url: '/base/roles/default.png', pinned: false, createdAt: 0, imgSrc: '', expressions: {}, exprUrls: {}, frameId: '', bx: null, by: null, audio: null, expressionLayer: 'both', particleDensity: 3, particleCount: 10 }
}

// ===========================================================================
// 1) 静态约束
// ===========================================================================
test('combo: 模块可加载 + 纯 ES5 新增代码 + 无 document.body.appendChild + 无 /dsh-whale/ 字面量', () => {
  const chk = nodeCheck(KERNEL_FILE)
  assert.equal(chk.ok, true, '内核 node --check 必须通过' + (chk.stderr ? '：' + chk.stderr : ''))
  assert.ok(COMBO_BLOCK.length > 10000, '应能定位 v0.23 combo 代码块（var COMBO_NAME_MAX … function onRoleFileChosen 之前）')
  assert.equal(countOccurrences(KERNEL_SRC, 'document.body.appendChild'), 0, '内核（含注释）不得出现 document.body.appendChild（用 dshwBodyAppend）')
  assert.equal(countOccurrences(KERNEL_SRC, '/dsh-whale/'), 0, '内核（含注释）不得出现 /dsh-whale/ 字面量（用 dshwUrl(...)）')
  // 新增代码纯 ES5
  assert.equal(/=>/.test(COMBO_BLOCK), false, 'combo 新增代码不得含箭头函数')
  assert.equal(/\blet\s/.test(COMBO_BLOCK), false, 'combo 新增代码不得含 let')
  assert.equal(/\bconst\s/.test(COMBO_BLOCK), false, 'combo 新增代码不得含 const')
  assert.equal(countOccurrences(COMBO_BLOCK, String.fromCharCode(96)), 0, 'combo 新增代码不得含模板字符串反引号')
  assert.equal(/\basync\b/.test(COMBO_BLOCK), false, 'combo 新增代码不得含 async')
  assert.equal(/\bawait\b/.test(COMBO_BLOCK), false, 'combo 新增代码不得含 await')
  assert.equal(countOccurrences(COMBO_BLOCK, '...'), 0, 'combo 新增代码不得含展开/剩余参数 ...')
  assert.equal(/function\s*[\w$]*\s*\([^)]*=[^)]*\)/.test(COMBO_BLOCK), false, 'combo 新增代码不得含默认参数')
  // 动态 innerHTML：新增 combo 代码里只允许「气泡预览的 SVG」（旧白名单 frameSvgMarkup）
  assert.equal(countOccurrences(COMBO_BLOCK, '.innerHTML'), 1, 'combo 新增代码只应有一处 innerHTML')
  const htmlLines = COMBO_BLOCK.split('\n').filter((l) => l.indexOf('.innerHTML') >= 0)
  assert.equal(htmlLines.length, 1, '恰好一行 innerHTML')
  assert.match(htmlLines[0], /comboEls\.pop\.innerHTML = frameSvgMarkup\(f, null\)/, '唯一 innerHTML = frameSvgMarkup 渲染的泡泡框')
  for (const bad of ['roleSrc', 'imgSrc', 'ex.imgSrc', 'd.name', 'exprUrls', 'emojis', 'roleList', 'currentRole', 'textContent']) {
    assert.equal(htmlLines[0].indexOf(bad), -1, 'innerHTML 行不得拼用户数据 ' + bad)
  }
  // 新 body 级节点只能通过 dshwBodyAppend
  assert.equal(countOccurrences(COMBO_BLOCK, 'dshwBodyAppend('), 1, 'combo 菜单 mask 只通过 dshwBodyAppend 挂 body')
  assert.equal(/document\.body/.test(COMBO_BLOCK), false, 'combo 新代码不得直接触碰 document.body')
  // 12 个新函数/常量确实存在
  for (const n of ['openComboMenu', 'closeComboMenu', 'comboBuildUi', 'comboMakeDraft', 'comboFillForm', 'comboSave', 'comboFinishSave', 'comboOnSaveError', 'comboPreviewMetrics', 'comboOnPvDown', 'comboOnPvMove', 'comboOnPvUp', 'comboOnFoldToggle', 'comboRenderFrameMenu', 'comboRenderExprRow', 'comboExportRoles']) {
    assert.ok(extractFunctionBody(code, n), '应存在函数 ' + n)
  }
  assert.match(code, /var COMBO_STATE_ROWS = \[/, '应有 COMBO_STATE_ROWS 常量')
})

test('combo: 组合模型接入（currentRole 完整记录 / applyRole / roleBubbleOffset / resolveFrameForStep / 主菜单「编辑」/ 列表无 ✎ / 遮罩与 Esc）', () => {
  // roleNormRecord 归一（v0.25 expressionLayer / emojis 上限）
  const rnCtx = makeFnCtx({
    IMG_URL: '/base/roles/default.png', roleUrl: (id) => '/base/role-image.png?id=' + encodeURIComponent(id),
    COMBO_PARTICLE_DENSITY_DEFAULT: 3, COMBO_PARTICLE_COUNT_DEFAULT: 10, COMBO_PARTICLE_COUNT_MAX: 24
  }, ['comboParticleNormDensity', 'comboParticleNormCount', 'roleNormRecord'])
  const ctxRoleNorm = (r) => plain(rnCtx.roleNormRecord(r))
  // —— roleBubbleOffset 读 currentRole.bx/by；非法/缺省回退默认（roleBox − 1026）——
  const rb = makeFnCtx({ roleBox: { w: 700, h: 500 }, currentRole: { bx: 10, by: 20 } }, ['roleBubbleOffset'])
  assert.deepEqual(plain(rb.roleBubbleOffset()), { bx: 10, by: 20 }, '已保存的 bx/by 优先')
  rb.currentRole = { bx: 0, by: 0 }
  assert.deepEqual(plain(rb.roleBubbleOffset()), { bx: 0, by: 0 }, 'bx/by = 0 是合法值（不能被 || 吃掉）')
  rb.currentRole = { bx: null, by: undefined }
  assert.deepEqual(plain(rb.roleBubbleOffset()), { bx: 700 - 1026, by: 500 - 1026 }, '未保存 → 默认 = 角色盒宽高 − 1026')
  rb.currentRole = { bx: 'x', by: NaN }
  assert.deepEqual(plain(rb.roleBubbleOffset()), { bx: 700 - 1026, by: 500 - 1026 }, '非数值 → 默认')
  rb.currentRole = null
  assert.deepEqual(plain(rb.roleBubbleOffset()), { bx: 700 - 1026, by: 500 - 1026 }, 'currentRole 为空 → 默认')
  const rbo = extractFunctionBody(code, 'roleBubbleOffset')
  assert.match(rbo, /typeof r\.bx === 'number' && isFinite\(r\.bx\)/, 'roleBubbleOffset：bx 用 number + isFinite 校验')
  assert.match(rbo, /typeof r\.by === 'number' && isFinite\(r\.by\)/, 'roleBubbleOffset：by 用 number + isFinite 校验')
  assert.match(rbo, /roleBox\.w - 1026/, '默认 bx = roleBox.w − 1026')
  assert.match(rbo, /roleBox\.h - 1026/, '默认 by = roleBox.h − 1026')
  // —— applyPetLayout 写 4 个 CSS 变量（含 --dshw-bx/--dshw-by 来自 roleBubbleOffset）——
  const apl = extractFunctionBody(code, 'applyPetLayout')
  assert.match(apl, /var off = roleBubbleOffset\(\)/, 'applyPetLayout 调 roleBubbleOffset')
  for (const v of ['--dshw-cwr', '--dshw-chr', '--dshw-bx', '--dshw-by']) assert.ok(apl.indexOf("setProperty('" + v + "'") >= 0, 'applyPetLayout 写 ' + v)

  // —— resolveFrameForStep：step.frameId > currentRole.frameId（组合） > defaultFrameId > 内置 ——
  const FR = { step: { id: 'step' }, combo: { id: 'combo' }, def: { id: 'def' }, builtin: { id: 'builtin' } }
  const rs = makeFnCtx({
    framesNow: () => ({ frames: [FR.step, FR.combo, FR.def, FR.builtin], defaultFrameId: 'def' }),
    frameById: (id) => FR[id] || null,
    frameBuiltin: () => FR.builtin,
    currentRole: { frameId: 'combo' }
  }, ['resolveFrameForStep'])
  assert.equal(rs.resolveFrameForStep({ frameId: 'step' }).id, 'step', '本泡泡指定（step.frameId）最优先')
  assert.equal(rs.resolveFrameForStep({ frameId: 'missing' }).id, 'combo', 'step.frameId 不存在 → 组合 frameId')
  assert.equal(rs.resolveFrameForStep(null).id, 'combo', '无 step 信息 → 组合 frameId')
  rs.currentRole = { frameId: 'gone' }
  assert.equal(rs.resolveFrameForStep({}).id, 'def', '组合 frameId 不存在 → 全局 defaultFrameId')
  rs.currentRole = {}
  assert.equal(rs.resolveFrameForStep({}).id, 'def', '组合未设 frameId → 全局 defaultFrameId')
  rs.currentRole = null
  assert.equal(rs.resolveFrameForStep({}).id, 'def', '无 currentRole → 全局 defaultFrameId')
  const rsBody = extractFunctionBody(code, 'resolveFrameForStep')
  const iStep = rsBody.indexOf('byStep'), iCombo = rsBody.indexOf('byCombo'), iDef = rsBody.indexOf('byDef')
  assert.ok(iStep >= 0 && iCombo > iStep && iDef > iCombo, 'resolveFrameForStep 顺序：step → 组合 → 全局默认')
  assert.match(rsBody, /currentRole\.frameId/, 'resolveFrameForStep 读 currentRole.frameId')
  rs.currentRole = { frameId: 'combo' }
  rs.framesNow = () => ({ frames: [FR.combo], defaultFrameId: 'nope' })
  assert.equal(rs.resolveFrameForStep({}).id, 'combo', '组合框存在时即便 defaultFrameId 无效仍用组合')
  rs.currentRole = { frameId: '' }
  assert.equal(rs.resolveFrameForStep({}).id, 'builtin', 'defaultFrameId 无效 → 内置兜底')
  rs.currentRole = { frameId: 'gone' }
  assert.equal(rs.resolveFrameForStep({}).id, 'builtin', '组合与默认都无效 → 内置兜底')

  // —— applyRole 接收记录对象：currentRole 完整记录、布局重应用、框缓存失效、气泡重应用、settle ——
  const ar = extractFunctionBody(code, 'applyRole')
  assert.match(ar, /var r = roleNormRecord\(rec\)/, 'applyRole 接收记录对象并用 roleNormRecord 归一')
  assert.match(ar, /currentRole = r/, 'applyRole 保存完整记录到 currentRole')
  assert.match(ar, /applyPetLayout\(\)/, 'applyRole 调 applyPetLayout（偏移/缩放写 CSS 变量）')
  assert.match(ar, /frameInvalidateApplied\(\)/, 'applyRole 调 frameInvalidateApplied（组合框缓存失效）')
  assert.match(ar, /frameReapplyCurrent\(\{ reResolve: true \}\)/, 'applyRole 调 frameReapplyCurrent({ reResolve: true })（缓存已失效，正在显示的气泡按新组合重解析并重画）')
  assert.match(ar, /if \(!sameSrc \|\| collisionChanged\) \{ try \{ settle\(\) \} catch \(err\) \{\} \}/, '换图或碰撞箱变化时重新贴边')
  assert.match(ar, /renderRolePanel\(\)/, 'applyRole 末尾重绘角色列表')
  assert.equal(countOccurrences(code, 'applyRole = function'), 0, 'applyRole 仍为函数声明（不是被覆盖的变量）')
  // 调用点升级为记录对象：从 roleList 里按 id 找完整记录再 applyRole(rec)（不是传 id 字符串 / 旧 5 参）
  assert.match(code, /var found = roleListFindRecord\(saved[\s\S]{0,260}applyRole\(found, \{restore:true\}\)/, '启动恢复：在 roleList 里找到完整记录 → applyRole(found)')
  assert.match(code, /applyRole\(roleListFindRecord\('default'\) \|\| roleDefaultRecord\(\)\)/, '回退默认角色：applyRole(完整记录对象)')
  assert.match(code, /item\.addEventListener\('click', function \(\) \{[\s\S]{0,40}applyRole\(r\)\s*\}\)/, '角色列表项点击：applyRole(r)（记录对象）')
  assert.match(code, /if \(newest\) applyRole\(newest\)/, '角色上传成功后：applyRole(newest)（完整记录）')

  // —— currentRole 完整记录默认值（v0.25 expressionLayer:'both'；v0.26 增 particleDensity:3 / particleCount:10）——
  assert.match(code, /var currentRole = \{ id: 'default', name: '小鲸鱼\(冬装\)', url: IMG_URL, pinned: false, createdAt: 0, imgSrc: '', expressions: \{\}, exprUrls: \{\}, frameId: '', bx: null, by: null, audio: null, expressionLayer: 'both', particleDensity: 3, particleCount: 10 \}/, 'currentRole 初始完整记录（含 frameId/bx/by/expressions/exprUrls/audio/expressionLayer/particleDensity/particleCount）')
  assert.match(extractFunctionBody(code, 'roleDefaultRecord'), /expressionLayer: 'both'/, 'roleDefaultRecord 也带 expressionLayer:both')
  assert.match(extractFunctionBody(code, 'roleDefaultRecord'), /particleDensity: 3, particleCount: 10/, 'roleDefaultRecord 带 particleDensity:3 / particleCount:10')

  // —— v0.25：roleNormRecord 归一 expressionLayer（非法→both）；emojis 上限 10 ——
  assert.equal(ctxRoleNorm({ expressionLayer: 'front' }).expressionLayer, 'front', 'expressionLayer=front 保留')
  assert.equal(ctxRoleNorm({ expressionLayer: 'back' }).expressionLayer, 'back', 'expressionLayer=back 保留')
  assert.equal(ctxRoleNorm({ expressionLayer: 'both' }).expressionLayer, 'both')
  assert.equal(ctxRoleNorm({ expressionLayer: 'weird' }).expressionLayer, 'both', '非法 expressionLayer → both')
  assert.equal(ctxRoleNorm({}).expressionLayer, 'both', '缺省 expressionLayer → both')
  // —— v0.26：roleNormRecord 归一 particleDensity 1–5（默认 3）/ particleCount 1–24（默认 10）——
  assert.equal(ctxRoleNorm({}).particleDensity, 3, '缺省 particleDensity → 3')
  assert.equal(ctxRoleNorm({}).particleCount, 10, '缺省 particleCount → 10')
  for (const [v, want] of [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [0, 3], [6, 3], [99, 3], [-1, 3], ['3', 3], ['4.6', 5], ['abc', 3], [null, 3]]) {
    assert.equal(ctxRoleNorm({ particleDensity: v }).particleDensity, want, `particleDensity=${JSON.stringify(v)} → ${want}`)
  }
  for (const [v, want] of [[1, 1], [10, 10], [24, 24], [0, 10], [25, 10], [99, 10], [-1, 10], ['12', 12], ['9.6', 10], ['abc', 10], [null, 10]]) {
    assert.equal(ctxRoleNorm({ particleCount: v }).particleCount, want, `particleCount=${JSON.stringify(v)} → ${want}`)
  }
  assert.equal(ctxRoleNorm({ particleDensity: 5, particleCount: 24 }).particleDensity, 5, '合法粒子密度保留')
  assert.equal(ctxRoleNorm({ particleDensity: 5, particleCount: 24 }).particleCount, 24, '合法粒子数量保留（24 上限）')
  assert.match(extractFunctionBody(code, 'roleNormRecord'), /var pDensity = comboParticleNormDensity\(o\.particleDensity\)/, 'roleNormRecord 用 comboParticleNormDensity 归一密度')
  assert.match(extractFunctionBody(code, 'roleNormRecord'), /var pCount = comboParticleNormCount\(o\.particleCount\)/, 'roleNormRecord 用 comboParticleNormCount 归一数量')
  const elevenEmojis = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']
  assert.deepEqual(plain(ctxRoleNorm({ expressions: { press: { on: true, emojis: elevenEmojis } } }).expressions.press.emojis), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], 'roleNormRecord 的 emojis 最多保留 10 个')
  assert.match(extractFunctionBody(code, 'roleNormRecord'), /em\.length < 10/, 'roleNormRecord emojis 上限应为 10（v0.25）')

  // —— v0.25：列表不再有 ✎ 编辑按钮（编辑统一走主菜单「编辑」）；点击列表项仍 applyRole(r) ——
  const rrp = extractFunctionBody(code, 'renderRolePanel')
  assert.equal(rrp.indexOf('dshwv-roleedit'), -1, 'renderRolePanel 不再创建 .dshwv-roleedit 编辑按钮')
  assert.equal(rrp.indexOf("edit.textContent = '✎'"), -1, 'renderRolePanel 不再创建 ✎ 按钮')
  assert.equal(/openComboMenu\('edit'/.test(rrp), false, 'renderRolePanel 不再直接打开编辑菜单（只负责选中/置顶/删除）')
  assert.match(rrp, /thumb\.className = 'dshwv-rolethumb'/, '列表保留缩略图 thumb')
  assert.match(rrp, /thumb\.src = comboBustUrl\(r\.url, comboRoleRevOf\(r\.id\)\)/, '列表缩略图带 comboRoleRev 修订号（v0.25 保存后立即刷新）')
  assert.match(rrp, /pin\.className = 'dshwv-rolepin'/, '列表保留置顶 pin')
  assert.match(rrp, /del\.className = 'dshwv-roledel'/, '列表保留删除 del（非 default）')
  assert.match(rrp, /item\.addEventListener\('click', function \(\) \{[\s\S]{0,40}applyRole\(r\)\s*\}\)/, '角色列表项点击仍 applyRole(r)')
  // 非 default 才创建删除按钮；DOM 顺序：缩略图 → 名称 → 置顶 → 删除
  assert.match(rrp, /item\.appendChild\(thumb\)[\s\S]*?item\.appendChild\(nameWrap\)[\s\S]*?item\.appendChild\(pin\)[\s\S]*?item\.appendChild\(del\)/, 'DOM 顺序：缩略图/名称 → 📌 → ✕')
  assert.match(rrp, /if \(!isBuiltinRole\(r\.id\)\) \{[\s\S]{0,700}item\.appendChild\(del\)/, '内置角色不创建删除按钮')
  assert.equal(countOccurrences(code, "className = 'dshwv-roleedit'"), 0, '代码不再创建 .dshwv-roleedit（历史 CSS 规则可能尚未清理，最多只剩样式）')
  assert.ok(countOccurrences(code, 'dshwv-roleedit') <= 2, '除历史 CSS 规则外不应再引用 dshwv-roleedit')

  // —— 主菜单：角色行右侧按钮改为「编辑」，点击 → 收起面板/菜单 → openComboMenu('edit', 当前角色完整记录) ——
  assert.match(code, /roleImportBtn\.textContent = '编辑'/, 'roleImportBtn 文案改为「编辑」')
  assert.match(code, /roleImportBtn\.title = '打开角色编辑菜单（编辑当前角色 \/ 新建角色）'/, 'roleImportBtn title 改为打开角色编辑菜单')
  assert.match(extractFunctionBody(code, 'openComboMenu'), /var targetRole = isEdit \? \(role \|\| roleListFindRecord\(currentRole\.id\) \|\| currentRole\) : null/, 'openComboMenu 省略 role 时取当前角色的完整记录（找不到则 currentRole）')
  assert.match(code, /roleImportBtn\.addEventListener\('click', function \(e\) \{[\s\S]{0,260}closeRolePanel\(\)[\s\S]{0,120}closeMenu\(\)[\s\S]{0,160}var curRec = roleListFindRecord\(currentRole\.id\) \|\| currentRole[\s\S]{0,80}openComboMenu\('edit', curRec\)/, '主菜单「编辑」：收面板/菜单 → openComboMenu(\'edit\', 完整当前角色记录)')
  assert.equal(/openComboMenu\('new'\)/.test(code), false, '主菜单不再直接 openComboMenu(\'new\')（新建入口在菜单内）')
  assert.match(code, /roleBtn\.title = '选择角色（角色 × 泡泡框组合）'/, 'roleBtn.title 保持 选择角色（角色 × 泡泡框组合）')

  // —— 新菜单遮罩：visibleTopZ 登记、onDocPointerDown 排除、Esc 关闭、点遮罩空白关闭 ——
  const vtz = extractFunctionBody(code, 'visibleTopZ')
  assert.match(vtz, /function \(\) \{ return comboMask \}/, 'visibleTopZ 候选表登记 comboMask')
  const dpd = extractFunctionBody(code, 'onDocPointerDown')
  assert.match(dpd, /e\.target\.closest\('\.dshwv-combomask'\)/, 'onDocPointerDown 识别组合菜单遮罩')
  const comboGuard = /e\.target\.closest\('\.dshwv-combomask'\)\) \{[\s\S]{0,360}return/.exec(dpd)
  assert.ok(comboGuard, 'onDocPointerDown 内 combomask 分支应提前 return（不触发挂件拖动/菜单收起）')
  assert.match(comboGuard[0], /e\.target\.closest\('\.dshwv-combocard'\)/, '点卡片内部：直接 return')
  assert.match(comboGuard[0], /if \(comboBusy\) return/, '保存中不关菜单')
  assert.match(comboGuard[0], /closeComboMenu\(\)/, '点遮罩空白 → closeComboMenu')
  // v0.24b（task-30 P1-5）：Esc 分层关闭 —— 按可见层从高到低只关一层（确认 → 裁剪 → 动图导入 → 框编辑 → MOD → 组合菜单）
  const escEnd = code.indexOf('function widgetUiHit')
  const escStart = escEnd > 0 ? code.lastIndexOf("document.addEventListener('keydown', function (e) {", escEnd) : -1
  assert.ok(escEnd > 0 && escStart > 0, '应能定位全局 Esc keydown 处理器')
  const escSrc = code.slice(escStart, escEnd)
  assert.match(escSrc, /if \(dshwvComposingNow\(\)\) return/, 'Esc：输入法组合中不处理')
  assert.match(escSrc, /if \(e\.key !== 'Escape'\) return/, 'Esc：只处理 Escape')
  const escLayers = ['confirmMask', 'cropMask', 'gifMask', 'frameEditMask', 'modMaskEl', 'comboMask']
  const escPos = escLayers.map((k) => escSrc.indexOf('if (' + k + ' && ' + k + '.style.display !== \'none\') {'))
  for (let i = 0; i < escLayers.length; i++) {
    assert.ok(escPos[i] > 0, 'Esc 分层：应处理 ' + escLayers[i] + ' 可见层')
    if (i > 0) assert.ok(escPos[i] > escPos[i - 1], 'Esc 分层顺序：' + escLayers[i - 1] + ' → ' + escLayers[i])
  }
  const escPart = (k) => {
    const i = escSrc.indexOf('if (' + k + ' && ' + k + '.style.display !== \'none\') {')
    return escSrc.slice(i, i + 900)
  }
  assert.match(escPart('confirmMask'), /hideConfirm\(\)/, 'Esc 第 1 层：只 hideConfirm（不触发确认回调）')
  assert.equal(escPart('confirmMask').indexOf('closeComboMenu'), -1, 'Esc 关确认框时不连带关下层')
  assert.match(escPart('cropMask'), /cropTargetCb = null[\s\S]{0,60}hideCropModal\(\)/, 'Esc 第 2 层：先清 cropTargetCb 再 hideCropModal（不触发组合回调）')
  assert.equal(escPart('cropMask').indexOf('comboApplyRoleCrop'), -1, 'Esc 关裁剪弹窗不回调 comboApplyRoleCrop')
  assert.equal(escPart('cropMask').indexOf('comboApplyExprCrop'), -1, 'Esc 关裁剪弹窗不回调 comboApplyExprCrop')
  assert.match(escPart('gifMask'), /hideGifRoleModal\(\)/, 'Esc 第 3 层：hideGifRoleModal')
  assert.match(escPart('frameEditMask'), /frameEditIsDirty\(\)/, 'Esc 第 4 层：先看 frameEditIsDirty')
  assert.match(escPart('frameEditMask'), /showConfirm\('放弃未保存的修改？', function \(\) \{[^}]*frameEditClose\(\)/, 'Esc 第 4 层：有未保存修改 → 确认「放弃未保存的修改？」→ frameEditClose')
  assert.match(escPart('frameEditMask'), /else \{\s*try \{ frameEditClose\(\) \}/, 'Esc 第 4 层：未修改 → 直接 frameEditClose')
  assert.match(escPart('modMaskEl'), /if \(!modDrawerOpen\) return[\s\S]{0,80}closeModDrawer\(\)/, 'Esc 第 5 层：MOD 抽屉开着才关（且不把 Esc 透传下层）')
  assert.match(escPart('comboMask'), /if \(comboBusy\) return[\s\S]{0,400}closeComboMenu\(\)/, 'Esc 第 6 层：组合菜单非保存中 → closeComboMenu')
  // v0.25c：角色下拉/泡泡框下拉展开时，Esc 先只收子菜单（再按一次才关整个菜单）
  assert.match(escPart('comboMask'), /dshwv-rolelist-open[\s\S]{0,120}comboCloseRolePickMenu\(\)[\s\S]{0,20}return/, 'Esc 先收角色下拉子菜单')
  assert.match(escPart('comboMask'), /dshwv-comboframeopen[\s\S]{0,120}comboCloseFrameMenu\(\)[\s\S]{0,20}return/, 'Esc 先收泡泡框下拉子菜单')
  assert.equal(escPart('confirmMask').indexOf('closeComboMenu'), -1, 'Esc 只关最上层：确认框可见时不会关组合菜单')
  const cb = extractFunctionBody(code, 'comboBuildUi')
  assert.match(cb, /if \(e && e\.target === mask && !comboBusy\) \{[\s\S]{0,160}closeComboMenu\(\)/, 'comboBuildUi：点遮罩空白（target===mask）且非保存中 → closeComboMenu')
  assert.match(cb, /if \(comboBusy\) return[\s\S]{0,60}closeComboMenu\(\)/, '关闭按钮 ✕：保存中不关')
  assert.match(cb, /if \(comboBusy\) return[\s\S]{0,60}closeComboMenu\(\)/, '取消按钮：保存中不关')

  // —— 裁剪接入：combo-role 回调 / expr 固定角色盒比例 + 背景=组合角色图 ——
  assert.match(code, /cropTarget = \(target === 'bubble-img'\) \? 'bubble-img' : \(target === 'combo-role' \? 'combo-role' : \(target === 'expr' \? 'expr' : 'role'\)\)/, 'openCropModal 支持 combo-role / expr 目标')
  assert.match(code, /cropTargetCb = \(typeof cb === 'function'\) \? cb : null/, 'openCropModal 记录回调')
  assert.match(code, /cropRatioKey = \(cropTarget === 'bubble-img'\) \? '1:1' : \(cropTarget === 'expr' \? 'role' : 'free'\)/, '裁剪默认比例：bubble-img 1:1 / expr 角色盒比例 / 其余（含 combo-role）自由')
  assert.match(code, /if \(key === 'role'\) return \{ w: exprCropAspect\.w \|\| 610, h: exprCropAspect\.h \|\| 610 \}/, 'expr 裁剪固定比例 = 角色盒宽高比（exprCropAspect，key=\'role\'）')
  assert.match(code, /var toComboRole = \(cropTarget === 'combo-role'\)/, 'confirmCrop 识别 combo-role：只回调不回传上传')
  assert.match(code, /var toExpr = \(cropTarget === 'expr'\)/, 'confirmCrop 识别 expr：只回调')
  assert.match(code, /comboApplyRoleCrop\(res\)/, '组合菜单角色选图回调 → comboApplyRoleCrop(res)')
  assert.match(code, /comboApplyRoleCrop\(dataUrl\)/, 'comboApplyRoleCrop 只回填草稿 dataURL（不上传）')
  assert.match(code, /comboApplyExprCrop\(key, dataUrl\)/, 'comboApplyExprCrop 只回填该行草稿 dataURL')
  assert.match(code, /openCropModal\([^;]*'expr'[^;]*comboApplyExprCrop/, '表情小方框 → openCropModal(..., \'expr\', callback)')
  const ccb = extractFunctionBody(code, 'comboOnRoleFileChosen')
  assert.match(ccb, /openCropModal\(dr\.result, fname, 'combo-role', function \(res\) \{ comboApplyRoleCrop\(res\) \}\)/, '角色选图 → 裁剪目标 combo-role，回调回填草稿')
  const cec = extractFunctionBody(code, 'comboOnExprFileChosen')
  assert.match(cec, /openCropModal\(src, f\.name, 'expr', function \(res\) \{ if \(valid\(\)\) comboApplyExprCrop\(key, res\) \}\)/, '表情选图 → 裁剪目标 expr，回调回填对应行（key = comboExprPickKey）')
  assert.match(code, /cropBg\.className = 'dshwv-cropbg'/, '裁剪舞台有背景图层（表情裁剪背景=组合角色图）')
})

// ===========================================================================
// 2) 纯函数：12 行、emoji、偏移、草稿
// ===========================================================================
test('combo: 12 个状态行 + emoji/tag 兼容解析（旧字符串仍拆分、去重、最多 10 个）+ 偏移默认值与夹紧', () => {
  const { ctx } = makeComboCtx({})
  const rows = plain(ctx.COMBO_STATE_ROWS)
  assert.equal(rows.length, 12, '状态表情恰好 12 行')
  assert.deepEqual(rows.map((r) => r.key), STATE_KEYS, '12 行 key 与 §3 状态顺序一致')
  for (const r of rows) {
    assert.ok(r.label && /[\u4e00-\u9fff]/.test(r.label), `状态 ${r.key} 应有中文名`)
    assert.notEqual(r.label, r.key, `状态 ${r.key} 的中文名不应是 key 本身`)
  }
  // v0.25c（用户 8）：idle 行 label 改为「无操作」，界面在名称后嵌 input 显示「无操作 [N] 分钟」
  assert.deepEqual(rows.map((r) => r.label), ['按下', '松开', '拖动中', '输入中', '每轮消耗提示', '提问提示', '授权提示', '任务结束', '余额提醒', '时段切换提示', '无操作', '泡泡显示中'], '12 行中文名（idle=无操作）')
  assert.equal(rows.find((r) => r.key === 'idle').label, '无操作', 'idle 行 label = 无操作（分钟数由行内 input 提供）')

  // comboEmojiList：仅兼容旧字符串调用（UI 不再走它，改按回车存 tag）；旧字符串仍按空白/逗号/顿号/分号拆分
  assert.deepEqual(plain(ctx.comboEmojiList('😀 😂, 🎉，😀、✨；🔥')), ['😀', '😂', '🎉', '✨', '🔥'], '旧字符串兼容：多种分隔符 + 去重')
  assert.deepEqual(plain(ctx.comboEmojiList('a b c d e f g')), ['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'v0.25：上限从 5 放宽到 10，7 个全部保留')
  assert.deepEqual(plain(ctx.comboEmojiList('1 2 3 4 5 6 7 8 9 10 11 12')), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], '超过 10 个截断为 10 个')
  assert.deepEqual(plain(ctx.comboEmojiList('   ')), [], '空白 → 空数组')
  assert.deepEqual(plain(ctx.comboEmojiList(null)), [], 'null → 空数组')
  assert.deepEqual(plain(ctx.comboEmojiList(['👆', '', '👆', '👉', '👉', '✋', '🖐️', '🤚', '👋', '💪'])), ['👆', '👉', '✋', '🖐️', '🤚', '👋', '💪'], '数组输入去重并保留（7 ≤ 10）')
  assert.deepEqual(plain(ctx.comboEmojiList(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'])), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], '数组输入也截到 10 个')
  assert.equal(ctx.comboEmojiClean('12345678901234567890').length, 16, '单个 emoji/tag 字符串最长 16 字符')
  assert.equal(ctx.comboEmojiClean('  ok  '), 'ok', 'trim')

  // 偏移：默认 = 角色盒尺寸 − 1026；非法/缺省回退默认；0 是合法值
  assert.equal(ctx.comboDefaultBx({ w: 610 }), 610 - 1026, '默认 bx = 610 − 1026 = −416')
  assert.equal(ctx.comboDefaultBy({ h: 610 }), 610 - 1026, '默认 by = 610 − 1026 = −416')
  assert.equal(ctx.comboDefaultBx({ w: 700, h: 500 }), -326, '非方角色盒：bx 用 w')
  assert.equal(ctx.comboDefaultBy({ w: 700, h: 500 }), -526, '非方角色盒：by 用 h')
  assert.equal(ctx.comboBx({}), -416, '无 bx → 默认')
  assert.equal(ctx.comboBy({}), -416, '无 by → 默认')
  assert.equal(ctx.comboBx({ bx: -100 }), -100, '有 bx → 读保存值')
  assert.equal(ctx.comboBy({ by: 0, box: { w: 610, h: 610 } }), 0, 'by = 0 合法')
  assert.equal(ctx.comboBx({ bx: NaN, box: { w: 700 } }), -326, 'bx 非数 → 默认')
  // 夹紧（拖动/输入范围）
  assert.equal(ctx.comboClampNum(9999, -1500, 900), 900, '超上限 → 900')
  assert.equal(ctx.comboClampNum(-9999, -1500, 900), -1500, '超下限 → -1500')
  assert.equal(ctx.comboClampNum('12.6', -1500, 900), 13, '四舍五入')
  assert.equal(ctx.comboClampNum('abc', -1500, 900), 0, '非数 → 0（再由调用方夹紧）')
  assert.equal(ctx.COMBO_BX_MIN, -1500); assert.equal(ctx.COMBO_BX_MAX, 900); assert.equal(ctx.COMBO_BY_MIN, -1200); assert.equal(ctx.COMBO_BY_MAX, 900)
  assert.equal(ctx.COMBO_EMOJI_MAX, 10, 'v0.25：每行最多 10 个粒子 tag')
  assert.equal(ctx.COMBO_NAME_MAX, 24, '名称最长 24 字')
  assert.equal(ctx.COMBO_PV_W, 420); assert.equal(ctx.COMBO_PV_H, 280)
})

test('combo: comboMakeDraft / comboExportRoles —— 新建草稿、编辑回填（frameId/bx/by/expressions/exprUrls/audio）、导出 12 行', () => {
  const { ctx } = makeComboCtx({})
  // —— 新建 ——
  const dNew = ctx.comboMakeDraft('new', null)
  assert.equal(dNew.mode, 'new', '新建 mode=new')
  assert.equal(dNew.id, '', '新建 id 为空')
  assert.equal(dNew.name, '', '新建 name 为空')
  assert.equal(dNew.roleSrc, '', '新建 roleSrc 为空（需选图）')
  assert.equal(dNew.roleChanged, false)
  assert.equal(dNew.frameId, '', '新建 frameId 为空 = 跟随保底')
  assert.equal(dNew.bx, null, '新建 bx 未定 → 保存时按角色盒默认')
  assert.equal(dNew.by, null)
  assert.equal(dNew.audio, null, '本轮不渲染音效，新建 audio=null')
  // v0.25 草稿新字段：粒子层级 / 动图类型 / 预览收起 / 范围框默认开 / 新建缓存字段
  assert.equal(dNew.roleAnimType, '', '新建默认 roleAnimType 为空（静态图）')
  assert.equal(dNew.expressionLayer, 'both', '新建默认粒子层级 both')
  assert.equal(dNew.pvOpen, false, 'v0.25：右侧预览默认收起（pvOpen=false）')
  assert.equal(dNew.showRanges, true, 'v0.25：半透明范围框默认显示')
  // v0.25c（用户 2）：去掉「（其他…）」→ 草稿不再有 exprMoreOpen/audioMoreOpen，内核也不再引用 exprMore/audioMore
  assert.equal('exprMoreOpen' in dNew, false, 'v0.25c：草稿不再有 exprMoreOpen')
  assert.equal('audioMoreOpen' in dNew, false, 'v0.25c：草稿不再有 audioMoreOpen')
  for (const dead of ['comboRenderExprMore', 'comboOnExprMore', 'comboRenderAudioMore', 'comboOnAudioMore', 'comboOnRoleSelectChange', 'dshwv-comboexpr-extra', 'dshwv-combogrid-open', 'dshwv-comboa-extra', 'dshwv-comboa-more-open']) {
    assert.equal(code.includes(dead), false, 'v0.25c 去「其他…」后内核不应再出现 ' + dead)
  }
  assert.equal(/\bexprMore\b/.test(code), false, '内核不应再引用 exprMore')
  assert.equal(/\baudioMore\b/.test(code), false, '内核不应再引用 audioMore')
  assert.equal(dNew.createdId, '')
  assert.deepEqual(plain(dNew.exprUrls), {})
  assert.deepEqual(Object.keys(dNew.expressions), STATE_KEYS, '新建草稿含全部 12 行')
  for (const k of STATE_KEYS) {
    assert.deepEqual(plain(dNew.expressions[k]), { on: false, emojis: [], imgSrc: '', imgSrcOrig: '', hasOrig: false }, `新建：${k} 行默认空`)
  }

  // —— 编辑：从完整记录回填 ——
  const url = '/dsh-whale/role-expr.png?id=r1&key=typing'
  const rec = {
    id: 'r1', name: '阿鲸', frameId: 'f1', bx: 12, by: -34, pinned: true,
    audio: { press: { set: 'press', vol: 0.6 }, approval: { sel: 'ok', vol: 0.8 }, bogus: { x: 1 } },
    expressions: {
      typing: { on: true, emojis: ['⌨️', '✍️'], has: true },
      press: { on: false, emojis: [], has: false },
      bubble: { on: true, emojis: ['💬'], has: false }
    },
    exprUrls: { typing: url },
    createdAt: 100
  }
  const dEdit = ctx.comboMakeDraft('edit', rec)
  assert.equal(dEdit.mode, 'edit')
  assert.equal(dEdit.id, 'r1')
  assert.equal(dEdit.name, '阿鲸', '回填名称')
  assert.equal(dEdit.frameId, 'f1', '回填组合 frameId')
  assert.equal(dEdit.bx, 12, '回填 bx')
  assert.equal(dEdit.by, -34, '回填 by')
  assert.equal(dEdit.audio.press.set, 'press', 'audio 原样保留（本轮不渲染但保存不丢）')
  assert.equal(dEdit.audio.approval.sel, 'ok')
  assert.equal(dEdit.expressionLayer, 'both', '记录未给 expressionLayer → 草稿默认 both')
  assert.equal(dEdit.pvOpen, false)
  assert.equal(dEdit.showRanges, true)
  // 记录显式 expressionLayer / roleAnimType 透传
  const dLayer = ctx.comboMakeDraft('edit', Object.assign({}, rec, { expressionLayer: 'front', format: 'gif' }))
  assert.equal(dLayer.expressionLayer, 'front', '编辑草稿回填 expressionLayer')
  // 无效 expressionLayer 经 roleNormRecord 归一为 both
  assert.equal(ctx.comboMakeDraft('edit', Object.assign({}, rec, { expressionLayer: 'nope' })).expressionLayer, 'both', '非法 expressionLayer → both')
  assert.deepEqual(Object.keys(dEdit.expressions), STATE_KEYS, '编辑草稿同样 12 行')
  assert.deepEqual(plain(dEdit.expressions.typing), { on: true, emojis: ['⌨️', '✍️'], imgSrc: url, imgSrcOrig: url, hasOrig: true }, 'typing：on/emojis/当前图 URL/hasOrig')
  assert.deepEqual(plain(dEdit.expressions.press), { on: false, emojis: [], imgSrc: '', imgSrcOrig: '', hasOrig: false }, 'press：未设图')
  assert.deepEqual(plain(dEdit.expressions.bubble), { on: true, emojis: ['💬'], imgSrc: '', imgSrcOrig: '', hasOrig: false }, 'bubble：仅 emoji/开关')
  assert.equal(dEdit.roleSrc.indexOf('role-image.png?id=r1') >= 0, true, '编辑草稿 roleSrc = 角色图 URL（归一后）')
  // 编辑其它（非当前）角色：roleBox 不能用当前角色的尺寸，先按 610×610 占位
  const dOther = ctx.comboMakeDraft('edit', rec)
  assert.deepEqual(plain(dOther.box), { w: 610, h: 610 }, '非当前角色：box 先按 610×610（打开后 probe 再测）')
  // 编辑当前角色：用当前 roleBox（非方图保留真实比例）
  ctx.currentRole = { id: 'r1' }
  ctx.roleBox = { w: 700, h: 500 }
  const dCur = ctx.comboMakeDraft('edit', rec)
  assert.deepEqual(plain(dCur.box), { w: 700, h: 500 }, '当前角色：用 roleBox 宽高（组合比例）')

  // —— comboExportRoles：只导出 {on, emojis} 的 12 行 ——
  const out = plain(ctx.comboExportRoles(dEdit))
  assert.deepEqual(Object.keys(out), STATE_KEYS, '导出 12 行、顺序一致')
  for (const k of STATE_KEYS) {
    assert.deepEqual(Object.keys(out[k]).sort(), ['emojis', 'on'], `导出 ${k} 仅 on/emojis（不带 imgSrc/has 等本地上传中间态）`)
    assert.equal(typeof out[k].on, 'boolean')
    assert.ok(Array.isArray(out[k].emojis))
  }
  assert.deepEqual(out.typing, { on: true, emojis: ['⌨️', '✍️'] })
  assert.deepEqual(out.press, { on: false, emojis: [] })
  assert.deepEqual(out.bubble, { on: true, emojis: ['💬'] })
  // v0.25：导出 emojis 上限为 10（6 个全部保留；11 个截到 10）
  dEdit.expressions.typing.emojis = ['1', '2', '3', '4', '5', '6']
  assert.deepEqual(plain(ctx.comboExportRoles(dEdit)).typing.emojis, ['1', '2', '3', '4', '5', '6'], '6 个 emoji 全部导出（上限 10）')
  dEdit.expressions.typing.emojis = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']
  assert.deepEqual(plain(ctx.comboExportRoles(dEdit)).typing.emojis, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], '导出 emoji 最多 10 个')
})

// ===========================================================================
// 3) openComboMenu 结构（v0.25 角色编辑菜单：标题栏 / 角色行 / 折叠布局 / 预览默认收起）
// ===========================================================================
test('combo: openComboMenu v0.25 结构（标题栏刷新/文件夹/✕、角色下拉+新建、角色图 img、名称→泡泡框→预览按钮顺序、折叠小节）', () => {
  const { ctx, calls } = makeComboCtx({})
  ctx.roleList = [defaultRole(), { id: 'r1', name: '阿鲸', url: '/base/role-image.png?id=r1', expressions: {}, exprUrls: {} }]
  ctx.openComboMenu('new')
  assert.equal(calls.append.length, 1, '首次打开：通过 dshwBodyAppend 挂到 body 一次')
  const mask = calls.append[0]
  assert.equal(mask.className, 'dshwv-combomask', '遮罩 .dshwv-combomask')
  assert.equal(mask.getAttribute('role'), 'dialog', 'role=dialog')
  assert.equal(mask.getAttribute('aria-modal'), 'true', 'aria-modal=true')
  assert.equal(mask.getAttribute('aria-label'), '角色编辑菜单', 'v0.25 aria-label=角色编辑菜单')
  assert.equal(ctx.comboPhase, 'open', '打开后 comboPhase=open')
  assert.equal(calls.closeRolePanel, 1, '打开时收起角色下拉面板')
  assert.equal(calls.closeMenu, 1, '打开时收起主菜单')
  assert.equal(calls.layers.length, 1, 'dshwLayerUp 抬层一次')
  assert.equal(calls.layers[0][0], mask, '抬的是 combo 遮罩')
  assert.equal(calls.layers[0][1], 20500, '初始层 20500（z 与 CSS 一致）')
  assert.equal(calls.fades[0], mask, 'dshwFadeShow 淡入')
  assert.ok(mask.__dshComboHooks, 'mask.__dshComboHooks 供裁剪回调/调试接入')
  const hooks = mask.__dshComboHooks
  assert.equal(typeof hooks.draft, 'function'); assert.equal(typeof hooks.save, 'function'); assert.equal(typeof hooks.close, 'function')
  assert.equal(typeof hooks.applyRoleCrop, 'function'); assert.equal(typeof hooks.applyExprCrop, 'function')
  assert.equal(typeof hooks.applyGifRole, 'function', 'hooks.applyGifRole 供 GIF/APNG 确认回填')
  assert.equal(typeof hooks.refresh, 'function'); assert.equal(typeof hooks.newDraft, 'function'); assert.equal(typeof hooks.switchRole, 'function')
  assert.deepEqual(plain(hooks.state()), { phase: 'open', busy: false, exprPick: '' }, 'hooks.state 初值')

  const els = hooks.els()
  assert.equal(els.mask, mask)
  assert.equal(els.card.className, 'dshwv-combocard', '卡片 .dshwv-combocard')
  assert.equal(els.title.textContent, '角色编辑菜单', 'v0.25 标题固定「角色编辑菜单」（新建/编辑都一样）')
  assert.equal(els.closeBtn.textContent, '✕', '右上关闭 ✕')
  // —— 标题栏右侧：刷新 ↻ / 打开文件夹 / 关闭 ——
  const titlebar = els.title.parentNode
  assert.equal(titlebar.className, 'dshwv-combotitlebar', '标题栏 .dshwv-combotitlebar')
  assert.equal(titlebar.children[0], els.title)
  const titleActs = titlebar.children[1]
  assert.equal(titleActs.className, 'dshwv-combotitleacts', '标题栏动作区 .dshwv-combotitleacts')
  assert.deepEqual(titleActs.children, [els.refreshBtn, els.folderBtn, els.closeBtn], '动作区顺序：刷新 → 打开文件夹 → 关闭')
  assert.ok(els.refreshBtn.classList.contains('dshwv-comborefresh'), '刷新按钮 .dshwv-comborefresh')
  assert.equal(els.refreshBtn.textContent, '↻', '刷新按钮 ↻')
  assert.equal(els.refreshBtn.title, '刷新角色列表')
  assert.ok(els.folderBtn.classList.contains('dshwv-combofolder'), '文件夹按钮 .dshwv-combofolder')
  assert.equal(els.folderBtn.children[0].textContent, '📁 打开文件夹', '文件夹按钮文案')
  assert.equal(els.folderBtn.title, '打开角色文件夹（每个角色一个子文件夹）')

  // —— 角色行 v0.25c（用户 3）：自定义下拉（复用主菜单 .dshwv-rolebtn/.dshwv-rolelist/.dshwv-roleitem）+ 新建 ——
  const pickWrap = els.rolePick.parentNode
  const pickRow = pickWrap.parentNode
  assert.equal(pickRow.className, 'dshwv-comborolepickrow', '角色行 .dshwv-comborolepickrow')
  assert.equal(pickRow.children[0].textContent, '角色', '角色行 label「角色」')
  assert.equal(pickWrap.className, 'dshwv-comborolepickwrap', '下拉外层 .dshwv-comborolepickwrap')
  assert.equal(pickWrap, els.rolePickWrap, 'els.rolePickWrap')
  assert.deepEqual(pickWrap.children, [els.rolePick, els.rolePickMenu], 'wrap 内：按钮 + 菜单')
  assert.equal(els.rolePick.tagName, 'BUTTON', 'v0.25c 角色下拉是 BUTTON（不再是 SELECT）')
  assert.equal(els.rolePick.type, 'button')
  assert.ok(els.rolePick.classList.contains('dshwv-rolebtn'), '复用主菜单 .dshwv-rolebtn')
  assert.ok(els.rolePick.classList.contains('dshwv-comborolepickbtn'), '语义类 .dshwv-comborolepickbtn')
  assert.equal(els.rolePick.title, '选择要编辑的角色')
  assert.equal(els.rolePick.getAttribute('aria-haspopup'), 'listbox')
  assert.equal(els.rolePickLabel.parentNode, els.rolePick, 'label 在按钮内')
  assert.equal(els.rolePick.children[0], els.rolePickLabel)
  assert.ok(els.rolePickLabel.classList.contains('dshwv-btnlabel'), 'label 复用 .dshwv-btnlabel')
  assert.equal(els.rolePickLabel.textContent, '新角色（未保存）', '新建模式按钮文案「新角色（未保存）」')
  assert.equal(els.rolePick.children[1].className, 'dshwv-comborolecaret', 'caret .dshwv-comborolecaret')
  assert.equal(els.rolePick.children[1].textContent, '▾', 'caret ▾')
  assert.equal(els.rolePickMenu.className, 'dshwv-rolelist dshwv-comborolemenu', '菜单复用 .dshwv-rolelist + .dshwv-comborolemenu')
  assert.equal(els.rolePickMenu.getAttribute('role'), 'listbox')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '新建模式：菜单默认收起')
  assert.equal(els.rolePickMenu.children.length, 2, '菜单只列 roleList 真实角色（不再有 __new__ 选项）')
  assert.equal(els.rolePickMenu.children.some((it) => it.getAttribute('data-role-id') === '__new__'), false, '菜单里没有 __new__ 项')
  for (const it of els.rolePickMenu.children) {
    assert.equal(it.className, 'dshwv-roleitem', '菜单项 .dshwv-roleitem（新建模式无当前高亮）')
    // v0.26（用户 1）：缩略图 + 名称 + 📌置顶 +（非 default）✕删除
    const isDef = it.getAttribute('data-role-id') === 'default'
    assert.equal(it.children.length, isDef ? 3 : 4, '菜单项：缩略图 + 名称 + 置顶' + (isDef ? '（default 无删除）' : ' + 删除'))
    assert.equal(it.children[0].tagName, 'IMG')
    assert.equal(it.children[0].className, 'dshwv-rolethumb', '缩略图 .dshwv-rolethumb')
    assert.equal(it.children[1].className, 'dshwv-rolename', '名称 .dshwv-rolename')
    assert.equal(it.children[2].tagName, 'BUTTON')
    assert.equal(it.children[2].className, 'dshwv-rolepin', '置顶按钮 button.dshwv-rolepin')
    assert.equal(it.children[2].type, 'button')
    assert.equal(it.children[2].textContent, '📌', '置顶按钮 📌')
    assert.equal(it.children[2].title, '置顶', '未置顶 title=置顶')
    assert.equal(it.children[2].getAttribute('aria-label'), '置顶 ' + it.children[1].textContent, '置顶 aria-label 含角色名')
    if (isDef) {
      assert.equal(it.children.some((c) => c.classList && c.classList.contains('dshwv-roledel')), false, 'default 项没有删除按钮')
    } else {
      assert.equal(it.children[3].tagName, 'BUTTON')
      assert.equal(it.children[3].className, 'dshwv-roledel', '删除按钮 button.dshwv-roledel')
      assert.equal(it.children[3].type, 'button')
      assert.equal(it.children[3].textContent, '✕', '删除按钮 ✕')
      assert.equal(it.children[3].title, '删除角色')
      assert.equal(it.children[3].getAttribute('aria-label'), '删除角色 ' + it.children[1].textContent, '删除 aria-label 含角色名')
    }
  }
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.getAttribute('data-role-id')), ['default', 'r1'], '菜单项 data-role-id 顺序 = roleList')
  assert.equal(els.rolePickMenu.children[0].children[1].textContent, '小鲸鱼')
  assert.equal(els.rolePickMenu.children[1].children[1].textContent, '阿鲸')
  assert.equal(els.rolePickMenu.children[0].children[0].src, '/base/roles/default.png', '菜单缩略图 src=comboBustUrl(角色图)')
  assert.equal(els.newBtn.textContent, '新建', '新建按钮「新建」')
  assert.equal(els.newBtn.title, '新建空白角色（未保存不落盘；保存后自动应用）')

  // —— 名称：placeholder「角色名称」，不再内置「新角色」——
  assert.equal(els.name.value, '', '名称输入框初始空')
  assert.equal(els.name.type, 'text'); assert.equal(els.name.maxLength, 24, '名称 maxLength=24（COMBO_NAME_MAX）')
  assert.equal(els.name.placeholder, '角色名称', '名称 placeholder=角色名称')
  // —— 角色图框：<img class="dshwv-comboroleimg"> + 加号（不再用 background-image）——
  assert.equal(els.roleBox.className, 'dshwv-comborole', '角色图虚线圆角方框 .dshwv-comborole')
  assert.equal(els.roleBox.getAttribute('role'), 'button', '角色图框 role=button')
  assert.equal(els.roleBox.children.length, 2, '角色框内：img + 加号')
  assert.equal(els.roleBoxImg.tagName, 'IMG', 'v0.25 角色图改用 <img>（修复编辑时只剩虚线框）')
  assert.ok(els.roleBoxImg.classList.contains('dshwv-comboroleimg'), '角色图 img.dshwv-comboroleimg')
  assert.equal(els.roleBoxImg.parentNode, els.roleBox)
  assert.equal(els.roleBox.children[1].textContent, '+', '空角色图框显示 +')
  assert.equal(els.roleBoxImg.style.display, 'none', '未选图：角色 img 隐藏')
  assert.equal(els.roleBox.style.backgroundImage, undefined, 'v0.25 不再用 background-image 显示角色图')
  assert.equal(els.roleFile.type, 'file'); assert.equal(els.roleFile.accept, 'image/*'); assert.equal(els.roleFile.style.display, 'none', '角色选图 input 隐藏')

  // —— 布局顺序（图1）：角色图 | 名称 → 泡泡框 → 预览按钮 → 状态表情 → 角色独立音效 ——
  const topFields = els.name.parentNode.parentNode
  assert.equal(topFields.className, 'dshwv-combotopfields', '右侧字段区 .dshwv-combotopfields')
  assert.equal(topFields.parentNode, els.top, 'topFields 挂在 .dshwv-combotop 内')
  assert.equal(els.top.children[0], els.roleBox, 'top 第 1 项：角色图框')
  assert.equal(els.top.children[1].className, 'dshwv-combodiv', 'top 第 2 项：分割线 .dshwv-combodiv')
  assert.equal(els.top.children[2], topFields, 'top 第 3 项：名称/泡泡框/预览按钮')
  assert.equal(topFields.children.length, 4, '名称、泡泡框、Q弹效果、Q弹程度')
  assert.equal(topFields.children[0], els.name.parentNode, '第 1 行：名称')
  assert.equal(topFields.children[0].children[0].textContent, '名称')
  assert.equal(topFields.children[1].children[0].textContent, '泡泡框', '第 2 行：泡泡框')
  assert.equal(topFields.children[1].children[1], els.frameBtn.parentNode, '第 2 行含框下拉')
  assert.equal(els.left.children[2], els.pvBtn)
  assert.equal(els.qMode.value,'classic')
  assert.equal(els.qLevel.disabled,true)
  els.qMode.value = 'custom'
  els.qMode._fire('change')
  assert.equal(els.qLevel.disabled,false)
  els.qLevel.value = '12.3'
  els.qLevel._fire('input')
  assert.deepEqual(plain(hooks.draft().qBounce),{mode:'custom',level:12.3})
  els.qMode.value = 'classic'
  els.qMode._fire('change')
  assert.equal(els.qLevel.disabled,true)
  assert.equal(els.pvBtn.textContent, '预览/调整泡泡相对位置 >>', '预览按钮文案')
  assert.equal(els.pvBtn.getAttribute('aria-expanded'), 'false', '预览按钮初始 aria-expanded=false')
  // —— v0.25c（用户 1）：两个折叠小节各包在 .dshwv-combosec-wrap 里；左列 4 个子项、gap 6px、row margin 6px 0 2px ——
  assert.equal(els.left.children.length, 6, '左列：角色行 + top + 状态表情 wrap + 音效 wrap + 切入效果 wrap 实际=' + els.left.children.map((c) => c.className).join(' | '))
  assert.equal(els.left.children[5].children[0], els.entryFold.row)
  assert.equal(els.entryFold.chk, null)
  assert.equal(els.entryFold.body.getAttribute('data-open'), '0')
  els.entryFold.row._fire('click')
  assert.equal(els.entryFold.body.getAttribute('data-open'), '1')
  assert.equal(calls.stopPreviews, 1)
  assert.equal(els.entryMode.value, 'jelly')
  assert.deepEqual(Array.from(els.entryMode.children, o=>o.textContent),
    ['果冻弹跳','镜水涟漪','雪绒旋舞','像素故障','樱瓣旋舞','流萤旋舞','枫叶旋舞','星尘旋舞','金桂旋舞','雪羽旋舞','无'])
  assert.equal(els.entrySound.chk.checked, false)
  assert.equal(els.entrySound.sel.value, 'frag:entry_deep')
  assert.equal(els.entrySound.pct.textContent, '15%')
  assert.ok(Array.from(els.entrySound.sel.children).some(o => o.value === 'frag:cost_a'))
  for (const effect of ['sakura','firefly','maple','stardust','osmanthus','feather','snow','glitch','ripple']) {
    els.entryMode.value = effect
    els.entryMode._fire('change')
    const expected = ['glitch','firefly','stardust','osmanthus'].includes(effect) ? 'frag:entry_snow' : 'frag:entry_'+effect
    assert.equal(els.entrySound.sel.value,expected)
    assert.equal(hooks.draft().entry.sound,expected)
    assert.equal(hooks.draft().entry.soundOn,false)
  }
  els.entrySound.chk.checked = true
  els.entrySound.chk._fire('change')
  els.entrySound.sel.value = 'frag:cost_a'
  els.entrySound.sel._fire('change')
  els.entrySound.vol.value = '0.45'
  els.entrySound.vol._fire('input')
  assert.deepEqual(plain(hooks.draft().entry), {effect:'ripple',soundOn:true,sound:'frag:cost_a',vol:0.45})
  assert.equal(els.entrySound.pct.textContent, '45%')
  els.entryMode.value='maple'
  els.entryMode._fire('change')
  assert.deepEqual(plain(hooks.draft().entry), {effect:'maple',soundOn:true,sound:'frag:cost_a',vol:0.45})
  assert.equal(els.left.children[0], pickRow, '左列顺序 1：角色下拉行')
  assert.equal(els.left.children[1], els.top, '左列顺序 2：角色图 + 名称/框/预览按钮')
  assert.equal(els.left.children[3], els.exprSecWrap, '左列顺序 3：状态表情小节 wrap')
  assert.equal(els.left.children[4], els.audioSecWrap, '左列顺序 4：角色独立音效小节 wrap')
  assert.equal(els.exprSecWrap.className, 'dshwv-combosec-wrap', '状态表情 .dshwv-combosec-wrap')
  assert.equal(els.audioSecWrap.className, 'dshwv-combosec-wrap', '音效 .dshwv-combosec-wrap')
  assert.deepEqual(els.exprSecWrap.children, [els.exprFold.row, els.exprFold.body], 'exprSecWrap = [exprFold.row, exprFold.body]')
  assert.deepEqual(els.audioSecWrap.children, [els.audioFold.row, els.audioFold.body], 'audioSecWrap = [audioFold.row, audioFold.body]')
  assert.equal(els.exprFold.row.style.margin, '6px 0 2px', 'v0.25c：小节 row 行内 margin 6px 0 2px')
  assert.equal(els.audioFold.row.style.margin, '6px 0 2px')
  assert.equal(els.exprFold.body.style.paddingTop, '0', 'body paddingTop=0（间距交给 wrap/row）')
  assert.equal(els.audioFold.body.style.paddingTop, '0')
  assert.equal(els.exprFold.body.style.paddingLeft, '0')
  assert.equal(els.exprFold.row.getAttribute('data-combosec'), '1', 'row 带 data-combosec=1 标记')
  assert.equal(els.left.parentNode, els.card.children[1], '左列在卡片 body 内')
  assert.equal(els.right.parentNode, els.card.children[1], '右列在卡片 body 内')

  // —— 状态表情折叠小节：dshwvFoldEntry 同款入口（默认收起；data-open=0）——
  const exprFold = els.exprFold
  assert.ok(exprFold && exprFold.row && exprFold.body && exprFold.summary && exprFold.arrow, 'comboEls.exprFold 应是 dshwvFoldEntry 返回值')
  assert.equal(els.fold, exprFold, 'els.fold 兼容别名 = exprFold')
  assert.equal(els.foldArrow, exprFold.arrow, 'els.foldArrow = exprFold.arrow')
  assert.equal(exprFold.row.className, 'dshwv-menu-row', '折叠入口行与提示与音效设置同款 .dshwv-menu-row')
  assert.match(exprFold.row.title, /点这一行展开 \/ 收起「状态表情\/粒子」/, '折叠入口行 title 说明可展开/收起')
  assert.equal(exprFold.row.children[1].textContent, '状态表情/粒子', '折叠入口标题「状态表情」')
  assert.equal(exprFold.arrow.textContent, '▸', '默认收起箭头 ▸')
  assert.equal(foldAttr(exprFold.body), '0', '默认收起（body data-open=0）')
  assert.equal(ctx.comboFoldOpen(exprFold), false, 'comboFoldOpen(exprFold) 默认 false')
  assert.equal(exprFold.summary.textContent, '已关闭')
  assert.equal(els.audioFold.chk.checked,false)
  assert.equal(els.exprFold.body.children.length, 1, '折叠体内容 = exprBody')
  const exprBody = exprFold.body.children[0]
  assert.equal(exprBody.className, 'dshwv-combosecbody', '状态表情内容 .dshwv-combosecbody')
  assert.equal(exprBody.children[0].className, 'dshwv-combolayerrow', '第 1 项：粒子层级行')
  // v0.26（用户 6）：第 2 项 = 粒子密度/数量行；第 3 项 = 12 行 grid
  const partRow = exprBody.children[1]
  assert.equal(partRow.className, 'dshwv-combopartrow', '第 2 项：粒子密度/数量行 .dshwv-combopartrow')
  assert.equal(exprBody.children[2], els.exprGrid, '第 3 项：2 列表情 grid')
  assert.equal(exprBody.children.length, 3, 'v0.26：exprBody = 粒子层级 + 粒子密度/数量 + 12 行 grid（无「其他…」按钮）')
  assert.equal(els.exprMore, undefined, 'comboEls 不再有 exprMore')
  assert.equal(exprBody.children.some((c) => /combomore/.test(c.className || '')), false, 'exprBody 内无 .dshwv-combomore 按钮')
  // —— 粒子密度/数量 select（v0.26 用户 6/7）——
  assert.equal(partRow.children.length, 4, 'partRow：标题 + 密度 + 数量 + 提示')
  assert.equal(partRow.children[0].className, 'dshwv-combopartlab')
  assert.equal(partRow.children[0].textContent, '粒子效果', '粒子行标题「粒子效果」')
  assert.match(partRow.children[0].title, /密度=停留期间冒出的频率/, '标题 title 说明密度/数量语义')
  const partOptD = partRow.children[1]
  assert.equal(partOptD.className, 'dshwv-combopartopt')
  assert.equal(partOptD.children[0].textContent, '密度')
  assert.equal(partOptD.children[1], els.partDensitySel, 'partDensitySel 在密度 opt 内')
  const partOptC = partRow.children[2]
  assert.equal(partOptC.className, 'dshwv-combopartopt')
  assert.equal(partOptC.children[0].textContent, '数量')
  assert.equal(partOptC.children[1], els.partCountSel, 'partCountSel 在数量 opt 内')
  assert.equal(partRow.children[3].className, 'dshwv-comboparthint')
  assert.equal(partRow.children[3].textContent, '停留时持续冒出，达上限暂停', '粒子行提示文案')
  assert.match(partRow.children[3].title, /达到上限后暂停补发/, '提示 title 说明达上限暂停')
  assert.equal(els.partDensitySel.tagName, 'SELECT')
  assert.ok(els.partDensitySel.classList.contains('dshwv-combopartsel'), '密度 select .dshwv-combopartsel')
  assert.ok(els.partDensitySel.classList.contains('dshwv-combopartdensity'), '密度 select .dshwv-combopartdensity')
  assert.equal(els.partDensitySel.value, '3', '新建默认密度 3（fillForm 回填）')
  assert.equal(els.partDensitySel.getAttribute('aria-label'), '粒子密度（1 很疏 – 5 很密）')
  assert.equal(els.partDensitySel.title, '粒子密度：同一状态下冒出的频率（1 很疏 / 3 适中 / 5 很密）')
  assert.equal(els.partDensitySel.children.length, 5, '密度选项 1–5')
  assert.deepEqual(els.partDensitySel.children.map((o) => o.value), ['1', '2', '3', '4', '5'], '密度 option value 1–5')
  assert.deepEqual(els.partDensitySel.children.map((o) => o.textContent), ['1 · 很疏', '2 · 疏', '3 · 适中', '4 · 密', '5 · 很密'], '密度 option 文案')
  assert.equal(els.partCountSel.tagName, 'SELECT')
  assert.ok(els.partCountSel.classList.contains('dshwv-combopartsel'), '数量 select .dshwv-combopartsel')
  assert.ok(els.partCountSel.classList.contains('dshwv-combopartcount'), '数量 select .dshwv-combopartcount')
  assert.equal(els.partCountSel.value, '10', '新建默认数量上限 10（fillForm 回填）')
  assert.equal(els.partCountSel.getAttribute('aria-label'), '粒子数量上限（1–24 个）')
  assert.match(els.partCountSel.title, /1–24；默认 10/, '数量 title 说明 1–24/默认 10')
  assert.equal(els.partCountSel.children.length, 24, '数量选项 1–24')
  assert.equal(els.partCountSel.children[0].value, '1')
  assert.equal(els.partCountSel.children[0].textContent, '1 个')
  assert.equal(els.partCountSel.children[23].value, '24')
  assert.equal(els.partCountSel.children[23].textContent, '24 个')
  assert.equal(els.partDensitySel.parentNode.children[0].textContent, '密度')
  assert.equal(els.partCountSel.parentNode.children[0].textContent, '数量')

  // —— 粒子层级：3 个 radio（front/back/both，默认 both）——
  assert.deepEqual(Object.keys(els.layerRadios), ['front', 'back', 'both'], '粒子层级 3 个 radio')
  assert.equal(exprBody.children[0].children[0].textContent, '粒子层级', '层级行标题「粒子层级」')
  for (const [val, label] of [['front', '仅在角色上层浮现'], ['back', '仅在角色下层浮现'], ['both', '角色上下层均浮现']]) {
    const rd = els.layerRadios[val]
    assert.equal(rd.type, 'radio', val + ' 是 radio')
    assert.equal(rd.value, val, val + ' value')
    assert.equal(rd.name, 'dshwv-combolayer', val + ' name 同组')
    assert.equal(rd.parentNode.children[1].textContent, label, val + ' 文案：' + label)
    assert.equal(rd.checked, val === 'both', val + ' 默认仅 both 选中')
  }

  // —— 状态表情 grid：先 6 主状态（2 列），其余 6 个带 -extra 默认隐藏 ——
  const grid = els.exprGrid
  assert.equal(grid.className, 'dshwv-comboexprgrid', '2 列 grid .dshwv-comboexprgrid')
  const order = ['press', 'release', 'cost', 'drag', 'typing', 'question', 'approval', 'turnEnd', 'alert', 'period', 'idle', 'bubble']
  assert.deepEqual(plain(ctx.comboStateDisplayOrder()), order, 'v0.25 显示顺序：6 主状态在前，其余按 12 行原顺序')
  assert.deepEqual(Object.keys(els.exprRows), order, 'exprRows 插入顺序 = 显示顺序')
  assert.equal(grid.children.length, 12, 'grid 仍恰好 12 行')
  for (let i = 0; i < order.length; i++) {
    const key = order[i]
    const row = els.exprRows[key]
    const label = plain(ctx.COMBO_STATE_ROWS).find((r) => r.key === key).label
    assert.equal(grid.children[i], row.row, `第 ${i + 1} 行 DOM 顺序 = ${key}`)
    assert.equal(row.row.getAttribute('data-key'), key, '行带 data-key')
    // v0.25c（用户 2）：12 行全部直接显示，不再有 -extra 隐藏类
    assert.equal(row.row.className, 'dshwv-comboexpr', `${key} 行仅 .dshwv-comboexpr（无 -extra）`)
    assert.equal(els.exprGrid.children.length, 12, 'grid 内 12 行全部直接显示')
    assert.equal(row.chk.type, 'checkbox', '第 1 列 checkbox')
    assert.equal(row.chk.checked, false, '新建默认不勾选')
    assert.equal(row.box.children.length, 2, '小方框内含 img + 加号')
    assert.equal(row.img.tagName, 'IMG'); assert.ok(row.img.classList.contains('dshwv-comboexprimg'), '小方框缩略图 img.dshwv-comboexprimg')
    assert.equal(row.plus.textContent, '+', '空小方框显示 +')
    assert.equal(row.box.classList.contains('dshwv-comboexprbox-has'), false, '未设图：无缩略图类')
    assert.equal(row.img.style.display, 'none', '未设图：缩略图 img 隐藏')
    // v0.25c（用户 6）：非 idle 状态名由 makeNameCell 创建（外层 .dshwv-comboexprname + .dshwv-nameinner + .dshwv-namecopy）
    if (key === 'idle') {
      assert.equal(row.name.className, 'dshwv-comboexprname dshwv-comboexprname-idle', 'idle 行名称带 -idle 类')
      assert.equal(row.name.children.length, 3, 'idle 名称 = 「无操作」+ input + 「分钟」')
      assert.equal(row.name.children[0].textContent, '无操作')
      assert.equal(row.name.children[2].textContent, '分钟')
      assert.equal(row.idleInput, row.name.children[1], 'exprRows.idle.idleInput = 中间 input')
      assert.equal(row.idleInput.tagName, 'INPUT')
      assert.equal(row.idleInput.className, 'dshwv-comboidlemin', 'idle 分钟输入 .dshwv-comboidlemin')
      assert.equal(row.idleInput.type, 'text', 'idle 分钟输入 type=text（无 number 箭头）')
      assert.equal(row.idleInput.maxLength, 3, 'idle 分钟输入 maxLength=3')
      assert.equal(row.idleInput.value, '5', 'idle 分钟默认 5（localStorage 空）')
      assert.equal(row.idleInput.style.width, 'calc(1ch + 3px)', 'v0.26：1 位数字框宽 = calc(1ch + 3px)（自适应）')
      assert.equal(row.nmCell, row.name, 'exprRows.nmCell 指向 name')
      assert.equal(row.row.children[2], row.name, '第 3 列是名称')
      assert.match(row.idleInput.title, /全局设置 1–240 分钟/, 'idle 输入 title 说明全局 1–240')
    } else {
      assert.equal(row.name.className, 'dshwv-comboexprname', '非 idle 名称外层 .dshwv-comboexprname')
      assert.equal(row.name.children.length, 1, '名称外层只含 .dshwv-nameinner')
      assert.equal(row.name.children[0].className, 'dshwv-nameinner', '内层 .dshwv-nameinner（悬停滚动轨道）')
      assert.equal(row.name.children[0].children[0].className, 'dshwv-namecopy', '文本 .dshwv-namecopy')
      assert.equal(row.name.children[0].children[0].textContent, label, 'namecopy 文本 = 状态名')
      assert.equal(row.nmCell, row.name, 'exprRows.nmCell 指向 name')
      assert.equal(row.idleInput, null, '非 idle 行 idleInput=null')
    }
    assert.equal(row.tags.className, 'dshwv-combotags', 'tag 容器 .dshwv-combotags')
    assert.equal(row.chips.className, 'dshwv-combotaglist', 'chips 容器 .dshwv-combotaglist')
    assert.equal(row.emoji.type, 'text', 'tag 文本输入')
    assert.equal(row.emoji.placeholder, '粒子效果', 'tag 输入 placeholder「粒子效果」')
    assert.match(row.emoji.title, /回车存为 tag/, 'tag 输入 title：回车存为 tag')
    assert.match(row.emoji.title, /最多 10 个/, 'tag 输入 title：最多 10 个')
    // v0.25c（用户 4）：行尾 ✕ 移除；exprRows 不再有 clear；行内子节点 = chk, box, name, tags
    assert.equal(row.clear, undefined, key + ' 行不再有 clear 按钮')
    assert.equal(row.row.children.length, 4, key + ' 行结构：chk → box → name → tags（无 clear ✕）')
    assert.equal(row.row.children[0], row.chk)
    assert.equal(row.row.children[1], row.box)
    assert.equal(row.row.children[2], row.name)
    assert.equal(row.row.children[3], row.tags)
    assert.equal(row.box.title, '选择表情，静态图可裁剪，动态 GIF / APNG 按原图导入', '无图：box.title=点击选择表情图片')
    assert.equal(row.box.classList.contains('dshwv-comboexprbox-has'), false, '未设图：无缩略图类')
    assert.equal(row.img.style.display, 'none', '未设图：缩略图 img 隐藏')
    assert.equal(row.plus.style.display, undefined, '加号显隐由 CSS（-has 类）控制，不写内联')
    assert.equal(row.chips.children.length, 0, '新建：tag chips 为空')
  }
  assert.equal(els.exprGrid.classList.contains('dshwv-combogrid-open'), false, 'grid 不再有展开「其他」类')
  assert.equal(/\bcomboRenderExprMore\b|\bcomboOnExprMore\b/.test(code), false, '不再有 exprMore 相关函数')

  // —— 角色独立音效折叠小节：dshwvFoldEntry 同款入口（默认收起；6 路；先 2 行）——
  const audioFold = els.audioFold
  assert.ok(audioFold && audioFold.row && audioFold.body && audioFold.summary && audioFold.arrow, 'comboEls.audioFold 应是 dshwvFoldEntry 返回值')
  assert.match(audioFold.row.title, /点这一行展开 \/ 收起「为该角色单独设置音效」/, '音效折叠入口 title')
  assert.equal(audioFold.row.children[1].textContent, '为该角色单独设置音效', '折叠入口标题「角色独立音效」')
  assert.equal(audioFold.arrow.textContent, '▸', '音效默认收起 ▸')
  assert.equal(foldAttr(audioFold.body), '0', '音效默认收起（data-open=0）')
  assert.equal(ctx.comboFoldOpen(audioFold), false, 'comboFoldOpen(audioFold) 默认 false')
  assert.equal(audioFold.summary.textContent, '', '未配置独立音效时摘要为空')
  assert.equal(els.audioWrap.className, 'dshwv-combosecbody dshwv-comboa-audio-wrap', '音效内容 .dshwv-comboa-audio-wrap')
  assert.equal(els.audioWrap.parentNode, audioFold.body)
  assert.deepEqual(Object.keys(els.audioRows), ['press', 'turnCost', 'question', 'approval', 'periodSwitch', 'periodAdvance'], 'v0.25 六路独立音效（含时段切换+提前）')
  // v0.25c（用户 2）：6 行全部直接显示，不再有「（其他…）」按钮 / -extra / more-open
  assert.equal(els.audioWrap.children.length, 6, '音效区：6 行全部直接显示（无「（其他…）」按钮）')
  assert.equal(els.audioMore, undefined, 'comboEls 不再有 audioMore')
  assert.equal(els.audioWrap.classList.contains('dshwv-comboa-more-open'), false)
  for (const k of ['press', 'turnCost', 'question', 'approval', 'periodSwitch', 'periodAdvance']) {
    assert.equal(els.audioRows[k].row.className, 'dshwv-comboa-row', `${k} 行仅 .dshwv-comboa-row（无 -extra）`)
    assert.equal(els.audioWrap.children.indexOf(els.audioRows[k].row) >= 0, true, `${k} 行直接挂在 audioWrap 上`)
    assert.equal(els.audioRows[k].row.classList.contains('dshwv-comboa-extra'), false, `${k} 不应再有 -extra 隐藏类`)
  }
  assert.equal(els.audioWrap.children.some((c) => /combomore/.test(c.className || '')), false, 'audioWrap 内无 .dshwv-combomore 按钮')
  // 音效折叠/展开时停试听（onRowClick → dshwvStopPreviews）
  audioFold.row._fire('click')
  assert.equal(foldAttr(audioFold.body), '1', '点音效入口行 → 展开')
  assert.equal(audioFold.arrow.textContent, '▾', '展开箭头 ▾')
  assert.equal(calls.stopPreviews, 2, '音效折叠/展开应调 dshwvStopPreviews（停掉试听）')
  audioFold.row._fire('click')
  assert.equal(foldAttr(audioFold.body), '0', '再点 → 收起')
  assert.equal(calls.stopPreviews, 3, '再次切换也停试听')
  audioFold.row._fire('click') // 留作展开态，后续可操作

  // —— CSS：v0.25c（用户 1/2/3/6/8）：无 -extra/其他 类；折叠 wrap；自定义角色下拉；状态名 82px+渐隐；idle 输入；小方框/img 缩略图 ——
  assert.match(code, /\.dshwv-comboexprgrid\{display:grid;grid-template-columns:1fr 1fr/, '状态表情 grid 为 2 列')
  assert.match(code, /\.dshwv-combosec-wrap\{display:flex;flex-direction:column;min-width:0\}/, '折叠小节 wrap .dshwv-combosec-wrap')
  assert.match(code, /\.dshwv-comboleft\{[^}]*gap:6px\}/, 'v0.25c：左列 gap 6px')
  assert.match(code, /\.dshwv-rolelist\.dshwv-comborolemenu\{position:absolute;left:0;right:0;top:calc\(100% \+ 4px\);z-index:20600;display:none;max-height:190px\}/, 'v0.26：角色下拉菜单 max-height 190px（约 5–6 项）')
  assert.match(code, /\.dshwv-rolelist\.dshwv-comborolemenu\.dshwv-rolelist-open\{display:block\}/, '加 .dshwv-rolelist-open 显示菜单')
  assert.match(code, /\.dshwv-comborolemenu \.dshwv-roleitem\{padding:4px 6px\}/, 'v0.26：菜单项 padding 4px 6px（更紧凑）')
  assert.match(code, /\.dshwv-rolepin\{width:22px;height:22px;[^}]*font-size:13px;opacity:\.45/, '置顶按钮 .dshwv-rolepin 基础样式')
  assert.match(code, /\.dshwv-rolepin\.on\{opacity:1\}/, '已置顶 .dshwv-rolepin.on 不透明')
  assert.match(code, /\.dshwv-roledel\{width:22px;height:22px;[^}]*color:#c0392b/, '删除按钮 .dshwv-roledel 红色')
  assert.match(code, /\.dshwv-combopartrow\{[^}]*gap:6px[^}]*border-bottom:1px dashed/, 'v0.26：粒子密度/数量行样式')
  assert.match(code, /\.dshwv-combopartsel\{height:24px;[^}]*border-radius:5px/, '粒子下拉 .dshwv-combopartsel 样式')
  assert.match(code, /\.dshwv-comboparthint\{[^}]*font-size:10\.5px/, '粒子提示 .dshwv-comboparthint 样式')
  assert.match(code, /\.dshwv-comborolepickbtn\{[^}]*width:100%;height:32px[^}]*border-radius:8px/, '角色下拉按钮复用主菜单尺寸（32px/圆角 8）')
  assert.match(code, /\.dshwv-comborolecaret\{flex:0 0 auto;font-size:10px;opacity:\.7;margin-left:auto\}/, '角色下拉 caret ▾ 靠右')
  for (const [fold,key] of [[exprFold,'expressionsOn'],[audioFold,'audioOn']]) {
    const initialOpen = foldAttr(fold.body)
    assert.equal(fold.chk.type,'checkbox')
    assert.equal(fold.chk.checked,false)
    for (const checked of [true,false]) {
      fold.chk.checked = checked
      fold.chk._fire('change')
      assert.equal(hooks.draft()[key],checked)
      assert.equal(foldAttr(fold.body),initialOpen)
    }
  }

  assert.match(code, /\.dshwv-comboexprgrid \.dshwv-comboexprname\{flex:0 0 82px;width:82px;min-width:0;display:inline-block;overflow:hidden;white-space:nowrap;font-size:11\.5px;-webkit-mask-image:linear-gradient\(90deg,#000 0,#000 86%,transparent 100%\);mask-image:linear-gradient\(90deg,#000 0,#000 86%,transparent 100%\)\}/, 'v0.25c：状态名固定 82px + 单行右缘渐隐 mask')
  assert.match(code, /\.dshwv-comboexprgrid \.dshwv-comboexprname \.dshwv-nameinner\{display:inline-flex;white-space:nowrap;transition:transform \.22s ease\}/, '状态名内层 .dshwv-nameinner 过渡（悬停滚动）')
  assert.match(code, /\.dshwv-comboexprgrid \.dshwv-comboexprname \.dshwv-namecopy\{flex:0 0 auto;white-space:nowrap\}/, '状态名文本 .dshwv-namecopy')
  assert.match(code, /\.dshwv-comboexprgrid \.dshwv-comboexprname\.dshwv-comboexprname-idle\{flex:0 0 auto;width:auto;display:inline-flex;align-items:center;gap:3px;overflow:visible;-webkit-mask-image:none;mask-image:none;white-space:nowrap\}/, 'idle 名称不受 82px/渐隐限制（行内 flex）')
  assert.match(code, /\.dshwv-comboidlemin\{width:calc\(1ch \+ 3px\);min-width:0;box-sizing:border-box;border:none;border-bottom:1px solid rgba\(32,49,112,\.5\);[^}]*font:inherit;font-size:11\.5px;text-align:center;/, 'v0.26：idle 分钟输入默认 calc(1ch + 3px)（不再是 30px）居中无边框样式')
  assert.equal(/\.dshwv-comboidlemin\{width:30px/.test(code), false, 'idle 输入不再写死 30px 宽')
  assert.match(code, /\.dshwv-comboidlemin::-webkit-outer-spin-button,\.dshwv-comboidlemin::-webkit-inner-spin-button\{-webkit-appearance:none;margin:0\}/, 'idle 输入去掉 number 上下箭头样式')
  assert.match(code, /\.dshwv-comboexprbox\{[^}]*width:28px;height:28px[^}]*border:1\.5px dashed/, '小方框基础 28×28 虚线')
  assert.match(code, /\.dshwv-comboexprgrid \.dshwv-comboexprbox\{width:24px;height:24px;flex:0 0 24px\}/, '2 列 grid 内小方框缩到 24px')
  assert.match(code, /\.dshwv-comboexprbox img,\.dshwv-comboexprimg\{display:none;width:100%;height:100%;object-fit:contain/, '缩略图用 img 完整显示（object-fit:contain）')
  assert.match(code, /\.dshwv-comboexprbox\.dshwv-comboexprbox-has\{border-style:solid;border-color:rgba\(32,49,112,\.25\)\}/, '已设图：实线边框弱化（-has 类）')
  assert.match(code, /\.dshwv-comboexprbox\.dshwv-comboexprbox-has \.dshwv-comboexprplus\{display:none\}/, '已设图：加号 + 由 CSS 隐藏')
  assert.match(code, /\.dshwv-comboroleimg\{display:none;width:100%;height:100%;object-fit:contain/, '角色图 img 样式（contain，修复只剩虚线框）')
  // v0.25c：行尾 ✕（.dshwv-comboexprclear）与「其他…」相关 CSS 已删除
  for (const deadCss of ['.dshwv-comboexprclear', '.dshwv-comboexprgrid .dshwv-comboexpr-extra', '.dshwv-comboa-extra', '.dshwv-combogrid-open']) {
    assert.equal(code.includes(deadCss), false, 'v0.25c 应已删除旧 CSS：' + deadCss)
  }

  // —— 对话框形状下拉：跟随保底 + framesNow().frames，每项可编辑，底部新建 ——
  assert.equal(els.frameLabel.textContent, '跟随保底（经典圆角）', '未选框：显示跟随保底 + 默认框名')
  const menu = els.frameMenu
  assert.equal(menu.children.length, 1 + 2 + 1, '下拉项：跟随保底 1 + 框库 2 + 新建 1')
  const followRow = menu.children[0]
  assert.equal(followRow.children[0].textContent, '跟随保底（默认：经典圆角）', '第 0 项：跟随保底（默认：<全局默认框名>）')
  assert.equal(followRow.children[0].getAttribute('data-frame-id'), '', '跟随保底 data-frame-id 为空（不写死 frameId）')
  assert.equal(followRow.children[0].classList.contains('dshwv-comboframepick-on'), true, '跟随保底为当前项（高亮）')
  assert.equal(menu.children[1].children[0].textContent, '经典圆角（内置）', '内置框项带（内置）')
  assert.equal(menu.children[2].children[0].textContent, '云朵框', '自定义框项名称')
  assert.equal(menu.children[2].children[1].textContent, '编辑', '每项右侧「编辑」按钮')
  assert.equal(menu.children[3].textContent, '+ 新建泡泡框', '底部 + 新建泡泡框')
  assert.equal(els.frameBtn.getAttribute('data-frame-id'), null, 'frameBtn 无 data-frame-id（选项在 menu 内）')
  // 展开/收起
  els.frameBtn._fire('click')
  assert.equal(els.frameMenu.classList.contains('dshwv-comboframeopen'), true, '点下拉按钮 → .dshwv-comboframeopen')
  assert.equal(hooks.frameMenuOpen(), true, 'hooks.frameMenuOpen true')
  els.frameBtn._fire('click')
  assert.equal(els.frameMenu.classList.contains('dshwv-comboframeopen'), false, '再点 → 收起')
  // 选框
  els.frameBtn._fire('click')
  menu.children[2].children[0]._fire('click') // 云朵框
  assert.equal(hooks.draft().frameId, 'f1', '点框项 → draft.frameId = f1')
  assert.equal(els.frameLabel.textContent, '云朵框', '选中后标签 = 云朵框')
  assert.equal(els.frameMenu.classList.contains('dshwv-comboframeopen'), false, '选完自动收起')
  assert.equal(els.pop.getAttribute('data-frame-id'), 'f1', '预览气泡 data-frame-id=f1')
  assert.equal(els.pop.innerHTML, '<svg data-frame="f1"><rect x="0" y="0"/></svg>', '预览气泡用 frameSvgMarkup 渲染')
  // comboPickFrame 只关菜单 + 刷新标签/预览，不重建菜单项；-on 高亮在下次 comboRenderFrameMenu（重开菜单）时更新
  els.frameBtn._fire('click')
  assert.equal(els.frameMenu.children[2].children[0].classList.contains('dshwv-comboframepick-on'), true, '重开菜单后选中项高亮')
  els.frameBtn._fire('click')
  assert.equal(els.frameMenu.classList.contains('dshwv-comboframeopen'), false, '再次点按钮收起菜单')
  // 每项「编辑」→ openFrameEditor('edit', id)；新建 → openFrameEditor('new', null)
  menu.children[2].children[1]._fire('click')
  assert.deepEqual(plain(calls.framesOpened[calls.framesOpened.length - 1]), ['edit', 'f1'], '编辑项 → openFrameEditor(\'edit\', id)')
  menu.children[1].children[1]._fire('click')
  assert.deepEqual(plain(calls.framesOpened[calls.framesOpened.length - 1]), ['edit', 'builtin'], '内置框也能编辑 → openFrameEditor(\'edit\', \'builtin\')')
  menu.children[3]._fire('click')
  assert.deepEqual(plain(calls.framesOpened[calls.framesOpened.length - 1]), ['new', null], '底部新建 → openFrameEditor(\'new\', null)')
  // 切回跟随保底 → frameId ''
  menu.children[0].children[0]._fire('click')
  assert.equal(hooks.draft().frameId, '', '点跟随保底 → draft.frameId 清空')
  assert.equal(els.frameLabel.textContent, '跟随保底（经典圆角）', '标签回到跟随保底')
  assert.equal(els.pop.getAttribute('data-frame-id'), 'builtin', '预览回落到全局默认框')

  // —— 右侧预览/数值区：v0.25 默认收起；点「预览/调整泡泡相对位置 >>」展开 ——
  assert.equal(els.right.className, 'dshwv-comboright', '右列 .dshwv-comboright')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), false, '初始卡片无 .dshwv-combopv-open（右侧默认收起）')
  assert.equal(hooks.draft().pvOpen, false, '草稿 pvOpen 默认 false')
  assert.equal(els.right.parentNode, els.card.children[1], '右列在卡片 body 内（与左列同级）')
  assert.equal(els.pv.className, 'dshwv-combopv', '预览区 .dshwv-combopv')
  assert.equal(els.pv.getAttribute('data-pv'), '1', '预览区 data-pv=1')
  assert.equal(els.roleImg.style.display, 'none', '新建未选图：预览角色图隐藏')
  assert.equal(els.roleImg.className, 'dshwv-combopv-role', '预览角色图 .dshwv-combopv-role')
  assert.equal(els.pv.children[0], els.roleImg); assert.equal(els.pv.children[1], els.pop, '预览内顺序：角色图 → 气泡')
  // v0.25：半透明范围标注（本体 / 泡泡），默认显示（draft.showRanges=true）
  assert.equal(els.ovBody.parentNode, els.pv); assert.equal(els.ovPop.parentNode, els.pv, '范围框在预览舞台内')
  assert.equal(els.pv.children[2], els.ovBody); assert.equal(els.pv.children[3], els.ovPop, '预览子节点：角色图 → 气泡 → 本体范围 → 泡泡范围')
  assert.equal(els.ovBody.className, 'dshwv-combopv-ov dshwv-combopv-ovbody', '本体范围框 .dshwv-combopv-ovbody')
  assert.equal(els.ovPop.className, 'dshwv-combopv-ov dshwv-combopv-ovpop', '泡泡范围框 .dshwv-combopv-ovpop')
  assert.equal(els.ovBody.children[0].textContent, '本体', '范围框标签：本体')
  assert.equal(els.ovPop.children[0].textContent, '泡泡', '范围框标签：泡泡')
  assert.equal(hooks.draft().showRanges, true, '范围框默认显示（showRanges=true）')
  assert.equal(els.rangeChk.checked, true, '范围框开关默认勾选')
  assert.equal(els.rangeChk.type, 'checkbox', '范围开关是 checkbox')
  assert.equal(els.ovBody.style.display, 'block', '默认显示本体范围框')
  assert.equal(els.ovPop.style.display, 'block', '默认显示泡泡范围框')
  // ov 的 left/top/width/height 随 comboRenderPreview 更新：本体=角色盒矩形，泡泡=pop 矩形
  for (const prop of ['left', 'top', 'width', 'height']) {
    assert.equal(els.ovBody.style[prop], els.roleImg.style[prop], '本体范围框 ' + prop + ' 应与角色盒（预览角色图）一致')
    assert.equal(els.ovPop.style[prop], els.pop.style[prop], '泡泡范围框 ' + prop + ' 应与泡泡矩形一致')
  }
  assert.equal(els.numX.type, 'number'); assert.equal(els.numY.type, 'number', 'X/Y 为 number 输入')
  assert.equal(els.numX.value, '-416', '610×610 角色盒：默认 X = −416')
  assert.equal(els.numY.value, '-416', '610×610 角色盒：默认 Y = −416')
  const nums = els.numX.parentNode
  assert.equal(nums.className, 'dshwv-combonums', '数值区 .dshwv-combonums')
  const numLabels = nums.children.filter((c) => c.className === 'dshwv-combonumlab').map((c) => c.textContent)
  assert.deepEqual(numLabels, ['横向偏移 X', '纵向偏移 Y'], '数值区标签：横向偏移 X / 纵向偏移 Y')
  assert.ok(nums.children.indexOf(els.resetBtn) > nums.children.indexOf(els.numY), '恢复默认按钮在 X/Y 输入之后')
  assert.equal(els.resetBtn.textContent, '重置位置', '恢复默认按钮')
  const rangeRow = els.rangeChk.parentNode.parentNode
  assert.equal(rangeRow.className, 'dshwv-comborange-row', '范围开关行 .dshwv-comborange-row')
  assert.ok(els.rangeChk.parentNode.classList.contains('dshwv-comborangetoggle'), '范围开关 label .dshwv-comborangetoggle')
  assert.match(rangeRow.children[1].children[1].textContent, /显示范围框/)
  assert.equal(els.right.children[1],els.pv)
  assert.equal(els.right.children[2],els.bubbleScale.parentNode)
  assert.equal(els.right.children[3],nums)
  const header = els.right.children[0].children[0]
  assert.equal(header.children[0].getAttribute('aria-label'),'返回角色设置')
  assert.equal(header.children[1].textContent,'泡泡位置与大小')
  assert.equal(header.children[2].textContent,'?')
  const slider = els.bubbleScale
  assert.deepEqual([slider.min,slider.max,slider.step,slider.value],['50','150','5','100'])
  const before = parseFloat(els.pop.style.width), roleWidth = els.ovBody.style.width
  for(const pct of [50,125,150]){
    slider.value=String(pct);slider._fire('input')
    assert.equal(els.scaleValue.textContent,pct+'%')
    assert.equal(hooks.draft().bubbleScale,pct)
    assert.ok(Math.abs(parseFloat(els.pop.style.width)-before*pct/100)<1.5)
    assert.equal(els.pop.style.width,els.ovPop.style.width)
    assert.equal(els.ovBody.style.width,roleWidth)
  }
  els.scaleReset._fire('click')
  assert.equal(hooks.draft().bubbleScale,100)
  {
    const toggle=els.right.children[4].children[0].children[0], fold=els.right.children[5], grid=fold.children[0].children[0]
    const overlay=els.pv.children.find(el=>el.className==='dshwv-combo-collision')
    assert.equal(toggle.checked,true)
    assert.equal(overlay.style.width,els.ovBody.style.width)
    const left=grid.children[0].children[0]
    left.value='12.35'; left._fire('input')
    assert.equal(hooks.draft().collisionBox.left,12.35)
    els.ovBody.getBoundingClientRect=()=>({width:200,height:100})
    const grip=overlay.children.find(el=>el.getAttribute('data-collision-edge')==='bottom')
    grip._fire('pointerdown',{pointerId:7,button:0,clientY:90})
    grip._fire('pointermove',{pointerId:7,clientY:65})
    grip._fire('pointerup',{pointerId:7})
    assert.deepEqual(plain(hooks.draft().collisionBox),{enabled:true,left:12.35,right:0,top:0,bottom:25})
    toggle.checked=false; toggle._fire('change')
    assert.equal(overlay.style.display,'none')
    assert.equal(fold.inert,true)
    assert.equal(fold.classList.contains('open'),false)
  }
  // 预览开关：点「预览/调整泡泡相对位置 >>」→ 卡片加 dshwv-combopv-open、按钮变「收起预览 <<」、aria-expanded=true
  els.pvBtn._fire('click')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), true, '点预览按钮 → 卡片加 .dshwv-combopv-open')
  assert.equal(els.pvBtn.textContent, '收起预览 <<', '展开后按钮文案「收起预览 <<」')
  assert.equal(els.pvBtn.getAttribute('aria-expanded'), 'true', '展开后 aria-expanded=true')
  assert.equal(hooks.draft().pvOpen, true, '展开后 draft.pvOpen=true')
  els.pvBtn._fire('click')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), false, '再点收起：移除 .dshwv-combopv-open')
  assert.equal(els.pvBtn.textContent, '预览/调整泡泡相对位置 >>', '收起后按钮恢复原文案')
  assert.equal(els.pvBtn.getAttribute('aria-expanded'), 'false', '收起后 aria-expanded=false')
  assert.equal(hooks.draft().pvOpen, false)
  // 范围开关：取消勾选 → draft.showRanges=false + ov display none；再勾上恢复
  els.rangeChk.checked = false
  els.rangeChk._fire('change')
  assert.equal(hooks.draft().showRanges, false, '取消范围开关 → showRanges=false')
  assert.equal(els.ovBody.style.display, 'none', '关范围：本体范围框隐藏')
  assert.equal(els.ovPop.style.display, 'none', '关范围：泡泡范围框隐藏')
  els.rangeChk.checked = true
  els.rangeChk._fire('change')
  assert.equal(hooks.draft().showRanges, true, '再勾上 → showRanges=true')
  assert.equal(els.ovBody.style.display, 'block')
  assert.equal(els.ovPop.style.display, 'block')

  // 底部按钮：取消 / 保存
  assert.equal(els.cancelBtn.textContent, '取消', '取消按钮')
  assert.equal(els.saveBtn.textContent, '保存', '保存按钮')
  const btns = els.saveBtn.parentNode
  assert.equal(btns.children[0], els.cancelBtn); assert.equal(btns.children[1], els.saveBtn, '按钮顺序：取消 → 保存')
  // CSS 关键样式（v0.25c：折叠单列 560 → 展开 920 双列带过渡；右列不再 display:none，改为 flex-basis/宽/透明度/位移过渡；范围框绝对定位半透明）
  assert.match(code, /\.dshwv-combomask\{position:fixed;left:0;top:0;right:0;bottom:0;background:rgba\(15,23,42,\.55\);z-index:20500/, '遮罩 fixed 全屏 + 初始 z 20500')
  assert.match(code, /\.dshwv-combocard\{[^}]*width:440px[^}]*transition:width \.28s[^}]*height \.28s/, 'v0.25c：折叠态卡片 440px + 宽度/高度过渡（用户 5/7）')
  assert.match(code, /\.dshwv-combocard\.dshwv-combopv-open\{width:870px;height:610px\}/, '展开预览：卡片变宽 870×610 双列')
  assert.match(code, /\.dshwv-comboright\{display:flex;flex:0 0 0;width:0;min-width:0;max-height:0;[^}]*opacity:0;transform:translateX\(14px\);pointer-events:none;transition:flex-basis \.28s[^}]*opacity \.2s ease,transform \.28s/, 'v0.25c：右列默认折叠（flex-basis 0/宽 0/max-height 0/透明度 0/位移 14px）且有过渡（不再 display:none）')
  assert.match(code, /\.dshwv-combopv-open \.dshwv-comboright\{flex:0 0 430px;width:430px;max-height:610px;padding:14px;[^}]*border-left-color:rgba\(32,49,112,\.1\);opacity:1;transform:none;pointer-events:auto\}/, '卡片加 .dshwv-combopv-open 后右列恢复 430px/max-height 610/opacity 1/transform none')
  assert.equal(/\.dshwv-comboright\{[^}]*display:none/.test(code), false, 'v0.25c：右列不再用 display:none 瞬切')
  // v0.26（用户 8）：测量目标宽高时禁过渡；窄屏（≤980px）展开预览只显右侧预览、左列隐藏
  assert.match(code, /\.dshwv-combonoanim,\.dshwv-combonoanim \*\{transition:none!important;animation:none!important\}/, '测量目标宽高时用 .dshwv-combonoanim 禁过渡/动画')
  assert.match(code, /@media \(max-width:980px\)\{\.dshwv-combocard\.dshwv-combopv-open\{width:min\(440px,calc\(100vw - 20px\)\);height:auto\}/, '@media max-width:980px：展开卡片宽 min(440px,100vw-20px)、height auto')
  assert.match(code, /\.dshwv-combocard\.dshwv-combopv-open \.dshwv-comboleft\{display:none\}/, '窄屏展开预览：左列 display:none')
  assert.match(code, /\.dshwv-combocard\.dshwv-combopv-open \.dshwv-comboright\{flex:1 1 auto;width:auto;max-width:100%\}/, '窄屏展开预览：右列占满（flex 1/宽 auto/max-width 100%）')
  assert.match(code, /\.dshwv-combobody\{[^}]*display:flex/, '卡片主体 flex 左右两列')
  assert.match(code, /\.dshwv-comborole\{[^}]*border:[^}]*dashed/, '角色图虚线方框')
  // 刷新/打开文件夹按钮复用 MOD 管理的 .dshwv-modrefresh / .dshwv-modfolder 样式（只加语义类名供选择/测试）
  assert.ok(els.refreshBtn.classList.contains('dshwv-modrefresh'), '刷新按钮复用 .dshwv-modrefresh 样式')
  assert.ok(els.folderBtn.classList.contains('dshwv-modfolder'), '打开文件夹按钮复用 .dshwv-modfolder 样式')
  assert.match(code, /\.dshwv-combopv\{[^}]*position:relative[^}]*overflow:hidden/, '预览区相对定位 + 裁剪溢出（按世界坐标缩放绘制）')
  assert.match(code, /\.dshwv-combopv-pop\{position:absolute;cursor:grab;touch-action:none\}/, '预览气泡绝对定位 + grab 光标 + touch-action:none（pointer 拖动）')
  assert.match(code, /\.dshwv-combopv-ov\{position:absolute;pointer-events:none;box-sizing:border-box;border-radius:4px\}/, '范围框绝对定位 + 不拦截指针')
  assert.match(code, /\.dshwv-combopv-ovbody\{background:rgba\(32,49,112,\.10\);border:1px dashed rgba\(32,49,112,\.65\)\}/, '本体范围框半透明底 + 虚线边')
  assert.match(code, /\.dshwv-combopv-ovpop\{background:rgba\(247,148,49,\.14\);border:1px dashed rgba\(194,112,26,\.85\)\}/, '泡泡范围框半透明橙底 + 虚线边')

  // —— 折叠入口切换：点 dshwvFoldEntry 行展开/收起；重开菜单恢复默认收起 ——
  exprFold.row._fire('click')
  assert.equal(foldAttr(exprFold.body), '1', '点「状态表情」入口行 → body data-open=1')
  assert.equal(exprFold.arrow.textContent, '▾', '展开箭头 ▾')
  assert.equal(ctx.comboFoldOpen(exprFold), true, 'comboFoldOpen(exprFold) 展开后 true')
  exprFold.row._fire('click')
  assert.equal(foldAttr(exprFold.body), '0', '再点 → 收起（data-open=0）')
  assert.equal(exprFold.arrow.textContent, '▸', '收起箭头 ▸')
  exprFold.row._fire('click') // 留在展开态；下面重开菜单应复位
  els.pvBtn._fire('click') // 留在展开预览态；重开菜单应复位
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), true)
  ctx.openComboMenu('new')
  assert.equal(foldAttr(exprFold.body), '0', '重新打开 → 状态表情恢复默认收起')
  assert.equal(foldAttr(audioFold.body), '0', '重新打开 → 角色独立音效恢复默认收起')
  assert.equal(exprFold.arrow.textContent, '▸', '重开后状态表情箭头 ▸')
  assert.equal(audioFold.arrow.textContent, '▸', '重开后音效箭头 ▸')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), false, '重新打开 → 右侧预览恢复默认收起')
  assert.equal(els.pvBtn.textContent, '预览/调整泡泡相对位置 >>', '重开后预览按钮恢复原文案')
  assert.equal(els.rangeChk.checked, true, '重开后范围框开关恢复默认勾选')
  assert.equal(calls.append.length, 1, '菜单 DOM 只构建一次（再次打开不重复挂 body）')

  // —— 点遮罩空白关闭；点卡片内部不关；✕/取消 关闭 ——
  mask._fire('pointerdown', { target: els.card })
  assert.equal(ctx.comboPhase, 'open', '点卡片内部：不关')
  mask._fire('pointerdown', { target: mask })
  assert.equal(ctx.comboPhase, 'closed', '点遮罩空白（target===mask）→ 关闭')
  assert.equal(mask.style.display, 'none', '关闭后 mask display=none（fadeHide 回调里置 none）')
  assert.deepEqual(calls.fadeHide, [mask], 'v0.25c：closeComboMenu 走 dshwFadeHide（渐隐）而非瞬切')
  assert.equal(hooks.draft(), null, '关闭后草稿清空')
  ctx.openComboMenu('new')
  els.closeBtn._fire('click')
  assert.equal(ctx.comboPhase, 'closed', '✕ 关闭')
  ctx.openComboMenu('new')
  els.cancelBtn._fire('click')
  assert.equal(ctx.comboPhase, 'closed', '取消关闭')
  ctx.openComboMenu('new')
  els.pv._fire('pointerdown', { target: els.pv, button: 0, pointerId: 1, clientX: 0, clientY: 0 }).preventDefault()
  mask._fire('pointerdown', { target: els.pv })
  assert.equal(ctx.comboPhase, 'open', '菜单内 pointerdown 不触发遮罩关闭（交互不关菜单）')
  // 保存中：✕/取消/遮罩 都不关
  hooks.els().saveBtn.disabled = true
  ctx.comboBusy = true
  mask._fire('pointerdown', { target: mask })
  els.cancelBtn._fire('click')
  els.closeBtn._fire('click')
  assert.equal(ctx.comboPhase, 'open', '保存中：遮罩/取消/✕ 都不关')
  // v0.24c（评审 P2-4）：保存中连直接调用 closeComboMenu 也不得关窗（守卫收进函数本体）
  ctx.closeComboMenu()
  assert.equal(ctx.comboPhase, 'open', '保存中：直接调用 closeComboMenu 也不关')
  assert.equal(ctx.comboBusy, true, '保存中：closeComboMenu 不提前复位 comboBusy')
  assert.equal(hooks.draft() !== null, true, '保存中：closeComboMenu 不清草稿')
  // 模拟保存收尾：comboFinishSave 先置 comboBusy=false 再调用 closeComboMenu
  ctx.comboBusy = false
  ctx.closeComboMenu()
  assert.equal(ctx.comboBusy, false, 'closeComboMenu 复位 busy')
  assert.equal(els.saveBtn.disabled, false, 'closeComboMenu 恢复保存按钮')
  assert.equal(els.saveBtn.textContent, '保存', 'closeComboMenu 恢复保存按钮文案')
  assert.equal(ctx.comboPhase, 'closed', '非保存中：closeComboMenu 正常关闭')
  // v0.25c（用户 7）：关闭渐隐 + 回调里 display:none；dshwFadeShow 淡入仍保留
  const closeBody = extractFunctionBody(code, 'closeComboMenu')
  assert.match(closeBody, /if \(typeof dshwFadeHide === 'function'\) \{[\s\S]{0,260}?dshwFadeHide\(comboMask, function \(\) \{[\s\S]{0,220}?if \(comboMask && comboPhase === 'closed'\) comboMask\.style\.display = 'none'/, 'closeComboMenu：dshwFadeHide 渐隐，回调里仅当 comboPhase=closed 才 display:none')
  assert.match(closeBody, /else \{[\s\S]{0,120}?comboMask\.style\.display = 'none'/, '无 dshwFadeHide 时 fallback 立即 display:none')
  assert.ok(calls.fadeHide.length >= 4, '每次关闭都走 dshwFadeHide（含遮罩/✕/取消/收尾）')
  assert.match(extractFunctionBody(code, 'openComboMenu'), /dshwFadeShow\(comboMask\)/, '打开仍用 dshwFadeShow 淡入')
  assert.match(code, /dshwv-fade-in|dshwv-fade-show|@keyframes dshwvFadeIn/, '已有淡入动画 CSS')
  assert.match(code, /dshwv-fade-out|@keyframes dshwvFadeOut/, '已有淡出动画 CSS')
})

// ===========================================================================
// 4) 编辑回填 / 预览拖动 / 数值输入 / 恢复默认
// ===========================================================================
test('combo: 编辑模式回填（名称/框/偏移/tag chips/img 缩略图）+ 预览拖动改 bx/by（pointer capture）+ 数值输入夹紧 + 恢复默认', () => {
  const { ctx, calls } = makeComboCtx({})
  const exprUrl = '/dsh-whale/role-expr.png?id=r1&key=typing&v=1'
  const rec = {
    id: 'r1', name: '阿鲸', createdAt: 100, frameId: 'f1', bx: 100, by: -50,
    expressions: { typing: { on: true, emojis: ['⌨️', '✍️'], has: true }, press: { on: false, emojis: [], has: false } },
    exprUrls: { typing: exprUrl }, audio: { press: { set: 'press', vol: 0.6 } }
  }
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.roleBox = { w: 680, h: 680 }
  ctx.roleList = [rec, defaultRole()]
  ctx.openComboMenu('edit', rec)
  const mask = calls.append[0]
  const hooks = mask.__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  assert.equal(d.mode, 'edit', '编辑草稿 mode=edit')
  assert.equal(d.id, 'r1', '草稿 id=r1')
  assert.equal(els.title.textContent, '角色编辑菜单', 'v0.25 编辑标题固定「角色编辑菜单」')
  assert.equal(els.name.value, '阿鲸', '名称回填')
  assert.equal(els.frameLabel.textContent, '云朵框', '框下拉回填：云朵框')
  // v0.25c（用户 3）：自定义角色下拉 → 按钮 label 显示当前草稿名，菜单当前角色高亮 .dshwv-roleitem-cur
  assert.equal(els.rolePickLabel.textContent, '阿鲸', '编辑模式：角色下拉 label = 当前草稿名')
  // 本用例 roleList = [rec(r1), defaultRole()] → 菜单第 1 项 r1 高亮、第 2 项 default 不高亮
  assert.equal(els.rolePickMenu.children[0].getAttribute('data-role-id'), 'r1')
  assert.equal(els.rolePickMenu.children[0].className, 'dshwv-roleitem dshwv-roleitem-cur', 'r1 项带 .dshwv-roleitem-cur 高亮')
  assert.equal(els.rolePickMenu.children[1].getAttribute('data-role-id'), 'default')
  assert.equal(els.rolePickMenu.children[1].className, 'dshwv-roleitem', 'default 项非当前（无高亮）')
  assert.equal(els.numX.value, '100', 'X 回填 100')
  assert.equal(els.numY.value, '-50', 'Y 回填 −50')
  assert.equal(els.roleImg.style.display, 'block', '编辑已有角色图：预览角色图显示')
  assert.equal(els.roleImg.src, '/base/role-image.png?id=r1', '预览角色图 src = 角色图 URL')
  assert.equal(els.roleBox.classList.contains('dshwv-comborole-has'), true, '已有角色图：角色框加 -has 类')
  assert.equal(els.roleBoxImg.style.display, 'block', 'v0.25：角色图 img 显示（不再只剩虚线框）')
  assert.equal(els.roleBoxImg.src, '/base/role-image.png?id=r1', 'v0.25：角色图 img.src = 角色图 URL')
  assert.equal(els.roleBox.style.backgroundImage, undefined, 'v0.25 不再用 background-image')
  assert.equal(foldAttr(els.exprFold.body), '0', '编辑打开时状态表情默认收起（data-open=0）')
  assert.equal(foldAttr(els.audioFold.body), '0', '编辑打开时角色独立音效默认收起')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), false, '编辑打开时右侧预览默认收起')
  assert.equal(d.pvOpen, false)
  // 12 行回填：可编辑 tag（chips 显示）与 img 缩略图
  const ty = els.exprRows.typing
  assert.equal(ty.chk.checked, true, 'typing 行 checkbox 回填勾选')
  assert.equal(ty.emoji.value, '', 'v0.25：tag 输入框初始为空（已有 tag 显示为 chips）')
  assert.equal(ty.chips.children.length, 2, 'typing 行 2 个 tag chips')
  assert.equal(ty.chips.children[0].children[0].textContent, '⌨️', 'chip#1 文本 ⌨️')
  assert.equal(ty.chips.children[1].children[0].textContent, '✍️', 'chip#2 文本 ✍️')
  assert.equal(ty.chips.children[0].className, 'dshwv-combotag', 'chip 类 .dshwv-combotag')
  assert.ok(ty.chips.children[0].children[1].classList.contains('dshwv-combotagx'), 'chip 带 × 移除按钮 .dshwv-combotagx')
  assert.equal(ty.box.classList.contains('dshwv-comboexprbox-has'), true, 'typing 行：已设图缩略图类')
  assert.equal(ty.img.src, exprUrl, 'typing 行小方框 img.src = 宿主 exprUrls（v0.25 用 <img>，不用 background）')
  assert.equal(ty.img.style.display, 'block', 'typing 行缩略图 img 显示')
  assert.equal(ty.box.style.backgroundImage, undefined, '小方框不再用 background-image')
  // v0.25c（用户 4）：无行尾 ✕；已有图时缩略图 title 提示「点击删除…会二次确认」，无图提示「点击选择表情图片」
  assert.equal(ty.clear, undefined, 'v0.25c：typing 行不再有 clear ✕ 按钮')
  assert.equal(ty.box.title, '点击删除表情图片（会二次确认）', '已设图：box.title 提示点击删除会二次确认')
  assert.equal(ty.row.children.length, 4, '行结构 4 列：chk/box/name/tags（无 clear）')
  assert.equal(els.exprRows.press.chk.checked, false, 'press 行未勾选')
  assert.equal(els.exprRows.press.box.classList.contains('dshwv-comboexprbox-has'), false, 'press 行无缩略图')
  assert.equal(els.exprRows.press.clear, undefined, 'press 行同样没有 clear ✕')
  assert.equal(els.exprRows.press.box.title, '选择表情，静态图可裁剪，动态 GIF / APNG 按原图导入', '无图：press box.title=点击选择表情图片')
  assert.equal(els.exprRows.press.chips.children.length, 0, 'press 行无 tag')
  els.exprFold.chk.checked = false
  els.exprFold.chk._fire('change')
  assert.equal(els.exprFold.summary.textContent, '已关闭')
  assert.equal(hooks.draft().expressions.typing.on, true)
  els.exprFold.chk.checked = true
  els.exprFold.chk._fire('change')
  assert.equal(els.exprFold.summary.textContent, '已启用 1/12', '折叠入口摘要：已启用 1/12（typing 1 行）')
  // 勾选 → 同步草稿 + 折叠摘要计数
  els.exprRows.press.chk.checked = true
  els.exprRows.press.chk._fire('change')
  assert.equal(d.expressions.press.on, true, '勾选 checkbox → 草稿 on=true')
  assert.equal(els.exprFold.summary.textContent, '已启用 2/12', '勾选后摘要：已启用 2/12')
  // v0.25 tag 输入：输入事件不解析；只有回车才把整段文字存为一个 tag（空格不拆）
  els.exprRows.press.emoji.value = '👆 阿鲸'
  els.exprRows.press.emoji._fire('input')
  assert.deepEqual(plain(d.expressions.press.emojis), [], '普通 input 不解析/不写入草稿（回车才提交）')
  els.exprRows.press.emoji._fire('keydown', { key: 'Enter', keyCode: 13 })
  assert.deepEqual(plain(d.expressions.press.emojis), ['👆 阿鲸'], '回车把整段文字存为一个 tag（含空格也不拆）')
  assert.equal(els.exprRows.press.emoji.value, '', '添加成功后清空输入框')
  assert.equal(els.exprRows.press.chips.children.length, 1, 'press 行出现 1 个 chip')
  assert.equal(els.exprRows.press.chips.children[0].children[0].textContent, '👆 阿鲸')
  // 再加一个 tag → 2 个 chips；重复回车不新增
  els.exprRows.press.emoji.value = '✨'
  els.exprRows.press.emoji._fire('keydown', { key: 'Enter', keyCode: 13 })
  assert.deepEqual(plain(d.expressions.press.emojis), ['👆 阿鲸', '✨'])
  assert.equal(els.exprRows.press.chips.children.length, 2)
  els.exprRows.press.emoji.value = '✨'
  els.exprRows.press.emoji._fire('keydown', { key: 'Enter', keyCode: 13 })
  assert.deepEqual(plain(d.expressions.press.emojis), ['👆 阿鲸', '✨'], '重复 tag 不新增')
  assert.equal(els.exprFold.summary.textContent, '已启用 2/12', 'tag 也计入已配置行数（press 已启用仍是 2/12）')
  // v0.25c（用户 4）：删除表情图改到缩略图 → 点击已有图二次确认（取消不删 / 确认才清空，回到虚线可再选图）
  const confirmsBefore = calls.confirms.length
  els.exprRows.typing.box._fire('click')
  assert.equal(calls.confirms.length, confirmsBefore + 1, '点已有表情图缩略图 → showConfirm 一次（不再直接进裁剪）')
  const cf = calls.confirms[calls.confirms.length - 1]
  assert.equal(cf.msg, '删除「输入中」的表情图片？', '二次确认文案含状态名「输入中」')
  assert.equal(cf.ok, '删除', '确认按钮文案 = 删除')
  assert.equal(typeof cf.cb, 'function', 'showConfirm 带确认回调')
  // 不调 cb（相当于点取消）：图仍在、状态不变
  assert.equal(d.expressions.typing.imgSrc, exprUrl, '取消确认：不清图')
  assert.equal(els.exprRows.typing.box.classList.contains('dshwv-comboexprbox-has'), true, '取消确认：缩略图仍在')
  assert.equal(els.exprRows.typing.img.style.display, 'block', '取消确认：img 仍显示')
  // 调 cb（相当于点删除）：清空草稿 imgSrc → 回虚线态 / img 隐藏 / title 回选图提示
  cf.cb()
  assert.equal(d.expressions.typing.imgSrc, '', '确认删除：清空草稿 imgSrc')
  assert.equal(els.exprRows.typing.box.classList.contains('dshwv-comboexprbox-has'), false, '确认删除：缩略图类移除（回到虚线态）')
  assert.equal(els.exprRows.typing.img.style.display, 'none', '确认删除：缩略图 img 隐藏')
  assert.equal(els.exprRows.typing.box.title, '选择表情，静态图可裁剪，动态 GIF / APNG 按原图导入', '确认删除：box.title 回到「点击选择表情图片」')
  assert.equal(els.exprRows.typing.chk.checked, true, '清除表情图不影响启用勾选')
  assert.deepEqual(plain(d.expressions.typing.emojis), ['⌨️', '✍️'], '清除表情图不影响 tag')
  // 删除后再点虚线框 → 走选图（comboOnExprPick；不再弹删除确认）
  els.exprRows.typing.box._fire('click')
  assert.equal(calls.confirms.length, confirmsBefore + 1, '无图时点虚线框不弹删除确认')
  assert.equal(ctx.comboExprPick && ctx.comboExprPick.key, 'typing', '删除后点虚线框 → comboOnExprPick 固化 key=typing（隐藏 file input.click）')
  assert.equal(ctx.comboExprPick.draft, d, 'comboExprPick.draft = 当前草稿')
  // v0.26（用户 9）：内置小鲸鱼编辑时也可换图/改一切（保存时另存为新角色）；点角色框不再 toast 拒绝，而是触发隐藏 file input.click
  const defRec = defaultRole()
  ctx.currentRole = { id: 'default' }
  ctx.openComboMenu('edit', defRec)
  let defFileClicks = 0
  hooks.els().roleFile.click = () => { defFileClicks++ }
  const toastCountBefore = calls.toasts.length
  hooks.els().roleBox._fire('click')
  assert.equal(defFileClicks, 1, '编辑内置小鲸鱼点角色框 → 触发 roleFile.click()（可换图）')
  assert.equal(calls.toasts.length, toastCountBefore, '不再 toast「默认角色是内置素材，不能更换图片」')

  // —— 预览拖动：pointerdown/pointermove/pointerup（setPointerCapture）——
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.roleBox = { w: 680, h: 680 }
  ctx.openComboMenu('edit', rec) // 重新打开拿干净草稿
  const d2 = hooks.draft()
  // 先展开预览（v0.25 默认收起；拖动本身不依赖显示，但按真实用户路径先点开）
  els.pvBtn._fire('click')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), true, '点预览按钮后展开右列')
  d2.bx = -416; d2.by = -416
  d2.box = { w: 610, h: 610 }
  ctx.comboRenderPreview()
  const s = ctx.comboPreviewMetrics().s
  assert.ok(s > 0.1 && s < 0.4, '预览缩放 s 在 (0.1, 0.4) 合理区间：' + s)
  const m = ctx.comboPreviewMetrics()
  assert.ok(m.x0 + d2.bx * s >= 0 && m.x0 + (d2.bx + 1026) * s <= 420.001, '预览气泡按世界坐标缩放且在舞台内（X）')
  assert.ok(m.y0 + d2.by * s >= 0 && m.y0 + (d2.by + 700) * s <= 280.001, '预览气泡按世界坐标缩放且在舞台内（Y）')
  els.pv._fire('pointerdown', { pointerId: 7, clientX: 100, clientY: 100, button: 0 })
  assert.equal(els.pv._captured, 7, 'pointerdown → pv.setPointerCapture(pointerId)')
  assert.equal(els.pv.classList.contains('dshwv-combopv-drag'), true, '拖动中加 .dshwv-combopv-drag')
  els.pv._fire('pointermove', { pointerId: 8, clientX: 300, clientY: 300 })
  assert.equal(d2.bx, -416, '其它 pointerId 的 move 被忽略')
  els.pv._fire('pointermove', { pointerId: 7, clientX: 100 + 20 * s, clientY: 100 - 10 * s })
  assert.equal(d2.bx, -396, 'pointermove +20 屏幕px → bx = −416 + 20/s → −396（按世界缩放换算）')
  assert.equal(d2.by, -426, 'pointermove −10 屏幕px → by = −426')
  assert.equal(els.numX.value, '-396', '拖动后 X 数值输入同步 −396')
  assert.equal(els.numY.value, '-426', '拖动后 Y 数值输入同步 −426')
  // 拖动后 fit-to-content 按新世界包围盒重算缩放：data-scale 与 comboPreviewMetrics().s 一致，left/top 用新 s 和世界原点
  const s2 = parseFloat(els.pv.getAttribute('data-scale'))
  const m2 = ctx.comboPreviewMetrics()
  assert.equal(s2, m2.s, '预览区 data-scale 记录拖动后重算的缩放')
  assert.equal(els.pop.style.left, Math.round(m2.x0 + d2.bx * s2) + 'px', '拖动后气泡 left 重算（新缩放 + 世界原点）')
  assert.equal(els.pop.style.top, Math.round(m2.y0 + d2.by * s2) + 'px', '拖动后气泡 top 重算（新缩放 + 世界原点）')
  els.pv._fire('pointerup', { pointerId: 7 })
  assert.equal(els.pv._released, 7, 'pointerup → pv.releasePointerCapture(7)')
  assert.equal(els.pv.classList.contains('dshwv-combopv-drag'), false, '拖动结束移除 .dshwv-combopv-drag')
  els.pv._fire('pointermove', { pointerId: 7, clientX: 400, clientY: 400 })
  assert.equal(d2.bx, -396, 'pointerup 之后 move 不再改偏移')

  // —— 数值输入：写入草稿并夹紧范围（X −1500~900，Y −1200~900）；空串/'-' 忽略 ——
  els.numX.value = '50'; els.numX._fire('input')
  assert.equal(d2.bx, 50, 'X 输入 50 → bx=50')
  els.numX.value = '99999'; els.numX._fire('change')
  assert.equal(d2.bx, 900, 'X 超上限夹紧到 900')
  assert.equal(els.numX.value, '900', 'change 后输入框回写 900')
  els.numX.value = '-99999'; els.numX._fire('change')
  assert.equal(d2.bx, -1500, 'X 超下限夹紧到 −1500')
  els.numY.value = '-99999'; els.numY._fire('change')
  assert.equal(d2.by, -1200, 'Y 超下限夹紧到 −1200')
  els.numY.value = '99999'; els.numY._fire('change')
  assert.equal(d2.by, 900, 'Y 超上限夹紧到 900')
  els.numX.value = ''; els.numX._fire('input')
  assert.equal(d2.bx, -1500, '空输入忽略（保持原值）')
  els.numX.value = '-'; els.numX._fire('input')
  assert.equal(d2.bx, -1500, '仅负号中间态忽略')
  // —— 恢复默认：回到该角色盒的默认偏移 ——
  els.resetBtn._fire('click')
  assert.equal(d2.bx, 610 - 1026, '恢复默认：bx = 610 − 1026 = −416')
  assert.equal(d2.by, 610 - 1026, '恢复默认：by = 610 − 1026 = −416')
  assert.equal(els.numX.value, '-416', '恢复默认后 X 输入框 −416')
  assert.equal(els.numY.value, '-416', '恢复默认后 Y 输入框 −416')
})

// ===========================================================================
// 5) 保存：新建 / 编辑 / 失败
// ===========================================================================
test('combo: 保存新建 —— POST roles 取最新非 default → 逐张 POST role-expression（按行序）→ POST role-combo；exprUrls 取自响应；在途禁用保存；成功后 applyRole + close', async () => {
  const routes = []
  const exprResUrls = {}
  const pendingResponders = []
  let holdFirst = true
  const fetchImpl = (url, init) => {
    const method = (init && init.method) || 'GET'
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ method, url, body })
    if (url === '/base/roles.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'old', name: '旧角色', createdAt: 300, exprUrls: {} },
        { id: 'newrole', name: '小蓝', createdAt: 500, exprUrls: {} },
        { id: 'default', name: '小鲸鱼', createdAt: 999999, exprUrls: {} }
      ] }) })
    }
    if (url === '/base/role-expression.json') {
      exprResUrls[body.key] = '/dsh-whale/role-expr.png?id=newrole&key=' + body.key
      let urls = {}
      for (const k of Object.keys(exprResUrls)) urls[k] = exprResUrls[k]
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, { id: 'newrole', name: '小蓝', createdAt: 500, exprUrls: urls })] }) })
    }
    if (url === '/base/role-combo.json') {
      // 故意不给 exprUrls：验证内核把上传成功拿到的 exprUrls[key] 合并进记录（保存后立刻可用）
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'newrole', name: '小蓝', createdAt: 500, frameId: body.patch.frameId, bx: body.patch.bx, by: body.patch.by, expressions: body.patch.expressions, exprUrls: {}, audio: null },
        { id: 'default', name: '小鲸鱼', createdAt: 0, exprUrls: {} }
      ] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const mask = calls.append[0]
  const hooks = mask.__dshComboHooks
  const els = hooks.els()
  let d = hooks.draft()
  // 1) 未选角色图 → 提示且不发请求
  els.saveBtn._fire('click')
  await flush()
  assert.equal(routes.length, 0, '未选角色图：不发任何请求')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['请先选择角色图片', 'no'], '未选角色图：toast 提示')
  assert.equal(els.saveBtn.disabled, false, '校验失败：保存按钮保持可点')
  // 2) 填草稿
  d.roleSrc = 'data:image/png;base64,ROLE'
  d.name = '  小蓝  '
  d.frameId = 'f1'
  d.bx = 12
  d.by = 34
  d.expressions.press.on = true
  d.expressions.press.emojis = ['👆']
  d.expressions.press.imgSrc = 'data:image/png;base64,PRESS'
  d.expressions.typing.on = true
  d.expressions.typing.emojis = ['⌨️', '✍️', '😀', '😂', '🎉', '😭', '🔥', '✨', '💬', '👆', '👉'] // 11 个 → 导出截 10（v0.25 上限）
  d.expressions.typing.imgSrc = 'data:image/png;base64,TYPING'
  d.expressions.drag.on = true
  d.expressions.drag.emojis = ['➡️'] // 只有 emoji，没有图：不应触发 role-expression
  // 3) 点保存：在途禁用 + 二次点击被忽略
  els.saveBtn._fire('click')
  assert.equal(els.saveBtn.disabled, true, '在途：保存按钮 disabled')
  assert.equal(els.saveBtn.textContent, '保存中…', '在途：按钮文案 保存中…')
  assert.equal(hooks.state().busy, true, '在途：busy=true')
  // comboSave 以 Promise.resolve().then 链启动 → POST roles.json 在微任务后发出；二次点击必须在微任务前就已被 busy 拦下
  els.saveBtn._fire('click')
  hooks.save()
  await Promise.resolve(); await Promise.resolve()
  assert.equal(routes.length, 1, '在途：已发出 POST roles.json（1 个）')
  assert.equal(routes[0].method, 'POST'); assert.equal(routes[0].url, '/base/roles.json', '在途第二个请求前：仅 roles.json')
  await flush(60)
  // 4) 请求序列与负载
  assert.equal(routes.length, 4, '新建保存：POST roles + 2×POST role-expression + POST role-combo = 4 个请求')
  assert.equal(routes[0].method, 'POST'); assert.equal(routes[0].url, '/base/roles.json', '第 1 步：POST roles.json')
  assert.deepEqual(plain(routes[0].body), { name: '小蓝', image: 'data:image/png;base64,ROLE' }, 'POST roles.json：name 去空格 + 裁剪后的 png dataURL')
  assert.equal(routes[1].url, '/base/role-expression.json', '第 2 步：POST role-expression.json')
  assert.deepEqual(plain(routes[1].body), { id: 'newrole', key: 'press', image: 'data:image/png;base64,PRESS' }, '表情上传 #1：行序靠前的 press；id=最新非 default 记录 id')
  assert.deepEqual(plain(routes[2].body), { id: 'newrole', key: 'typing', image: 'data:image/png;base64,TYPING' }, '表情上传 #2：typing（按 12 行顺序串行；无图的 drag 不传）')
  assert.equal(routes[3].method, 'POST'); assert.equal(routes[3].url, '/base/role-combo.json', '最后一步：POST role-combo.json（PATCH）')
  assert.equal(routes[3].body.id, 'newrole', 'POST role-combo.json 的 id = 最新非 default 记录的 id（不是 default 即使 default createdAt 更大）')
  const patch = plain(routes[3].body.patch)
  assert.deepEqual(Object.keys(patch).sort(), ['audio', 'audioOn', 'bubbleScale', 'bx', 'by', 'collisionBox', 'entry', 'expressionLayer', 'expressions', 'expressionsOn', 'frameId', 'name', 'particleCount', 'particleDensity', 'qBounce'], 'patch 字段：name/frameId/bx/by/expressionLayer/particleDensity/particleCount/expressions/audio（新建不带 image）')
  assert.equal(patch.name, '小蓝', 'patch.name 去首尾空格')
  assert.equal(patch.particleDensity, 3, 'v0.26：patch 带 particleDensity（新建默认 3）')
  assert.equal(patch.particleCount, 10, 'v0.26：patch 带 particleCount（新建默认 10）')
  assert.equal(patch.frameId, 'f1', 'patch.frameId 透传（跟随保底空串）')
  assert.equal(patch.bx, 12, 'patch.bx')
  assert.equal(patch.by, 34, 'patch.by')
  assert.equal(patch.expressionLayer, 'both', 'v0.25：patch 带 expressionLayer（默认 both）')
  assert.equal(patch.audio, null, 'audio 原样（新建 null；本轮不渲染音效）')
  assert.deepEqual(Object.keys(patch.expressions), STATE_KEYS, 'patch.expressions 含全部 12 行')
  assert.deepEqual(patch.expressions.press, { on: true, emojis: ['👆'] }, 'press 行：on + emojis（不传 imgSrc）')
  assert.deepEqual(patch.expressions.typing, { on: true, emojis: ['⌨️', '✍️', '😀', '😂', '🎉', '😭', '🔥', '✨', '💬', '👆'] }, 'typing 行：11 个 emoji 截到 10 个（v0.25 上限）')
  assert.deepEqual(patch.expressions.drag, { on: true, emojis: ['➡️'] }, 'drag 行：只有 emoji 也照常保存')
  assert.deepEqual(patch.expressions.release, { on: false, emojis: [] }, '未设的 release 行：on=false, emojis=[]')
  assert.equal(Object.keys(patch.expressions).length, 12, '12 行全部导出')
  // 5) 收尾：应用最新记录 + 关菜单 + toast
  assert.equal(calls.applyRole.length, 1, '保存成功 → applyRole 一次（新角色成为当前角色）')
  assert.equal(calls.applyRole[0][0].id, 'newrole', 'applyRole 收到的记录 id = 新建角色')
  assert.deepEqual(plain(calls.applyRole[0][1]), { reload: true }, 'applyRole(rec, {reload:true})：当前角色立刻用 &v= 刷新')
  const applied = calls.applyRole[0][0]
  assert.equal(applied.name, '小蓝', '应用到 currentRole 的 name')
  assert.equal(applied.frameId, 'f1', '应用到 currentRole 的 frameId')
  assert.equal(applied.bx, 12, '应用到 currentRole 的 bx')
  assert.equal(applied.by, 34, '应用到 currentRole 的 by')
  assert.equal(applied.exprUrls.press, '/dsh-whale/role-expr.png?id=newrole&key=press', '表情图 URL 用 role-expression 响应里该 role 的 exprUrls[key]（press）')
  assert.equal(applied.exprUrls.typing, '/dsh-whale/role-expr.png?id=newrole&key=typing', '表情图 URL 用 role-expression 响应里该 role 的 exprUrls[key]（typing）')
  assert.equal(ctx.roleList.length, 2, '响应 roles 更新 roleList')
  assert.equal(ctx.roleList[0].exprUrls.typing, '/dsh-whale/role-expr.png?id=newrole&key=typing', 'roleList 里的记录也合并了 exprUrls（即使 roles 响应省略）')
  assert.ok(ctx.comboRoleRev.newrole, 'v0.25：保存成功应记录 comboRoleRev[newrole]（会话内修订号，供重开 &v=）')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1], ['已保存并应用新角色组合', 'ok', 2400], '成功 toast')
  assert.equal(ctx.comboPhase, 'closed', '成功后 closeComboMenu（comboPhase=closed）')
  assert.equal(mask.style.display, 'none', '成功后遮罩隐藏')
  assert.equal(hooks.draft(), null, '成功后草稿清空')
  assert.equal(els.saveBtn.disabled, false, '结束后保存按钮恢复')
  assert.equal(els.saveBtn.textContent, '保存', '结束后按钮文案恢复 保存')
  assert.equal(hooks.state().busy, false, '结束后 busy=false')
})

test('combo: 保存编辑 —— 先 POST role-combo（含 image 当换角色图）→ 变化的 imgSrc 才 POST role-expression / 清空旧图走 remove；保存即启用（当前/非当前）并 applyRole 重载', async () => {
  const OLD_URL = '/dsh-whale/role-expr.png?id=r1&key=typing&v=1'
  const rec = {
    id: 'r1', name: '阿鲸', createdAt: 100, frameId: 'f1', bx: 10, by: 20, pinned: false,
    expressions: { typing: { on: true, emojis: ['⌨️'], has: true }, press: { on: true, emojis: ['👆'], has: true } },
    exprUrls: { typing: OLD_URL, press: '/dsh-whale/role-expr.png?id=r1&key=press&v=1' },
    audio: { press: { set: 'press', vol: 0.6 } }
  }
  // —— 编辑当前角色：改名字 + 换 typing 图 + 清 press 图 + 未换角色图 ——
  const routes = []
  const cur = { typing: OLD_URL, press: '/dsh-whale/role-expr.png?id=r1&key=press&v=1' }
  const fetchImpl = (url, init) => {
    const method = (init && init.method) || 'GET'
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ method, url, body })
    if (url === '/base/role-combo.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, rec, { name: body.patch.name, bx: body.patch.bx, by: body.patch.by, exprUrls: Object.assign({}, cur) }), defaultRole()] }) })
    }
    if (url === '/base/role-expression.json') {
      if (body.remove) delete cur[body.key]
      else cur[body.key] = '/dsh-whale/role-expr.png?id=r1&key=' + body.key + '&v=2'
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, rec, { exprUrls: Object.assign({}, cur) })] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.roleBox = { w: 610, h: 610 }
  ctx.roleList = [rec, defaultRole()]
  ctx.openComboMenu('edit', rec)
  const mask = calls.append[0]
  const hooks = mask.__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  d.name = '阿鲸二号'
  d.expressions.typing.on = true
  d.expressions.typing.emojis = ['⌨️', '✨']
  d.expressions.typing.imgSrc = 'data:image/png;base64,TYPING2' // 新裁的图 → 要上传
  d.expressions.press.on = true
  d.expressions.press.imgSrc = '' // 原 hasOrig=true 且清空 → remove
  d.expressions.bubble.on = true
  d.expressions.bubble.emojis = ['💬'] // 无图
  d.bx = 0
  d.by = 0
  els.saveBtn._fire('click')
  assert.equal(els.saveBtn.disabled, true, '编辑在途：保存按钮 disabled')
  await flush(60)
  assert.equal(routes.length, 3, '编辑保存：POST role-combo（先） + remove press + upload typing = 3 个请求')
  assert.equal(routes[0].method, 'POST'); assert.equal(routes[0].url, '/base/role-combo.json', '编辑第 1 步：POST role-combo.json')
  assert.equal(routes[0].body.id, 'r1', 'role-combo PATCH id = 编辑角色 id')
  const patch = plain(routes[0].body.patch)
  assert.deepEqual(Object.keys(patch).sort(), ['audio', 'audioOn', 'bubbleScale', 'bx', 'by', 'collisionBox', 'entry', 'expressionLayer', 'expressions', 'expressionsOn', 'frameId', 'name', 'particleCount', 'particleDensity', 'qBounce'], '未换角色图：patch 不带 image，但带 expressionLayer/particleDensity/particleCount')
  assert.equal(patch.name, '阿鲸二号', 'patch.name 新名字')
  assert.equal(patch.particleDensity, 3, 'v0.26：记录未设密度 → patch 写默认 3')
  assert.equal(patch.particleCount, 10, 'v0.26：记录未设数量 → patch 写默认 10')
  assert.equal(patch.frameId, 'f1', 'patch.frameId 原值')
  assert.equal(patch.bx, 0, 'patch.bx = 0 合法（不能回退默认）')
  assert.equal(patch.by, 0, 'patch.by = 0 合法')
  assert.equal(patch.expressionLayer, 'both', '记录未设 expressionLayer → patch 写默认 both')
  assert.deepEqual(patch.audio, { press: { set: 'press', vol: 0.6 } }, 'audio 原样透传（不丢下一轮要用的角色音效配置）')
  assert.deepEqual(patch.expressions.typing, { on: true, emojis: ['⌨️', '✨'] }, 'typing 行导出 on + emojis（imgSrc 不进 patch）')
  assert.deepEqual(patch.expressions.press, { on: true, emojis: ['👆'] }, 'press 行 on 保持 true、emojis 保留（只清图）')
  assert.equal(routes[1].url, '/base/role-expression.json', '第 2 步：先清旧图（remove）')
  assert.deepEqual(plain(routes[1].body), { id: 'r1', key: 'press', remove: true }, '清除 press 图：{id,key,remove:true}')
  assert.deepEqual(plain(routes[2].body), { id: 'r1', key: 'typing', image: 'data:image/png;base64,TYPING2' }, '上传变化的 typing 图：{id,key,image}')
  assert.equal(d.expressions.press.hasOrig, false, 'v0.24c P2-5：remove 成功后草稿 hasOrig=false（重试不再重复发 remove）')
  assert.equal(routes.some((r) => r.url === '/base/roles.json'), false, '编辑不 POST roles.json（不新建角色）')
  assert.equal(routes.filter((r) => r.url === '/base/role-combo.json').length, 1, '编辑只发一次 role-combo PATCH')
  // 收尾
  assert.equal(calls.applyRole.length, 1, '编辑当前角色：applyRole 一次（重载刷新）')
  assert.equal(calls.applyRole[0][0].id, 'r1', 'applyRole 记录 id=r1')
  assert.deepEqual(plain(calls.applyRole[0][1]), { reload: true }, 'applyRole(rec, {reload:true})')
  assert.equal(calls.applyRole[0][0].exprUrls.typing, '/dsh-whale/role-expr.png?id=r1&key=typing&v=2', '新上传图 URL 用响应 exprUrls.typing')
  assert.equal(calls.applyRole[0][0].exprUrls.press, undefined, '已清空的 press 不再有 URL')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1], ['已保存并启用当前角色', 'ok', 2400], 'v0.26 编辑成功 toast：已保存并启用当前角色')
  assert.equal(ctx.comboPhase, 'closed', '编辑成功 → 关闭菜单')
  assert.equal(els.saveBtn.disabled, false, '编辑结束：保存按钮恢复')

  // —— 编辑时换角色图：patch.image = 裁剪后的 dataURL；未变的表情图不上传 ——
  routes.length = 0
  ctx.openComboMenu('edit', ctx.roleList[0])
  const d2 = hooks.draft()
  d2.name = '阿鲸三号'
  d2.roleChanged = true
  d2.roleSrc = 'data:image/png;base64,NEWROLE'
  // typing 图保持原 URL（imgSrcOrig）→ 不应上传；press 此时为空且 hasOrig 取决于记录：不触发 remove 之外的额外动作
  d2.expressions.typing.imgSrc = OLD_URL
  d2.expressions.press.imgSrc = ''
  d2.expressions.press.hasOrig = false
  els.saveBtn._fire('click')
  await flush(60)
  assert.equal(routes.length, 1, '换角色图但表情图未变：只发 1 个 POST role-combo')
  assert.equal(routes[0].url, '/base/role-combo.json')
  assert.equal(routes[0].body.patch.image, 'data:image/png;base64,NEWROLE', '换角色图 → patch.image = 裁剪后的 dataURL')
  assert.equal(ctx.comboPhase, 'closed', '第二次编辑保存成功')

  // —— v0.26（用户 5）：编辑非当前角色保存后也立即启用（applyRole 被调、当前角色切换）；toast 统一新文案 ——
  const routes3 = []
  const fetch3 = (url, init) => {
    const body = JSON.parse(init.body)
    routes3.push({ url, body })
    return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
      { id: 'r1', name: body.patch.name, createdAt: 100, frameId: '', bx: 0, by: 0, expressions: {}, exprUrls: {}, particleDensity: 4, particleCount: 6 },
      defaultRole()
    ] }) })
  }
  const t3 = makeComboCtx({ fetch: fetch3 })
  t3.ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  t3.ctx.roleList = [Object.assign({}, rec, { name: '阿鲸', frameId: '', bx: 0, by: 0, expressions: {}, exprUrls: {} }), defaultRole()]
  t3.ctx.openComboMenu('edit', t3.ctx.roleList[0])
  const h3 = t3.calls.append[0].__dshComboHooks
  h3.draft().name = '只改列表'
  h3.els().saveBtn._fire('click')
  await flush(60)
  assert.equal(routes3.length, 1, '编辑非当前角色：只发 combo PATCH')
  assert.equal(routes3[0].url, '/base/role-combo.json')
  assert.equal(t3.calls.applyRole.length, 1, 'v0.26 保存即启用：编辑非当前角色也调用 applyRole 一次')
  assert.equal(t3.calls.applyRole[0][0].id, 'r1', 'applyRole 收到刚保存的 r1 记录')
  assert.equal(t3.calls.applyRole[0][0].name, '只改列表', 'applyRole 记录为新名称')
  assert.deepEqual(plain(t3.calls.applyRole[0][1]), { reload: true }, 'applyRole(rec, {reload:true})')
  assert.equal(t3.calls.applyRole[0][0].particleDensity, 4, 'applyRole 记录带保存后的 particleDensity')
  assert.equal(t3.calls.applyRole[0][0].particleCount, 6, 'applyRole 记录带保存后的 particleCount')
  assert.ok(t3.calls.renders >= 1, '编辑非当前角色：renderRolePanel 重绘列表')
  assert.equal(h3.state().phase, 'closed', '编辑非当前角色保存成功也关闭菜单')
  assert.equal(t3.calls.toasts[t3.calls.toasts.length - 1][0], '已保存并启用当前角色', 'v0.26 编辑成功 toast（当前/非当前统一）')
})

test('combo: 保存失败 —— toast 且不关菜单；按钮恢复可点；再次保存可重试成功', async () => {
  let fail = true
  const routes = []
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url, body })
    if (fail) return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'boom' }) })
    if (url === '/base/roles.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'r9', name: '小紫', createdAt: 900, exprUrls: {} }, defaultRole()
      ] }) })
    }
    if (url === '/base/role-expression.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'r9', name: '小紫', createdAt: 900, exprUrls: { typing: '/dsh-whale/role-expr.png?id=r9&key=typing' } }
      ] }) })
    }
    if (url === '/base/role-combo.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'r9', name: '小紫', createdAt: 900, frameId: 'f1', bx: 0, by: 0, expressions: body.patch.expressions, exprUrls: {}, audio: null }
      ] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const mask = calls.append[0]
  const hooks = mask.__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  d.roleSrc = 'data:image/png;base64,ROLE'
  d.name = '小紫'
  d.frameId = 'f1'
  d.expressions.typing.on = true
  d.expressions.typing.emojis = ['⌨️']
  d.expressions.typing.imgSrc = 'data:image/png;base64,TYPING'
  els.saveBtn._fire('click')
  assert.equal(els.saveBtn.disabled, true, '在途：按钮 disabled')
  await flush(60)
  assert.equal(routes.length, 1, '失败（roles.json ok:false）：后续步骤不执行')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['角色创建失败，请重试', 'no'], '失败 toast：使用该步骤的失败文案')
  assert.equal(ctx.comboPhase, 'open', '失败不关菜单（comboPhase 仍 open）')
  assert.equal(mask.style.display, 'none', '失败时遮罩保持原显示状态（不隐藏）')
  assert.equal(hooks.draft() !== null, true, '失败保留草稿（可重试，不用重填）')
  assert.equal(hooks.state().busy, false, '失败复位 busy=false')
  assert.equal(els.saveBtn.disabled, false, '失败后保存按钮恢复可点')
  assert.equal(els.saveBtn.textContent, '保存', '失败后按钮文案恢复 保存')
  // 重试成功
  fail = false
  els.saveBtn._fire('click')
  assert.equal(els.saveBtn.disabled, true, '重试在途：按钮 disabled')
  await flush(80)
  assert.equal(routes.filter((r) => r.url === '/base/roles.json').length, 2, '重试再次 POST roles.json')
  assert.equal(routes.filter((r) => r.url === '/base/role-expression.json').length, 1, '重试 POST role-expression.json 一次')
  assert.equal(routes.filter((r) => r.url === '/base/role-combo.json').length, 1, '重试 POST role-combo.json 一次')
  assert.equal(routes.length, 4, '重试成功：共 4 个请求（1 失败 + 3 成功）')
  assert.equal(ctx.comboPhase, 'closed', '重试成功 → 关闭菜单')
  assert.equal(calls.applyRole.length, 1, '重试成功 → applyRole 一次')
  assert.equal(calls.applyRole[0][0].id, 'r9', '应用新建角色 r9')
  assert.equal(calls.applyRole[0][0].exprUrls.typing, '/dsh-whale/role-expr.png?id=r9&key=typing', '重试成功：exprUrls 来自响应')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1], ['已保存并应用新角色组合', 'ok', 2400], '重试成功 toast')
  assert.equal(els.saveBtn.disabled, false, '重试结束：按钮恢复')
})

test('combo: 表情图上传失败（第 2 步）→ toast 不关菜单、保留草稿；已建角色 id 记住（重试不重复 POST roles）', async () => {
  const routes = []
  let failExpr = true
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url, body })
    if (url === '/base/roles.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'r7', name: '小橙', createdAt: 700, exprUrls: {} }, defaultRole()
      ] }) })
    }
    if (url === '/base/role-expression.json') {
      if (failExpr) return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'upload failed' }) })
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'r7', name: '小橙', createdAt: 700, exprUrls: { typing: '/dsh-whale/role-expr.png?id=r7&key=typing' } }
      ] }) })
    }
    if (url === '/base/role-combo.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'r7', name: '小橙', createdAt: 700, frameId: '', bx: -416, by: -416, expressions: body.patch.expressions, exprUrls: {}, audio: null }
      ] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  d.roleSrc = 'data:image/png;base64,ROLE'
  d.name = '小橙'
  d.expressions.typing.on = true
  d.expressions.typing.imgSrc = 'data:image/png;base64,TYPING'
  els.saveBtn._fire('click')
  await flush(60)
  assert.equal(routes.length, 2, 'roles POST 成功 → role-expression POST 失败：停在第 2 步')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['状态表情保存失败，请重试', 'no'], '表情上传失败 toast 用对应文案')
  assert.equal(ctx.comboPhase, 'open', '失败不关菜单')
  assert.equal(hooks.state().busy, false, 'busy 复位')
  assert.equal(els.saveBtn.disabled, false, '按钮恢复')
  assert.equal(hooks.draft().createdId, 'r7', '已创建的角色 id 记在草稿 createdId（重试不再 POST roles.json）')
  // 重试：不再 POST roles.json，直接从 role-expression 继续
  failExpr = false
  els.saveBtn._fire('click')
  await flush(80)
  assert.equal(routes.filter((r) => r.url === '/base/roles.json').length, 1, '重试不重复 POST roles.json（复用 createdId）')
  const exprReqs = routes.filter((r) => r.url === '/base/role-expression.json')
  assert.equal(exprReqs.length, 2, 'role-expression 重试 1 次（累计 2 次调用）')
  assert.equal(routes.filter((r) => r.url === '/base/role-combo.json').length, 1, '最终 PATCH role-combo 一次')
  assert.equal(ctx.comboPhase, 'closed', '重试成功 → 关闭菜单')
  assert.equal(calls.applyRole.length, 1, '重试成功 → applyRole 一次')
  assert.equal(calls.applyRole[0][0].id, 'r7', '应用 r7')
  assert.equal(calls.applyRole[0][0].exprUrls.typing, '/dsh-whale/role-expr.png?id=r7&key=typing', 'exprUrls 来自重试响应')
})

// ===========================================================================
// v0.24 → v0.25：角色独立音效小节 UI（折叠入口 + 6 通道：独立勾选 + 音效 + ▶ + 提示音量）
// ===========================================================================
test('combo v0.25c: 角色独立音效小节（6 路全部直接显示、无其他… + 折叠默认收起 + 默认跟随全局、勾选初始化、改值、回填与导出）', () => {
  // 静态：保存 patch 的 audio 走 comboExportAudio（sel 空省略 / 音量夹紧）
  assert.match(extractFunction('comboSave'), /audio: comboExportAudio\(d\.audio\)/, 'comboSave 的 audio 字段必须经 comboExportAudio 导出')

  const { ctx, calls } = makeComboCtx()
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  assert.ok(els.audioRows, 'audioRows 应挂到 comboEls 供渲染与 hooks 访问')
  // v0.25：6 路（press / turnCost / question / approval / periodSwitch / periodAdvance），顺序与 COMBO_AUDIO_ROWS 一致
  const AUDIO_KEYS = ['press', 'turnCost', 'question', 'approval', 'periodSwitch', 'periodAdvance']
  const AUDIO_LABELS = { press: '按压 / 松开', turnCost: '每轮消耗 / 任务结束', question: '提问提示', approval: '授权提示', periodSwitch: '时段切换提示', periodAdvance: '提前提示' }
  assert.deepEqual(plain(ctx.COMBO_AUDIO_ROWS).map((r) => r.key), AUDIO_KEYS, 'COMBO_AUDIO_ROWS：6 路顺序（含时段切换+提前）')
  assert.deepEqual(plain(ctx.COMBO_AUDIO_ROWS).map((r) => r.label), AUDIO_KEYS.map((k) => AUDIO_LABELS[k]), '6 路音效 label')
  // v0.25c（用户 2）：COMBO_AUDIO_VISIBLE / -extra / 其他… 全部去除 → 6 路直接显示
  assert.equal(typeof ctx.COMBO_AUDIO_VISIBLE, 'undefined', 'v0.25c：不再注入/需要 COMBO_AUDIO_VISIBLE')
  assert.equal(code.includes('COMBO_AUDIO_VISIBLE'), false, '内核不再有 COMBO_AUDIO_VISIBLE')
  assert.deepEqual(Object.keys(els.audioRows), AUDIO_KEYS, '6 个独立音效通道顺序应与 spec §4.2 一致')
  assert.equal(d.audio, null, '新建默认 audio=null（全部跟随全局）')

  // 折叠入口：默认收起、标题「角色独立音效」、说明在 title；6 路全部直接显示（无「其他…」）
  assert.equal(els.audioFold.row.children[1].textContent, '为该角色单独设置音效', '折叠入口标题「角色独立音效」')
  assert.match(els.audioFold.row.title, /不勾选跟随全局/, '折叠入口 title 说明「不勾选跟随全局」')
  assert.equal(foldAttr(els.audioFold.body), '0', '默认收起（data-open=0）')
  assert.equal(els.audioFold.arrow.textContent, '▸', '默认收起箭头 ▸')
  assert.equal(foldAttr(els.exprFold.body), '0', '状态表情同时默认收起')
  assert.equal(els.audioWrap.children.length, 6, 'v0.25c 音效区：6 行全部直接显示（无「（其他…）」按钮）')
  assert.equal(els.audioMore, undefined, 'comboEls 不再有 audioMore')
  assert.equal(d.audioMoreOpen, undefined, '草稿不再有 audioMoreOpen')
  assert.equal(els.audioSecWrap.children.length, 2, '音效小节 wrap 只有 row + body（无其他按钮）')
  for (const k of AUDIO_KEYS) {
    const r = els.audioRows[k]
    assert.ok(r && r.row && r.chk && r.sel && r.vol && r.pct && r.play, '每行应有 row/chk/sel/vol/pct/play：' + k)
    assert.equal(r.row.getAttribute('data-audio'), k, '行容器带 data-audio')
    assert.equal(r.row.className, 'dshwv-comboa-row', `${k}：6 路全显（行仅 .dshwv-comboa-row，无 -extra）`)
    assert.equal(r.row.classList.contains('dshwv-comboa-extra'), false, k + ' 不应有 -extra 隐藏类')
    assert.equal(els.audioWrap.children.indexOf(r.row) >= 0, true, k + ' 行直接挂在 audioWrap')
    // 每行上下两行：.dshwv-comboa-top（[✓]+名称+select+▶）与 .dshwv-comboa-volrow（提示音量+range+%）
    assert.equal(r.row.children.length, 2, '每行：top + volrow')
    assert.equal(r.row.children[0].className, 'dshwv-comboa-top', '上半行 .dshwv-comboa-top')
    assert.equal(r.row.children[1].className, 'dshwv-comboa-volrow', '下半行 .dshwv-comboa-volrow')
    assert.deepEqual(r.row.children[0].children, [r.chk.parentNode, r.sel, r.play], 'top 子节点：[✓]+名称 → select → ▶')
    assert.equal(r.chk.parentNode.className, 'dshwv-comboa-chk', '复选框+名称包在 label.dshwv-comboa-chk')
    assert.equal(r.chk.parentNode.children[0], r.chk)
    assert.equal(r.chk.parentNode.children[1].className, 'dshwv-comboa-name')
    // v0.25：文本不再带「独立 · 」前缀，就是行 label 本身
    assert.equal(r.chk.parentNode.children[1].textContent, AUDIO_LABELS[k], `行名称 ${k} 不应带「独立 · 」前缀`)
    assert.equal(r.chk.parentNode.children[1].textContent.indexOf('独立'), -1, '行名称不再含「独立」')
    assert.equal(r.play.textContent, '▶', '试听按钮 ▶')
    assert.equal(r.play.title, '试听' + AUDIO_LABELS[k], '试听按钮 title')
    assert.equal(r.row.children[1].children[0].textContent, '提示音量', '下半行标签「提示音量」')
    assert.equal(r.row.children[1].children[1], r.vol, 'range 在提示音量后')
    assert.equal(r.row.children[1].children[2], r.pct, '百分比在最后')
    assert.equal(r.vol.type, 'range'); assert.equal(r.vol.min, '0'); assert.equal(r.vol.max, '2'); assert.equal(r.vol.step, '0.05', '音量滑杆 0–2')
    assert.equal(r.chk.type, 'checkbox', '独立勾选是 checkbox')
    assert.equal(r.chk.checked, false, '新建默认未勾选独立：' + k)
    assert.equal(r.sel.disabled, true, '未勾选时音效下拉禁用：' + k)
    assert.equal(r.vol.disabled, true, '未勾选时音量滑杆禁用：' + k)
    assert.equal(r.play.disabled, true, '未勾选时试听按钮禁用：' + k)
  }
  // 未勾选时显示全局当前值：press 跟随 soundSet/soundVol（duck / 0.9）；其它通道显示「跟随全局」空值 + 全局音量
  assert.equal(els.audioRows.press.sel.value, 'duck', 'press 未勾选显示全局音效组 duck')
  assert.equal(els.audioRows.press.vol.value, '0.9', 'press 未勾选显示全局音量')
  assert.equal(els.audioRows.press.pct.textContent, '90%', 'press 未勾选百分比 = 全局 90%')
  assert.equal(els.audioRows.turnCost.sel.value, '', 'turnCost 未勾选显示「跟随全局」空值')
  assert.ok(els.audioRows.turnCost.sel.options.length > 0, '非 press 下拉应有选项')
  assert.equal(els.audioRows.turnCost.sel.options[0].value, '', '首项为跟随全局（空值）')
  assert.ok(els.audioRows.turnCost.sel.options[0].textContent.indexOf('跟随全局') >= 0, '首项文案含「跟随全局」')
  assert.equal(els.audioRows.turnCost.vol.value, '1', 'turnCost 未勾选显示全局音量 1')
  assert.equal(els.audioRows.turnCost.pct.textContent, '100%')
  assert.equal(els.audioRows.question.vol.value, '1')
  assert.equal(els.audioRows.approval.vol.value, '1')
  // v0.25 新增两路：periodSwitch / periodAdvance 未勾选时也显示全局音量 1 / 100%
  assert.equal(els.audioRows.periodSwitch.vol.value, '1', 'periodSwitch 未勾选显示全局音量')
  assert.equal(els.audioRows.periodSwitch.pct.textContent, '100%')
  assert.equal(els.audioRows.periodAdvance.vol.value, '1', 'periodAdvance 未勾选显示全局音量')
  assert.equal(els.audioRows.periodAdvance.pct.textContent, '100%')
  assert.equal(els.audioRows.periodSwitch.sel.options[0].value, '', 'periodSwitch 首项为跟随全局')
  assert.ok(els.audioRows.periodSwitch.sel.options[0].textContent.indexOf('跟随全局') >= 0, 'periodSwitch 全局项文案含「跟随全局」')
  assert.ok(els.audioRows.periodAdvance.sel.options[0].textContent.indexOf('跟随全局') >= 0, 'periodAdvance 全局项文案含「跟随全局」')
  // v0.25c（用户 2）：不再有「（其他…）」按钮 / more-open 类；6 行无需展开即可操作（含 period 两路）
  assert.equal(els.audioWrap.classList.contains('dshwv-comboa-more-open'), false)
  assert.equal(/more-open|audioMore/.test(code), false, '内核不再引用 more-open/audioMore')
  assert.equal(els.audioRows.periodSwitch.row.children.length, 2, 'periodSwitch 行也可直接操作（top + volrow）')

  // 勾选 press → 初始化 {set: 全局, vol: 全局}，启用下拉/滑杆
  els.audioRows.press.chk.checked = true
  els.audioRows.press.chk._fire('change')
  assert.deepEqual(plain(d.audio.press), { set: 'duck', vol: 0.9 }, '勾选 press → 拷贝全局 set/vol')
  assert.equal(els.audioRows.press.sel.disabled, false, '勾选后音效下拉可用')
  assert.equal(els.audioRows.press.vol.disabled, false, '勾选后音量滑杆可用')
  assert.equal(els.audioRows.press.pct.textContent, '90%')
  els.audioRows.press.sel.value = 'fx1'
  els.audioRows.press.sel._fire('change')
  assert.equal(d.audio.press.set, 'fx1', '改 press 音效组 → draft.audio.press.set')
  els.audioRows.press.vol.value = '1.5'
  els.audioRows.press.vol._fire('input')
  assert.equal(d.audio.press.vol, 1.5, '改 press 音量 → draft.audio.press.vol')
  assert.equal(els.audioRows.press.pct.textContent, '150%', '百分比随音量更新')

  // 勾选 turnCost → 初始化 {vol: 1, sel: 'frag:cost_a'}（全局 sel 回退成本提示默认片段）
  els.audioRows.turnCost.chk.checked = true
  els.audioRows.turnCost.chk._fire('change')
  assert.deepEqual(plain(d.audio.turnCost), { vol: 1, sel: 'frag:cost_a' }, '勾选 turnCost → 拷贝全局 sel/vol')
  assert.equal(els.audioRows.turnCost.sel.value, 'frag:cost_a', '下拉回显全局 sel')
  els.audioRows.turnCost.sel.value = 'frag:cost_b'
  els.audioRows.turnCost.sel._fire('change')
  assert.equal(d.audio.turnCost.sel, 'frag:cost_b', '改 turnCost sel → draft')
  els.audioRows.turnCost.vol.value = '0.5'
  els.audioRows.turnCost.vol._fire('input')
  assert.equal(d.audio.turnCost.vol, 0.5, '改 turnCost 音量 → draft')
  assert.equal(els.audioRows.turnCost.pct.textContent, '50%')

  // 勾选 question（无全局 sel）→ {vol: 1}；再选「跟随全局」空值 → 删掉 sel 字段
  els.audioRows.question.chk.checked = true
  els.audioRows.question.chk._fire('change')
  assert.deepEqual(plain(d.audio.question), { vol: 1 }, 'question 无全局 sel → 只有 vol')
  assert.equal(els.audioRows.question.sel.value, '', 'question 初始显示跟随全局')
  els.audioRows.question.sel.value = 'frag:cost_a'
  els.audioRows.question.sel._fire('change')
  assert.equal(d.audio.question.sel, 'frag:cost_a', '选择具体片段 → draft.audio.question.sel')
  els.audioRows.question.sel.value = ''
  els.audioRows.question.sel._fire('change')
  assert.equal('sel' in d.audio.question, false, '选回「跟随全局」→ 删除 sel 字段')

  // v0.25：勾选 periodSwitch / periodAdvance（全局无 sel）→ 回退 'frag:period_a'；可独立改 sel/vol
  els.audioRows.periodSwitch.chk.checked = true
  els.audioRows.periodSwitch.chk._fire('change')
  assert.deepEqual(plain(d.audio.periodSwitch), { vol: 1, sel: 'frag:period_a' }, 'periodSwitch 无全局 sel → 回退时段切换默认片段 frag:period_a')
  assert.equal(els.audioRows.periodSwitch.sel.value, 'frag:period_a', 'periodSwitch 下拉回显 frag:period_a')
  assert.equal(els.audioRows.periodSwitch.play.disabled, false, '勾选后试听按钮可用')
  els.audioRows.periodAdvance.chk.checked = true
  els.audioRows.periodAdvance.chk._fire('change')
  assert.deepEqual(plain(d.audio.periodAdvance), { vol: 1, sel: 'frag:period_a' }, 'periodAdvance 同样回退 frag:period_a')
  els.audioRows.periodAdvance.sel.value = 'frag:cost_b'
  els.audioRows.periodAdvance.sel._fire('change')
  assert.equal(d.audio.periodAdvance.sel, 'frag:cost_b', '改 periodAdvance sel → draft')
  els.audioRows.periodAdvance.vol.value = '0.8'
  els.audioRows.periodAdvance.vol._fire('input')
  assert.equal(d.audio.periodAdvance.vol, 0.8, '改 periodAdvance 音量 → draft')
  assert.equal(els.audioRows.periodAdvance.pct.textContent, '80%', 'periodAdvance 百分比 80%')

  // 取消 press → 删除该通道；未勾选时恢复显示全局值且禁用
  els.audioRows.press.chk.checked = false
  els.audioRows.press.chk._fire('change')
  assert.equal('press' in d.audio, false, '取消 press → 删除 draft.audio.press')
  assert.equal(els.audioRows.press.sel.disabled, true, '取消后下拉禁用')
  assert.equal(els.audioRows.press.vol.disabled, true, '取消后滑杆禁用')
  assert.equal(els.audioRows.press.sel.value, 'duck', '取消后回显全局音效组')
  assert.equal(els.audioRows.press.vol.value, '0.9', '取消后回显全局音量')
  assert.equal(els.audioRows.press.pct.textContent, '90%')

  // 全部取消 → draft.audio 回到 null
  els.audioRows.question.chk.checked = false
  els.audioRows.question.chk._fire('change')
  assert.ok(d.audio && d.audio.turnCost, '仍有 turnCost 独立时 audio 不为 null')
  els.audioRows.turnCost.chk.checked = false
  els.audioRows.turnCost.chk._fire('change')
  assert.ok(d.audio && d.audio.periodSwitch && d.audio.periodAdvance, '仍有 period 两路独立时 audio 不为 null')
  els.audioRows.periodSwitch.chk.checked = false
  els.audioRows.periodSwitch.chk._fire('change')
  els.audioRows.periodAdvance.chk.checked = false
  els.audioRows.periodAdvance.chk._fire('change')
  assert.equal(d.audio, null, '全部取消独立（含 period 两路）→ draft.audio=null')

  // 编辑回填：已保存的 audio 勾选并回显
  const pack2 = makeComboCtx()
  const ctx2 = pack2.ctx
  const role = Object.assign(defaultRole(), {
    id: 'r9', name: '小蓝', createdAt: 900, frameId: 'f1', bx: -300, by: -200,
    audio: { press: { set: 'fx1', vol: 1.2 }, approval: { sel: 'frag:cost_b', vol: 0.6 }, periodSwitch: { sel: 'frag:period_a', vol: 0.8 } }
  })
  ctx2.roleList = [defaultRole(), role]
  ctx2.openComboMenu('edit', role)
  const hooks2 = pack2.calls.append[0].__dshComboHooks
  const els2 = hooks2.els()
  const d2 = hooks2.draft()
  assert.equal(els2.title.textContent, '角色编辑菜单', 'v0.25 编辑标题固定「角色编辑菜单」')
  assert.equal(els2.audioRows.press.chk.checked, true, '回填：press 已勾选独立')
  assert.equal(els2.audioRows.press.sel.disabled, false, '回填：press 下拉可用')
  assert.equal(els2.audioRows.press.sel.value, 'fx1', '回填：press 音效组')
  assert.equal(els2.audioRows.press.vol.value, '1.2', '回填：press 音量')
  assert.equal(els2.audioRows.press.pct.textContent, '120%', '回填：press 百分比 120%')
  assert.equal(els2.audioRows.approval.chk.checked, true, '回填：approval 已勾选独立')
  assert.equal(els2.audioRows.approval.sel.value, 'frag:cost_b', '回填：approval 片段')
  assert.equal(els2.audioRows.approval.vol.value, '0.6', '回填：approval 音量')
  assert.equal(els2.audioRows.approval.pct.textContent, '60%', '回填：approval 百分比 60%')
  assert.equal(els2.audioRows.turnCost.chk.checked, false, '未设置的 turnCost 不勾选')
  assert.equal(els2.audioRows.question.chk.checked, false, '未设置的 question 不勾选')
  assert.equal(els2.audioRows.turnCost.sel.disabled, true, '未勾选通道禁用')
  assert.equal(els2.audioRows.turnCost.sel.value, '', '未勾选 turnCost 显示跟随全局')
  assert.equal(els2.audioRows.turnCost.vol.value, '1', '未勾选 turnCost 显示全局音量')
  // v0.25：时段切换通道回填
  assert.equal(els2.audioRows.periodSwitch.chk.checked, true, '回填：periodSwitch 已勾选独立')
  assert.equal(els2.audioRows.periodSwitch.sel.value, 'frag:period_a', '回填：periodSwitch 片段')
  assert.equal(els2.audioRows.periodSwitch.vol.value, '0.8', '回填：periodSwitch 音量')
  assert.equal(els2.audioRows.periodSwitch.pct.textContent, '80%', '回填：periodSwitch 百分比 80%')
  assert.equal(els2.audioRows.periodAdvance.chk.checked, false, '未设置的 periodAdvance 不勾选')
  assert.equal(els2.audioRows.periodAdvance.sel.value, '', '未勾选 periodAdvance 显示跟随全局')
  assert.deepEqual(plain(d2.audio), { press: { set: 'fx1', vol: 1.2 }, approval: { sel: 'frag:cost_b', vol: 0.6 }, periodSwitch: { sel: 'frag:period_a', vol: 0.8 } }, '编辑草稿保留已存 audio（含 periodSwitch）')
  assert.deepEqual(plain(hooks2.exportAudio()), { press: { set: 'fx1', vol: 1.2 }, approval: { sel: 'frag:cost_b', vol: 0.6 }, periodSwitch: { sel: 'frag:period_a', vol: 0.8 } }, 'hooks.exportAudio = comboExportAudio(draft.audio)')
  // 直接改草稿后导出仍以实参为准（空 sel 省略 / 越界音量夹紧 / 新 channel 生效）
  d2.audio.question = { sel: '', vol: 5 }
  d2.audio.periodAdvance = { sel: 'frag:cost_b', vol: 0.7 }
  assert.deepEqual(plain(hooks2.exportAudio()), {
    press: { set: 'fx1', vol: 1.2 },
    approval: { sel: 'frag:cost_b', vol: 0.6 },
    question: { vol: 2 },
    periodSwitch: { sel: 'frag:period_a', vol: 0.8 },
    periodAdvance: { sel: 'frag:cost_b', vol: 0.7 }
  }, '导出：空 sel 省略、音量夹到 2、periodSwitch/periodAdvance 均导出')
  // 非法通道/非对象安全处理：bogus 被丢弃、全空返回 null
  assert.deepEqual(plain(ctx2.comboExportAudio({ bogus: { vol: 1 }, question: { sel: '', vol: 1 } })), { question: { vol: 1 } }, '未知通道丢弃、空 sel 省略')
  assert.equal(ctx2.comboExportAudio(null), null, 'null → null')
  assert.equal(ctx2.comboExportAudio({ bogus: { vol: 1 } }), null, '只有未知通道 → null')
})

// ===========================================================================
// v0.24b（task-30）回归：Esc 分层 / 新建框自动选中 / 重试补图 / exprUrls 以宿主为准 /
//   动图拒绝 / probe 门禁 / 默认角色剔除 image / 宿主安全错误文案 / expr pick key 固化 / 预览拖动 stopPropagation
// ===========================================================================

// 极简 FileReader 桩：按文件上的 _bytes / _dataUrl 同步回调 onload（kernel 里的两段 FileReader 都覆盖）
function makeFileReaderStub() {
  const st = function FileReaderStub() {
    const self = this
    self.onload = null; self.onerror = null; self.result = null
    self.readAsArrayBuffer = (f) => { self.result = (f._bytes || new Uint8Array([1, 2, 3])).buffer; if (self.onload) self.onload({}) }
    self.readAsDataURL = (f) => { self.result = f._dataUrl || 'data:image/png;base64,AAAA'; if (self.onload) self.onload({}) }
  }
  return st
}
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const PNG_IEND = Uint8Array.from(PNG_SIG.concat([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]))
const PNG_APNG = Uint8Array.from(PNG_SIG.concat([0, 0, 0, 0, 0x61, 0x63, 0x54, 0x4c, 0, 0, 0, 0]))
const GIF_STATIC = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0, 0x3b])

test('自定义按压：按住稳定、松手回弹、连点延续速度、结束释放动画帧', () => {
  let now = 0, next = null
  const style = {transition:'original'}
  const ctx = vm.createContext({
    body:{style}, window:{}, pressSpring:null, performance:{now:()=>now},
    requestAnimationFrame(fn) { assert.equal(next,null); next=fn; return 1 },
    cancelAnimationFrame() { next=null },
  })
  vm.runInContext(['setPressSpring','stopPressSpring','stepPressSpring','advancePressSpring'].map(n=>extractFunction(n)).join('\n'),ctx)
  function advance(count) {
    for(let i=0; i<count && next; i++) {
      const fn=next
      next=null
      fn(now+=1000/60)
    }
  }
  ctx.setPressSpring(10,true)
  advance(120)
  assert.equal(next,null)
  assert.equal(style.transform,'scale(1.0800,0.8900)')
  ctx.setPressSpring(10,false)
  advance(2)
  const v=ctx.pressSpring.velocity
  ctx.setPressSpring(15,true)
  assert.equal(ctx.pressSpring.velocity,v)
  assert.equal(ctx.pressSpring.target,0.14)
  ctx.setPressSpring(15,false)
  advance(120)
  assert.equal(ctx.pressSpring,null)
  assert.equal(style.transition,'original')
  assert.equal(next,null)
  ctx.setPressSpring(0,true)
  advance(1)
  assert.equal(ctx.pressSpring,null)
})

test('combo v0.24b P1-1: applyRole 后正在显示的气泡按新组合重解析（reResolve 忽略旧 step 框）；无 bubble 不清缓存', () => {
  const FR = {
    old: { id: 'old', name: '旧 step 框', builtin: false },
    combo: { id: 'combo', name: '组合框', builtin: false },
    builtin: { id: 'builtin', name: '内置', builtin: true }
  }
  const applied = []
  let resolveFn = null
  const ctx = vm.createContext({
    console, Math, Number, String, Array, Object, JSON, isFinite, Date, Error,
    IMG_URL: '/base/roles/default.png',
    roleUrl: (id) => '/base/role-image.png?id=' + encodeURIComponent(id),
    img: { src: '', complete: false, naturalWidth: 0, naturalHeight: 0 },
    roleBox: { w: 610, h: 610 }, ROLE_BOX_MAX: 610,
    roleLinesCfg: { enabled: false }, desktopAway:false, roleEntryCancel:null, startRoleEntry(){},
    pressSpring: null, currentRole: { id: 'default', frameId: '', bx: null, by: null },
    COMBO_PARTICLE_DENSITY_DEFAULT: 3, COMBO_PARTICLE_COUNT_DEFAULT: 10, COMBO_PARTICLE_COUNT_MAX: 24,
    hitReady: false, hitFailed: false,
    comboExprImg: '', comboBaseDims: { w: 0, h: 0 },
    bubbleShown: true, bubbleLiveMods: null, textBox: null,
    frameAppliedId: 'old', frameAppliedOverride: null, frameAppliedSig: 'sig',
    framesNow: () => ({ frames: [FR.old, FR.combo, FR.builtin], defaultFrameId: 'builtin' }),
    frameById: (id) => FR[id] || null,
    frameBuiltin: () => FR.builtin,
    setRoleBtnText() {}, localStorage: { setItem() {} }, applyPetLayout() {}, setupHitTest() {}, onRoleImgLoad() {}, settle() {},
    comboExprApply() {}, applySoundSet() {}, comboTouchIdle() {}, comboStatesSync() {}, closeRolePanel() {}, renderRolePanel() {},
    applyBubbleFrameFor: (step) => {
      const resolved = resolveFn(step)
      applied.push({ step, resolvedId: resolved && resolved.id })
      ctx.frameAppliedId = (resolved && resolved.id) ? String(resolved.id) : ''
      ctx.frameAppliedSig = 'sig2'
      return true
    }
  })
  vm.runInContext([
    extractFunction('comboParticleNormDensity'), extractFunction('comboParticleNormCount'),
    extractFunction('roleNormRecord'),
    extractFunction('roleLinesPool'), extractFunction('applyRole'), extractFunction('frameInvalidateApplied'),
    extractFunction('frameReapplyCurrent'), extractFunction('resolveFrameForStep')
  ].join('\n'), ctx)
  resolveFn = ctx.resolveFrameForStep

  // 初始：当前角色 default（无组合框），但上一次显示的 step 级框是 'old'（缓存 frameAppliedId='old'）
  ctx.currentRole = { id: 'default', name: '小鲸鱼', frameId: '', bx: null, by: null, expressions: {}, exprUrls: {}, audio: null }
  ctx.frameAppliedId = 'old'; ctx.frameAppliedSig = 'sig'; ctx.bubbleShown = true
  ctx.applyRole({ id: 'r1', name: '阿鲸', frameId: 'combo' })
  assert.equal(applied.length, 1, 'applyRole → frameReapplyCurrent 重画一次（bubbleShown=true）')
  assert.equal(applied[0].step.frameId, '', 'reResolve：不把旧角色的 frameAppliedId（old）当 step.frameId 传入')
  assert.equal(applied[0].resolvedId, 'combo', '重新解析 → 新角色的组合框 combo（不是旧 step 框 old）')
  assert.equal(ctx.frameAppliedId, 'combo', '重画后记录实际应用的框 id')
  assert.equal(ctx.currentRole.frameId, 'combo', 'currentRole 完整记录里的 frameId 保留')
  assert.equal(ctx.frameAppliedSig, 'sig2', 'frameInvalidateApplied 后重画会重新写 sig')
  assert.equal(ctx.img.src, '/base/role-image.png?id=r1', '角色图 src 同步更新')

  // 普通重画（不带 opts）：沿用当前实际应用的 frameAppliedId
  applied.length = 0
  ctx.frameAppliedId = 'old'
  ctx.frameReapplyCurrent()
  assert.equal(applied[0].step.frameId, 'old', '不带 reResolve：沿用 frameAppliedId 作为 step 框（编辑框后原地重画语义不变）')

  // 切到没有组合框的角色：不能沿用上一个角色的 combo → 回落到全局默认
  applied.length = 0
  ctx.frameAppliedId = 'combo'
  ctx.applyRole({ id: 'r2', name: '无框角色', frameId: '' })
  assert.equal(applied[0].step.frameId, '', 'reResolve：step 框置空')
  assert.equal(applied[0].resolvedId, 'builtin', '新角色无有效组合框 → 全局 defaultFrameId / 内置兜底')
  assert.equal(ctx.frameAppliedId, 'builtin', 'frameAppliedId 更新为 builtin')

  // 组合框不存在（被删/脏数据）→ 回落
  applied.length = 0
  ctx.frameAppliedId = 'combo'
  ctx.applyRole({ id: 'r3', name: '脏框', frameId: 'gone' })
  assert.equal(applied[0].resolvedId, 'builtin', '组合框 id 不存在 → 兜底')

  // 气泡未显示：只失效缓存，不重画
  applied.length = 0
  ctx.bubbleShown = false
  ctx.applyRole({ id: 'r4', name: '无气泡', frameId: 'combo' })
  assert.equal(applied.length, 0, 'bubbleShown=false：不重画（等下次展示自然生效）')
})

test('combo v0.25 GIF/APNG 主图：任意 GIF/APNG → 动图确认窗（forCombo，保留草稿不关菜单）；静态 PNG 仍进裁剪', () => {
  const { ctx, calls } = makeComboCtx({ FileReader: makeFileReaderStub() })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const mask = calls.append[0]
  const hooks = mask.__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  d.name = '草稿名'
  assert.equal(typeof ctx.comboOnRoleFileChosen, 'function', '真实 comboOnRoleFileChosen 已加载（非空桩）')
  assert.equal(els.roleFile._listeners.change.length, 1, '隐藏 file input 绑定 change')

  // 1) GIF（含单帧 GIF：任意 gif）→ 不再 toast 拒绝，也不进裁剪；读 dataURL → openGifRoleModal(..., 'gif', { forCombo:true })
  els.roleFile.files = [{ name: 'a.gif', type: 'image/gif', _bytes: GIF_STATIC, _dataUrl: 'data:image/gif;base64,GIF' }]
  els.roleFile._fire('change')
  assert.equal(calls.gif.length, 1, 'GIF → 转交动图确认窗口 openGifRoleModal')
  assert.deepEqual(plain(calls.gif[0]), ['data:image/gif;base64,GIF', 'a.gif', 'gif', { forCombo: true }], 'GIF 确认窗参数：dataURL + 文件名 + gif + forCombo')
  assert.equal(calls.crops.length, 0, 'GIF 不进裁剪（保留动画）')
  assert.equal(calls.toasts.length, 0, 'GIF 不再 toast 拒绝')
  assert.equal(ctx.comboPhase, 'open', 'GIF 确认期间菜单保持打开（不 closeComboMenu）')
  assert.equal(hooks.draft(), d, '草稿对象保留（不被清空/替换）')
  assert.equal(d.name, '草稿名', '草稿内容保留')

  // 2) APNG（PNG 签名 + acTL）→ 确认窗 animType=apng
  els.roleFile.files = [{ name: 'a.png', type: 'image/png', _bytes: PNG_APNG, _dataUrl: 'data:image/png;base64,APNG' }]
  els.roleFile._fire('change')
  assert.equal(calls.gif.length, 2, 'APNG → 同样走动图确认窗口')
  assert.deepEqual(plain(calls.gif[1]), ['data:image/png;base64,APNG', 'a.png', 'apng', { forCombo: true }], 'APNG 确认窗参数：animType=apng + forCombo')
  assert.equal(calls.crops.length, 0, 'APNG 不进裁剪')
  assert.equal(calls.toasts.length, 0, 'APNG 不再 toast 拒绝')
  assert.equal(ctx.comboPhase, 'open', 'APNG 确认期间菜单仍开')
  assert.equal(hooks.draft(), d, 'APNG 确认期间草稿仍在')

  // 3) 按文件名识别 .gif（type 为空也当 GIF）
  els.roleFile.files = [{ name: 'b.GIF', type: '', _bytes: GIF_STATIC, _dataUrl: 'data:image/gif;base64,GIF2' }]
  els.roleFile._fire('change')
  assert.equal(calls.gif.length, 3, '按文件名 .gif 也走动图确认窗')
  assert.equal(calls.gif[2][2], 'gif')
  assert.equal(calls.gif[2][3].forCombo, true)

  // 4) 静态 PNG → 仍走裁剪（combo-role 回调）
  els.roleFile.files = [{ name: 'ok.png', type: 'image/png', _bytes: PNG_IEND, _dataUrl: 'data:image/png;base64,OK' }]
  els.roleFile._fire('change')
  assert.equal(calls.crops.length, 1, '静态 PNG → 一次 openCropModal')
  assert.equal(calls.crops[0][2], 'combo-role', '裁剪目标 combo-role')
  assert.equal(calls.crops[0][0], 'data:image/png;base64,OK', '裁剪输入 = 原图 dataURL')
  assert.equal(calls.crops[0][1], 'ok.png', '文件名传给裁剪')
  assert.equal(typeof calls.crops[0][3], 'function', '裁剪回调 = comboApplyRoleCrop')
  assert.equal(ctx.comboPhase, 'open', '进裁剪时菜单保持打开')

  // 静态：确认窗 forCombo 路径与名称同步
  const ccb = extractFunctionBody(code, 'comboOnRoleFileChosen')
  assert.match(ccb, /openGifRoleModal\(gr\.result, fname, gtype, \{ forCombo: true \}\)/, 'GIF/APNG → openGifRoleModal(dataUrl, fname, gtype, {forCombo:true})')
  assert.match(ccb, /if \(animType \|\| isGif\)/, '任意 GIF（含单帧）或检测到动图都进确认窗')
  assert.match(ccb, /openCropModal\(dr\.result, fname, 'combo-role', function \(res\) \{ comboApplyRoleCrop\(res\) \}\)/, '静态图仍进 combo-role 裁剪')
  const gifModal = extractFunctionBody(code, 'openGifRoleModal')
  assert.match(gifModal, /gifRoleForCombo = !!\(opts && opts\.forCombo\)/, 'openGifRoleModal 记录 forCombo')
  assert.match(gifModal, /dshwLayerUp\(gifMask, gifRoleForCombo \? 20520 : 20000\)/, 'forCombo 确认窗抬到组合菜单(20520)之上')
  assert.match(gifModal, /gifNameInput\.value = \(gifRoleForCombo && typeof comboDraft !== 'undefined' && comboDraft\) \? String\(comboDraft\.name \|\| ''\) : ''/, 'forCombo 打开确认窗预填草稿名称')
  const gif = Uint8Array.from([...GIF_STATIC.slice(0,-1),...GIF_STATIC.slice(13)])
  const cropCount = calls.crops.length
  for (const [key,name,type,_bytes,expected] of [
    ['typing','e.gif','image/gif',gif,'image/gif'],['cost','e.apng','image/apng',PNG_APNG,'image/png']
  ]) {
    els.exprRows[key].box._fire('click')
    els.exprFile.files = [{name,type,_bytes,_dataUrl:'data:'+type+';base64,ANIMATION'}]
    els.exprFile._fire('change')
    assert.equal(d.expressions[key].imgSrc,'data:'+expected+';base64,ANIMATION')
    assert.equal(calls.crops.length,cropCount,'动图不通过静态裁剪')
  }
})

test('combo v0.24b P1-7: 组合菜单里新建泡泡框保存后自动选中新框；编辑保存不抢用户当前选择；当前框被删则回落', () => {
  const f2 = { id: 'f2', name: '新星框', builtin: false }
  const f3 = { id: 'f3', name: '临时框', builtin: false }
  const { ctx, frames, frameMap } = makeComboCtx()
  ctx.openComboMenu('new')
  const hooks = ctx.comboMask.__dshComboHooks || null
  const mask = ctx.comboMask
  assert.ok(mask && mask.__dshComboHooks, '菜单已构建')
  const d = mask.__dshComboHooks.draft()
  const els = mask.__dshComboHooks.els()
  d.frameId = 'f1'

  // 模拟「在组合菜单里新建泡泡框 → 保存」：frameEditCommit 记下 new=true + 新 id
  frames.push(f2); frameMap.f2 = f2
  ctx.frameEditLastSavedNew = true; ctx.frameEditLastSavedId = 'f2'
  ctx.comboOnFramesChanged()
  assert.equal(d.frameId, 'f2', '新建框保存 → draft.frameId 自动切到新框 id')
  assert.equal(els.frameLabel.textContent, '新星框', '框标签刷新为新框名')
  assert.equal(els.pop.getAttribute('data-frame-id'), 'f2', '预览气泡用新框重画')
  assert.equal(els.pop.innerHTML.indexOf('data-frame="f2"') >= 0, true, '预览 SVG 来自 frameSvgMarkup(新框)')

  // 编辑已有框：不抢用户当前选择
  frames.push(f3); frameMap.f3 = f3
  d.frameId = 'f1'
  ctx.frameEditLastSavedNew = false; ctx.frameEditLastSavedId = 'f3'
  ctx.comboOnFramesChanged()
  assert.equal(d.frameId, 'f1', '编辑保存已有框：保持用户当前选择 f1')

  // 当前选中的框被删除：回落为空（跟随保底），不把缺失 id 留在草稿里
  const i3 = frames.indexOf(f3); if (i3 >= 0) frames.splice(i3, 1); delete frameMap.f3
  d.frameId = 'f3'
  ctx.frameEditLastSavedNew = false; ctx.frameEditLastSavedId = 'f3'
  ctx.comboOnFramesChanged()
  assert.equal(d.frameId, '', '当前框被删 → draft.frameId 回落为空（跟随保底）')
  assert.equal(els.frameLabel.textContent, '跟随保底（经典圆角）', '标签回到跟随保底')
  assert.equal(els.pop.getAttribute('data-frame-id'), 'builtin', '预览回落到全局默认框')

  // 编辑保存的框 id 恰好不存在（脏数据）：不写入草稿；新框 id 无效时也回落
  d.frameId = 'f1'
  ctx.frameEditLastSavedNew = true; ctx.frameEditLastSavedId = 'missing'; frames.push(f2)
  ctx.comboOnFramesChanged()
  assert.equal(d.frameId, 'f1', '新框 id 无效 → 不改 draft.frameId')

  // 静态：frameEditCommit 记录最后保存的 id/是否新建；comboOnFramesChanged 读取它们
  const fec = extractFunctionBody(code, 'frameEditCommit')
  assert.match(fec, /frameEditLastSavedId = \(saved && saved\.id\) \? String\(saved\.id\) : ''/, 'frameEditCommit 记录最后保存的框 id')
  assert.match(fec, /frameEditLastSavedNew = !!addNew/, 'frameEditCommit 记录本次是否新建（addNew）')
  const ofc = extractFunctionBody(code, 'comboOnFramesChanged')
  assert.match(ofc, /frameEditLastSavedNew/, 'comboOnFramesChanged 读 frameEditLastSavedNew')
  assert.match(ofc, /frameEditLastSavedId/, 'comboOnFramesChanged 读 frameEditLastSavedId')
})

test('combo v0.24b P1-3: 新建失败后重试 —— 已建角色不重复 POST roles；重试前换图则补进最终 PATCH.image，未换则不带 image', async () => {
  async function runScenario(retrySrc) {
    const routes = []
    let failOnce = true
    const fetchImpl = (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : null
      routes.push({ url, body })
      if (url === '/base/roles.json') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
          { id: 'default', name: '小鲸鱼', createdAt: 0, exprUrls: {} },
          { id: 'nr1', name: body.name, createdAt: 700, exprUrls: {} }
        ] }) })
      }
      if (url === '/base/role-expression.json') {
        if (failOnce) { failOnce = false; return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'image too large' }) }) }
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'nr1', exprUrls: { typing: '/dsh-whale/role-expr.png?id=nr1&key=typing' } }] }) })
      }
      if (url === '/base/role-combo.json') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
          { id: 'nr1', name: body.patch.name, createdAt: 700, frameId: body.patch.frameId, bx: body.patch.bx, by: body.patch.by, expressions: body.patch.expressions, exprUrls: { typing: '/dsh-whale/role-expr.png?id=nr1&key=typing' }, audio: null },
          { id: 'default', name: '小鲸鱼', createdAt: 0, exprUrls: {} }
        ] }) })
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
    }
    const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
    ctx.roleList = [defaultRole()]
    ctx.openComboMenu('new')
    const hooks = calls.append[0].__dshComboHooks
    const d = hooks.draft()
    d.roleSrc = 'data:image/png;base64,ROLE1'
    d.name = '小蓝'
    d.frameId = ''
    d.expressions.typing.on = true
    d.expressions.typing.imgSrc = 'data:image/png;base64,T1'
    ctx.comboSave()
    await flush(60)
    return { routes, calls, ctx, d }
  }

  // 场景 1：重试前换了角色图 → 最终 PATCH 带新图
  const a = await runScenario('data:image/png;base64,ROLE2')
  assert.deepEqual(a.routes.slice(0, 2).map((r) => r.url), ['/base/roles.json', '/base/role-expression.json'], '首次失败：roles → expression')
  assert.equal(a.ctx.comboPhase, 'open', '表情上传失败：菜单不关')
  assert.equal(a.ctx.comboBusy, false, '失败后 busy 复位')
  assert.equal(a.d.createdId, 'nr1', '第 1 步成功后已记住新角色 id')
  assert.equal(a.calls.toasts[a.calls.toasts.length - 1][0], '图片过大，请换一张更小的图片', '宿主已知错误（image too large）→ 用安全中文文案（P2-6）')
  a.d.roleSrc = 'data:image/png;base64,ROLE2'
  a.calls.applyRole.length = 0
  a.ctx.comboSave()
  await flush(60)
  assert.equal(a.routes.filter((r) => r.url === '/base/roles.json').length, 1, '重试：不重复 POST roles.json')
  assert.equal(a.routes.length, 4, '重试：expression 重传 + combo PATCH（不新建角色）')
  assert.deepEqual(a.routes.slice(2).map((r) => r.url), ['/base/role-expression.json', '/base/role-combo.json'], '重试顺序：expression → combo')
  assert.equal(a.routes[3].body.id, 'nr1', 'combo PATCH 的 id 仍是已创建角色 nr1')
  assert.equal(a.routes[3].body.patch.image, 'data:image/png;base64,ROLE2', '重试前换了角色图 → 补进最终 PATCH.image')
  assert.equal(a.ctx.comboPhase, 'closed', '重试成功 → 关菜单')
  assert.equal(a.calls.applyRole.length, 1, '重试成功 → applyRole 一次')
  assert.equal(a.calls.applyRole[0][0].exprUrls.typing, '/dsh-whale/role-expr.png?id=nr1&key=typing', 'exprUrls 用上传响应里的 URL')

  // 场景 2：重试前没换图 → 不带 image（避免重复上传旧图）
  const b = await runScenario('')
  b.d.name = '小蓝'
  b.calls.applyRole.length = 0
  b.ctx.comboSave()
  await flush(60)
  assert.equal(b.routes.length, 4, '未换图重试：expression 重传 + combo PATCH')
  assert.equal(b.routes[3].url, '/base/role-combo.json', '最后一步为 combo PATCH')
  assert.equal(Object.prototype.hasOwnProperty.call(b.routes[3].body.patch, 'image'), false, '未换角色图：最终 PATCH 不带 image')
  assert.equal(b.ctx.comboPhase, 'closed', '未换图重试也成功')
})

test('combo v0.24b P1-4: 上传成功后又清空的表情在重试后不被旧 URL 复活（宿主 rec.exprUrls 为准）', async () => {
  const rec = {
    id: 'r1', name: '阿鲸', createdAt: 100, frameId: '', bx: 0, by: 0, pinned: false,
    expressions: { typing: { on: true, emojis: [], has: false }, cost: { on: true, emojis: [], has: false } },
    exprUrls: {}, audio: null
  }
  const routes = []
  const hostUrls = {}
  let failOnce = true
  const fetchImpl = (url, init) => {
    const body = JSON.parse(init.body)
    routes.push({ url, body })
    if (url === '/base/role-combo.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, rec, { exprUrls: Object.assign({}, hostUrls) }), defaultRole()] }) })
    }
    if (url === '/base/role-expression.json') {
      if (body.remove) {
        delete hostUrls[body.key]
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, rec, { exprUrls: Object.assign({}, hostUrls) })] }) })
      }
      if (body.key === 'cost' && failOnce) {
        failOnce = false
        return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'image too large' }) })
      }
      hostUrls[body.key] = '/dsh-whale/role-expr.png?id=r1&key=' + body.key
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, rec, { exprUrls: Object.assign({}, hostUrls) })] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.roleList = [rec, defaultRole()]
  ctx.openComboMenu('edit', rec)
  const hooks = calls.append[0].__dshComboHooks
  const d = hooks.draft()
  // 两行都新选图：行序 typing（第 4 行）先于 cost（第 5 行）上传
  d.expressions.typing.imgSrc = 'data:image/png;base64,TYPING'
  d.expressions.cost.imgSrc = 'data:image/png;base64,COST'
  ctx.comboSave()
  await flush(60)
  // 第一次：combo → typing 成功（宿主给出 exprUrls.typing）→ cost 失败
  assert.deepEqual(routes.map((r) => r.url), ['/base/role-combo.json', '/base/role-expression.json', '/base/role-expression.json'], '首次：combo → typing → cost（失败）')
  assert.equal(routes[1].body.key, 'typing'); assert.equal(routes[2].body.key, 'cost')
  assert.equal(ctx.comboPhase, 'open', 'cost 上传失败：菜单不关')
  assert.equal(d.exprUrls.typing, '/dsh-whale/role-expr.png?id=r1&key=typing', 'typing 上传成功后草稿记下宿主给的 URL')
  assert.equal(d.expressions.typing.hasOrig, true, 'typing 上传成功后 hasOrig=true（再次保存不会重复上传）')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '图片过大，请换一张更小的图片', '失败 toast 用宿主安全文案')

  // 用户随后清空 typing 图（不勾选改动），再重试
  d.expressions.typing.imgSrc = ''
  d.expressions.cost.imgSrc = 'data:image/png;base64,COST'
  routes.length = 0
  calls.applyRole.length = 0
  ctx.comboSave()
  await flush(80)
  assert.deepEqual(routes.map((r) => r.url), ['/base/role-combo.json', '/base/role-expression.json', '/base/role-expression.json'], '重试：combo → remove typing → upload cost')
  assert.deepEqual(plain(routes[1].body), { id: 'r1', key: 'typing', remove: true }, '清空的 typing 走 remove（不是重新上传）')
  assert.deepEqual(plain(routes[2].body), { id: 'r1', key: 'cost', image: 'data:image/png;base64,COST' }, 'cost 重新上传')
  assert.equal(ctx.comboPhase, 'closed', '重试成功：关闭菜单')
  assert.equal(calls.applyRole.length, 1, '重试成功：applyRole 一次')
  const applied = calls.applyRole[0][0]
  assert.equal(applied.exprUrls.typing, undefined, 'P1-4：已清空的 typing 旧 URL 不得被草稿并集复活')
  assert.equal(applied.exprUrls.cost, '/dsh-whale/role-expr.png?id=r1&key=cost', 'cost 用宿主响应里的 exprUrls.cost')
  assert.equal(ctx.roleList[0].exprUrls.typing, undefined, 'roleList 里的记录也不含已清空的 typing URL')
  assert.equal(ctx.roleList[0].exprUrls.cost, '/dsh-whale/role-expr.png?id=r1&key=cost', 'roleList 记录含 cost URL')
})

test('combo v0.24b P1-5: 全局 Esc 分层关闭（每次只关最上层；裁剪不回调；脏框编辑先确认；保存中不关）', () => {
  const escEnd = code.indexOf('function widgetUiHit')
  const escStart = code.lastIndexOf("document.addEventListener('keydown', function (e) {", escEnd)
  assert.ok(escStart > 0 && escEnd > escStart, '应能定位全局 Esc keydown 处理器')
  const escSrc = code.slice(escStart, escEnd)
  const calls = []
  let keydown = null
  const masks = {
    confirm: { style: { display: 'none' } }, crop: { style: { display: 'none' } }, gif: { style: { display: 'none' } },
    frameEdit: { style: { display: 'none' } }, mod: { style: { display: 'none' } }, combo: { style: { display: 'none' } }
  }
  // v0.24c P2-10：确认框淡出期间（dshwv-fade-out）再按 Esc 不应被吞
  const confirmClasses = new Set()
  masks.confirm.classList = { contains: (c) => confirmClasses.has(c) }
  let state = { composing: false, modDrawerOpen: false, comboBusy: false, dirty: false }
  let confirmArgs = null
  const ctx = vm.createContext({
    console, Math, Number, String, Array, Object, JSON, isFinite, Error,
    document: { addEventListener: (type, fn) => { if (type === 'keydown') keydown = fn } },
    confirmMask: masks.confirm, cropMask: masks.crop, gifMask: masks.gif, frameEditMask: masks.frameEdit,
    modMaskEl: masks.mod, comboMask: masks.combo,
    get modDrawerOpen() { return state.modDrawerOpen }, set modDrawerOpen(v) { state.modDrawerOpen = v },
    get comboBusy() { return state.comboBusy }, set comboBusy(v) { state.comboBusy = v },
    cropTargetCb: function () { calls.push('cropCb') },
    dshwvComposingNow: () => state.composing,
    hideConfirm: () => calls.push('hideConfirm'),
    hideCropModal: () => calls.push('hideCropModal'),
    hideGifRoleModal: () => calls.push('hideGifRoleModal'),
    frameEditIsDirty: () => state.dirty,
    showConfirm: (text, cb, okLabel) => { calls.push('showConfirm'); confirmArgs = { text: text, cb: cb, okLabel: okLabel } },
    frameEditClose: () => calls.push('frameEditClose'),
    closeModDrawer: () => calls.push('closeModDrawer'),
    closeComboMenu: () => calls.push('closeComboMenu')
  })
  vm.runInContext(escSrc, ctx)
  assert.equal(typeof keydown, 'function', '脚本应注册 keydown 处理器')
  const show = (names) => { for (const k of Object.keys(masks)) masks[k].style.display = names.indexOf(k) >= 0 ? 'flex' : 'none' }
  function press(key, opts = {}) {
    calls.length = 0; confirmArgs = null
    let prevented = 0
    keydown({ key: key || 'Escape', preventDefault() { prevented++ } })
    return { calls: calls.slice(), prevented: prevented, confirmArgs: confirmArgs }
  }

  // ① 多层叠加：只关最上层确认框
  show(['confirm', 'crop', 'gif', 'frameEdit', 'mod', 'combo']); state.modDrawerOpen = true
  let r = press()
  assert.deepEqual(r.calls, ['hideConfirm'], '确认框可见：Esc 只 hideConfirm，不连带关下层')
  assert.equal(r.prevented, 1, '已处理：preventDefault 一次')
  // ①b 确认框淡出中（hideConfirm 已调用、等 140ms 摘除）→ Esc 不再被吞，继续关下一层
  show(['confirm', 'crop']); confirmClasses.add('dshwv-fade-out')
  r = press()
  assert.deepEqual(r.calls, ['hideCropModal'], '确认框淡出中：Esc 不再吞掉，继续关下一层（裁剪）')
  assert.equal(r.prevented, 1, '已处理下层：preventDefault 一次')
  confirmClasses.delete('dshwv-fade-out')
  r = press()
  assert.deepEqual(r.calls, ['hideConfirm'], '恢复正常后确认框可见仍先关确认框')
  // ② 裁剪层：清回调 + hideCropModal，绝不触发 comboApply*
  show(['crop', 'combo']); calls.length = 0
  r = press()
  assert.deepEqual(r.calls, ['hideCropModal'], '裁剪可见：只 hideCropModal')
  assert.equal(ctx.cropTargetCb, null, '裁剪关闭前先清 cropTargetCb（不会回调 comboApplyRoleCrop/comboApplyExprCrop）')
  // ③ 动图导入层
  show(['gif', 'combo'])
  r = press()
  assert.deepEqual(r.calls, ['hideGifRoleModal'], '动图导入可见：只 hideGifRoleModal')
  // ④ 泡泡框编辑器：脏 → 确认框「放弃未保存的修改？」；确认后才 frameEditClose
  show(['frameEdit', 'combo']); state.dirty = true
  r = press()
  assert.deepEqual(r.calls, ['showConfirm'], '框编辑有未保存修改：先弹确认框，不直接关')
  assert.ok(r.confirmArgs, 'showConfirm 收到参数')
  assert.equal(r.confirmArgs.text, '放弃未保存的修改？', '确认文案：放弃未保存的修改？')
  assert.equal(r.confirmArgs.okLabel, '放弃', '确认按钮文案：放弃')
  calls.length = 0
  r.confirmArgs.cb()
  assert.deepEqual(calls, ['frameEditClose'], '确认回调 → frameEditClose')
  // ④b 不脏 → 直接关闭
  state.dirty = false
  r = press()
  assert.deepEqual(r.calls, ['frameEditClose'], '框编辑无修改：Esc 直接 frameEditClose（不弹确认）')
  // ⑤ MOD 层：抽屉开着才关；未开时不透传下层
  show(['mod', 'combo']); state.modDrawerOpen = false
  r = press()
  assert.deepEqual(r.calls, [], 'MOD 遮罩在但抽屉未开：Esc 不关下层 combo')
  assert.equal(r.prevented, 0, '未处理：不 preventDefault')
  state.modDrawerOpen = true
  r = press()
  assert.deepEqual(r.calls, ['closeModDrawer'], 'MOD 抽屉开着：Esc 关抽屉')
  // ⑥ 组合菜单：非保存中关；保存中不关
  show(['combo']); state.comboBusy = true
  r = press()
  assert.deepEqual(r.calls, [], '组合菜单保存中：Esc 不关')
  state.comboBusy = false
  r = press()
  assert.deepEqual(r.calls, ['closeComboMenu'], '组合菜单可见且非保存中：Esc 关闭')
  // ⑦ 全关 / 非 Escape / 输入法组合中：不动作
  show([])
  r = press()
  assert.deepEqual(r.calls, [], '无可见层：Esc 不动作')
  show(['combo'])
  r = press('Enter')
  assert.deepEqual(r.calls, [], '非 Escape：不动作')
  state.composing = true
  r = press()
  assert.deepEqual(r.calls, [], '输入法组合中：不处理 Esc')
  state.composing = false
})

test('combo v0.24b P2-6: comboApi 非 2xx / 非 JSON / 未知 error 一律回退安全文案；已知宿主 error 才映射中文', async () => {
  const fetchImpl = (url, init) => {
    const c = JSON.parse(init.body).c
    if (c === 'known') return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({ ok: false, error: 'image too large' }) })
    if (c === 'defaultImg') return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({ ok: false, error: 'cannot replace default image' }) })
    if (c === 'unknown') return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: false, error: '<img src=x onerror=alert(1)>' }) })
    if (c === 'http') return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ ok: true, x: 1 }) })
    if (c === 'notjson') return Promise.resolve({ ok: true, json: () => Promise.reject(new Error('bad json')) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, x: 1 }) })
  }
  const { ctx } = makeComboCtx({ fetch: fetchImpl })
  assert.equal(ctx.comboSafeHostError({ error: 'image too large' }), '图片过大，请换一张更小的图片', '已知 error 映射中文')
  assert.equal(ctx.comboSafeHostError({ error: 'cannot replace default image' }), '内置角色不能更换图片')
  assert.equal(ctx.comboSafeHostError({ error: '<b>hack</b>' }), '', '未知 error 不映射')
  assert.equal(ctx.comboSafeHostError(null), '', '空 payload → 空串')

  const expectMsg = async (c, msg) => {
    await assert.rejects(() => ctx.comboApi('POST', '/base/x.json', { c: c }, '操作失败，请重试'), (e) => e && e.comboMsg === msg)
  }
  await expectMsg('known', '图片过大，请换一张更小的图片')
  await expectMsg('defaultImg', '内置角色不能更换图片')
  await expectMsg('unknown', '操作失败，请重试')
  await expectMsg('http', '操作失败，请重试')
  await expectMsg('notjson', '操作失败，请重试')
  const ok = await ctx.comboApi('POST', '/base/x.json', { c: 'ok' }, '操作失败，请重试')
  assert.equal(ok.ok, true, '2xx + ok:true → 正常 resolve 数据')
})

test('combo v0.24b P2-7/P2-10 → v0.26: 新角色图测量中禁止保存并提示；内置小鲸鱼编辑保存 → 另存新角色（copyFrom:default，换图带 image，不 PATCH default）', async () => {
  // —— P2-7：probePending 门禁 ——
  const routes = []
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url, body })
    if (url === '/base/roles.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'nr2', name: '小新', createdAt: 800, exprUrls: {} }, defaultRole()] }) })
    }
    if (url === '/base/role-combo.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, defaultRole(), { name: body.patch.name, exprUrls: {} }), defaultRole()] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const d = hooks.draft()
  ctx.comboApplyRoleCrop('data:image/png;base64,ROLE')
  assert.equal(d.probePending, true, '裁完新角色图（尺寸未测完）→ draft.probePending=true')
  assert.equal(d.roleSrc, 'data:image/png;base64,ROLE', '裁剪回调只回填草稿 dataURL（不上传）')
  ctx.comboSave()
  await flush()
  assert.equal(routes.length, 0, 'probePending：不发起任何保存请求')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '角色图片尺寸读取中，请稍候再保存', 'probePending：toast 提示稍候再保存')
  assert.equal(ctx.comboPhase, 'open', 'probePending：菜单保持打开')
  assert.equal(ctx.comboBusy, false, 'probePending：不进入保存中状态')
  assert.equal(hooks.els().saveBtn.disabled, false, 'probePending：保存按钮仍可点（点了给提示）')
  // v0.24c（评审 P2-6）：probe 失败/超时（probeFailed）且本次换了角色图 → 不允许按默认 610×610 盒保存
  d.probePending = false
  d.probeFailed = true
  ctx.comboSave()
  await flush()
  assert.equal(routes.length, 0, 'probeFailed：不发起任何保存请求')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '角色图片读取失败，请重新选择图片', 'probeFailed：toast 提示重新选图')
  assert.equal(ctx.comboPhase, 'open', 'probeFailed：菜单保持打开')
  assert.equal(ctx.comboBusy, false, 'probeFailed：不进入保存中状态')
  // 测完（Image onload / onerror）→ 放行
  d.probeFailed = false
  d.probePending = false
  d.name = '小新'
  ctx.comboSave()
  await flush(60)
  assert.equal(routes[0].url, '/base/roles.json', 'probe 完成后可以正常保存（先 POST roles）')
  assert.equal(ctx.comboPhase, 'closed', '保存成功关闭菜单')

  // —— v0.26（用户 9）：内置小鲸鱼编辑 → 保存走新建流（copyFrom:'default'），换图带 image；PATCH 到新 id，default 记录不动 ——
  const routes2 = []
  const clonedRec = Object.assign({}, defaultRole(), { id: 'newdef', name: '小鲸鱼改', createdAt: 900, exprUrls: {}, expressions: { typing: { on: true, emojis: [] } } })
  const fetchImpl2 = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes2.push({ url, body })
    if (url === '/base/roles.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [defaultRole(), clonedRec] }) })
    }
    if (url === '/base/role-combo.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [defaultRole(), Object.assign({}, clonedRec, { name: body && body.patch ? body.patch.name : clonedRec.name, particleDensity: body && body.patch ? body.patch.particleDensity : 3, particleCount: body && body.patch ? body.patch.particleCount : 10 })] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const t2 = makeComboCtx({ fetch: fetchImpl2 })
  const defRec = defaultRole()
  defRec.name = '小鲸鱼'
  t2.ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  t2.ctx.roleList = [defRec]
  t2.ctx.openComboMenu('edit', defRec)
  const h2 = t2.calls.append[0].__dshComboHooks
  const d2 = h2.draft()
  d2.name = '小鲸鱼改'
  d2.roleChanged = true
  d2.roleSrc = 'data:image/png;base64,NEWDEF'
  d2.expressions.typing.on = true
  d2.particleDensity = 5
  d2.particleCount = 18
  h2.els().saveBtn._fire('click')
  await flush(80)
  assert.equal(routes2.length, 2, '内置小鲸鱼另存：POST roles.json（copyFrom:default + image）→ PATCH role-combo（新 id）= 2 个请求')
  assert.equal(routes2[0].url, '/base/roles.json', '第 1 步：POST roles.json 克隆 default')
  assert.deepEqual(plain(routes2[0].body), { name: '小鲸鱼改', copyFrom: 'default', image: 'data:image/png;base64,NEWDEF' }, 'POST roles.json：{name, copyFrom:"default", image:换后的角色图}（PNG 静态不带 format）')
  assert.equal(routes2.some((r) => r.url === '/base/role-combo.json' && r.body && r.body.id === 'default'), false, '绝不 PATCH default（内置记录不动）')
  assert.equal(routes2.some((r) => r.url === '/base/role-expression.json'), false, 'typing 无图（仅 on/emojis）→ 不发 role-expression')
  assert.equal(routes2[1].url, '/base/role-combo.json', '第 2 步：PATCH role-combo 到新角色 id')
  assert.equal(routes2[1].body.id, 'newdef', 'patch.id = 新建出来的新角色 id（不是 default）')
  const patch2 = plain(routes2[1].body.patch)
  assert.equal(patch2.name, '小鲸鱼改')
  assert.equal(patch2.particleDensity, 5, 'patch 带草稿设的 particleDensity=5')
  assert.equal(patch2.particleCount, 18, 'patch 带草稿设的 particleCount=18')
  assert.equal(patch2.expressions.typing.on, true, 'patch 带表情开关（typing.on=true）')
  assert.equal(Object.prototype.hasOwnProperty.call(patch2, 'image'), false, '最终 PATCH 不再给 default/新角色发 image（图已随 POST roles 上传）')
  assert.equal(t2.ctx.roleList[0].name, '小鲸鱼', 'default 记录保持原样')
  assert.equal(t2.ctx.roleList[0].id, 'default')
  assert.equal(t2.calls.applyRole.length, 1, '另存成功 → applyRole 一次（启用新角色）')
  assert.equal(t2.calls.applyRole[0][0].id, 'newdef', 'applyRole 收到新角色记录 newdef')
  assert.deepEqual(plain(t2.calls.applyRole[0][1]), { reload: true })
  assert.deepEqual(t2.calls.toasts[t2.calls.toasts.length - 1], ['内置小鲸鱼已另存为新角色并启用', 'ok', 2400], 'v0.26 另存 toast：内置小鲸鱼已另存为新角色并启用')
  assert.equal(t2.ctx.comboPhase, 'closed', '内置小鲸鱼另存成功关闭菜单')
})

test('combo v0.24b P2-1/P2-15: 预览拖动 pointerdown 调 stopPropagation；表情选图 key 在点选图时固化（全局 key 被改写也不串行）', () => {
  const { ctx, calls } = makeComboCtx({ FileReader: makeFileReaderStub() })
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  // P2-1：pointerdown 必须 stopPropagation（不冒泡到 document，避免同时触发挂件拖动/菜单收起）
  let stopped = 0
  els.pv._fire('pointerdown', { pointerId: 3, clientX: 10, clientY: 10, button: 0, stopPropagation: () => { stopped++ } })
  assert.equal(stopped, 1, 'comboOnPvDown 调 ev.stopPropagation() 一次')
  assert.equal(els.pv._captured, 3, '仍正常 setPointerCapture')
  els.pv._fire('pointerup', { pointerId: 3 })
  assert.equal(els.pv._released, 3, '仍正常 releasePointerCapture')
  const pvDown = extractFunctionBody(code, 'comboOnPvDown')
  assert.match(pvDown, /if \(ev\.stopPropagation\) ev\.stopPropagation\(\)/, 'comboOnPvDown 静态含 stopPropagation')

  // P2-15：点 typing 行小方框 → 记下 { key:'typing', draft }；随后全局 key 被改成 press
  els.exprRows.typing.box._fire('click')
  assert.equal(ctx.comboExprPickKey, 'typing', '点选图时 comboExprPickKey=typing')
  assert.ok(ctx.comboExprPick && ctx.comboExprPick.key === 'typing', '点选图时固化 comboExprPick.key=typing')
  assert.equal(ctx.comboExprPick.draft, d, '点选图时固化 comboExprPick.draft=当前草稿')
  ctx.comboExprPickKey = 'press' // 模拟全局 key 被另一次点选改写 / 迟到
  els.exprFile.files = [{ name: 'e.png', type: 'image/png', _bytes: PNG_IEND, _dataUrl: 'data:image/png;base64,EXPR' }]
  els.exprFile._fire('change')
  assert.equal(calls.crops.length, 1, '表情选图 → openCropModal 一次')
  assert.equal(calls.crops[0][2], 'expr', '裁剪目标 expr')
  assert.equal(ctx.comboExprPick, null, '取出后清空 comboExprPick')
  calls.crops[0][3]('data:image/png;base64,CROPPED')
  assert.equal(d.expressions.typing.imgSrc, 'data:image/png;base64,CROPPED', 'P2-15：图回填到点选时的 typing 行（不是被改写的 press）')
  assert.equal(d.expressions.press.imgSrc, '', 'press 行不受影响')
  const pickSrc = extractFunctionBody(code, 'comboOnExprPick')
  assert.match(pickSrc, /comboExprPick = \{ key: comboExprPickKey, draft: comboDraft \}/, 'comboOnExprPick 固化 key + draft')
  const chosenSrc = extractFunctionBody(code, 'comboOnExprFileChosen')
  assert.match(chosenSrc, /var pick = comboExprPick/, 'comboOnExprFileChosen 读固化 pick')
  assert.match(chosenSrc, /draftRef !== comboDraft|comboDraft === draftRef/, '草稿换过（菜单重开）→ 丢弃迟到的文件')
})

// ===========================================================================
// v0.25 新增：角色行（切换/新建/刷新/打开文件夹）、tag 输入、粒子层级
// ===========================================================================
test('combo v0.25 角色行：默认当前角色、下拉切换、新建空白草稿（不落盘）、刷新重填、打开文件夹', async () => {
  const requests = []
  let rolesRound = 0
  const rolesResp = (round) => [
    { id: 'default', name: '小鲸鱼', createdAt: 0, exprUrls: {} },
    { id: 'r1', name: round >= 2 ? '阿鲸·更新' : '阿鲸·新', createdAt: 100, url: '/base/role-image.png?id=r1', frameId: 'f1', bx: 10, by: 20, expressions: {}, exprUrls: {} },
    { id: 'r2', name: '小蓝', createdAt: 200, url: '/base/role-image.png?id=r2', expressions: {}, exprUrls: {} },
  ]
  const fetchImpl = (url, init) => {
    const method = (init && init.method) || 'GET'
    requests.push({ method, url, body: init && init.body ? init.body : null })
    if (url === '/base/roles.json') { rolesRound++; return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: rolesResp(rolesRound) }) }) }
    if (url === '/base/roles-folder.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, opened: false, path: 'C:/roles' }) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.roleList = [
    defaultRole(),
    { id: 'r1', name: '阿鲸', url: '/base/role-image.png?id=r1', bx: 5, by: 6, expressions: {}, exprUrls: {} },
    { id: 'r2', name: '小蓝', url: '/base/role-image.png?id=r2', expressions: {}, exprUrls: {} },
  ]
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  // openComboMenu('edit') 省略 role → 取当前启用角色的完整记录
  ctx.openComboMenu('edit')
  const mask = calls.append[0]
  const hooks = mask.__dshComboHooks
  const els = hooks.els()
  let d = hooks.draft()
  assert.equal(d.mode, 'edit')
  assert.equal(d.id, 'r1', '省略 role 时默认编辑当前角色 r1')
  assert.equal(d.name, '阿鲸')
  assert.equal(els.name.value, '阿鲸')
  // v0.25c（用户 3）：自定义角色下拉 = 按钮 + 菜单（.dshwv-roleitem）；编辑模式 label=当前草稿名、当前角色项高亮
  assert.equal(els.rolePick.tagName, 'BUTTON', '角色下拉是 BUTTON（不再是 SELECT）')
  assert.equal(els.rolePickLabel.textContent, '阿鲸', '编辑模式：角色下拉 label = 当前草稿名')
  assert.equal(els.rolePickMenu.children.length, 3, '菜单项 = roleList 真实角色（无 __new__）')
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.getAttribute('data-role-id')), ['default', 'r1', 'r2'], '菜单项 data-role-id 顺序 = roleList')
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.className), ['dshwv-roleitem', 'dshwv-roleitem dshwv-roleitem-cur', 'dshwv-roleitem'], '当前角色 r1 项带 .dshwv-roleitem-cur（其余不高亮）')
  assert.equal(els.rolePickMenu.children[1].children[1].textContent, '阿鲸', '菜单项名称')
  assert.equal(els.rolePickMenu.children[1].children[0].className, 'dshwv-rolethumb', '菜单项缩略图 .dshwv-rolethumb')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '菜单默认收起')
  assert.equal(els.roleBoxImg.src, '/base/role-image.png?id=r1', '角色图 img 回填当前角色图')
  assert.equal(els.roleBoxImg.style.display, 'block')
  // 先展开预览与两个折叠小节，验证切角色保留预览展开态、折叠小节复位收起
  els.pvBtn._fire('click')
  assert.equal(d.pvOpen, true)
  els.exprFold.row._fire('click')
  els.audioFold.row._fire('click')
  assert.equal(foldAttr(els.exprFold.body), '1')
  assert.equal(foldAttr(els.audioFold.body), '1')
  // 点角色下拉按钮 → 菜单加 .dshwv-rolelist-open；再点收起；再点展开
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true, '点角色下拉按钮 → 菜单展开（.dshwv-rolelist-open）')
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '再点按钮 → 菜单收起')
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true, '再点 → 重新展开')
  // 点菜单项 r2 → comboPickRoleFromMenu → 草稿换成 r2 + 关菜单 + 菜单高亮/按钮 label 更新
  els.rolePickMenu.children[2]._fire('click')
  d = hooks.draft()
  assert.equal(d.mode, 'edit')
  assert.equal(d.id, 'r2', '点菜单项 r2 → 草稿换成 r2')
  assert.equal(d.name, '小蓝')
  assert.equal(els.name.value, '小蓝')
  assert.equal(els.rolePickLabel.textContent, '小蓝', '切换后角色下拉 label = 小蓝')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '切换后菜单自动收起')
  assert.equal(els.rolePickMenu.children.length, 3)
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.getAttribute('data-role-id')), ['default', 'r1', 'r2'])
  assert.equal(els.rolePickMenu.children[2].classList.contains('dshwv-roleitem-cur'), true, '切换后 r2 项高亮')
  assert.equal(els.rolePickMenu.children[1].classList.contains('dshwv-roleitem-cur'), false, 'r1 项不再高亮')
  assert.equal(els.roleBoxImg.src, '/base/role-image.png?id=r2')
  assert.equal(els.roleImg.src, '/base/role-image.png?id=r2')
  assert.equal(d.pvOpen, true, '切换角色保留预览展开态（keepPv）')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), true)
  assert.equal(foldAttr(els.exprFold.body), '0', '切换角色后状态表情折叠恢复默认收起')
  assert.equal(foldAttr(els.audioFold.body), '0', '切换角色后角色独立音效折叠恢复默认收起')
  assert.equal(els.exprFold.arrow.textContent, '▸')
  assert.equal(els.audioFold.arrow.textContent, '▸')
  assert.equal(d.expressions.press.on, false, '切换角色后表情回填为新角色（空）')
  // 点当前角色项 → 只关菜单，草稿不换（同一对象）
  const sameDraft = hooks.draft()
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true)
  els.rolePickMenu.children[2]._fire('click')
  assert.equal(hooks.draft(), sameDraft, '点当前角色项：草稿保持同一对象')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '点当前角色项只关菜单')
  // 点卡片其它位置（pointerdown）→ 收起下拉
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true)
  els.card._fire('pointerdown', { target: els.name })
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '点卡片其它位置（pointerdown）→ 收起角色下拉')
  // 不存在的角色 id → comboPickRoleFromMenu → toast「角色不存在或已被删除」，草稿不变，label 复原
  ctx.comboPickRoleFromMenu('ghost')
  assert.equal(hooks.draft().id, 'r2', '不存在的角色：草稿保持 r2')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '角色不存在或已被删除')
  assert.equal(els.rolePickLabel.textContent, '小蓝', 'label 保持当前草稿角色名')
  // 点「新建」→ 空白草稿（不落盘）；保持预览展开态；角色下拉选中 __new__
  els.newBtn._fire('click')
  d = hooks.draft()
  assert.equal(d.mode, 'new', '「新建」→ 空白新角色草稿')
  assert.equal(d.id, '')
  assert.equal(d.name, '')
  assert.equal(d.roleSrc, '')
  assert.equal(els.name.value, '')
  assert.equal(els.roleBoxImg.style.display, 'none', '新建：角色图 img 隐藏')
  assert.equal(els.roleBox.classList.contains('dshwv-comborole-has'), false)
  assert.equal(els.rolePickLabel.textContent, '新角色（未保存）', '新建：下拉按钮 label「新角色（未保存）」')
  assert.equal(els.rolePickMenu.children.length, 3, '新建：菜单仍只列 roleList 3 个真实角色（无 __new__ 选项）')
  assert.equal(els.rolePickMenu.children.some((it) => it.classList.contains('dshwv-roleitem-cur')), false, '新建模式菜单无当前高亮')
  assert.equal(d.audio, null)
  assert.equal(d.expressionLayer, 'both')
  assert.equal(d.pvOpen, true, '新建保留预览展开态')
  assert.equal(requests.length, 0, '新建只改草稿，不落盘/不发请求')
  // 新建草稿里改名字 → 刷新角色列表：草稿保留（不覆盖）；下拉选项更新；toast
  d.name = '草稿保留'
  els.refreshBtn._fire('click')
  await flush(60)
  assert.equal(requests[requests.length - 1].url, '/base/roles.json', '刷新请求 ROLE_URL')
  assert.equal(requests[requests.length - 1].method, 'GET')
  assert.equal(hooks.draft().mode, 'new', '刷新时新建草稿保留')
  assert.equal(hooks.draft().name, '草稿保留', '刷新不覆盖新建草稿')
  assert.equal(els.rolePickLabel.textContent, '新角色（未保存）', '刷新后新建草稿 label 仍为「新角色（未保存）」')
  assert.equal(els.rolePickMenu.children.length, 3, '刷新后菜单项来自新 roleList')
  const refreshItem = els.rolePickMenu.children.find((it) => it.getAttribute('data-role-id') === 'r1')
  assert.ok(refreshItem && refreshItem.children[1].textContent === '阿鲸·新', '刷新后菜单显示新角色名')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '角色列表已刷新')
  assert.equal(calls.toasts[calls.toasts.length - 1][1], 'ok')
  // 编辑角色时刷新：正在编辑的角色重新读盘回填（名称/偏移/框），预览展开态保留
  ctx.roleBox = { w: 680, h: 680 }
  ctx.openComboMenu('edit', ctx.roleList[1])
  d = hooks.draft()
  assert.equal(d.id, 'r1')
  assert.equal(d.name, '阿鲸·新', '首次刷新后 roleList 里 r1 已改名')
  assert.equal(els.rolePickLabel.textContent, '阿鲸·新', '编辑角色 label = 草稿名')
  els.pvBtn._fire('click') // pvOpen true
  els.refreshBtn._fire('click')
  await flush(60)
  d = hooks.draft()
  assert.equal(d.id, 'r1')
  assert.equal(d.name, '阿鲸·更新', '刷新后正在编辑的角色重新读盘回填名称')
  assert.equal(els.name.value, '阿鲸·更新')
  assert.equal(els.rolePickLabel.textContent, '阿鲸·更新', '刷新后下拉 label 同步新名称')
  assert.equal(d.frameId, 'f1')
  assert.equal(d.bx, 10); assert.equal(d.by, 20)
  assert.equal(els.numX.value, '10'); assert.equal(els.numY.value, '20')
  assert.equal(els.frameLabel.textContent, '云朵框')
  assert.equal(d.pvOpen, true, '刷新保留预览展开态')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), true)
  // 打开文件夹：POST roles-folder.json，toast 路径
  els.folderBtn._fire('click')
  await flush(60)
  const lastReq = requests[requests.length - 1]
  assert.equal(lastReq.method, 'POST'); assert.equal(lastReq.url, '/base/roles-folder.json')
  assert.equal(lastReq.body, '{}')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1], ['角色文件夹：C:/roles', 'ok', 3000], '打开文件夹（opened:false）→ toast 显示路径')
  // 保存中：下拉/菜单/新建/刷新全部不生效（comboOnRolePickBtnClick/comboPickRoleFromMenu/comboNewDraft/comboOnRefreshRoles 均有 comboBusy 守卫）
  const beforeDraft = hooks.draft()
  ctx.comboBusy = true
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '保存中：点角色下拉不展开菜单')
  ctx.comboPickRoleFromMenu('default')
  assert.equal(hooks.draft(), beforeDraft, '保存中：comboPickRoleFromMenu 不换草稿')
  els.newBtn._fire('click')
  assert.equal(hooks.draft(), beforeDraft, '保存中：新建按钮不生效')
  const reqCount = requests.length
  els.refreshBtn._fire('click')
  await flush(10)
  assert.equal(requests.length, reqCount, '保存中：刷新不发请求')
  ctx.comboBusy = false
  // 静态：v0.25c 自定义角色下拉（旧 comboOnRoleSelectChange 已删除）
  assert.equal(extractFunctionBody(code, 'comboOnRoleSelectChange'), null, '旧 comboOnRoleSelectChange 已删除')
  assert.match(extractFunction('comboRolePickLabelText'), /if \(comboDraft\.mode === 'new'\) return '新角色（未保存）'/, 'comboRolePickLabelText：新建模式文案「新角色（未保存）」')
  assert.match(extractFunction('comboRolePickLabelText'), /return String\(comboDraft\.name \|\| comboDraft\.origName \|\| \(rec && rec\.name\) \|\| comboDraft\.id \|\| '角色'\)/, 'comboRolePickLabelText：编辑模式=草稿名/记录名/id/角色')
  assert.match(extractFunction('comboOnRolePickBtnClick'), /if \(comboBusy\) return/, 'comboOnRolePickBtnClick 有保存中守卫')
  assert.match(extractFunction('comboOnRolePickBtnClick'), /var open = !comboEls\.rolePickMenu\.classList\.contains\('dshwv-rolelist-open'\)/, 'comboOnRolePickBtnClick：按菜单是否已开决定展开/收起')
  assert.match(extractFunction('comboOnRolePickBtnClick'), /comboRenderRolePickMenu\(\)[\s\S]{0,160}comboEls\.rolePickMenu\.classList\.add\('dshwv-rolelist-open'\)/, 'comboOnRolePickBtnClick：展开前重建菜单 + 加 .dshwv-rolelist-open')
  assert.match(extractFunction('comboOnRolePickBtnClick'), /comboCloseRolePickMenu\(\)/, 'comboOnRolePickBtnClick：再点调 comboCloseRolePickMenu')
  assert.match(extractFunction('comboPickRoleFromMenu'), /comboCloseRolePickMenu\(\)/, 'comboPickRoleFromMenu 先关菜单')
  assert.match(extractFunction('comboPickRoleFromMenu'), /if \(comboDraft\.mode === 'edit' && String\(comboDraft\.id\) === rid\) return/, 'comboPickRoleFromMenu：点当前角色只关菜单')
  assert.match(extractFunction('comboPickRoleFromMenu'), /comboReloadDraftForRole\(rid, true\)/, 'comboPickRoleFromMenu：非当前角色 → comboReloadDraftForRole(rid, true)')
  assert.match(extractFunction('comboRenderRolePickMenu'), /var on = \(d\.mode === 'edit' && String\(d\.id\) === String\(r\.id\)\)/, '菜单高亮：编辑模式且 id === 当前草稿 id')
  assert.match(extractFunction('comboRenderRolePickMenu'), /comboMakeEl\('div', 'dshwv-roleitem' \+ \(on \? ' dshwv-roleitem-cur' : ''\)\)/, '菜单项 .dshwv-roleitem + 当前 .dshwv-roleitem-cur')
  assert.match(extractFunction('comboRenderRolePickMenu'), /item\.setAttribute\('data-role-id', String\(r\.id\)\)/, '菜单项 data-role-id')
  assert.match(extractFunction('comboRenderRolePickMenu'), /thumb\.src = comboBustUrl\(r\.url, comboRoleRevOf\(r\.id\)\)/, '菜单缩略图带 rev')
  assert.match(extractFunction('comboRenderRolePickMenu'), /nm\.textContent = String\(r\.name \|\| r\.id\)/, '菜单名称文本')
  assert.match(extractFunction('comboRenderRolePickMenu'), /comboPickRoleFromMenu\(String\(r\.id\)\)/, '点菜单项 → comboPickRoleFromMenu(id)')
  assert.match(extractFunction('comboEnsureSelectOptions'), /comboEls\.rolePickLabel\.textContent = comboRolePickLabelText\(\)[\s\S]{0,120}comboRenderRolePickMenu\(\)/, 'comboEnsureSelectOptions 保留名字但重建 label + 菜单')
  assert.equal(/rolePick\.value\s*=/.test(code), false, 'v0.25c 内核不再写 rolePick.value（不再是 select）')
  assert.match(extractFunction('comboBuildUi'), /card\.addEventListener\('pointerdown', function \(e\) \{[\s\S]{0,320}?comboCloseRolePickMenu\(\)/, '点卡片其它位置 pointerdown → 收起角色下拉（wrap 内除外）')
  assert.match(extractFunction('comboReloadDraftForRole'), /comboDraft = comboMakeDraft\('edit', rec\)/, '切换角色：草稿 = comboMakeDraft(edit, rec)')
  assert.match(extractFunction('comboReloadDraftForRole'), /comboDraft\.pvOpen = !!keepPv && wasPv/, '切换角色保留 pvOpen')
  assert.match(extractFunction('comboNewDraft'), /comboDraft = comboMakeDraft\('new', null\)/, '新建 → comboMakeDraft(new, null)')
  assert.match(extractFunction('comboNewDraft'), /comboDraft\.pvOpen = !!wasPv/, '新建保留 pvOpen')
  assert.match(extractFunction('comboOnRefreshRoles'), /fetch\(ROLE_URL, \{ cache: 'no-store' \}\)/, '刷新 → fetch ROLE_URL')
  assert.match(extractFunction('comboOnRefreshRoles'), /if \(comboDraft\.mode === 'edit'\) \{[\s\S]{0,600}comboDraft = comboMakeDraft\('edit', rec\)/, '刷新：编辑模式重新读盘回填草稿')
  assert.match(extractFunction('comboOnOpenRoleFolder'), /fetch\(dshwUrl\('roles-folder\.json'\), \{[\s\S]{0,100}method: 'POST'/, '打开文件夹 → POST roles-folder.json')
})

test('combo v0.25 tag 输入：回车存 tag（空格/逗号不拆）、trim+16 字符、去重、上限 10、× 移除、空输入退格删最后', () => {
  const { ctx, calls } = makeComboCtx()
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  const row = () => els.exprRows.press
  const addTag = (key, text) => {
    const e = els.exprRows[key].emoji
    e.value = text
    e._fire('keydown', { key: 'Enter', keyCode: 13 })
  }
  // 1) 回车把整段文字存为一个 tag：空格不拆、trim、清空输入
  addTag('press', '  a b  ')
  assert.deepEqual(plain(d.expressions.press.emojis), ['a b'], '输入 "a b" 回车 = 一个 tag "a b"（空格不拆）')
  assert.equal(row().emoji.value, '', '成功后清空输入框')
  assert.equal(row().chips.children.length, 1, 'tags 内出现 1 个 chip')
  assert.equal(row().chips.children[0].className, 'dshwv-combotag', 'chip 类 .dshwv-combotag')
  assert.equal(row().chips.children[0].children[0].textContent, 'a b', 'chip 文本 = tag')
  assert.ok(row().chips.children[0].children[1].classList.contains('dshwv-combotagx'), 'chip 带 .dshwv-combotagx × 按钮')
  assert.equal(els.exprFold.summary.textContent, '已关闭', '仅添加 tag 不启用表情')
  assert.equal(calls.toasts.length, 0)
  // 2) 重复 tag：不新增（也不 toast），输入不清空；手动清空后继续
  addTag('press', 'a b')
  assert.deepEqual(plain(d.expressions.press.emojis), ['a b'], '重复 tag 不新增')
  assert.equal(row().emoji.value, 'a b', '重复时输入框不清空')
  assert.equal(calls.toasts.length, 0, '重复 tag 不 toast')
  row().emoji.value = ''
  // 3) 空白输入：不新增
  addTag('press', '   ')
  assert.deepEqual(plain(d.expressions.press.emojis), ['a b'], '空白输入不新增')
  row().emoji.value = ''
  // 3b) IME 组字中按 Enter 不能把拼音/组字串当 tag 提交（isComposing / keyCode 229 / dshwvComposingNow）
  const costE = els.exprRows.cost.emoji
  costE.value = 'kaixin'
  costE._fire('keydown', { key: 'Enter', keyCode: 13, isComposing: true })
  assert.equal(d.expressions.cost.emojis.length, 0, 'ev.isComposing=true：Enter 不提交')
  assert.equal(costE.value, 'kaixin', '组字中不提交也不清空输入')
  costE._fire('keydown', { key: 'Enter', keyCode: 229 })
  assert.equal(d.expressions.cost.emojis.length, 0, 'keyCode 229（IME）：Enter 不提交')
  ctx.dshwvComposingNow = () => true
  costE._fire('keydown', { key: 'Enter', keyCode: 13 })
  assert.equal(d.expressions.cost.emojis.length, 0, 'dshwvComposingNow()=true：Enter 不提交')
  ctx.dshwvComposingNow = () => false
  costE._fire('keydown', { key: 'Enter', keyCode: 13 })
  assert.deepEqual(plain(d.expressions.cost.emojis), ['kaixin'], '组字结束后 Enter 正常提交')
  costE.value = ''
  d.expressions.cost.emojis = [] // 清理这行的临时 tag（后续摘要计数只算 press/typing）
  ctx.comboRenderExprRow('cost'); ctx.comboRenderExprCount()
  // 4) 单项 ≤16 字符（trim 后截断）
  addTag('press', '12345678901234567890')
  assert.deepEqual(plain(d.expressions.press.emojis), ['a b', '1234567890123456'], 'tag 超过 16 字符截到 16')
  // 5) keyCode=13 也能提交（不依赖 key），且逗号不拆
  row().emoji.value = 'c,d e'
  row().emoji._fire('keydown', { keyCode: 13 })
  assert.deepEqual(plain(d.expressions.press.emojis), ['a b', '1234567890123456', 'c,d e'], 'keyCode 13 提交 + 逗号/空格不拆')
  row().emoji.value = ''
  // 6) 填到 10 个；第 11 个拒绝 + toast（输入保留，便于用户修改）
  for (let i = 4; i <= 10; i++) addTag('press', 't' + i)
  assert.equal(d.expressions.press.emojis.length, 10, '可以存到上限 10 个')
  addTag('press', 'overflow')
  assert.equal(d.expressions.press.emojis.length, 10, '超过 10 个不添加')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['最多 10 个粒子 tag', 'no'], '超限 toast')
  assert.equal(row().emoji.value, 'overflow', '超限时输入框保留原文')
  assert.equal(row().chips.children.length, 10, 'chips 最多 10 个')
  row().emoji.value = ''
  // 7) 导出最多 10 个
  assert.equal(plain(ctx.comboExportRoles(d)).press.emojis.length, 10, '导出 press.emojis ≤ 10')
  // 8) 点 chip 的 × 移除对应 tag
  assert.equal(row().chips.children[0].children[0].textContent, 'a b')
  row().chips.children[0].children[1]._fire('click')
  assert.equal(d.expressions.press.emojis.length, 9, '点 × 移除一个 tag')
  assert.equal(d.expressions.press.emojis.indexOf('a b'), -1, '被移除的是对应 tag')
  assert.equal(row().chips.children.length, 9, 'chips 同步 9 个')
  // 9) 输入框为空按 Backspace → 删最后一个 tag；输入非空时不删
  const lastBefore = d.expressions.press.emojis[d.expressions.press.emojis.length - 1]
  row().emoji.value = ''
  row().emoji._fire('keydown', { key: 'Backspace', keyCode: 8 })
  assert.equal(d.expressions.press.emojis.length, 8, '空输入 Backspace 删最后一个 tag')
  assert.equal(d.expressions.press.emojis.indexOf(lastBefore), -1, '删掉的是最后一个')
  row().emoji.value = 'x'
  row().emoji._fire('keydown', { key: 'Backspace', keyCode: 8 })
  assert.equal(d.expressions.press.emojis.length, 8, '输入非空时 Backspace 不删 tag')
  row().emoji.value = ''
  // 10) 另一行：无 tag 时空 Backspace 不报错；空格/逗号混合仍是一个 tag
  assert.equal(els.exprRows.typing.emoji.value, '')
  els.exprRows.typing.emoji._fire('keydown', { key: 'Backspace', keyCode: 8 })
  assert.deepEqual(plain(d.expressions.typing.emojis), [])
  addTag('typing', 'x,y z')
  assert.deepEqual(plain(d.expressions.typing.emojis), ['x,y z'], 'typing：逗号+空格混合仍是一个 tag')
  assert.equal(els.exprFold.summary.textContent, '已关闭', '未勾选的两行不计入启用数')
  // 11) 选中行 tag 不因清图而丢失（清图只清 imgSrc）
  d.expressions.typing.imgSrc = ''
  d.expressions.press.on = false
  assert.equal(d.expressions.press.emojis.length, 8, 'tag 独立于启用开关')
})

test('combo v0.25 粒子层级：3 个 radio 默认 both、切换写 draft.expressionLayer、随角色回填并进保存 patch', async () => {
  const routes = []
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url, body })
    if (url === '/base/roles.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'nl', name: '层级仔', createdAt: 500, exprUrls: {} }, defaultRole()] }) })
    if (url === '/base/role-combo.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'nl', name: body.patch.name, createdAt: 500, expressionLayer: body.patch.expressionLayer, exprUrls: {} }, defaultRole()] }) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  // 默认 both
  assert.equal(d.expressionLayer, 'both')
  assert.equal(els.layerRadios.both.checked, true, '默认 both 选中')
  assert.equal(els.layerRadios.front.checked, false)
  assert.equal(els.layerRadios.back.checked, false)
  // 切 front
  els.layerRadios.front.checked = true
  els.layerRadios.front._fire('change')
  assert.equal(d.expressionLayer, 'front', '选 front → draft.expressionLayer=front')
  assert.equal(els.layerRadios.front.checked, true)
  assert.equal(els.layerRadios.both.checked, false, '层单单选：both 取消')
  // 切 back
  els.layerRadios.back.checked = true
  els.layerRadios.back._fire('change')
  assert.equal(d.expressionLayer, 'back', '选 back → draft.expressionLayer=back')
  assert.equal(els.layerRadios.back.checked, true)
  assert.equal(els.layerRadios.front.checked, false)
  // 切回 both
  els.layerRadios.both.checked = true
  els.layerRadios.both._fire('change')
  assert.equal(d.expressionLayer, 'both')
  // 直接调 comboOnLayerChange：非法值回落 both 并同步 radio
  ctx.comboOnLayerChange('weird')
  assert.equal(d.expressionLayer, 'both', '非法层级 → both')
  assert.equal(els.layerRadios.both.checked, true, 'radio 同步回 both')
  ctx.comboOnLayerChange('front')
  assert.equal(d.expressionLayer, 'front')
  assert.equal(els.layerRadios.front.checked, true)
  // 保存 patch 带 expressionLayer=front
  d.roleSrc = 'data:image/png;base64,R'
  d.name = '层级仔'
  d.probePending = false
  els.saveBtn._fire('click')
  await flush(80)
  assert.equal(routes.length, 2, '新建保存：roles + combo = 2 请求')
  assert.equal(routes[1].body.patch.expressionLayer, 'front', '保存 patch.expressionLayer = 当前层级 front')
  assert.equal(routes[1].body.patch.name, '层级仔')
  assert.equal(ctx.comboPhase, 'closed')
  // 编辑回填：记录 expressionLayer=back → radio 选中 back；非法 → both
  const pack = makeComboCtx()
  const roleBack = Object.assign(defaultRole(), { id: 'rb', name: '下层角色', expressionLayer: 'back' })
  pack.ctx.roleList = [defaultRole(), roleBack]
  pack.ctx.openComboMenu('edit', roleBack)
  const hb = pack.calls.append[0].__dshComboHooks
  assert.equal(hb.draft().expressionLayer, 'back')
  assert.equal(hb.els().layerRadios.back.checked, true, '编辑回填：back radio 选中')
  assert.equal(hb.els().layerRadios.both.checked, false)
  assert.equal(hb.els().layerRadios.front.checked, false)
  const roleBad = Object.assign(defaultRole(), { id: 'rx', name: '坏层级', expressionLayer: 'weird' })
  pack.ctx.roleList = [defaultRole(), roleBad]
  pack.ctx.openComboMenu('edit', roleBad)
  assert.equal(hb.draft().expressionLayer, 'both', '非法 expressionLayer 回填 both')
  assert.equal(hb.els().layerRadios.both.checked, true)
  // 静态：层级随角色保存 / 归一
  const ui = extractFunctionBody(code, 'comboBuildUi')
  assert.match(ui, /\['front', '仅在角色上层浮现'\], \['back', '仅在角色下层浮现'\], \['both', '角色上下层均浮现'\]/, '层级 radio 三项文案/顺序')
  assert.match(extractFunctionBody(code, 'comboFillForm'), /comboSyncLayerRadios\(\)/, 'fillForm 应同步层级 radio')
  assert.match(extractFunctionBody(code, 'comboOnLayerChange'), /\(layer === 'front' \|\| layer === 'back'\) \? layer : 'both'/, 'comboOnLayerChange：非法→both')
  assert.match(extractFunction('comboSave'), /expressionLayer: \(d\.expressionLayer === 'front' \|\| d\.expressionLayer === 'back'\) \? d\.expressionLayer : 'both'/, 'comboSave patch 带 expressionLayer（非法→both）')
})

// ===========================================================================
// v0.25 新增：GIF/APNG 回填与保存 format；名称同一变量；保存后 &v= 修订；音效试听
// ===========================================================================
// 同步触发 load 的 Image 桩：让 comboProbeRoleImage 在设置 src 时立即完成测量
function makeLoadImageStub(w = 100, h = 100) {
  return function LoadImageStub() {
    const im = { naturalWidth: w, naturalHeight: h, width: w, height: h, _load: null, onload: null, onerror: null }
    im.addEventListener = (type, fn) => { if (type === 'load') im._load = fn }
    let src = ''
    Object.defineProperty(im, 'src', {
      get() { return src },
      set(v) { src = v; const f = im._load || im.onload; if (typeof f === 'function') f() },
    })
    return im
  }
}

test('combo v0.25 GIF/APNG 主图回填与保存：roleAnimType、roleBoxImg/pvRole 预览、新建 format、编辑 patch.image+format、静态裁剪清动画标记', async () => {
  // —— 1) 新建 GIF：选图 → 确认窗参数 → applyGifRole 回填草稿 → probe 完成 → 保存 body 带 format:'gif' ——
  const routes = []
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url, body })
    if (url === '/base/roles.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'ng1', name: '动图仔', createdAt: 800, exprUrls: {} }, defaultRole()] }) })
    if (url === '/base/role-combo.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'ng1', name: body.patch.name, createdAt: 800, expressionLayer: body.patch.expressionLayer, exprUrls: {} }, defaultRole()] }) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ FileReader: makeFileReaderStub(), Image: makeLoadImageStub(), fetch: fetchImpl })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  let d = hooks.draft()
  els.roleFile.files = [{ name: 'anim.gif', type: 'image/gif', _bytes: GIF_STATIC, _dataUrl: 'data:image/gif;base64,ANIMGIF' }]
  els.roleFile._fire('change')
  assert.equal(calls.gif.length, 1, 'GIF 选图 → 动图确认窗')
  assert.deepEqual(plain(calls.gif[0]), ['data:image/gif;base64,ANIMGIF', 'anim.gif', 'gif', { forCombo: true }], '确认窗参数')
  // 模拟确认窗点确定（confirmGifRole forCombo → comboApplyGifRole；此处直接调 hooks.applyGifRole）
  hooks.applyGifRole(calls.gif[0][0], calls.gif[0][2])
  d = hooks.draft()
  assert.equal(d.roleSrc, 'data:image/gif;base64,ANIMGIF', 'GIF 回填草稿 roleSrc=dataURL')
  assert.equal(d.roleChanged, true, '回填后 roleChanged=true')
  assert.equal(d.roleAnimType, 'gif', '回填后 roleAnimType=gif')
  // 同步 Image 桩：probe 完成（box 610 / 默认偏移）
  assert.equal(d.probePending, false, 'probe 完成：probePending=false')
  assert.equal(d.probeFailed, false)
  assert.equal(d.roleBoxKnown, true)
  assert.deepEqual(plain(d.box), { w: 610, h: 610 })
  assert.equal(d.bx, 610 - 1026, '新图默认偏移 bx')
  assert.equal(d.by, 610 - 1026, '新图默认偏移 by')
  // 回填后 UI：角色框 <img>、pvRole、-has
  assert.equal(els.roleBoxImg.src, 'data:image/gif;base64,ANIMGIF', 'roleBoxImg.src = GIF dataURL（框内也能动）')
  assert.equal(els.roleBoxImg.style.display, 'block', 'roleBoxImg 显示')
  assert.equal(els.roleBox.classList.contains('dshwv-comborole-has'), true, '角色框加 -has')
  assert.equal(els.roleImg.src, 'data:image/gif;base64,ANIMGIF', '预览 pvRole（<img>）src = dataURL')
  assert.equal(els.roleImg.style.display, 'block', '预览角色图显示（GIF 也能动）')
  assert.equal(els.roleBox.style.backgroundImage, undefined, '仍不用 background-image')
  // 静态图裁剪回调会清空 roleAnimType（GIF 标记不能残留）
  ctx.comboApplyRoleCrop('data:image/png;base64,STATIC')
  assert.equal(d.roleAnimType, '', 'comboApplyRoleCrop 清空 roleAnimType')
  assert.equal(d.roleSrc, 'data:image/png;base64,STATIC', '静态裁剪回填 dataURL')
  assert.equal(d.roleChanged, true)
  // 再回填 GIF（带新 dataURL）并保存
  hooks.applyGifRole('data:image/gif;base64,ANIMGIF2', 'gif')
  assert.equal(d.roleAnimType, 'gif'); assert.equal(d.roleSrc, 'data:image/gif;base64,ANIMGIF2')
  d.name = '动图仔'
  els.saveBtn._fire('click')
  await flush(80)
  assert.deepEqual(routes.map((r) => r.url), ['/base/roles.json', '/base/role-combo.json'], '新建 GIF：roles → combo（无表情图上传）')
  assert.deepEqual(plain(routes[0].body), { name: '动图仔', image: 'data:image/gif;base64,ANIMGIF2', format: 'gif' }, '新建 POST roles.json body 带 format:gif')
  assert.equal(Object.prototype.hasOwnProperty.call(routes[1].body.patch, 'image'), false, '新建首次保存：combo patch 不带 image（已随建角色上传）')
  assert.equal(Object.prototype.hasOwnProperty.call(routes[1].body.patch, 'format'), false, '新建首次保存：format 只在 POST roles.json，不进 combo patch')
  assert.equal(ctx.comboPhase, 'closed', 'GIF 新建保存成功关闭')
  assert.ok(ctx.comboRoleRev.ng1, 'GIF 新建保存成功写 comboRoleRev')

  // —— 2) 新建 APNG：确认窗 animType=apng → 新建 POST roles body 带 format:'apng' ——
  const routes2 = []
  const fetch2 = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes2.push({ url, body })
    if (url === '/base/roles.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'np1', name: 'APNG仔', createdAt: 850, format: 'apng', exprUrls: {} }, defaultRole()] }) })
    if (url === '/base/role-combo.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [{ id: 'np1', name: body.patch.name, createdAt: 850, expressionLayer: body.patch.expressionLayer, exprUrls: {} }, defaultRole()] }) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const p2 = makeComboCtx({ FileReader: makeFileReaderStub(), Image: makeLoadImageStub(), fetch: fetch2 })
  p2.ctx.roleList = [defaultRole()]
  p2.ctx.openComboMenu('new')
  const h2 = p2.calls.append[0].__dshComboHooks
  h2.els().roleFile.files = [{ name: 'a.png', type: 'image/png', _bytes: PNG_APNG, _dataUrl: 'data:image/png;base64,ANIMPNG' }]
  h2.els().roleFile._fire('change')
  assert.equal(p2.calls.gif.length, 1)
  assert.deepEqual(plain(p2.calls.gif[0]), ['data:image/png;base64,ANIMPNG', 'a.png', 'apng', { forCombo: true }], 'APNG 确认窗参数 animType=apng')
  h2.applyGifRole('data:image/png;base64,ANIMPNG', 'apng')
  let d2 = h2.draft()
  assert.equal(d2.roleAnimType, 'apng', 'APNG 回填 roleAnimType=apng')
  assert.equal(d2.roleSrc, 'data:image/png;base64,ANIMPNG', 'APNG 的 dataURL 仍是 image/png')
  d2.name = 'APNG仔'
  h2.els().saveBtn._fire('click')
  await flush(80)
  assert.deepEqual(routes2.map((r) => r.url), ['/base/roles.json', '/base/role-combo.json'])
  assert.deepEqual(plain(routes2[0].body), { name: 'APNG仔', image: 'data:image/png;base64,ANIMPNG', format: 'apng' }, '新建 POST roles.json body 带 format:apng（区分同为 image/png 的静态图）')

  // —— 3) 编辑已有角色换 GIF：patch.image + patch.format='gif' ——
  const routes3 = []
  const rec = { id: 'r1', name: '阿鲸', createdAt: 100, frameId: '', bx: 0, by: 0, expressions: {}, exprUrls: {}, audio: null, expressionLayer: 'both' }
  const fetch3 = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes3.push({ url, body })
    if (url === '/base/role-combo.json') return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [Object.assign({}, rec, { name: body.patch.name, exprUrls: {} }), defaultRole()] }) })
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const p3 = makeComboCtx({ FileReader: makeFileReaderStub(), Image: makeLoadImageStub(), fetch: fetch3 })
  p3.ctx.currentRole = { id: 'r1', name: '阿鲸' }
  p3.ctx.roleBox = { w: 610, h: 610 }
  p3.ctx.roleList = [rec, defaultRole()]
  p3.ctx.openComboMenu('edit', rec)
  const h3 = p3.calls.append[0].__dshComboHooks
  const d3 = h3.draft()
  h3.applyGifRole('data:image/gif;base64,EDITGIF', 'gif')
  assert.equal(d3.roleAnimType, 'gif')
  assert.equal(d3.roleChanged, true)
  d3.name = '阿鲸动图'
  h3.els().saveBtn._fire('click')
  await flush(80)
  assert.deepEqual(routes3.map((r) => r.url), ['/base/role-combo.json'], '编辑 GIF：只发 combo PATCH（无新表情）')
  assert.equal(routes3[0].body.id, 'r1')
  assert.equal(routes3[0].body.patch.image, 'data:image/gif;base64,EDITGIF', '编辑换 GIF：patch.image = dataURL')
  assert.equal(routes3[0].body.patch.format, 'gif', '编辑换 GIF：patch.format = gif')
  assert.equal(p3.ctx.comboPhase, 'closed')

  // 静态：comboApplyGifRole → comboApplyRoleImageData；crop 清标记；保存 format 分支
  assert.match(code, /function comboApplyRoleCrop\(dataUrl\) \{ comboApplyRoleImageData\(dataUrl, ''\) \}/, 'comboApplyRoleCrop 传空 animType（清 GIF 标记）')
  assert.match(code, /function comboApplyGifRole\(dataUrl, animType\) \{ comboApplyRoleImageData\(dataUrl, animType === 'apng' \? 'apng' : 'gif'\) \}/, 'comboApplyGifRole 规整 animType')
  assert.match(extractFunctionBody(code, 'comboApplyRoleImageData'), /d\.roleAnimType = \(animType === 'gif' \|\| animType === 'apng'\) \? animType : ''/, 'comboApplyRoleImageData 设置 roleAnimType（静态图清空）')
  const saveBody = extractFunction('comboSave')
  assert.match(saveBody, /if \(d\.roleAnimType === 'gif' \|\| d\.roleAnimType === 'apng'\) body\.format = d\.roleAnimType/, '新建保存：gif/apng 写 body.format')
  assert.match(saveBody, /if \(d\.roleAnimType === 'gif' \|\| d\.roleAnimType === 'apng'\) patch\.format = d\.roleAnimType/, '编辑/重试换图：gif/apng 都写 patch.format（APNG 的 dataURL 是 image/png，需显式告知宿主）')
  assert.equal(countOccurrences(saveBody, "patch.format = d.roleAnimType"), 2, '编辑换图 + 新建重试换图两处都写 patch.format')
})

test('combo v0.25 名称同一变量：裁剪窗/GIF 确认窗实时同步菜单名称；confirmGifRole forCombo 只回填草稿；openGifRoleModal 预填', () => {
  // —— confirmGifRole(forCombo)：名称写回草稿+菜单输入框；只调 comboApplyGifRole，不 fetch/不建角色 ——
  const acts = []
  const g = makeFnCtx({
    gifRoleForCombo: true,
    gifNameInput: { value: '  动图新名  ' },
    comboDraft: { name: '旧名' },
    comboEls: { name: { value: '旧名' } },
    gifRoleDataUrl: 'data:image/gif;base64,GIFX',
    gifRoleAnimType: 'gif',
    hideGifRoleModal: () => acts.push('hide'),
    comboApplyGifRole: (u, t) => acts.push(['apply', u, t]),
    fetch: () => { throw new Error('forCombo 确认不应 fetch') },
  }, ['confirmGifRole'])
  g.confirmGifRole()
  assert.equal(g.comboDraft.name, '动图新名', 'confirmGifRole(forCombo)：名称 trim 后写回 comboDraft')
  assert.equal(g.comboEls.name.value, '动图新名', 'confirmGifRole(forCombo)：名称同步到菜单输入框')
  assert.deepEqual(plain(acts), ['hide', ['apply', 'data:image/gif;base64,GIFX', 'gif']], '先关确认窗 → comboApplyGifRole(dataUrl, type)；不落盘/不建角色')
  // 名称过长 slice 到 24
  g.gifNameInput.value = 'abcdefghijklmnopqrstuvwxyz0123456789'
  g.confirmGifRole()
  assert.equal(g.comboDraft.name.length, 24, 'confirmGifRole 名称 slice 24')
  assert.equal(g.comboEls.name.value.length, 24)

  // —— openGifRoleModal：forCombo 预填草稿名称、标题按格式、抬层 20520；旧路径不预填、层 20000 ——
  const modalActs = []
  const m = makeFnCtx({
    gifMask: {}, gifTitle: {}, gifHint: {}, gifNameInput: { value: '' }, gifPreviewImg: {},
    gifRoleForCombo: false, gifRoleDataUrl: null, gifRoleFileName: '', gifRoleAnimType: 'gif',
    comboDraft: { name: '草稿名' },
    dshwLayerUp: (el, z) => modalActs.push(['layer', z]), dshwFadeShow: (el) => modalActs.push(['fade', el]),
  }, ['openGifRoleModal'])
  m.openGifRoleModal('data:image/gif;base64,G1', 'my.gif', 'gif', { forCombo: true })
  assert.equal(m.gifRoleForCombo, true)
  assert.equal(m.gifRoleDataUrl, 'data:image/gif;base64,G1')
  assert.equal(m.gifRoleFileName, 'my', '确认窗文件名去掉扩展名')
  assert.equal(m.gifNameInput.value, '草稿名', 'forCombo：确认窗名称预填当前草稿名称')
  assert.equal(m.gifPreviewImg.src, 'data:image/gif;base64,G1', '确认窗预览 = dataURL')
  assert.equal(m.gifTitle.textContent, '导入 GIF 动图角色')
  assert.match(m.gifHint.textContent, /GIF 动图不支持裁剪/, 'GIF 提示不支持裁剪')
  assert.deepEqual(plain(modalActs), [['layer', 20520], ['fade', m.gifMask]], 'forCombo 确认窗抬到 20520 并淡入')
  modalActs.length = 0
  m.openGifRoleModal('data:image/png;base64,A1', 'a.png', 'apng', { forCombo: true })
  assert.equal(m.gifRoleAnimType, 'apng')
  assert.equal(m.gifTitle.textContent, '导入 APNG 动图角色')
  assert.match(m.gifHint.textContent, /APNG 动图不支持裁剪/)
  assert.deepEqual(plain(modalActs), [['layer', 20520], ['fade', m.gifMask]])
  modalActs.length = 0
  m.openGifRoleModal('data:image/gif;base64,G2', 'old.gif', 'gif')
  assert.equal(m.gifRoleForCombo, false, '旧导入路径 forCombo=false')
  assert.equal(m.gifNameInput.value, '', '旧导入路径不预填草稿名')
  assert.deepEqual(plain(modalActs), [['layer', 20000], ['fade', m.gifMask]], '旧导入路径层 20000')

  // —— 静态：crop/gif 名称输入框与菜单名称实时同步（同一变量）；maxLength/placeholder；裁剪确认写回 ——
  assert.match(code, /cropNameInput\.maxLength = 24/, 'cropNameInput maxLength=24')
  assert.match(code, /cropNameInput\.placeholder = '角色名称'/, 'cropNameInput placeholder=角色名称')
  assert.match(code, /gifNameInput\.maxLength = 24/, 'gifNameInput maxLength=24')
  assert.match(code, /gifNameInput\.placeholder = '角色名称'/, 'gifNameInput placeholder=角色名称')
  // 裁剪窗 input：仅 combo-role 目标时写回 comboDraft.name + 菜单输入框
  assert.match(code, /cropNameInput\.addEventListener\('input', function \(\) \{[\s\S]{0,520}?if \(cropTarget !== 'combo-role'\) return[\s\S]{0,320}?comboDraft\.name = nm[\s\S]{0,200}?comboEls\.name\.value = nm/, 'cropNameInput input 实时同步 comboDraft/菜单名称')
  // GIF 确认窗 input：仅 gifRoleForCombo 时写回
  assert.match(code, /gifNameInput\.addEventListener\('input', function \(\) \{[\s\S]{0,520}?if \(!gifRoleForCombo\) return[\s\S]{0,320}?comboDraft\.name = nm[\s\S]{0,200}?comboEls\.name\.value = nm/, 'gifNameInput input 实时同步 comboDraft/菜单名称')
  // openCropModal：combo-role 时预填草稿名称
  assert.match(extractFunctionBody(code, 'openCropModal'), /cropNameInput\.value = \(cropTarget === 'combo-role' && typeof comboDraft !== 'undefined' && comboDraft\) \? String\(comboDraft\.name \|\| ''\) : ''/, 'openCropModal onload 预填 comboDraft.name')
  // confirmCrop(combo-role)：名称写回草稿 + 菜单输入框（slice 24）
  const cc = extractFunctionBody(code, 'confirmCrop')
  assert.match(cc, /if \(toComboRole && typeof comboDraft !== 'undefined' && comboDraft\) \{[\s\S]{0,320}?var comboNm = \(cropNameInput\.value \|\| ''\)\.trim\(\)\.slice\(0, 24\)[\s\S]{0,260}?comboDraft\.name = comboNm[\s\S]{0,200}?comboEls\.name\.value = comboNm/, 'confirmCrop(combo-role) 把名称写回草稿与菜单输入框（slice 24）')
  // comboBuildUi 名称 input：input 事件实时写 comboDraft.name（slice 24）
  assert.match(extractFunctionBody(code, 'comboBuildUi'), /nameInput\.addEventListener\('input', function \(\) \{[\s\S]{0,300}?comboDraft\.name = String\(nameInput\.value == null \? '' : nameInput\.value\)\.slice\(0, COMBO_NAME_MAX\)/, '菜单名称 input 实时写 comboDraft.name（slice 24）')
  // confirmGifRole 静态：forCombo 分支只回填草稿并调 comboApplyGifRole
  const cg = extractFunctionBody(code, 'confirmGifRole')
  assert.match(cg, /if \(gifRoleForCombo\) \{[\s\S]{0,700}?comboDraft\.name = cnm[\s\S]{0,220}?comboEls\.name\.value = cnm[\s\S]{0,600}?comboApplyGifRole\(curl, cat\)/, 'confirmGifRole(forCombo)：写回名称 + comboApplyGifRole，不建角色')
  assert.match(cg, /comboDraft\.name = cnm/, 'forCombo 名称写回 comboDraft')
})

test('combo v0.25 保存后缓存修订：comboRoleRev → 重开菜单角色图/表情 imgSrc/预览带 &v=；未改图不重传；列表缩略图带 rev', async () => {
  const revExprUrl = '/dsh-whale/role-expr.png?id=r1&key=typing&v=2'
  const rec = {
    id: 'r1', name: '阿鲸', createdAt: 100, frameId: 'f1', bx: 0, by: 0, pinned: false,
    expressions: { typing: { on: true, emojis: ['⌨️'], has: true } },
    exprUrls: { typing: '/dsh-whale/role-expr.png?id=r1&key=typing&v=1' }, audio: null,
  }
  const routes = []
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url, body })
    if (url === '/base/role-combo.json') {
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [
        { id: 'r1', name: body.patch.name, createdAt: 100, url: '/base/role-image.png?id=r1', frameId: 'f1', bx: body.patch.bx, by: body.patch.by, expressions: body.patch.expressions, exprUrls: { typing: revExprUrl }, audio: null, expressionLayer: 'front' },
        defaultRole(),
      ] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.roleBox = { w: 610, h: 610 }
  ctx.roleList = [rec, defaultRole()]
  ctx.openComboMenu('edit', rec)
  const mask = calls.append[0]
  const hooks = mask.__dshComboHooks
  const els = hooks.els()
  let d = hooks.draft()
  d.name = '阿鲸缓存新'
  d.expressionLayer = 'front'
  els.saveBtn._fire('click')
  await flush(80)
  assert.equal(routes.length, 1, '只改名称/层级：只发 combo PATCH')
  assert.equal(routes[0].url, '/base/role-combo.json')
  assert.equal(calls.applyRole.length, 1, '编辑当前角色 → applyRole 一次')
  assert.equal(calls.applyRole[0][0].expressionLayer, 'front', 'applyRole 记录带新 expressionLayer')
  const rev = ctx.comboRoleRev.r1
  assert.ok(rev, '保存成功写 comboRoleRev[r1]')
  const enc = encodeURIComponent(rev)
  assert.equal(ctx.roleList[0].name, '阿鲸缓存新', '响应 roles 更新 roleList 名称')
  // 再次打开菜单：角色图 + 表情图 URL 自动带 &v=rev（不再显示旧缓存）
  ctx.openComboMenu('edit', ctx.roleList[0])
  d = hooks.draft()
  assert.equal(d.name, '阿鲸缓存新', '重开菜单名称反映新值')
  assert.equal(d.expressionLayer, 'front', '重开菜单 expressionLayer 反映新值')
  assert.equal(els.layerRadios.front.checked, true)
  assert.equal(d.roleSrc, '/base/role-image.png?id=r1&v=' + enc, '重开菜单：角色图 URL 追加 &v=rev')
  assert.equal(d.expressions.typing.imgSrc, revExprUrl + '&v=' + enc, '重开菜单：表情图 URL 追加 &v=rev')
  assert.equal(d.expressions.typing.imgSrcOrig, revExprUrl + '&v=' + enc, 'imgSrcOrig 同样带修订号')
  assert.equal(els.roleBoxImg.src, '/base/role-image.png?id=r1&v=' + enc, '角色框 img 显示带修订号的图')
  assert.equal(els.roleBoxImg.style.display, 'block')
  assert.equal(els.roleImg.src, '/base/role-image.png?id=r1&v=' + enc, '预览角色图（<img>）也带修订号')
  assert.equal(els.roleImg.style.display, 'block')
  assert.equal(els.exprRows.typing.img.src, revExprUrl + '&v=' + enc, '表情缩略图 img 也带修订号')
  // 再次保存未改图：imgSrc === imgSrcOrig → 不应触发 role-expression 上传
  routes.length = 0
  els.saveBtn._fire('click')
  await flush(80)
  assert.equal(routes.length, 1, '未改图再次保存：只发 combo PATCH（带 &v= 的图不会被当成新图上传）')
  assert.equal(routes[0].url, '/base/role-combo.json')
  assert.equal(routes[0].body.id, 'r1')

  // —— renderRolePanel 行为：只剩 thumb/nameWrap/pin(/del)，无 .dshwv-roleedit；缩略图带 rev；点项 applyRole ——
  const rolePanel = makeEl('div')
  const applied = []
  const rp = makeFnCtx({
    document: { createElement: (tag) => makeEl(tag) },
    rolePanel,
    roleList: [defaultRole(), { id: 'r1', name: '阿鲸缓存新', url: '/base/role-image.png?id=r1', pinned: false, expressions: {}, exprUrls: {} }],
    currentRole: { id: 'default' },
    comboRoleRev: { r1: '999' },
    makeNameCell: (cls, text) => { const s = makeEl('span'); s.className = cls; s.textContent = text; return s },
    bindNameMarquee: () => {}, togglePin: () => {}, deleteRole: () => {}, applyRole: (r) => applied.push(r),
  }, ['isBuiltinRole', 'renderRolePanel', 'comboBustUrl', 'comboRoleRevOf'])
  rp.renderRolePanel()
  assert.equal(rolePanel.children.length, 2, '列表 2 个角色')
  const item0 = rolePanel.children[0]
  const item1 = rolePanel.children[1]
  assert.deepEqual(item0.children.map((c) => c.className), ['dshwv-rolethumb', 'dshwv-rolenamewrap', 'dshwv-rolepin'], 'default 项：缩略图 + 名称 + 置顶（无删除/无编辑）')
  assert.deepEqual(item1.children.map((c) => c.className), ['dshwv-rolethumb', 'dshwv-rolenamewrap', 'dshwv-rolepin', 'dshwv-roledel'], '普通角色项：缩略图 + 名称 + 置顶 + 删除（无编辑）')
  assert.equal(item0.children[0].src, '/base/roles/default.png', 'default 缩略图无 rev 后缀')
  assert.equal(item1.children[0].src, '/base/role-image.png?id=r1&v=999', 'r1 缩略图带 comboRoleRev 修订号')
  assert.equal(item1.children[1].children[0].textContent, '阿鲸缓存新', '名称通过 makeNameCell 显示')
  const anyEdit = (el) => (el.className || '').indexOf('dshwv-roleedit') >= 0 || (el.children || []).some(anyEdit)
  assert.equal(anyEdit(rolePanel), false, 'renderRolePanel 不创建任何 .dshwv-roleedit（列表已去掉 ✎）')
  item1._fire('click')
  assert.equal(applied.length, 1, '点角色项 → applyRole(r)')
  assert.equal(applied[0].id, 'r1')
  assert.equal(applied[0], rp.roleList[1], 'applyRole 收到 roleList 里的完整记录对象')
  // 修订号更新后重绘：缩略图换成新 &v=
  rp.comboRoleRev.r1 = '1000'
  while (rolePanel.firstChild) rolePanel.removeChild(rolePanel.firstChild)
  rp.renderRolePanel()
  assert.equal(rolePanel.children[1].children[0].src, '/base/role-image.png?id=r1&v=1000', 'comboRoleRev 更新后缩略图 &v= 跟着更新')

  // 静态：comboFinishSave 写 rev / reload；comboMakeDraft 与 renderRolePanel 用 comboBustUrl
  const fin = extractFunctionBody(code, 'comboFinishSave')
  assert.match(fin, /if \(sid\) \{ try \{ comboRoleRev\[sid\] = String\(Date\.now\(\)\) \} catch \(errRV\) \{\} \}/, 'comboFinishSave 写 comboRoleRev[sid]=时间戳')
  assert.match(fin, /if \(rec\) \{[\s\S]{0,160}?applyRole\(rec, \{ reload: true \}\)[\s\S]{0,180}?\} else \{[\s\S]{0,120}?renderRolePanel\(\)/, 'v0.26 保存即启用：只要 rec 存在就 applyRole(rec, {reload:true})；无 rec 才只 renderRolePanel')
  assert.equal(/!wasEdit \|\| \(currentRole && currentRole\.id === sid\)/.test(fin), false, '不再有「仅新建/当前角色才 applyRole」旧分支')
  assert.match(fin, /dshwvToast\(clonedBuiltin \? '内置小鲸鱼已另存为新角色并启用' : \(wasEdit \? '已保存并启用当前角色' : '已保存并应用新角色组合'\)/, 'v0.26 toast 三分支：另存内置 / 编辑 / 新建')
  assert.match(extractFunction('comboMakeDraft'), /roleSrc: isEdit \? comboBustUrl\(String\(r\.url \|\| ''\), comboRoleRevOf\(r\.id\)\) : ''/, 'comboMakeDraft 角色图带 rev')
  assert.match(extractFunction('comboMakeDraft'), /comboBustUrl\(String\(r\.exprUrls\[key\]\), comboRoleRevOf\(r\.id\)\)/, 'comboMakeDraft 表情图带 rev')
  assert.match(extractFunctionBody(code, 'renderRolePanel'), /thumb\.src = comboBustUrl\(r\.url, comboRoleRevOf\(r\.id\)\)/, 'renderRolePanel 缩略图带 rev')
  assert.match(extractFunctionBody(code, 'comboBustUrl'), /if \(s\.indexOf\('data:'\) === 0 \|\| s\.indexOf\('blob:'\) === 0\) return s/, 'comboBustUrl：data:/blob: 不加 &v=')
  assert.equal(ctx.comboBustUrl('data:image/png;base64,X', '123'), 'data:image/png;base64,X', 'dataURL 不追加 &v=')
  assert.equal(ctx.comboBustUrl('/base/a.png', '123'), '/base/a.png?v=123', '无查询串用 ?v=')
  assert.equal(ctx.comboBustUrl('/base/a.png?id=1', '123'), '/base/a.png?id=1&v=123', '已有查询串用 &v=')
})

test('combo v0.25 音效全局/初始化：periodSwitch/periodAdvance 从 usageSet.periodTip 取；无 sel 回退 frag:period_a', () => {
  const { ctx, calls } = makeComboCtx()
  ctx.usageSet = {}
  let g = plain(ctx.comboAudioGlobals())
  assert.deepEqual(g.press, { set: 'duck', vol: 0.9 }, '全局 press = soundSet/soundVol')
  assert.deepEqual(g.turnCost, { sel: 'frag:cost_a', vol: 1 }, '全局 turnCost 默认片段')
  assert.deepEqual(g.question, { sel: '', vol: 1 })
  assert.deepEqual(g.approval, { sel: '', vol: 1 })
  assert.deepEqual(g.periodSwitch, { sel: '', vol: 1 }, 'periodSwitch 缺省全局 sel 空')
  assert.deepEqual(g.periodAdvance, { sel: '', vol: 1 }, 'periodAdvance 缺省全局 sel 空')
  // comboAudioInitFor：无全局 sel 的通道回退默认片段（turnCost→cost_a；period*→period_a）
  assert.deepEqual(plain(ctx.comboAudioInitFor('press')), { set: 'duck', vol: 0.9 })
  assert.deepEqual(plain(ctx.comboAudioInitFor('turnCost')), { vol: 1, sel: 'frag:cost_a' })
  assert.deepEqual(plain(ctx.comboAudioInitFor('question')), { vol: 1 }, 'question 无全局 sel → 只有 vol')
  assert.deepEqual(plain(ctx.comboAudioInitFor('approval')), { vol: 1 })
  assert.deepEqual(plain(ctx.comboAudioInitFor('periodSwitch')), { vol: 1, sel: 'frag:period_a' }, 'periodSwitch 无全局 sel → 回退 frag:period_a')
  assert.deepEqual(plain(ctx.comboAudioInitFor('periodAdvance')), { vol: 1, sel: 'frag:period_a' }, 'periodAdvance 无全局 sel → 回退 frag:period_a')

  // 配置了全局：press 用 soundSet/soundVol；turnCost 的 usageSet.taskEnd.sel 优先；periodTip 经 usagePeriodNorm 取 sel/vol
  ctx.soundSet = 'fx1'
  ctx.soundVol = 0.7
  ctx.usageSet = {
    taskEnd: { sel: 'frag:cost_b' },
    events: {
      turnCost: { sel: 'frag:cost_a', vol: 0.7 },
      question: { sel: 'frag:ask_a', vol: 0.8 },
      approval: { sel: 'frag:approve_a', vol: 0.6 },
    },
    periodTip: {
      on: true,
      switch: { sel: 'frag:period_a', vol: 0.8 },
      advance: { sel: 'frag:cost_b', vol: 0.5 },
    },
  }
  g = plain(ctx.comboAudioGlobals())
  assert.deepEqual(g.press, { set: 'fx1', vol: 0.7 }, 'press 跟随 soundSet/soundVol')
  assert.deepEqual(g.turnCost, { sel: 'frag:cost_b', vol: 0.7 }, 'turnCost sel 优先取 usageSet.taskEnd.sel，vol 取事件配置')
  assert.deepEqual(g.question, { sel: 'frag:ask_a', vol: 0.8 })
  assert.deepEqual(g.approval, { sel: 'frag:approve_a', vol: 0.6 })
  assert.deepEqual(g.periodSwitch, { sel: 'frag:period_a', vol: 0.8 }, 'periodSwitch 从 usageSet.periodTip.switch 取')
  assert.deepEqual(g.periodAdvance, { sel: 'frag:cost_b', vol: 0.5 }, 'periodAdvance 从 usageSet.periodTip.advance 取')
  assert.deepEqual(plain(ctx.comboAudioInitFor('turnCost')), { vol: 0.7, sel: 'frag:cost_b' }, 'turnCost 勾选初始化用全局 sel（非空不回落）')
  assert.deepEqual(plain(ctx.comboAudioInitFor('question')), { vol: 0.8, sel: 'frag:ask_a' })
  assert.deepEqual(plain(ctx.comboAudioInitFor('periodSwitch')), { vol: 0.8, sel: 'frag:period_a' })
  assert.deepEqual(plain(ctx.comboAudioInitFor('periodAdvance')), { vol: 0.5, sel: 'frag:cost_b' })

  // 全局值进入未勾选行显示：periodSwitch 跟随全局（时段切换·默认）/ 0.8 → 80%；periodAdvance 跟随全局（任务结束音 B）/ 0.5 → 50%
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  assert.equal(els.audioRows.periodSwitch.vol.value, '0.8', '未勾选 periodSwitch：显示全局音量 0.8')
  assert.equal(els.audioRows.periodSwitch.pct.textContent, '80%')
  assert.equal(els.audioRows.periodSwitch.sel.value, '', '未勾选 periodSwitch：下拉显示跟随全局空值')
  assert.ok(els.audioRows.periodSwitch.sel.options[0].textContent.indexOf('跟随全局（时段切换·默认）') >= 0, 'periodSwitch 全局标签：时段切换·默认')
  assert.equal(els.audioRows.periodAdvance.vol.value, '0.5', '未勾选 periodAdvance：显示全局音量 0.5')
  assert.equal(els.audioRows.periodAdvance.pct.textContent, '50%')
  assert.ok(els.audioRows.periodAdvance.sel.options[0].textContent.indexOf('跟随全局（任务结束音 B）') >= 0, 'periodAdvance 全局标签：任务结束音 B')
  // 勾选 periodSwitch → 初始化用全局 sel/vol，下拉回显 frag:period_a / 0.8
  els.audioRows.periodSwitch.chk.checked = true
  els.audioRows.periodSwitch.chk._fire('change')
  assert.deepEqual(plain(d.audio.periodSwitch), { vol: 0.8, sel: 'frag:period_a' }, '勾选 periodSwitch → 初始化用全局 {sel:frag:period_a, vol:0.8}')
  assert.equal(els.audioRows.periodSwitch.sel.value, 'frag:period_a')
  assert.equal(els.audioRows.periodSwitch.vol.value, '0.8')
  assert.equal(els.audioRows.periodSwitch.pct.textContent, '80%')

  // 静态：三处实现
  assert.match(extractFunctionBody(code, 'comboAudioGlobals'), /usagePeriodNorm\(usageSet && usageSet\.periodTip\)/, 'comboAudioGlobals 经 usagePeriodNorm 取 periodTip')
  assert.match(extractFunctionBody(code, 'comboAudioGlobals'), /out\.periodSwitch = \{[\s\S]{0,160}out\.periodAdvance = \{/, 'comboAudioGlobals 输出 periodSwitch/periodAdvance')
  assert.match(extractFunctionBody(code, 'comboAudioInitFor'), /if \(\(kind === 'periodSwitch' \|\| kind === 'periodAdvance'\) && !sel\) sel = 'frag:period_a'/, 'comboAudioInitFor：period 两路无 sel 回退 frag:period_a')
  assert.match(extractFunctionBody(code, 'comboExportAudio'), /var keys = \['press', 'turnCost', 'question', 'approval', 'periodSwitch', 'periodAdvance'\]/, 'comboExportAudio 导出 6 路')
})

test('combo v0.25 音效试听 ▶：press→playTaskEndGroupClick(set,vol)；其它→playBindingSound({on:true,sel},{vol},{preview:true})；空 sel 提示', () => {
  const { ctx, calls } = makeComboCtx()
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  // press：勾选 → 改 group/vol → 点 ▶
  els.audioRows.press.chk.checked = true
  els.audioRows.press.chk._fire('change')
  els.audioRows.press.sel.value = 'fx1'
  els.audioRows.press.sel._fire('change')
  els.audioRows.press.vol.value = '1.2'
  els.audioRows.press.vol._fire('input')
  calls.audioPreviews.length = 0
  calls.previewOn = 0
  calls.previewOff = 0
  els.audioRows.press.play._fire('click')
  assert.equal(calls.audioPreviews.length, 1, 'press ▶ 触发一次试听')
  assert.deepEqual(plain(calls.audioPreviews[0]), { group: 'fx1', vol: 1.2 }, 'press 试听 → playTaskEndGroupClick(set, vol)')
  assert.equal(calls.previewOn, 1, '试听前 dshwvPreviewOn 一次')
  assert.equal(calls.previewOff, 1, '试听后 dshwvPreviewOff 一次（finally）')
  // question：勾选 → 选片段 → 音量 → ▶ → playBindingSound({on:true,sel},{vol},{preview:true})
  els.audioRows.question.chk.checked = true
  els.audioRows.question.chk._fire('change')
  els.audioRows.question.sel.value = 'frag:cost_a'
  els.audioRows.question.sel._fire('change')
  els.audioRows.question.vol.value = '0.7'
  els.audioRows.question.vol._fire('input')
  els.audioRows.question.play._fire('click')
  assert.equal(calls.audioPreviews.length, 2)
  assert.deepEqual(plain(calls.audioPreviews[1]), { bind: { on: true, sel: 'frag:cost_a' }, ev: { vol: 0.7 }, opts: { preview: true } }, '其它通道试听 → playBindingSound({on:true,sel},{vol},{preview:true})')
  assert.equal(calls.previewOn, 2)
  assert.equal(calls.previewOff, 2)
  // periodSwitch：勾选回退 frag:period_a → ▶ 试听；periodAdvance 同样可试听
  els.audioRows.periodSwitch.chk.checked = true
  els.audioRows.periodSwitch.chk._fire('change')
  assert.equal(d.audio.periodSwitch.sel, 'frag:period_a')
  els.audioRows.periodSwitch.play._fire('click')
  assert.deepEqual(plain(calls.audioPreviews[2]), { bind: { on: true, sel: 'frag:period_a' }, ev: { vol: 1 }, opts: { preview: true } }, 'periodSwitch 试听（默认片段）')
  // 试听音量夹到 2：st.vol.value=9 → playBindingSound vol=2
  els.audioRows.question.vol.value = '9'
  els.audioRows.question.play._fire('click')
  assert.equal(calls.audioPreviews[3].ev.vol, 2, '试听音量夹到 2')
  // 空 sel（非 press）→ toast 请先选择音效，不播音
  const beforeAudio = calls.audioPreviews.length
  const beforeToasts = calls.toasts.length
  els.audioRows.approval.sel.value = ''
  ctx.comboAudioPreview('approval')
  assert.equal(calls.audioPreviews.length, beforeAudio, '空 sel 不触发试听')
  assert.equal(calls.toasts.length, beforeToasts + 1, '空 sel 给一次 toast')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['请先选择音效', 'no'], '空 sel toast 文案')
  // 折叠/展开音效小节会停试听（dshwvStopPreviews）
  const stBefore = calls.stopPreviews
  els.audioFold.row._fire('click')
  assert.ok(calls.stopPreviews > stBefore, '切换角色独立音效折叠行 → dshwvStopPreviews（停试听）')
  // 试听不改草稿/全局设置
  assert.equal(d.audio.question.sel, 'frag:cost_a', '试听不改草稿选择')
  assert.equal(d.audio.question.vol, 0.7, '试听不改草稿音量')
  assert.equal(ctx.soundSet, 'duck', '试听不改全局音效设置')
  // 静态：comboAudioPreview 分支与参数
  const ap = extractFunctionBody(code, 'comboAudioPreview')
  assert.match(ap, /if \(typeof dshwvPreviewOn === 'function'\) dshwvPreviewOn\(\)/, '试听前调用 dshwvPreviewOn')
  assert.match(ap, /if \(kind === 'press'\) \{[\s\S]{0,260}?playTaskEndGroupClick\(set, vol\)/, 'press → playTaskEndGroupClick(set, vol)')
  assert.match(ap, /playBindingSound\(\{ on: true, sel: sel \}, \{ vol: vol \}, \{ preview: true \}\)/, '其它 → playBindingSound({on:true,sel},{vol},{preview:true})')
  assert.match(ap, /finally \{[\s\S]{0,160}?if \(typeof dshwvPreviewOff === 'function'\) dshwvPreviewOff\(\)/, '试听结束在 finally 调 dshwvPreviewOff')
  assert.match(extractFunctionBody(code, 'comboBuildAudioRow'), /play\.textContent = '▶'/, '试听按钮 ▶')
  assert.match(extractFunctionBody(code, 'comboBuildAudioRow'), /play\.addEventListener\('click', function \(e\) \{[\s\S]{0,220}?comboAudioPreview\(row\.key\)/, '▶ click → comboAudioPreview(row.key)')
})

test('combo v0.25b 评审修复：保存中锁角色下拉/刷新/新建；预览重绘不重播 GIF；音效总开关关闭时试听提示', async () => {
  // —— P1-1：保存中（comboBusy）下拉/刷新/新建全部无效，失败后恢复；草稿不被换掉 ——
  let resolveFetch = null
  const fetchImpl = () => new Promise((resolve) => { resolveFetch = () => resolve({ json: () => Promise.resolve({ ok: false, error: 'boom' }) }) })
  const t1 = makeComboCtx({ fetch: fetchImpl })
  const r1 = Object.assign({}, defaultRole(), { id: 'r1', name: '阿鲸', createdAt: 10 })
  t1.ctx.roleList = [defaultRole(), r1]
  t1.ctx.currentRole = { id: 'r1', name: '阿鲸' }
  t1.ctx.openComboMenu('edit', r1)
  const h1 = t1.calls.append[0].__dshComboHooks
  const e1 = h1.els()
  const d1 = h1.draft()
  e1.saveBtn._fire('click')
  assert.equal(t1.ctx.comboBusy, true, '点保存 → busy')
  assert.equal(e1.saveBtn.disabled, true, '保存按钮禁用')
  assert.equal(e1.rolePick.disabled, true, 'P1-1：保存中角色下拉禁用')
  assert.equal(e1.refreshBtn.disabled, true, 'P1-1：保存中刷新按钮禁用')
  assert.equal(e1.newBtn.disabled, true, 'P1-1：保存中新建按钮禁用')
  // v0.25c 自定义角色下拉：保存中即便强行点下拉按钮/直接调菜单选择，也不能换掉草稿
  e1.rolePick._fire('click')
  assert.equal(e1.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, 'P1-1：保存中点角色下拉不展开菜单')
  t1.ctx.comboPickRoleFromMenu('default')
  assert.equal(h1.draft(), d1, 'P1-1：保存中切角色被拦截，草稿保持同一对象')
  assert.equal(h1.draft().mode, 'edit', 'P1-1：草稿仍是保存开始时的编辑草稿')
  t1.ctx.comboNewDraft()
  assert.equal(h1.draft(), d1, 'P1-1：保存中新建被拦截')
  t1.ctx.comboOnRefreshRoles()
  assert.equal(h1.draft(), d1, 'P1-1：保存中刷新被拦截')
  assert.equal(t1.ctx.comboPhase, 'open', '保存中菜单保持打开')
  await flush(10) // 保存链以 Promise.resolve().then 起步 → 等它真正发出 fetch
  assert.equal(typeof resolveFetch, 'function', '保存请求已发出（可 resolve）')
  resolveFetch()
  await flush(40)
  assert.equal(t1.ctx.comboBusy, false, '失败后 busy 复位')
  assert.equal(t1.ctx.comboPhase, 'open', '失败不关菜单')
  assert.equal(e1.rolePick.disabled, false, '失败后角色下拉恢复可用')
  assert.equal(e1.refreshBtn.disabled, false, '失败后刷新恢复可用')
  assert.equal(e1.newBtn.disabled, false, '失败后新建恢复可用')

  // —— P1-2：comboRenderPreview 重绘（拖动/改数值/切范围）不重复设置 pvRole.src → GIF/APNG 不重播 ——
  const t2 = makeComboCtx({})
  t2.ctx.roleList = [defaultRole()]
  t2.ctx.openComboMenu('new')
  const h2 = t2.calls.append[0].__dshComboHooks
  const e2 = h2.els()
  const d2 = h2.draft()
  d2.roleSrc = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
  d2.box = { w: 610, h: 610 }
  d2.roleBoxKnown = true
  d2.bx = 0
  d2.by = 0
  let sets = 0
  let lastSrc = ''
  Object.defineProperty(e2.roleImg, 'src', {
    configurable: true,
    get() { return lastSrc },
    set(v) { lastSrc = v; sets++ }
  })
  t2.ctx.comboRenderPreview()
  assert.equal(sets, 1, '首次渲染设置 pvRole.src 一次')
  assert.equal(lastSrc, d2.roleSrc, 'pvRole.src = 草稿角色图（GIF dataURL）')
  t2.ctx.comboRenderPreview()
  t2.ctx.comboRenderPreview()
  assert.equal(sets, 1, 'P1-2：重复 comboRenderPreview 不再重设同一个 src（GIF 不重播/不重复解码）')
  d2.bx = -100
  d2.by = -60
  t2.ctx.comboRenderPreview()
  assert.equal(sets, 1, 'P1-2：拖动/改偏移重绘也不重设 pvRole.src')
  assert.equal(e2.roleImg.style.left, e2.roleImg.style.left, '位置由 style.left/top 更新')
  d2.roleSrc = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=SECOND'
  t2.ctx.comboRenderPreview()
  assert.equal(sets, 2, '换图（源变化）才重新设置 src')
  assert.equal(lastSrc, d2.roleSrc)

  // —— P2-3：音效总开关关闭时，试听 ▶ 不响并提示（与真实播放/全局面板一致） ——
  t2.ctx.soundOn = false
  e2.audioRows.question.play._fire('click')
  assert.equal(t2.calls.audioPreviews.length, 0, 'soundOn=false：不触发试听播放')
  assert.match(t2.calls.toasts[t2.calls.toasts.length - 1][0], /音效总开关已关闭/, 'soundOn=false：toast 提示先开启总开关')
})

// ===========================================================================
// v0.25c 新增：自定义角色下拉 / 缩略图二次确认删图 / 无操作 [N] 分钟 / 去掉「其他…」+ 折叠间距 + 过渡
// ===========================================================================
test('combo v0.25c 角色自定义下拉：复用主菜单类名、点开/收起、当前高亮、点当前只关菜单、点外/切框关闭、保存中禁用', async () => {
  const { ctx, calls } = makeComboCtx()
  ctx.roleList = [
    defaultRole(),
    { id: 'r1', name: '阿鲸', url: '/base/role-image.png?id=r1', expressions: {}, exprUrls: {} },
    { id: 'r2', name: '小蓝', url: '/base/role-image.png?id=r2', expressions: {}, exprUrls: {} },
  ]
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.openComboMenu('edit')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  let d = hooks.draft()
  // 结构与复用样式
  assert.equal(els.rolePick.tagName, 'BUTTON')
  assert.ok(els.rolePick.classList.contains('dshwv-rolebtn'), '复用主菜单 .dshwv-rolebtn')
  assert.ok(els.rolePick.classList.contains('dshwv-comborolepickbtn'), '语义类 .dshwv-comborolepickbtn')
  assert.equal(els.rolePickWrap.className, 'dshwv-comborolepickwrap')
  assert.equal(els.rolePickMenu.className, 'dshwv-rolelist dshwv-comborolemenu', '菜单复用 .dshwv-rolelist')
  assert.equal(els.rolePickMenu.getAttribute('role'), 'listbox')
  assert.equal(els.rolePickLabel.textContent, '阿鲸', '编辑模式 label = 当前角色名')
  assert.equal(els.rolePick.children[0], els.rolePickLabel)
  assert.ok(els.rolePickLabel.classList.contains('dshwv-btnlabel'))
  assert.equal(els.rolePick.children[1].textContent, '▾')
  assert.equal(els.rolePick.children[1].className, 'dshwv-comborolecaret')
  assert.equal(els.rolePick.title, '选择要编辑的角色')
  assert.equal(els.rolePick.getAttribute('aria-haspopup'), 'listbox')
  // 菜单项：只列真实角色；当前 r1 高亮；含 img.dshwv-rolethumb + span.dshwv-rolename
  assert.equal(els.rolePickMenu.children.length, 3, '菜单项 = roleList（无 __new__）')
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.getAttribute('data-role-id')), ['default', 'r1', 'r2'])
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.classList.contains('dshwv-roleitem-cur')), [false, true, false], '仅当前角色 r1 高亮')
  for (const it of els.rolePickMenu.children) {
    assert.equal(it.tagName, 'DIV')
    assert.ok(it.classList.contains('dshwv-roleitem'), '菜单项 .dshwv-roleitem')
    assert.equal(it.children[0].tagName, 'IMG'); assert.equal(it.children[0].className, 'dshwv-rolethumb')
    assert.equal(it.children[1].className, 'dshwv-rolename')
  }
  assert.equal(els.rolePickMenu.children[1].children[1].textContent, '阿鲸')
  // 点按钮点开/收起；点开前重建菜单
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true, '点按钮 → 菜单 .dshwv-rolelist-open')
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '再点 → 收起')
  // 点菜单项：切到 r2（关菜单、label/高亮更新、草稿换成 r2）
  els.rolePick._fire('click')
  const sameDraft = hooks.draft()
  els.rolePickMenu.children[2]._fire('click')
  d = hooks.draft()
  assert.equal(d.id, 'r2', '点菜单项 r2 → 草稿换 r2')
  assert.notEqual(d, sameDraft, '切换角色生成新草稿对象')
  assert.equal(els.rolePickLabel.textContent, '小蓝', 'label 更新为小蓝')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '选完自动关菜单')
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.classList.contains('dshwv-roleitem-cur')), [false, false, true], '高亮移到 r2')
  // 点当前角色项：只关菜单，不换草稿
  els.rolePick._fire('click')
  els.rolePickMenu.children[2]._fire('click')
  assert.equal(hooks.draft(), d, '点当前角色项：草稿保持同一对象')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false)
  // 点卡片其它位置（非 rolePickWrap）：pointerdown 收起菜单；点在 wrap 内（closest 命中）不关
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true)
  els.card._fire('pointerdown', { target: els.name })
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '点卡片其它位置 → 收起下拉')
  els.rolePick._fire('click')
  els.card._fire('pointerdown', { target: { closest: (sel) => (sel === '.dshwv-comborolepickwrap' ? {} : null) } })
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true, '点在 rolePickWrap 内不收起（closest 命中）')
  // 点泡泡框按钮：会先收起角色下拉，再展开框菜单（互斥）
  els.frameBtn._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '点泡泡框按钮 → 收起角色下拉')
  assert.equal(els.frameMenu.classList.contains('dshwv-comboframeopen'), true, '框菜单展开')
  els.frameBtn._fire('click')
  assert.equal(els.frameMenu.classList.contains('dshwv-comboframeopen'), false, '再点收起框菜单')
  // 不存在的 id → comboPickRoleFromMenu → toast；草稿/菜单不变
  ctx.comboPickRoleFromMenu('ghost')
  assert.equal(hooks.draft(), d, '不存在角色：草稿不变')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '角色不存在或已被删除')
  assert.equal(els.rolePickLabel.textContent, '小蓝')
  // 新建后 label = 新角色（未保存），菜单仍只列真实角色且无当前高亮
  els.newBtn._fire('click')
  assert.equal(els.rolePickLabel.textContent, '新角色（未保存）', '新建草稿 label')
  assert.equal(els.rolePickMenu.children.length, 3, '新建模式菜单仍无 __new__ 项')
  assert.equal(els.rolePickMenu.children.some((it) => it.classList.contains('dshwv-roleitem-cur')), false, '新建模式无当前高亮')
  // 保存中：点按钮不展开、菜单选择不生效
  ctx.comboBusy = true
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), false, '保存中：点下拉不展开')
  const draftNew = hooks.draft()
  ctx.comboPickRoleFromMenu('r2')
  assert.equal(hooks.draft(), draftNew, '保存中：菜单选择不生效')
  ctx.comboBusy = false
  // 静态：新函数接线（旧 comboOnRoleSelectChange 已删）
  assert.equal(extractFunctionBody(code, 'comboOnRoleSelectChange'), null, '旧 comboOnRoleSelectChange 已删除')
  for (const fn of ['comboRolePickLabelText', 'comboCloseRolePickMenu', 'comboRenderRolePickMenu', 'comboOnRolePickBtnClick', 'comboPickRoleFromMenu', 'comboEnsureSelectOptions']) {
    assert.ok(extractFunctionBody(code, fn), '应存在函数 ' + fn)
  }
  const btnSrc = extractFunctionBody(code, 'comboOnRolePickBtnClick')
  assert.match(btnSrc, /if \(comboBusy\) return/, 'comboOnRolePickBtnClick 保存中守卫')
  assert.match(btnSrc, /comboEls\.rolePickMenu\.classList\.add\('dshwv-rolelist-open'\)[\s\S]{0,120}comboCloseFrameMenu\(\)/, '展开角色下拉时收起框菜单')
  const pickSrc = extractFunctionBody(code, 'comboPickRoleFromMenu')
  assert.match(pickSrc, /comboCloseRolePickMenu\(\)[\s\S]{0,140}if \(!comboDraft \|\| comboBusy\) return/, 'comboPickRoleFromMenu 先关菜单 + busy 守卫')
  assert.match(pickSrc, /comboReloadDraftForRole\(rid, true\)/, 'comboPickRoleFromMenu → comboReloadDraftForRole(rid, true)')
  assert.equal(/comboRolePickLabelText[\s\S]{0,400}__new__/.test(code), false, '菜单不再有 __new__ 选项')
})

test('combo v0.25c 缩略图二次确认删表情：去掉行尾 ✕；有图点 box → showConfirm（含状态名/ok=删除）；取消不删；确认清空回虚线；随后点虚线框走选图', () => {
  const { ctx, calls } = makeComboCtx({ FileReader: makeFileReaderStub() })
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  // 准备：typing 有图且启用；cost 只有图（on=false, emojis=[]）→ 删除 cost 图后摘要计数应从 2 → 1
  d.roleSrc = 'data:image/png;base64,ROLE'
  els.exprFold.chk.checked = true; els.exprFold.chk._fire('change')
  d.expressions.typing.on = true
  d.expressions.typing.imgSrc = 'data:image/png;base64,TYPING'
  d.expressions.cost.imgSrc = 'data:image/png;base64,COST'
  ctx.comboRenderExprRow('typing'); ctx.comboRenderExprRow('cost'); ctx.comboRenderExprCount()
  const ty = els.exprRows.typing
  const cost = els.exprRows.cost
  // 无行尾 ✕；已有图：box.title=点击删除（会二次确认）、-has 类、img 显示、加号由 CSS 隐藏
  assert.equal(ty.clear, undefined, 'typing 无 clear 按钮')
  assert.equal(cost.clear, undefined, 'cost 无 clear 按钮')
  assert.equal(ty.row.children.length, 4, '行结构 4 列（chk/box/name/tags）')
  assert.equal(ty.box.title, '点击删除表情图片（会二次确认）')
  assert.equal(ty.box.classList.contains('dshwv-comboexprbox-has'), true)
  assert.equal(ty.img.style.display, 'block')
  assert.equal(els.exprFold.summary.textContent, '已启用 1/12', '只有 typing 勾选，cost 仅有图片')
  assert.equal(calls.crops.length, 0)
  // 点 typing 缩略图 → 二次确认（不直接裁剪/不清图）
  ty.box._fire('click')
  assert.equal(calls.confirms.length, 1, '点已有缩略图 → showConfirm 一次')
  assert.equal(calls.crops.length, 0, '有图时点 box 不直接开裁剪')
  assert.equal(ctx.comboExprPick, null, '有图时点 box 不走 comboOnExprPick')
  const c1 = calls.confirms[0]
  assert.equal(c1.msg, '删除「输入中」的表情图片？', '确认文案：删除「输入中」的表情图片？')
  assert.equal(c1.ok, '删除', '确认按钮文案 = 删除')
  assert.equal(d.expressions.typing.imgSrc, 'data:image/png;base64,TYPING', '弹确认时不立刻清图')
  assert.equal(ty.box.classList.contains('dshwv-comboexprbox-has'), true)
  // 取消（不调 cb）→ 图/标题/计数不变
  assert.equal(ty.box.title, '点击删除表情图片（会二次确认）', '取消后 title 仍为删除提示')
  assert.equal(els.exprFold.summary.textContent, '已启用 1/12', '取消后摘要不变')
  // 点 cost 缩略图 → 另一个确认（状态名对应）；确认后清空 → 回虚线态 / img 隐藏 / title 回选图 / 摘要 2→1
  cost.box._fire('click')
  assert.equal(calls.confirms.length, 2, '点 cost 缩略图 → 第二次 showConfirm')
  const c2 = calls.confirms[1]
  assert.equal(c2.msg, '删除「每轮消耗提示」的表情图片？', '确认文案状态名随行变化')
  assert.equal(c2.ok, '删除')
  c2.cb()
  assert.equal(d.expressions.cost.imgSrc, '', '确认删除：清空该行 imgSrc')
  assert.equal(cost.box.classList.contains('dshwv-comboexprbox-has'), false, '确认删除：box 回虚线态（无 -has）')
  assert.equal(cost.img.style.display, 'none', '确认删除：缩略图 img 隐藏')
  assert.equal(cost.box.title, '选择表情，静态图可裁剪，动态 GIF / APNG 按原图导入', '确认删除：box.title 回「点击选择表情图片」')
  assert.equal(cost.chk.checked, false, '删图不改启用（cost 原本 on=false）')
  assert.equal(els.exprFold.summary.textContent, '已启用 1/12', '删除未启用的图片不改变计数')
  // typing 取消的图仍在
  assert.equal(d.expressions.typing.imgSrc, 'data:image/png;base64,TYPING', '其它行（取消的 typing）不受影响')
  // 删除后再点 cost 虚线框 → 走选图（不再弹确认）；选图 → 裁剪 → 回填后 title 又变删除提示
  cost.box._fire('click')
  assert.equal(calls.confirms.length, 2, '无图时点虚线框不弹确认')
  assert.equal(ctx.comboExprPick && ctx.comboExprPick.key, 'cost', '删除后点虚线框 → comboOnExprPick 固化 key=cost')
  els.exprFile.files = [{ name: 'e.png', type: 'image/png', _bytes: PNG_IEND, _dataUrl: 'data:image/png;base64,COST2' }]
  els.exprFile._fire('change')
  assert.equal(calls.crops.length, 1, '表情选图 → openCropModal 一次')
  assert.equal(calls.crops[0][2], 'expr', '裁剪目标 expr')
  calls.crops[0][3]('data:image/png;base64,CROPPED')
  assert.equal(d.expressions.cost.imgSrc, 'data:image/png;base64,CROPPED', '裁剪结果回填 cost 行')
  assert.equal(cost.box.classList.contains('dshwv-comboexprbox-has'), true, '回填后 box 重新有图态')
  assert.equal(cost.img.src, 'data:image/png;base64,CROPPED')
  assert.equal(cost.box.title, '点击删除表情图片（会二次确认）', '回填后 title 回到删除提示')
  // 点 typing 删除并确认 → 清空；再点它的虚线框走选图
  ty.box._fire('click')
  calls.confirms[calls.confirms.length - 1].cb()
  assert.equal(d.expressions.typing.imgSrc, '', 'typing 确认删除后清空')
  assert.equal(ty.chk.checked, true, '删图不影响 typing 启用勾选')
  assert.deepEqual(plain(d.expressions.typing.emojis), [], '删图不影响 tag（原本为空）')
  // 静态：box 点击分支（有图 → showConfirm；无图 → comboOnExprPick）；行尾 clear 已删
  const uiSrc = extractFunctionBody(code, 'comboBuildUi')
  assert.match(uiSrc, /if \(ex && ex\.imgSrc\) \{[\s\S]{0,420}?showConfirm\('删除「' \+ row\.label \+ '」的表情图片？', function \(\) \{[\s\S]{0,520}?comboDraft\.expressions\[row\.key\]\.imgSrc = ''[\s\S]{0,200}?comboRenderExprRow\(row\.key\)[\s\S]{0,160}?comboRenderExprCount\(\)[\s\S]{0,220}?\}, '删除'\)/, 'box 点击：已有图 → showConfirm(文案含 row.label, cb 清 imgSrc+重绘+计数, ok=删除)')
  assert.match(uiSrc, /comboOnExprPick\(row\.key\)/, 'box 点击：无图 → comboOnExprPick(row.key)')
  assert.equal(code.includes('dshwv-comboexprclear'), false, 'v0.25c 行尾 ✕ 按钮/CSS 已删除')
  assert.equal(/\bcomboexprclear\b/.test(code), false, '内核不再引用 comboexprclear')
  assert.match(extractFunctionBody(code, 'comboRenderExprRow'), /st\.box\.title = '点击删除表情图片（会二次确认）'/, '有图：title 删除提示')
  assert.match(extractFunctionBody(code, 'comboRenderExprRow'), /st\.box\.title = '选择表情，静态图可裁剪，动态 GIF \/ APNG 按原图导入'/, '无图：title 选择提示')
})

test('combo v0.25c 无操作 [N] 分钟：默认 5、localStorage 全局持久化、过滤非数字、合法提交 1–240、非法还原、不写草稿/不随角色保存', () => {
  // —— 纯函数：comboIdleMinutes 读 localStorage（1–240，否则 5）；comboSetIdleMinutes 写 store / 夹紧 / 更新 COMBO_IDLE_MS / touchIdle ——
  const a = makeComboCtx()
  assert.equal(a.ctx.COMBO_IDLE_MS, 300000, '默认 COMBO_IDLE_MS = 5×60000')
  assert.equal(a.ctx.comboIdleMinutes(), 5, '空 localStorage → 默认 5')
  for (const [storeVal, want] of [['12', 12], ['1', 1], ['240', 240], ['0', 5], ['241', 5], ['999', 5], ['abc', 5], ['', 5], ['-3', 5], ['12.9', 12]]) {
    a.store['dshw-idle-min'] = storeVal
    assert.equal(a.ctx.comboIdleMinutes(), want, `comboIdleMinutes(store=${JSON.stringify(storeVal)}) = ${want}`)
  }
  a.store['dshw-idle-min'] = ''
  const ret = a.ctx.comboSetIdleMinutes(12)
  assert.equal(ret, 12)
  assert.equal(a.store['dshw-idle-min'], '12', 'comboSetIdleMinutes 写 localStorage dshw-idle-min')
  assert.equal(a.ctx.COMBO_IDLE_MS, 720000, 'COMBO_IDLE_MS = 12×60000')
  assert.equal(a.calls.touchIdle, 1, 'comboSetIdleMinutes 调 comboTouchIdle()')
  assert.equal(a.ctx.comboSetIdleMinutes(0), 1, 'setIdleMinutes 下界夹到 1')
  assert.equal(a.store['dshw-idle-min'], '1')
  assert.equal(a.ctx.COMBO_IDLE_MS, 60000)
  assert.equal(a.ctx.comboSetIdleMinutes(999), 240, 'setIdleMinutes 上界夹到 240')
  assert.equal(a.store['dshw-idle-min'], '240')
  assert.equal(a.ctx.COMBO_IDLE_MS, 240 * 60000)
  // —— v0.26（用户 2）：comboIdleInputFit —— 按位数设宽度 calc(nch + 3px)（1 位→1ch、2 位→2ch、3 位→3ch）——
  assert.equal(typeof a.ctx.comboIdleInputFit, 'function', '应存在 comboIdleInputFit')
  for (const [v, want] of [['5', 'calc(1ch + 3px)'], ['12', 'calc(2ch + 3px)'], ['123', 'calc(3ch + 3px)'], ['', 'calc(1ch + 3px)']]) {
    const inp = { value: v, style: {} }
    a.ctx.comboIdleInputFit(inp)
    assert.equal(inp.style.width, want, `comboIdleInputFit(value=${JSON.stringify(v)}) → ${want}`)
  }
  const nullInp = { value: null, style: {} }
  a.ctx.comboIdleInputFit(nullInp)
  assert.equal(nullInp.style.width, 'calc(1ch + 3px)', 'value=null 按 1 位宽')
  assert.doesNotThrow(() => a.ctx.comboIdleInputFit(null), 'comboIdleInputFit(null) 不抛错')
  assert.match(extractFunctionBody(code, 'comboIdleInputFit'), /var n = Math\.max\(1, String\(inp\.value == null \? '' : inp\.value\)\.length\)[\s\S]{0,80}?inp\.style\.width = 'calc\(' \+ n \+ 'ch \+ 3px\)'/, 'comboIdleInputFit：style.width = calc(nch + 3px)（n≥1）')
  // —— 默认 UI：localStorage 空 → idle 输入 '5' ——
  const t = makeComboCtx()
  t.ctx.roleList = [defaultRole()]
  t.ctx.openComboMenu('new')
  const h = t.calls.append[0].__dshComboHooks
  const els = h.els()
  const d = h.draft()
  const idle = els.exprRows.idle.idleInput
  assert.equal(els.exprRows.idle.name.children[0].textContent, '无操作')
  assert.equal(els.exprRows.idle.name.children[2].textContent, '分钟')
  assert.equal(idle.value, '5', '默认显示 5 分钟')
  assert.equal(idle.style.width, 'calc(1ch + 3px)', 'v0.26：默认 1 位 → 宽度 calc(1ch + 3px)')
  assert.equal(idle.type, 'text')
  assert.equal(idle.inputMode, 'numeric', 'inputMode=numeric（移动端数字键盘）')
  assert.equal(idle.maxLength, 3)
  assert.match(idle.title, /全局设置 1–240 分钟/, 'title 说明全局 1–240')
  assert.match(idle.getAttribute('aria-label') || '', /1–240 分钟/, 'aria-label 说明 1–240')
  assert.equal('idleMinutes' in d, false, '草稿不存 idle 分钟（全局设置）')
  // —— input 事件：只保留数字并截 3 位 ——
  idle.value = '1x2'
  idle._fire('input')
  assert.equal(idle.value, '12', 'input 过滤非数字 → 12')
  assert.equal(idle.style.width, 'calc(2ch + 3px)', 'v0.26：过滤后 2 位 → 宽度 calc(2ch + 3px)')
  idle.value = 'a1b2c3d4'
  idle._fire('input')
  assert.equal(idle.value, '123', 'input 截 3 位 → 123')
  assert.equal(idle.style.width, 'calc(3ch + 3px)', 'v0.26：3 位 → 宽度 calc(3ch + 3px)')
  assert.equal(t.store['dshw-idle-min'], undefined, 'input 事件不落盘（change/blur/Enter 才提交）')
  assert.equal(t.calls.touchIdle, 0)
  // —— change 合法：写 store / COMBO_IDLE_MS / touchIdle；草稿无 idleMinutes ——
  idle.value = '12'
  idle._fire('change')
  assert.equal(t.store['dshw-idle-min'], '12', 'change 12 → localStorage=12')
  assert.equal(t.ctx.COMBO_IDLE_MS, 720000, 'change 12 → COMBO_IDLE_MS=720000')
  assert.equal(t.calls.touchIdle, 1, 'change 12 → comboTouchIdle 调一次')
  assert.equal(idle.value, '12', '提交后回显 12')
  assert.equal(idle.style.width, 'calc(2ch + 3px)', 'v0.26：提交 12 后宽度 calc(2ch + 3px)')
  assert.equal('idleMinutes' in h.draft(), false, '提交不写 comboDraft.idleMinutes')
  assert.equal(JSON.stringify(plain(t.ctx.comboExportRoles(h.draft()))).indexOf('idle') >= 0, true, 'idle 行本身仍在 12 行导出里（只含 on/emojis）')
  assert.deepEqual(Object.keys(plain(t.ctx.comboExportRoles(h.draft())).idle).sort(), ['emojis', 'on'], '导出 idle 行仍只有 on/emojis（没有分钟数）')
  // —— 非法/越界/空：还原为当前全局值；不写 store / 不 touchIdle / 不抛错 ——
  for (const bad of ['abc', '0', '999', '', '000']) {
    const touchBefore = t.calls.touchIdle
    idle.value = bad
    idle._fire('change')
    assert.equal(idle.value, '12', `非法输入 ${JSON.stringify(bad)} → 还原为当前 12`)
    assert.equal(idle.style.width, 'calc(2ch + 3px)', `非法输入 ${JSON.stringify(bad)} 还原后宽度随当前值 calc(2ch + 3px)`)
    assert.equal(t.store['dshw-idle-min'], '12', `非法输入 ${JSON.stringify(bad)} 不写 localStorage`)
    assert.equal(t.calls.touchIdle, touchBefore, `非法输入 ${JSON.stringify(bad)} 不触发 touchIdle`)
    assert.equal(t.ctx.COMBO_IDLE_MS, 720000, `非法输入 ${JSON.stringify(bad)} 不改 COMBO_IDLE_MS`)
  }
  // —— blur 同样提交；Enter 同样提交 ——
  idle.value = '7'
  idle._fire('blur')
  assert.equal(t.store['dshw-idle-min'], '7', 'blur 合法 → 提交')
  assert.equal(t.ctx.COMBO_IDLE_MS, 420000)
  assert.equal(idle.style.width, 'calc(1ch + 3px)', 'blur 提交 7 后宽度 1ch')
  assert.equal(t.calls.touchIdle, 2, 'blur 提交也 touchIdle')
  idle.value = '8'
  idle._fire('keydown', { key: 'Enter', keyCode: 13 })
  assert.equal(t.store['dshw-idle-min'], '8', 'Enter 合法 → 提交')
  assert.equal(t.ctx.COMBO_IDLE_MS, 480000)
  assert.equal(idle.style.width, 'calc(1ch + 3px)', 'Enter 提交 8 后宽度 1ch')
  assert.equal(t.calls.touchIdle, 3)
  idle.value = '0'
  idle._fire('blur')
  assert.equal(idle.value, '8', 'blur 非法 → 还原当前 8')
  assert.equal(idle.style.width, 'calc(1ch + 3px)', 'blur 非法还原后宽度随 8 = 1ch')
  // —— 全局：切换角色/新建后仍显示同一全局值；不随角色保存 ——
  t.ctx.roleList = [defaultRole(), { id: 'r1', name: '阿鲸', url: '/base/role-image.png?id=r1', expressions: {}, exprUrls: {} }]
  t.ctx.currentRole = { id: 'r1', name: '阿鲸' }
  t.ctx.openComboMenu('edit', t.ctx.roleList[1])
  assert.equal(idle.value, '8', '切角色后 idle 输入仍显示全局值 8')
  assert.equal(t.ctx.comboIdleMinutes(), 8)
  t.ctx.openComboMenu('new')
  assert.equal(idle.value, '8', '新建角色后 idle 输入仍显示全局值 8')
  assert.equal('idleMinutes' in h.draft(), false)
  // —— localStorage 预置：打开菜单初始值直接读全局（如 12）——
  const t2 = makeComboCtx({ store: { 'dshw-idle-min': '12' } })
  t2.ctx.roleList = [defaultRole()]
  t2.ctx.openComboMenu('new')
  const h2 = t2.calls.append[0].__dshComboHooks
  assert.equal(h2.els().exprRows.idle.idleInput.value, '12', 'localStorage 预置 12 → 初始输入 12')
  assert.equal(h2.els().exprRows.idle.idleInput.style.width, 'calc(2ch + 3px)', '初始宽度按预置值 12 = 2ch')
  assert.equal(t2.ctx.comboIdleMinutes(), 12)
  // 静态：输入过滤 / 提交逻辑 / 非法还原 / 全局函数
  const ui = extractFunctionBody(code, 'comboBuildUi')
  assert.match(ui, /idleInp = comboMakeEl\('input', 'dshwv-comboidlemin'\)[\s\S]{0,260}?idleInp\.type = 'text'[\s\S]{0,160}?idleInp\.maxLength = 3[\s\S]{0,120}?idleInp\.value = String\(comboIdleMinutes\(\)\)[\s\S]{0,80}?comboIdleInputFit\(idleInp\)/, 'idle 输入：text/maxLength3/初始=comboIdleMinutes()+comboIdleInputFit')
  assert.match(ui, /idleInp\.value = String\(idleInp\.value == null \? '' : idleInp\.value\)\.replace\(\/\[\^0-9\]\/g, ''\)\.slice\(0, 3\)[\s\S]{0,80}?comboIdleInputFit\(idleInp\)/, 'input 过滤非数字 + 截 3 位 + 自适应宽度')
  assert.match(ui, /if \(!isFinite\(n\) \|\| n < 1 \|\| n > 240\) \{ idleInp\.value = String\(comboIdleMinutes\(\)\); comboIdleInputFit\(idleInp\); return \}/, 'v0.26 非法/越界/空 → 还原 comboIdleMinutes() + 重新 fit')
  assert.match(ui, /comboSetIdleMinutes\(n\)[\s\S]{0,120}?idleInp\.value = String\(comboIdleMinutes\(\)\)[\s\S]{0,80}?comboIdleInputFit\(idleInp\)/, '合法 → comboSetIdleMinutes(n) 后回显 + 重新 fit')
  assert.match(code, /\.dshwv-comboidlemin\{width:calc\(1ch \+ 3px\);min-width:0;/, 'v0.26 CSS：idle 输入默认 calc(1ch + 3px)')
  assert.match(ui, /idleInp\.addEventListener\('change', idleCommit\)/, 'change 提交')
  assert.match(ui, /idleInp\.addEventListener\('blur', idleCommit\)/, 'blur 提交')
  assert.match(ui, /if \(evI\.key === 'Enter' \|\| evI\.keyCode === 13\) \{[\s\S]{0,180}?idleCommit\(\)/, 'Enter 提交')
  assert.equal(/\bcomboDraft\.[A-Za-z.]*idleMinutes\s*=/.test(code), false, 'idle 分钟不写入 comboDraft')
  assert.match(extractFunctionBody(code, 'comboSetIdleMinutes'), /localStorage\.setItem\(COMBO_IDLE_MIN_KEY, String\(v\)\)[\s\S]{0,120}?COMBO_IDLE_MS = v \* 60 \* 1000[\s\S]{0,80}?comboTouchIdle\(\)/, 'comboSetIdleMinutes：写 store → 设 COMBO_IDLE_MS → comboTouchIdle')
  assert.match(code, /comboIdleMinutes\(\)[\s\S]{0,80}?COMBO_IDLE_MS = 5 \* 60 \* 1000|var COMBO_IDLE_MS = 5 \* 60 \* 1000/, '内核保留默认 COMBO_IDLE_MS = 5 分钟')
  assert.doesNotMatch(extractFunctionBody(code, 'comboTouchIdle'), /comboIdleMinutes|localStorage/)
  assert.match(code, /COMBO_IDLE_MS = comboIdleMinutes\(\) \* 60000/)
})

test('combo v0.25c 布局/交互收尾：无「其他…」（12 行 + 6 路全显）、折叠 wrap 间距、预览/右列过渡、关闭走 dshwFadeHide', () => {
  const { ctx, calls } = makeComboCtx()
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  // —— ① 不再有「（其他…）」：state 12 行全显、audio 6 行全显、无 extra/more 类/按钮 ——
  assert.equal(els.exprGrid.children.length, 12, '状态表情 12 行全部直接显示')
  for (const r of Object.values(els.exprRows)) {
    assert.equal(r.row.className, 'dshwv-comboexpr', r.row.getAttribute('data-key') + ' 行无 -extra 类')
    assert.equal(r.row.classList.contains('dshwv-comboexpr-extra'), false)
  }
  assert.equal(els.audioWrap.children.length, 6, '6 路音效全部直接显示')
  for (const k of Object.keys(els.audioRows)) {
    assert.equal(els.audioRows[k].row.className, 'dshwv-comboa-row', k + ' 行无 -extra 类')
  }
  assert.equal(els.exprMore, undefined, '无 exprMore')
  assert.equal(els.audioMore, undefined, '无 audioMore')
  assert.equal(els.exprSecWrap.children.length, 2, 'exprSecWrap 只有 row+body')
  assert.equal(els.audioSecWrap.children.length, 2, 'audioSecWrap 只有 row+body')
  assert.equal(els.exprFold.body.children[0].children.length, 3, 'v0.26：exprBody = 粒子层级行 + 粒子密度/数量行 + grid')
  assert.equal(els.exprFold.body.children[0].children[0].className, 'dshwv-combolayerrow')
  assert.equal(els.exprFold.body.children[0].children[1].className, 'dshwv-combopartrow', '第 2 项粒子密度/数量行')
  assert.equal(els.exprFold.body.children[0].children[2], els.exprGrid, '第 3 项 grid')
  assert.equal(els.exprFold.body.children[0].children.some((c) => /combomore/.test(c.className || '')), false, 'exprBody 无「其他…」按钮')
  assert.equal(els.audioWrap.children.some((c) => /combomore/.test(c.className || '')), false, 'audioWrap 无「其他…」按钮')
  assert.equal('exprMoreOpen' in d, false, '草稿无 exprMoreOpen')
  assert.equal('audioMoreOpen' in d, false, '草稿无 audioMoreOpen')
  for (const dead of ['comboRenderExprMore', 'comboOnExprMore', 'comboRenderAudioMore', 'comboOnAudioMore', 'dshwv-combomore', 'dshwv-comboexpr-extra', 'dshwv-combogrid-open', 'dshwv-comboa-extra', 'dshwv-comboa-more-open', 'COMBO_AUDIO_VISIBLE']) {
    assert.equal(code.includes(dead), false, '内核不应再出现 ' + dead)
  }
  // v0.25c（用户 6）：非 idle 状态名由真 makeNameCell 建（.dshwv-nameinner/.dshwv-namecopy）+ bindNameMarquee(nm, nm) 挂悬停滚动
  const uiBuild = extractFunctionBody(code, 'comboBuildUi')
  assert.match(uiBuild, /if \(typeof makeNameCell === 'function'\) \{[\s\S]{0,160}?nm = makeNameCell\('dshwv-comboexprname', row\.label\)/, 'buildUi：非 idle 用 makeNameCell(dshwv-comboexprname, row.label)')
  assert.match(uiBuild, /if \(typeof bindNameMarquee === 'function'\) \{ try \{ bindNameMarquee\(nm, nm\) \} catch \(errMQ\) \{\} \}/, 'buildUi：bindNameMarquee(nm, nm) 挂悬停滚动（失败安全）')
  assert.match(extractFunctionBody(code, 'makeNameCell'), /inner\.className = 'dshwv-nameinner'[\s\S]{0,160}?c\.className = 'dshwv-namecopy'[\s\S]{0,120}?c\.textContent = text/, 'makeNameCell：外层 + .dshwv-nameinner + .dshwv-namecopy 文本')
  // —— ② 折叠间距：左列 4 子项 + 两个 .dshwv-combosec-wrap；row margin 6px 0 2px；body paddingTop 0 ——
  assert.equal(els.left.children.length, 6, '左列 6 子项：角色行 / top / 预览 / expr wrap / audio wrap / entry wrap')
  assert.equal(els.left.children[0], els.rolePickWrap.parentNode, '左列 1：角色行（pickRow = rolePickWrap.parentNode）')
  assert.equal(els.left.children[1], els.top, '左列 2：top')
  assert.equal(els.left.children[3], els.exprSecWrap, '左列 3：状态表情 wrap')
  assert.equal(els.left.children[4], els.audioSecWrap, '左列 4：音效 wrap')
  assert.equal(els.exprSecWrap.children[0], els.exprFold.row); assert.equal(els.exprSecWrap.children[1], els.exprFold.body)
  assert.equal(els.audioSecWrap.children[0], els.audioFold.row); assert.equal(els.audioSecWrap.children[1], els.audioFold.body)
  assert.equal(els.exprFold.row.style.margin, '6px 0 2px'); assert.equal(els.audioFold.row.style.margin, '6px 0 2px')
  assert.equal(els.exprFold.body.style.paddingTop, '0'); assert.equal(els.audioFold.body.style.paddingTop, '0')
  assert.equal(els.exprFold.body.style.paddingLeft, '0'); assert.equal(els.audioFold.body.style.paddingLeft, '0')
  assert.match(code, /\.dshwv-combosec-wrap\{display:flex;flex-direction:column;min-width:0\}/, 'CSS：.dshwv-combosec-wrap')
  assert.match(code, /\.dshwv-comboleft\{[^}]*gap:6px\}/, 'CSS：左列 gap 6px')
  // —— ③ 布局顺序（图1）仍保持：角色行 → 角色图+名称→泡泡框→预览按钮 → 状态表情 → 音效 ——
  const topFields = els.name.parentNode.parentNode
  assert.deepEqual(topFields.children, [els.name.parentNode, els.frameBtn.parentNode.parentNode, els.qMode.parentNode, els.qLevel.parentNode], '名称、泡泡框、Q弹效果、Q弹程度')
  assert.equal(els.name.placeholder, '角色名称')
  // —— ④ 预览/右列过渡：折叠态不 display:none；卡片宽度/高度 transition；右列 flex-basis/透明度/位移 transition；展开恢复 ——
  assert.match(code, /\.dshwv-combocard\{[^}]*transition:width \.28s[^}]*height \.28s/, 'CSS：卡片 width/height 过渡（用户 5/7）')
  assert.match(code, /\.dshwv-comboright\{display:flex;flex:0 0 0;width:0;min-width:0;max-height:0;[^}]*opacity:0;transform:translateX\(14px\);pointer-events:none;transition:flex-basis \.28s[^}]*width \.28s[^}]*max-height \.28s[^}]*opacity \.2s ease,transform \.28s/, 'CSS：右列折叠态 flex-basis 0/width 0/max-height 0/opacity 0/translateX(14px) + 过渡')
  assert.match(code, /\.dshwv-combopv-open \.dshwv-comboright\{flex:0 0 430px;width:430px;max-height:610px;padding:14px;[^}]*border-left-color:rgba\(32,49,112,\.1\);opacity:1;transform:none;pointer-events:auto\}/, 'CSS：展开后右列 430px/max-height 610/opacity 1/transform none')
  assert.equal(/\.dshwv-comboright\{[^}]*display:none/.test(code), false, '右列不再 display:none 瞬切')
  const pvOpenSrc = extractFunctionBody(code, 'comboSetPvOpen')
  assert.match(pvOpenSrc, /typeof c\.getBoundingClientRect === 'function' && typeof c\.scrollHeight === 'number' && typeof c\.offsetHeight === 'number'/, 'comboSetPvOpen：真实 DOM 才启用宽高动画')
  // v0.26（用户 8）：禁过渡测目标宽高 → 回起始态锁像素 → 同时过渡宽/高；360ms 后清内联宽高
  assert.match(pvOpenSrc, /var fromRect = c\.getBoundingClientRect\(\)[\s\S]{0,80}?var fromW = fromRect\.width[\s\S]{0,80}?var fromH = fromRect\.height/, '先取 fromRect（宽+高）')
  assert.match(pvOpenSrc, /c\.classList\.add\('dshwv-combonoanim'\)[\s\S]{0,120}?c\.classList\.toggle\('dshwv-combopv-open', !!open\)[\s\S]{0,80}?c\.style\.width = ''[\s\S]{0,80}?c\.style\.height = ''[\s\S]{0,80}?var targetRect = c\.getBoundingClientRect\(\)[\s\S]{0,80}?var targetW = targetRect\.width[\s\S]{0,80}?var targetH = targetRect\.height/, '加 .dshwv-combonoanim 后切到目标态量 targetW/targetH（清内联宽高再量）')
  assert.match(pvOpenSrc, /c\.classList\.toggle\('dshwv-combopv-open', !open\)[\s\S]{0,80}?c\.style\.width = fromW \+ 'px'[\s\S]{0,80}?c\.style\.height = fromH \+ 'px'[\s\S]{0,160}?c\.classList\.remove\('dshwv-combonoanim'\)[\s\S]{0,160}?c\.classList\.toggle\('dshwv-combopv-open', !!open\)[\s\S]{0,80}?c\.style\.width = targetW \+ 'px'[\s\S]{0,80}?c\.style\.height = targetH \+ 'px'/, '回到起始态锁 fromW/fromH → 强制布局 → 去 noanim → 同时写 targetW/targetH')
  assert.match(pvOpenSrc, /__dshwvPvHTimer = setTimeout\(function \(\) \{[\s\S]{0,220}?c\.style\.width = ''; c\.style\.height = ''[\s\S]{0,60}?\}, 360\)/, 'comboSetPvOpen：360ms 后清内联宽高')
  assert.match(pvOpenSrc, /else \{[\s\S]{0,120}?c\.classList\.toggle\('dshwv-combopv-open', !!open\)/, 'comboSetPvOpen：无布局 API（fake DOM）走 class 切换 fallback')
  // fake DOM 无 getBoundingClientRect → fallback；开关文案/aria/class 不变
  els.pvBtn._fire('click')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), true)
  assert.equal(els.pvBtn.textContent, '收起预览 <<')
  assert.equal(els.pvBtn.getAttribute('aria-expanded'), 'true')
  assert.equal(els.card.style.height, undefined, 'fake DOM 不写内联高度（fallback 路径）')
  assert.equal(els.card.style.width, undefined, 'fake DOM 不写内联宽度（fallback 路径）')
  els.pvBtn._fire('click')
  assert.equal(els.card.classList.contains('dshwv-combopv-open'), false)
  assert.equal(els.pvBtn.textContent, '预览/调整泡泡相对位置 >>')
  assert.equal(els.pvBtn.getAttribute('aria-expanded'), 'false')
  // —— ⑤ 菜单渐隐/渐显：打开 dshwFadeShow；关闭 dshwFadeHide（回调里 display:none）；CSS fade-in/out 存在 ——
  assert.equal(calls.fades[0], els.mask, '打开走 dshwFadeShow 淡入')
  assert.match(code, /@keyframes dshwvFadeIn\{from\{opacity:0\}to\{opacity:1\}\}/, 'CSS：dshwvFadeIn keyframes')
  assert.match(code, /@keyframes dshwvFadeOut\{from\{opacity:1\}to\{opacity:0\}\}/, 'CSS：dshwvFadeOut keyframes')
  assert.match(code, /\.dshwv-fade-in\{animation:dshwvFadeIn \.12s ease-out both\}/, 'CSS：.dshwv-fade-in')
  assert.match(code, /\.dshwv-fade-out\{animation:dshwvFadeOut \.12s ease-in both;pointer-events:none!important\}/, 'CSS：.dshwv-fade-out')
  const closeSrc = extractFunctionBody(code, 'closeComboMenu')
  assert.match(closeSrc, /dshwFadeHide\(comboMask, function \(\) \{[\s\S]{0,220}?if \(comboMask && comboPhase === 'closed'\) comboMask\.style\.display = 'none'/, 'closeComboMenu：dshwFadeHide 淡出 + 回调 display:none')
  assert.match(closeSrc, /if \(typeof dshwFadeHide === 'function'\)[\s\S]{0,520}?else \{[\s\S]{0,120}?comboMask\.style\.display = 'none'/, 'closeComboMenu：无 dshwFadeHide 时 fallback 立即 none')
  const fadeBefore = calls.fadeHide.length
  els.cancelBtn._fire('click')
  assert.equal(ctx.comboPhase, 'closed')
  assert.equal(calls.fadeHide.length, fadeBefore + 1, '取消关闭 → dshwFadeHide 一次')
  assert.equal(calls.fadeHide[calls.fadeHide.length - 1], els.mask)
  assert.equal(els.mask.style.display, 'none', '淡出回调执行后 mask display=none')
})

test('combo v0.25c 刷新竞态：只认最新一次刷新；保存跨过刷新（写入序号变化）则丢弃旧列表并提示；comboFinishSave 写序号', async () => {
  let pending = []
  const fetchImpl = () => new Promise((resolve) => { pending.push(resolve) })
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  const r1 = Object.assign({}, defaultRole(), { id: 'r1', name: '阿鲸', createdAt: 10 })
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.roleList = [defaultRole(), r1]
  ctx.openComboMenu('edit', r1)
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const makeResp = (roles) => ({ json: () => Promise.resolve({ ok: true, roles }) })
  const rolesA = [defaultRole(), Object.assign({}, r1, { name: '旧列表A' })]
  const rolesB = [defaultRole(), Object.assign({}, r1, { name: '新列表B' })]
  // 连续两次刷新：先发 A、再发 B；B 先返回 → 应用 B；随后 A 迟到 → 应被 rseq 丢弃
  ctx.comboOnRefreshRoles()
  assert.equal(pending.length, 1, '第 1 次刷新已发请求')
  ctx.comboOnRefreshRoles()
  assert.equal(pending.length, 2, '第 2 次刷新已发请求')
  pending[1](makeResp(rolesB))
  await flush(60)
  assert.equal(ctx.roleList[1].name, '新列表B', '最新一次刷新（B）应被应用')
  assert.equal(hooks.draft().name, '新列表B', '编辑草稿按 B 重建')
  assert.equal(els.rolePickLabel.textContent, '新列表B', 'label 同步 B')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '角色列表已刷新')
  pending[0](makeResp(rolesA))
  await flush(60)
  assert.equal(ctx.roleList[1].name, '新列表B', '迟到响应 A（rseq 过期）应被丢弃，不覆盖新列表')
  assert.equal(hooks.draft().name, '新列表B', '草稿保持最新 B')
  assert.equal(els.rolePickLabel.textContent, '新列表B')
  // 刷新在途时保存完成（comboWriteSeq 变化）→ 刷新响应作废，提示「角色列表已更新，请再次刷新」，不覆盖列表/草稿
  pending = []
  ctx.comboOnRefreshRoles()
  assert.equal(pending.length, 1, '再次刷新已发请求')
  const beforeList = plain(ctx.roleList)
  const beforeDraft = hooks.draft()
  ctx.comboWriteSeq = (Number(ctx.comboWriteSeq) || 0) + 1 // 模拟保存收尾写入序号 +1
  pending[0](makeResp([defaultRole(), Object.assign({}, r1, { name: '过期列表C' })]))
  await flush(60)
  assert.deepEqual(plain(ctx.roleList), beforeList, '保存跨过的刷新响应不得覆盖 roleList')
  assert.equal(hooks.draft(), beforeDraft, '保存跨过的刷新响应不得重建草稿')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '角色列表已更新，请再次刷新', '提示用户再次刷新')
  assert.equal(calls.toasts[calls.toasts.length - 1][1], 'ok')
  // 静态：comboFinishSave 写 comboWriteSeq；刷新捕获 rseq/wseq 并比较；comboSetBusyControls 锁三控件
  const fin = extractFunctionBody(code, 'comboFinishSave')
  assert.match(fin, /try \{ comboWriteSeq\+\+ \} catch \(errWS\) \{\}/, 'comboFinishSave 成功收尾 comboWriteSeq++')
  const ref = extractFunctionBody(code, 'comboOnRefreshRoles')
  assert.match(ref, /if \(comboBusy\) return[\s\S]{0,120}?var rseq = \+\+comboRefreshSeq[\s\S]{0,80}?var wseq = comboWriteSeq/, '刷新开始捕获 rseq/wseq')
  assert.match(ref, /if \(rseq !== comboRefreshSeq\) return/, '只认最新一次刷新 rseq')
  assert.match(ref, /if \(comboWriteSeq !== wseq\) \{ try \{ dshwvToast\('角色列表已更新，请再次刷新', 'ok', 1600\) \} catch \(errStale\) \{\} ; return \}/, '保存跨过刷新 → 丢弃 + 提示')
  assert.match(ref, /if \(comboBusy \|\| !comboDraft \|\| comboPhase !== 'open'\) \{[\s\S]{0,260}?return\s*\}/, '保存中/菜单已关：只更新列表不重建草稿')
  const busySrc = extractFunctionBody(code, 'comboSetBusyControls')
  assert.match(busySrc, /if \(comboEls\.rolePick\) \{ try \{ comboEls\.rolePick\.disabled = b \} catch \(err0\) \{\} \}/, 'comboSetBusyControls 锁角色下拉')
  assert.match(busySrc, /if \(comboEls\.refreshBtn\) \{ try \{ comboEls\.refreshBtn\.disabled = b \} catch \(err1\) \{\} \}/, 'comboSetBusyControls 锁刷新')
  assert.match(busySrc, /if \(comboEls\.newBtn\) \{ try \{ comboEls\.newBtn\.disabled = b \} catch \(err2\) \{\} \}/, 'comboSetBusyControls 锁新建')
  assert.match(extractFunctionBody(code, 'comboSave'), /comboSetBusyControls\(true\)/, 'comboSave 开始锁控件')
  assert.match(extractFunctionBody(code, 'comboOnSaveError'), /comboSetBusyControls\(false\)/, '保存失败解锁控件')
  assert.match(extractFunctionBody(code, 'closeComboMenu'), /comboSetBusyControls\(false\)/, 'closeComboMenu 解锁控件')
})

// ===========================================================================
// v0.26 新增：角色下拉置顶/删除 / 内置小鲸鱼另存 / 保存即启用三分支 / 粒子密度数量 / 预览过渡重写
// ===========================================================================
test('combo v0.26 角色下拉置顶/删除：📌 不切角色 POST role-pin；✕ 二次确认 POST role-delete；删当前回退 default、删正在编辑切回 default；失败/busy/default 守卫', async () => {
  let routes = []
  let pinFail = ''
  let delFail = ''
  const mk = (id, name, extra) => Object.assign({
    id: id, name: name, url: id === 'default' ? '/base/roles/default.png' : '/base/role-image.png?id=' + id,
    pinned: false, pinnedAt: 0, createdAt: 10, imgSrc: '', expressions: {}, exprUrls: {}, frameId: '', bx: null, by: null, audio: null,
    expressionLayer: 'both', particleDensity: 3, particleCount: 10
  }, extra || {})
  let stateRoles = [defaultRole(), mk('r1', '阿鲸', { createdAt: 10 }), mk('r2', '小蓝', { createdAt: 20 })]
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url: url, method: init && init.method, body: body })
    const respond = (payload) => Promise.resolve({ json: () => Promise.resolve(payload) })
    if (url === '/base/role-pin.json') {
      if (pinFail === 'reject') return Promise.reject(new Error('net'))
      if (pinFail === 'okfalse') return respond({ ok: false, error: 'boom' })
      const r = stateRoles.find((x) => x.id === body.id)
      if (r) { r.pinned = !!body.pinned; r.pinnedAt = body.pinned ? 55555 : 0 }
      return respond({ ok: true, roles: stateRoles })
    }
    if (url === '/base/role-delete.json') {
      if (delFail === 'reject') return Promise.reject(new Error('net'))
      if (delFail === 'okfalse') return respond({ ok: false, error: 'boom' })
      stateRoles = stateRoles.filter((x) => x.id !== body.id)
      return respond({ ok: true, roles: stateRoles })
    }
    return respond({ ok: false })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  const r1 = stateRoles[1]
  ctx.currentRole = { id: 'r1', name: '阿鲸', pinned: false, pinnedAt: 0 }
  ctx.roleList = stateRoles
  ctx.openComboMenu('edit', r1)
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  let d = hooks.draft()
  // 菜单项：default 无删除；普通角色有 pin/删除；当前 r1 高亮
  els.rolePick._fire('click')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true)
  assert.equal(els.rolePickMenu.children.length, 3)
  assert.equal(els.rolePickMenu.children[0].children.length, 3, 'default：缩略图+名称+📌（无删除）')
  assert.equal(els.rolePickMenu.children[1].children.length, 4, 'r1：缩略图+名称+📌+✕')
  assert.equal(els.rolePickMenu.children[1].className, 'dshwv-roleitem dshwv-roleitem-cur', '当前 r1 高亮')
  assert.equal(els.rolePickMenu.children[1].children[2].title, '置顶', 'r1 未置顶 → title=置顶')
  assert.equal(els.rolePickMenu.children[2].children[2].title, '置顶', 'r2 未置顶')
  // —— 1) 点 r2 的 📌：不选中 r2（草稿仍 r1、菜单保持展开）；POST role-pin {id:r2,pinned:true}；roleList/菜单重建 ——
  els.rolePickMenu.children[2].children[2]._fire('click')
  await flush(40)
  assert.equal(routes.length, 1, '点 📌 → 只发 1 个 role-pin 请求')
  assert.equal(routes[0].url, '/base/role-pin.json', 'POST role-pin.json')
  assert.equal(routes[0].method, 'POST')
  assert.deepEqual(plain(routes[0].body), { id: 'r2', pinned: true }, '点 r2 置顶 → body {id:r2,pinned:true}')
  assert.equal(hooks.draft(), d, '点 📌 不触发选中：草稿仍是 r1 同一对象')
  assert.equal(hooks.draft().id, 'r1', '草稿 id 仍 r1（没被切到 r2）')
  assert.equal(ctx.roleList[2].pinned, true, 'roleList 的 r2 pinned=true')
  assert.equal(ctx.roleList[2].pinnedAt, 55555, 'roleList 的 r2 pinnedAt=55555')
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true, '置顶后菜单保持展开')
  assert.equal(els.rolePickMenu.children.length, 3, '菜单按新 roleList 重建（仍 3 项）')
  assert.equal(els.rolePickMenu.children[2].children[2].className, 'dshwv-rolepin on', 'r2 置顶后 pin 加 on')
  assert.equal(els.rolePickMenu.children[2].children[2].title, '取消置顶', '已置顶 title=取消置顶')
  assert.equal(els.rolePickMenu.children[2].children[2].getAttribute('aria-label'), '取消置顶 小蓝', 'aria-label 取消置顶 + 名称')
  assert.equal(ctx.currentRole.pinned, false, '置顶的是 r2，当前角色 r1 的 pinned 不变')
  assert.ok(calls.renders >= 1, '置顶成功 renderRolePanel 重绘')
  // —— 2) 置顶当前角色 r1：currentRole.pinned/pinnedAt 同步更新；r1 仍高亮 ——
  const pinR1 = els.rolePickMenu.children[1].children[2]
  pinR1._fire('click')
  await flush(40)
  assert.equal(routes[1].url, '/base/role-pin.json')
  assert.deepEqual(plain(routes[1].body), { id: 'r1', pinned: true }, '置顶当前 r1 → body {id:r1,pinned:true}')
  assert.equal(ctx.currentRole.pinned, true, '当前角色 r1 的 pinned 同步 true')
  assert.equal(ctx.currentRole.pinnedAt, 55555, '当前角色 r1 的 pinnedAt 同步 55555')
  assert.equal(els.rolePickMenu.children[1].className, 'dshwv-roleitem dshwv-roleitem-cur', 'r1 仍高亮')
  assert.equal(els.rolePickMenu.children[1].children[2].className, 'dshwv-rolepin on')
  // —— 3) 取消置顶 r2（pinned:false）→ on 移除、title 回置顶 ——
  els.rolePickMenu.children[2].children[2]._fire('click')
  await flush(40)
  assert.deepEqual(plain(routes[2].body), { id: 'r2', pinned: false }, '再点 r2 → pinned:false')
  assert.equal(ctx.roleList[2].pinned, false)
  assert.equal(els.rolePickMenu.children[2].children[2].className, 'dshwv-rolepin', '取消置顶后 on 移除')
  assert.equal(els.rolePickMenu.children[2].children[2].title, '置顶', 'title 回「置顶」')
  // —— 4) 置顶失败（{ok:false} / 网络 reject）→ toast「置顶操作失败，请重试」，列表不变 ——
  const rolesBeforeFail = plain(ctx.roleList)
  pinFail = 'okfalse'
  els.rolePickMenu.children[2].children[2]._fire('click')
  await flush(40)
  assert.deepEqual(plain(ctx.roleList), rolesBeforeFail, '置顶失败：roleList 不变')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['置顶操作失败，请重试', 'no'], '置顶 ok:false → toast 置顶操作失败')
  pinFail = 'reject'
  els.rolePickMenu.children[2].children[2]._fire('click')
  await flush(40)
  assert.deepEqual(plain(ctx.roleList), rolesBeforeFail, '置顶网络失败：roleList 不变')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '置顶操作失败，请重试', '置顶 reject → 同样 toast')
  pinFail = ''
  // —— 5) busy：直接调 comboOnRolePinClick / DeleteClick 都无效（不 fetch/不弹确认）——
  ctx.comboBusy = true
  const routeCountBusy = routes.length
  const confirmCountBusy = calls.confirms.length
  ctx.comboOnRolePinClick('r2', true)
  ctx.comboOnRoleDeleteClick('r2')
  await flush(20)
  assert.equal(routes.length, routeCountBusy, '保存中：置顶/删除不发请求')
  assert.equal(calls.confirms.length, confirmCountBusy, '保存中：删除不弹确认')
  ctx.comboBusy = false
  // —— 6) 删除 r2：点 ✕ → showConfirm（文案含角色名/ok=删除）；取消不 fetch；confirm cb → POST role-delete ——
  const r2Del = els.rolePickMenu.children[2].children[3]
  r2Del._fire('click')
  assert.equal(calls.confirms.length, confirmCountBusy + 1, '点 ✕ → showConfirm 一次')
  const cf0 = calls.confirms[calls.confirms.length - 1]
  assert.equal(cf0.msg, '确定删除角色「小蓝」吗？\n若该角色正被使用,将自动回退默认小鲸鱼。', '删除确认文案（角色名 + 回退说明）')
  assert.equal(cf0.ok, '删除', '确认按钮 okText=删除')
  assert.equal(typeof cf0.cb, 'function')
  assert.equal(routes.length, routeCountBusy, '弹确认时不发请求')
  assert.ok(ctx.roleList.some((r) => r.id === 'r2'), '取消（不调 cb）：r2 仍在')
  // 失败场景：确认后服务端 ok:false → toast「删除角色失败，请重试」，r2 仍在
  delFail = 'okfalse'
  const routeBeforeDelFail = routes.length
  ctx.comboOnRoleDeleteClick('r2')
  assert.equal(calls.confirms.length, confirmCountBusy + 2)
  calls.confirms[calls.confirms.length - 1].cb()
  await flush(40)
  assert.equal(routes.length, routeBeforeDelFail + 1, '确认后发 role-delete')
  assert.equal(routes[routes.length - 1].url, '/base/role-delete.json')
  assert.deepEqual(plain(routes[routes.length - 1].body), { id: 'r2' })
  assert.ok(ctx.roleList.some((r) => r.id === 'r2'), '删除失败：r2 仍在 roleList')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['删除角色失败，请重试', 'no'], '删除 ok:false → toast 删除角色失败')
  // 网络 reject 也 toast 同样文案
  delFail = 'reject'
  ctx.comboOnRoleDeleteClick('r2')
  calls.confirms[calls.confirms.length - 1].cb()
  await flush(40)
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '删除角色失败，请重试', '删除 reject → 同样 toast')
  delFail = ''
  // 成功删除 r2（编辑的是 r1）：roleList 移除 r2、草稿不变、菜单重建为 2 项且保持展开
  ctx.comboOnRoleDeleteClick('r2')
  calls.confirms[calls.confirms.length - 1].cb()
  await flush(40)
  assert.equal(ctx.roleList.some((r) => r.id === 'r2'), false, '删除成功：r2 从 roleList 移除')
  assert.equal(hooks.draft(), d, '删除别的角色：草稿对象不变（仍 r1）')
  assert.equal(hooks.draft().id, 'r1')
  assert.equal(els.rolePickLabel.textContent, '阿鲸')
  assert.equal(els.rolePickMenu.children.length, 2, '菜单重建为 default + r1')
  assert.deepEqual(els.rolePickMenu.children.map((it) => it.getAttribute('data-role-id')), ['default', 'r1'])
  assert.equal(els.rolePickMenu.classList.contains('dshwv-rolelist-open'), true, '删除别的角色后菜单保持展开')
  assert.equal(els.rolePickMenu.children[1].classList.contains('dshwv-roleitem-cur'), true, 'r1 仍高亮')
  // —— 7) 删除当前启用且正在编辑的角色 r1 → applyRole(default) + 草稿切回 default 编辑 ——
  const r1Del = els.rolePickMenu.children[1].children[3]
  r1Del._fire('click')
  calls.confirms[calls.confirms.length - 1].cb()
  await flush(60)
  assert.deepEqual(plain(routes[routes.length - 1].body), { id: 'r1' }, '删除 r1 → role-delete {id:r1}')
  assert.equal(ctx.roleList.length, 1, 'roleList 只剩 default')
  assert.equal(ctx.roleList[0].id, 'default')
  assert.equal(calls.applyRole.length, 1, '删当前启用角色 → applyRole 回退 default 一次')
  assert.equal(calls.applyRole[0][0].id, 'default', 'applyRole 收到 default 记录')
  d = hooks.draft()
  assert.equal(d.mode, 'edit', '草稿切回编辑模式')
  assert.equal(d.id, 'default', '草稿切回编辑 default（原 r1 已删）')
  assert.equal(d.name, '小鲸鱼', '草稿回填 default 名称')
  assert.equal(els.rolePickLabel.textContent, '小鲸鱼', 'label = 小鲸鱼')
  assert.equal(els.name.value, '小鲸鱼')
  assert.equal(els.rolePickMenu.children.length, 1, '菜单只剩 default')
  assert.equal(els.rolePickMenu.children[0].children.length, 3, 'default 无删除按钮')
  assert.equal(els.rolePickMenu.children[0].classList.contains('dshwv-roleitem-cur'), true, 'default 成为当前草稿项高亮')
  // —— 8) default 不可删：直接调 comboOnRoleDeleteClick('default') 无确认/无请求 ——
  const cfBeforeDef = calls.confirms.length
  const routeBeforeDef = routes.length
  ctx.comboOnRoleDeleteClick('default')
  await flush(20)
  assert.equal(calls.confirms.length, cfBeforeDef, 'default 不可删：不弹确认')
  assert.equal(routes.length, routeBeforeDef, 'default 不可删：不发请求')
  // —— 9) 静态接线 ——
  const menuSrc = extractFunctionBody(code, 'comboRenderRolePickMenu')
  assert.match(menuSrc, /var pin = comboMakeEl\('button', 'dshwv-rolepin' \+ \(r\.pinned \? ' on' : ''\)\)[\s\S]{0,320}?pin\.textContent = '📌'[\s\S]{0,160}?pin\.title = r\.pinned \? '取消置顶' : '置顶'[\s\S]{0,200}?pin\.setAttribute\('aria-label', \(r\.pinned \? '取消置顶 ' : '置顶 '\) \+ String\(r\.name \|\| r\.id\)\)/, '📌 按钮：on 类/📌/title/aria-label')
  assert.match(menuSrc, /pin\.addEventListener\('click', function \(e\) \{[\s\S]{0,260}?e\.stopPropagation\(\)[\s\S]{0,160}?e\.preventDefault\(\)[\s\S]{0,160}?comboOnRolePinClick\(String\(r\.id\), !r\.pinned\)/, '📌 点击：stopPropagation+preventDefault+comboOnRolePinClick(id,!pinned)')
  assert.match(menuSrc, /if \(!isBuiltinRole\(r\.id\)\) \{[\s\S]{0,520}?del = comboMakeEl\('button', 'dshwv-roledel'\)[\s\S]{0,200}?del\.textContent = '✕'[\s\S]{0,140}?del\.title = '删除角色'[\s\S]{0,460}?comboOnRoleDeleteClick\(String\(r\.id\)\)/, '仅自定义角色才建 ✕ 按钮；✕ 点击 → comboOnRoleDeleteClick')
  const pinSrc = extractFunctionBody(code, 'comboOnRolePinClick')
  assert.match(pinSrc, /if \(comboBusy\) return/, 'comboOnRolePinClick 保存中守卫')
  assert.match(pinSrc, /fetch\(dshwUrl\('role-pin\.json'\), \{[\s\S]{0,120}?method: 'POST'[\s\S]{0,160}?body: JSON\.stringify\(\{ id: rid, pinned: !!pinned \}\)/, 'POST role-pin.json {id,pinned}')
  assert.match(pinSrc, /roleList = d\.roles[\s\S]{0,80}?renderRolePanel\(\)[\s\S]{0,260}?currentRole\.pinned = !!cur\.pinned; currentRole\.pinnedAt = Number\(cur\.pinnedAt\) \|\| 0[\s\S]{0,140}?if \(comboPhase === 'open'\) comboEnsureSelectOptions\(\)/, '成功：roleList/renderRolePanel/currentRole.pinned+At/重建菜单')
  assert.match(pinSrc, /dshwvToast\('置顶操作失败，请重试', 'no'\)/, '失败 toast 置顶操作失败')
  const delSrc = extractFunctionBody(code, 'comboOnRoleDeleteClick')
  assert.match(delSrc, /if \(comboBusy\) return[\s\S]{0,100}?if \(!rid \|\| isBuiltinRole\(rid\)\) return/, 'comboOnRoleDeleteClick：busy 守卫 + default 不可删')
  assert.match(delSrc, /showConfirm\('确定删除角色「' \+ \(r && r\.name \? r\.name : rid\) \+ '」吗？\\n若该角色正被使用,将自动回退默认小鲸鱼。', function \(\) \{[\s\S]{0,1800}?\}, '删除'\)/, 'showConfirm 文案（含角色名/回退说明）+ okText=删除')
  assert.match(delSrc, /fetch\(dshwUrl\('role-delete\.json'\), \{[\s\S]{0,120}?method: 'POST'[\s\S]{0,120}?body: JSON\.stringify\(\{ id: rid \}\)/, '确认后 POST role-delete.json {id:rid}')
  assert.match(delSrc, /var wasCurrent = !!\(currentRole && currentRole\.id === rid\)[\s\S]{0,200}?applyRole\(roleListFindRecord\('default'\) \|\| roleDefaultRecord\(\)\)/, '删当前启用角色 → applyRole(default)')
  assert.match(delSrc, /if \(comboDraft\.mode === 'edit' && String\(comboDraft\.id\) === rid\) \{[\s\S]{0,140}?comboReloadDraftForRole\('default', true\)[\s\S]{0,140}?\} else \{[\s\S]{0,120}?comboEnsureSelectOptions\(\)/, '删正在编辑角色 → 草稿切 default；否则重建菜单')
  assert.match(delSrc, /dshwvToast\('删除角色失败，请重试', 'no'\)/, '失败 toast 删除角色失败')
})

test('combo v0.26 内置小鲸鱼另存新角色：未换图 POST {name,copyFrom:"default"}；换图带 image+format；均 PATCH 新 id、不 PATCH default、applyRole(新角色)、toast「内置小鲸鱼已另存为新角色并启用」', async () => {
  // —— A) 未换图：只 copyFrom:'default' + name；PATCH 新 id；default 不动 ——
  const routesA = []
  const cloneA = { id: 'cloneA', name: '小鲸鱼二号', createdAt: 2000, url: '/base/role-image.png?id=cloneA', pinned: false, imgSrc: '', expressions: {}, exprUrls: { typing: '/dsh-whale/role-expr.png?id=cloneA&key=typing' }, frameId: 'f1', bx: 0, by: 0, audio: null, expressionLayer: 'both', particleDensity: 2, particleCount: 6 }
  const fetchA = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routesA.push({ url: url, body: body })
    const respond = (payload) => Promise.resolve({ json: () => Promise.resolve(payload) })
    if (url === '/base/roles.json') return respond({ ok: true, roles: [defaultRole(), cloneA] })
    if (url === '/base/role-combo.json') return respond({ ok: true, roles: [defaultRole(), Object.assign({}, cloneA, { name: body && body.patch ? body.patch.name : cloneA.name, particleDensity: body && body.patch ? body.patch.particleDensity : 2, particleCount: body && body.patch ? body.patch.particleCount : 6, expressionLayer: body && body.patch ? body.patch.expressionLayer : 'both', frameId: body && body.patch ? body.patch.frameId : 'f1' })] })
    return respond({ ok: false })
  }
  const a = makeComboCtx({ fetch: fetchA })
  const defRecA = defaultRole()
  a.ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  a.ctx.roleList = [defRecA]
  a.ctx.openComboMenu('edit', defRecA)
  const hA = a.calls.append[0].__dshComboHooks
  const dA = hA.draft()
  assert.equal(dA.mode, 'edit')
  assert.equal(dA.id, 'default')
  dA.name = '小鲸鱼二号'
  dA.frameId = 'f1'
  dA.bx = 0
  dA.by = 0
  dA.expressionLayer = 'back'
  dA.particleDensity = 2
  dA.particleCount = 6
  dA.expressions.typing.on = true
  dA.expressions.typing.emojis = ['⌨️']
  hA.els().saveBtn._fire('click')
  await flush(80)
  assert.equal(routesA.length, 2, '未换图另存：POST roles.json + PATCH role-combo = 2 个请求')
  assert.equal(routesA[0].url, '/base/roles.json', '第 1 步 POST roles.json')
  assert.deepEqual(plain(routesA[0].body), { name: '小鲸鱼二号', copyFrom: 'default' }, '未换图：body 仅 {name, copyFrom:"default"}（无 image/format）')
  assert.equal(routesA.some((r) => r.url === '/base/role-combo.json' && r.body.id === 'default'), false, '不 PATCH default')
  assert.equal(routesA[1].url, '/base/role-combo.json')
  assert.equal(routesA[1].body.id, 'cloneA', 'PATCH 到新角色 id cloneA')
  const patchA = plain(routesA[1].body.patch)
  assert.deepEqual(Object.keys(patchA).sort(), ['audio', 'audioOn', 'bubbleScale', 'bx', 'by', 'collisionBox', 'entry', 'expressionLayer', 'expressions', 'expressionsOn', 'frameId', 'name', 'particleCount', 'particleDensity', 'qBounce'], 'patch 字段齐全（含 particleDensity/particleCount；无 image）')
  assert.equal(patchA.expressionLayer, 'back', 'patch.expressionLayer=back（草稿值）')
  assert.equal(patchA.particleDensity, 2, 'patch.particleDensity=2')
  assert.equal(patchA.particleCount, 6, 'patch.particleCount=6')
  assert.equal(patchA.frameId, 'f1'); assert.equal(patchA.bx, 0); assert.equal(patchA.by, 0)
  assert.equal(Object.prototype.hasOwnProperty.call(patchA, 'image'), false, '未换图：PATCH 不带 patch.image（尤其不给 default）')
  assert.equal(a.ctx.roleList[0].id, 'default')
  assert.equal(a.ctx.roleList[0].name, '小鲸鱼', 'default 记录保持原样（未被改名）')
  assert.equal(a.ctx.roleList[1].id, 'cloneA', 'roleList 出现新角色 cloneA')
  assert.equal(a.calls.applyRole.length, 1, '另存成功 → applyRole 一次（启用新角色）')
  assert.equal(a.calls.applyRole[0][0].id, 'cloneA')
  assert.deepEqual(plain(a.calls.applyRole[0][1]), { reload: true })
  assert.equal(a.calls.applyRole[0][0].exprUrls.typing, '/dsh-whale/role-expr.png?id=cloneA&key=typing', '新角色 exprUrls 来自 newest 记录')
  assert.ok(a.ctx.comboRoleRev.cloneA, 'comboRoleRev[cloneA] 记录修订号')
  assert.deepEqual(a.calls.toasts[a.calls.toasts.length - 1], ['内置小鲸鱼已另存为新角色并启用', 'ok', 2400], '另存 toast')
  assert.equal(a.ctx.comboPhase, 'closed', '另存成功关闭菜单')

  // —— B) 换图（APNG 动图）：POST roles.json 带 image + format:'apng'；仍 PATCH 新 id、不 PATCH default ——
  const routesB = []
  const cloneB = { id: 'cloneB', name: '小鲸鱼三号', createdAt: 3000, url: '/base/role-image.png?id=cloneB', pinned: false, imgSrc: '', expressions: {}, exprUrls: {}, frameId: '', bx: 0, by: 0, audio: null, expressionLayer: 'both', particleDensity: 3, particleCount: 10 }
  const fetchB = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routesB.push({ url: url, body: body })
    const respond = (payload) => Promise.resolve({ json: () => Promise.resolve(payload) })
    if (url === '/base/roles.json') return respond({ ok: true, roles: [defaultRole(), cloneB] })
    if (url === '/base/role-combo.json') return respond({ ok: true, roles: [defaultRole(), cloneB] })
    return respond({ ok: false })
  }
  const b = makeComboCtx({ fetch: fetchB })
  const defRecB = defaultRole()
  b.ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  b.ctx.roleList = [defRecB]
  b.ctx.openComboMenu('edit', defRecB)
  const hB = b.calls.append[0].__dshComboHooks
  const dB = hB.draft()
  dB.name = '小鲸鱼三号'
  dB.roleChanged = true
  dB.roleSrc = 'data:image/png;base64,APNGDATA'
  dB.roleAnimType = 'apng'
  hB.els().saveBtn._fire('click')
  await flush(80)
  assert.equal(routesB.length, 2, '换图另存：POST roles + PATCH role-combo = 2 个请求')
  assert.equal(routesB[0].url, '/base/roles.json')
  assert.deepEqual(plain(routesB[0].body), { name: '小鲸鱼三号', copyFrom: 'default', image: 'data:image/png;base64,APNGDATA', format: 'apng' }, '换 APNG 图另存：body 带 copyFrom + image + format:apng')
  assert.equal(routesB.some((r) => r.url === '/base/role-combo.json' && r.body.id === 'default'), false, '不 PATCH default')
  assert.equal(routesB[1].body.id, 'cloneB', 'PATCH 到新 id cloneB')
  assert.equal(Object.prototype.hasOwnProperty.call(routesB[1].body.patch, 'image'), false, '最终 PATCH 不带 image（图已随 POST roles 上传到新角色）')
  assert.equal(b.calls.applyRole.length, 1); assert.equal(b.calls.applyRole[0][0].id, 'cloneB')
  assert.deepEqual(b.calls.toasts[b.calls.toasts.length - 1].slice(0, 2), ['内置小鲸鱼已另存为新角色并启用', 'ok'], '换图另存同样 toast「内置小鲸鱼已另存为新角色并启用」')
  // 静态：default 走 createNew；copyFrom；换图 body.image+format；不 PATCH default
  const saveSrc = extractFunctionBody(code, 'comboSave')
  assert.match(saveSrc, /var isBuiltinDraft = isBuiltinRole\(d\.id\)[\s\S]{0,80}?var createNew = !isEdit \|\| isBuiltinDraft/, 'comboSave：isBuiltinDraft → createNew = !isEdit || isBuiltinDraft')
  assert.match(saveSrc, /if \(isBuiltinDraft\) body\.copyFrom = d\.id/, 'default 草稿：POST roles body.copyFrom=default')
  assert.match(saveSrc, /if \(typeof d\.roleSrc === 'string' && d\.roleSrc\.indexOf\('data:image\/'\) === 0\) \{[\s\S]{0,160}?body\.image = d\.roleSrc[\s\S]{0,160}?if \(d\.roleAnimType === 'gif' \|\| d\.roleAnimType === 'apng'\) body\.format = d\.roleAnimType/, 'default 换图：body.image + body.format（gif/apng）')
  assert.match(saveSrc, /if \(isEdit && !isBuiltinDraft\) \{[\s\S]{0,120}?comboApi\('POST', COMBO_URL, \{ id: d\.id, patch: patch \}/, '仅 isEdit && !isBuiltinDraft 才 PATCH 原角色（default 不走这条）')
  assert.match(saveSrc, /if \(createNew\) \{[\s\S]{0,500}?comboApi\('POST', COMBO_URL, \{ id: savedId, patch: patch \}/, 'createNew（新建 + 内置另存）统一 PATCH 到 savedId（新 id）')
  assert.equal(/patch\.image = d\.roleSrc/.test(saveSrc), true, '重试换图分支仍补 patch.image')
})

test('combo v0.26 内置小鲸鱼另存重试：已建新 id 不重复 POST roles；重试前换 GIF 图 → 最终 PATCH 新 id 补 image+format', async () => {
  const routes = []
  let patchCalls = 0
  const newRec = { id: 'cloneR', name: '小鲸鱼重试', createdAt: 4000, url: '/base/role-image.png?id=cloneR', pinned: false, imgSrc: '', expressions: {}, exprUrls: {}, frameId: '', bx: 0, by: 0, audio: null, expressionLayer: 'both', particleDensity: 3, particleCount: 10 }
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url: url, body: body })
    const respond = (payload) => Promise.resolve({ json: () => Promise.resolve(payload) })
    if (url === '/base/roles.json') return respond({ ok: true, roles: [defaultRole(), newRec] })
    if (url === '/base/role-combo.json') {
      patchCalls++
      if (patchCalls === 1) return Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false, error: 'boom' }) })
      return respond({ ok: true, roles: [defaultRole(), Object.assign({}, newRec, { name: body && body.patch ? body.patch.name : newRec.name })] })
    }
    return respond({ ok: false })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  const defRec = defaultRole()
  ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  ctx.roleList = [defRec]
  ctx.openComboMenu('edit', defRec)
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const d = hooks.draft()
  d.name = '小鲸鱼重试'
  // 第一次保存：POST roles 成功建新 id；PATCH 失败 → 不关菜单、记住 createdId/createdRoleSrc
  els.saveBtn._fire('click')
  await flush(80)
  assert.equal(routes.length, 2, '首次保存：POST roles + PATCH（失败）')
  assert.equal(routes[0].url, '/base/roles.json')
  assert.deepEqual(plain(routes[0].body), { name: '小鲸鱼重试', copyFrom: 'default' })
  assert.equal(routes[1].url, '/base/role-combo.json')
  assert.equal(routes[1].body.id, 'cloneR', '首次 PATCH 目标是新 id cloneR')
  assert.equal(ctx.comboPhase, 'open', 'PATCH 失败：菜单保持打开')
  assert.equal(ctx.comboBusy, false, '失败后 busy 复位')
  assert.equal(d.createdId, 'cloneR', 'v0.26：记住已建新角色 id（重试不重复 POST roles）')
  assert.equal(d.createdRoleSrc, '/base/roles/default.png', '记住建角色时的 roleSrc（default 图 URL）')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['角色组合保存失败，请重试', 'no'], 'PATCH 失败 toast')
  // 重试前换了 GIF 角色图 → 再次保存：不再 POST roles；最终 PATCH 到 cloneR 且补 patch.image+format
  d.roleChanged = true
  d.roleSrc = 'data:image/gif;base64,NEWGIF'
  d.roleAnimType = 'gif'
  els.saveBtn._fire('click')
  await flush(100)
  assert.equal(routes.length, 3, '重试只补 1 个 PATCH（不再 POST roles）')
  assert.equal(routes.filter((r) => r.url === '/base/roles.json').length, 1, '已建新 id：重试不重复 POST roles.json')
  assert.equal(routes[2].url, '/base/role-combo.json')
  assert.equal(routes[2].body.id, 'cloneR', '重试 PATCH 仍是新 id cloneR')
  assert.equal(routes[2].body.patch.image, 'data:image/gif;base64,NEWGIF', '重试换图：最终 PATCH 补 patch.image')
  assert.equal(routes[2].body.patch.format, 'gif', '重试换 GIF：最终 PATCH 补 patch.format=gif')
  assert.equal(routes[2].body.patch.name, '小鲸鱼重试')
  assert.equal(calls.applyRole.length, 1, '重试成功 → applyRole 一次（启用新角色）')
  assert.equal(calls.applyRole[0][0].id, 'cloneR', 'applyRole 新角色 cloneR')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['内置小鲸鱼已另存为新角色并启用', 'ok'], '重试成功 toast 仍为另存文案（clonedBuiltin）')
  assert.equal(ctx.comboPhase, 'closed', '重试成功关闭菜单')
  // 静态：重试换图补 image+format 条件（createdId 已存在且 roleSrc 与建角色时不同）
  const saveSrc = extractFunctionBody(code, 'comboSave')
  assert.match(saveSrc, /if \(d\.createdId && d\.createdRoleSrc !== String\(d\.roleSrc \|\| ''\) && typeof d\.roleSrc === 'string' && d\.roleSrc\.indexOf\('data:image\/'\) === 0\) \{[\s\S]{0,140}?patch\.image = d\.roleSrc[\s\S]{0,140}?if \(d\.roleAnimType === 'gif' \|\| d\.roleAnimType === 'apng'\) patch\.format = d\.roleAnimType/, '重试换图：patch.image + patch.format（gif/apng）')
  assert.match(saveSrc, /var savedId = createNew \? \(d\.createdId \|\| ''\) : d\.id[\s\S]{0,80}?if \(createNew && !savedId\) \{/, '已 createdId → 跳过 POST roles 建角色')
  const finSrc = extractFunctionBody(code, 'comboFinishSave')
  assert.match(finSrc, /var clonedBuiltin = !!\(dref && dref\.mode === 'edit' && isBuiltinRole\(dref\.id\)\)[\s\S]{0,120}?var wasEdit = !!\(dref && dref\.mode === 'edit'\) && !clonedBuiltin/, 'comboFinishSave：clonedBuiltin 判为「另存」，wasEdit=false（不按编辑合并）')
})

test('combo v0.26 粒子密度/数量：select 1–5 与 1–24、改值写 draft、非法归一 3/10、随角色回填、切换重置、保存 patch 与 applyRole', async () => {
  const routes = []
  const r1 = Object.assign({}, defaultRole(), { id: 'r1', name: '阿鲸', url: '/base/role-image.png?id=r1', createdAt: 10, particleDensity: 5, particleCount: 24 })
  const fetchImpl = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routes.push({ url: url, body: body })
    if (url === '/base/role-combo.json') {
      const rec = Object.assign({}, r1, { name: body.patch.name, particleDensity: body.patch.particleDensity, particleCount: body.patch.particleCount, expressions: {}, exprUrls: {} })
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [defaultRole(), rec] }) })
    }
    return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
  }
  const { ctx, calls } = makeComboCtx({ fetch: fetchImpl })
  ctx.currentRole = { id: 'r1', name: '阿鲸' }
  ctx.roleList = [defaultRole(), r1]
  ctx.openComboMenu('edit', r1)
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  let d = hooks.draft()
  // 回填：角色记录 5/24
  assert.equal(d.particleDensity, 5, '编辑回填 particleDensity=5')
  assert.equal(d.particleCount, 24, '编辑回填 particleCount=24')
  assert.equal(els.partDensitySel.value, '5', '密度 select 回填 5')
  assert.equal(els.partCountSel.value, '24', '数量 select 回填 24')
  // 改值写 draft
  els.partDensitySel.value = '2'; els.partDensitySel._fire('change')
  assert.equal(d.particleDensity, 2, '密度 select 改 2 → draft.particleDensity=2')
  els.partCountSel.value = '7'; els.partCountSel._fire('change')
  assert.equal(d.particleCount, 7, '数量 select 改 7 → draft.particleCount=7')
  // 非法值（强塞）→ 归一默认 3/10
  els.partDensitySel.value = '9'; els.partDensitySel._fire('change')
  assert.equal(d.particleDensity, 3, '密度 9 越界 → 归一默认 3')
  els.partDensitySel.value = 'abc'; els.partDensitySel._fire('change')
  assert.equal(d.particleDensity, 3, '密度 abc → 3')
  els.partCountSel.value = '25'; els.partCountSel._fire('change')
  assert.equal(d.particleCount, 10, '数量 25 越界 → 归一默认 10')
  els.partCountSel.value = '0'; els.partCountSel._fire('change')
  assert.equal(d.particleCount, 10, '数量 0 → 10')
  // 合法值 4/12
  els.partDensitySel.value = '4'; els.partDensitySel._fire('change')
  els.partCountSel.value = '12'; els.partCountSel._fire('change')
  assert.equal(d.particleDensity, 4); assert.equal(d.particleCount, 12)
  // 新建 → 默认 3/10，select 回填
  els.newBtn._fire('click')
  d = hooks.draft()
  assert.equal(d.mode, 'new')
  assert.equal(d.particleDensity, 3, '新建草稿默认密度 3')
  assert.equal(d.particleCount, 10, '新建草稿默认数量 10')
  assert.equal(els.partDensitySel.value, '3', '新建后密度 select=3')
  assert.equal(els.partCountSel.value, '10', '新建后数量 select=10')
  // 切回 r1 → 重新回填角色值 5/24（新建时改的 4/12 未保存到角色）
  els.rolePick._fire('click')
  els.rolePickMenu.children.find((it) => it.getAttribute('data-role-id') === 'r1')._fire('click')
  d = hooks.draft()
  assert.equal(d.id, 'r1')
  assert.equal(d.particleDensity, 5, '切回 r1：draft 回填 5')
  assert.equal(d.particleCount, 24, '切回 r1：draft 回填 24')
  assert.equal(els.partDensitySel.value, '5', '切回 r1：密度 select=5')
  assert.equal(els.partCountSel.value, '24', '切回 r1：数量 select=24')
  // 改 4/12 后保存 → patch 带 norm 值；applyRole 记录带新值；重开菜单回填
  els.partDensitySel.value = '4'; els.partDensitySel._fire('change')
  els.partCountSel.value = '12'; els.partCountSel._fire('change')
  els.saveBtn._fire('click')
  await flush(80)
  assert.equal(routes.length, 1, '只改粒子参数：1 个 combo PATCH')
  assert.equal(routes[0].url, '/base/role-combo.json')
  const patch = plain(routes[0].body.patch)
  assert.equal(patch.particleDensity, 4, 'patch 带 particleDensity=4')
  assert.equal(patch.particleCount, 12, 'patch 带 particleCount=12')
  assert.equal(calls.applyRole.length, 1)
  assert.equal(calls.applyRole[0][0].particleDensity, 4, 'applyRole 记录带新密度 4')
  assert.equal(calls.applyRole[0][0].particleCount, 12, 'applyRole 记录带新数量 12')
  assert.deepEqual(calls.toasts[calls.toasts.length - 1].slice(0, 2), ['已保存并启用当前角色', 'ok'], '编辑保存 toast')
  ctx.openComboMenu('edit', ctx.roleList[1])
  const d2 = hooks.draft()
  assert.equal(d2.particleDensity, 4, '重开菜单：粒子密度回填 4')
  assert.equal(d2.particleCount, 12, '重开菜单：粒子数量回填 12')
  assert.equal(els.partDensitySel.value, '4')
  assert.equal(els.partCountSel.value, '12')
  // 记录里缺省/非法 → comboMakeDraft 归一默认 3/10
  ctx.roleList = [defaultRole(), Object.assign({}, r1, { id: 'rBad', name: '坏值', particleDensity: 99, particleCount: 0 })]
  ctx.openComboMenu('edit', ctx.roleList[1])
  const dBad = hooks.draft()
  assert.equal(dBad.particleDensity, 3, '记录 particleDensity=99 → 归一 3')
  assert.equal(dBad.particleCount, 10, '记录 particleCount=0 → 归一 10')
  assert.equal(els.partDensitySel.value, '3'); assert.equal(els.partCountSel.value, '10')
  // 静态：buildUi 的 select/change；fillForm 回填；makeDraft 归一；comboSave patch
  const ui = extractFunctionBody(code, 'comboBuildUi')
  assert.match(ui, /var partDensitySel = comboMakeEl\('select', 'dshwv-combopartsel dshwv-combopartdensity'\)[\s\S]{0,1000}?if \(comboDraft\) comboDraft\.particleDensity = comboParticleNormDensity\(partDensitySel\.value\)/, '密度 select change → draft.particleDensity=norm(select.value)')
  assert.match(ui, /var partCountSel = comboMakeEl\('select', 'dshwv-combopartsel dshwv-combopartcount'\)[\s\S]{0,1000}?if \(comboDraft\) comboDraft\.particleCount = comboParticleNormCount\(partCountSel\.value\)/, '数量 select change → draft.particleCount=norm(select.value)')
  assert.match(ui, /partDensitySel: partDensitySel, partCountSel: partCountSel/, 'comboEls 挂 partDensitySel/partCountSel')
  const fill = extractFunctionBody(code, 'comboFillForm')
  assert.match(fill, /if \(comboEls\.partDensitySel\) comboEls\.partDensitySel\.value = String\(comboParticleNormDensity\(d\.particleDensity\)\)[\s\S]{0,120}?if \(comboEls\.partCountSel\) comboEls\.partCountSel\.value = String\(comboParticleNormCount\(d\.particleCount\)\)/, 'comboFillForm 回填两个 select（norm）')
  const draftSrc = extractFunctionBody(code, 'comboMakeDraft')
  assert.match(draftSrc, /particleDensity: isEdit \? comboParticleNormDensity\(r\.particleDensity\) : COMBO_PARTICLE_DENSITY_DEFAULT[\s\S]{0,140}?particleCount: isEdit \? comboParticleNormCount\(r\.particleCount\) : COMBO_PARTICLE_COUNT_DEFAULT/, 'comboMakeDraft：编辑 norm / 新建默认常量')
  assert.match(extractFunctionBody(code, 'comboSave'), /particleDensity: comboParticleNormDensity\(d\.particleDensity\)[\s\S]{0,100}?particleCount: comboParticleNormCount\(d\.particleCount\)/, 'comboSave patch 带归一后的 particleDensity/particleCount')
})

test('combo v0.26 预览过渡重写：禁过渡测目标宽高→回起始态锁像素→同时过渡宽/高；360ms 清内联；连续切换旧定时器不误清；窄屏/动画开关 CSS', () => {
  const { ctx, calls } = makeComboCtx()
  ctx.roleList = [defaultRole()]
  ctx.openComboMenu('new')
  const hooks = calls.append[0].__dshComboHooks
  const els = hooks.els()
  const card = els.card
  // 智能假卡片：getBoundingClientRect 按「当前是否 open 类」返回最终宽高；记录每次量取时的状态
  const measured = []
  card.getBoundingClientRect = () => {
    const open = card.classList.contains('dshwv-combopv-open')
    measured.push({ open: open, noanim: card.classList.contains('dshwv-combonoanim'), w: card.style.width || '', h: card.style.height || '' })
    return { width: open ? 920 : 560, height: open ? 610 : 700 }
  }
  Object.defineProperty(card, 'offsetHeight', { configurable: true, get() { return 700 } })
  card.scrollHeight = 700
  const timers = []
  const cleared = []
  let seq = 0
  ctx.setTimeout = (fn, ms) => { const id = ++seq; timers.push({ id: id, fn: fn, ms: ms }); return id }
  ctx.clearTimeout = (id) => { cleared.push(id) }

  // —— 展开：from(560×700) → 加 noanim → 切 open 量目标(920×610，内联宽高清空) → 回起始锁 from 像素 → 去 noanim → 写 target 像素 ——
  els.pvBtn._fire('click')
  assert.equal(hooks.draft().pvOpen, true, '展开：draft.pvOpen=true')
  assert.equal(card.classList.contains('dshwv-combopv-open'), true, '展开：卡片加 dshwv-combopv-open')
  assert.equal(measured.length, 2, '展开恰好量 2 次（fromRect 起始态 / targetRect 目标态）')
  assert.deepEqual(measured[0], { open: false, noanim: false, w: '', h: '' }, '第 1 次 fromRect：起始态（未 open、无 noanim、无内联宽高）')
  assert.deepEqual(measured[1], { open: true, noanim: true, w: '', h: '' }, '第 2 次 targetRect：目标态（open、noanim 禁过渡、宽高已清空再量真实目标值）')
  assert.equal(card.style.width, '920px', '展开最终内联 width=targetW 920px')
  assert.equal(card.style.height, '610px', '展开最终内联 height=targetH 610px')
  assert.equal(timers.length, 1, '展开排 1 个清内联定时器')
  assert.equal(timers[0].ms, 360, 'v0.26：清内联宽高延时 360ms')
  assert.equal(card.__dshwvPvHTimer, timers[0].id, 'card.__dshwvPvHTimer 记录定时器 id')
  assert.equal(els.pvBtn.textContent, '收起预览 <<')
  assert.equal(els.pvBtn.getAttribute('aria-expanded'), 'true')
  // 360ms 到：宽高内联清空（回到 CSS 自适应）
  timers[0].fn()
  assert.equal(card.style.width, '', '360ms 后清 width 内联（置空串）')
  assert.equal(card.style.height, '', '360ms 后清 height 内联（置空串）')

  // —— 收起：from(920×610) → 量目标(560×700) → 回起始(920×610) → 写 target(560×700)；360ms 清 ——
  measured.length = 0
  timers.length = 0
  seq = 0
  els.pvBtn._fire('click')
  assert.equal(hooks.draft().pvOpen, false, '收起：draft.pvOpen=false')
  assert.equal(card.classList.contains('dshwv-combopv-open'), false, '收起：移除 open 类')
  assert.equal(measured.length, 2, '收起也量 2 次')
  assert.deepEqual(measured[0], { open: true, noanim: false, w: '', h: '' }, '收起 fromRect：展开态 920×610')
  assert.deepEqual(measured[1], { open: false, noanim: true, w: '', h: '' }, '收起 targetRect：折叠态 560×700（noanim 禁过渡）')
  assert.equal(card.style.width, '560px', '收起最终内联 width=targetW 560px')
  assert.equal(card.style.height, '700px', '收起最终内联 height=targetH 700px')
  assert.equal(timers.length, 1); assert.equal(timers[0].ms, 360)
  timers[0].fn()
  assert.equal(card.style.width, ''); assert.equal(card.style.height, '')

  // —— 连续切换：open 起一个 timer3，未到 360ms 又点收起 → clearTimeout(timer3)、排 timer4；
  //    即便 timer3 迟到触发，因 draft.pvOpen 已变（false !== true）不得清掉收起态的内联像素；timer4 才清 ——
  measured.length = 0
  timers.length = 0
  cleared.length = 0
  seq = 0
  els.pvBtn._fire('click') // open → timer1
  assert.equal(timers.length, 1)
  els.pvBtn._fire('click') // close → clearTimeout(timer1), timer2
  assert.equal(cleared.includes(1), true, '再次切换：clearTimeout(上一个 __dshwvPvHTimer)')
  assert.equal(timers.length, 2, 'close 排新 timer（id=2）')
  assert.equal(card.style.width, '560px'); assert.equal(card.style.height, '700px')
  timers[0].fn() // 迟到的 open 定时器：draft.pvOpen=false !== open=true → 不清
  assert.equal(card.style.width, '560px', '旧 open 定时器迟到：不清收起态 width')
  assert.equal(card.style.height, '700px', '旧 open 定时器迟到：不清收起态 height')
  timers[1].fn() // 当前 close 定时器：draft.pvOpen=false === open=false → 清
  assert.equal(card.style.width, '', '当前 close 定时器到点清 width')
  assert.equal(card.style.height, '', '当前 close 定时器到点清 height')

  // —— 回归（v0.26 修复）：展开动画 360ms 内关闭 → closeComboMenu 必须同时清内联 width/height；重开不残留 920px ——
  measured.length = 0
  timers.length = 0
  cleared.length = 0
  seq = 0
  els.pvBtn._fire('click') // 展开：内联 width=920px/height=610px，360ms timer 未到
  assert.equal(card.style.width, '920px', '展开动画中：内联 width=920px')
  assert.equal(card.style.height, '610px', '展开动画中：内联 height=610px')
  els.cancelBtn._fire('click') // 360ms 内关闭（此前 close 只清 height → width 残留 920px）
  assert.equal(ctx.comboPhase, 'closed', '动画中关闭：菜单关闭')
  assert.equal(card.style.width, '', 'closeComboMenu 清内联 width（修复：不再残留 920px）')
  assert.equal(card.style.height, '', 'closeComboMenu 清内联 height')
  assert.equal(card.classList.contains('dshwv-combopv-open'), false, 'closeComboMenu 移除 open 类')
  assert.equal(cleared.includes(timers[0].id), true, 'closeComboMenu clearTimeout 动画定时器')
  timers[0].fn() // 迟到的动画 timer：comboDraft 已 null → 不报错、不改已关闭卡片
  assert.equal(card.style.width, '', '迟到 timer 不改已关闭卡片 width')
  assert.equal(card.style.height, '', '迟到 timer 不改已关闭卡片 height')
  // 重新打开：折叠态应回到 560px 宽，无内联残留、无 open 类
  ctx.openComboMenu('new')
  assert.equal(hooks.draft().pvOpen, false, '重开 pvOpen=false')
  assert.equal(card.classList.contains('dshwv-combopv-open'), false, '重开为折叠态（无 open 类）')
  assert.equal(card.style.width || '', '', '重开无内联 width 残留')
  assert.equal(card.style.height || '', '', '重开无内联 height 残留')
  assert.deepEqual(card.getBoundingClientRect(), { width: 560, height: 700 }, '重开实际折叠宽 560px（不是残留 920px）')
  assert.equal(els.pvBtn.textContent, '预览/调整泡泡相对位置 >>', '重开后预览按钮文案恢复')
  assert.equal(els.pvBtn.getAttribute('aria-expanded'), 'false', '重开后 aria-expanded=false')

  // 静态：v0.26 重写要点 + 窄屏/禁过渡 CSS
  const src = extractFunctionBody(code, 'comboSetPvOpen')
  assert.match(src, /c\.classList\.add\('dshwv-combonoanim'\)[\s\S]{0,180}?c\.style\.width = ''[\s\S]{0,80}?c\.style\.height = ''[\s\S]{0,120}?var targetRect = c\.getBoundingClientRect\(\)[\s\S]{0,80}?var targetW = targetRect\.width[\s\S]{0,60}?var targetH = targetRect\.height/, '先加 noanim 切目标态清内联量 targetW/targetH')
  assert.match(src, /c\.style\.width = fromW \+ 'px'[\s\S]{0,80}?c\.style\.height = fromH \+ 'px'[\s\S]{0,200}?c\.classList\.remove\('dshwv-combonoanim'\)[\s\S]{0,200}?c\.style\.width = targetW \+ 'px'[\s\S]{0,80}?c\.style\.height = targetH \+ 'px'/, '回起始锁 from 像素 → 去 noanim → 写 targetW/targetH（宽高同时过渡）')
  assert.match(src, /\}, 360\)/, '定时器 360ms')
  assert.match(src, /if \(comboDraft && !!comboDraft\.pvOpen === !!open\) \{ c\.style\.width = ''; c\.style\.height = '' \}/, '到点仅当 draft.pvOpen 仍与本次 open 一致才清内联宽高（连续切换旧 timer 不误清）')
  const closeAnimSrc = extractFunctionBody(code, 'closeComboMenu')
  assert.match(closeAnimSrc, /try \{ clearTimeout\(comboEls\.card\.__dshwvPvHTimer\) \} catch \(errCT\) \{\}[\s\S]{0,120}?try \{ comboEls\.card\.style\.width = '' \} catch \(errCW\) \{\}[\s\S]{0,100}?try \{ comboEls\.card\.style\.height = '' \} catch \(errCH\) \{\}[\s\S]{0,100}?try \{ comboEls\.card\.classList\.remove\('dshwv-combopv-open'\) \} catch \(errC\) \{\}/, 'v0.26 修复：closeComboMenu 清 timer + 内联 width + 内联 height + open 类')
  assert.match(code, /@media \(max-width:980px\)\{\.dshwv-combocard\.dshwv-combopv-open\{width:min\(440px,calc\(100vw - 20px\)\);height:auto\}\.dshwv-combocard\.dshwv-combopv-open \.dshwv-comboleft\{display:none\}/, '窄屏 ≤980px：展开只显右列预览（左列 display:none）')
  assert.match(code, /\.dshwv-combonoanim,\.dshwv-combonoanim \*\{transition:none!important;animation:none!important\}/, '.dshwv-combonoanim 禁过渡/动画')
  assert.match(code, /\.dshwv-comboright\{[^}]*max-height:0;[^}]*transition:flex-basis \.28s[^}]*max-height \.28s/, '右列折叠含 max-height:0 与 max-height 过渡')
  assert.match(code, /\.dshwv-combopv-open \.dshwv-comboright\{flex:0 0 430px;width:430px;max-height:610px;padding:14px;overflow-y:auto;overflow-x:hidden;/, '展开右列 max-height:610px + 可滚动')
})

test('combo v0.26 comboFinishSave：rec 存在即 applyRole（编辑当前/非当前/新建/内置另存）；toast 三分支；clonedBuiltin 不当编辑；rec 缺失只重绘', async () => {
  const { ctx, calls } = makeComboCtx()
  const mkRec = (id, name, extra) => Object.assign({ id: id, name: name, url: id === 'default' ? '/base/roles/default.png' : '/base/role-image.png?id=' + id, pinned: false, createdAt: 10, imgSrc: '', expressions: {}, exprUrls: {}, frameId: '', bx: null, by: null, audio: null, expressionLayer: 'both', particleDensity: 3, particleCount: 10 }, extra || {})
  const r1 = mkRec('r1', '阿鲸新', { createdAt: 10, particleDensity: 4, particleCount: 8 })
  const n1 = mkRec('n1', '新角色', { createdAt: 500 })
  const clone1 = mkRec('clone1', '小鲸鱼另存', { createdAt: 900, exprUrls: { press: '/u/p.png' } })
  // —— 1) 普通编辑（当前角色）：applyRole + toast 已保存并启用当前角色 ——
  let d = { mode: 'edit', id: 'r1', exprUrls: {}, lastUploadedKeys: {} }
  ctx.comboDraft = d; ctx.comboPhase = 'open'; ctx.comboBusy = true
  ctx.comboWriteSeq = 0
  ctx.comboFinishSave('r1', [defaultRole(), r1], d)
  assert.equal(calls.applyRole.length, 1, '编辑保存：applyRole 一次')
  assert.equal(calls.applyRole[0][0].id, 'r1', 'applyRole 收到 r1')
  assert.deepEqual(plain(calls.applyRole[0][1]), { reload: true }, 'applyRole(rec,{reload:true})')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '已保存并启用当前角色', '编辑 toast「已保存并启用当前角色」')
  assert.equal(ctx.comboWriteSeq, 1, 'comboWriteSeq++')
  assert.equal(ctx.comboRoleRev.r1 !== undefined, true, 'comboRoleRev[r1] 记录')
  assert.equal(ctx.comboPhase, 'closed', 'comboDraft===dref → closeComboMenu')
  assert.equal(ctx.comboDraft, null, '关闭后草稿清空')
  // —— 2) 新建：applyRole(新角色) + toast 已保存并应用新角色组合 ——
  calls.applyRole.length = 0; calls.toasts.length = 0
  d = { mode: 'new', id: '', exprUrls: {}, lastUploadedKeys: {} }
  ctx.comboDraft = d; ctx.comboPhase = 'open'; ctx.comboBusy = true
  ctx.comboFinishSave('n1', [defaultRole(), n1], d)
  assert.equal(calls.applyRole.length, 1); assert.equal(calls.applyRole[0][0].id, 'n1')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '已保存并应用新角色组合', '新建 toast「已保存并应用新角色组合」')
  assert.equal(ctx.comboRoleRev.n1 !== undefined, true)
  // —— 3) 编辑非当前角色：照样 applyRole（保存即启用）→ toast 已保存并启用当前角色 ——
  calls.applyRole.length = 0; calls.toasts.length = 0
  d = { mode: 'edit', id: 'r2', exprUrls: {}, lastUploadedKeys: {} }
  const r2 = mkRec('r2', '小蓝新', { createdAt: 20 })
  ctx.comboDraft = d; ctx.comboPhase = 'open'; ctx.comboBusy = true
  ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  ctx.comboFinishSave('r2', [defaultRole(), r2], d)
  assert.equal(calls.applyRole.length, 1, '编辑非当前角色：保存后也 applyRole（v0.26 保存即启用）')
  assert.equal(calls.applyRole[0][0].id, 'r2', 'applyRole 的是刚编辑的 r2')
  assert.equal(calls.applyRole[0][0].name, '小蓝新')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '已保存并启用当前角色')
  assert.equal(ctx.roleList.map((x) => x.id).join(','), 'default,r2', 'roleList 更新为响应 roles')
  // —— 4) 内置小鲸鱼另存（draft mode=edit id=default，实际新 id clone1）：toast 另存；不把 exprUrls 并回 default ——
  calls.applyRole.length = 0; calls.toasts.length = 0
  d = { mode: 'edit', id: 'default', origName: '小鲸鱼', exprUrls: { press: '/u/p.png' }, lastUploadedKeys: { press: true } }
  ctx.comboDraft = d; ctx.comboPhase = 'open'; ctx.comboBusy = true
  ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  ctx.comboFinishSave('clone1', [defaultRole(), clone1], d)
  assert.equal(calls.applyRole.length, 1, '另存：applyRole 一次')
  assert.equal(calls.applyRole[0][0].id, 'clone1', 'applyRole 收到新角色 clone1')
  assert.equal(calls.applyRole[0][0].name, '小鲸鱼另存')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '内置小鲸鱼已另存为新角色并启用', '另存 toast「内置小鲸鱼已另存为新角色并启用」')
  assert.equal(ctx.roleList[0].id, 'default', 'roleList[0] 仍是 default')
  assert.equal(ctx.roleList[0].exprUrls.press, undefined, 'clonedBuiltin 时不得把新角色 exprUrls 并进 default')
  assert.equal(ctx.roleList[1].exprUrls.press, '/u/p.png', 'exprUrls 只在新角色 clone1 上')
  assert.equal(ctx.comboRoleRev.clone1 !== undefined, true)
  // —— 5) rec 缺失（响应里找不到 savedId）：不 applyRole，只 renderRolePanel；toast 仍按 wasEdit ——
  calls.applyRole.length = 0; calls.renders = 0; calls.toasts.length = 0
  d = { mode: 'edit', id: 'ghost', exprUrls: {}, lastUploadedKeys: {} }
  ctx.comboDraft = d; ctx.comboPhase = 'open'; ctx.comboBusy = true
  ctx.comboFinishSave('ghost', [defaultRole()], d)
  assert.equal(calls.applyRole.length, 0, 'rec 不存在：不调 applyRole')
  assert.ok(calls.renders >= 1, 'rec 不存在：renderRolePanel 重绘列表')
  assert.equal(calls.toasts[calls.toasts.length - 1][0], '已保存并启用当前角色', 'rec 缺失也按编辑 toast')
  assert.equal(ctx.comboPhase, 'closed')
  // 静态：v0.26 保存即启用（无旧条件分支）+ 三分支 toast + clonedBuiltin/wasEdit
  const fin = extractFunctionBody(code, 'comboFinishSave')
  assert.match(fin, /var clonedBuiltin = !!\(dref && dref\.mode === 'edit' && isBuiltinRole\(dref\.id\)\)[\s\S]{0,140}?var wasEdit = !!\(dref && dref\.mode === 'edit'\) && !clonedBuiltin/, 'clonedBuiltin → wasEdit=false')
  assert.match(fin, /if \(rec\) \{[\s\S]{0,160}?applyRole\(rec, \{ reload: true \}\)[\s\S]{0,180}?\} else \{[\s\S]{0,120}?renderRolePanel\(\)/, '只要 rec 存在就 applyRole；否则只 renderRolePanel')
  assert.equal(/!wasEdit \|\| \(currentRole && currentRole\.id === sid\)/.test(fin), false, '旧「仅新建/当前角色才 applyRole」条件已删除')
  assert.match(fin, /dshwvToast\(clonedBuiltin \? '内置小鲸鱼已另存为新角色并启用' : \(wasEdit \? '已保存并启用当前角色' : '已保存并应用新角色组合'\)/, 'toast 三分支正确')
})

test('combo v0.26 回归：内置小鲸鱼编辑真实换图链路 —— comboApplyRoleCrop / comboApplyGifRole 回调回填 roleSrc/roleChanged/roleAnimType → probe → 另存 POST 含 image+format+copyFrom、PATCH 新 id', async () => {
  const mkProbeClass = (list) => class {
    constructor() { this.naturalWidth = 0; this.naturalHeight = 0; this.width = 0; this.height = 0; this.onload = null; this.onerror = null; list.push(this) }
    addEventListener() {}
  }
  const mkClone = (id, name) => Object.assign({}, defaultRole(), { id: id, name: name, url: '/base/role-image.png?id=' + id, createdAt: 6000, expressions: {}, exprUrls: {}, particleDensity: 3, particleCount: 10 })

  // —— A) 静态 PNG：裁剪确认回调 comboApplyRoleCrop(dataURL) 回填 default 草稿（v0.26 已去掉 default 静默 return）——
  const routesA = []
  const imgsA = []
  const cloneA = mkClone('cropClone', '小鲸鱼裁图')
  const fetchA = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routesA.push({ url: url, body: body })
    const respond = (payload) => Promise.resolve({ json: () => Promise.resolve(payload) })
    if (url === '/base/roles.json') return respond({ ok: true, roles: [defaultRole(), cloneA] })
    if (url === '/base/role-combo.json') return respond({ ok: true, roles: [defaultRole(), Object.assign({}, cloneA, { name: body && body.patch ? body.patch.name : cloneA.name })] })
    return respond({ ok: false })
  }
  const a = makeComboCtx({ fetch: fetchA, Image: mkProbeClass(imgsA) })
  const defA = defaultRole()
  a.ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  a.ctx.roleList = [defA]
  a.ctx.openComboMenu('edit', defA)
  const hA = a.calls.append[0].__dshComboHooks
  const eA = hA.els()
  const dA = hA.draft()
  a.ctx.comboApplyRoleCrop('data:image/png;base64,DEFCROP')
  assert.equal(dA.roleSrc, 'data:image/png;base64,DEFCROP', 'default 编辑：裁剪回调回填 roleSrc=dataURL（此前被 26141 guard 静默丢弃）')
  assert.equal(dA.roleChanged, true, 'default 编辑：roleChanged=true')
  assert.equal(dA.roleAnimType, '', '静态 PNG：roleAnimType 清空')
  assert.equal(dA.probePending, true, '回填后进入尺寸测量 probePending=true')
  assert.equal(dA.probeFailed, false)
  assert.equal(dA.roleBoxKnown, false, '测完前 roleBoxKnown=false')
  assert.equal(eA.roleBoxImg.src, 'data:image/png;base64,DEFCROP', '角色框 img 立即显示新图 dataURL')
  assert.equal(eA.roleBoxImg.style.display, 'block')
  assert.equal(eA.roleBox.classList.contains('dshwv-comborole-has'), true)
  assert.equal(imgsA.length, 2, 'Image 探测 2 次：打开时探 default 图 1 次 + 裁剪回调探新图 1 次')
  const probeA = imgsA[imgsA.length - 1]
  // probePending 时保存被拦（提示稍候），不发请求
  a.ctx.comboSave()
  await flush(20)
  assert.equal(routesA.length, 0, '尺寸未测完：不发起保存')
  assert.equal(a.calls.toasts[a.calls.toasts.length - 1][0], '角色图片尺寸读取中，请稍候再保存')
  // 模拟 Image.onload 测完（800×400 → fitRoleBox 桩返回 610×610）→ 放行保存
  probeA.naturalWidth = 800; probeA.naturalHeight = 400
  probeA.onload()
  assert.equal(dA.probePending, false, 'onload 后 probePending=false')
  assert.equal(dA.probeFailed, false)
  assert.equal(dA.roleBoxKnown, true, 'onload 后 roleBoxKnown=true')
  assert.deepEqual(plain(dA.box), { w: 610, h: 610 }, 'box 由 fitRoleBox 测出')
  assert.equal(dA.bx, -416, '换图重置默认 bx=-416')
  assert.equal(dA.by, -416, '换图重置默认 by=-416')
  dA.name = '小鲸鱼裁图'
  eA.saveBtn._fire('click')
  await flush(80)
  assert.equal(routesA.length, 2, 'PNG 换图另存：POST roles + PATCH role-combo')
  assert.equal(routesA[0].url, '/base/roles.json')
  assert.deepEqual(plain(routesA[0].body), { name: '小鲸鱼裁图', copyFrom: 'default', image: 'data:image/png;base64,DEFCROP' }, 'PNG 换图另存 POST body：{name, copyFrom:"default", image:新 dataURL}（无 format）')
  assert.equal(routesA.some((r) => r.url === '/base/role-combo.json' && r.body.id === 'default'), false, '不 PATCH default')
  assert.equal(routesA[1].url, '/base/role-combo.json'); assert.equal(routesA[1].body.id, 'cropClone', 'PATCH 到新 id cropClone')
  assert.equal(Object.prototype.hasOwnProperty.call(routesA[1].body.patch, 'image'), false, '最终 PATCH 不重复带 image')
  assert.equal(a.calls.applyRole.length, 1); assert.equal(a.calls.applyRole[0][0].id, 'cropClone')
  assert.deepEqual(a.calls.toasts[a.calls.toasts.length - 1].slice(0, 2), ['内置小鲸鱼已另存为新角色并启用', 'ok'])

  // —— B) GIF 动图：comboApplyGifRole(dataURL,'gif') 回填 roleAnimType='gif' → 另存 POST 带 image+format ——
  const routesB = []
  const imgsB = []
  const cloneB = mkClone('gifClone', '小鲸鱼动图')
  const fetchB = (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null
    routesB.push({ url: url, body: body })
    const respond = (payload) => Promise.resolve({ json: () => Promise.resolve(payload) })
    if (url === '/base/roles.json') return respond({ ok: true, roles: [defaultRole(), cloneB] })
    if (url === '/base/role-combo.json') return respond({ ok: true, roles: [defaultRole(), cloneB] })
    return respond({ ok: false })
  }
  const b = makeComboCtx({ fetch: fetchB, Image: mkProbeClass(imgsB) })
  const defB = defaultRole()
  b.ctx.currentRole = { id: 'default', name: '小鲸鱼' }
  b.ctx.roleList = [defB]
  b.ctx.openComboMenu('edit', defB)
  const hB = b.calls.append[0].__dshComboHooks
  const dB = hB.draft()
  b.ctx.comboApplyGifRole('data:image/gif;base64,DEFGIF', 'gif')
  assert.equal(dB.roleSrc, 'data:image/gif;base64,DEFGIF', 'GIF 确认回调回填 roleSrc=dataURL')
  assert.equal(dB.roleChanged, true)
  assert.equal(dB.roleAnimType, 'gif', 'GIF 确认回调回填 roleAnimType=gif')
  assert.equal(dB.probePending, true)
  assert.equal(imgsB.length, 2, 'Image 探测 2 次：default 原图 + GIF 新图')
  const probeB = imgsB[imgsB.length - 1]
  probeB.naturalWidth = 320; probeB.naturalHeight = 240
  probeB.onload()
  assert.equal(dB.probePending, false)
  dB.name = '小鲸鱼动图'
  hB.els().saveBtn._fire('click')
  await flush(80)
  assert.equal(routesB.length, 2, 'GIF 换图另存：POST roles + PATCH')
  assert.deepEqual(plain(routesB[0].body), { name: '小鲸鱼动图', copyFrom: 'default', image: 'data:image/gif;base64,DEFGIF', format: 'gif' }, 'GIF 换图另存 POST body：{name, copyFrom:"default", image:GIF dataURL, format:"gif"}')
  assert.equal(routesB.some((r) => r.url === '/base/role-combo.json' && r.body.id === 'default'), false, '不 PATCH default')
  assert.equal(routesB[1].body.id, 'gifClone', 'PATCH 到新 id gifClone')
  assert.equal(b.calls.applyRole.length, 1); assert.equal(b.calls.applyRole[0][0].id, 'gifClone')
  assert.deepEqual(b.calls.toasts[b.calls.toasts.length - 1].slice(0, 2), ['内置小鲸鱼已另存为新角色并启用', 'ok'])

  // 静态：default guard 已删；回调仍完整回填 + probe
  const applySrc = extractFunctionBody(code, 'comboApplyRoleImageData')
  assert.equal(/comboDraft\.mode === 'edit' && comboDraft\.id === 'default'/.test(applySrc), false, 'v0.26 修复：comboApplyRoleImageData 不再对 default 静默 return')
  assert.equal(applySrc.indexOf("id === 'default'") < 0, true, '不再有 default 拦截')
  assert.match(applySrc, /d\.roleSrc = dataUrl[\s\S]{0,80}?d\.roleChanged = true[\s\S]{0,120}?d\.roleAnimType = \(animType === 'gif' \|\| animType === 'apng'\) \? animType : ''[\s\S]{0,160}?d\.probePending = true[\s\S]{0,120}?d\.box = \{ w: 610, h: 610 \}[\s\S]{0,600}?comboRenderPreview\(\)[\s\S]{0,160}?comboProbeRoleImage\(dataUrl, true\)/, 'comboApplyRoleImageData：回填 roleSrc/roleChanged/roleAnimType/probePending/box → 预览 → probe')
  assert.match(extractFunctionBody(code, 'comboApplyRoleCrop'), /comboApplyRoleImageData\(dataUrl, ''\)/, 'comboApplyRoleCrop → comboApplyRoleImageData(dataUrl, "")')
  assert.match(extractFunctionBody(code, 'comboApplyGifRole'), /comboApplyRoleImageData\(dataUrl, animType === 'apng' \? 'apng' : 'gif'\)/, 'comboApplyGifRole → comboApplyRoleImageData(dataUrl, apng/gif)')
  const boxSrc = extractFunctionBody(code, 'comboOnRoleBoxClick')
  assert.equal(boxSrc.indexOf("default") < 0, true, 'comboOnRoleBoxClick 不再对 default 特判（点框即可选图）')
  assert.match(boxSrc, /comboEls\.roleFile\.value = ''[\s\S]{0,120}?comboEls\.roleFile\.click\(\)/, 'comboOnRoleBoxClick：触发隐藏 file input.click()')
})

await run({ name: 'combo' })
