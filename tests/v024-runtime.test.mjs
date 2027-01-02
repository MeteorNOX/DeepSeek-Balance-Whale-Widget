// v0.24（2026-12-18）阶段 2 内核测试：12 状态表情运行时 + 角色独立音效
//   · 静态：运行时块纯 ES5 / 无 document.body.appendChild / 无 /dsh-whale/ 字面量 / 接线钩子齐全
//   · 常量：12 状态 key、优先级表、5 分钟 idle、4 个独立音效通道
//   · 纯函数：comboAudio / pressVolEff / comboAudioGlobals / comboAudioInitFor / comboExportAudio
//   · 状态：comboStatesActive 优先级与派生（drag 压过 press、idle 5 分钟派生、bubble 次低）、
//     comboStateSet/Clear/TouchIdle/Cleanup 定时器语义、comboStatesSync 粒子触发、comboExprApply 换皮/回退、
//     comboParticlesBurst 粒子创建与自动清理
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { test, run, installFatalHandlers, ASSETS } from './harness.mjs'
import { stripComments, extractFunctionBody, countOccurrences } from './static-util.mjs'

installFatalHandlers()

const KERNEL_FILE = path.join(ASSETS, 'whale-widget.js')
const RAW = fs.readFileSync(KERNEL_FILE, 'utf8')
const code = stripComments(RAW)
const plain = (v) => JSON.parse(JSON.stringify(v))

const STATE_KEYS = ['press', 'release', 'drag', 'typing', 'cost', 'question', 'approval', 'turnEnd', 'alert', 'period', 'idle', 'bubble']
const PRIORITY = ['press', 'drag', 'release', 'cost', 'question', 'approval', 'turnEnd', 'alert', 'period', 'typing', 'bubble', 'idle']

const RUNTIME_START = code.indexOf('var COMBO_STATE_KEYS = [')
const RUNTIME_END = code.indexOf('function roleBubbleOffset()')
const RUNTIME_BLOCK = (RUNTIME_START >= 0 && RUNTIME_END > RUNTIME_START) ? code.slice(RUNTIME_START, RUNTIME_END) : ''

function extractFunction(name) {
  const body = extractFunctionBody(code, name)
  assert.ok(body, `去注释源码中应存在函数 ${name}（实现被移动/改名了？）`)
  const sig = new RegExp(`function\\s+${name}\\s*\\([^)]*\\)`).exec(code)
  assert.ok(sig, `应能定位 ${name} 的函数签名`)
  return sig[0] + body
}

function makeVm(names, globals, prelude) {
  if (names.includes('comboExprApply')) names = names.concat('comboExpressionOrder')
  const sandbox = Object.assign({ console, comboExprKey:'', comboStateTimed:{}, bubbleShown:false, comboExpressionChanged() {} }, globals || {})
  const ctx = vm.createContext(sandbox)
  const src = names.map(extractFunction).join('\n') + '\n' + (prelude || '')
  vm.runInContext(src, ctx, { filename: 'v024-vm.js' })
  return ctx
}

function makeTimerBox() {
  let seq = 1
  const map = new Map()
  return {
    map,
    setTimeout(f, ms) { const id = seq++; map.set(id, { f, ms }); return id },
    clearTimeout(id) { map.delete(id) },
    fire(id) {
      const t = map.get(id)
      if (!t) return false
      map.delete(id)
      t.f()
      return true
    }
  }
}

// ===========================================================================
// 1) 静态约束与接线
// ===========================================================================
test('v0.24 静态：运行时块纯 ES5 + 无禁用 API + 表情/音效接线钩子齐全', () => {
  assert.ok(RUNTIME_START >= 0 && RUNTIME_END > RUNTIME_START, '应能定位 v0.24 运行时块（COMBO_STATE_KEYS … roleBubbleOffset）')
  assert.ok(RUNTIME_BLOCK.length > 4000, '运行时块长度应合理：' + RUNTIME_BLOCK.length)
  assert.equal(/=>/.test(RUNTIME_BLOCK), false, '运行时块不得含箭头函数')
  assert.equal(/\blet\s/.test(RUNTIME_BLOCK), false, '运行时块不得含 let')
  assert.equal(/\bconst\s/.test(RUNTIME_BLOCK), false, '运行时块不得含 const')
  assert.equal(RUNTIME_BLOCK.indexOf('`') < 0, true, '运行时块不得含模板字符串')
  assert.equal(/\basync\s+function\b/.test(RUNTIME_BLOCK), false, '运行时块不得含 async 函数')
  assert.equal(/\bawait\s/.test(RUNTIME_BLOCK), false, '运行时块不得含 await')
  assert.equal(/\.\.\./.test(RUNTIME_BLOCK), false, '运行时块不得含展开运算符')
  assert.equal(countOccurrences(RAW, 'document.body.appendChild'), 0, '内核（含注释）不得出现 document.body.appendChild（用 dshwBodyAppend）')
  assert.equal(countOccurrences(RAW, '/dsh-whale/'), 0, '内核（含注释）不得出现 /dsh-whale/ 字面量（用 dshwUrl(...)）')

  const mustExist = [
    'comboAudio', 'pressVolEff', 'comboStatesActive', 'comboActiveState', 'comboStateSet', 'comboStateClear',
    'comboTouchIdle', 'comboStatesSync', 'comboExprApply', 'comboParticlesBurst', 'comboCleanup',
    'comboAudioGlobals', 'comboAudioInitFor', 'comboExportAudio',
    'comboAudioGlobalLabel', 'comboAudioFillSelect', 'comboRenderAudioRow', 'comboRenderAudio',
    'comboAudioOnToggle', 'comboAudioOnSel', 'comboAudioOnVol', 'comboBuildAudioRow'
  ]
  for (const n of mustExist) assert.ok(extractFunction(n).length > 20, '缺少 v0.24 函数：' + n)

  const body = (n) => extractFunction(n)
  // —— 每轮消耗 / 任务结束：只看当前角色覆盖；无覆盖时保留原有 usageSet.taskEnd.on 门禁 ——
  assert.match(body('playTaskEndSound'), /comboAudio\('turnCost'\)/, 'playTaskEndSound 应读取当前角色 turnCost 覆盖')
  assert.match(body('playTaskEndSound'), /var tcVol = \(typeof cmbTc\.vol === 'number'\) \? cmbTc\.vol : undefined/, 'tcVol 取角色独立音量')
  assert.match(body('playTaskEndSound'), /o = \{ sel: cmbTc\.sel \|\| '', vol: tcVol, preview: o\.preview \}/, '角色覆盖应替换 sel/vol 且保留 preview')
  // —— 按压/松开：角色独立音效组 + pressVolEff ——
  assert.match(body('applySoundSet'), /comboAudio\('press'\)/, 'applySoundSet 应读取当前角色 press 覆盖')
  assert.match(body('applySoundSet'), /var cgid = \(caPress && caPress\.set\) \? caPress\.set : soundSet/, 'press 音效组走角色 set，否则全局')
  assert.match(body('applySoundSet'), /var pvol = pressVolEff\(\)/, '按压/松开的实际音量走 pressVolEff')
  assert.match(body('applySoundSet'), /var pu = soundSlotUrls\('press', cgid\)/, 'press 槽按角色组取')
  assert.match(body('applySoundSet'), /var ru = soundSlotUrls\('release', cgid\)/, 'release 槽按角色组取')
  assert.match(body('pressVolEff'), /comboAudio\('press'\)/, 'pressVolEff 读角色 press.vol')
  assert.match(body('pressVolEff'), /Math\.max\(0, Math\.min\(2, v\)\)/, 'pressVolEff 夹到 0..2')
  assert.equal(countOccurrences(body('pressVolEff'), 'soundVolClamped('), 0, 'pressVolEff 不得调用被静态钉住的 soundVolClamped')
  // —— 状态触发点 ——
  assert.ok(body('showCostBubble').includes("comboStateSet('cost', 1600, true)"), '每轮消耗只给粒子设置短时长')
  const usageBody = body('showUsagePopup')
  assert.ok(usageBody.includes("comboStateSet('alert', 1600, true)"), '预警表情跟随泡泡，粒子保持原时长')
  assert.ok(usageBody.includes("comboStateSet('alert', 1600)"), '无气泡时的卡片提醒保留短时状态')
  assert.ok(body('firePeriodTip').includes("comboStateSet('period', 1600, shown)"))
  assert.ok(body('showWaitBubble').includes('comboStateSet(k, 2200, true)'))
  assert.match(body('showWaitBubble'), /typeof comboWaitSeen === 'undefined'/, 'showWaitBubble 对 comboWaitSeen 做 typeof 守卫（vm 兼容）')
  assert.match(body('showWaitBubble'), /comboWaitSeen !== \(k \+ ':' \+ pid\)/, '同一等待气泡不重复触发状态')
  assert.match(body('hideWaitBubble'), /comboWaitSeen = ''/, 'hideWaitBubble 复位 comboWaitSeen')
  assert.match(body('pressDown'), /comboStateClear\('idle'\); comboTouchIdle\(\); comboStateSet\('press'\)/, 'pressDown → 清 idle + 重置 idle 计时 + press')
  assert.match(body('pressUp'), /comboStateClear\('press', true\); comboStateSet\('release', 500\)/, 'pressUp → 清 press + release 约 0.5s')
  assert.match(body('onDocPointerDown'), /comboTouchIdle\(\)/, '任意按下重置 idle 计时')
  assert.match(body('endDrag'), /comboStateClear\('drag'\)/, 'endDrag 清 drag 状态')
  assert.match(code, /triggerTyping: function \(opts\) \{[^\n]*comboStateSet\('typing', \(opts && Number\(opts\.durationMs\)\) \|\| 900\)/, 'triggerTyping → typing 状态（durationMs 或 900）')
  const pollLastBody = body('pollLastTurn')
  assert.equal(countOccurrences(pollLastBody, "comboStateSet('turnEnd', 1600, shown)"), 1, '新轮次共享同一条任务结束路径')
  assert.ok(pollLastBody.indexOf('shown = showCostBubble') < pollLastBody.indexOf("comboStateSet('turnEnd'"), '有泡泡时任务结束表情跟随该泡泡')
  assert.match(code, /try \{ comboCleanup\(\) \} catch \(errC\) \{\}/, '卸载清理应调用 comboCleanup')
  assert.match(code, /REFRESH_MS\)\s*\n\s*try \{ comboTouchIdle\(\) \} catch \(err\) \{\}/, '启动后应初始化 idle 计时')
  // —— 等待状态轮询：角色独立 question/approval 覆盖 ——
  const pollBody = body('pollWaitState')
  assert.match(pollBody, /comboAudio\(kind\)/, 'pollWaitState 按 kind 读角色覆盖')
  assert.match(pollBody, /if \(cmbW\.sel\) sel = cmbW\.sel/, '角色 sel 覆盖等待提示音')
  assert.match(pollBody, /ev = \{ vol: \(typeof cmbW\.vol === 'number'\) \? cmbW\.vol : ev\.vol, soundOn: true \}/, '角色配置命中：独立 vol 优先，仅设 sel 时沿用全局该事件音量；绕过全局事件开关（soundOn 总开关仍生效）')
  // —— 角色切换/保存后：重套表情 + 重套音效 + 同步状态 ——
  const applyBody = body('applyRole')
  assert.match(applyBody, /comboExprApply\(\)/, 'applyRole 后按活跃状态重套表情')
  assert.match(applyBody, /applySoundSet\(\)/, 'applyRole 后重套按压/松开音效')
  assert.match(applyBody, /try \{ comboParticlesStop\(\) \} catch \(errP\) \{\}[\s\S]{0,140}?try \{ if \(!switched\) comboTouchIdle\(\); comboStatesSync\(\) \}/, 'v0.26：applyRole 先 comboParticlesStop 停旧计时，再 comboTouchIdle/comboStatesSync 按新角色重来')
  assert.match(applyBody, /comboTouchIdle\(\); comboStatesSync\(\)/, 'applyRole 后重置 idle 并同步状态')
  // —— 样式 ——
  assert.ok(RAW.includes('.dshwv-emoji-p{'), '缺少 emoji 粒子样式 .dshwv-emoji-p')
  assert.ok(RAW.includes('@keyframes dshwvEmojiFloat'), '缺少粒子浮起动画 @keyframes dshwvEmojiFloat')
})

// ===========================================================================
// 2) 常量表
// ===========================================================================
test('v0.24/v0.25 常量：12 状态 / 优先级表 / 5 分钟 idle / 6 个独立音效通道（含时段切换+提前）', () => {
  const cut = RUNTIME_BLOCK.indexOf('var comboStateTimed = {}')
  assert.ok(cut > 0, '应能在运行时块内定位 comboStateTimed')
  const constSrc = RUNTIME_BLOCK.slice(0, cut) + '\n;this.__c = { keys: COMBO_STATE_KEYS, pri: COMBO_STATE_PRIORITY, idle: COMBO_IDLE_MS, audio: COMBO_AUDIO_ROWS };'
  const ctx = vm.createContext({})
  vm.runInContext(constSrc, ctx)
  const c = plain(ctx.__c)
  assert.deepEqual(c.keys, STATE_KEYS, '12 个状态 key 及顺序应与 spec §3 一致')
  assert.equal(c.keys.length, 12)
  assert.deepEqual(c.pri, PRIORITY, '优先级表应与 spec §3 一致')
  assert.equal(c.pri.length, 12)
  assert.equal(c.idle, 300000, 'idle = 5 分钟')
  assert.deepEqual(c.audio.map((r) => r.key), ['press', 'turnCost', 'question', 'approval', 'periodSwitch', 'periodAdvance'], '6 个角色独立音效通道（v0.25 补全时段切换提示/提前提示）')
  assert.deepEqual(c.audio.map((r) => r.label), ['按压 / 松开', '每轮消耗 / 任务结束', '提问提示', '授权提示', '时段切换提示', '提前提示'], '通道中文名')
  // v0.25b（用户 2）：去掉「（其他…）」→ 6 路音效全部直接显示（不再有首屏可见列表常量）
})

// ===========================================================================
// 3) 音效纯函数：comboAudio / pressVolEff
// ===========================================================================
test('v0.24 音效：comboAudio 归一化与 pressVolEff 生效音量', () => {
  const ctx = makeVm(['comboAudio', 'pressVolEff'], {
    soundVol: 0.9,
    currentRole: {
      audio: {
        press: { set: 'fx1', vol: 1.5 },
        turnCost: { sel: 'frag:cost_a', vol: 0.5 },
        question: { vol: 0.4 },
        approval: { sel: '' }
      }
    }
  })
  ctx.currentRole.audioOn = false
  assert.equal(ctx.comboAudio('press'),null)
  assert.equal(ctx.comboAudio('turnCost'),null)
  ctx.currentRole.audioOn = true
  assert.deepEqual(plain(ctx.comboAudio('press')), { set: 'fx1', vol: 1.5 }, 'press 独立：set + vol')
  assert.deepEqual(plain(ctx.comboAudio('turnCost')), { sel: 'frag:cost_a', vol: 0.5 }, 'turnCost 独立：sel + vol')
  assert.deepEqual(plain(ctx.comboAudio('question')), { sel: '', vol: 0.4 }, 'question 仅 vol → sel 空串')
  assert.equal(ctx.comboAudio('approval'), null, 'sel 空且无 vol → null（走全局）')
  assert.equal(ctx.comboAudio('bogus'), null, '未知通道 → null')
  assert.equal(ctx.comboAudio(''), null, '空 kind → null')

  // 仅 set / 仅 sel（无 vol）：vol 以 null 表示「未覆盖」
  ctx.currentRole = { audio: { press: { set: 'fx1' }, turnCost: { sel: 'frag:cost_a' } } }
  assert.deepEqual(plain(ctx.comboAudio('press')), { set: 'fx1', vol: null }, 'press 仅 set → vol:null')
  assert.deepEqual(plain(ctx.comboAudio('turnCost')), { sel: 'frag:cost_a', vol: null }, 'turnCost 仅 sel → vol:null')

  // currentRole / audio 缺失或非法 → null，不抛
  ctx.currentRole = null
  assert.equal(ctx.comboAudio('press'), null, '无当前角色 → null')
  ctx.currentRole = { audio: null }
  assert.equal(ctx.comboAudio('press'), null, 'audio 为 null → null')
  ctx.currentRole = { audio: { press: 'oops' } }
  assert.equal(ctx.comboAudio('press'), null, 'audio 通道非对象 → null')
  ctx.currentRole = { audio: { press: { set: 'fx1', vol: 'loud' } } }
  assert.deepEqual(plain(ctx.comboAudio('press')), { set: 'fx1', vol: null }, '非法 vol 不当成独立音量')

  // pressVolEff：角色 press.vol 优先（夹到 0..2），否则全局 soundVol
  ctx.soundVol = 0.9
  ctx.currentRole = null
  assert.equal(ctx.pressVolEff(), 0.9, '无角色覆盖 → 全局 soundVol')
  ctx.currentRole = { audio: { press: { vol: 1.5 } } }
  assert.equal(ctx.pressVolEff(), 1.5, '角色 press.vol 优先')
  ctx.currentRole = { audio: { press: { vol: 0 } } }
  assert.equal(ctx.pressVolEff(), 0, '角色 vol=0 是合法值（不能回退全局）')
  ctx.currentRole = { audio: { press: { vol: 3 } } }
  assert.equal(ctx.pressVolEff(), 2, '超过 2 夹到 2')
  ctx.currentRole = { audio: { press: { vol: -1 } } }
  assert.equal(ctx.pressVolEff(), 0, '低于 0 夹到 0')
  ctx.currentRole = { audio: { press: { set: 'fx1' } } }
  assert.equal(ctx.pressVolEff(), 0.9, '仅 set 未设 vol → 全局 soundVol')
  ctx.currentRole = { audio: { turnCost: { vol: 0.3 } } }
  assert.equal(ctx.pressVolEff(), 0.9, '非 press 通道不影响按压音量')
})

test('v0.24 音效：comboAudioGlobals / comboAudioInitFor / comboExportAudio', () => {
  const evMap = { turnCost: { sel: 'frag:cost_a', vol: 0.8 }, question: { sel: 'frag:q', vol: 0.4 }, approval: { sel: 'grp:x', vol: 0.7 } }
  const ctx = makeVm(['comboAudioGlobals', 'comboAudioInitFor', 'comboExportAudio'], {
    soundSet: 'fx1', soundVol: 0.6, usageSet: { taskEnd: { sel: 'frag:cost_b' } }, soundEventCfg: (k) => evMap[k] || {}
  })
  const g = plain(ctx.comboAudioGlobals())
  assert.deepEqual(g.press, { set: 'fx1', vol: 0.6 }, '全局 press：soundSet/soundVol')
  assert.deepEqual(g.turnCost, { sel: 'frag:cost_b', vol: 0.8 }, '全局 turnCost：usageSet.taskEnd.sel + 事件音量')
  assert.deepEqual(g.question, { sel: 'frag:q', vol: 0.4 }, '全局 question：soundEventCfg')
  assert.deepEqual(g.approval, { sel: 'grp:x', vol: 0.7 }, '全局 approval：soundEventCfg')

  assert.deepEqual(plain(ctx.comboAudioInitFor('press')), { set: 'fx1', vol: 0.6 }, '勾选 press → 拷贝全局 set/vol')
  assert.deepEqual(plain(ctx.comboAudioInitFor('turnCost')), { vol: 0.8, sel: 'frag:cost_b' }, '勾选 turnCost → 拷贝全局 sel/vol')
  assert.deepEqual(plain(ctx.comboAudioInitFor('question')), { vol: 0.4, sel: 'frag:q' }, '勾选 question → 拷贝全局 sel/vol')
  assert.deepEqual(plain(ctx.comboAudioInitFor('approval')), { vol: 0.7, sel: 'grp:x' }, '勾选 approval → 拷贝全局 sel/vol')

  // 全局开关关掉时无 usageSet：turnCost 退回默认成本提示片段
  ctx.usageSet = null
  ctx.soundEventCfg = () => ({})
  assert.deepEqual(plain(ctx.comboAudioGlobals().turnCost), { sel: '', vol: 1 }, '无配置 → 全局 turnCost sel 空 / vol 1')
  assert.deepEqual(plain(ctx.comboAudioInitFor('turnCost')), { vol: 1, sel: 'frag:cost_a' }, 'turnCost 无全局 sel 时退回 frag:cost_a')
  assert.deepEqual(plain(ctx.comboAudioInitFor('question')), { vol: 1 }, 'question 无全局 sel → 只有 vol，不写 sel 字段')
  // 音量越界夹紧
  ctx.soundEventCfg = (k) => (k === 'question' ? { vol: 5 } : {})
  assert.deepEqual(plain(ctx.comboAudioInitFor('question')), { vol: 2 }, 'initFor 音量夹到 0..2')
  ctx.soundVol = 5
  assert.deepEqual(plain(ctx.comboAudioGlobals().press), { set: 'fx1', vol: 5 }, 'globals 原样反映全局音量（不夹紧）')

  // comboExportAudio：只保留有效通道；sel 为空省略；音量夹到 0..2；缺省音量 0.9 / 1
  const ex = makeVm(['comboExportAudio'], { soundSet: 'fx1' })
  assert.equal(ex.comboExportAudio(null), null, 'null → null')
  assert.equal(ex.comboExportAudio(undefined), null, 'undefined → null')
  assert.equal(ex.comboExportAudio({}), null, '空对象 → null')
  assert.equal(ex.comboExportAudio({ bogus: { vol: 1 } }), null, '非通道 key 被丢弃')
  assert.deepEqual(plain(ex.comboExportAudio({
    press: { set: '', vol: 3 },
    question: { sel: '', vol: -1 },
    approval: { sel: 'frag:x', vol: '0.8' },
    bogus: { vol: 1 }
  })), {
    press: { set: 'fx1', vol: 2 },
    question: { vol: 0 },
    approval: { sel: 'frag:x', vol: 0.8 }
  }, 'press.set 空回退 soundSet；音量夹紧并转数字；空 sel 省略')
  assert.deepEqual(plain(ex.comboExportAudio({ turnCost: { sel: 'frag:cost_a' } })), { turnCost: { sel: 'frag:cost_a', vol: 1 } }, '缺省音量 → 1（press 0.9）')
  assert.deepEqual(plain(ex.comboExportAudio({ press: { set: 'fx1' } })), { press: { set: 'fx1', vol: 0.9 } }, 'press 缺省音量 → 0.9')
  assert.deepEqual(plain(ex.comboExportAudio({ press: { vol: 0.5 } })), { press: { set: 'fx1', vol: 0.5 } }, 'press set 空回退 soundSet (fx1)')
  assert.deepEqual(plain(ex.comboExportAudio({ question: { sel: 'frag:q', vol: 0 } })), { question: { sel: 'frag:q', vol: 0 } }, 'vol 0 保留')
})

// ===========================================================================
// 4) 状态：comboStatesActive
// ===========================================================================
test('v0.24 状态：comboStatesActive 优先级 / drag 压过 press / idle 派生 / bubble 次低', () => {
  const ctx = makeVm(['comboStatesActive', 'comboActiveState'], {
    COMBO_IDLE_MS: 300000, comboStateTimed: {}, comboStateIdleAt: 0, drag: null, bubbleShown: false, Date
  })
  assert.deepEqual(plain(ctx.comboStatesActive()), [], '无状态 → 空数组')
  assert.equal(ctx.comboActiveState(), '', '无状态 → 空串')

  // drag 已移动：压过 press；priority: drag → release → typing → bubble
  ctx.comboStateTimed = { press: true, release: true, typing: true }
  ctx.drag = { active: true, moved: true }
  ctx.bubbleShown = true
  assert.deepEqual(plain(ctx.comboStatesActive()), ['drag', 'release', 'typing', 'bubble'], 'drag 生效时 press 被压；bubble 排在 typing 后')
  assert.equal(ctx.comboActiveState(), 'drag', '最高优先级为 drag')

  // drag 未移动：不算 drag → press 生效
  ctx.drag = { active: true, moved: false }
  ctx.comboStateTimed = { press: true }
  ctx.bubbleShown = false
  assert.deepEqual(plain(ctx.comboStatesActive()), ['press'], 'drag 未移动 → press 生效')
  assert.equal(ctx.comboActiveState(), 'press')

  // 七种定时状态 + bubble 的排序
  ctx.drag = null
  ctx.comboStateTimed = { release: true, cost: true, question: true, approval: true, turnEnd: true, alert: true, period: true, typing: true }
  ctx.bubbleShown = true
  assert.deepEqual(plain(ctx.comboStatesActive()), ['release', 'cost', 'question', 'approval', 'turnEnd', 'alert', 'period', 'typing', 'bubble'], '定时状态按优先级排序，bubble 在 typing 之后')
  ctx.comboStateTimed.press = true
  assert.deepEqual(plain(ctx.comboStatesActive())[0], 'press', 'press 最高')
  ctx.comboStateTimed = { release: true, drag: true, cost: true }
  ctx.bubbleShown = false
  assert.deepEqual(plain(ctx.comboStatesActive()), ['release', 'cost'], 'timed.drag 不进列表（drag 是派生状态）')
  ctx.drag = { active: true, moved: true }
  assert.deepEqual(plain(ctx.comboStatesActive()), ['drag', 'release', 'cost'], 'drag 派生状态进列表')

  // idle：5 分钟无操作派生
  ctx.drag = null
  ctx.bubbleShown = false
  ctx.comboStateTimed = {}
  ctx.comboStateIdleAt = Date.now() - 300000
  assert.deepEqual(plain(ctx.comboStatesActive()), ['idle'], '刚好 5 分钟 → idle')
  ctx.bubbleShown = true
  assert.deepEqual(plain(ctx.comboStatesActive()), ['bubble', 'idle'], 'bubble 优先于 idle')
  ctx.comboStateIdleAt = Date.now() - 1000
  assert.deepEqual(plain(ctx.comboStatesActive()), ['bubble'], '不足 5 分钟不派生 idle')
  ctx.comboStateIdleAt = 0
  ctx.comboStateTimed = { idle: true }
  assert.deepEqual(plain(ctx.comboStatesActive()), ['bubble', 'idle'], 'timed.idle 显式 → idle')
  ctx.bubbleShown = false
  assert.deepEqual(plain(ctx.comboStatesActive()), ['idle'], 'idle 最低优先级')
  ctx.comboStateTimed = {}
  ctx.comboStateIdleAt = Date.now() + 60000
  assert.deepEqual(plain(ctx.comboStatesActive()), [], '未来时间点不派生 idle')
})

// ===========================================================================
// 5) comboExprApply：按活跃状态换皮 + 回退 + 不重建
// ===========================================================================
test('v0.24 状态：comboExprApply 换皮、不重复设 src、回退本体图与 imgSrc 兜底', () => {
  let src = '/roles/base.png'
  const sets = []
  const img = {
    get src() { return src },
    set src(v) { src = v; sets.push(v) }
  }
  const activeRef = { active: [] }
  const ctx = makeVm(['comboExprApply', 'comboSetDisplayedImg'], {
    img, comboExprImg: '', comboBasePending: false, comboStatesActive: () => activeRef.active,
    currentRole: {
      url: '/roles/base.png',
      exprUrls: { press: '/expr/press.png', cost: '/expr/cost.png' },
      expressions: { press: { on: true }, cost: { on: true } }
    }
  })
  const setActive = (a) => { activeRef.active = a }
  ctx.comboExprApply()
  assert.equal(sets.length, 0, '无活跃状态：不动 img.src')

  ctx.currentRole.expressionsOn = false
  setActive(['press']); ctx.comboExprApply()
  assert.equal(sets.length,0)
  ctx.currentRole.expressionsOn = true
  ctx.comboExprApply()
  assert.equal(src, '/expr/press.png', 'press 活跃 → press 表情图')
  assert.equal(ctx.comboExprImg, '/expr/press.png', '记录当前表情图')
  assert.equal(sets.length, 1)

  setActive(['press']); ctx.comboExprApply(); ctx.comboExprApply()
  assert.equal(sets.length, 1, '同一表情图不重复设 src（不重建）')

  setActive(['cost']); ctx.comboExprApply()
  assert.equal(src, '/expr/cost.png', '切换到 cost 表情图')
  assert.equal(sets.length, 2)

  setActive([]); ctx.comboExprApply()
  assert.equal(src, '/roles/base.png', '无活跃状态 → 回退角色本体图')
  assert.equal(ctx.comboExprImg, '', '清空当前表情图记录')
  assert.equal(sets.length, 3)
  setActive([]); ctx.comboExprApply()
  assert.equal(sets.length, 3, '已是本体图不重复设 src')

  // 状态表情 on=false：视为未开启 → 不使用该表情图（回退本体图）
  ctx.currentRole.expressions.cost.on = false
  setActive(['cost']); ctx.comboExprApply()
  assert.equal(src, '/roles/base.png', '表情 on=false 不换皮')
  assert.equal(sets.length, 3)
  ctx.currentRole.expressions.cost.on = true

  // imgSrc 兜底（无 exprUrls 时用表达式自带的 dataURL）
  ctx.currentRole.expressions.question = { on: true, imgSrc: 'data:image/png;base64,QUJD' }
  setActive(['question']); ctx.comboExprApply()
  assert.equal(src, 'data:image/png;base64,QUJD', 'exprUrls 缺失时用 expressions[key].imgSrc')
  assert.equal(ctx.comboExprImg, 'data:image/png;base64,QUJD')

  // 多状态按活跃顺序取第一个命中
  setActive(['press', 'cost']); ctx.comboExprApply()
  assert.equal(src, '/expr/press.png', '多个状态同时活跃：按优先级取第一个命中的')
  assert.equal(ctx.comboExprImg, '/expr/press.png')

  // comboBasePending：本角色图尚未加载完，不换皮（等 onRoleImgLoad 再套）
  setActive([]); ctx.comboBasePending = true; ctx.comboExprApply()
  assert.equal(src, '/expr/press.png', 'comboBasePending 时不动 img.src')
  assert.equal(ctx.comboExprImg, '/expr/press.png')
  ctx.comboBasePending = false

  // exprUrls 值空 + imgSrc 兜底
  ctx.currentRole.exprUrls.cost = ''
  ctx.currentRole.expressions.cost = { on: true, imgSrc: 'data:image/png;base64,Q09TVA==' }
  setActive(['cost']); ctx.comboExprApply()
  assert.equal(src, 'data:image/png;base64,Q09TVA==', 'exprUrls 为空串时回退 imgSrc')

  setActive([]); ctx.comboExprApply()
  assert.equal(src, '/roles/base.png', '最后回退本体图')

  // 容错：currentRole/img 缺失不抛
  ctx.currentRole = null
  setActive(['press']); ctx.comboExprApply()
  ctx.img = null
  ctx.currentRole = { url: '/roles/base.png', expressions: {} }
  ctx.comboExprApply()
  assert.equal(sets.length > 0, true)
})

// ===========================================================================
// 6) comboStatesSync：新进入状态 → 粒子；每次都按活跃状态套表情
// ===========================================================================
test('v0.24 状态：comboStatesSync 每次把活跃状态交给持续粒子 comboParticlesSync，并同步表情（v0.26 起进入/持续/停止由 comboParticlesSync 管）', () => {
  const activeRef = { active: [] }
  const particleCalls = []
  let exprCalls = 0
  let order = []
  const ctx = makeVm(['comboStatesSync'], {
    comboStatesActive: () => activeRef.active,
    comboParticlesSync: (active) => { particleCalls.push(plain(active)); order.push('particles:' + plain(active).join('+')) },
    comboExprApply: () => { exprCalls++; order.push('expr') },
    comboStatePrev: {}
  })
  const setActive = (a) => { activeRef.active = a }

  setActive(['press', 'cost']); ctx.comboStatesSync()
  assert.deepEqual(particleCalls, [['press', 'cost']], 'v0.26：comboStatesSync 把完整活跃列表交给 comboParticlesSync（每次 sync 都调用，是否爆/停由它判断）')
  assert.deepEqual(plain(ctx.comboStatePrev), { press: true, cost: true }, '记录上一轮活跃集合')
  assert.equal(exprCalls, 1, '每次 sync 都重套表情')
  assert.deepEqual(order, ['particles:press+cost', 'expr'], '顺序：先同步持续粒子，再套表情')

  ctx.comboStatesSync()
  assert.deepEqual(particleCalls, [['press', 'cost'], ['press', 'cost']], '状态持续活跃时仍调用 comboParticlesSync（由 key/sig 去重，不重复爆）')
  assert.equal(exprCalls, 2)

  setActive(['press']); ctx.comboStatesSync()
  assert.deepEqual(particleCalls[2], ['press'], '活跃列表变化按当前状态传入')
  assert.deepEqual(plain(ctx.comboStatePrev), { press: true })

  setActive(['press', 'typing']); ctx.comboStatesSync()
  assert.deepEqual(particleCalls[3], ['press', 'typing'])
  assert.equal(exprCalls, 4)

  setActive(['press', 'approval']); ctx.comboStatesSync()
  assert.deepEqual(particleCalls[4], ['press', 'approval'])

  setActive([]); ctx.comboStatesSync()
  assert.deepEqual(particleCalls[5], [], '全部退出 → 传空数组给 comboParticlesSync（它负责停 timer）')
  assert.deepEqual(plain(ctx.comboStatePrev), {}, '全部退出 → 上一轮集合清空')

  ctx.comboStatesSync()
  assert.equal(exprCalls, 7)
  setActive(['press']); ctx.comboStatesSync()
  assert.deepEqual(particleCalls[7], ['press'], '退出后再次进入 → 再传 press（comboParticlesSync 会重新进入/爆粒子）')
  assert.equal(particleCalls.length, 8, '每次 comboStatesSync 恰好调 comboParticlesSync 一次')
  // 静态：comboStatesSync 里先 comboParticlesSync(active) 再 comboExprApply；不再有旧的「仅新进入才 burst」循环
  const syncSrc = extractFunctionBody(code, 'comboStatesSync')
  assert.match(syncSrc, /try \{ comboParticlesSync\(active\) \} catch \(errP\) \{\}[\s\S]{0,80}?try \{ comboExprApply\(\) \}/, 'comboStatesSync：comboParticlesSync(active) → comboExprApply()')
  assert.equal(syncSrc.indexOf('comboParticlesBurst('), -1, 'comboStatesSync 不再自己直接调 comboParticlesBurst（改由 comboParticlesSync 按进入/持续/离开管理）')
})

// ===========================================================================
// 7) comboStateSet / Clear / TouchIdle / Cleanup 定时器语义
// ===========================================================================
test('v0.24 状态：comboStateSet/Clear/TouchIdle/Cleanup 的定时与复位', () => {
  const box = makeTimerBox()
  const detached = []
  let syncs = 0
  const ctx = makeVm(['comboStateSet', 'comboStateClear', 'comboTouchIdle', 'comboCleanup'], {
    COMBO_STATE_KEYS: STATE_KEYS, COMBO_IDLE_MS: 300000,
    comboStateTimed: {}, comboStateTimers: {}, comboStatePrev: {}, comboStateIdleAt: 0,
    comboParticles: [], Date,
    setTimeout: box.setTimeout, clearTimeout: box.clearTimeout,
    // v0.24c：cleanup 必须走 dshwBodyDetach（同步从 dshwBodyNodes 注销），否则 DOM 守护会把粒子补挂回来
    dshwBodyDetach: (el) => { detached.push(el); el.parentNode = null },
    comboStatesSync: () => { syncs++ }
  })

  // 定时状态：ms>0 → 自动清除
  ctx.comboStateSet('cost', 1600)
  assert.equal(ctx.comboStateTimed.cost, true, 'cost 立即生效')
  const costId = ctx.comboStateTimers.cost
  assert.ok(costId, 'cost 应有定时器')
  assert.equal(box.map.get(costId).ms, 1600, '约 1.6s 后清除')
  assert.equal(syncs, 1, '置状态触发一次同步')
  assert.equal(box.fire(costId), true)
  assert.equal(ctx.comboStateTimed.cost, false, '到期自动清除')
  assert.equal(syncs, 2, '到期再同步一次')

  // 无 ms：持续到显式清除
  const before = box.map.size
  ctx.comboStateSet('press')
  assert.equal(ctx.comboStateTimed.press, true, 'press 生效')
  assert.equal(box.map.size, before, '无 ms 不建定时器')
  assert.equal(syncs, 3)
  ctx.comboStateClear('press')
  assert.equal(ctx.comboStateTimed.press, false, 'clear 清掉')
  assert.equal(syncs, 4)

  // drag / bubble 是派生状态：只触发同步，不写 timed
  ctx.comboStateSet('drag')
  assert.equal(ctx.comboStateTimed.drag, undefined, 'drag 不写入 timed')
  ctx.comboStateSet('bubble')
  assert.equal(ctx.comboStateTimed.bubble, undefined, 'bubble 不写入 timed')
  assert.equal(syncs, 6, 'drag/bubble 各同步一次')

  // 非法 key 忽略
  ctx.comboStateSet('bogus', 100)
  assert.equal(ctx.comboStateTimed.bogus, undefined)
  assert.equal(syncs, 6, '非法 key 不同步、不建定时器')

  // 同 key 重设：清旧定时器，只留新定时器
  ctx.comboStateSet('release', 500)
  const relId1 = ctx.comboStateTimers.release
  assert.ok(relId1, 'release 应建定时器')
  ctx.comboStateSet('release', 800)
  const relId2 = ctx.comboStateTimers.release
  assert.notEqual(relId2, relId1, '重设应换新定时器')
  assert.equal(box.map.has(relId1), false, '旧定时器已清除')
  assert.equal(box.map.size, 1, '同 key 只保留一个定时器')
  assert.equal(box.map.get(relId2).ms, 800)
  ctx.comboStateClear('release')
  assert.equal(ctx.comboStateTimed.release, false)
  assert.equal(box.map.size, 0, 'clear 清掉定时器')

  // idle：TouchIdle → 5 分钟定时；Set idle → 记录起点、清 idle 定时
  ctx.comboTouchIdle()
  const idleId = ctx.comboStateTimers.idle
  assert.ok(idleId, 'TouchIdle 应建 5 分钟定时器')
  assert.equal(box.map.get(idleId).ms, 300000, 'idle 定时 = 5 分钟')
  assert.ok(Date.now() - ctx.comboStateIdleAt < 100, 'TouchIdle 记录当前时间')
  assert.equal(ctx.comboStateTimed.idle, false)
  ctx.comboStateSet('idle')
  assert.equal(ctx.comboStateTimed.idle, true, 'Set idle 生效')
  assert.equal(box.map.has(idleId), false, 'Set idle 清掉 idle 定时器')
  const syncsBefore = syncs
  ctx.comboTouchIdle()
  assert.equal(ctx.comboStateTimed.idle, false, 'TouchIdle 清掉显式 idle')
  assert.equal(syncs, syncsBefore + 1, '退出 idle → 同步')
  const idleId2 = ctx.comboStateTimers.idle
  assert.ok(idleId2, 'TouchIdle 重建定时器')
  ctx.comboStateSet('idle')
  const s2 = syncs
  assert.equal(ctx.comboStateTimed.idle, true, '再次 Set idle 生效')
  // 到期只同步（不直接改 timed.idle；active 由 idleAt 派生）
  ctx.comboTouchIdle()
  assert.equal(ctx.comboStateTimed.idle, false, 'TouchIdle 清掉显式 idle')
  assert.equal(syncs, s2 + 1, '退出 idle → 同步')
  const s3 = syncs
  assert.ok(ctx.comboStateTimers.idle, 'TouchIdle 再次重建定时器')
  ctx.comboTouchIdle()
  assert.equal(syncs, s3, '已非 idle 且 prev 无 idle → 不再额外同步')
  const idleId3 = ctx.comboStateTimers.idle
  assert.equal(box.fire(idleId3), true)
  assert.equal(syncs, s3 + 1, 'idle 定时到期触发同步')
  assert.equal(ctx.comboStateTimed.idle, false, 'idle 到期不写 timed.idle（由 idleAt 派生）')

  // cleanup：清全部定时器、状态、粒子
  ctx.comboStateSet('press', 1000)
  ctx.comboStateSet('cost', 2000)
  ctx.comboStateIdleAt = Date.now()
  const mkP = () => ({ parentNode: {} })
  const p1 = mkP()
  const p2 = { parentNode: null }
  const p3 = mkP()
  ctx.comboParticles = [p1, p2, p3]
  ctx.comboCleanup()
  assert.equal(box.map.size, 0, 'cleanup 清掉所有定时器')
  assert.deepEqual(plain(ctx.comboStateTimed), {}, 'timed 清空')
  assert.deepEqual(plain(ctx.comboStatePrev), {}, 'prev 清空')
  assert.equal(ctx.comboStateIdleAt, 0, 'idleAt 归零')
  assert.equal(ctx.comboParticles.length, 0, '粒子列表清空')
  assert.deepEqual(detached, [p1, p2, p3], 'cleanup 对每个粒子都走 dshwBodyDetach 注销（含已脱离 DOM 的），不再留登记')
})

// ===========================================================================
// 8) comboParticlesBurst：3~5 个粒子，style/animationend 自动移除，列表压缩
// ===========================================================================
test('v0.24 粒子：comboParticlesBurst 创建 3~5 个 emoji 粒子并可自动移除', () => {
  const detached = []
  const registered = []
  const timers = []
  const parent = {}
  const created = []
  const appended = []
  const document = {
    createElement(tag) {
      const el = {
        tagName: String(tag).toUpperCase(), style: { setProperty(k, v) { this[k] = v } },
        className: '', textContent: '', parentNode: parent, _listeners: {},
        addEventListener(t, f) { this._listeners[t] = f }
      }
      created.push(el)
      return el
    }
  }
  const PARTICLE_DEPS = ['comboParticlesBurst', 'comboParticlesSpawn', 'comboParticlesAlive', 'comboParticleMax', 'comboParticleNormCount']
  const ctx = makeVm(PARTICLE_DEPS, {
    document, root: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 60 }) },
    // v0.26：comboParticlesSpawn 依赖密度/数量常量（comboParticleMax 读 currentRole.particleCount，缺省 10）
    COMBO_PARTICLE_DENSITY_DEFAULT: 3, COMBO_PARTICLE_COUNT_DEFAULT: 10, COMBO_PARTICLE_COUNT_MAX: 24,
    comboParticleNormDensity: (v) => { const n = Math.round(Number(v)); return (isFinite(n) && n >= 1 && n <= 5) ? n : 3 },
    comboParticleSeq: 0, // v0.26：both 层级时按全局序号交替 front/back
    // 模拟真实内核：dshwBodyAppend 登记到 dshwBodyNodes、dshwBodyDetach 同时从登记表移除并摘 DOM
    dshwBodyAppend: (el) => { appended.push(el); if (registered.indexOf(el) < 0) registered.push(el) },
    dshwBodyDetach: (el) => {
      const i = registered.indexOf(el)
      if (i >= 0) registered.splice(i, 1)
      if (el.parentNode) { detached.push(el); el.parentNode = null }
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    comboParticles: []
  })

  const made = ctx.comboParticlesBurst(['😀', '🎉'])
  assert.ok(made >= 3 && made <= 5, '一次爆 3~5 个粒子，实际 ' + made)
  assert.equal(created.length, made, '创建数量 = 返回数量')
  assert.equal(appended.length, made, '全部经 dshwBodyAppend 追加到 body 层（不用 document.body.appendChild）')
  assert.equal(registered.length, made, 'dshwBodyAppend 把粒子登记进 dshwBodyNodes')
  assert.equal(ctx.comboParticles.length, made, '记录到 comboParticles')
  for (let i = 0; i < made; i++) {
    const el = created[i]
    assert.equal(el.tagName, 'SPAN', '粒子是 span')
    assert.ok(el.className === 'dshwv-emoji-p dshwv-emoji-p-front' || el.className === 'dshwv-emoji-p dshwv-emoji-p-back', '粒子 class 固定 + 层级类（v0.25）')
    assert.ok(['😀', '🎉'].includes(el.textContent), 'emoji 来自传入列表')
    assert.match(el.style.left, /^-?\d+px$/, 'left 为像素值')
    assert.match(el.style.top, /^-?\d+px$/, 'top 为像素值')
    assert.match(el.style.animationDelay, /^\d+ms$/, 'animationDelay 为 ms')
    assert.match(el.style['--dx'], /^-?\d+px$/, '随机横向漂移 --dx 为像素值')
    assert.equal(typeof el._listeners.animationend, 'function', '应监听 animationend 自动移除')
  }
  const leftNum = parseInt(created[0].style.left, 10)
  const topNum = parseInt(created[0].style.top, 10)
  assert.ok(leftNum >= 10 && leftNum <= 110, 'left 在角色盒 x 范围内，实际 ' + leftNum)
  assert.ok(topNum >= 20 && topNum <= 80, 'top 在角色盒 y 范围内，实际 ' + topNum)
  // v0.25：未指定层级且 currentRole 缺省 → 默认 both（角色上下层均浮现）：3~5 个粒子应同时包含 front/back
  assert.ok(created.some((el) => el.className.indexOf('dshwv-emoji-p-front') >= 0), '默认 both：应有上层（front）粒子')
  assert.ok(created.some((el) => el.className.indexOf('dshwv-emoji-p-back') >= 0), '默认 both：应有下层（back）粒子')

  // animationend → 走 dshwBodyDetach：既从 DOM 移除、也从 dshwBodyNodes 注销（否则 DOM 守护会把它补挂回来 → 粒子无限重播）
  created[0]._listeners.animationend.call(created[0])
  assert.equal(detached.length, 1, 'animationend 触发 dshwBodyDetach')
  assert.equal(created[0].parentNode, null)
  assert.equal(registered.includes(created[0]), false, 'animationend 后该粒子已从 dshwBodyNodes 注销')
  // 模拟 DOM 守护 dshwReattachRoot：对"已登记但不在文档里"的节点补挂 —— 已移除的粒子不应再被补挂
  assert.deepEqual(registered.filter((el) => !el.parentNode), [], 'DOM 守护不会把已 animationend 的粒子补挂回来（v0.24c 真机修复回归）')

  // 兜底定时器（动画不触发 animationend）：2s 后同样走 dshwBodyDetach 注销，而不是只 removeChild
  assert.equal(timers.length, made, '每个粒子都登记了一个 2s 兜底定时器')
  assert.equal(timers[0].ms, 2000, '兜底延时 2000ms')
  timers[1].fn()
  assert.equal(created[1].parentNode, null, '兜底定时器触发后从 DOM 移除')
  assert.equal(detached.includes(created[1]), true, '兜底移除也走 dshwBodyDetach')
  assert.equal(registered.includes(created[1]), false, '兜底移除后也从 dshwBodyNodes 注销')
  // 已移除的粒子再收到 animationend 是幂等的（不会重复 detach 报错/误伤）
  created[0]._listeners.animationend.call(created[0])
  assert.equal(detached.filter((el) => el === created[0]).length, 1, '已注销的粒子再次 animationend 不再重复 detach')

  // 再次 burst 时列表压缩掉死粒子
  const made2 = ctx.comboParticlesBurst(['😀'])
  assert.ok(made2 >= 3 && made2 <= 5)
  assert.equal(ctx.comboParticles.length, made - 2 + made2, '再次 burst：已移除的 2 个粒子被压缩掉，存活粒子 + 新粒子')
  assert.equal(registered.length, made - 2 + made2, '登记表同样只保留存活 + 新粒子')

  // 容错
  assert.equal(ctx.comboParticlesBurst([]), 0, '空列表 → 0')
  assert.equal(ctx.comboParticlesBurst(null), 0, 'null → 0')
  assert.equal(ctx.comboParticlesBurst('😀'), 0, '非数组 → 0')
  assert.equal(ctx.comboParticlesBurst(undefined), 0, 'undefined → 0')

  // 静态：v0.26 粒子创建/移除逻辑移到 comboParticlesSpawn（burst 只负责 3~5 的随机数量）；移除仍优先 dshwBodyDetach
  const burstSrc = extractFunctionBody(code, 'comboParticlesBurst')
  assert.match(burstSrc, /return comboParticlesSpawn\(emojis, layerOpt, 3 \+ Math\.floor\(Math\.random\(\) \* 3\)\)/, 'comboParticlesBurst：3~5 随机数量委托 comboParticlesSpawn')
  const spawnSrc = extractFunctionBody(code, 'comboParticlesSpawn')
  assert.match(spawnSrc, /if \(typeof dshwBodyDetach === 'function'\) dshwBodyDetach\(this\)/, 'animationend 分支优先 dshwBodyDetach(this)')
  assert.match(spawnSrc, /if \(typeof dshwBodyDetach === 'function'\) dshwBodyDetach\(pel\)/, '兜底定时器分支优先 dshwBodyDetach(pel)')
  assert.match(spawnSrc, /var cap = comboParticleMax\(\)[\s\S]{0,160}?var room = cap - aliveBefore\.length[\s\S]{0,80}?if \(room <= 0\) return 0/, 'comboParticlesSpawn：按 particleCount 上限计算空位，满员返回 0')
  const cleanSrc = extractFunctionBody(code, 'comboCleanup')
  assert.match(cleanSrc, /if \(typeof dshwBodyDetach === 'function'\) dshwBodyDetach\(el\)/, 'comboCleanup 也走 dshwBodyDetach(el) 注销')
})

// ===========================================================================
// 9) 接线回归：pollLastTurn 新 seq 真实调用路径（两处分支）→ turnEnd 状态激活
//    背景：v0.24 初版只在测试里手动 comboStateSet('turnEnd')，pollLastTurn 漏接线，
//    导致「任务结束」表情/粒子在真实轮询里永不触发；这里用真实状态机驱动轮询回归。
// ===========================================================================
test('v0.24 接线：pollLastTurn 新 seq 两处分支真实调用 → turnEnd 状态激活（约 1.6s）', async () => {
  function setup(resp, aligned, seq0) {
    const calls = { emit: [], cost: [], sound: 0, stored: [] }
    const sandbox = {
      console,
      document: { hidden: false },
      drag: { active: false, moved: false },
      bubbleShown: false,
      currentRole: null,
      root: null,
      img: null,
      setTimeout,
      clearTimeout,
      pollLastBusy: false,
      LAST_TURN_URL: 'http://test.local/last-turn.json',
      tokenUsageLastTurn: null,
      tokenUsageAt: Date.now(),
      loadTokenUsage() {},
      lastCostAligned: aligned,
      lastCostSeq: seq0,
      dshwI: {disposed:false},desktopAway:false,
      localStorage: { getItem(){return String(seq0)},setItem(k, v) { calls.stored.push([k, v]) } },
      dshwEmit(ev) { calls.emit.push(String(ev)) },
      showCostBubble(a) { calls.cost.push(a) },
      playTaskEndSound() { calls.sound++ },
      fetch() { return Promise.resolve({ json() { return Promise.resolve(resp) } }) }
    }
    const ctx = vm.createContext(sandbox)
    vm.runInContext(
      RUNTIME_BLOCK + '\n' + extractFunction('notifyTurnOnce') + '\n' + extractFunction('pollLastTurn') +
      '\n;this.__active = comboStatesActive; this.__cleanup = comboCleanup;',
      ctx, { filename: 'v024-poll-vm.js' }
    )
    return { ctx, calls }
  }
  async function settle(ctx) {
    for (let i = 0; i < 50 && ctx.pollLastBusy; i++) await new Promise((r) => setImmediate(r))
    assert.equal(ctx.pollLastBusy, false, '轮询结束应复位 pollLastBusy')
  }

  // 分支 A：首次对齐（lastCostAligned=false），本地记忆 seq=4 < 宿主 seq=9 → 新任务结束
  {
    const { ctx, calls } = setup({ ok: true, seq: 9, turn: 3, amount: 0.5, usage: { input: 1, output: 2, total: 3 } }, false, 4)
    ctx.pollLastTurn()
    assert.equal(ctx.pollLastBusy, true, '发起请求后 pollLastBusy=true')
    await settle(ctx)
    assert.ok(ctx.__active().includes('turnEnd'), '首次对齐分支：新 seq 后 turnEnd 应处于活跃状态，实际 ' + JSON.stringify(plain(ctx.__active())))
    assert.deepEqual(calls.emit, ['turnEnd', 'cost'], '仍按原顺序发 turnEnd / cost 事件')
    assert.equal(calls.sound, 1, '仍播放任务结束音')
    assert.deepEqual(calls.cost, [0.5], '仍显示消耗泡泡')
    ctx.__cleanup()
  }

  // 分支 B：常规轮询（lastCostAligned=true），各分支共用的新 seq 路径
  {
    const { ctx, calls } = setup({ ok: true, seq: 10, turn: 4, amount: 1.25, usage: null }, true, 9)
    ctx.pollLastTurn()
    await settle(ctx)
    assert.ok(ctx.__active().includes('turnEnd'), '常规分支：新 seq 后 turnEnd 应处于活跃状态，实际 ' + JSON.stringify(plain(ctx.__active())))
    assert.deepEqual(calls.emit, ['turnEnd', 'cost'], '常规分支同样发 turnEnd / cost')
    assert.equal(calls.sound, 1)
    ctx.__cleanup()
  }

  // 旧宿主没有通知领取接口，另一窗口已播放时，本窗口仍刷新气泡。
  {
    const {ctx,calls}=setup({ok:true,seq:10,turn:4,amount:1.25},true,9)
    ctx.localStorage.getItem=()=> '10'
    ctx.pollLastTurn()
    await settle(ctx)
    assert.equal(calls.sound,0)
    assert.deepEqual(calls.cost,[1.25])
    ctx.__cleanup()
  }
  // 对照：seq 未增长 → 不触发 turnEnd
  {
    const { ctx, calls } = setup({ ok: true, seq: 10, turn: 4, amount: 1.25 }, true, 10)
    ctx.pollLastTurn()
    await settle(ctx)
    assert.equal(ctx.__active().includes('turnEnd'), false, 'seq 未增长不得触发 turnEnd')
    assert.deepEqual(calls.emit, [], 'seq 未增长不发事件')
    ctx.__cleanup()
  }
})

// ===========================================================================
// 10) v0.24c 评审 P1-1：表情图加载失败（error / 解码尺寸 0）→ 拉黑并回退（下一优先级 / 本体图）
// ===========================================================================
test('v0.24c 状态：表情图加载失败 → 标记坏 URL、让位下一优先级、最终回退本体图；迟到 error 不误伤', () => {
  // —— 静态接线 ——
  assert.match(code, /img\.addEventListener\('error', onRoleImgError\)/, '主 img 注册 error 监听 onRoleImgError')
  assert.ok(extractFunction('onRoleImgError').length > 40, '存在 onRoleImgError 函数')
  assert.match(extractFunction('comboExprApply'), /comboExprBad\[u\]/, 'comboExprApply 跳过已标记的坏 URL')
  assert.match(extractFunction('applyRole'), /comboExprBad = \{\}/, 'applyRole 换图时清空坏 URL 黑名单（新角色/重载可重试）')
  assert.match(code, /var comboExprBad = \{\}/, 'comboExprBad 模块级别名表')

  let src = '/roles/base.png'
  const sets = []
  const img = {
    get src() { return src },
    set src(v) { src = v; sets.push(v) },
    naturalWidth: 0, naturalHeight: 0
  }
  const activeRef = { active: [] }
  const ctx = makeVm(['comboExprApply', 'onRoleImgError', 'comboSetDisplayedImg'], {
    img, comboExprImg: '', comboExprBad: {}, comboBasePending: false,
    comboStatesActive: () => activeRef.active,
    currentRole: {
      url: '/roles/base.png',
      exprUrls: { press: '/expr/press.png', cost: '/expr/cost.png' },
      expressions: { press: { on: true }, cost: { on: true } }
    }
  })
  const setActive = (a) => { activeRef.active = a }
  setActive(['press']); ctx.comboExprApply()
  assert.equal(src, '/expr/press.png', '先按最高优先级设 press 表情图')
  assert.equal(sets.length, 1)
  // 模拟浏览器：press 表情图加载失败 → error 事件 → onRoleImgError
  ctx.onRoleImgError()
  assert.equal(ctx.comboExprBad['/expr/press.png'], true, '坏 URL 记入本次会话黑名单')
  assert.equal(src, '/roles/base.png', '无其它可用表情 → 立即回退角色本体图')
  assert.equal(ctx.comboExprImg, '', '回退后清空当前表情图记录')
  assert.equal(sets.length, 2, '仅两次 src 写入（press 表情 + 本体回退），不反复重设')

  // 坏 URL 已拉黑：之后重复 sync 不再设置 src（idle/bubble 这类长状态也不会卡破图）
  ctx.comboExprApply()
  assert.equal(sets.length, 2, '坏 URL 已拉黑：重复 comboExprApply 不再设置 src')
  assert.equal(src, '/roles/base.png')

  // 还有可用表情：press 坏 + cost 好 → 回退到次优先级 cost 表情
  ctx.comboExprBad = {}
  setActive(['press', 'cost']); ctx.comboExprApply()
  assert.equal(src, '/expr/press.png', '重新尝试 press（新会话/清黑名单）')
  ctx.onRoleImgError()
  assert.equal(src, '/expr/cost.png', 'press 坏 → 让位下一优先级 cost 表情')
  assert.equal(ctx.comboExprBad['/expr/press.png'], true)
  assert.equal(ctx.comboExprBad['/expr/cost.png'], undefined, 'cost 未失败不标记')
  // cost 也坏 → 最终回退本体图
  ctx.onRoleImgError()
  assert.equal(src, '/roles/base.png', 'cost 也失败 → 最终回退本体图')
  assert.equal(ctx.comboExprImg, '', 'comboExprImg 清空')

  // 迟到的旧 error（img.src 已不是 comboExprImg）不应误伤当前状态
  ctx.comboExprBad = {}
  setActive(['cost']); ctx.comboExprImg = ''; src = '/roles/base.png'; sets.length = 0
  ctx.comboExprApply()
  assert.equal(src, '/expr/cost.png')
  src = '/roles/base.png' // 模拟别的加载覆盖了 img.src
  ctx.onRoleImgError()
  assert.equal(ctx.comboExprBad['/expr/cost.png'], undefined, 'img.src 已不是该表情图 → 迟到的 error 不拉黑')
  assert.equal(src, '/roles/base.png', '迟到的 error 不改 img.src')
  assert.equal(sets.length, 1, '迟到的 error 不触发新的 src 写入（仅前面 comboExprApply 设 cost 那一次）')

  // onRoleImgLoad：表情图 "load" 但 naturalWidth/Height=0（解码失败）→ 同样拉黑并回退
  let applied = 0
  const ctx2 = makeVm(['onRoleImgLoad'], {
    img: { naturalWidth: 0, naturalHeight: 0 },
    comboExprImg: '/expr/idle.png',
    comboExprBad: {},
    comboExprApply: () => { applied++ }
  })
  ctx2.onRoleImgLoad()
  assert.equal(ctx2.comboExprBad['/expr/idle.png'], true, 'naturalWidth=0 的表情图也记入黑名单')
  assert.equal(applied, 1, 'naturalWidth=0 时触发 comboExprApply 回退')
})

// ===========================================================================
// 11) v0.24c 评审 P1-2/T2：pollWaitState 真实路径 —— 角色独立 question 覆盖与全局门控
// ===========================================================================
test('v0.24c 音效：pollWaitState 真实路径 —— 独立 question 覆盖（仅 sel 沿用全局音量）与无独立时的全局门控', async () => {
  function runWait(evCfg, roleAudio, pending) {
    const calls = { play: [], show: 0, hide: 0 }
    const sandbox = {
      console,
      document: { hidden: false },
      WAIT_URL: 'http://test.local/wait.json',
      pollWaitBusy: false,
      waitSeenId: '',
      waitPendingId: '',
      waitDismissedId: '',
      waitSessionName: '',
      WAIT_SOUND_KEY: 'dshw-wait-sound',
      localStorage: { getItem() { return '' }, setItem() {} },
      usageSet: { events: { question: evCfg, approval: {} } },
      currentRole: { id: 'r1', audio: roleAudio },
      waitEventCfg(kind) { return sandbox.usageSet.events[kind] || {} },
      showWaitBubble() { calls.show++; return true },
      hideWaitBubble() { calls.hide++ },
      playBindingSound(bind, ev) {
        calls.play.push({
          bind: { on: !!(bind && bind.on), sel: bind && bind.sel },
          ev: { vol: ev && ev.vol, soundOn: ev && ev.soundOn, on: ev && ev.on, sel: ev && ev.sel }
        })
      },
      fetch() { return Promise.resolve({ json() { return Promise.resolve({ ok: true, pending, sessionName: '测试会话' }) } }) }
    }
    const ctx = vm.createContext(sandbox)
    vm.runInContext(
      extractFunction('comboAudio') + '\n' + extractFunction('pollWaitState') + '\n;this.__poll = pollWaitState;',
      ctx, { filename: 'v024-pollwait-vm.js' }
    )
    return { ctx, calls }
  }
  async function settle(ctx) {
    for (let i = 0; i < 50 && ctx.pollWaitBusy; i++) await new Promise((r) => setImmediate(r))
    assert.equal(ctx.pollWaitBusy, false, '轮询结束应复位 pollWaitBusy')
  }

  // A：全局关掉该事件（on:false/soundOn:false），但角色独立 question 存在 → 独立设置视为启用该通道（v0.24c 口径，同 turnCost）
  {
    const { ctx, calls } = runWait({ on: false, bubbleOn: false, soundOn: false, sel: 'frag:global', vol: 0.3 }, { question: { sel: 'frag:mine', vol: 0.8 } }, { kind: 'question', id: 'pA' })
    ctx.__poll(); await settle(ctx)
    assert.equal(calls.play.length, 1, '角色独立 question → 播放一次（绕过全局该事件 on/soundOn）')
    assert.equal(calls.play[0].bind.sel, 'frag:mine', '音效用角色独立 sel')
    assert.equal(calls.play[0].ev.vol, 0.8, '音量用角色独立 vol')
    assert.equal(calls.play[0].ev.soundOn, true)
    assert.equal(calls.show, 0, 'bubbleOn:false → 不冒泡（状态随 showWaitBubble 触发属规格）')
  }

  // B：全局关掉该事件且角色没有独立配置 → 不播
  {
    const { ctx, calls } = runWait({ on: false, soundOn: false, sel: 'frag:global', vol: 0.3 }, null, { kind: 'question', id: 'pB' })
    ctx.__poll(); await settle(ctx)
    assert.equal(calls.play.length, 0, '无独立配置且全局 on:false → 不播')
  }

  // C：角色只设 sel 没设 vol（手改索引等边界）→ 沿用全局该事件音量，不退到每轮消耗/按压音量
  {
    const { ctx, calls } = runWait({ on: true, soundOn: true, sel: 'frag:global', vol: 0.35 }, { question: { sel: 'frag:mine2' } }, { kind: 'question', id: 'pC' })
    ctx.__poll(); await settle(ctx)
    assert.equal(calls.play.length, 1, '仅 sel 独立仍播放')
    assert.equal(calls.play[0].bind.sel, 'frag:mine2', 'sel 用角色独立值')
    assert.equal(calls.play[0].ev.vol, 0.35, '仅 sel 未设 vol → 沿用全局该事件音量')
  }

  // D：无独立配置、全局开启 → 原样走全局 sel/vol
  {
    const { ctx, calls } = runWait({ on: true, soundOn: true, sel: 'frag:global', vol: 0.25 }, null, { kind: 'question', id: 'pD' })
    ctx.__poll(); await settle(ctx)
    assert.equal(calls.play.length, 1, '无独立配置 → 走全局')
    assert.equal(calls.play[0].bind.sel, 'frag:global', '全局 sel 原样')
    assert.equal(calls.play[0].ev.vol, 0.25, '全局 vol 原样')
  }

  // E：全局 soundOn:false（事件自身 soundOn 未设）→ 不播
  {
    const { ctx, calls } = runWait({ on: true, soundOn: false, sel: 'frag:global', vol: 0.25 }, null, { kind: 'question', id: 'pE' })
    ctx.__poll(); await settle(ctx)
    assert.equal(calls.play.length, 0, '无独立配置且事件 soundOn:false → 不播')
  }

  // F：挂起解除 → hideWaitBubble（且不播）
  {
    const { ctx, calls } = runWait({ on: true, sel: 'frag:global', vol: 0.25 }, { question: { sel: 'frag:mine', vol: 0.8 } }, null)
    ctx.__poll(); await settle(ctx)
    assert.equal(calls.play.length, 0, '无挂起不播')
    assert.equal(calls.hide, 1, '无挂起 → hideWaitBubble 收起')
  }
})

// ===========================================================================
// 12) v0.25：粒子层级（front/back/both 随角色保存，默认 both=角色上下层均浮现）
// ===========================================================================
test('v0.25 粒子层级：front/back/both 与角色 expressionLayer；显式 layerOpt 优先、非法值回落 both', () => {
  function run(layerProp, layerOpt) {
    const created = []
    const document = {
      createElement() {
        const el = {
          tagName: 'SPAN', style: { setProperty() {} }, className: '', textContent: '', parentNode: {},
          addEventListener() {}, setAttribute() {}
        }
        created.push(el)
        return el
      }
    }
    const ctx = makeVm(['comboParticlesBurst', 'comboParticlesSpawn', 'comboParticlesAlive', 'comboParticleMax', 'comboParticleNormCount'], {
      document, root: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
      COMBO_PARTICLE_DENSITY_DEFAULT: 3, COMBO_PARTICLE_COUNT_DEFAULT: 10, COMBO_PARTICLE_COUNT_MAX: 24,
      comboParticleSeq: 0,
      dshwBodyAppend() {}, comboParticles: [], currentRole: layerProp === null ? null : { expressionLayer: layerProp }
    })
    const made = ctx.comboParticlesBurst(['A'], layerOpt)
    return {
      made: made,
      front: created.filter((e) => e.className.indexOf('dshwv-emoji-p-front') >= 0).length,
      back: created.filter((e) => e.className.indexOf('dshwv-emoji-p-back') >= 0).length
    }
  }
  let r = run('front')
  assert.ok(r.made >= 3 && r.made <= 5, '仍 3~5 个粒子')
  assert.equal(r.front, r.made, 'expressionLayer=front → 全部上层')
  assert.equal(r.back, 0, 'front 无下层粒子')
  r = run('back')
  assert.equal(r.back, r.made, 'expressionLayer=back → 全部下层')
  assert.equal(r.front, 0, 'back 无上层粒子')
  r = run('both')
  assert.ok(r.front > 0 && r.back > 0, 'both → 上下层都有粒子')
  assert.equal(r.front + r.back, r.made, 'both：每个粒子非 front 即 back')
  r = run('', 'front')
  assert.equal(r.front, r.made, '显式 layerOpt 优先于角色字段')
  r = run('weird')
  assert.ok(r.front > 0 && r.back > 0, '非法 expressionLayer 回落 both')
  r = run(null)
  assert.ok(r.front > 0 && r.back > 0, '无 currentRole 也默认 both')
  // 静态：CSS 层级与默认值
  assert.ok(RAW.includes('.dshwv-emoji-p.dshwv-emoji-p-front{z-index:10000}'), 'front 粒子 z-index 高于角色 root(9999)')
  assert.ok(RAW.includes('.dshwv-emoji-p.dshwv-emoji-p-back{z-index:9998}'), 'back 粒子 z-index 低于角色 root(9999)')
  assert.match(extractFunction('comboParticlesSpawn'), /currentRole && currentRole\.expressionLayer/, 'comboParticlesSpawn 读取 currentRole.expressionLayer（v0.26 从 burst 拆出）')
  assert.match(extractFunction('comboParticlesBurst'), /comboParticlesSpawn\(emojis, layerOpt, 3 \+ Math\.floor\(Math\.random\(\) \* 3\)\)/, 'comboParticlesBurst 仍把 layerOpt 传给 spawn')
})

// ===========================================================================
// 13) v0.25：角色独立「时段切换提示 / 提前提示」音效覆盖（补全全局提示与音效设置的时段切换提示）
// ===========================================================================
test('v0.25 音效：playPeriodTipSound 角色独立 periodSwitch/periodAdvance 覆盖（保留 pt.on 与全局 soundOn 门控）', () => {
  const body = extractFunction('playPeriodTipSound')
  assert.match(body, /comboAudio\(kind === 'advance' \? 'periodAdvance' : 'periodSwitch'\)/, '切换→periodSwitch，提前→periodAdvance')
  function run(roleAudio, pt, kind) {
    const plays = []
    const ctx = makeVm(['comboAudio', 'playPeriodTipSound'], {
      usageSet: { periodTip: pt },
      usagePeriodNorm: (x) => x,
      currentRole: roleAudio ? { audio: roleAudio } : null,
      playBindingSound: (bind, ev) => plays.push({ bind: bind, ev: ev })
    })
    ctx.playPeriodTipSound(kind)
    return plays
  }
  const base = () => ({
    on: true,
    switch: { on: true, soundOn: false, sel: 'frag:g_switch', vol: 0.3 },
    advance: { on: true, soundOn: true, sel: 'frag:g_adv', vol: 0.2 }
  })
  // 角色独立 periodSwitch：绕过该子项 soundOn:false，用角色 sel/vol
  let plays = run({ periodSwitch: { sel: 'frag:r_sw', vol: 0.7 } }, base(), 'switch')
  assert.equal(plays.length, 1, '独立 periodSwitch → 播放')
  assert.equal(plays[0].bind.sel, 'frag:r_sw', '用角色 sel')
  assert.equal(plays[0].ev.vol, 0.7, '用角色 vol')
  // 同配置下 advance 无独立覆盖 → 走全局
  plays = run({ periodSwitch: { sel: 'frag:r_sw', vol: 0.7 } }, base(), 'advance')
  assert.equal(plays.length, 1)
  assert.equal(plays[0].bind.sel, 'frag:g_adv', 'advance 无独立覆盖 → 全局 sel')
  assert.equal(plays[0].ev.vol, 0.2, 'advance 全局 vol')
  // 角色独立 periodAdvance
  plays = run({ periodAdvance: { sel: 'frag:r_ad', vol: 0.9 } }, base(), 'advance')
  assert.equal(plays.length, 1)
  assert.equal(plays[0].bind.sel, 'frag:r_ad')
  assert.equal(plays[0].ev.vol, 0.9)
  // 仅 vol 没 sel：沿用全局该子项 sel + 角色 vol
  plays = run({ periodSwitch: { vol: 0.5 } }, base(), 'switch')
  assert.equal(plays.length, 1, '角色只设 vol 也生效')
  assert.equal(plays[0].bind.sel, 'frag:g_switch', '只设 vol → 沿用全局 sel')
  assert.equal(plays[0].ev.vol, 0.5, '用角色 vol')
  // section 总开关 pt.on=false 仍是门控（即使有独立配置也不响）
  const offPt = base(); offPt.on = false
  plays = run({ periodSwitch: { sel: 'frag:r_sw', vol: 0.7 } }, offPt, 'switch')
  assert.equal(plays.length, 0, '全局时段提示总开关关闭 → 独立配置也不播')
  // open 无音效
  plays = run({ periodSwitch: { sel: 'frag:r_sw', vol: 0.7 } }, base(), 'open')
  assert.equal(plays.length, 0, 'open 提示无音效')
  // 无独立配置且全局 soundOn:false → 不播
  plays = run(null, base(), 'switch')
  assert.equal(plays.length, 0, '无独立配置：全局 soundOn:false → 不播')
  // 无独立配置且全局 soundOn:true → 走全局
  const pt2 = base(); pt2.switch.soundOn = true
  plays = run(null, pt2, 'switch')
  assert.equal(plays.length, 1)
  assert.equal(plays[0].bind.sel, 'frag:g_switch')
})

// ===========================================================================
// 14) v0.26（用户 6/7）：持续粒子 —— 进入即冒 3~5、停留按密度续冒 1、到 cap 暂停、离开停 timer
// ===========================================================================
test('v0.26/v0.27 持续粒子：进入即 burst 3~5 + 按密度每 tick 补一批（上限 1/3，至少 1）；默认密度下能快速补满上限；离开/换状态停 timer', () => {
  const box = makeTimerBox()
  const created = []
  const document = {
    createElement() {
      const el = {
        tagName: 'SPAN', style: { setProperty(k, v) { this[k] = v } }, className: '', textContent: '', parentNode: null,
        _listeners: {}, addEventListener(t, f) { this._listeners[t] = f }, setAttribute() {}
      }
      created.push(el)
      return el
    }
  }
  let activeNow = ['press']
  const ctx = makeVm([
    'comboParticlesSync', 'comboParticlesStop', 'comboParticleStateOf', 'comboParticleSigOf', 'comboScheduleParticleTick',
    'comboParticlesBurst', 'comboParticlesSpawn', 'comboParticlesAlive', 'comboParticleMax', 'comboParticleBatch', 'comboParticleNormDensity',
    'comboParticleNormCount', 'comboParticleIntervalMs', 'comboEmojiList', 'comboEmojiClean'
  ], {
    document, root: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
    COMBO_PARTICLE_DENSITY_DEFAULT: 3, COMBO_PARTICLE_COUNT_DEFAULT: 10, COMBO_PARTICLE_COUNT_MAX: 24,
    COMBO_PARTICLE_INTERVAL: [0, 1400, 1000, 700, 480, 320],
    comboParticleSeq: 0, comboParticleTimer: 0, comboParticleKey: '', comboParticleSig: '', comboParticles: [],
    comboStatesActive: () => activeNow,
    currentRole: {
      id: 'r1', name: '阿鲸', expressionLayer: 'both', particleDensity: 3, particleCount: 10,
      expressions: {
        press: { on: true, emojis: ['😀', '🎉'] },
        cost: { on: true, emojis: ['💰'] },
        bubble: { on: true, emojis: [], imgSrc: 'data:image/png;base64,B' }, // 有图无 emoji
        typing: { on: true, emojis: [] }
      }
    },
    setTimeout: box.setTimeout, clearTimeout: box.clearTimeout,
    dshwBodyAppend: (el) => { el.parentNode = { body: true } },
    dshwBodyDetach: (el) => { el.parentNode = null }
  })
  // 2s 兜底移除定时器（每个粒子一个）与持续 tick 定时器共用同一个 box；用 ms 区分
  const tickEntries = () => Array.from(box.map.entries()).filter(([, t]) => t.ms !== 2000)
  const tickTimers = () => tickEntries().map(([, t]) => t)
  const tickId = () => { const e = tickEntries(); return e.length ? e[0][0] : 0 }
  const fireTick = () => { const id = tickId(); assert.ok(id, '应存在待触发的持续 tick'); return box.fire(id) }

  // 1) 进入 press：立即 burst 3~5 + 排一个密度 3 的 700ms tick
  ctx.comboParticlesSync(['press'])
  assert.equal(ctx.comboParticleKey, 'press', '进入 press → comboParticleKey=press')
  assert.ok(ctx.comboParticleSig, '记录签名 comboParticleSig')
  const initial = ctx.comboParticles.length
  assert.ok(initial >= 3 && initial <= 5, '进入即 burst 3~5 个，实际 ' + initial)
  assert.equal(created.length, initial, 'burst 创建的粒子数 = comboParticles 长度')
  assert.equal(tickEntries().length, 1, '排了 1 个持续 tick 定时器（另每个粒子有 2s 兜底定时器）')
  assert.equal(tickTimers()[0].ms, 700, '密度 3 → 间隔 700ms')
  assert.equal(ctx.comboParticleTimer > 0, true, 'comboParticleTimer 有值')
  assert.equal(box.map.size, initial + 1, 'box 中：每个粒子 2s 兜底 + 1 个 tick')

  // 2) 同一状态重复 sync：key/sig 不变 → 不重复 burst、不重置定时器
  ctx.comboParticlesSync(['press'])
  assert.equal(ctx.comboParticles.length, initial, '同一状态再次 sync 不重复 burst')
  assert.equal(tickEntries().length, 1, '不重复排 timer')

  // 3) 停留期间 tick：每次补一批（v0.27：batch=ceil(count/3)=4，默认不再一个两个地冒），且继续排下一个 tick
  fireTick()
  assert.equal(ctx.comboParticleBatch(), 4, '默认 count=10 → 每 tick 补发一批 4 个（ceil(10/3)）')
  assert.equal(ctx.comboParticles.length, Math.min(initial + 4, 10), '停留 tick → 补发一批（至多 4 个，受上限约束）')
  assert.equal(tickEntries().length, 1, 'tick 后继续排下一个 timer')
  assert.equal(tickTimers()[0].ms, 700, '持续 tick 仍按 700ms')
  assert.equal(ctx.comboParticles.length, created.length, '新增粒子由 spawn 创建')

  // 4) 到上限（particleCount=10）暂停补发：继续 tick 不再新增，但会重排 timer（等旧粒子消失后恢复）
  let guard = 0
  while (ctx.comboParticles.length < 10 && guard++ < 20) fireTick()
  assert.equal(ctx.comboParticles.length, 10, '达到 particleCount=10 上限为止（实际 ' + ctx.comboParticles.length + '）')
  assert.equal(tickEntries().length, 1, '到上限时仍有下一次 tick 定时器（不是永久停）')
  const atCap = ctx.comboParticles.length
  fireTick()
  assert.equal(ctx.comboParticles.length, atCap, '满员时 tick 不补发（spawn 返回 0）')
  assert.equal(tickEntries().length, 1, '满员时 tick 后仍重排 timer')

  // 5) 有旧粒子消失（被 detach）→ 下一次 tick 恢复补发（空位只有 1 → 只补 1）
  ctx.dshwBodyDetach(ctx.comboParticles[0])
  assert.equal(ctx.comboParticlesAlive().length, 9, '移除 1 个后存活 9')
  fireTick()
  assert.equal(ctx.comboParticlesAlive().length, 10, '空位出现后 tick 补 1 → 回到 10')

  // 6) 离开状态（sync 空数组 / 无有效状态）：立刻停 timer、清 key/sig；已有粒子自然播完不强行清空
  ctx.comboParticlesSync([])
  assert.equal(ctx.comboParticleKey, '', '离开 → comboParticleKey 清空')
  assert.equal(ctx.comboParticleSig, '', '离开 → comboParticleSig 清空')
  assert.equal(ctx.comboParticleTimer, 0, '离开 → comboParticleTimer 归 0')
  assert.equal(tickEntries().length, 0, '离开 → clearTimeout（无待触发 tick）')
  assert.equal(ctx.comboParticles.length, 10, '离开不立刻清掉已冒出的粒子（自然播完）')

  // 7) 只有图片/无 emoji 的状态不持续冒；typing emojis=[] 且无图 → 不是有效粒子状态
  ctx.comboParticlesSync(['bubble'])
  assert.equal(ctx.comboParticleKey, '', '有图无 emoji（bubble）→ 不持续冒，不设 key')
  assert.equal(tickEntries().length, 0, 'bubble 不排 timer')
  ctx.comboParticlesSync(['typing'])
  assert.equal(ctx.comboParticleKey, '', 'typing on 但 emojis 空且无图 → 无效，不冒')
  assert.equal(tickEntries().length, 0)

  // 8) 切状态（press → cost）：停旧 timer、为新状态重排 burst + timer
  for (const p of ctx.comboParticles) ctx.dshwBodyDetach(p)
  ctx.comboParticles = []
  activeNow = ['press']
  ctx.comboParticlesSync(['press'])
  const beforeCost = ctx.comboParticles.length
  assert.ok(beforeCost >= 3 && beforeCost <= 5)
  activeNow = ['cost']
  ctx.comboParticlesSync(['cost'])
  assert.equal(ctx.comboParticleKey, 'cost', '切到 cost → key=cost')
  assert.ok(ctx.comboParticles.length > beforeCost, '切状态为新状态再 burst 一簇')
  assert.equal(tickEntries().length, 1, '切状态只保留 1 个新 tick')

  // 9) 密度变化：sig 变化 → 重新 burst + 新间隔（1→1400ms、5→320ms）
  for (const p of ctx.comboParticles) ctx.dshwBodyDetach(p)
  ctx.comboParticles = []
  ctx.currentRole.particleDensity = 1
  ctx.comboParticlesSync(['cost'])
  assert.equal(tickTimers()[0].ms, 1400, '密度 1 → tick 间隔 1400ms')
  assert.match(ctx.comboParticleSig, /\|1\|10$/, 'sig 含密度|数量（…|1|10）')
  const afterD1 = ctx.comboParticles.length
  assert.ok(afterD1 >= 3 && afterD1 <= 5, '密度 1 首次 burst 3~5')
  ctx.currentRole.particleDensity = 5
  ctx.comboParticlesSync(['cost'])
  assert.equal(tickTimers()[0].ms, 320, '密度 5 → tick 间隔 320ms')
  assert.match(ctx.comboParticleSig, /\|5\|10$/, '密度变化 → sig 更新为 5')
  assert.equal(tickEntries().length, 1, '密度变化重排后仍只 1 个 tick')
  assert.ok(ctx.comboParticles.length > afterD1, '密度变化 → sig 变化 → 重新 burst 一簇（新增粒子；受 cap 10 约束）')
  assert.ok(ctx.comboParticles.length <= 10, '密度变化再 burst 后仍不超过 cap 10')

  // 静态：sync 进入→burst+schedule；tick 补一批（comboParticleBatch）并递归排；stop 清 timer/key/sig；tick 判断 key 不符/无 emoji → stop
  const syncSrc = extractFunctionBody(code, 'comboParticlesSync')
  assert.match(syncSrc, /if \(comboParticleKey === cur\.key && comboParticleSig === sig\) return/, '同 key+同 sig → 直接 return（不重复 burst/不重置 timer）')
  assert.match(syncSrc, /comboParticlesBurst\(cur\.emojis\)[\s\S]{0,80}?comboScheduleParticleTick\(\)/, '进入：burst + schedule')
  const schedSrc = extractFunctionBody(code, 'comboScheduleParticleTick')
  assert.match(schedSrc, /comboParticlesSpawn\(cur\.emojis, null, comboParticleBatch\(\)\)[\s\S]{0,80}?comboScheduleParticleTick\(\)/, 'tick：按 comboParticleBatch() 补一批后继续排下一个')
  // v0.27：batch 随数量上限增长（至少 1）；默认 10→4、最大 24→8、最小 1→1
  function batchOf(count) {
    const bctx = makeVm(['comboParticleBatch', 'comboParticleNormCount', 'comboParticleMax'], {
      COMBO_PARTICLE_DENSITY_DEFAULT: 3, COMBO_PARTICLE_COUNT_DEFAULT: 10, COMBO_PARTICLE_COUNT_MAX: 24,
      currentRole: { particleCount: count }
    })
    return bctx.comboParticleBatch()
  }
  assert.equal(batchOf(1), 1, 'count=1 → batch 1')
  assert.equal(batchOf(10), 4, 'count=10 → batch 4')
  assert.equal(batchOf(24), 8, 'count=24 → batch 8')
  assert.match(schedSrc, /if \(!cur\.key \|\| cur\.key !== comboParticleKey \|\| !cur\.emojis\.length\) \{ comboParticlesStop\(\); return \}/, 'tick：状态已变/无 emoji → stop')
  assert.match(schedSrc, /\}, comboParticleIntervalMs\(\)\)/, 'tick 间隔按 comboParticleIntervalMs()')
  assert.match(extractFunctionBody(code, 'comboParticlesStop'), /if \(comboParticleTimer\) \{ try \{ clearTimeout\(comboParticleTimer\) \} catch \(err0\) \{\} comboParticleTimer = 0 \}[\s\S]{0,100}?comboParticleKey = ''[\s\S]{0,60}?comboParticleSig = ''/, 'comboParticlesStop：clearTimeout + 清 key/sig')
  assert.match(extractFunctionBody(code, 'comboCleanup'), /try \{ comboParticlesStop\(\) \} catch \(errP0\) \{\}/, 'comboCleanup 调 comboParticlesStop（卸载清持续 timer）')
})

// ===========================================================================
// 15) v0.26：粒子密度/数量归一、间隔表、spawn 上限与 sig 组成
// ===========================================================================
test('v0.26 粒子密度/数量：norm 1–5/1–24 默认为 3/10、间隔表、spawn 空位上限、sig 组成', () => {
  const created = []
  const document = {
    createElement() {
      const el = { tagName: 'SPAN', style: { setProperty(k, v) { this[k] = v } }, className: '', textContent: '', parentNode: null, addEventListener() {}, setAttribute() {} }
      created.push(el)
      return el
    }
  }
  const names = ['comboParticleNormDensity', 'comboParticleNormCount', 'comboParticleIntervalMs', 'comboParticleMax', 'comboParticleSigOf', 'comboParticlesSpawn', 'comboParticlesAlive', 'comboParticleStateOf', 'comboEmojiList', 'comboEmojiClean']
  const ctx = makeVm(names, {
    document, root: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 60 }) },
    COMBO_PARTICLE_DENSITY_DEFAULT: 3, COMBO_PARTICLE_COUNT_DEFAULT: 10, COMBO_PARTICLE_COUNT_MAX: 24,
    COMBO_PARTICLE_INTERVAL: [0, 1400, 1000, 700, 480, 320],
    comboParticleSeq: 0, comboParticles: [],
    dshwBodyAppend: (el) => { el.parentNode = { body: true } },
    currentRole: { id: 'r1', expressionLayer: 'both', particleDensity: 3, particleCount: 10, expressions: { press: { on: true, emojis: ['A'] }, cost: { on: true, emojis: ['B'] }, approval: { on: false, emojis: ['C'] }, bubble: { on: true, emojis: ['D'], imgSrc: 'data:image/png;base64,B' }, question: { on: true, emojis: [], imgSrc: 'data:image/png;base64,Q' }, typing: { on: true, emojis: [] } } }
  })
  // —— norm：密度 1–5（默认 3）、数量 1–24（默认 10）——
  for (const [v, want] of [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [0, 3], [6, 3], [-1, 3], [99, 3], ['4', 4], ['2.4', 2], ['4.6', 5], ['abc', 3], [null, 3], [undefined, 3], [NaN, 3]]) {
    assert.equal(ctx.comboParticleNormDensity(v), want, `comboParticleNormDensity(${String(v)}) = ${want}`)
  }
  for (const [v, want] of [[1, 1], [10, 10], [24, 24], [0, 10], [25, 10], [-1, 10], [99, 10], ['12', 12], ['9.6', 10], ['24.4', 24], ['abc', 10], [null, 10], [undefined, 10], [NaN, 10]]) {
    assert.equal(ctx.comboParticleNormCount(v), want, `comboParticleNormCount(${String(v)}) = ${want}`)
  }
  // —— 间隔表：密度 1→1400 / 2→1000 / 3→700 / 4→480 / 5→320；非法/缺省→默认 3→700 ——
  const intervals = { 1: 1400, 2: 1000, 3: 700, 4: 480, 5: 320 }
  for (const d of [1, 2, 3, 4, 5]) {
    ctx.currentRole.particleDensity = d
    assert.equal(ctx.comboParticleIntervalMs(), intervals[d], `密度 ${d} → 间隔 ${intervals[d]}ms`)
  }
  ctx.currentRole.particleDensity = 99
  assert.equal(ctx.comboParticleIntervalMs(), 700, '非法密度 → 默认 3 → 700ms')
  ctx.currentRole.particleDensity = undefined
  assert.equal(ctx.comboParticleIntervalMs(), 700, '缺省密度 → 700ms')
  // —— 上限读取 ——
  ctx.currentRole.particleCount = 24; assert.equal(ctx.comboParticleMax(), 24, 'particleCount=24 → 上限 24')
  ctx.currentRole.particleCount = 1; assert.equal(ctx.comboParticleMax(), 1, 'particleCount=1 → 上限 1')
  ctx.currentRole.particleCount = 0; assert.equal(ctx.comboParticleMax(), 10, '非法 particleCount → 默认上限 10')
  ctx.currentRole.particleCount = 10
  // —— sig 组成：id|key|emojis|layer|density|count ——
  ctx.currentRole.expressionLayer = 'both'
  const sig0 = ctx.comboParticleSigOf('press', ['A', 'B'])
  assert.equal(sig0, 'r1|press|A\u0001B|both|3|10', 'sig = 角色id|状态key|emoji列表|层级|密度|数量')
  ctx.currentRole.particleDensity = 5
  assert.notEqual(ctx.comboParticleSigOf('press', ['A', 'B']), sig0, '密度变化 → sig 变化')
  ctx.currentRole.particleDensity = 3
  ctx.currentRole.particleCount = 12
  assert.notEqual(ctx.comboParticleSigOf('press', ['A', 'B']), sig0, '数量变化 → sig 变化')
  ctx.currentRole.particleCount = 10
  ctx.currentRole.expressionLayer = 'front'
  assert.notEqual(ctx.comboParticleSigOf('press', ['A', 'B']), sig0, '层级变化 → sig 变化')
  ctx.currentRole.expressionLayer = 'both'
  ctx.currentRole.id = 'r2'
  assert.notEqual(ctx.comboParticleSigOf('press', ['A', 'B']), sig0, '角色变化 → sig 变化')
  ctx.currentRole.id = 'r1'
  assert.notEqual(ctx.comboParticleSigOf('press', ['A']), sig0, 'emoji 列表变化 → sig 变化')
  assert.notEqual(ctx.comboParticleSigOf('cost', ['A', 'B']), sig0, '状态 key 变化 → sig 变化')
  // —— spawn 空位上限：particleCount=4 ——
  ctx.currentRole.particleCount = 4
  ctx.currentRole.expressionLayer = 'front'
  assert.equal(ctx.comboParticlesSpawn(['A'], null, 3), 3, '上限 4：一次要 3 个 → 生成 3')
  assert.equal(ctx.comboParticlesSpawn(['A'], null, 3), 1, '剩 1 空位：一次要 3 个 → 只生成 1')
  assert.equal(ctx.comboParticlesSpawn(['A'], null, 1), 0, '满员：spawn 返回 0')
  assert.equal(ctx.comboParticlesAlive().length, 4, '共存粒子数 = 上限 4')
  assert.equal(created.length, 4, '实际只创建 4 个 DOM 粒子')
  assert.ok(created.every((el) => el.className === 'dshwv-emoji-p dshwv-emoji-p-front'), 'expressionLayer=front → 全部 front')
  ctx.dshwBodyDetach = (el) => { el.parentNode = null }
  ctx.comboParticles[0].parentNode = null // 模拟一个旧粒子消失
  assert.equal(ctx.comboParticlesAlive().length, 3, '压缩后存活 3')
  assert.equal(ctx.comboParticlesSpawn(['A'], null, 2), 1, '空出 1 位后 spawn 2 → 只补 1')
  assert.equal(ctx.comboParticlesAlive().length, 4, '回到上限')
  // 容错
  assert.equal(ctx.comboParticlesSpawn([], null, 3), 0, '空 emoji 列表 → 0')
  assert.equal(ctx.comboParticlesSpawn(null, null, 3), 0, 'null → 0')
  assert.equal(ctx.comboParticlesSpawn('A', null, 3), 0, '非数组 → 0')
  // —— particleCount=1：burst/spawn 最多只 1 个 ——
  for (const el of ctx.comboParticles) el.parentNode = null
  ctx.comboParticles = []
  ctx.currentRole.particleCount = 1
  ctx.currentRole.expressionLayer = 'back'
  assert.equal(ctx.comboParticlesSpawn(['A'], null, 5), 1, 'cap=1：一次要 5 个 → 只生成 1 个（初始 burst 只 1 个）')
  assert.equal(ctx.comboParticlesSpawn(['A'], null, 1), 0, 'cap=1 满员 → 0')
  assert.equal(ctx.comboParticlesAlive().length, 1, 'cap=1 共存 1 个')
  assert.equal(created[created.length - 1].className, 'dshwv-emoji-p dshwv-emoji-p-back', 'expressionLayer=back → back 层')
  ctx.currentRole.expressionsOn = false
  assert.deepEqual(plain(ctx.comboParticleStateOf(['cost'])),{key:'',emojis:[]})
  ctx.currentRole.expressionsOn = true
  // —— comboParticleStateOf：按传入 active 顺序取第一个 on 且（有图 URL/imgSrc 或 emojis）的状态 ——
  assert.deepEqual(plain(ctx.comboParticleStateOf(['approval', 'cost', 'press'])), { key: 'cost', emojis: ['B'] }, 'on=false 的 approval 被跳过，取 cost')
  assert.deepEqual(plain(ctx.comboParticleStateOf(['bubble', 'typing'])), { key: 'bubble', emojis: ['D'] }, '有图有 emoji 的 bubble 命中')
  assert.deepEqual(plain(ctx.comboParticleStateOf(['typing'])), { key: '', emojis: [] }, 'typing on 但无图无 emoji → 无粒子状态')
  assert.deepEqual(plain(ctx.comboParticleStateOf(['approval'])), { key: '', emojis: [] }, '全部 on=false → 无粒子状态')
  assert.deepEqual(plain(ctx.comboParticleStateOf([])), { key: '', emojis: [] }, '空 active → 无粒子状态')
  assert.deepEqual(plain(ctx.comboParticleStateOf(['typing', 'press'])), { key: 'press', emojis: ['A'] }, '按传入 active 顺序取第一个有效（press）')
  assert.deepEqual(plain(ctx.comboParticleStateOf(['question'])), { key: 'question', emojis: [] }, '有图无 emoji 也视为有效状态（返回空 emojis，由 sync 停持续）')
  // 静态
  const spawnSrc = extractFunctionBody(code, 'comboParticlesSpawn')
  assert.match(spawnSrc, /var cap = comboParticleMax\(\)[\s\S]{0,120}?var room = cap - aliveBefore\.length[\s\S]{0,80}?if \(room <= 0\) return 0[\s\S]{0,120}?var n = Math\.min\(want, room\)/, 'spawn：cap - alive = room；满员 0；生成 min(want, room)')
  assert.match(extractFunctionBody(code, 'comboParticleIntervalMs'), /return COMBO_PARTICLE_INTERVAL\[d\] \|\| 700/, 'interval 表：COMBO_PARTICLE_INTERVAL[d] || 700')
  assert.equal(/var COMBO_PARTICLE_INTERVAL = \[0, 1400, 1000, 700, 480, 320\]/.test(code), true, '密度间隔表固定 [0,1400,1000,700,480,320]')
  assert.equal(/var COMBO_PARTICLE_DENSITY_DEFAULT = 3/.test(code), true, '默认密度 3')
  assert.equal(/var COMBO_PARTICLE_COUNT_DEFAULT = 10/.test(code), true, '默认数量 10')
  assert.equal(/var COMBO_PARTICLE_COUNT_MAX = 24/.test(code), true, '数量上限 24')
})

// ===========================================================================
// 16) v0.26（用户 2/3/4/8）：输入中判定（聊天框自动 typing 1.2s）+ 无操作 keydown/wheel 重置 + idle 输入宽度
// ===========================================================================
test('v0.26 输入中/无操作：dshwIsComposerTarget 只认聊天输入框；keydown/input capture 自动 typing 1200（DSH 输出不算）；任意 keydown/wheel 重置 idle；comboIdleInputFit', () => {
  // —— comboIdleInputFit：1/2/3 位自适应，null 安全 ——
  const fitCtx = makeVm(['comboIdleInputFit'], {})
  for (const [v, want] of [['5', 'calc(1ch + 3px)'], ['12', 'calc(2ch + 3px)'], ['123', 'calc(3ch + 3px)'], ['', 'calc(1ch + 3px)']]) {
    const inp = { value: v, style: {} }
    fitCtx.comboIdleInputFit(inp)
    assert.equal(inp.style.width, want, `comboIdleInputFit(${JSON.stringify(v)}) → ${want}`)
  }
  const nul = { value: null, style: {} }
  fitCtx.comboIdleInputFit(nul)
  assert.equal(nul.style.width, 'calc(1ch + 3px)', 'value=null → 1ch')
  assert.doesNotThrow(() => fitCtx.comboIdleInputFit(null), 'null 输入不抛错')
  assert.match(RAW, /\.dshwv-comboidlemin\{width:calc\(1ch \+ 3px\);min-width:0;/, 'CSS：idle 输入默认 calc(1ch + 3px)（不再固定 30px）')

  // —— dshwIsComposerTarget：只认 composer 区域 / textarea / contenteditable ——
  const ctx = makeVm(['dshwIsComposerTarget'], {})
  const isC = (t) => ctx.dshwIsComposerTarget(t)
  assert.equal(isC({ closest: (sel) => (sel.indexOf('data-composer-input') >= 0 ? {} : null) }), true, 'data-composer-input 内 → 是聊天输入框')
  assert.equal(isC({ closest: (sel) => (sel.indexOf('data-composer-card') >= 0 ? {} : null) }), true, 'data-composer-card 内 → true')
  assert.equal(isC({ closest: (sel) => (sel.indexOf('data-composer-seat') >= 0 ? {} : null) }), true, 'data-composer-seat 内 → true')
  assert.equal(isC({ closest: (sel) => (sel.indexOf('textarea') >= 0 ? {} : null) }), true, 'textarea 后代 → true')
  assert.equal(isC({ closest: (sel) => (sel.indexOf('contenteditable') >= 0 ? {} : null) }), true, 'contenteditable 后代 → true')
  assert.equal(isC({ tagName: 'TEXTAREA' }), true, 'TEXTAREA 本体（无 closest）→ true')
  assert.equal(isC({ tagName: 'DIV', isContentEditable: true }), true, 'isContentEditable=true → true')
  assert.equal(isC({ tagName: 'DIV', closest: () => null, isContentEditable: false }), false, '普通 div → false')
  assert.equal(isC({ tagName: 'BUTTON', closest: () => null }), false, '按钮 → false')
  assert.equal(isC({ tagName: 'INPUT', closest: () => null }), false, '普通 input（非 textarea/composer）→ false')
  assert.equal(isC(null), false, 'null → false')
  assert.equal(isC(undefined), false, 'undefined → false')
  assert.equal(isC({ closest() { throw new Error('bad') } }), false, 'closest 抛错 → 安全 false')
  const composeSrc = extractFunctionBody(code, 'dshwIsComposerTarget')
  assert.match(composeSrc, /if \(t\.closest\) \{[\s\S]{0,140}?t\.closest\('\[data-composer-input\],\[data-composer-card\],\[data-composer-seat\]'\)\) return true[\s\S]{0,140}?t\.closest\('textarea,\[contenteditable="true"\],\[contenteditable=""\]'\)\) return true/, '只认 composer 属性 / textarea / contenteditable 选择器')
  assert.match(composeSrc, /if \(t\.tagName === 'TEXTAREA'\) return true[\s\S]{0,60}?return !!t\.isContentEditable/, '兜底：TEXTAREA / isContentEditable')
  assert.equal(/DSH|pollLastTurn|showWaitBubble/.test(composeSrc), false, '判定不看 DSH 输出/轮询')

  // —— 真实监听器片段（keydown/input/wheel capture）行为：只从 composer keydown/input 触发 typing 1200 ——
  const kdAnchor = code.indexOf("if (dshwIsComposerTarget(e && e.target)) comboStateSet('typing', 1200)")
  assert.ok(kdAnchor > 0, '应能定位 keydown 自动 typing 监听')
  const kdStart = code.lastIndexOf("document.addEventListener('keydown', function (e) {", kdAnchor)
  const kdEnd = code.indexOf('}, true)', kdAnchor) + 8
  const kdSnip = code.slice(kdStart, kdEnd)
  const inAnchor = code.indexOf('if (!dshwIsComposerTarget(t)) return')
  assert.ok(inAnchor > 0, '应能定位 input 自动 typing 监听')
  const inStart = code.lastIndexOf("document.addEventListener('input', function (e) {", inAnchor)
  const inEnd = code.indexOf('}, true)', inAnchor) + 8
  const inSnip = code.slice(inStart, inEnd)
  const whStart = code.indexOf("document.addEventListener('wheel', function () {")
  assert.ok(whStart > 0, '应能定位 wheel 重置 idle 监听')
  const whEnd = code.indexOf('\n', code.indexOf('passive: true })', whStart))
  const whSnip = code.slice(whStart, whEnd)
  const listeners = []
  const touch = { n: 0 }
  const typing = []
  const lctx = vm.createContext({
    console,
    document: { addEventListener: (t, f, c) => listeners.push({ t, f, c }) },
    comboStateIdleAt: 0,
    comboTouchIdle: () => { touch.n++ },
    comboStateSet: (k, ms) => { typing.push([k, ms]) }
  })
  vm.runInContext([extractFunction('dshwIsComposerTarget'), kdSnip, inSnip, whSnip].join('\n'), lctx, { filename: 'v026-listeners.js' })
  assert.deepEqual(listeners.map((l) => l.t), ['keydown', 'input', 'wheel'], '注册 keydown / input / wheel 三个监听')
  assert.ok(listeners.every((l) => l.c === true || l.c.capture === true), '三者都用 capture=true（聊天框在深层 DOM 也能捕获）')
  const composerTarget = { closest: (sel) => (sel.indexOf('data-composer-input') >= 0 ? {} : null) }
  const plainTarget = { tagName: 'DIV', closest: () => null }
  // 任意 keydown 都重置 idle（即使不在聊天框）
  listeners[0].f({ target: plainTarget })
  assert.equal(touch.n, 1, '普通 keydown（非聊天框）也重置无操作计时')
  assert.equal(typing.length, 0, '非聊天框 keydown 不触发「输入中」')
  listeners[0].f({ target: null })
  assert.equal(touch.n, 2, 'keydown target=null 也重置 idle')
  assert.equal(typing.length, 0)
  listeners[0].f({ target: composerTarget })
  assert.equal(touch.n, 3, '聊天框 keydown 重置 idle')
  assert.deepEqual(typing, [['typing', 1200]], '聊天框 keydown → comboStateSet(\'typing\', 1200)')
  // input：只在聊天框内才算
  listeners[1].f({ target: plainTarget })
  assert.equal(touch.n, 3, '非聊天框 input 不重置 idle、不触发 typing')
  assert.equal(typing.length, 1)
  listeners[1].f({ target: null })
  assert.equal(typing.length, 1, 'input target=null 不触发 typing')
  listeners[1].f({ target: composerTarget })
  assert.equal(touch.n, 4, '聊天框 input 重置 idle')
  assert.deepEqual(typing, [['typing', 1200], ['typing', 1200]], '聊天框 input → comboStateSet(\'typing\', 1200)')
  // wheel：只重置 idle
  listeners[2].f({})
  assert.equal(touch.n, 5, 'wheel 重置 idle')
  assert.equal(typing.length, 2, 'wheel 不触发 typing')
  // 静态：keydown 先 touchIdle、再按 target 判定 typing；input 先判定 readonly；仅这两处 1200ms 自动触发
  assert.match(kdSnip, /comboTouchIdle\(\)[\s\S]{0,80}?if \(dshwIsComposerTarget\(e && e\.target\)\) comboStateSet\('typing', 1200\)/, 'keydown：comboTouchIdle() → composer 判定 → typing 1200')
  assert.match(inSnip, /var t = e && e\.target[\s\S]{0,80}?if \(!dshwIsComposerTarget\(t\)\) return[\s\S]{0,80}?comboTouchIdle\(\)[\s\S]{0,60}?comboStateSet\('typing', 1200\)/, 'input：非 composer 直接 return；composer → touchIdle + typing 1200')
  assert.match(whSnip, /comboTouchIdle\(\)[\s\S]{0,30}?\}, \{ capture: true, passive: true \}\)/, 'wheel：仅 comboTouchIdle()')
  assert.equal(countOccurrences(code, "comboStateSet('typing', 1200)"), 2, '自动 typing 1200ms 只来自这两处（keydown/input），DSH 输出/轮询不触发')
  assert.match(code, /triggerTyping: function \(opts\) \{[^\n]*comboStateSet\('typing', \(opts && Number\(opts\.durationMs\)\) \|\| 900\)/, 'MOD triggerTyping API 仍保留（默认 900ms）')
})

// ===========================================================================
// 18) v0.27：换表情不再被本体凸包 clip-path 裁剪；命中图/凸包随显示图切换（表情↔本体）
// ===========================================================================
test('v0.27 表情换皮裁剪修复：换表情先清旧 clip 并按表情图重建命中图/凸包；回本体恢复本体凸包；命中图切换有竞态序号', () => {
  const log = []
  let active = ['typing']
  const img = { _src: '/base.png' }
  Object.defineProperty(img, 'src', {
    configurable: true,
    get() { return this._src },
    set(v) { this._src = v; log.push('src:' + v) }
  })
  let vmRef = null
  const ctx = makeVm(['comboExprApply'], {
    currentRole: {
      id: 'seed', url: '/base.png',
      expressions: { typing: { on: true, imgSrc: '/expr.png', emojis: [] } },
      exprUrls: { typing: '/expr.png' }
    },
    img,
    comboBasePending: false,
    comboExprImg: '', comboExprBad: {}, hitSrc: '/base.png',
    comboStatesActive: () => active,
    applyHitClip: (c) => { log.push('clip:' + c) },
    setupHitTest: (u, keep) => { log.push('hit:' + u + ':' + keep); if (vmRef) vmRef.hitSrc = u },
    // v0.28：换图/回本体走 comboSetDisplayedImg（交叉过渡）；此处只钉住调用顺序，过渡本身由下一个用例验证
    comboSetDisplayedImg: (u, instant) => { img.src = u; log.push('set:' + u + ':' + instant) }
  })
  vmRef = ctx

  // 1) 进入 typing 表情：先清掉本体凸包 clip，再 img.src=表情，再按表情图重建命中图/凸包
  ctx.comboExprApply()
  assert.equal(ctx.comboExprImg, '/expr.png', 'comboExprImg = 表情图')
  assert.equal(img.src, '/expr.png', 'img.src 切到表情图')
  assert.deepEqual(log, ['clip:', 'src:/expr.png', 'set:/expr.png:false', 'hit:/expr.png:true'], '顺序：先清旧 clip（防新表情落在本体透明区被裁）→ 换图（comboSetDisplayedImg 交叉过渡）→ 用表情图重建命中图/凸包')
  assert.equal(ctx.hitSrc, '/expr.png', 'hitSrc 跟随表情图（凸包来自表情图，包含表情全部不透明像素 → 不再裁剪）')

  // 2) 同状态重复 apply：comboExprImg 与 hitSrc 都已是表情图 → 不重设 src、不重建
  log.length = 0
  ctx.comboExprApply()
  assert.deepEqual(log, [], '同表情重复 apply 不重设 src/不重建命中图')

  // 3) 命中图还停在本体（如 applyRole 同 src 重载先重建了本体→然后重套表情）：同 pick 兜底也要切回表情凸包
  ctx.hitSrc = '/base.png'
  log.length = 0
  ctx.comboExprApply()
  assert.deepEqual(log, ['hit:/expr.png:true'], '命中图仍是本体时，同 pick 也补重建为表情图')

  // 4) 离开状态回本体：清 comboExprImg、img.src=本体、并恢复本体凸包（否则命中图/裁剪仍是表情的）
  active = []
  log.length = 0
  ctx.comboExprApply()
  assert.equal(ctx.comboExprImg, '', '离开表情 → comboExprImg 清空')
  assert.equal(img.src, '/base.png', 'img.src 回本体图')
  assert.deepEqual(log, ['src:/base.png', 'set:/base.png:false', 'hit:/base.png:true'], '回本体：交叉过渡换回本体 + 恢复本体图命中图/凸包')
  assert.equal(ctx.hitSrc, '/base.png')

  // 5) 源码钉住：comboExprApply 的换表情/回本体两条路径 + setupHitTest 的序号与「表情激活时不按表情图重测 roleBox」守卫
  const applySrc = extractFunctionBody(code, 'comboExprApply')
  assert.match(applySrc, /applyHitClip\(''\)[\s\S]{0,160}?comboSetDisplayedImg\(pick, instant === true\)[\s\S]{0,120}?setupHitTest\(pick, true\)/, '换表情：清 clip → comboSetDisplayedImg(pick, false)（交叉过渡）→ setupHitTest(表情图)')
  assert.match(applySrc, /comboSetDisplayedImg\(base, instant === true\)/, '回本体：comboSetDisplayedImg(base, false)（交叉过渡）')
  assert.match(applySrc, /setupHitTest\(base, true\)/, '回本体：setupHitTest(本体图)')
  assert.match(applySrc, /if \(hitSrc !== pick\) setupHitTest\(pick, true\)/, '同 pick 但命中图仍是本体时兜底重建')
  const setupSrc = extractFunctionBody(code, 'setupHitTest')
  assert.match(setupSrc, /var mySeq = \+\+hitReqSeq/, 'setupHitTest 递增请求序号')
  assert.match(setupSrc, /if \(mySeq !== hitReqSeq\) return/, '旧 probe 迟到回调被丢弃（换表情/角色快速切换不串图）')
  assert.match(setupSrc, /!\(typeof comboExprImg !== 'undefined' && comboExprImg\)[\s\S]{0,80}?probe\.src === img\.src/, '表情激活时 probe 不按表情图重测 roleBox')
  assert.match(setupSrc, /probe\.onerror = function \(\) \{[\s\S]{0,80}?if \(mySeq !== hitReqSeq\) return/, 'onerror 也做序号守卫')
  const onloadSrc = extractFunctionBody(code, 'onRoleImgLoad')
  assert.match(onloadSrc, /if \(hitSrc !== comboExprImg\) setupHitTest\(comboExprImg, true\)/, 'onRoleImgLoad 表情分支兜底确保命中图对应表情')
  assert.match(code, /if \(typeof comboExprBad !== 'undefined' && comboExprBad && comboExprBad\[u\]\) continue/, '坏表情回退逻辑保留')
  // 注释/语义：命中图来自当前显示图（表情时是表情图），不是固定本体
  const hit = extractFunctionBody(code, 'applyHitClip')
  assert.match(hit, /hitShape\.setAttribute\('d'/, '轮廓只应用到独立的命中层')
  assert.doesNotMatch(hit, /img\.style\.(?:clipPath|webkitClipPath)/, '表情图本身不能被裁剪')
})

// ===========================================================================
// 19) v0.28：不同表情过渡时加交叉过渡（旧图叠层盖在上层 240ms 淡出、主图立即换新）
// ===========================================================================
test('v0.28 表情交叉过渡：换图时旧图叠层显示在上层 240ms 淡出、主图立即换新；快速连切重置旧图；同图不重播；换角色/卸载取消；不参与命中/裁剪', () => {
  const box = makeTimerBox()
  const log = []
  const img = { _src: '/base.png' }
  Object.defineProperty(img, 'src', {
    configurable: true,
    get() { return this._src },
    set(v) { this._src = v; log.push('main:' + v) }
  })
  const ghost = { src: '', parentNode: { body: true }, style: {} }
  Object.defineProperty(ghost, 'offsetWidth', { configurable: true, get() { log.push('reflow'); return 0 } })
  const ctx = makeVm(['comboSetDisplayedImg', 'comboXfadeCancel'], {
    img, imgXfade: ghost, COMBO_EXPR_XFADE_MS: 240, comboXfadeSeq: 0, comboXfadeTimer: 0,
    setTimeout: box.setTimeout, clearTimeout: box.clearTimeout,
    document: { createElement: () => ({ href: '' }) }
  })
  const timers = () => Array.from(box.map.entries())
  const fireOnly = () => { const e = timers(); assert.equal(e.length, 1, '应恰有 1 个过渡清理定时器'); return box.fire(e[0][0]) }

  // 1) 本体 → 表情1：旧图（/base.png）放到叠层、主图立即换 /expr1，叠层 240ms 淡出
  log.length = 0
  ctx.comboSetDisplayedImg('/expr1')
  assert.equal(ghost.src, '/base.png', '叠层 src = 当前正显示的旧图（换图前的主 img）')
  assert.equal(img.src, '/expr1', '主 img 立即换新图')
  assert.equal(ghost.style.display, 'block', '过渡期间叠层显示')
  assert.equal(ghost.style.opacity, '0', '叠层向 0 淡出（起始 opacity=1 已设置并强制回流）')
  assert.match(String(ghost.style.transition), /opacity 0\.24s ease/, 'opacity 过渡 240ms（0.24s）')
  assert.ok(log.indexOf('reflow') >= 0 && log.indexOf('main:/expr1') > log.indexOf('reflow'), '先把旧图叠层显示并回流，再换主图（保证旧图先出现）')
  assert.equal(timers().length, 1, '登记 1 个清理定时器')
  assert.equal(timers()[0][1].ms, 320, '清理定时器 240+80=320ms 兜底')
  // 定时器触发前：叠层仍在（淡出中），主图已是新图
  assert.equal(ghost.style.display, 'block', '240ms 过渡期间叠层保持可见')
  fireOnly()
  assert.equal(ghost.style.display, 'none', '过渡结束 → 叠层隐藏')
  assert.equal(ghost.style.opacity, '0')
  assert.equal(ghost.style.transition, 'none', '隐藏时去掉过渡')
  assert.equal(img.src, '/expr1', '主图保持新图')
  assert.equal(ctx.comboXfadeTimer, 0, '清理后 timer 归 0')
  assert.equal(timers().length, 0)

  // 2) 快速连切（上一次还在淡出就切下一个）：旧图叠层 = 上一次的新图（当前主图），旧定时器被清、只留 1 个新定时器
  ctx.comboSetDisplayedImg('/expr2')
  assert.equal(ghost.src, '/expr1', '第二次过渡：叠层旧图 = /expr1')
  assert.equal(img.src, '/expr2')
  assert.equal(timers().length, 1)
  ctx.comboSetDisplayedImg('/expr3')
  assert.equal(ghost.src, '/expr2', '快速连切：叠层旧图 = 当前主图 /expr2（重置上一次淡出）')
  assert.equal(img.src, '/expr3')
  assert.equal(timers().length, 1, '旧定时器被清除，只保留最新 1 个')
  fireOnly()
  assert.equal(ghost.style.display, 'none')
  assert.equal(img.src, '/expr3')

  // 3) 同图不重播：目标 URL 与当前主图相同 → 不显示叠层/不排定时器/不重设 src
  log.length = 0
  ctx.comboSetDisplayedImg('/expr3')
  assert.deepEqual(log, [], '同 URL 不重设 img.src、不触发过渡')
  assert.equal(timers().length, 0)
  assert.equal(ghost.style.display, 'none')

  // 4) 回本体同样交叉过渡（旧表情淡出、本体在下方透出）
  ctx.comboSetDisplayedImg('/base.png')
  assert.equal(ghost.src, '/expr3', '回本体：叠层旧图 = 旧表情 /expr3')
  assert.equal(img.src, '/base.png')
  assert.equal(timers().length, 1)
  fireOnly()

  // 5) instant=true：直接换图（不显示叠层、不排定时器）；取消（换角色/卸载）清 timer 并隐藏叠层
  ctx.comboSetDisplayedImg('/expr4')
  assert.equal(timers().length, 1)
  ctx.comboSetDisplayedImg('/base.png', true)
  assert.equal(img.src, '/base.png', 'instant：直接换图')
  assert.equal(ghost.style.display, 'none', 'instant：隐藏叠层')
  assert.equal(timers().length, 0, 'instant：清掉未完成过渡定时器')
  ctx.comboSetDisplayedImg('/expr5')
  assert.equal(timers().length, 1)
  ctx.comboXfadeCancel()
  assert.equal(ghost.style.display, 'none', 'comboXfadeCancel：隐藏叠层')
  assert.equal(timers().length, 0, 'comboXfadeCancel：清定时器')
  assert.equal(img.src, '/expr5', '取消过渡不改主图')
  assert.equal(ctx.comboXfadeTimer, 0)

  // 6) 静态：DOM 顺序 / 类 / CSS / 调用点 / 不参与命中与裁剪
  assert.match(code, /body\.appendChild\(img\)\s*\n\s*body\.appendChild\(hitLayer\)\s*\n\s*body\.appendChild\(imgXfade\)\s*\n\s*body\.appendChild\(bubbleBox\)/, '叠层 DOM 在 img 之后、泡泡之前（盖在主图上、泡泡下）')
  assert.match(code, /imgXfade\.className = 'dshwv-img dshwv-img-xfade'/, '叠层复用 .dshwv-img（同尺寸/同 object-fit/同翻转镜像）+ .dshwv-img-xfade')
  assert.match(RAW, /\.dshwv-img\.dshwv-img-xfade\{[^}]*pointer-events:none !important[^}]*opacity:0[^}]*display:none[^}]*z-index:1[^}]*transition:opacity \.24s ease,transform \.3s ease/, '叠层 CSS：不接指针、初始隐藏、z-index 1、240ms opacity 过渡')
  const helperSrc = extractFunctionBody(code, 'comboSetDisplayedImg')
  assert.equal(/clipPath|clip-path/.test(helperSrc), false, '叠层/过渡逻辑不设 clip-path（旧图完整显示）')
  assert.match(helperSrc, /ghost\.src = cur/, '叠层 src = 当前显示的旧图（img.src）')
  assert.match(helperSrc, /img\.src = target/, '主图立即换新图')
  assert.match(helperSrc, /COMBO_EXPR_XFADE_MS \+ 80/, '清理定时器 = 240+80ms 兜底')
  const exprSrc = extractFunctionBody(code, 'comboExprApply')
  assert.match(exprSrc, /comboSetDisplayedImg\(base, instant === true\)/, '回本体走交叉过渡')
  assert.match(exprSrc, /comboSetDisplayedImg\(pick, instant === true\)/, '换表情走交叉过渡')
  const applySrc = extractFunctionBody(code, 'applyRole')
  assert.match(applySrc, /comboXfadeCancel\(\)[\s\S]*?startRoleEntry\([\s\S]*?img\.src = url/, 'applyRole 换角色前先取消叠层（不把旧角色残影带过去）')
  assert.match(extractFunctionBody(code, 'comboCleanup'), /comboXfadeCancel\(\)/, 'comboCleanup 清理过渡定时器/叠层')
  assert.equal(/imgXfade\.addEventListener|imgXfade\.onload|imgXfade\.onerror/.test(code), false, '叠层不挂 load/error/事件（不触发 onRoleImgLoad / 不参与命中）')
  assert.equal(countOccurrences(code, "var imgXfade = document.createElement('img')"), 1, '叠层只创建一次（imgXfade）')
})

test('切入从旧表情出发，动画与主图均就绪后只匹配最新状态，不额外轻按', () => {
  const timers = makeTimerBox()
  const frames = [], swaps = [], presses = []
  const img = {src:'old-bubble', naturalWidth:610, naturalHeight:610, complete:false}
  let active = ['bubble']
  const el = () => ({
    style:{}, setAttribute(){}, appendChild(){}, naturalWidth:610, complete:true,
    getContext() { return {drawImage(image){ frames.push(image.src) }} }
  })
  const ctx = makeVm(['roleLinesPool','applyRole','startRoleEntry','onRoleImgLoad','comboExprApply'], {
    roleLinesCfg: { enabled: false },
    img, document:{createElement:el}, window:{whalePet:true,dispatchEvent(){}}, CustomEvent:function(){},
    body:{classList:{add(){},remove(){}}, insertBefore(){}, animate(){}, clientWidth:100, clientHeight:100},
    ...timers, currentRole:{id:'old'}, roleNormRecord:r=>r, desktopAway:false,
    pressSpring:null, roleEntryCancel:null, comboExprImg:'old-bubble', comboBasePending:false,
    comboExprBad:{}, comboExprPressTimer:0, comboStatesActive:()=>active, comboStatesSync:()=>ctx.comboExprApply(),
    comboExpressionChanged:key=>presses.push(key), comboSetDisplayedImg:(url,instant)=>{swaps.push([url,instant]);img.src=url},
    ROLE_BOX_MAX:610, bubbleBox:{}, renderRoleEntry(){}, setRoleBtnText(){}, setupHitTest(){},
    applyPetLayout(){}, fitRoleBox:()=>({w:610,h:610}), closeRolePanel(){}, renderRolePanel(){}, comboTouchIdle(){}
  })
  function select(id) {
    ctx.applyRole({id,url:id,entry:{effect:'jelly'},expressions:{bubble:{on:true},typing:{on:true}},
      exprUrls:{bubble:id+'-bubble',typing:id+'-typing'}})
  }
  select('first')
  assert.deepEqual(frames,['old-bubble'])
  ctx.onRoleImgLoad()
  assert.deepEqual(swaps,[['first-bubble',true]])
  active = ['typing']
  ctx.comboExprApply()
  assert.deepEqual(swaps.at(-1),['first-typing',true])
  timers.fire([...timers.map.keys()][0])
  assert.deepEqual(swaps,[['first-bubble',true],['first-typing',true]])
  select('second')
  const stale = ctx.roleEntryCancel
  select('last')
  stale()
  timers.fire([...timers.map.keys()][0])
  assert.equal(swaps.length,2, '主图未到时仍需等待')
  active = ['bubble']
  ctx.onRoleImgLoad()
  assert.deepEqual(swaps,[['first-bubble',true],['first-typing',true],['last-bubble',true]])
  assert.deepEqual(presses,[])
  active = []
  ctx.comboExprApply()
  assert.deepEqual(swaps.at(-1),['last',false])
  assert.deepEqual(presses,[''], '正常状态变化仍有轻按')
  active=['typing']
  select('expire')
  active=[]
  ctx.onRoleImgLoad()
  assert.equal(img.src,'expire','切入期间到期的表情不能重播')
  ctx.roleEntryCancel()
  active=['cost']
  select('no-match')
  ctx.onRoleImgLoad()
  assert.equal(img.src,'no-match','没有匹配表情直接显示主图')
  ctx.roleEntryCancel()
  assert.equal(presses.length,1)
})

await run({ name: 'v024-runtime' })
