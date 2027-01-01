// v0.10（用户 2026-12-17 下午反馈）回归测试：
//   · 去掉吸附规则长说明与「比例翻转线/像素翻转线/关闭」三档，仅保留可调节的比例翻转线（F%）；
//   · 「吸附范围 36px」改为图上的两列吸附点开关：每项可勾选启用 + 独立 px 范围（整体页面左/右/上/下、
//     输入框上/下边缘、对话页面左/右、输入框上边缘中点）；全局开关复用 dshwvFoldEntry（提示与音效设置同款）；
//   · 预览重新带回旧版可拖的吸附范围色块/边界线/圆点 + 翻转线；每项数值也可手输；
//   · 吸附仍按 bongo magnetize 候选/评分/点优先/一次一候选；每项开关与范围独立生效；
//   · 全局关闭只停用吸附（自由摆放、解除锚点），比例翻转线仍生效；v5/v4/v3 配置迁移到 v6；
//   · 紧跟随、首帧原位出现、suppressPoint、遮罩/W2/W1 等 v0.9/v0.8 行为回归保留。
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
const plain = (v) => JSON.parse(JSON.stringify(v))

function extractFunction(name) {
  const body = extractFunctionBody(code, name)
  assert.ok(body, `去注释源码中应存在函数 ${name}（实现被移动/改名了？）`)
  const sig = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)`).exec(code)
  assert.ok(sig, `应能定位 ${name} 的函数签名`)
  return sig[0] + body
}

const ITEM_DEFS = [
  { key: 'point', label: '输入框上边缘中点' },
  { key: 'pageLeft', label: '整体页面左侧' },
  { key: 'pageRight', label: '整体页面右侧' },
  { key: 'cardTop', label: '输入框上边缘' },
  { key: 'cardBottom', label: '输入框下边缘' },
  { key: 'pageTop', label: '整体页面上边缘' },
  { key: 'pageBottom', label: '整体页面下边缘' },
  { key: 'chatLeft', label: '对话页面左侧' },
  { key: 'chatRight', label: '对话页面右侧' },
]
const ITEM_KEYS = ITEM_DEFS.map((d) => d.key)
function baseCfg() {
  const items = {}
  for (const k of ITEM_KEYS) items[k] = { on: true, px: 36 }
  return { enabled: true, avoidSidebar: false, F: 50, items }
}
function cfgV6() { return Object.assign({ v: 6 }, baseCfg()) }

const CHAT_800 = { left: 300, top: 0, right: 1100, bottom: 900, width: 800, height: 900 }
const CHAT_1140 = { left: 300, top: 0, right: 1440, bottom: 900, width: 1140, height: 900 }
const CHAT_FULL = { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 }
const CARD_WIDE = { left: 300, top: 700, right: 1420, bottom: 820, width: 1120, height: 120 }

// 翻转线 / 迟滞纯函数环境（v0.10 只有比例 F；吸附全局关闭也不影响翻转）
function makeFlipEnv(opts = {}) {
  const ctx = {
    console,
    snapConfig: opts.snapConfig || baseCfg(),
    state: { flip: false },
    dshwChatRect: () => opts.chat || CHAT_800,
  }
  vm.createContext(ctx)
  vm.runInContext(['clamp', 'dshwFlipLineX', 'dshwFlipByCenter'].map(extractFunction).join('\n'), ctx)
  return ctx
}

// bongo magnetize 计划环境（不依赖真实 DOM）；每项开关/范围由 cfg.items 独立控制
function makePlanEnv(opts = {}) {
  const ctx = {
    console,
    snapConfig: opts.snapConfig || baseCfg(),
    state: { flip: false },
    viewport: () => opts.vp || { w: 1440, h: 900 },
    dshwChatRect: () => opts.chat || CHAT_1140,
    dshwSnapCardRect: () => (opts.card === undefined ? CARD_WIDE : opts.card),
    currentRole: null, widgetTopMin: () => 0,
    clampWidgetTop: (v, maxT) => Math.max(0, Math.min(Number(v) || 0, maxT === undefined ? Infinity : Math.max(0, Number(maxT)))),
    rightGap: () => 0,
    scrollGapOn: false,
  }
  vm.createContext(ctx)
  vm.runInContext(
    ['snapRangeClamp', 'snapFClamp', 'snapItemOn', 'snapItemRange', 'clamp', 'artCenterAt', 'distanceToSegment', 'makeCardAnchorByCenter', 'dshwAnchorCenterX', 'dshwFlipLineX', 'dshwFlipByCenter', 'collisionLimits', 'dshwMagnetPlan']
      .map(extractFunction)
      .join('\n'),
    ctx
  )
  return ctx
}

// 配置加载/迁移纯函数环境（v6 默认、v5/v4/v3 迁移、每项 on/px 修复）
function makeConfigEnv(initial) {
  const store = new Map()
  if (initial) store.set('dshw-snap', JSON.stringify(initial))
  const ctx = {
    console,
    SNAP_KEY: 'dshw-snap',
    SNAP_VER: 6,
    SNAP_ITEMS: ITEM_DEFS,
    SNAP_DEFAULTS: baseCfg(),
    clamp: (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v)),
    isFinite: (v) => Number.isFinite(v),
    viewport: () => ({ w: 1000, h: 800 }),
    dshwChatRect: () => ({ left: 200, top: 0, right: 800, bottom: 800, width: 600, height: 800 }),
    snapConfig: null,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
  }
  vm.createContext(ctx)
  vm.runInContext(
    ['snapRangeClamp', 'snapFClamp', 'cloneSnap', 'snapItemOn', 'snapItemRange', 'fixSnapConfig', 'loadSnapConfig', 'saveSnapConfig', 'snapChatWidth']
      .map(extractFunction)
      .join('\n'),
    ctx
  )
  return ctx
}

test('snap-flip: 配置 v6 默认值与 v3/v4/v5 迁移（enabled/F/每项 on+px，旧档位与四边字段废弃）', () => {
  assert.match(code, /var SNAP_VER = 6\b/, '配置版本应为 v6')
  assert.match(code, /var SNAP_DEFAULTS = \{\s*enabled:\s*true,\s*avoidSidebar:\s*false,\s*F:\s*50,\s*items:\s*\{/, 'v6 默认：enabled true、F 50、items')
  for (const k of ITEM_KEYS) assert.match(code, new RegExp(k + ':\\s*\\{\\s*on:\\s*' + (k==='pageTop'?'false':'true') + ',\\s*px:\\s*36\\s*\\}'), '默认 ' + k + ' 开启且 36px')
  assert.doesNotMatch(code, /function snapBounds\(|function snapZones\(|function snapEditMetrics\(|function snapFrac\(|function ensureSnapPx\(|function unitOf\(|function renderSnapModes\(/, '旧四边/档位辅助函数应已移除')
  const sidebar = makeConfigEnv({v:6})
  sidebar.loadSnapConfig()
  assert.equal(sidebar.snapConfig.avoidSidebar, false)
  sidebar.snapConfig.avoidSidebar = true
  sidebar.saveSnapConfig()
  sidebar.loadSnapConfig()
  assert.equal(sidebar.snapConfig.avoidSidebar, true)
  // v3 → v6：保留 mode（非 off → enabled），F 重置 50（v3 F 是旧窗口基准），每项 36 全开
  const c1 = makeConfigEnv({ v: 3, mode: 'ratio', ratio: { L: 25, T: 0, R: 30, B: 15, F: 60 }, px: { L: 120, T: 0, R: 120, B: 90, F: 720 } })
  c1.loadSnapConfig()
  let a = plain(c1.snapConfig)
  assert.equal(a.enabled, true)
  assert.equal(a.F, 50, 'v3 F 重置为 50%')
  for (const k of ITEM_KEYS) assert.deepEqual(a.items[k], { on: true, px: 36 }, 'v3 各项默认 36 全开')
  // v4 px 档 px.F=180 / 对话界面宽 600 → F=30%；mode !== off → enabled
  const c2 = makeConfigEnv({ v: 4, mode: 'px', ratio: { L: 25, T: 5, R: 30, B: 5, F: 62 }, px: { L: 120, T: 36, R: 150, B: 36, F: 180 } })
  c2.loadSnapConfig()
  let b = plain(c2.snapConfig)
  assert.equal(b.enabled, true)
  assert.equal(b.F, 30, 'v4 px.F=180 按对话界面宽 600 换算为 30%')
  assert.deepEqual(b.items.pageLeft, { on: true, px: 36 })
  // v5 单一 range=48 → 每项 48px；ratio.F=55 保留
  const c3 = makeConfigEnv({ v: 5, mode: 'ratio', range: 48, ratio: { F: 55 }, px: { F: -1 } })
  c3.loadSnapConfig()
  let c = plain(c3.snapConfig)
  assert.equal(c.enabled, true)
  assert.equal(c.F, 55)
  for (const k of ITEM_KEYS) assert.deepEqual(c.items[k], { on: true, px: 48 }, 'v5 range 48 铺到 ' + k)
  // v5 mode off → enabled false（F 保留）；mode px 且 px.F=-1 → 用 ratio.F；range 24 铺到每项
  const c4 = makeConfigEnv({ v: 5, mode: 'off', range: 36, ratio: { F: 70 }, px: { F: -1 } })
  c4.loadSnapConfig()
  let d = plain(c4.snapConfig)
  assert.equal(d.enabled, false, '旧关闭档 → 吸附全局开关关闭')
  assert.equal(d.F, 70)
  const c5 = makeConfigEnv({ v: 5, mode: 'px', range: 24, ratio: { F: 45 }, px: { F: -1 } })
  c5.loadSnapConfig()
  let e = plain(c5.snapConfig)
  assert.equal(e.enabled, true)
  assert.equal(e.F, 45, 'px.F=-1 时回退 ratio.F')
  assert.deepEqual(e.items.point, { on: true, px: 24 })
  // v6 原样读取 + 修复越界：enabled/F/每项独立 on/px；缺省项补默认
  const c6 = makeConfigEnv({ v: 6, enabled: false, F: 42, items: { pageLeft: { on: false, px: 12 }, point: { on: true, px: 48 } } })
  c6.loadSnapConfig()
  let f = plain(c6.snapConfig)
  assert.equal(f.enabled, false)
  assert.equal(f.F, 42)
  assert.deepEqual(f.items.pageLeft, { on: false, px: 12 })
  assert.deepEqual(f.items.point, { on: true, px: 48 })
  assert.deepEqual(f.items.cardTop, { on: true, px: 36 }, '缺省项补默认')
  const c7 = makeConfigEnv({ v: 6, enabled: true, F: 999, items: { pageLeft: { on: true, px: 0 }, cardBottom: { on: true, px: 999 } } })
  c7.loadSnapConfig()
  let g = plain(c7.snapConfig)
  assert.equal(g.F, 100, 'F 夹到 100')
  assert.equal(g.items.pageLeft.px, 4, 'px 最小 4（0 → 4）')
  assert.equal(g.items.cardBottom.px, 120, 'px 最大 120（999 → 120）')
})

test('snap-flip: 只有比例翻转线 F% + 对话界面中线换算/45%–55% 迟滞；吸附全局关闭也不影响翻转', () => {
  assert.match(code, /function dshwFlipLineX\(chat\) \{[\s\S]{0,360}cfg\.F[\s\S]{0,200}c\.left \+ c\.width \* clamp\(cfg\.F, 0, 100\) \/ 100/, '翻转线只按比例 F%（相对对话界面宽）')
  assert.doesNotMatch(extractFunctionBody(code, 'dshwFlipLineX'), /cfg\.px|cfg\.mode|cfg\.ratio/, '不再有像素档/模式')
  const ctx = makeFlipEnv({ chat: CHAT_800 })
  assert.equal(ctx.dshwFlipLineX(CHAT_800), 700, '对话界面 300..1100 的中线 = 700（窗口中线是 720）')
  assert.equal(ctx.dshwFlipByCenter(661, CHAT_800, false), false, '未翻：661 仍在迟滞带内')
  assert.equal(ctx.dshwFlipByCenter(660, CHAT_800, false), true, '未翻：<= 45% 线（660）才翻')
  assert.equal(ctx.dshwFlipByCenter(710, CHAT_800, false), false, '未翻：710 不翻（旧窗口中线 720 会翻）')
  assert.equal(ctx.dshwFlipByCenter(739, CHAT_800, true), true, '已翻：739 仍在迟滞带内保持翻转')
  assert.equal(ctx.dshwFlipByCenter(740, CHAT_800, true), false, '已翻：>= 55% 线（740）才回正')
  ctx.snapConfig = Object.assign(baseCfg(), { enabled: false, F: 50 })
  assert.equal(ctx.dshwFlipByCenter(660, CHAT_800, false), true, '吸附全局关闭后翻转仍生效')
  assert.equal(ctx.dshwFlipByCenter(710, CHAT_800, false), false, '吸附全局关闭后迟滞仍按对话界面中线')
  ctx.snapConfig = Object.assign(baseCfg(), { F: 0 })
  assert.equal(ctx.dshwFlipLineX(CHAT_800), 300, 'F=0 → 对话界面左边')
  assert.equal(ctx.dshwFlipByCenter(260, CHAT_800, false), true, 'F=0 时中线左侧 5% 内（<=260）翻')
  assert.equal(ctx.dshwFlipByCenter(280, CHAT_800, false), false)
  ctx.snapConfig = Object.assign(baseCfg(), { F: 100 })
  assert.equal(ctx.dshwFlipLineX(CHAT_800), 1100, 'F=100 → 对话界面右边')
  assert.equal(ctx.dshwFlipByCenter(1000, CHAT_800, false), true, 'F=100 时 1000 <= 1100-40 翻')
  assert.equal(ctx.dshwFlipByCenter(1070, CHAT_800, false), false)
  assert.doesNotMatch(extractFunctionBody(code, 'dshwFlipByCenter'), /mode === 'off'/, '翻转不再受旧关闭档影响')
  assert.doesNotMatch(extractFunctionBody(code, 'refreshFlip'), /mode === 'off'/, 'refreshFlip 不再因旧关闭档强制不翻')
})

test('snap-flip: bongo magnetize 候选/评分/点优先/偏置仍成立；每项开关与范围独立、每项 px 最终门槛、suppressPoint', () => {
  let env = makePlanEnv()
  // 上沿中心点最优先：角色盒中心 860（卡片中心）、盒底 700（卡片上沿）；带一点偏差
  // v0.17：碰撞箱=角色盒 → 图像中心=盒中心（未翻/翻转都是 w/2；不再有 0.5945 的右下留白）
  let p = plain(env.dshwMagnetPlan({ left: 775, top: 580, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'point')
  assert.equal(p.top, 580)
  assert.ok(Math.abs(p.left - (860 - 120 / 2)) < 1.5, '角色盒中心对齐卡片中心 860（left=800）')
  assert.equal(p.cardH.mode, 'ratio')
  assert.ok(Math.abs(p.cardH.value - 0.5) < 0.02)
  // 点优先按轴：dx=30、dy=30（欧氏 42.4>36，但 |dx|/|dy| 均 ≤ 36）→ point
  p = plain(env.dshwMagnetPlan({ left: 860 - 30 - 120 / 2, top: 700 - 120 - 30, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'point')
  // 卡片下沿（-6 bias）：盒底 840 距卡片下沿 20
  p = plain(env.dshwMagnetPlan({ left: 1000, top: 720, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'cardBottom')
  assert.equal(p.top, 700)
  assert.equal(p.left, 1000)
  assert.ok(Math.abs(p.cardH.value - ((1060 - 300) / 1120)) < 0.01, '角色盒中心 1060 相对卡片 300..1420 → ratio≈0.679')
  // 下边界偏置：盒底 870 距卡片下沿 50（score 44）、距视口底 30（score 20）→ viewport-bottom
  p = plain(env.dshwMagnetPlan({ left: 1000, top: 750, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'viewport-bottom')
  assert.equal(p.top, 780)
  // 对话界面左右边界（300..1100，无卡片）
  const env800 = makePlanEnv({ chat: CHAT_800, card: null })
  p = plain(env800.dshwMagnetPlan({ left: 310, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
assert.equal(p.kind, 'chatLeft'); assert.equal(p.left, 300, 'v0.11：对话页面左边界贴边（0 间隙）')
p = plain(env800.dshwMagnetPlan({ left: 970, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
assert.equal(p.kind, 'chatRight'); assert.equal(p.left, 980, 'v0.11：对话页面右边界贴边（0 间隙）')
// 无侧栏：chat 候选跳过，视口左右贴边 0 间隙（v0.11 起；bongo 原来是 4px 边距）
const full = makePlanEnv({ chat: CHAT_FULL })
p = plain(full.dshwMagnetPlan({ left: 10, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
assert.equal(p.kind, 'viewport-left'); assert.equal(p.left, 0)
p = plain(full.dshwMagnetPlan({ left: 1310, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
assert.equal(p.kind, 'viewport-right'); assert.equal(p.left, 1320)
  // 每项范围独立：卡片上沿距离 10px；cardTop.px=8 不吸（最终 best.d > best.px）→ free；px=36 吸
  env = makePlanEnv()
  env.snapConfig.items.cardTop.px = 8
  p = plain(env.dshwMagnetPlan({ left: 1000, top: 590, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'free', 'cardTop.px=8：10px 不吸')
  env.snapConfig.items.cardTop.px = 36
  p = plain(env.dshwMagnetPlan({ left: 1000, top: 590, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'cardTop', 'cardTop.px=36：10px 吸')
  // 每项范围独立：点上沿中心 dx=20/dy=20（d=28.28）；point.px=36 → point；point.px=10 → 点不够格，改吸 cardTop（d=20）
  env = makePlanEnv()
  const pt20Geom = { left: 860 - 20 - 120 / 2, top: 700 - 20 - 120, w: 120, h: 120 }
  p = plain(env.dshwMagnetPlan(pt20Geom, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'point', 'point.px=36 时 dx/dy=20 命中点')
  env.snapConfig.items.point.px = 10
  p = plain(env.dshwMagnetPlan(pt20Geom, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'cardTop', 'point.px=10 时点不够格 → 按评分吸 cardTop（20 ≤ 36）')
  env.snapConfig.items.cardTop.on = false
  p = plain(env.dshwMagnetPlan(pt20Geom, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'free', '点不够格且 cardTop 关闭：点虽评分胜出但 d>px → 不吸')
  // 逐项关闭：关闭的候选不生成
  env = makePlanEnv({ chat: CHAT_FULL })
  env.snapConfig.items.pageLeft.on = false
  p = plain(env.dshwMagnetPlan({ left: 10, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'free', 'pageLeft 关闭后 10px 不再吸左边界')
  env.snapConfig.items.pageLeft.on = true
  env.snapConfig.items.pageTop.on = false
  env.snapConfig.items.pageRight.on = false
  env.snapConfig.items.pageBottom.on = false
  p = plain(env.dshwMagnetPlan({ left: 10, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'viewport-left', '仅 pageLeft 开启时仍正常吸')
  env = makePlanEnv({ chat: CHAT_800, card: null })
  env.snapConfig.items.chatLeft.on = false
  p = plain(env.dshwMagnetPlan({ left: 310, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'free', 'chatLeft 关闭后不再吸对话页面左侧')
  env.snapConfig.items.chatLeft.on = true
  env.snapConfig.items.chatRight.on = false
  p = plain(env.dshwMagnetPlan({ left: 970, top: 300, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'free', 'chatRight 关闭后不再吸对话页面右侧')
  env = makePlanEnv()
  env.snapConfig.items.point.on = false
  p = plain(env.dshwMagnetPlan({ left: 775, top: 580, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'cardTop', 'point 关闭后同一位置落到 cardTop')
  env.snapConfig.items.cardTop.on = false
  p = plain(env.dshwMagnetPlan({ left: 1000, top: 590, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'free', 'cardTop 关闭后 10px 不再吸（cardBottom 110>36）')
  env = makePlanEnv()
  env.snapConfig.items.pageBottom.on = false
  p = plain(env.dshwMagnetPlan({ left: 1000, top: 750, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'free', 'pageBottom 关闭后 30px 不再吸下边界')
  // 全局关闭 → off / free；所有项停用
  env.snapConfig.enabled = false
  p = plain(env.dshwMagnetPlan({ left: 775, top: 580, w: 120, h: 120 }, { w: 1440, h: 900 }))
  assert.equal(p.off, true); assert.equal(p.kind, 'free')
  // suppressPoint：从点拖出时不再生成点，但仍可吸 cardTop
  env = makePlanEnv()
  p = plain(env.dshwMagnetPlan({ left: 775, top: 580, w: 120, h: 120 }, { w: 1440, h: 900 }, { suppressPoint: true }))
  assert.notEqual(p.kind, 'point')
  assert.equal(p.kind, 'cardTop', 'suppressPoint 时仍可吸卡片上沿')
  assert.match(extractFunctionBody(code, 'dshwMagnetPlan'), /if \(!suppressPoint && snapItemOn\(cfg, 'point'\)\)/, 'suppressPoint 或 point 关闭时不生成点候选')
  assert.match(extractFunctionBody(code, 'dshwMagnetPlan'), /best !== pointBest && best !== cornerBest && best\.d > best\.px/, '最终门槛按 best 自己的范围 px（点/角已保证在范围内）')
  // v0.12 四角吸附：横向 + 纵向边界同时各自在范围内 → 角候选（同时给两轴锚点），优先级 点 > 角 > 单轴
  const planBodyNow = extractFunctionBody(code, 'dshwMagnetPlan')
  assert.match(planBodyNow, /var hBest = null, hBestScore = Infinity/, '四角：取最近的可吸横向边界')
  assert.match(planBodyNow, /var vBest = null, vBestScore = Infinity/, '四角：取最近的可吸纵向边界')
  assert.match(planBodyNow, /if \(hBest && vBest\) \{[\s\S]{0,200}cornerBest = \{ kind: 'corner', ref: 'corner', hKind: hBest\.kind, vKind: vBest\.kind, left: hBest\.left, top: vBest\.top/, '横纵同时靠近 → 新定义角吸附点')
  assert.match(planBodyNow, /if \(pointBest\) best = pointBest\s*else if \(cornerBest\) best = cornerBest/, '优先级：上沿中心点 > 角 > 单轴候选')
  assert.match(planBodyNow, /else if \(best\.kind === 'corner'\) \{[\s\S]{0,260}out\.hKind = best\.hKind[\s\S]{0,120}out\.vKind = best\.vKind/, '角吸附同时输出横/纵边界 kind')
  const planApplyNow = extractFunctionBody(code, 'dshwApplyMagnetPlan')
  assert.match(planApplyNow, /else if \(plan\.kind === 'corner'\) \{[\s\S]{0,520}state\.vOff = Math\.max\(4, widgetTopMin\(\)\)/, '角吸附：把横向 + 纵向两个边界锚点同时写入 state.h / state.v')
  assert.match(planApplyNow, /else if \(plan\.hKind === 'viewport-right'\) \{ state\.h = 'right'; state\.hOff = 0 \}/, '右下角 = pageRight 锚点 (h=right, hOff=0)')
  assert.match(planApplyNow, /else if \(plan\.vKind === 'viewport-bottom'\) \{ state\.v = 'bottom'; state\.vOff = 0 \}/, '右下角 = pageBottom 锚点 (v=bottom, vOff=0)')
})

test('snap-flip: 对话栏元素选择器与 bongo cardEl 优先级一致', () => {
  for (const sel of [
    'data-question-key', 'data-approval-key', 'data-plan-review-key',
    'data-testid="todo-panel"', 'data-goal-bar', 'data-queue-dock',
    'data-composer-card', 'data-composer-input',
  ]) {
    assert.ok(code.includes(sel), `dshwSnapCardEl 应包含选择器 ${sel}`)
  }
  const body = extractFunctionBody(code, 'dshwSnapCardEl')
  assert.ok(body, '应存在 dshwSnapCardEl（供 ResizeObserver 观察当前卡片）')
  const order = ['data-question-key', 'data-testid="todo-panel"', 'data-goal-bar', 'data-queue-dock', 'data-composer-card', 'data-composer-input']
    .map((s) => body.indexOf(s))
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], '选择器优先级顺序应与 bongo cardEl() 一致')
  assert.match(extractFunctionBody(code, 'dshwSnapCardRect'), /dshwSnapCardEl\(\)/, 'rect 应复用元素选择器')
  assert.match(extractFunctionBody(code, 'dshwChatRectLive'), /\[data-conversation-region="chat"\]/, '真实对话界面选择器在 dshwChatRectLive')
  assert.match(extractFunctionBody(code, 'dshwChatRectLive'), /\[data-conversation-scroll\]/, '对话区回退选择器')
  assert.match(extractFunctionBody(code, 'dshwChatRect'), /dshwChatRectLive\(\)/, 'dshwChatRect 复用 dshwChatRectLive 并在缺失时回退视口')
  assert.match(extractFunctionBody(code, 'dshwRevealNow'), /state\.h === 'chatLeft' \|\| state\.h === 'chatRight'[\s\S]{0,180}dshwChatRectLive\(\)/, '首帧等待真实对话界面（chat 边界锚点）')
})

test('snap-flip: v0.10 设置弹窗（折叠全局开关/两列吸附点/比例翻转线/可拖范围预览/重置）', () => {
  // 说明长文与三档单选已移除
  assert.equal(code.includes('snapRuleHint'), false, '不再有吸附规则长说明')
  for (const removed of ['snapModes', 'snapModeDefs', 'snapRangeRow', "['ratio', '比例翻转线']", "['px', '像素翻转线']", "['off', '关闭']"]) {
    assert.equal(code.includes(removed), false, '应移除旧档位/旧吸附范围：' + removed)
  }
  // SNAP_ITEMS：两列 9 项，标签与图一致（页面四边 + 输入框上/下 + 对话页面左/右 + 上沿中心点）
  assert.match(code, /var SNAP_ITEMS = \[/, '应有 SNAP_ITEMS 候选清单')
  for (const d of ITEM_DEFS) assert.match(code, new RegExp("key:\\s*'" + d.key + "',\\s*label:\\s*'" + d.label + "'"), 'SNAP_ITEMS 应含 ' + d.label)
  assert.ok(code.indexOf("label: '整体页面左侧'") < code.indexOf("label: '对话页面左侧'"), '候选顺序：页面与输入框在前、对话页面在后')
  // 复用提示与音效设置的折叠入口 + 全局开关
  // v0.12：小节的顺序——避让滚动条 → 翻转线 → 吸附全局开关 → 预览；输入框上边缘中点排第一位
  assert.match(code, /snapCard\.appendChild\(row9\)[\s\S]*snapCard\.appendChild\(snapFlipRow\)[\s\S]*dshwvFoldEntry\(snapCard, '吸附全局开关'/, '弹窗顺序：避让滚动条 → 翻转线 → 吸附全局开关')
  assert.match(code, /collapseSet\(snapFold\.body, false, true\)[\s\S]*snapCard\.appendChild\(snapGrid\)/, '吸附全局开关小节（默认收起）在预览之前')
  assert.ok(code.indexOf("key: 'point', label: '输入框上边缘中点'") < code.indexOf("key: 'pageLeft', label: '整体页面左侧'"), 'v0.12：输入框上边缘中点为吸附全局开关小节的第一个内容')
  assert.match(code, /snapFold = dshwvFoldEntry\(snapCard, '吸附全局开关', \{/, '吸附全局开关复用 dshwvFoldEntry（提示与音效设置同款）')
  assert.match(code, /snapFold\.chk\.title = '吸附全局开关：关闭后所有吸附点都不生效（自由摆放，不再跟随卡片\/边界）；翻转线仍生效'/)
  assert.match(code, /onToggle: function \(b\) \{\s*if \(!snapEdit\) return\s*snapEdit\.enabled = !!b\s*syncSnapInputs\(\)\s*renderSnapPreview\(\)/, '全局开关只设 snapEdit.enabled 并刷新开关/预览')
  const ui = extractFunctionBody(code, 'syncSnapInputs')
  assert.match(ui, /snapNum\.F\.value = String\(Math\.round\(Number\(snapEdit\.F\) \|\| 0\)\)/)
  assert.match(ui, /snapNum\.F\.disabled = false/, '翻转线不受吸附全局开关影响')
  assert.match(ui, /snapChecks\[k\]\.checked = \(it\.on !== false\)/, '回填每项勾选')
  assert.match(ui, /snapNum\[k\]\.disabled = \(snapEdit\.enabled === false\)/, '全局关闭时范围框禁用')
  assert.match(ui, /snapCands\.style\.opacity = \(snapEdit\.enabled === false\) \? '\.55' : ''/, '全局关闭时候选区变淡')
  // v0.11：瀑布流（CSS 多栏）——所有项按 SNAP_ITEMS 顺序直接流进 .dshwv-snapcands；不再固定左/右两列
  assert.match(code, /snapCands\.className = 'dshwv-snapcands'/)
  assert.match(code, /\.dshwv-snapcands\{column-count:2;column-gap:8px;column-rule:1px solid rgba\(32,49,112,\.12\)/, '瀑布流：CSS 多栏 2 栏 + 栏间竖线')
  assert.match(code, /\.dshwv-snapitem\{[^}]*margin:0 0 6px;break-inside:avoid/, '瀑布流：每项不被拆开、有下间距')
  assert.equal(code.includes('snapColL'), false, '不再有固定左列容器 snapColL')
  assert.equal(code.includes('snapColR'), false, '不再有固定右列容器 snapColR')
  assert.equal(code.includes('dshwv-snapcol'), false, '不再有固定两列样式 .dshwv-snapcol')
  assert.match(code, /snapCands\.appendChild\(rowEl\)/, '所有吸附点直接按顺序流进多栏容器')
  // v0.11：吸附点小节默认收起（建时收起 + 每次打开弹窗都重置为收起）
  assert.match(code, /snapFold\.body\.appendChild\(snapCands\)[\s\S]{0,120}collapseSet\(snapFold\.body, false, true\)/, '吸附点小节创建时默认收起')
  assert.match(extractFunctionBody(code, 'openSnapModal'), /collapseSet\(snapFold\.body, false, true\)/, '每次打开弹窗保持收起')
  assert.doesNotMatch(code, /collapseSet\(snapFold\.body, true/, '不再默认展开吸附点小节')
  assert.match(code, /rowEl\.className = 'dshwv-snapitem'/)
  assert.match(code, /rowEl\.setAttribute\('data-snap-item', def\.key\)/)
  assert.match(code, /ck\.className = 'dshwv-check'/)
  assert.match(code, /snapChecks\[def\.key\] = ck/)
  assert.match(code, /snapEdit\.items\[def\.key\]\.on = !!ck\.checked/, '勾选写入该项 on')
  assert.match(code, /lab\.addEventListener\('click', function \(\) \{[\s\S]{0,260}ck\.checked = !ck\.checked[\s\S]{0,120}snapEdit\.items\[def\.key\]\.on = !!ck\.checked/, '点名称可切换该项开关')
  assert.match(code, /var canDragPreview = def\.key !== 'cardTop' && def\.key !== 'cardBottom'/, '输入框上/下边缘不在预览中提供拖拽')
  assert.match(code, /snapMakeNum\(def\.key, def\.label \+ '：吸附触发范围（px，4–120，默认 36）；可直接输入' \+ \(canDragPreview \? '，或拖动预览中的色线\/圆点调节' : '（输入框上下边缘只能在数值框里调）'\), 'px'\)/, '每项独立范围输入框（px）；不可拖的两项提示只在数值框调')
  assert.match(code, /snapFlipLabel\.textContent = '翻转线（对话界面）'/)
  assert.match(code, /snapMakeNum\('F', '翻转线：相对对话界面宽度的百分比（50 = 对话界面中线；0 = 对话界面左，100 = 右）；线两侧 ±5% 为迟滞带，线左侧的鲸鱼会左右翻转', '%'\)/, '仅保留比例翻转线（% 可调）')
  assert.match(code, /snapFlipRow\.style\.background = 'rgba\(32,49,112,\.05\)'/)
  assert.match(code, /snapFlipRow\.style\.justifyContent = 'flex-start'/)
  // 输入框：F 0–100；候选 4–120；逐键不夹写
  const makeNum = extractFunctionBody(code, 'snapMakeNum')
  assert.match(makeNum, /inp\.min = key === 'F' \? '0' : '4'/)
  assert.match(makeNum, /inp\.max = key === 'F' \? '100' : '120'/)
  assert.match(makeNum, /onSnapNumInput\(key, false\)/); assert.match(makeNum, /onSnapNumInput\(key, true\)/)
  const numBody = extractFunctionBody(code, 'onSnapNumInput')
  assert.match(numBody, /if \(raw === '' \|\| !isFinite\(v\)\) \{[\s\S]{0,140}if \(commit\)/, '允许空串中间态，change 时恢复')
  assert.match(numBody, /if \(key === 'F'\) \{[\s\S]{0,180}snapEdit\.F = snapFClamp\(v\)[\s\S]{0,200}if \(commit\) syncSnapInputs\(\)/, 'F 输入夹 0–100，commit 才回写')
  assert.match(numBody, /snapEdit\.items\[key\]\.px = snapRangeClamp\(v\)[\s\S]{0,180}if \(commit\) syncSnapInputs\(\)/, '候选 px 输入过程不立即回写（3→36 不被夹成 4→46）')
  assert.match(extractFunctionBody(code, 'snapSetVal'), /if \(key === 'F'\) \{ snapEdit\.F = snapFClamp\(val\); return \}/)
  assert.match(extractFunctionBody(code, 'snapSetVal'), /snapEdit\.items\[key\]\.px = snapRangeClamp\(val\)/)
  // 重置为 v6 默认
  const resetBody = extractFunctionBody(code, 'resetSnapEdit')
  assert.match(resetBody, /snapEdit = cloneSnap\(SNAP_DEFAULTS\)/)
  assert.match(resetBody, /syncSnapInputs\(\)[\s\S]*renderSnapPreview\(\)/)
  // 预览：色块/边界线/手柄（v0.11：7 个可拖候选；输入框上/下边缘只画不拖）+ 上沿中心点 + 翻转线（data-snap-key=F）；全局关闭只留翻转线
  const pv = extractFunctionBody(code, 'renderSnapPreview')
  for (const cls of ['dshwv-snapchat', 'dshwv-snapcard', 'dshwv-snappoint', 'dshwv-snaprange-handle', 'dshwv-snappointzone', 'dshwv-snapoffnote', 'dshwv-snapline-flip', 'dshwv-snaphandle-flip']) {
    assert.ok(pv.includes(cls), '预览应画出/创建 ' + cls)
  }
  assert.match(pv, /hd\.setAttribute\('data-snap-key', spec\.key\)/, '每个范围手柄带 data-snap-key')
  assert.match(pv, /handles\.push\(\{ key: 'pageLeft', axis: 'x', sign: 1,/, '整体页面左侧范围线：向右拖增大')
  assert.match(pv, /key: 'pageRight', axis: 'x', sign: -1,/, '整体页面右侧：向左拖增大')
  assert.match(pv, /key: 'pageTop', axis: 'y', sign: 1,/, '整体页面上边缘：向下拖增大')
  assert.match(pv, /key: 'pageBottom', axis: 'y', sign: -1,/, '整体页面下边缘：向上拖增大')
  assert.equal(pv.includes("key: 'cardTop'"), false, 'v0.11：输入框上边缘不提供预览拖拽手柄')
  assert.equal(pv.includes("key: 'cardBottom'"), false, 'v0.11：输入框下边缘不提供预览拖拽手柄')
  assert.match(pv, /输入框上边缘吸附范围 ' \+ rCT \+ 'px（在数值框调节）'/, '输入框上边缘只画范围线并提示在数值框调节')
  assert.match(pv, /输入框下边缘吸附范围 ' \+ rCB \+ 'px（在数值框调节）'/, '输入框下边缘只画范围线并提示在数值框调节')
  assert.match(pv, /key: 'chatLeft', axis: 'x', sign: 1,/, '对话页面左侧：向右拖增大')
  assert.match(pv, /key: 'chatRight', axis: 'x', sign: -1,/, '对话页面右侧：向左拖增大')
  assert.match(pv, /key: 'point', axis: 'y', sign: 1,/, '上沿中心点：向下拖增大圆点半径（避开与 cardTop 手柄重叠）')
  assert.match(pv, /if \(enabled\) \{[\s\S]{0,180}if \(itemOn\('pageLeft'\)\)/, '每项启用才画范围色块/手柄')
  assert.match(pv, /if \(chat\.left > 8 && itemOn\('chatLeft'\)\)/, '对话页面左侧只在真实内缩时画')
  assert.match(pv, /if \(chat\.right < vp\.w - 8 && itemOn\('chatRight'\)\)/, '对话页面右侧只在真实内缩时画')
  assert.match(pv, /var rgPv = 0[\s\S]{0,120}rgPv = rightGap\(\)/, '预览读取当前避让滚动条宽度')
  // v0.11：左右边界贴边 0 间隙（不再有 4px 边距）；右侧仍减避让滚动条宽度
  assert.match(pv, /var rL = itemPx\('pageLeft'\), bxL = cx\(rL \* g\.sx\)/, '整体页面左侧范围从边缘 0 起算')
  assert.match(pv, /vp\.w - rgPv - rR/, '整体页面右侧范围从边缘 0 起算并避让滚动条')
  assert.match(pv, /var rcL = itemPx\('chatLeft'\), bxcL = cx\(\(chat\.left \+ rcL\) \* g\.sx\)/, '对话页面左侧范围从 chat.left 起算')
  assert.match(pv, /chat\.right - rgPv - rcR/, '对话页面右侧范围从 chat.right 起算并避让滚动条')
  assert.doesNotMatch(pv, /\(4 \+ rL\)|\+ 4 \+ rcL|vp\.w - 4 - rgPv|chat\.right - 4 - rgPv/, '预览不再带 4px 边距')
  assert.match(pv, /hd\.style\.top = \(H \* 0\.34\)/, '翻转线手柄避开同在 H/2 的左右范围手柄（F≈0/100 不重叠）')
  assert.match(pv, /if \(!enabled\) \{[\s\S]{0,260}吸附已关闭（翻转仍生效）/, '全局关闭提示（翻转仍可用）')
  assert.match(pv, /hd\.addEventListener\('pointerdown', function \(e\) \{ startSnapLineDrag\(e, 'F', 'x', 1\) \}\)/, '翻转线始终可拖（比例 F）')
  // 拖线/拖圆点：F 按对话界面宽换算 %；候选按 px/sx、sy；axis/sign 决定方向
  const dragBody = extractFunctionBody(code, 'startSnapLineDrag')
  assert.match(code, /function startSnapLineDrag\(e, key, axis, sign\) \{/, '拖线支持 key/axis/sign')
  assert.match(dragBody, /factor = 100 \/ Math\.max\(1, g\.chat\.width \* g\.sx\)/, 'F 按对话界面宽换算 %')
  assert.match(dragBody, /factor = ax === 'y' \? 1 \/ Math\.max\(0\.0001, g\.sy\) : 1 \/ Math\.max\(0\.0001, g\.sx\)/, '候选范围按 px 换算')
  assert.match(dragBody, /if \(snapEdit\.enabled === false\) return/, '全局关闭后候选线不可拖')
  const moveBody = extractFunctionBody(code, 'onSnapLineMove')
  assert.match(moveBody, /var delta = d\.axis === 'y' \? \(e\.clientY - d\.sy\) : \(e\.clientX - d\.sx\)/)
  assert.match(moveBody, /snapSetVal\(d\.key, d\.orig \+ d\.sign \* delta \* d\.factor\)/, '按方向 sign 调整对应项 px/F')
  assert.match(extractFunctionBody(code, 'onSnapLineUp'), /snapLineDrag = null/)
  assert.match(extractFunctionBody(code, 'setScrollGapOn'), /if \(snapEdit\) \{ try \{ renderSnapPreview\(\) \} catch \(err\) \{\} return \}/, '弹窗内改避让滚动条即时刷新预览')
  assert.match(extractFunctionBody(code, 'setScrollGapPx'), /if \(snapEdit\) \{ try \{ renderSnapPreview\(\) \} catch \(err\) \{\} return \}/, '弹窗内改避让宽度即时刷新预览')
  // 关闭重建/焦点等沿用；全局关闭在 applySnapConfigNow 解除锚点（翻转不关）
  const applySnap = extractFunctionBody(code, 'applySnapConfigNow')
  assert.match(applySnap, /if \(snapConfig\.enabled === false\) \{[\s\S]{0,420}state\.cardH = null[\s\S]{0,120}state\.snapPoint = false[\s\S]{0,120}settle\(\)/, '全局关闭：解除卡片/点锚点并 settle 自由位置')
  assert.doesNotMatch(applySnap, /state\.flip = false/, '全局关闭不关闭翻转')
})

test('snap-flip: 遮罩外点关闭（按下守卫）、避让滚动条计入脏、W2 整步快照、W1 旧 random', () => {
  assert.match(code, /dshwBindMaskOutsideClose\(bubbleMask, bubbleEditorCancel\)/, 'W1 自定义泡泡遮罩绑定')
  assert.match(code, /dshwBindMaskOutsideClose\(bubbleItemMask, bubbleItemCancel\)/, 'W2 单泡编辑遮罩绑定')
  assert.match(code, /dshwBindMaskOutsideClose\(snapMask, snapEditorCancel\)/, '吸附与翻转设置遮罩绑定')
  const bindBody = extractFunctionBody(code, 'dshwBindMaskOutsideClose')
  assert.match(bindBody, /addEventListener\('pointerdown',[\s\S]*?, true\)/, 'pointerdown 需 capture 记录按下目标')
  assert.match(bindBody, /__dshwDownOnMask = \(e\.target === mask\)/, '记录按下是否在遮罩本身')
  assert.match(bindBody, /if \(downOnMask === false\) return/, '按下在弹窗内时不关闭（合成 click 无 pointerdown 仍放行）')
  const w1 = extractFunctionBody(code, 'bubbleEditorCancel')
  assert.match(w1, /bubbleEditorDirty\(\)/)
  assert.match(w1, /showConfirm\('放弃未保存的更改\?'/)
  const w2 = extractFunctionBody(code, 'bubbleItemCancel')
  assert.match(w2, /bubbleItemDirty\(\)/)
  assert.match(w2, /showConfirm\('放弃该泡泡的未保存修改\?'/)
  const snapCancel = extractFunctionBody(code, 'snapEditorCancel')
  assert.match(snapCancel, /snapEditorDirty\(\)/)
  assert.match(snapCancel, /showConfirm\('放弃未保存的更改\?'/)
  const snapDirty = extractFunctionBody(code, 'snapEditorDirty')
  assert.match(snapDirty, /JSON\.stringify\(snapEdit\) !== snapEditOrigin/)
  assert.match(snapDirty, /scrollGapOn !== snapScrollGapBase\.on \|\| scrollGapPx !== snapScrollGapBase\.px/, '避让滚动条计入未保存修改')
  assert.match(extractFunctionBody(code, 'openSnapModal'), /snapScrollGapBase = \{ on: scrollGapOn, px: scrollGapPx \}/)
  const closeSnap = extractFunctionBody(code, 'closeSnapModal')
  assert.match(closeSnap, /if \(!apply && snapScrollGapBase\)/)
  assert.match(closeSnap, /if \(apply && gapChanged\)[\s\S]*settle\(\); saveConfig\(\)/)
  assert.match(extractFunctionBody(code, 'setScrollGapOn'), /if \(snapEdit\) \{ try \{ renderSnapPreview\(\) \} catch \(err\) \{\} return \}/, '弹窗打开时避让开关只暂存并刷新预览')
  assert.match(extractFunctionBody(code, 'setScrollGapPx'), /if \(snapEdit\) \{ try \{ renderSnapPreview\(\) \} catch \(err\) \{\} return \}/, '弹窗打开时避让宽度只暂存并刷新预览')
  // W2：首次打开才拍快照/基线；先规范化整步所有目标（切 A/B/条目不再改 step）
  const openW2 = extractFunctionBody(code, 'openBubbleItem')
  assert.match(openW2, /var firstOpen = \(bubbleItemSnap === null\)/, 'W2 应区分首次打开与切换 A/B/条目')
  assert.match(openW2, /if \(firstOpen\) \{\s*bubbleItemSnap = JSON\.parse\(JSON\.stringify\(step\)\)/, '快照只在首次打开时拍')
  assert.match(openW2, /if \(firstOpen\) bubbleItemBaseline = bubbleStepSig\(step\)/, '基线只在首次打开时设（忽略 _lastPick 等运行期字段）')
  assert.match(openW2, /bubbleNormalizeStepAll\(step\)/, '首次打开应规范化整步所有目标')
  const norm = extractFunctionBody(code, 'bubbleNormalizeStepAll')
  assert.ok(norm, '应有 bubbleNormalizeStepAll')
  const dirtyBody = extractFunctionBody(code, 'bubbleItemDirty')
  assert.match(dirtyBody, /bubbleStepSig\(step\) !== bubbleItemBaseline/, 'W2 脏检查比较整步签名与基线')
  assert.match(extractFunctionBody(code, 'bubbleStepSig'), /_lastPick/, '脏检查忽略预览随机抽取运行期字段 _lastPick')
  assert.match(extractFunctionBody(code, 'bubbleStepSig'), /_lastPickImg/)
  // W1 快照放到首次渲染/框库刷新之后（旧 kind:random 无 entries 渲染补齐不误判脏）
  const openW1 = extractFunctionBody(code, 'openBubbleEditorWithCache')
  const idxRender = openW1.indexOf('renderBubbleEditor()')
  const idxW1Snap = openW1.indexOf('bubbleEditorSnap = JSON.stringify([')
  assert.ok(idxRender >= 0 && idxW1Snap >= 0 && idxRender < idxW1Snap, 'W1 快照应在首次渲染/框库刷新之后')
})

test('snap-flip: 卡片/对话界面锚点持久化、吸附全局关闭自由化（翻转仍生效）、紧跟随与首帧原位出现', () => {
  assert.match(code, /var cardForAnchor = null[\s\S]{0,420}dshwAnchorCenterX\(state\.cardH, cardForAnchor\)/, 'settle 应支持卡片相对横向锚点（anchorCenterX 重算横坐标）')
  assert.match(code, /else if \(state\.h === 'chatLeft' \|\| state\.h === 'chatRight'\)[\s\S]{0,520}chatLive\.left \+ state\.hOff/, 'settle 应支持对话界面左边界锚点')
  assert.match(code, /chatLive\.right - w - state\.hOff - rightGap\(\)/, 'settle 对话界面右边界锚点同样避让滚动条')
  assert.match(code, /var chatLive = dshwChatRectLive\(\)[\s\S]{0,720}state\.left = clamp\(state\.left, bounds\.minX, maxLAnchor\)/, 'chat 暂不可用时保留当前位置，不跳到视口边')
  assert.match(code, /\(state\.h === 'chatLeft' \|\| state\.h === 'chatRight'\) && !dshwChatRectLive\(\)/, 'snapCheck 对 chat 缺失有保留锚点 guard')
  const save = extractFunctionBody(code, 'saveAnchorPos')
  assert.match(save, /out\.hAnchor = 'card'/, '卡片吸附落盘 hAnchor=card')
  assert.match(save, /out\.cardXMode = state\.cardH\.mode/, '落盘卡片横向锚点 mode')
  assert.match(save, /out\.cardXVal = state\.cardH\.value/, '落盘卡片横向锚点 value')
  assert.match(save, /out\.hFallback = fbSide/, '保留最近视口边回退')
  assert.match(save, /out\.vAnchor = vCard \? state\.v/, '卡片上/下沿/上沿中心点都记 cardTop/cardBottom vAnchor')
  const apply = extractFunctionBody(code, 'applyAnchorPos')
  assert.match(apply, /a\.hAnchor === 'card'/, 'apply 识别卡片横向锚点')
  assert.match(apply, /a\.hAnchor === 'chatLeft' \|\| a\.hAnchor === 'chatRight'/, 'apply 识别对话界面左右锚点')
  assert.match(apply, /a\.cardXMode/, 'apply 恢复卡片横向锚点')
  const applySnap = extractFunctionBody(code, 'applySnapConfigNow')
  assert.match(applySnap, /state\.cardH = null/, '吸附全局关闭解除卡片横向锚点')
  assert.match(applySnap, /state\.snapPoint = false/, '吸附全局关闭清点吸附标记')
  assert.doesNotMatch(applySnap, /state\.flip = false/, '吸附全局关闭不清翻转')
  assert.match(code, /snapConfig && snapConfig\.enabled === false/, '启动时吸附全局关闭 → 转自由偏移')
  assert.match(code, /firstLoad && snapConfig && snapConfig\.enabled === false/, '首次配置后吸附全局关闭 → 转自由偏移')
  assert.match(code, /state\.h === null && state\.v === null && \(!snapConfig \|\| snapConfig\.enabled !== false\)/, '吸附全局关闭时 resize 不重新按 dshw-pos 锚定')
  // v0.10：旧锚点对应吸附点已关闭时自动解除为自由（读档/切换配置自愈，不偷偷跟随）
  assert.match(code, /function snapAnchorAxes\(\) \{/, '应有按横/纵两轴判断锚点是否仍被该项开关允许的函数')
  assert.match(extractFunctionBody(code, 'snapAnchorAxes'), /var out = \{ h: true, v: true \}/, '按轴返回允许状态')
  assert.match(extractFunctionBody(code, 'snapAnchorAxes'), /if \(state\.v === 'cardTop' \|\| state\.v === 'cardBottom'\)[\s\S]{0,260}state\.snapPoint \? 'point'/, '卡片/点纵轴归 cardKey，随纵轴释放')
  assert.match(code, /function settle\(\) \{[\s\S]{0,760}var axNow = snapAnchorAxes\(\)[\s\S]{0,220}if \(!axNow\.v\) \{[\s\S]{0,180}state\.cardH = null[\s\S]{0,120}state\.snapPoint = false[\s\S]{0,120}\}[\s\S]{0,140}if \(!axNow\.h\) \{[\s\S]{0,120}state\.h = null/, 'settle 开头按轴解除旧锚点（不连坐另一轴）')
  assert.match(extractFunctionBody(code, 'snapCheck'), /\(state\.v === 'cardTop' \|\| state\.v === 'cardBottom'\) && snapAnchorAxes\(\)\.v/, '卡片锚点 guard 只要求纵轴许可')
  assert.match(extractFunctionBody(code, 'snapCheck'), /\(state\.h === 'chatLeft' \|\| state\.h === 'chatRight'\) && !dshwChatRectLive\(\) && snapAnchorAxes\(\)\.h/, 'chat 锚点 guard 只要求横轴许可')
  // 紧跟随：ResizeObserver + MutationObserver + 50ms 探针 + rAF 合并；跟随期间关闭 CSS left/top 过渡
  const setup = extractFunctionBody(code, 'dshwSetupSnapFollow')
  assert.match(setup, /window\.ResizeObserver/, '应使用 ResizeObserver（bongo 紧跟随）')
  assert.match(setup, /new window\.ResizeObserver\(function \(\) \{ snapFollowOnLayoutChange\(true\) \}\)/, 'RO 回调应同帧落位（bongo 在 RO 回调内直接 place）')
  assert.match(setup, /snapFollowRO\.observe\(document\.documentElement\)/, 'ResizeObserver 应观察 documentElement')
  assert.match(setup, /new MutationObserver/, '应使用 MutationObserver 观察 DOM 变化')
  assert.match(setup, /snapFollowMO\.observe\(document\.body \|\| document\.documentElement, \{\s*childList: true, subtree: true, attributes: true, attributeFilter: snapAttrs\s*\}\)/, 'MutationObserver 观察 body 子树')
  assert.match(setup, /setInterval\(snapFollowProbe, 50\)/, '50ms 卡片探针（与 bongo 探针同频）')
  assert.match(extractFunctionBody(code, 'snapFollowTick'), /settle\(\)/, '布局变化应按锚点 settle（卡片相对锚点一起跟随）')
  // v0.11：跟随不用"临时关 CSS 过渡"了，改为 bongo 同款弹簧（settle → refreshFlip → express → snapSpringTo）
  assert.equal(code.includes('snapBeginFollowTransition'), false, '不再有 v0.9 的临时关过渡窗口')
  const expressBody = extractFunctionBody(code, 'express')
  assert.match(expressBody, /if \(snapSpringWanted\(\)\) \{\s*snapSpringTo\(targetLeft, state\.top\)\s*return\s*\}/, 'express：已显示且非拖动 → 走弹簧')
  assert.match(expressBody, /snapSpringStop\(\)\s*root\.style\.left = targetLeft \+ 'px'\s*root\.style\.top = state\.top \+ 'px'/, '否则直接落位（拖动/首次显示/setScale）')
  assert.equal(/\.dshwv-root\{[^}]*transition:/.test(code), false, 'root 不再有 CSS 过渡（left/top 走 JS 弹簧；v0.17 起翻转过渡改挂 img/pop）')
  assert.match(code, /\.dshwv-img\{[^}]*transition:transform \.3s ease/, 'v0.17：翻转过渡挂在 .dshwv-img')
  assert.match(code, /\.dshwv-pop\{[^}]*transition:transform \.3s ease/, 'v0.17：翻转过渡挂在 .dshwv-pop')
  assert.match(code, /\.dshwv-root\.dshwv-noflipanim \.dshwv-img,\.dshwv-root\.dshwv-noflipanim \.dshwv-pop\{transition:none\}/, 'v0.17：reveal/缩放用 .dshwv-noflipanim 抑制翻转过渡')
  assert.match(extractFunctionBody(code, 'dshwRevealNow'), /root\.classList\.add\('dshwv-noflipanim'\)/, 'reveal 首帧先挂 noflipanim')
  assert.match(extractFunctionBody(code, 'dshwRevealNow'), /root\.classList\.remove\('dshwv-noflipanim'\)/, 'reveal 的 rAF 恢复翻转过渡')
  // 弹簧参数对齐 bongo（q=10/15≈.667）：K=240+60q、D=36−6q、V0=2.6+1.4q
  assert.match(code, /var SNAP_SPRING_K = 240 \+ 60 \* 0\.667/, '弹簧刚度对齐 bongo')
  assert.match(code, /var SNAP_SPRING_D = 36 - 6 \* 0\.667/, '弹簧阻尼对齐 bongo')
  assert.match(code, /var SNAP_SPRING_V0 = 2\.6 \+ 1\.4 \* 0\.667/, '弹簧初速系数对齐 bongo')
  const springTo = extractFunctionBody(code, 'snapSpringTo')
  assert.match(springTo, /clamp\(d0x \* SNAP_SPRING_V0, -1400, 1400\)/, '发射初速 clamp ±1400（bongo 同款）')
  const springStep = extractFunctionBody(code, 'snapSpringStep')
  assert.match(springStep, /var ax = \(snapSpringTX - snapSpringX\) \* SNAP_SPRING_K - snapSpringVX \* SNAP_SPRING_D/, 'stepMove：半隐式欧拉')
  assert.match(springStep, /if \(ex < 0\.4 && ey < 0\.4 && speed < 8\)/, '静止阈值同 bongo（<0.4px 且 speed<8）')
  assert.match(springStep, /snapSpringRaf = requestAnimationFrame\(snapSpringStep\)/, '逐帧继续')
  assert.match(extractFunctionBody(code, 'snapSpringWanted'), /if \(drag && drag\.active\) return false/, '拖动中不走弹簧')
  assert.match(extractFunctionBody(code, 'snapSpringWanted'), /if \(!snapHasShown\) return false/, '首次显示前不走弹簧')
  // 吸附点指示点（bongo 的 .dsnw-snap-dot 同款）
  for (const cls of ['.dshwv-snapdots{', '.dshwv-snapdot{', '.dshwv-snapdot.is-near{', '.dshwv-snapdot.is-active{', '.dshwv-snapdot.is-locked{']) assert.ok(code.includes(cls), '应有吸附点指示样式 ' + cls)
  const dotsShow = extractFunctionBody(code, 'snapDotsShow')
  assert.match(dotsShow, /if \(!drag \|\| !drag\.active \|\| !drag\.moved\) return/, '只在拖动已开始移动后显示（bongo 同款）')
  assert.doesNotMatch(dotsShow, /createElement|offsetWidth|getBoundingClientRect|dshwSnapCardRect\(|dshwChatRect\(/)
  assert.match(extractFunctionBody(code, 'snapDotsEnsure'), /dot\.setAttribute\('data-snap-key', key\)/, '每个指示点带来源 key')
  // v0.12：只有靠近（在自身 px 范围内）的候选才渐显；远的保持透明（opacity:0）
  assert.match(code, /\.dshwv-snapdot\{[^}]*opacity:0;transition:/, '指示点基础态透明（opacity:0），靠 CSS transition 渐显')
  assert.match(code, /\.dshwv-snapdot\.is-near\{[^}]*opacity:1/, '靠近的指示点 .is-near 才不透明')
  assert.match(dotsShow, /var nL = snapItemOn\(cfg, 'pageLeft'\) && Math\.abs\(left\+bounds\.l\) <= snapItemRange\(cfg, 'pageLeft'\)/, '按该项 px 范围判定"靠近"')
  assert.match(dotsShow, /add\('pageLeft', 0, pageY, nL, active === 'viewport-left'\)/, '只有 near=true 的候选加 is-near')
  assert.match(dotsShow, /var cls = 'dshwv-snapdot' \+ \(sp\.near \? ' is-near' : ''\) \+ \(sp\.active \? ' is-active' : ''\) \+ sp\.extra/, 'class 组合：is-near / is-active')
  assert.match(dotsShow, /function addCorner\(hKind, hx, hNear, vKind, vy, vNear\) \{\s*if \(!hNear \|\| !vNear\) return/, '四角指示点：横纵都靠近才出现')
  assert.match(dotsShow, /add\('corner-' \+ hKind \+ '-' \+ vKind, hx, vy, true, isAct\)/, '角指示点带 corner-… key，命中时高亮')
  assert.match(dotsShow, /drag\.fromPoint \? ' is-locked' : ''/, '从点上拖出时该点变淡（is-locked，bongo 同款）')
  assert.match(extractFunctionBody(code, 'onDocPointerMove'), /if \(drag\.moved\) \{ try \{ snapDotsShow\(\) \} catch \(err\) \{\} \}/, 'pointermove 里刷新指示点')
  assert.match(extractFunctionBody(code, 'endDrag'), /snapDotsHide\(\)/, '松手隐藏指示点')
  assert.match(extractFunctionBody(code, 'onDocPointerDown'), /snapDotsHide\(\)/, '按下先清指示点')
  assert.match(extractFunctionBody(code, 'onDocPointerDown'), /if \(snapSpringOn\) \{[\s\S]{0,80}snapSpringStop\(\)/, '按下时若弹簧还在跑 → 停在当前动画位置开始拖（bongo 同款）')
  assert.match(extractFunctionBody(code, 'snapFollowSyncCard'), /dshwSnapCardEl\(\)/, 'ResizeObserver 应跟随当前活动卡片（提问/任务/输入框）')
  assert.match(extractFunctionBody(code, 'scheduleSnapFollow'), /requestAnimationFrame/, '跟随调度应合并到下一帧（bongo schedulePlace）')
  assert.match(extractFunctionBody(code, 'snapFollowOnLayoutChange'), /snapFollowTick\(\)[\s\S]*scheduleSnapFollow\(\)/, '布局变化：先同步卡片再合并调度')
  assert.match(extractFunctionBody(code, 'dshwClearSnapFollow'), /snapFollowRO\.disconnect\(\)/, '卸载应断开 ResizeObserver')
  assert.match(extractFunctionBody(code, 'dshwClearSnapFollow'), /snapSpringStop\(\)/, '卸载应停弹簧')
  assert.match(extractFunctionBody(code, 'dshwClearSnapFollow'), /snapDotsHide\(\)/, '卸载应清吸附点指示')
  assert.match(code, /dshwI\.cleanup = function \(\) \{[\s\S]*?dshwClearSnapFollow\(\)/, 'cleanup 应调用清理')
  // 首帧原位出现：初始 visibility hidden；配置/锚点就绪后 140ms 再原位显示（bongo initialRevealTimer）
  assert.match(code, /root\.style\.visibility = 'hidden'/, 'root 初始应隐藏')
  assert.match(extractFunctionBody(code, 'sizeCfgApply'), /dshwScheduleReveal\(\)/, '首次配置应用后应调度出现')
  const sched = extractFunctionBody(code, 'dshwScheduleReveal')
  assert.match(sched, /setTimeout\(dshwRevealNow, 140\)/, '延迟 140ms 等布局稳定（bongo 同款）')
  const reveal = extractFunctionBody(code, 'dshwRevealNow')
  assert.match(reveal, /root\.classList\.add\('dshwv-noflipanim'\)/, '显示前临时关过渡（v0.17：用 noflipanim 类），避免播放从默认位置滑来的动画')
  assert.match(reveal, /snapFollowTick\(\)/, '显示前再按当前卡片/锚点落一次位')
  assert.match(reveal, /state\.v === 'cardTop' \|\| state\.v === 'cardBottom'[\s\S]{0,320}setTimeout\(dshwRevealNow, 80\)/, '保存的是卡片锚点而卡片未就绪时继续等，不先按回退位置显示')
  assert.match(reveal, /root\.style\.visibility = ''/, '稳定后原位显示')
  assert.match(extractFunctionBody(code, 'dshwRevealFallbackStart'), /1800/, '配置请求挂起时有兜底显示，避免永久隐藏')
  assert.match(extractFunctionBody(code, 'loadSizeCfg'), /dshwScheduleReveal\(\)/, '配置读取失败也应显示（不永久隐藏）')
  assert.match(code, /revealed: !!snapHasShown/, 'getState 暴露 revealed 供验收')
  // suppressPoint：从上沿中心点拖出，本次手势不再吸点；松手仍在点附近则完全不吸（bongo 同款）
  const planBody = extractFunctionBody(code, 'dshwMagnetPlan')
  assert.match(code, /function dshwMagnetPlan\(geom, vp, opts\)/, '磁吸计划应支持 suppressPoint 选项')
  assert.match(planBody, /var suppressPoint = !!\(opts && opts\.suppressPoint\)/, '读取 suppressPoint')
  assert.match(planBody, /if \(!suppressPoint && snapItemOn\(cfg, 'point'\)\) \{[\s\S]{0,300}kind: 'point'/, 'suppressPoint 或 point 关闭时不生成点候选')
  const applyPlanBody = extractFunctionBody(code, 'dshwApplyMagnetPlan')
  assert.match(applyPlanBody, /state\.snapPoint = \(plan\.kind === 'point'\)/, '记录当前是否吸在点')
  assert.doesNotMatch(applyPlanBody, /state\.flip = false/, '吸附计划不强制关闭翻转')
  assert.match(code, /fromPoint: !!state\.snapPoint/, '按下时记录是否从点开始拖')
  const endBody = extractFunctionBody(code, 'endDrag')
  assert.match(endBody, /if \(drag\.fromPoint\) \{/, 'endDrag 处理从点拖出')
  assert.match(endBody, /var rangeP = snapItemRange\(snapConfig, 'point'\)/, '点回吸范围取该项自身 px')
  assert.match(endBody, /suppressAll = true/, '松手仍在点附近则完全不吸')
  assert.match(endBody, /magnetOpts\.suppressPoint = true/, '拖远后本次手势不再吸点，但卡片/视口仍可吸')
  assert.match(extractFunctionBody(code, 'saveAnchorPos'), /out\.pointSnap = true/, '点吸附落盘 pointSnap')
  assert.match(extractFunctionBody(code, 'applyAnchorPos'), /state\.snapPoint = !!\(vCard && a\.pointSnap\)/, '恢复时还原点吸附标记')
  // 只读评审修复（v0.9 第二轮）继续有效
  assert.match(code, /var rect0 = root\.getBoundingClientRect\(\)[\s\S]{0,1200}if \(applyAnchorPos\(\)\) settle\(\)/, '初始化即无条件恢复 dshw-pos 锚点（不依赖 size.json；失败/挂起也原位显示）')
  assert.match(sched, /snapRevealDeadlineTimer = setTimeout\([\s\S]*?\}, 2200\)/, '卡片/chat 锚点等待有约 2200ms 截止（不永久隐藏）')
  assert.match(sched, /snapRevealForced = true/, '到点强制显示走回退位置')
  assert.match(reveal, /!snapRevealForced && \(state\.v === 'cardTop' \|\| state\.v === 'cardBottom'\)/, '卡片锚点未就绪的等待受截止控制')
  assert.match(reveal, /!snapRevealForced && \(state\.h === 'chatLeft' \|\| state\.h === 'chatRight'\)/, 'chat 边界锚点未就绪也受同一截止控制')
  assert.match(extractFunctionBody(code, 'dshwClearSnapFollow'), /snapRevealDeadlineTimer/, '卸载清 2200ms 截止定时器')
  assert.match(code, /firstLoad && snapConfig && snapConfig\.enabled === false\) \{ try \{ applySnapConfigNow\(\) \} catch \(err\) \{\} \}[\s\S]{0,260}if \(firstLoad\) \{ try \{ dshwScheduleReveal\(\) \} catch \(err\) \{\} \}/, '配置/锚点就绪后才调度首帧出现')
  assert.match(planBody, /chat\.right < vp\.w - 8 && snapItemOn\(cfg, 'chatRight'\)/, 'chatRight 候选受开关控制')
  // v0.11：左右边界贴边 0 间隙（不再 -4），右侧仍减避让滚动条
  assert.match(planBody, /var vr = vp\.w - w \+ bounds\.r - rightGap\(\)/, '视口右侧 0 间隙 + 避让滚动条')
  assert.match(planBody, /kind: 'viewport-left', ref: 'viewport', d: Math\.abs\(left - bounds\.minX\), left: bounds\.minX/, '视口左侧贴边 0')
  assert.match(planBody, /kind: 'chatLeft', ref: 'chat', d: Math\.abs\(left - chat\.left\), left: chat\.left/, '对话页面左侧贴边 0')
  assert.match(planBody, /chat\.right - w - rightGap\(\)/, 'chatRight 候选同样 0 间隙并避让滚动条')
  assert.match(extractFunctionBody(code, 'dshwApplyMagnetPlan'), /state\.hOff = 0/, '左右/对话边界锚点偏移为 0')
  assert.match(extractFunctionBody(code, 'applyAnchorPos'), /hDist === 4\) \{\s*hDist = 0\s*healed = true/, '旧存档 hDist=4 自动迁移为贴边 0')
  assert.match(extractFunctionBody(code, 'applyAnchorPos'), /chatA\.right - w - hDist - rightGap\(\)/, '恢复 chatRight 同样避让滚动条')
  const scaleBody = extractFunctionBody(code, 'setScale')
  assert.match(scaleBody, /root\.classList\.add\('dshwv-noflipanim'\)/, 'setScale 缩放中抑制翻转过渡（v0.17 类）')
  assert.match(scaleBody, /root\.classList\.remove\('dshwv-noflipanim'\)/, 'setScale 下一帧恢复翻转过渡')
  assert.match(scaleBody, /if \(state\.cardH && \(state\.v === 'cardTop' \|\| state\.v === 'cardBottom'\)\)[\s\S]{0,760}dshwAnchorCenterX\(state\.cardH, scCardA\)/, '缩放时保持卡片/点上沿锚点，不按角点漂移')
  assert.match(scaleBody, /if \(state\.snapPoint\) state\.cardH = \{ mode: 'ratio', value: 0\.5 \}/, '点吸附缩放后仍保持卡片中心 ratio 0.5')
  assert.match(extractFunctionBody(code, 'snapFollowTick'), /root\.offsetWidth[\s\S]{0,220}widgetTopMin\(\)/, '跟随 sig 加入根尺寸与标题栏带（外部尺寸变化可自愈）')
  assert.match(scaleBody, /try \{ snapSpringStop\(\); snapSpringHold = true \} catch \(err\) \{\}/, 'setScale 立即到位：停弹簧并屏蔽本批 express 的弹簧')
  assert.match(scaleBody, /try \{ snapSpringHold = false \} catch \(err\) \{\}/, 'setScale 结束后恢复弹簧')
  assert.match(code, /snapCustomBtn\.title = '自定义吸附点开关、各吸附点范围与比例翻转线位置（bongo 磁吸规则）'/, '设置入口 title 更新为吸附点开关/各点范围/比例翻转线')
})

await run({ name: 'snap-flip' })
