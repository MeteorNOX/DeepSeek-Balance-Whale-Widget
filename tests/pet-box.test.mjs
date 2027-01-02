// v0.17（2026-12-18）阶段 1 回归测试：
//   · 碰撞箱=角色矩形（根盒=角色盒；角色设计尺寸由图片 natural 宽高等比 fit 610×610，长边 610；默认 610×610）
//   · 吸附/拖拽夹紧/翻转中心/点击命中全部按角色盒；泡泡按相对偏移挂载、不占碰撞箱
//   · 任意比例裁剪：默认「原图比例」+ 预设比例；显示长边 260 / 输出长边 610（如 610×400、343×610）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test, run, installFatalHandlers, ASSETS } from './harness.mjs'
import { stripComments, extractFunctionBody } from './static-util.mjs'

installFatalHandlers()

const KERNEL = path.join(ASSETS, 'whale-widget.js')
const src = fs.readFileSync(KERNEL, 'utf8')
const code = stripComments(src)
const plain = (v) => JSON.parse(JSON.stringify(v))

function extractFunction(name) {
  const body = extractFunctionBody(code, name)
  assert.ok(body, `去注释源码中应存在函数 ${name}（实现被移动/改名了？）`)
  const sig = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)`).exec(code)
  assert.ok(sig, `应能定位 ${name} 的函数签名`)
  return sig[0] + body
}

// 与 snap-flip.test.mjs 相同的「bongo magnetize 计划」纯函数环境（不依赖真实 DOM）
const CHAT_1140 = { left: 300, top: 0, right: 1440, bottom: 900, width: 1140, height: 900 }
const CARD_WIDE = { left: 300, top: 700, right: 1420, bottom: 820, width: 1120, height: 120 }
function baseCfg() {
  const items = {}
  for (const k of ['point', 'pageLeft', 'pageRight', 'cardTop', 'cardBottom', 'pageTop', 'pageBottom', 'chatLeft', 'chatRight']) items[k] = { on: true, px: 36 }
  return { enabled: true, F: 50, items }
}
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

// 取源码里真实的裁剪常量（CROP_BOX / CROP_OUT / CROP_RATIOS / cropRatioKey），不手抄常量值
function makeCropEnv() {
  const m = /var CROP_BOX = 260[\s\S]*?var cropRatioKey = 'source'/.exec(code)
  assert.ok(m, '应能在源码定位裁剪常量块（CROP_BOX..cropRatioKey）')
  const ctx = { console, Math }
  vm.createContext(ctx)
  vm.runInContext(m[0], ctx)
  vm.runInContext(['cropImgSize', 'cropRatioWH', 'cropFrameDims', 'applyCropFrame'].map(extractFunction).join('\n'), ctx)
  return ctx
}

test('pet-box: 根盒=角色盒（CSS 变量/翻转/命中/几何 0.5945 假设清零；默认 610×610 与 v0.16 兼容）', () => {
  // —— CSS：根盒尺寸 = --dshw-base × 角色宽高比；--dshw-u 提到 root；img 铺满；pop 按 bx/by 定位 ——
  assert.match(code, /--dshw-u:calc\(var\(--dshw-base\) \/ 1026\)/, '--dshw-u 应定义在 root 上')
  assert.match(code, /--dshw-cwr:0\.5945;--dshw-chr:0\.5945;--dshw-bx:-416;--dshw-by:-416/, 'root 默认 610×610 角色盒（--dshw-cwr/chr=.5945，默认偏移 -416/-416）')
  assert.match(code, /width:calc\(var\(--dshw-base\) \* var\(--dshw-cwr\)\);height:calc\(var\(--dshw-base\) \* var\(--dshw-chr\)\)/, 'root 宽高按角色设计宽高缩放')
  assert.match(code, /\.dshwv-img\{position:absolute;left:0;top:0;width:100%;height:100%;/, 'img 铺满根盒（=角色盒）')
  assert.match(code, /\.dshwv-pop\{position:absolute;left:calc\(var\(--dshw-bx,0\) \* var\(--dshw-u\)\);top:calc\(var\(--dshw-by,0\) \* var\(--dshw-u\)\);width:calc\(1026 \* var\(--dshw-u\)\);height:calc\(700 \* var\(--dshw-u\)\)/, 'pop 按相对偏移 bx/by 挂载、尺寸=1026×700 设计画布')
  assert.match(code, /\.dshwv-menu-btn\{position:absolute;top:4px;right:var\(--dshw-menu-inset,4px\)/, '菜单按钮跟随碰撞箱右缘')
  assert.match(code, /\.dshwv-root\.dshwv-left>\.dshwv-menu-btn\{left:var\(--dshw-menu-inset,4px\);right:auto/, '翻转后菜单按钮镜像到碰撞箱左缘')
  // —— 翻转：不再镜像整个 root；改为镜像 img + pop，原 text/gif 反向补偿保留 ——
  assert.doesNotMatch(code, /\.dshwv-root\.dshwv-left\{transform:scaleX\(-1\)\}/, 'root 不再整体 scaleX(-1)')
  assert.match(code, /\.dshwv-root\.dshwv-left \.dshwv-img\{transform:scaleX\(-1\)\}/, '翻转应镜像角色图')
// v0.18：翻转时泡泡与角色的相对位置也要换方向 —— 等价旧 root 整体 scaleX(-1)：
//   Δ = 角色设计宽 − 2·bx − 1026（设计 px，× --dshw-u）；默认 610 宽角色 bx=-416 → Δ=416 → 翻后 bx'=0（左→右）
assert.match(code, /\.dshwv-root\.dshwv-left \.dshwv-pop\{transform:translateX\(calc\(\(var\(--dshw-cwr\) \* 1026 - 2 \* var\(--dshw-bx\) - 1026\) \* var\(--dshw-u\)\)\) scaleX\(-1\) scale\(var\(--dshw-bubble-scale,1\)\)\}/, '翻转：泡泡镜像 + 相对位置换方向（Δ 公式）')
assert.doesNotMatch(code, /\.dshwv-root\.dshwv-left \.dshwv-pop\{transform:scaleX\(-1\)\}/, '旧「只翻泡泡、位置不动」的规则已取代')
{
const cwr = 0.5945, bx = -416
const delta = cwr * 1026 - 2 * bx - 1026
assert.ok(Math.abs(delta - 416) < 0.05, '默认 610 宽角色 bx=-416 → 翻转位移 Δ≈416 设计 px')
assert.ok(Math.abs(bx + delta) < 0.05, '翻转后 bx\'≈0：泡泡由角色左侧（-416）换到右侧（0）')
// 公式通用性：镜像后左 = W − bx − 1026（W=角色设计宽，即 --dshw-cwr×1026）
assert.equal(300 - (-726) - 1026, 0, '300 宽角色默认 bx=-726 → 翻转后左=0（相对角色左侧）')
assert.equal(300 - 100 - 1026, -826, '任意 bx=100 → 翻转后左=-826')
const midBx = (300 - 1026) / 2
assert.equal(300 - midBx - 1026, midBx, 'bx 在角色盒水平中线 (W−1026)/2 → Δ=0（翻面位置不变）')
}
  assert.match(code, /\.dshwv-root\.dshwv-left \.dshwv-text\{transform:translate\(-50%,-50%\) scaleX\(-1\) scale\(var\(--dshw-k,1\)\) scale\(var\(--dshw-fit,1\)\)\}/, '泡泡文字反镜像补偿保留')
  assert.match(code, /\.dshwv-root\.dshwv-left \.dshwv-gif\{transform:translate\(-50%,-50%\) scaleX\(-1\)\}/, '泡泡内 gif 反镜像补偿保留')
  assert.match(code, /@keyframes dshwvBeatFlip/, '翻转时 beat 动画也要带 scaleX(-1)（避免动画期间回正）')
  assert.match(code, /\.dshwv-root\.dshwv-left\.dshwv-typing \.dshwv-img,\.dshwv-root\.dshwv-left\.dshwv-typing \.dshwv-hit\{animation-name:dshwvTypingFlip\}/, '翻转时 typing 动画也要带 scaleX(-1)')
  // —— 几何函数：0.5945 假设全部替换为角色盒 ——
  assert.match(code, /var ROLE_BOX_MAX = 610\b/, '角色设计最大 610×610')
  assert.match(code, /var roleBox = \{ w: ROLE_BOX_MAX, h: ROLE_BOX_MAX \}/, 'roleBox 默认 610×610')
  const artCenter = extractFunction('artCenterAt')
  assert.match(artCenter, /return \{ cx: left \+ w \/ 2, cy: top \+ h \/ 2 \}/, 'artCenterAt=角色盒中心')
  assert.doesNotMatch(artCenter, /0\.5945/, 'artCenterAt 不应再有 0.5945')
  const planBody = extractFunction('dshwMagnetPlan')
  assert.match(planBody, /var poff = w \/ 2/, '上沿中心点横向偏移 = w/2')
  assert.doesNotMatch(planBody, /0\.5945/, 'dshwMagnetPlan 不应再有 0.5945')
  // 注意：源码里先有一个同名 `function settle(ok)`（MOD 列表），碰撞箱的 settle() 是后一个 → 从 `function settle() {` 起切
  const settleAt = code.indexOf('function settle() {')
  assert.ok(settleAt >= 0, '应存在无参 settle()')
  const settleBody = extractFunctionBody(code.slice(settleAt), 'settle')
  assert.ok(settleBody && settleBody.includes('maxLAnchor'), '应取到碰撞箱的 settle() 函数体')
  assert.match(settleBody, /var rawCA = targetCenter - w \/ 2/, 'settle 卡片锚点 offX=w/2')
  assert.match(settleBody, /dshwSetTextScale\(dshwCanvasWidth\(w\)\)/, 'settle 传画布宽（不是根盒宽）')
  assert.doesNotMatch(settleBody, /0\.5945/, 'settle 不应再有 0.5945')
  const scaleBody = extractFunction('setScale')
  assert.match(scaleBody, /dshwSetTextScale\(dshwCanvasWidth\(r2\.width\)\)/, 'setScale 传画布宽')
  assert.match(scaleBody, /targetCA - r2\.width \/ 2/, 'setScale 卡片锚点 offX=w/2')
  assert.doesNotMatch(scaleBody, /0\.5945/, 'setScale 不应再有 0.5945')
  const anchorBody = extractFunction('applyAnchorPos')
  assert.match(anchorBody, /var rawCL = cCenter - w \/ 2/, 'applyAnchorPos 卡片锚点 w/2')
  assert.doesNotMatch(anchorBody, /0\.5945/, 'applyAnchorPos 不应再有 0.5945')
  const menuBody = extractFunction('positionMenu')
  assert.match(menuBody, /var assetTop = r\.top/, '菜单避让按角色盒顶边 r.top')
  assert.doesNotMatch(menuBody, /r\.bottom - r\.height \* 0\.5945/, '菜单避让不再用 59.45% 素材顶')
  assert.match(code, /dshwSetTextScale\(dshwCanvasWidth\(rect0\.width\)\)/, '初始化文字缩放传画布宽')
  const canW = extractFunction('dshwCanvasWidth')
  assert.match(canW, /FRAME_W \/ Math\.max\(1, roleBox\.w\)/, '画布宽 = 角色盒宽 × 1026 / 角色设计宽')
  assert.ok((src.match(/\* 0\.5945/g) || []).length === 0, '全文件不应再有「* 0.5945」的几何乘法')
  // —— 角色设计尺寸测量 ——
  assert.match(extractFunction('fitRoleBox'), /ROLE_BOX_MAX \/ Math\.max\(w, h\)/, 'fitRoleBox：等比 fit，长边=610')
  const rbo = extractFunction('roleBubbleOffset')
  assert.match(rbo, /bx: hasBx \? r\.bx : roleBox\.w - 1026/, 'v0.23：横偏移优先读 currentRole.bx，未设则默认 = 角色盒宽 − 1026')
  assert.match(rbo, /by: hasBy \? r\.by : roleBox\.h - 1026/, 'v0.23：纵偏移优先读 currentRole.by，未设则默认 = 角色盒高 − 1026（旧画布左上）')
  const layout = extractFunction('applyPetLayout')
  for (const v of ['--dshw-cwr', '--dshw-chr', '--dshw-bx', '--dshw-by']) assert.ok(layout.includes(v), 'applyPetLayout 应写 ' + v)
  const loadFn = extractFunction('onRoleImgLoad')
  assert.match(loadFn, /fitRoleBox\(nw, nh\)/, '图片 load 后按 naturalWidth/naturalHeight 测量')
  assert.match(loadFn, /applyPetLayout\(\)/, '测量后 applyPetLayout')
  assert.match(loadFn, /setupHitTest\(/, '尺寸变化后重建命中图')
  assert.match(loadFn, /settle\(\)/, '尺寸变化后按新角色盒重排')
  assert.match(code, /img\.addEventListener\('load', onRoleImgLoad\)/, 'img 注册 load 测量')
  const applyRoleBody = extractFunction('applyRole')
  assert.match(applyRoleBody, /roleBox = \{ w: ROLE_BOX_MAX, h: ROLE_BOX_MAX \}/, 'applyRole 先回到默认 610×610（等新图 load 再测）')
  assert.match(applyRoleBody, /applyPetLayout\(\)/, 'applyRole 应用布局变量')
  assert.match(applyRoleBody, /settle\(\)/, 'applyRole 按新角色盒重排')
  assert.match(applyRoleBody, /onRoleImgLoad\(\)/, 'applyRole 对已缓存图片当场测量')
  // —— 命中图 = 角色设计尺寸 hitW×hitH ——
  assert.match(code, /var hitW = 610\b/, 'hitW 默认 610')
  assert.match(code, /var hitH = 610\b/, 'hitH 默认 610')
  const setup = extractFunction('setupHitTest')
  assert.match(setup, /hitW = Math\.max\(1, Math\.round\(roleBox\.w\)\)/, '命中图宽=角色设计宽')
  assert.match(setup, /hitH = Math\.max\(1, Math\.round\(roleBox\.h\)\)/, '命中图高=角色设计高')
  assert.match(setup, /hitCanvas\.width = hitW/, '命中 canvas 宽=hitW')
  assert.match(setup, /hitCanvas\.height = hitH/, '命中 canvas 高=hitH')
  assert.match(setup, /ctx\.drawImage\(probe, 0, 0, hitW, hitH\)/, '命中图铺满角色设计尺寸')
  const clip = extractFunction('buildHitClipPath')
  assert.match(clip, /var hw = Math\.max\(1, Math\.round\(hitW\)\), hh = Math\.max\(1, Math\.round\(hitH\)\)/, 'clip 路径按 hitW×hitH')
  assert.match(extractFunction('applyHitClip'), /setAttribute\('viewBox', '0 0 ' \+ hitW \+ ' ' \+ hitH\)/, 'SVG 使用角色原始设计坐标')
  assert.doesNotMatch(clip, /\/ 610 \* 100/, 'clip 不应写死 610')
  const hitFn = extractFunction('isWhaleHit')
  assert.match(hitFn, /var hw = Math\.max\(1, hitW\), hh = Math\.max\(1, hitH\)/, 'isWhaleHit 取 hitW/hitH')
  assert.match(hitFn, /var lx = \(e\.clientX - r\.left\) \* hw \/ r\.width/, '命中映射 x → hitW')
  assert.match(hitFn, /var ly = \(e\.clientY - r\.top\) \* hh \/ r\.height/, '命中映射 y → hitH')
  assert.match(hitFn, /if \(state\.flip\) lx = hw - 1 - Math\.floor\(lx\)/, '翻转命中按像素下标镜像')
  assert.match(setup, /applyHitClip\(''\)/, '切换角色后清理旧命中路径')
  assert.match(extractFunction('onRoleImgLoad'), /setupHitTest\(img\.src \|\| currentRole\.url \|\| IMG_URL, true\)/, 'v0.17b：换角色重建命中图期间保持矩形回退')
  assert.doesNotMatch(hitFn, /610/, 'isWhaleHit 不应写死 610')
  // 根节点 img 就是角色盒 → whaleRectHit（img 矩形）不变
  assert.match(extractFunction('whaleRectHit'), /img\.getBoundingClientRect\(\)/, '退回矩形命中仍取 img 矩形（=角色盒）')
  // getState 暴露角色盒/命中图尺寸（验收可读）
  assert.match(code, /box: \{ w: roleBox\.w, h: roleBox\.h \}, hit: \{ w: hitW, h: hitH, ready: !!hitReady, failed: !!hitFailed \}/, 'getState 应暴露 box/hit')
})

test('pet-box: 角色设计尺寸 fit 610×610 与非方角色盒（roleBox / 默认偏移 / 画布宽换算）', () => {
  const ctx = { console, Math, ROLE_BOX_MAX: 610 }
  vm.createContext(ctx)
  vm.runInContext(['fitRoleBox', 'roleBubbleOffset'].map(extractFunction).join('\n'), ctx)
  // 长边=610；非方图如 1220×800 → 610×400；600×1220 → 300×610
  assert.deepEqual(plain(ctx.fitRoleBox(1220, 800)), { w: 610, h: 400 }, '1220×800 → 610×400（长边 610）')
  assert.deepEqual(plain(ctx.fitRoleBox(600, 1220)), { w: 300, h: 610 }, '600×1220 → 300×610（长边 610）')
  assert.deepEqual(plain(ctx.fitRoleBox(1026, 1026)), { w: 610, h: 610 }, '方图 → 610×610（与 v0.16 默认角色一致）')
  assert.deepEqual(plain(ctx.fitRoleBox(1200, 800)), { w: 610, h: 407 }, '1200×800 → 610×407（四舍五入）')
  assert.deepEqual(plain(ctx.fitRoleBox(0, 0)), { w: 610, h: 610 }, '尺寸未知 → 默认 610×610')
  assert.deepEqual(plain(ctx.fitRoleBox(undefined, undefined)), { w: 610, h: 610 }, 'undefined → 默认 610×610')
  // 默认相对偏移：旧画布左上 = 角色盒左上 + (roleBox − 1026)；泡泡视觉位置与 v0.16 一致
  ctx.roleBox = { w: 610, h: 610 }
  assert.deepEqual(plain(ctx.roleBubbleOffset()), { bx: -416, by: -416 }, '610×610 → bx/by=-416（旧画布左上）')
  ctx.roleBox = { w: 610, h: 400 }
  assert.deepEqual(plain(ctx.roleBubbleOffset()), { bx: -416, by: -626 }, '610×400 → bx=-416, by=-626')
  ctx.roleBox = { w: 300, h: 610 }
  assert.deepEqual(plain(ctx.roleBubbleOffset()), { bx: -726, by: -416 }, '300×610 → bx=-726, by=-416')
  // applyPetLayout：把角色宽高比与相对偏移写到 root 的 CSS 变量
  const props = {}
  ctx.root = { style: { setProperty: (k, v) => { props[k] = v } } }
  vm.runInContext(extractFunction('applyPetLayout'), ctx)
  ctx.roleBox = { w: 610, h: 400 }
  ctx.applyPetLayout()
  assert.equal(Number(props['--dshw-cwr']), 610 / 1026, '--dshw-cwr = roleW/1026')
  assert.equal(Number(props['--dshw-chr']), 400 / 1026, '--dshw-chr = roleH/1026')
  assert.equal(String(props['--dshw-bx']), '-416', '--dshw-bx 默认偏移')
  assert.equal(String(props['--dshw-by']), '-626', '--dshw-by 默认偏移')
  ctx.roleBox = { w: 300, h: 610 }
  ctx.applyPetLayout()
  assert.equal(Number(props['--dshw-cwr']), 300 / 1026, '300 宽 → cwr=300/1026')
  assert.equal(Number(props['--dshw-chr']), 610 / 1026, '610 高 → chr=610/1026')
  assert.equal(String(props['--dshw-bx']), '-726')
  assert.equal(String(props['--dshw-by']), '-416')
  // 画布宽换算 + 文字缩放：--dshw-k 仍等于「画布宽 / 1026」；不再把 root 宽当画布宽
  const wProps = {}
  ctx.FRAME_W = 1026
  ctx.root = { offsetWidth: 305, getBoundingClientRect: () => ({ width: 305 }), style: { setProperty: (k, v) => { wProps[k] = v } } }
  vm.runInContext(['dshwCanvasWidth', 'dshwSetTextScale'].map(extractFunction).join('\n'), ctx)
  ctx.roleBox = { w: 610, h: 610 }
  assert.ok(Math.abs(ctx.dshwCanvasWidth(305) - 305 * 1026 / 610) < 1e-9, '610 宽角色盒：305 根盒宽 → 画布宽 513')
  ctx.dshwSetTextScale(ctx.dshwCanvasWidth(305))
  assert.ok(Math.abs(Number(wProps['--dshw-k']) - 0.5) < 1e-9, '610 宽角色盒：--dshw-k = 根盒宽 / 610 = 0.5（与旧版 0.5945 对齐）')
  assert.ok(Math.abs(Number(wProps['--dshw-inv']) - 2) < 1e-9, '--dshw-inv 与 --dshw-k 互逆')
  ctx.roleBox = { w: 300, h: 610 }
  ctx.dshwSetTextScale(ctx.dshwCanvasWidth(305))
  assert.ok(Math.abs(Number(wProps['--dshw-k']) - 305 / 300) < 1e-9, '300 宽角色盒：画布宽 = 305×1026/300 → --dshw-k = 305/300')
})

test('pet-box: 非方角色盒（610×400 / 300×610）的吸附中心/偏置/点优先/贴边均按角色盒', () => {
  // —— artCenterAt = 角色盒中心；翻转不改变中心 ——
  let env = makePlanEnv()
  assert.deepEqual(plain(env.artCenterAt(100, 200, 610, 400, false)), { cx: 405, cy: 400 }, '610×400 盒中心 (405,400)')
  assert.deepEqual(plain(env.artCenterAt(100, 200, 610, 400, true)), { cx: 405, cy: 400 }, '翻转时图像中心仍是盒中心')
  assert.deepEqual(plain(env.artCenterAt(10, 20, 300, 610, false)), { cx: 160, cy: 325 }, '300×610 盒中心 (160,325)')

  // 610×400：上沿中心点（盒中心 860、盒底 700）→ left=860-305=555, top=700-400=300
  let p = plain(env.dshwMagnetPlan({ left: 555, top: 300, w: 610, h: 400 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'point', '610×400 角色盒中心对齐卡片中心 → 上沿中心点')
  assert.equal(p.left, 555, 'point 横向 = 卡片中心 - 盒宽/2（-305）')
  assert.equal(p.top, 300, 'point 纵向 = 卡片上沿 - 盒高（-400）')
  assert.ok(p.cardH && p.cardH.mode === 'ratio' && Math.abs(p.cardH.value - 0.5) < 0.02, '卡片横向锚点 ratio≈0.5')

  // 610×400：中心不在卡片中心 → 吸卡片上沿：盒底 700（d=0，-6 bias）；盒高 400 → top=300
  p = plain(env.dshwMagnetPlan({ left: 200, top: 300, w: 610, h: 400 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'cardTop', '偏离中心时吸卡片上沿')
  assert.equal(p.top, 300, '卡片上沿吸附 top = 700 - 角色盒高 400')
  assert.equal(p.left, 200, '卡片上下沿吸附不改横向')

  // 610×400：视口下边界 → top = 900 - 400 = 500（不是 900-120）
  p = plain(env.dshwMagnetPlan({ left: 100, top: 490, w: 610, h: 400 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'viewport-bottom', '盒底 890 靠近视口底 900 → 吸下边界')
  assert.equal(p.top, 500, '视口下边界按角色盒高 400 → top=500')

  // 300×610 竖角色：点吸附（盒中心 860、盒底 700）→ left=860-150=710, top=700-610=90
  p = plain(env.dshwMagnetPlan({ left: 710, top: 90, w: 300, h: 610 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'point', '300×610 竖角色盒中心对齐卡片中心 → 上沿中心点')
  assert.equal(p.left, 710, 'point 横向 = 860 - 150')
  assert.equal(p.top, 90, 'point 纵向 = 700 - 610')

  // 300×610：卡片下沿 → top = 820 - 610 = 210（不是 820-120）；横向须在卡片线段附近（盒中心 460 落在 300..1420）
  p = plain(env.dshwMagnetPlan({ left: 310, top: 210, w: 300, h: 610 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'cardBottom', '盒底 820 贴卡片下沿 → cardBottom')
  assert.equal(p.top, 210, '卡片下沿吸附 top = 820 - 610')
  assert.equal(p.left, 310)

  // 300×610：视口下边界 → top = 900 - 610 = 290
  p = plain(env.dshwMagnetPlan({ left: 100, top: 280, w: 300, h: 610 }, { w: 1440, h: 900 }))
  assert.equal(p.kind, 'viewport-bottom', '300×610 盒底 890 → 吸视口底')
  assert.equal(p.top, 290, '视口下边界按角色盒高 610 → top=290')

  // 翻转线判定：中心 = 盒中心；宽角色盒跨过中线时按中心所在侧翻（与旧 0.5945 视觉中心一致）
  assert.equal(env.dshwFlipByCenter(env.artCenterAt(300, 200, 610, 400, false).cx, CHAT_1140, false), true, '610 宽盒 left=300 → 中心 605 < 720-57 → 翻')
  assert.equal(env.dshwFlipByCenter(env.artCenterAt(600, 200, 610, 400, false).cx, CHAT_1140, false), false, 'left=600 → 中心 905 → 不翻')
})

test('pet-box: 非方角色按原设计尺寸映射、翻转，SVG 保留透明间隔并合并同宽区段', () => {
  const W = 610, H = 400
  const data = new Uint8ClampedArray(W * H * 4)
  const solid = (x, y) => (x >= 100 && x < 300 && y >= 100 && y < 200) || (x >= 100 && x < 200 && y >= 350) || (x >= 510 && x < W && y >= 100 && y < 200)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (solid(x, y)) data[(y * W + x) * 4 + 3] = 255
  const ctx = {
    console,
    state: { flip: false },
    hitReady: true,
    hitFailed: false,
    hitW: W,
    hitH: H,
    Date,
    img: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 610, bottom: 400, width: 610, height: 400 }) },
    whaleRectHit: (e) => e.clientX >= 0 && e.clientX <= 610 && e.clientY >= 0 && e.clientY <= 400,
  }
  ctx.hitPixels = null
  ctx.hitCanvas = {
    width: W,
    height: H,
    getContext: () => ({
      getImageData: (x, y, ww, hh) => {
        if (ww === 1 && hh === 1) return { data: data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4) }
        return { data, width: W, height: H }
      },
    }),
  }
  vm.createContext(ctx)
  vm.runInContext([extractFunction('isWhaleHit'), extractFunction('buildHitClipPath')].join('\n'), ctx)
  // 610×400：命中图高只有 400；y=380 在命中图内（若仍按 610 映射会算到 579 → 越界/透明）
  assert.equal(ctx.isWhaleHit({ clientX: 150, clientY: 150 }), true, '不透明区域命中')
  assert.equal(ctx.isWhaleHit({ clientX: 50, clientY: 150 }), false, '透明区域不命中')
  assert.equal(ctx.isWhaleHit({ clientX: 150, clientY: 380 }), true, '底部 y=380 按 hitH=400 映射命中（非 610 映射）')
  assert.equal(ctx.isWhaleHit({ clientX: 150, clientY: 450 }), false, '超出 400 高的角色盒不命中')
  // 右侧不透明区翻转后落到左侧
  assert.equal(ctx.isWhaleHit({ clientX: 560, clientY: 150 }), true, '未翻：右侧不透明区命中')
  ctx.state.flip = true
  assert.equal(ctx.isWhaleHit({clientX:0,clientY:150}),true)
  assert.equal(ctx.isWhaleHit({clientX:99,clientY:150}),true)
  assert.equal(ctx.isWhaleHit({clientX:100,clientY:150}),false)
  assert.equal(ctx.isWhaleHit({ clientX: 50, clientY: 150 }), true, '翻转后：左侧对应原右侧不透明区 → 命中')
  assert.equal(ctx.isWhaleHit({ clientX: 560, clientY: 150 }), false, '翻转后：右侧对应原左侧透明区 → 不命中')
  ctx.state.flip = false
  // 两段分离的顶部与底部区域应保留独立轮廓，y=200..349 完全穿透。
  const clip = ctx.buildHitClipPath()
  assert.equal(ctx.hitPixels, data)
  ctx.hitCanvas.getContext = () => { throw Error('unexpected readback') }
  assert.equal(ctx.isWhaleHit({clientX:150,clientY:150}),true)
  assert.equal(ctx.isWhaleHit({clientX:50,clientY:150}),false)
  ctx.state.flip = true
  assert.equal(ctx.isWhaleHit({clientX:50,clientY:150}),true)
  assert.equal(clip, 'M100 100H300V200H100ZM510 100H610V200H510ZM100 350H200V400H100Z')
  ctx.state.flip = false
  ctx.hitCanvas.getContext = () => ({getImageData: () => ({ data })})
  data[(101 * W + 101) * 4 + 3] = 10
  data[(101 * W + 102) * 4 + 3] = 11
  assert.ok(ctx.buildHitClipPath().includes('M100 101H101V102H100ZM102 101H300V102H102Z'), '内部单像素孔洞和透明度边界')
  assert.equal(ctx.isWhaleHit({clientX:101,clientY:101}),false)
  assert.equal(ctx.isWhaleHit({clientX:102,clientY:101}),true)
})

test('pet-box: 任意比例裁剪 —— 原图比例/预设比例长边 260 显示、长边 610 输出（610×400、343×610 等）', () => {
  const ctx = makeCropEnv()
  assert.equal(ctx.CROP_OUT, 610, '裁剪输出长边 610')
  assert.equal(ctx.CROP_BOX, 260, '裁剪框显示长边 260')
assert.deepEqual(plain(ctx.CROP_RATIOS.map((r) => r.key)), ['free', 'source', '1:1', '4:3', '3:4', '3:2', '2:3'], 'v0.19 比例预设：自由 + 原始 + 1:1/4:3/3:4/3:2/2:3（去掉 16:9/9:16 —— 桌宠用不到那么长的）')
assert.deepEqual(plain(ctx.CROP_RATIOS.filter((r) => r.key === 'free' || r.key === 'source').map((r) => r.label)), ['自由', '原始'], '「自由」「原始」按钮文案')
assert.equal(ctx.cropRatioKey, 'source', '常量块里的模块初值仍为 source（实际开窗由 openCropModal 设定）')
// v0.21（用户要求）：导入图片后默认为「自由」比例；泡泡图库目标保持 1:1
assert.match(code, /cropRatioKey = \(cropTarget === 'bubble-img'\) \? '1:1' : \(cropTarget === 'expr' \? 'role' : 'free'\)/, 'v0.23：角色/组合角色裁剪默认「自由」；泡泡图目标保持 1:1；状态表情固定「角色比例」')
assert.match(code, /cropCard\.appendChild\(cropRatioWrap\)/, '裁剪弹窗应挂出比例选择行')
// v0.18：比例选择由下拉改为按钮工具条（自由/原始/预设，带小图标）
assert.match(code, /cropRatioWrap\.className = 'dshwv-cropratios'/, '比例工具条容器 .dshwv-cropratios')
assert.match(code, /rb\.setAttribute\('data-crop-ratio', def\.key\)/, '每个比例按钮带 data-crop-ratio')
assert.match(code, /setCropRatio\(def\.key\)/, '点比例按钮 → setCropRatio')
assert.match(extractFunction('setCropRatio'), /applyCropFrame\(true\)/, 'setCropRatio 重算裁剪框/输出')
assert.match(code, /\.dshwv-cropratio\{/, '比例按钮样式')
assert.match(code, /\.dshwv-cropratio-on\{/, '选中比例高亮样式')
  // 原图比例：1220×800 → 显示 260×170、输出 610×400；600×1220 → 显示 128×260、输出 300×610
  ctx.cropState = { img: { naturalWidth: 1220, naturalHeight: 800 } }
  ctx.cropRatioKey = 'source'
  assert.deepEqual(plain(ctx.cropFrameDims()), { w: 260, h: 170, outW: 610, outH: 400 }, '原图比例 1220×800 → 260×170 / 610×400')
  ctx.cropState = { img: { naturalWidth: 600, naturalHeight: 1220 } }
  assert.deepEqual(plain(ctx.cropFrameDims()), { w: 128, h: 260, outW: 300, outH: 610 }, '原图比例 600×1220 → 128×260 / 300×610')
  ctx.cropState = { img: { naturalWidth: 1200, naturalHeight: 800 } }
  assert.deepEqual(plain(ctx.cropFrameDims()), { w: 260, h: 173, outW: 610, outH: 407 }, '原图比例 1200×800 → 260×173 / 610×407')
  // 预设比例
const expected = {
'1:1': [260, 260, 610, 610],
'4:3': [260, 195, 610, 458],
'3:4': [195, 260, 458, 610],
'3:2': [260, 173, 610, 407],
'2:3': [173, 260, 407, 610],
}
  for (const key of Object.keys(expected)) {
    ctx.cropRatioKey = key
    const f = plain(ctx.cropFrameDims())
    assert.deepEqual([f.w, f.h, f.outW, f.outH], expected[key], `${key} → 显示 ${expected[key].slice(0, 2).join('×')} / 输出 ${expected[key].slice(2).join('×')}`)
    assert.equal(Math.max(f.w, f.h), 260, `${key}：裁剪框长边=260`)
    assert.equal(Math.max(f.outW, f.outH), 610, `${key}：输出长边=610`)
  }
  // applyCropFrame：设置裁剪框/canvas 尺寸、baseScale（cover）、frame/out 字段
  let posCalls = 0
  const e2 = makeCropEnv()
  e2.cropBox = { style: {} }
  e2.cropCanvas = {}
  e2.positionCrop = () => { posCalls++; e2.cropState.ox = 0; e2.cropState.oy = 0 }
  e2.cropState = { img: { naturalWidth: 1220, naturalHeight: 800 }, zoom: 1, ox: 30, oy: 20, rotation: 0, flipH: false, flipV: false }
  e2.cropRatioKey = 'source'
  e2.applyCropFrame(true)
  assert.equal(e2.cropState.frameW, 260, 'applyCropFrame 写 frameW')
  assert.equal(e2.cropState.frameH, 170, 'applyCropFrame 写 frameH')
  assert.equal(e2.cropState.outW, 610, 'applyCropFrame 写 outW')
  assert.equal(e2.cropState.outH, 400, 'applyCropFrame 写 outH')
  assert.ok(Math.abs(e2.cropState.baseScale - Math.max(260 / 1220, 170 / 800)) < 1e-12, 'baseScale = cover（按当前比例框）')
  assert.equal(e2.cropBox.style.width, '260px', 'cropBox 宽随比例')
  assert.equal(e2.cropBox.style.height, '170px', 'cropBox 高随比例')
  assert.equal(e2.cropCanvas.width, 260, 'canvas 宽随比例')
  assert.equal(e2.cropCanvas.height, 170, 'canvas 高随比例')
  assert.equal(posCalls, 1, 'applyCropFrame 后应重绘一次')
  // 静态：drawCrop/positionCrop 按 frameW/frameH，不再写死 CROP_BOX
  const draw = extractFunction('drawCrop')
  assert.match(draw, /var fw = cropState\.frameW \|\| CROP_BOX/, 'drawCrop 用 frameW')
  assert.match(draw, /ctx\.clearRect\(0, 0, fw, fh\)/, 'drawCrop 清屏按裁剪框尺寸')
  assert.match(draw, /ctx\.translate\(fw \/ 2 \+ cropState\.ox, fh \/ 2 \+ cropState\.oy\)/, 'drawCrop 以裁剪框中心定位')
  const pos = extractFunction('positionCrop')
  assert.match(pos, /var maxOx = Math\.max\(0, \(d\.w - fw\) \/ 2\)/, 'positionCrop 按 frameW 夹紧')
  assert.match(pos, /var maxOy = Math\.max\(0, \(d\.h - fh\) \/ 2\)/, 'positionCrop 按 frameH 夹紧')
})

test('pet-box: confirmCrop 按 outW×outH 导出（610×400 / 343×610），不再固定 610×610', async () => {
  const origin = { naturalWidth: 1220, naturalHeight: 800 }
  function makeConfirmEnv(outW, outH) {
    const calls = { canvases: [], ops: [] }
const ctx = {
console,
Math,
cropRatioKey: 'source',
CROP_OUT: 610,
CROP_BOX: 260,
cropTarget: 'role',
cropNameInput: { value: '测试角色' },
      cropState: {
        img: { naturalWidth: origin.naturalWidth, naturalHeight: origin.naturalHeight },
        zoom: 1, ox: 0, oy: 0, rotation: 0, flipH: false, flipV: false,
        baseScale: 260 / 1220, frameW: 260, frameH: 170, outW, outH,
      },
      document: {
        createElement: (tag) => {
          const c = {
            tag, width: 0, height: 0,
            getContext: () => ({
              translate: (...a) => calls.ops.push(['translate', ...a]),
              rotate: (...a) => calls.ops.push(['rotate', ...a]),
              scale: (...a) => calls.ops.push(['scale', ...a]),
              drawImage: (...a) => calls.ops.push(['drawImage', ...a]),
            }),
            toDataURL: () => 'data:image/png;base64,AA==',
          }
          calls.canvases.push(c)
          return c
        },
      },
      fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [] }) }),
      ROLE_URL: 'roles.json',
      roleList: [],
      renderRolePanel: () => {},
      applyRole: () => {},
      hideCropModal: () => {},
      roleUrl: (id) => 'role-image.png?id=' + id,
    }
    vm.createContext(ctx)
    vm.runInContext([extractFunction('cropImgSize'), extractFunction('confirmCrop')].join('\n'), ctx)
    return { ctx, calls }
  }
  // 610×400 宽图：out 610×400；画布按比例绘制（kx=610/260、ky=400/170）
  let { ctx, calls } = makeConfirmEnv(610, 400)
  ctx.confirmCrop()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(calls.canvases.length, 1, '应创建一个导出 canvas')
  assert.equal(calls.canvases[0].width, 610, '宽图导出宽 610')
  assert.equal(calls.canvases[0].height, 400, '宽图导出高 400（不是 610）')
  const tr = calls.ops.find((o) => o[0] === 'translate')
  assert.ok(tr && Math.abs(tr[1] - 305) < 1e-9 && Math.abs(tr[2] - 200) < 1e-9, '导出以 outW/2, outH/2 为中心（305,200）')
  const drawOp = calls.ops.find((o) => o[0] === 'drawImage')
  assert.ok(drawOp, '应 drawImage 绘制原图')
  assert.ok(Math.abs(drawOp[4] - (1220 * (260 / 1220) * (610 / 260))) < 1e-6, '导出图像宽按 kx=outW/frameW 缩放')
  assert.ok(Math.abs(drawOp[5] - (800 * (260 / 1220) * (400 / 170))) < 1e-6, '导出图像高按 ky=outH/frameH 缩放（cover：baseScale=260/1220）')
  // 9:16 竖图：out 343×610
  ;({ ctx, calls } = makeConfirmEnv(343, 610))
  ctx.cropState.frameW = 146
  ctx.cropState.frameH = 260
  ctx.cropState.baseScale = Math.max(146 / 1220, 260 / 800)
  ctx.confirmCrop()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(calls.canvases[0].width, 343, '竖图导出宽 343')
  assert.equal(calls.canvases[0].height, 610, '竖图导出高 610')
  const tr2 = calls.ops.find((o) => o[0] === 'translate')
  assert.ok(tr2 && Math.abs(tr2[1] - 171.5) < 1e-9 && Math.abs(tr2[2] - 305) < 1e-9, '竖图以 171.5,305 为中心')
  // 静态：confirmCrop 不再写死 610×610 / 305 中心
  const conf = extractFunction('confirmCrop')
  assert.match(conf, /var outW = cropState\.outW \|\| CROP_OUT/, 'confirmCrop 读 outW')
  assert.match(conf, /var outH = cropState\.outH \|\| CROP_OUT/, 'confirmCrop 读 outH')
  assert.match(conf, /out\.width = outW/, '导出 canvas 宽 = outW')
  assert.match(conf, /out\.height = outH/, '导出 canvas 高 = outH')
// v0.18：导出平移改为 (frameW/2 + ox − rectX)·kx（预设 rectX=0 → 等价 outW/2 + ox·kx；自由比例按裁剪框原点平移）
assert.match(conf, /octx\.translate\(\(frameW \/ 2 \+ cropState\.ox - rectX\) \* kx, \(frameH \/ 2 \+ cropState\.oy - rectY\) \* ky\)/, '按（裁剪框相对）中心定位')
assert.match(conf, /var rectX = 0, rectY = 0, rectW = frameW, rectH = frameH/, '预设比例导出范围=整个裁剪框')
assert.match(conf, /if \(cropRatioKey === 'free' && cropState\.free\) \{/, '自由比例导出范围=自由裁剪框')
  assert.doesNotMatch(conf, /out\.width = 610/, '不再固定导出 610 宽')
assert.doesNotMatch(conf, /out\.height = 610/, '不再固定导出 610 高')
})

// ===== v0.18：自由比例裁剪 =====
test('pet-box: v0.18 自由比例 —— 自由裁剪框拖动/四角缩放/最小边 24；初始=图片可见范围；导出范围=自由框', () => {
// 自由框拖动/缩放（纯函数；stage 260×260）
const ctx = { console, Math }
vm.createContext(ctx)
const m = /var CROP_BOX = 260[\s\S]*?var cropRatioKey = 'source'/.exec(code)
assert.ok(m, '应能定位裁剪常量块（含 CROP_FREE_MIN）')
vm.runInContext(m[0], ctx)
vm.runInContext(['clamp', 'cropImgSize', 'cropRatioWH', 'cropFrameDims', 'cropDisplaySize', 'cropFreeImageBounds', 'cropFreeRectAfterDrag', 'cropRatioIconDims', 'applyCropFrame'].map(extractFunction).join('\n'), ctx)
assert.equal(ctx.CROP_FREE_MIN, 24, '自由裁剪框最小边 24（stage px）')
assert.match(code, /var CROP_RATIOS = \[\s*\{ key: 'free', label: '自由' \}/, 'CROP_RATIOS 第一个是「自由」')
// 拖动移动
let r = plain(ctx.cropFreeRectAfterDrag({ x: 40, y: 50, w: 120, h: 100 }, '', -100, -100))
assert.deepEqual(r, { x: 0, y: 0, w: 120, h: 100 }, '移动：超出左上被夹到 0,0')
r = plain(ctx.cropFreeRectAfterDrag({ x: 40, y: 50, w: 120, h: 100 }, '', 500, 500))
assert.deepEqual(r, { x: 140, y: 160, w: 120, h: 100 }, '移动：超出右下被夹到 260-宽/高')
// 四角缩放
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag({ x: 40, y: 50, w: 120, h: 100 }, 'se', 50, 30)), { x: 40, y: 50, w: 170, h: 130 }, 'se：右下角外扩')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag({ x: 40, y: 50, w: 120, h: 100 }, 'nw', 20, 10)), { x: 60, y: 60, w: 100, h: 90 }, 'nw：左上角内缩（对角固定）')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag({ x: 40, y: 50, w: 120, h: 100 }, 'ne', 300, 5)), { x: 40, y: 55, w: 220, h: 95 }, 'ne：宽到 stage 右边被夹；上边下移 5（高 100→95）')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag({ x: 40, y: 50, w: 120, h: 100 }, 'sw', -100, 200)), { x: 0, y: 50, w: 160, h: 210 }, 'sw：左边到 0、高到 stage 底被夹')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag({ x: 40, y: 50, w: 120, h: 100 }, 'se', -1000, -1000)), { x: 40, y: 50, w: 24, h: 24 }, 'se：缩到最小边 24')
// 图标：自由=16×16；16:9 → 16×9；3:4 → 12×16；原始按源图
assert.deepEqual(plain(ctx.cropRatioIconDims('free')), { w: 16, h: 16 })
assert.deepEqual(plain(ctx.cropRatioIconDims('4:3')), { w: 16, h: 12 })
assert.deepEqual(plain(ctx.cropRatioIconDims('3:4')), { w: 12, h: 16 })
// 进入自由比例：stage 260×260、contain（整图可见）、自由框=图片可见包围盒
ctx.cropBox = { style: {} }
ctx.cropCanvas = {}
ctx.positionCrop = () => {}
ctx.cropState = { img: { naturalWidth: 1220, naturalHeight: 800 }, zoom: 1, ox: 0, oy: 0, rotation: 0, flipH: false, flipV: false }
ctx.cropRatioKey = 'free'
ctx.applyCropFrame(true)
assert.equal(ctx.cropState.frameW, 260, '自由：stage 宽 260')
assert.equal(ctx.cropState.frameH, 260, '自由：stage 高 260')
assert.ok(Math.abs(ctx.cropState.baseScale - Math.min(260 / 1220, 260 / 800)) < 1e-12, '自由：baseScale = contain（min）')
assert.equal(ctx.cropBox.style.width, '260px'); assert.equal(ctx.cropBox.style.height, '260px')
assert.deepEqual(plain(ctx.cropState.free), { x: 0, y: 45, w: 260, h: 170 }, '1220×800 → 自由框初始=图片可见范围 {0,45,260,170}')
ctx.cropState.img = { naturalWidth: 600, naturalHeight: 1220 }
ctx.applyCropFrame(true)
assert.deepEqual(plain(ctx.cropState.free), { x: 66, y: 0, w: 128, h: 260 }, '600×1220 → 竖图自由框 {66,0,128,260}')
// 切回预设：free 清空、回到 cover
ctx.cropState.img = { naturalWidth: 1220, naturalHeight: 800 }
ctx.cropRatioKey = '4:3'
ctx.applyCropFrame(true)
assert.equal(ctx.cropState.free, null, '切回预设比例 → 自由框清空（浮层隐藏）')
assert.equal(ctx.cropState.frameW, 260); assert.equal(ctx.cropState.frameH, 195)
assert.ok(Math.abs(ctx.cropState.baseScale - Math.max(260 / 1220, 195 / 800)) < 1e-12, '预设比例仍是 cover')
// 静态：浮层 / 手柄 / 交互接入
assert.match(code, /\.dshwv-croprect\{position:absolute;[^}]*box-shadow:0 0 0 999px rgba\(15,23,42,\.42\)/, '自由裁剪框：白框 + 外部压暗')
for (const c of ['nw', 'ne', 'sw', 'se']) assert.ok(code.includes('data-crop-corner="' + c + '"'), '四角手柄 ' + c)
assert.match(code, /cropBox\.appendChild\(cropRectEl\)/, '裁剪框浮层挂进 cropBox')
assert.match(extractFunction('onCropDown'), /getAttribute\('data-crop-corner'\)/, 'onCropDown：点手柄=缩放')
assert.match(extractFunction('onCropDown'), /closest\('\.dshwv-croprect'\)/, 'onCropDown：点框内=移动')
assert.match(extractFunction('onCropMove'), /cropFreeRectAfterDrag\(cropDrag\.orig, cropDrag\.corner \|\| '', pt\.x - cropDrag\.x, pt\.y - cropDrag\.y\)/, 'onCropMove：按位移更新自由框')
assert.match(extractFunction('cropFreeSyncOverlay'), /cropRectEl\.style\.left = r\.x \+ 'px'/, '浮层同步 left/top/width/height')
assert.match(extractFunction('cropFreeSyncOverlay'), /cropFreeHintEl\.style\.display = \(on \|\| isExpr\) \? '' : 'none'/, '自由提示行随比例显示/隐藏；v0.23 状态表情裁剪（固定角色比例）也显示提示')
})

test('pet-box: v0.18 自由比例 confirmCrop —— 按自由框导出（比例 fit 长边 610；平移/缩放按框原点）', async () => {
const calls = { canvases: [], ops: [] }
const ctx = {
console,
Math,
cropRatioKey: 'free',
CROP_OUT: 610,
CROP_BOX: 260,
cropTarget: 'role',
cropNameInput: { value: '自由裁剪' },
cropState: {
img: { naturalWidth: 1220, naturalHeight: 800 },
zoom: 1, ox: 0, oy: 0, rotation: 0, flipH: false, flipV: false,
baseScale: 260 / 1220, frameW: 260, frameH: 260, outW: 610, outH: 610,
free: { x: 40, y: 60, w: 160, h: 120 }, // 4:3 → 610×458
},
document: {
createElement: (tag) => {
const c = {
tag, width: 0, height: 0,
getContext: () => ({
translate: (...a) => calls.ops.push(['translate', ...a]),
rotate: (...a) => calls.ops.push(['rotate', ...a]),
scale: (...a) => calls.ops.push(['scale', ...a]),
drawImage: (...a) => calls.ops.push(['drawImage', ...a]),
}),
toDataURL: () => 'data:image/png;base64,AA==',
}
calls.canvases.push(c)
return c
},
},
fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, roles: [] }) }),
ROLE_URL: 'roles.json',
roleList: [],
renderRolePanel: () => {},
applyRole: () => {},
hideCropModal: () => {},
roleUrl: (id) => 'role-image.png?id=' + id,
}
vm.createContext(ctx)
vm.runInContext([extractFunction('cropImgSize'), extractFunction('confirmCrop')].join('\n'), ctx)
ctx.confirmCrop()
await new Promise((r) => setTimeout(r, 0))
assert.equal(calls.canvases.length, 1, '应创建导出 canvas')
assert.equal(calls.canvases[0].width, 610, '自由框 160×120（4:3）→ 导出宽 610')
assert.equal(calls.canvases[0].height, 458, '自由框 4:3 → 导出高 458（round(120×610/160)）')
const tr = calls.ops.find((o) => o[0] === 'translate')
const kx = 610 / 160
const ky = 458 / 120
assert.ok(tr && Math.abs(tr[1] - ((260 / 2 + 0 - 40) * kx)) < 1e-6, 'translateX = (130 − 40)·kx = 90·kx')
assert.ok(tr && Math.abs(tr[2] - ((260 / 2 + 0 - 60) * ky)) < 1e-6, 'translateY = (130 − 60)·ky = 70·ky')
const drawOp = calls.ops.find((o) => o[0] === 'drawImage')
assert.ok(drawOp && Math.abs(drawOp[2] - (-(1220 * (260 / 1220) * kx) / 2)) < 1e-6, 'drawImage 以原点居中（x=-w/2）')
assert.ok(drawOp && Math.abs(drawOp[3] - (-(800 * (260 / 1220) * ky) / 2)) < 1e-6, 'drawImage 以原点居中（y=-h/2）')
assert.ok(drawOp && Math.abs(drawOp[4] - (1220 * (260 / 1220) * kx)) < 1e-6, 'drawImage 宽 = 原图宽×baseScale×kx')
assert.ok(drawOp && Math.abs(drawOp[5] - (800 * (260 / 1220) * ky)) < 1e-6, 'drawImage 高 = 原图高×baseScale×ky')
// 静态：自由导出分支公式
const conf = extractFunction('confirmCrop')
assert.match(conf, /var fk = CROP_OUT \/ Math\.max\(rectW, rectH\)/, '自由：输出按框长边 fit 610')
assert.match(conf, /outW = Math\.max\(1, Math\.round\(rectW \* fk\)\)/, '自由：outW = round(rectW×fk)')
assert.match(conf, /var kx = outW \/ rectW/, 'kx 按自由框宽')
assert.match(conf, /var ky = outH \/ rectH/, 'ky 按自由框高')
})

test('pet-box: v0.18b 自由裁剪交互健壮性 —— 指针捕获/手柄在框内/选自由复位旋转翻转/导出 rect 保护/aria-pressed', () => {
// 手柄全部落在裁剪框内（cropBox overflow:hidden 不会裁掉角上手柄）
// v0.22：四角改为白色 L 形角标（12×12、3px 粗，只画相邻两边；落框内、不被 overflow:hidden 裁掉）
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="nw"\]\{left:0;top:0;width:14px;height:14px;border-top:3px solid #fff;border-left:3px solid #fff;cursor:nwse-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)\}/, 'nw 白色 L 形角标')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="ne"\]\{right:0;top:0;width:14px;height:14px;border-top:3px solid #fff;border-right:3px solid #fff;cursor:nesw-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)\}/, 'ne 白色 L 形角标')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="sw"\]\{left:0;bottom:0;width:14px;height:14px;border-bottom:3px solid #fff;border-left:3px solid #fff;cursor:nesw-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)\}/, 'sw 白色 L 形角标')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="se"\]\{right:0;bottom:0;width:14px;height:14px;border-bottom:3px solid #fff;border-right:3px solid #fff;cursor:nwse-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)\}/, 'se 白色 L 形角标')
assert.doesNotMatch(code, /\.dshwv-crophandle\[data-crop-corner="nw"\]\{left:-8px/, '旧「骑在角上」的手柄已改（避免被 overflow:hidden 裁掉）')
assert.equal(code.includes('border-radius:50%;background:#fff;border:2px solid #203170'), false, 'v0.22：旧圆点把手已删')
// 指针捕获：拖出 stage 不被 pointerleave 掐断；记录 pointerId 防多指串扰
const down = extractFunction('onCropDown')
assert.match(down, /if \(pidDown != null && cropBox\.setPointerCapture\) cropBox\.setPointerCapture\(pidDown\)/, 'onCropDown：setPointerCapture')
assert.match(down, /cropDrag\.pointerId = pidDown/, 'onCropDown：记录 pointerId')
assert.match(extractFunction('onCropUp'), /cropBox\.releasePointerCapture\(e\.pointerId\)/, 'onCropUp：releasePointerCapture')
assert.match(extractFunction('onCropMove'), /cropDrag\.pointerId != null && e && e\.pointerId != null && e\.pointerId !== cropDrag\.pointerId\) return/, 'onCropMove：忽略其它指针')
// 每次选「自由」都复位 zoom/旋转/翻转（初始框=整张图可见范围）
const setR = extractFunction('setCropRatio')
assert.match(setR, /if \(key === 'free'\) \{/, 'setCropRatio：选自由即复位（不再只在首次进入时复位）')
assert.match(setR, /cropState\.rotation = 0/, '选自由：旋转归零')
assert.match(setR, /cropState\.flipH = false/, '选自由：水平翻转复位')
assert.match(setR, /cropState\.flipV = false/, '选自由：垂直翻转复位')
assert.match(setR, /cropFlipHBtn\.classList\.remove\('dshwv-cropflip-on'\)/, '选自由：翻转按钮高亮同步清除')
// 导出 rect 健壮性：NaN/Infinity 回退整框；rect 夹进 stage
const conf = extractFunction('confirmCrop')
assert.match(conf, /if \(!isFinite\(frx\) \|\| !isFinite\(fry\) \|\| !isFinite\(frw\) \|\| !isFinite\(frh\)\) \{ frx = 0; fry = 0; frw = frameW; frh = frameH \}/, '自由 rect 非数 → 回退整框')
assert.match(conf, /rectX = Math\.min\(Math\.max\(frx, 0\), Math\.max\(0, frameW - 1\)\)/, 'rectX 夹进 stage')
assert.match(conf, /rectW = Math\.min\(Math\.max\(frw, 1\), frameW - rectX\)/, 'rectW 夹进 stage')
// 可访问性：比例按钮 aria-pressed
assert.match(extractFunction('syncCropRatioButtons'), /b\.setAttribute\('aria-pressed', \(!locked && k === cropRatioKey\) \? 'true' : 'false'\)/, '比例按钮带 aria-pressed（v0.23：bubble-img/expr 锁定比例，不再高亮/可点）')
})

// ===== v0.19：比例工具条收起 + 名称行（撤销/重做/比例按钮）+ 切换比例过渡 =====
test('pet-box: v0.19 名称行（撤销↶/重做↷/名称/比例图标按钮）+ 比例工具条默认收起 + 切换比例过渡（CSS width/height 过渡）', () => {
// 比例预设去掉 16:9 / 9:16
assert.equal(code.includes("key: '16:9'"), false, 'CROP_RATIOS 不再含 16:9')
assert.equal(code.includes("key: '9:16'"), false, 'CROP_RATIOS 不再含 9:16')
// 名称行：撤销/重做在名称框左、比例按钮在右（DOM 追加顺序）
assert.match(code, /\.dshwv-cropnamerow\{display:flex;align-items:center;gap:6px;margin:0 0 10px\}/, '名称行 flex 布局')
assert.match(code, /cropNameRow\.appendChild\(cropUndoBtn\)\s*cropNameRow\.appendChild\(cropRedoBtn\)\s*cropNameRow\.appendChild\(cropNameInput\)\s*cropNameRow\.appendChild\(cropRatioToggleBtn\)/, '名称行顺序：[撤销][重做][名称输入框][比例按钮]')
assert.match(code, /cropUndoBtn\.textContent = '↶'/, '撤销按钮 ↶')
assert.match(code, /cropRedoBtn\.textContent = '↷'/, '重做按钮 ↷')
assert.match(code, /cropUndoBtn\.title = '撤销（上一步裁剪调整）'/, '撤销 title')
assert.match(code, /cropRedoBtn\.title = '重做（恢复刚撤销的裁剪调整）'/, '重做 title')
assert.match(code, /cropRatioToggleBtn\.className = 'dshwv-cropname-ratio'/, '比例按钮（图标）类名')
assert.match(code, /cropRatioIco\.className = 'dshwv-cropico'/, '裁剪图标 span')
assert.match(code, /\.dshwv-cropname-ratio\{[^}]*width:28px;height:28px/, '比例按钮 28×28')
// v0.21：图标改用用户提供的 selection.svg（viewBox 256；单 path、fill=currentColor —— 「选中框 + 八个把手」）
assert.match(code, /var cropIcoSvg = document\.createElementNS\(cropSvgNS, 'svg'\)/, '用 createElementNS 生成 svg 图标')
assert.match(code, /cropIcoSvg\.setAttribute\('viewBox', '0 0 256 256'\)/, 'SVG viewBox 256×256')
assert.match(code, /cropIcoSvg\.setAttribute\('fill', 'currentColor'\)/, 'SVG fill=currentColor（颜色由按钮 color 控）')
assert.match(code, /cropIcoPath\.setAttribute\('d', 'M34\.34 69\.66A8 8 0 0 0 48 64V48H64/, 'SVG path 与 selection.svg 一致')
assert.ok(code.includes('98.34 210.34Z'), 'SVG path 结尾与 selection.svg 一致')
assert.equal(code.includes('cropIcoRect'), false, '旧的 1.svg rect 图标已删')
assert.equal(code.includes("cropIcoPath.setAttribute('stroke'"), false, '旧 1.svg 描边写法已删')
assert.equal(code.includes('.dshwv-cropico:before'), false, '旧 CSS 伪元素图标已删')
assert.match(code, /cropRatioToggleBtn\.addEventListener\('click', function \(e\) \{[\s\S]{0,160}setCropRatioOpen\(!cropRatioOpen\)/, '点比例按钮切换展开/收起')
assert.match(code, /cropUndoBtn\.addEventListener\('click', function \(e\) \{[\s\S]{0,120}cropHistUndo\(\)/, '撤销按钮 → cropHistUndo')
assert.match(code, /cropRedoBtn\.addEventListener\('click', function \(e\) \{[\s\S]{0,120}cropHistRedo\(\)/, '重做按钮 → cropHistRedo')
// 工具条默认收起（v0.20：CSS max-height/opacity 过渡 + .dshwv-cropratios-open 类；不再 display:none）
assert.match(code, /\.dshwv-cropratios\{[^}]*max-height:0;opacity:0;overflow:hidden;margin:0;pointer-events:none;transition:max-height \.24s ease,opacity \.2s ease,margin \.24s ease\}/, '比例条默认收起且带过渡')
assert.match(code, /\.dshwv-cropratios-open\{max-height:120px;opacity:1;margin:0 0 10px;pointer-events:auto\}/, '展开态类')
assert.match(extractFunction('setCropRatioOpen'), /cropRatioWrap\.classList\.add\('dshwv-cropratios-open'\)/, 'setCropRatioOpen：展开加类')
assert.match(extractFunction('setCropRatioOpen'), /cropRatioWrap\.classList\.remove\('dshwv-cropratios-open'\)/, 'setCropRatioOpen：收起去类')
assert.match(extractFunction('setCropRatioOpen'), /cropRatioToggleBtn\.setAttribute\('aria-expanded', cropRatioOpen \? 'true' : 'false'\)/, '比例按钮 aria-expanded')
assert.match(extractFunction('openCropModal'), /setCropRatioOpen\(false\)/, '每次打开弹窗重置为收起')
// v0.20（用户要求）：改完比例不再自动收起
assert.doesNotMatch(extractFunction('setCropRatio'), /setCropRatioOpen\(false\)/, '改比例不再自动收起')
assert.match(extractFunction('setCropRatio'), /setCropRatioOpen\(cropRatioOpen\)/, '改比例后保持当前展开/收起状态（刷新按钮 title）')
// 比例工具条现在挂到名称行之后（DOM 顺序：title → box → hint → nameRow → ratioWrap → zoom → angle → btns）
assert.match(code, /cropCard\.appendChild\(cropNameRow\)[\s\S]{0,160}cropCard\.appendChild\(cropRatioWrap\)/, '工具条在名称行之后')
assert.ok(code.indexOf('cropCard.appendChild(cropNameRow)') < code.indexOf('cropCard.appendChild(cropRatioWrap)'), '名称行在比例条前')
assert.ok(code.indexOf('cropCard.appendChild(cropStage)') < code.indexOf('cropCard.appendChild(cropNameRow)'), '裁剪框（固定 1:1 舞台）在名称行前')
// 切换比例过渡（v0.21）：只有裁剪框做宽高过渡；画布不参与过渡（图片不被拉伸）、flex 居中且不被压缩
assert.match(code, /\.dshwv-cropbox\{[^}]*display:flex;align-items:center;justify-content:center;transition:width \.24s ease,height \.24s ease/, 'cropbox 宽高过渡 + 居中画布')
assert.match(code, /\.dshwv-cropbox canvas\{display:block;flex:0 0 auto;position:relative;z-index:1\}/, 'canvas 无过渡 + flex:0 0 auto（不被压缩/拉伸）；v0.23 z-index:1 盖在角色背景图之上')
assert.doesNotMatch(code, /\.dshwv-cropbox canvas\{[^}]*transition/, 'canvas 不再有宽高过渡（否则图片被拉伸）')
const app = extractFunction('applyCropFrame')
assert.match(app, /cropCanvas\.style\.width = fw \+ 'px'; cropCanvas\.style\.height = fh \+ 'px'/, '自由分支写 canvas style 尺寸')
assert.match(app, /cropCanvas\.style\.width = f\.w \+ 'px'; cropCanvas\.style\.height = f\.h \+ 'px'/, '预设分支写 canvas style 尺寸')
assert.match(app, /if \(resetOffsets \|\| !cropState\.free\) cropState\.free = cropFreeImageBounds\(\)/, 'resetOffsets=false 且已有 free 时保留快照里的自由框（撤销回放）')
// 历史接入点：resetCrop / flipCrop / onCropUp / onCropWheel / 缩放旋转输入
assert.match(extractFunction('resetCrop'), /cropHistPush\(\)/, 'resetCrop 记快照')
assert.match(extractFunction('flipCrop'), /positionCrop\(\)\s*cropHistPush\(\)/, '翻转完成记快照')
assert.match(extractFunction('onCropUp'), /cropHistPush\(\)/, '拖动结束记快照')
assert.match(extractFunction('onCropWheel'), /cropHistPushSoon\(\)/, '滚轮缩放（去抖）记快照')
assert.match(code, /cropZoom\.addEventListener\('change', function \(\) \{ cropHistFlush\(\) \}\)/, '缩放滑块 change → flush')
assert.match(code, /cropAngle\.addEventListener\('change', function \(\) \{ cropHistFlush\(\) \}\)/, '旋转滑块 change → flush')
assert.match(extractFunction('hideCropModal'), /cropHist = \[\]\s*cropHistIdx = -1/, '关窗清历史')
assert.match(extractFunction('openCropModal'), /cropHistReset\(\)/, '开窗重建历史（初始快照）')
})

test('pet-box: v0.19 撤销/重做快照栈 —— 推入/去重/撤销/重做/截断重做分支/自由框回放', () => {
const ctx = { console, Math }
vm.createContext(ctx)
const m = /var CROP_BOX = 260[\s\S]*?var cropRatioKey = 'source'/.exec(code)
assert.ok(m, '裁剪常量块')
vm.runInContext(m[0], ctx)
const mh = /var CROP_HIST_MAX = 50[\s\S]*?var cropHistTimer = 0/.exec(code)
assert.ok(mh, '撤销/重做历史变量块')
vm.runInContext(mh, ctx)
vm.runInContext(['clamp', 'cropImgSize', 'cropRatioWH', 'cropFrameDims', 'cropDisplaySize', 'cropFreeImageBounds', 'cropFreeRectAfterDrag', 'applyCropFrame', 'cropSnapNow', 'cropSnapStr', 'syncCropHistButtons', 'cropHistReset', 'cropHistPush', 'cropHistFlush', 'cropRestoreSnap', 'cropHistUndo', 'cropHistRedo'].map(extractFunction).join('\n'), ctx)
ctx.cropBox = { style: {} }
ctx.cropCanvas = { style: {} }
ctx.positionCrop = () => {}
ctx.syncCropRatioButtons = () => {}
ctx.cropTarget = 'role'
ctx.cropZoom = { value: '' }; ctx.cropZoomNum = { value: '' }
ctx.cropAngle = { value: '' }; ctx.cropAngleNum = { value: '' }
ctx.cropFlipHBtn = { classList: { toggle: () => {} } }; ctx.cropFlipVBtn = { classList: { toggle: () => {} } }
ctx.cropUndoBtn = { disabled: true }; ctx.cropRedoBtn = { disabled: true }
ctx.cropState = { img: { naturalWidth: 1220, naturalHeight: 800 }, zoom: 1, ox: 0, oy: 0, rotation: 0, flipH: false, flipV: false, frameW: 260, frameH: 260, outW: 610, outH: 610, free: null }
ctx.cropRatioKey = 'source'
ctx.applyCropFrame(true)
ctx.cropHistReset()
assert.equal(ctx.cropHist.length, 1, '开窗：初始快照 1 条')
assert.equal(ctx.cropUndoBtn.disabled, true, '初始不可撤销')
assert.equal(ctx.cropRedoBtn.disabled, true, '初始不可重做')
// 改 zoom → push
ctx.cropState.zoom = 1.5
ctx.cropHistPush()
assert.equal(ctx.cropHist.length, 2, '推入 zoom=1.5 快照')
assert.equal(ctx.cropUndoBtn.disabled, false, '可撤销')
assert.equal(ctx.cropRedoBtn.disabled, true, '仍不可重做')
ctx.cropState.zoom = 1.5
ctx.cropHistPush()
assert.equal(ctx.cropHist.length, 2, '状态未变不重复推入')
// 改旋转 → push → undo/undo/redo
ctx.cropState.rotation = 45
ctx.cropHistPush()
assert.equal(ctx.cropHist.length, 3)
ctx.cropHistUndo()
assert.equal(ctx.cropState.rotation, 0, '撤销 rotation → 0')
assert.equal(ctx.cropState.zoom, 1.5, '撤销后保留上一步 zoom=1.5')
assert.equal(ctx.cropHistIdx, 1)
assert.equal(ctx.cropRedoBtn.disabled, false, '撤销后可重做')
assert.equal(ctx.cropAngleNum.value, '0', '撤销同步角度输入框')
ctx.cropHistUndo()
assert.equal(ctx.cropState.zoom, 1, '再撤销 → zoom 回 1')
assert.equal(ctx.cropUndoBtn.disabled, true, '到初始：不可再撤销')
ctx.cropHistUndo()
assert.equal(ctx.cropState.zoom, 1, '已到初始再撤销无副作用')
ctx.cropHistRedo()
assert.equal(ctx.cropState.zoom, 1.5, '重做 → zoom 1.5')
ctx.cropHistRedo()
assert.equal(ctx.cropState.rotation, 45, '重做 → rotation 45')
assert.equal(ctx.cropRedoBtn.disabled, true, '到最新：不可再重做')
// 撤销后产生新分支 → 截断重做
ctx.cropHistUndo() // idx 1 (zoom 1.5, rotation 0)
ctx.cropState.ox = 12
ctx.cropHistPush()
assert.equal(ctx.cropHist.length, 3, '撤销后新改动截断旧重做分支')
assert.equal(ctx.cropState.rotation, 0)
assert.equal(ctx.cropRedoBtn.disabled, true, '新分支后无重做')
// 自由框快照与回放
ctx.cropRatioKey = 'free'
ctx.applyCropFrame(true)
ctx.cropState.free = { x: 10, y: 20, w: 100, h: 80 }
ctx.cropHistPush()
const freeSnap = plain(ctx.cropSnapNow())
assert.deepEqual(freeSnap.free, { x: 10, y: 20, w: 100, h: 80 }, '快照记录自由框')
// 回退到预设
ctx.cropRatioKey = '1:1'
ctx.applyCropFrame(true)
ctx.cropHistPush()
assert.equal(ctx.cropState.free, null, '切到预设后 free=null')
ctx.cropHistUndo()
assert.equal(ctx.cropRatioKey, 'free', '撤销回到自由比例')
assert.deepEqual(plain(ctx.cropState.free), { x: 10, y: 20, w: 100, h: 80 }, '撤销回放自由框（不被 cropFreeImageBounds 覆盖）')
assert.equal(ctx.cropState.frameW, 260)
ctx.cropHistRedo()
assert.equal(ctx.cropRatioKey, '1:1', '重做回到 1:1')
assert.equal(ctx.cropState.free, null)
assert.equal(ctx.cropState.frameW, 260); assert.equal(ctx.cropState.frameH, 260)
// 历史上限：超过 CROP_HIST_MAX 丢最旧
ctx.cropHist = []; ctx.cropHistIdx = -1
ctx.cropState.ox = 0
ctx.cropHistReset()
for (let i = 1; i <= 60; i++) { ctx.cropState.ox = i; ctx.cropHistPush() }
assert.equal(ctx.cropHist.length, 50, '历史上限 50 条')
assert.equal(ctx.cropHistIdx, 49, '索引指到最新')
assert.equal(ctx.cropSnapNow().ox, 60)
})

// ===== v0.20：按钮去轮廓线 / 比例条不自动收起+过渡展开 / SVG 图标（1.svg）/ 固定 1:1 预览舞台 =====
test('pet-box: v0.20 名称行按钮去轮廓线、比例条不自动收起+过渡展开、SVG 图标、固定 1:1 预览舞台', () => {
// 1) ↶ ↷ ⇋ ⇅ 去掉轮廓线：.dshwv-cropflip 无边框 + 透明底（hover 才淡底）；四个按钮都用这个类
assert.match(code, /\.dshwv-cropflip\{[^}]*width:26px;height:26px;[^}]*border:none;[^}]*background:transparent;/, 'cropflip 无边框/透明底、仍 26×26 可点')
assert.doesNotMatch(code, /\.dshwv-cropflip\{[^}]*border:1px solid/, 'cropflip 不再有 1px 轮廓线')
assert.match(code, /\.dshwv-cropflip:hover\{background:rgba\(32,49,112,\.12\)\}/, 'hover 才显示淡底')
assert.match(code, /cropUndoBtn\.className = 'dshwv-cropflip dshwv-crophistbtn'/, '撤销按钮用 cropflip（无轮廓）')
assert.match(code, /cropRedoBtn\.className = 'dshwv-cropflip dshwv-crophistbtn'/, '重做按钮用 cropflip（无轮廓）')
assert.match(code, /cropFlipHBtn\.className = 'dshwv-cropflip'/, '水平翻转按钮用 cropflip（无轮廓）')
assert.match(code, /cropFlipVBtn\.className = 'dshwv-cropflip'/, '垂直翻转按钮用 cropflip（无轮廓）')
// 2) 固定 1:1 预览舞台：cropStage 260×260 居中，cropBox 在内按比例变；切比例不再拉长/缩短弹窗
assert.match(code, /\.dshwv-cropstage\{position:relative;width:260px;height:260px;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;flex:0 0 auto\}/, 'cropstage 固定 260×260 居中容器')
assert.match(code, /cropStage\.className = 'dshwv-cropstage'/, 'cropStage 元素')
assert.match(code, /cropStage\.appendChild\(cropBox\)/, 'cropBox 放进固定舞台')
assert.match(code, /cropCard\.appendChild\(cropStage\)/, 'cropCard 挂的是 cropStage')
assert.doesNotMatch(code, /cropCard\.appendChild\(cropBox\)/, '不再直接挂 cropBox（否则弹窗随比例变高变矮）')
// v0.20b：自由提示也在固定舞台内绝对定位（显示/隐藏不改弹窗高度）
assert.match(code, /cropStage\.appendChild\(cropFreeHintEl\)/, '自由提示行放进固定舞台')
assert.doesNotMatch(code, /cropCard\.appendChild\(cropFreeHintEl\)/, '提示行不再占 cropCard 的流内高度')
assert.match(code, /\.dshwv-crophint\{position:absolute;left:0;right:0;bottom:2px;/, '提示行为舞台内绝对定位浮层')
assert.match(code, /\.dshwv-cropbox\{position:relative;width:260px;height:260px;margin:0;border:1px dashed/, 'cropBox 在舞台上 margin:0（由 flex 居中）')
// 3) 比例条展开/收起过渡（CSS max-height/opacity + 类切换；不再 display:none 瞬切）
assert.match(code, /\.dshwv-cropratios\{[^}]*max-height:0;opacity:0;overflow:hidden;margin:0;pointer-events:none/, '收起态 max-height 0 + opacity 0')
assert.match(code, /\.dshwv-cropratios\{[^}]*transition:max-height \.24s ease,opacity \.2s ease,margin \.24s ease/, '展开/收起过渡')
assert.match(code, /\.dshwv-cropratios-open\{max-height:120px;opacity:1;margin:0 0 10px;pointer-events:auto\}/, '展开态类')
const openFn = extractFunction('setCropRatioOpen')
assert.match(openFn, /classList\.add\('dshwv-cropratios-open'\)/, '展开加类')
assert.match(openFn, /classList\.remove\('dshwv-cropratios-open'\)/, '收起去类')
assert.doesNotMatch(openFn, /style\.display/, '不再用 display 切换（那样没有过渡）')
// 4) 比例按钮图标 = 用户给的 selection.svg（v0.21 起；v0.20 的 1.svg rect/stroke 图标已删）
assert.match(code, /cropIcoSvg\.setAttribute\('viewBox', '0 0 256 256'\)/, 'SVG viewBox 256×256')
assert.match(code, /cropIcoPath\.setAttribute\('d', 'M34\.34 69\.66/, 'SVG path 与 selection.svg 一致')
assert.match(code, /cropIcoSvg\.setAttribute\('fill', 'currentColor'\)/, 'fill=currentColor')
assert.equal(code.includes('cropIcoRect'), false, '1.svg rect 图标已删')
assert.match(code, /\.dshwv-cropico\{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px\}/, '图标容器 18×18')
assert.match(code, /\.dshwv-cropico svg\{display:block;width:18px;height:18px\}/, 'svg 18×18')
assert.equal(code.includes('.dshwv-cropico i'), false, '旧 CSS 小方块已删')
})

// ===== v0.21：默认自由比例 / 8 个把手（四角+四边中点）/ selection.svg 图标 / 图片不参与过渡拉伸 =====
test('pet-box: v0.21 默认自由比例 + 8 把手（边中点缩放）+ selection.svg 图标 + 切换比例只动裁剪框（图片不拉伸）', () => {
// 1) 默认自由比例：openCropModal 设 'free'（role）、bubble-img 仍 1:1
assert.match(code, /cropRatioKey = \(cropTarget === 'bubble-img'\) \? '1:1' : \(cropTarget === 'expr' \? 'role' : 'free'\)/, 'v0.23：角色/组合角色导入默认「自由」比例；expr 固定为角色比例')
// 2) 8 个把手：CROP_CORNERS 8 项 + 4 条边中点 CSS
assert.match(code, /var CROP_CORNERS = \['nw', 'ne', 'sw', 'se', 'n', 'e', 's', 'w'\]/, 'CROP_CORNERS：四角 + 四边中点（8 个）')
for (const c of ['nw', 'ne', 'sw', 'se', 'n', 'e', 's', 'w']) assert.ok(code.includes('data-crop-corner="' + c + '"'), '手柄 ' + c)
// v0.22：四边中点为「透明大热区 + ::after 白色短条」（24×3 横条 / 3×24 竖条；n/w 贴起始边，s/e 贴对边）
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="n"\]\{left:50%;top:0;margin-left:-19px;width:38px;height:16px;cursor:ns-resize\}/, 'n 边中点热区（38×16）')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="s"\]\{left:50%;bottom:0;margin-left:-19px;width:38px;height:16px;cursor:ns-resize\}/, 's 边中点热区')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="e"\]\{right:0;top:50%;margin-top:-19px;width:16px;height:38px;cursor:ew-resize\}/, 'e 边中点热区（16×38）')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="w"\]\{left:0;top:50%;margin-top:-19px;width:16px;height:38px;cursor:ew-resize\}/, 'w 边中点热区')
// 纯函数：四边中点拖动只改对应方向（另一边保持不动）
const ctx = { console, Math }
vm.createContext(ctx)
const m = /var CROP_BOX = 260[\s\S]*?var cropRatioKey = 'source'/.exec(code)
assert.ok(m, '裁剪常量块')
vm.runInContext(m[0], ctx)
vm.runInContext(['clamp', 'cropFreeRectAfterDrag', 'cropFreeImageBounds', 'cropDisplaySize', 'cropImgSize', 'cropRatioWH', 'cropFrameDims'].map(extractFunction).join('\n'), ctx)
const base = { x: 40, y: 50, w: 120, h: 100 }
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag(base, 'n', 0, -10)), { x: 40, y: 40, w: 120, h: 110 }, 'n：上边中点向上 → y-10、h+10（x/宽 不动）')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag(base, 's', 0, 10)), { x: 40, y: 50, w: 120, h: 110 }, 's：下边中点向下 → h+10（x/y 不动）')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag(base, 'e', 10, 0)), { x: 40, y: 50, w: 130, h: 100 }, 'e：右边中点向右 → w+10（x/y/h 不动）')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag(base, 'w', 10, 0)), { x: 50, y: 50, w: 110, h: 100 }, 'w：左边中点向右 → x+10、w-10（y/h 不动）')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag(base, 'n', 0, 10)), { x: 40, y: 60, w: 120, h: 90 }, 'n：向下拖 → y+10、h-10')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag(base, 'e', -1000, 0)), { x: 40, y: 50, w: 24, h: 100 }, 'e：缩到最小边 24')
assert.deepEqual(plain(ctx.cropFreeRectAfterDrag(base, 'n', 0, 1000)), { x: 40, y: 126, w: 120, h: 24 }, 'n：最多缩到最小边 24（y=50+100-24=126）')
// 3) 图标 selection.svg：单 path、fill=currentColor
assert.match(code, /cropIcoSvg\.setAttribute\('fill', 'currentColor'\)/, '图标用 currentColor（颜色由按钮 color 控）')
assert.match(code, /cropIcoPath\.setAttribute\('d', 'M34\.34 69\.66A8 8 0 0 0 48 64V48H64/, 'selection.svg 单 path')
assert.doesNotMatch(code, /cropIcoRect/, '旧 1.svg rect 图标已删')
// 4) 切换比例：图片不参与过渡拉伸 —— 只有 cropBox 有 width/height 过渡；canvas 无 transition 且 flex:0 0 auto 居中（不被压缩）
assert.match(code, /\.dshwv-cropbox canvas\{display:block;flex:0 0 auto;position:relative;z-index:1\}/, 'canvas 无过渡 + flex:0 0 auto；v0.23 z-index:1 盖在角色背景图之上')
assert.doesNotMatch(code, /\.dshwv-cropbox canvas\{[^}]*transition/, 'canvas 不再有 transition')
assert.match(code, /\.dshwv-cropbox\{[^}]*display:flex;align-items:center;justify-content:center;transition:width \.24s ease,height \.24s ease/, 'cropbox 居中 + 宽高过渡')
const app = extractFunction('applyCropFrame')
assert.match(app, /cropCanvas\.style\.width = fw \+ 'px'; cropCanvas\.style\.height = fh \+ 'px'/, '自由分支立即写 canvas style 尺寸')
assert.match(app, /cropCanvas\.style\.width = f\.w \+ 'px'; cropCanvas\.style\.height = f\.h \+ 'px'/, '预设分支立即写 canvas style 尺寸')
assert.match(app, /cropBox\.style\.width = fw \+ 'px'; cropBox\.style\.height = fh \+ 'px'/, '自由分支写 cropBox 尺寸（有过渡）')
assert.match(app, /cropBox\.style\.width = f\.w \+ 'px'; cropBox\.style\.height = f\.h \+ 'px'/, '预设分支写 cropBox 尺寸（有过渡）')
// 提示文案提到边中点
assert.match(code, /cropFreeHintEl\.textContent = '拖动四角\/边中点改变大小/, '自由提示含边中点')
})

// ===== v0.22：自由裁剪把手改为「白色条形把手」（四角 L 形角标 + 四边中点短白条） =====
test('pet-box: v0.22 把手样式改为白色条形（四角 L 形角标 / 四边中点 ::after 短白条 + 大热区），旧圆点已删', () => {
// 基础类：透明、无圆点/无蓝边（改为边框/伪元素画白色条形）
assert.match(code, /\.dshwv-crophandle\{position:absolute;box-sizing:border-box;background:transparent;z-index:3;touch-action:none\}/, '手柄基础类：透明盒子（形状由边框/::after 画）')
assert.equal(code.includes('border-radius:50%;background:#fff;border:2px solid #203170'), false, '旧白色圆点+蓝边把手已删')
// 四角：12×12 L 形角标（3px 白边 + drop-shadow 保浅色图可见）
assert.match(code, /border-top:3px solid #fff;border-left:3px solid #fff;cursor:nwse-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)/, 'nw L 角标（上+左）')
assert.match(code, /border-top:3px solid #fff;border-right:3px solid #fff;cursor:nesw-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)/, 'ne L 角标（上+右）')
assert.match(code, /border-bottom:3px solid #fff;border-left:3px solid #fff;cursor:nesw-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)/, 'sw L 角标（下+左）')
assert.match(code, /border-bottom:3px solid #fff;border-right:3px solid #fff;cursor:nwse-resize;filter:drop-shadow\(0 0 1px rgba\(15,23,42,\.6\)\)/, 'se L 角标（下+右）')
// 四边中点：热区 24×16 / 16×24 + ::after 短白条 24×3 / 3×24（带 1px 深色描边）
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="n"\]:after,\.dshwv-crophandle\[data-crop-corner="s"\]:after\{content:"";position:absolute;left:0;top:0;width:38px;height:3px;border-radius:1\.5px;background:#fff;box-shadow:0 0 0 1px rgba\(15,23,42,\.4\)\}/, 'n/s 白色横条 38×3')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="s"\]:after\{top:auto;bottom:0\}/, 's 短条贴底边（top:auto;bottom:0）')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="e"\]:after,\.dshwv-crophandle\[data-crop-corner="w"\]:after\{content:"";position:absolute;left:0;top:0;width:3px;height:38px;border-radius:1\.5px;background:#fff;box-shadow:0 0 0 1px rgba\(15,23,42,\.4\)\}/, 'e/w 白色竖条 3×38')
assert.match(code, /\.dshwv-crophandle\[data-crop-corner="e"\]:after\{left:auto;right:0\}/, 'e 短条贴右边（left:auto;right:0）')
// 8 个把手与拖动逻辑不变：data-crop-corner 8 项、cursor 各方向正确
assert.match(code, /var CROP_CORNERS = \['nw', 'ne', 'sw', 'se', 'n', 'e', 's', 'w'\]/, '仍是 8 个把手')
for (const c of ['n', 's']) assert.match(code, new RegExp('data-crop-corner="' + c + '"\\]\\{[^}]*cursor:ns-resize'), c + ' 光标 ns-resize')
for (const c of ['e', 'w']) assert.match(code, new RegExp('data-crop-corner="' + c + '"\\]\\{[^}]*cursor:ew-resize'), c + ' 光标 ew-resize')
})

test('自定义碰撞箱按四边内缩限制视口，翻转时交换左右，卡片和聊天区仍按原图吸附', () => {
  const env=makePlanEnv(), vp=env.viewport()
  env.currentRole={collisionBox:{enabled:true,left:10,right:30,top:20,bottom:40}}
  function plan(left,top) { return env.dshwMagnetPlan({left,top,w:200,h:100},vp) }
  const bounds=env.collisionLimits(200,100,vp)
  assert.deepEqual([bounds.minX,bounds.maxX,bounds.minY,bounds.maxY],[-20,1300,-20,840])
  const corner=plan(1295,835)
  assert.deepEqual([corner.kind,corner.left,corner.top],['corner',1300,840])
  const chat=plan(283,300)
  assert.deepEqual([chat.kind,chat.left],['chatLeft',300])
  const point=plan(760,600)
  assert.deepEqual([point.kind,point.left,point.top],['point',760,600])
  const card=plan(1000,605)
  assert.deepEqual([card.kind,card.top],['cardTop',600])
  assert.equal(plan(780,640).kind,'free')
  env.state.flip=true
  const mirrored=plan(-55,-15)
  assert.deepEqual([mirrored.kind,mirrored.left,mirrored.top],['corner',-60,-16])
  env.currentRole.collisionBox.enabled=false
  const normal=plan(1240,800)
  assert.deepEqual([normal.kind,normal.left,normal.top],['corner',1240,800])
})

await run({ name: 'pet-box' })
