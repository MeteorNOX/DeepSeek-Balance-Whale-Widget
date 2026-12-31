// lib/config.mjs —— 配置 schema / 默认值 / 归一化与合并（供 index.js 与 migrate.mjs 复用）。
// 设计原则（重构契约 ARCHITECTURE.md §3）：
//   · 归一化 = 补默认值 + 基本类型/范围校验，**绝不丢弃未知字段**（顶层与已知嵌套对象内都保留）；
//   · 合并 = 深合并（patch 覆盖 current；数组整体替换；未知字段保留），**不修改入参**；
//   · 本模块纯函数、无 fs/网络依赖，可独立单测（tests/host-config.test.mjs）。

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

function deepMerge(base, patch) {
  if (!isObj(base) || !isObj(patch)) return patch === undefined ? clone(base) : clone(patch)
  const out = clone(base)
  for (const k of Object.keys(patch)) {
    const pv = patch[k]
    if (pv === undefined) continue
    if (isObj(pv) && isObj(out[k])) out[k] = deepMerge(out[k], pv)
    else out[k] = clone(pv)
  }
  return out
}

function numOr(v, dflt) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return dflt
}
function boolOr(v, dflt) {
  return typeof v === 'boolean' ? v : dflt
}

/* ============================== size ============================== */

export const SIZE_DEFAULTS = {
  scale: 1,
  sound: true,
  vol: 0.05,
  soundSet: 'duck',
  usageMode: 'ledger',
  peakMode: 'default',
  bubbleOn: true,
  pressOn: true,
  turnCostOn: true,
  turnCostCloseMs: 0,
  scrollGapOn: false,
  scrollGapPx: 17,
  menuBtnHide: false,
  opacity: 1,
  durationDefaultMs: 5000,
  mods: { enabled: { 'typing-hands': true, 'desktop-mode': true, 'audio-beat': false }, settings: {} },
}

export const SIZE_PATCH_KEYS = Object.keys(SIZE_DEFAULTS)

function normalizeMods(raw) {
  const m = isObj(raw) ? clone(raw) : {}
  m.enabled = { ...SIZE_DEFAULTS.mods.enabled, ...(isObj(m.enabled) ? m.enabled : {}) }
  if (!isObj(m.settings)) m.settings = {}
  return m
}

export function normalizeSizeConfig(raw) {
  const src = isObj(raw) ? clone(raw) : {}
  const out = { ...src }
  out.scale = numOr(src.scale, SIZE_DEFAULTS.scale)
  out.sound = boolOr(src.sound, SIZE_DEFAULTS.sound)
  out.vol = numOr(src.vol, SIZE_DEFAULTS.vol)
  out.soundSet = typeof src.soundSet === 'string' && src.soundSet ? src.soundSet : SIZE_DEFAULTS.soundSet
  out.usageMode = 'ledger' // 小鲸鱼记账为唯一记账方式（沿用旧行为）
  out.peakMode = src.peakMode === 'liangwen' || src.peakMode === 'qiangqiang' ? src.peakMode : 'default'
  out.bubbleOn = boolOr(src.bubbleOn, SIZE_DEFAULTS.bubbleOn)
  out.pressOn = boolOr(src.pressOn, SIZE_DEFAULTS.pressOn)
  out.turnCostOn = boolOr(src.turnCostOn, SIZE_DEFAULTS.turnCostOn)
  out.turnCostCloseMs = numOr(src.turnCostCloseMs, SIZE_DEFAULTS.turnCostCloseMs)
  out.scrollGapOn = boolOr(src.scrollGapOn, SIZE_DEFAULTS.scrollGapOn)
  out.scrollGapPx = typeof src.scrollGapPx === 'number' && Number.isFinite(src.scrollGapPx)
    ? Math.round(src.scrollGapPx) : SIZE_DEFAULTS.scrollGapPx
  out.menuBtnHide = boolOr(src.menuBtnHide, SIZE_DEFAULTS.menuBtnHide)
  // opacity：0.2–1.0；非数字/NaN 回落默认 1
  let op = numOr(src.opacity, SIZE_DEFAULTS.opacity)
  if (op < 0.2) op = 0.2
  if (op > 1) op = 1
  out.opacity = op
  // durationDefaultMs：≥0；0 = 常驻默认；负数夹到 0
  let dur = numOr(src.durationDefaultMs, SIZE_DEFAULTS.durationDefaultMs)
  if (dur < 0) dur = 0
  out.durationDefaultMs = dur
  out.mods = normalizeMods(src.mods)
  // codexStatsOn 等未知/历史键保留原值（不再使用但不删）
  return out
}

export function mergeSizeConfig(current, patch) {
  const cur = isObj(current) ? current : {}
  const p = isObj(patch) ? clone(patch) : {}
  // 只把「已知字段 + mods」的补丁叠到 current 上；未知顶层/嵌套键保留（deepMerge 会带上 patch 的新未知键）
  return normalizeSizeConfig(deepMerge(cur, p))
}

/* ============================== bubble ============================== */

export function normalizeBubbleConfig(raw) {
  const src = isObj(raw) ? clone(raw) : {}
  const out = { ...src }
  out.v = 2
  out.items = Array.isArray(src.items) ? clone(src.items) : []
  out.lib = Array.isArray(src.lib) ? clone(src.lib) : []
  // 其余字段（frames/defaultFrameId/tapAdvance/未知顶层字段/旧随机结构/任意数量 choice options）
  // 一律深透传：不做截断、不改写模块内容。
  return out
}

export function mergeBubbleConfig(current, patch) {
  const cur = isObj(current) ? current : {}
  const p = isObj(patch) ? clone(patch) : {}
  const out = deepMerge(cur, p)
  out.v = 2
  if (p.items !== undefined) out.items = Array.isArray(p.items) ? clone(p.items) : (Array.isArray(cur.items) ? clone(cur.items) : [])
  else out.items = Array.isArray(cur.items) ? clone(cur.items) : []
  if (p.lib !== undefined) out.lib = Array.isArray(p.lib) ? clone(p.lib) : (Array.isArray(cur.lib) ? clone(cur.lib) : [])
  else out.lib = Array.isArray(cur.lib) ? clone(cur.lib) : []
  return normalizeBubbleConfig(out)
}

/* ============================== API models ============================== */

const API_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
const API_BODY_TYPES = new Set(['json', 'form', 'raw', 'none'])

function normHttpMethod(v) {
  const m = String(v == null ? '' : v).trim().toUpperCase()
  return API_METHODS.has(m) ? m : 'GET'
}

function normHeaderList(list) {
  const out = []
  if (!Array.isArray(list)) return out
  for (const h of list) {
    if (!isObj(h)) continue
    const row = clone(h)
    row.name = String(h.name == null ? '' : h.name).trim().slice(0, 128)
    row.value = String(h.value == null ? '' : h.value).slice(0, 4000)
    if (!row.name) continue
    out.push(row)
    if (out.length >= 40) break
  }
  return out
}

function normQueryList(list) {
  const out = []
  if (!Array.isArray(list)) return out
  for (const q of list) {
    if (!isObj(q)) continue
    const row = clone(q)
    row.name = String(q.name == null ? '' : q.name).trim().slice(0, 128)
    row.value = String(q.value == null ? '' : q.value).slice(0, 4000)
    if (!row.name) continue
    out.push(row)
    if (out.length >= 40) break
  }
  return out
}

// 归一化 request：保留未知字段；缺省补默认。注意 sendCredentials：
//   · 显式布尔值 → 采用；
//   · 缺省且 derivedFromLegacy=true（由旧 balance 配置自动推导）→ 保持 undefined（运行时走旧目的地白名单判定）；
//   · 其余缺省 → false（安全默认：不把凭据发给自定义地址）。
export function normalizeApiRequest(raw) {
  const src = isObj(raw) ? clone(raw) : {}
  const out = { ...src }
  out.method = normHttpMethod(src.method)
  out.url = String(src.url == null ? '' : src.url).trim().slice(0, 2000)
  out.headers = normHeaderList(src.headers)
  out.query = normQueryList(src.query)
  const hasBody = src.body !== undefined && src.body !== null && src.body !== ''
  out.bodyType = API_BODY_TYPES.has(String(src.bodyType)) ? String(src.bodyType) : (hasBody ? 'json' : 'none')
  out.body = (src.body === undefined || src.body === null) ? '' : clone(src.body)
  const tmo = Number(src.timeoutMs)
  out.timeoutMs = Number.isFinite(tmo) && tmo > 0 ? Math.min(120000, Math.max(100, Math.round(tmo))) : 15000
  if (typeof src.sendCredentials === 'boolean') out.sendCredentials = src.sendCredentials
  else if (src.derivedFromLegacy === true) delete out.sendCredentials
  else out.sendCredentials = false
  out.redirect = 'error' // 固定：拒绝重定向（#307）
  return out
}

export function normalizeApiResponse(raw) {
  const src = isObj(raw) ? clone(raw) : {}
  const out = { ...src }
  for (const k of ['balance', 'currency', 'items', 'itemBalance', 'itemCurrency', 'total', 'used']) {
    if (src[k] !== undefined) out[k] = String(src[k] == null ? '' : src[k]).slice(0, 300)
  }
  if (out.items) {
    if (!out.itemBalance) out.itemBalance = 'balance'
    if (!out.itemCurrency) out.itemCurrency = 'currency'
  }
  if (src.scale !== undefined) {
    const s = Number(src.scale)
    if (Number.isFinite(s) && s !== 0) out.scale = s
    else delete out.scale
  }
  return out
}

export function normalizeApiModel(raw) {
  const src = isObj(raw) ? clone(raw) : {}
  const out = { ...src }
  if (src.id !== undefined) out.id = String(src.id)
  if (src.name !== undefined) out.name = String(src.name)
  if (src.provider !== undefined) out.provider = String(src.provider)
  if (src.currency !== undefined) out.currency = String(src.currency).toUpperCase().slice(0, 8)
  if (isObj(src.request)) out.request = normalizeApiRequest(src.request)
  if (isObj(src.response)) out.response = normalizeApiResponse(src.response)
  return out
}

export function normalizeApiRegistry(raw) {
  const src = isObj(raw) ? clone(raw) : {}
  const out = { ...src }
  out.models = Array.isArray(src.models) ? src.models.filter((m) => isObj(m)).map((m) => normalizeApiModel(m)) : []
  out.usage = isObj(src.usage) ? clone(src.usage) : {}
  if (src.version === undefined) out.version = 1
  return out
}

export function mergeApiModel(current, patch) {
  const cur = isObj(current) ? current : {}
  const p = isObj(patch) ? clone(patch) : {}
  const out = deepMerge(cur, p)
  if (isObj(out.request)) out.request = normalizeApiRequest(out.request)
  if (isObj(out.response)) out.response = normalizeApiResponse(out.response)
  return out
}

/* ============================== usage settings ============================== */

export const USAGE_SETTINGS_DEFAULTS = {
  networkClock: true, clockProbe: false,
  taskEnd: { on: true, sel: 'frag:cost_a' },
  subagent: { mute: true },
  wait: { charClose: true },
  autoRefreshTip: false,
  events: {
    press: { vol: 0.05 },
    taskEnd: { on: true, soundOn: true, sel: 'frag:cost_a', vol: 1, autoClose: true, ttlSec: 3, bubbleOn: true },
    turnCost: { on: true, soundOn: false, sel: 'frag:cost_a', vol: 1, volSet: false, bubbleOn: true, systemNotify: true },
    // 统一「泡泡自动关闭」控件：提问/授权默认关闭（autoClose=false，等待泡泡常驻）；ttlSet=false 表示
    // 尚未由新控件保存过（旧数据缺 ttlSet 时补 false；读取侧据此把旧 autoClose=true 按关闭处理）。
    question: { on: true, soundOn: true, sel: 'frag:ask_a', vol: 1, autoClose: false, ttlSec: 180, ttlSet: false, bubbleOn: true },
    approval: { on: true, soundOn: true, sel: 'frag:approve_a', vol: 1, autoClose: false, ttlSec: 180, ttlSet: false, bubbleOn: true },
  },
  alert: { on: true, below: 5, autoClose: true, ttlSec: 6 },
  budget: { on: true, amount: 10, autoClose: true, ttlSec: 6 },
  turnCost: { vol: 1, volSet: false, bubbleOn: true },
  // v0.6：时段切换提示（与宿主 usageSettingsDefaults().periodTip 逐字段一致）
  periodTip: {
    on: true,
    // 每项各带 autoClose + ttlSec（统一「泡泡自动关闭」控件）：默认开、6.5 秒（= 6500ms，前端按整秒显示 7 秒）
    switch: { on: true, soundOn: true, sel: 'frag:period_a', vol: 1, frameId: '', autoClose: true, ttlSec: 7 },
    advance: { on: true, soundOn: true, sel: 'frag:period_a', vol: 1, minutes: [10, 5, 3, 1], frameId: '', autoClose: true, ttlSec: 30 },
    open: { on: false, frameId: '', autoClose: true, ttlSec: 30 },
  },
}

export function mergeUsageSettings(current, patch) {
  const cur = isObj(current) ? current : {}
  const p = isObj(patch) ? patch : {}
  return deepMerge(cur, p)
}

export function normalizeUsageSettings(raw) {
  // 默认值打底，存值覆盖；未知字段保留
  return deepMerge(USAGE_SETTINGS_DEFAULTS, isObj(raw) ? raw : {})
}

/* ============================== legacy model derivation ============================== */

// 旧模型是否带「旧 balance 配置」（决定运行时是否走旧取数链路）
export function hasLegacyBalanceConfig(model) {
  if (!isObj(model) || !isObj(model.balance)) return false
  const b = model.balance
  if (typeof b.url === 'string' && b.url.trim()) return true
  if (isObj(b.json) && Object.keys(b.json).some((k) => b.json[k])) return true
  if (isObj(b.usage) && typeof b.usage.url === 'string' && b.usage.url.trim()) return true
  return false
}

// 显式 request = 非空 url 且不是由旧 balance 配置自动推导的
export function isExplicitRequestModel(model) {
  if (!isObj(model) || !isObj(model.request)) return false
  if (model.request.derivedFromLegacy === true) return false
  return String(model.request.url || '').trim().length > 0
}

// 把旧 auth 字符串（'Bearer {key}' / 'x-api-key:{key};anthropic-version:…'）转成新 headers 列表（保留 {{key}} 模板）
export function legacyAuthHeaders(auth) {
  const out = []
  let raw = String(auth == null ? 'Bearer {key}' : auth)
  if (raw.length > 2000) raw = raw.slice(0, 2000)
  for (const seg of raw.split(';')) {
    const s = seg.trim()
    if (!s) continue
    const i = s.indexOf(':')
    if (i === 0) continue
    const name = (i > 0 ? s.slice(0, i) : 'Authorization').trim()
    let value = (i > 0 ? s.slice(i + 1) : s).trim()
    if (!name || !value || value.length > 1000) continue
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue
    if (['host', 'content-length', 'connection', 'transfer-encoding', 'te', 'upgrade', 'cookie', 'proxy-authorization', 'proxy-connection', 'keep-alive'].includes(name.toLowerCase())) continue
    value = value.replace(/\{key\}/g, '{{key}}').slice(0, 1000)
    out.push({ name, value })
    if (out.length >= 10) break
  }
  return out
}

function legacyPlaceholders(s) {
  return String(s == null ? '' : s)
    .replace(/\{key\}/g, '{{key}}')
    .replace(/\{base\}/g, '{{baseUrl}}')
}

// 旧模型 → 默认 request（GET amount.url + auth 头；保留 {{baseUrl}}/{{key}} 模板；带 derivedFromLegacy 标记）。
export function deriveLegacyRequest(model) {
  const m = isObj(model) ? model : {}
  const b = isObj(m.balance) ? m.balance : {}
  const q = isObj(m.quota) ? m.quota : {}
  const src = (typeof b.url === 'string' && b.url.trim()) ? b : q
  const url = legacyPlaceholders(String(src.url || '').trim())
  const auth = typeof src.auth === 'string' ? src.auth : (src === b ? (m.keyRef ? 'Bearer {key}' : '') : '')
  const headers = auth === '' ? [] : legacyAuthHeaders(auth)
  const bodyRaw = src.body !== undefined && src.body !== null && String(src.body) !== '' ? legacyPlaceholders(String(src.body)) : ''
  const request = {
    method: normHttpMethod(src.method),
    url,
    headers,
    query: [],
    bodyType: bodyRaw ? 'json' : 'none',
    body: bodyRaw,
    timeoutMs: 15000,
    redirect: 'error',
    derivedFromLegacy: true,
  }
  return request
}

// 旧模型 → 默认 response（由 balance.json 字段路径推导；保留 total/used 以便旧口径 total-used 仍成立）。
export function deriveLegacyResponse(model) {
  const m = isObj(model) ? model : {}
  const b = isObj(m.balance) ? m.balance : {}
  const j = isObj(b.json) ? b.json : {}
  const remaining = String(j.remaining || '').slice(0, 300)
  const total = String(j.total || '').slice(0, 300)
  const used = String(j.used || '').slice(0, 300)
  const out = {
    balance: remaining || '',
    currency: '',
  }
  if (j.scale != null) out.scale = j.scale
  if (!remaining && total) {
    out.total = total
    out.used = used || ''
  }
  // DeepSeek 旧响应：balance_infos[] 多币种
  if (remaining.startsWith('balance_infos')) {
    out.items = 'balance_infos'
    out.itemBalance = 'total_balance'
    out.itemCurrency = 'currency'
    out.currency = 'balance_infos[0].currency'
  }
  return out
}

// 读取展示用：没有显式 request/response 时给出推导结果（不写回注册表）。
export function derivedRequestForDisplay(model) {
  if (isExplicitRequestModel(model)) return normalizeApiRequest(model.request)
  if (isObj(model) && isObj(model.request)) return normalizeApiRequest(model.request)
  return normalizeApiRequest(deriveLegacyRequest(model))
}

export function derivedResponseForDisplay(model) {
  if (isObj(model) && isObj(model.response)) return normalizeApiResponse(model.response)
  return normalizeApiResponse(deriveLegacyResponse(model))
}
