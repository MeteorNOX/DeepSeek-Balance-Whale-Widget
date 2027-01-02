// lib/custom-http.mjs —— 自定义 API 模型的通用 HTTP 请求构建 / 执行 / 响应解析（可独立单测）。
// 契约见 refactor-notes/ARCHITECTURE.md §3：
//   · request: {method,url,headers[],query[],bodyType,body,timeoutMs,sendCredentials,redirect}
//   · response: {balance,currency,items,itemBalance,itemCurrency}（JSON path：a.b[0].c）
//   · 模板变量：{{key}}/{{secret}}/{{baseUrl}}/{{model}}/{{currency}}/{{env:NAME}}（兼容旧 {key}/{base}/{param}）
//   · 安全：sendCredentials=false 且模板含密钥 → 拒绝并且不发请求；拒绝重定向；错误永不回显密钥。
import { deriveLegacyRequest } from './config.mjs'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/* ------------------------------ JSON path ------------------------------ */

// 支持 "data.items[0].total"、"a.b"、"flat"；缺失返回 undefined；0 / '' 等假值不被吞。
export function getPath(obj, pathStr) {
  if (obj === null || obj === undefined) return undefined
  const p = String(pathStr == null ? '' : pathStr).trim()
  if (!p) return undefined
  const tokens = []
  const re = /[^.[\]]+|\[(\d+)\]/g
  let m
  while ((m = re.exec(p))) {
    if (m[1] !== undefined) tokens.push(Number(m[1]))
    else tokens.push(m[0])
  }
  let cur = obj
  for (const t of tokens) {
    if (cur === null || cur === undefined) return undefined
    if (typeof t === 'number') {
      if (!Array.isArray(cur)) return undefined
      cur = cur[t]
    } else {
      if (typeof cur !== 'object') return undefined
      if (!Object.prototype.hasOwnProperty.call(cur, t)) return undefined
      cur = cur[t]
    }
  }
  return cur
}

/* ------------------------------ 模板变量 ------------------------------ */

function envValue(env, name) {
  try {
    if (env && typeof env === 'object' && env[name] !== undefined && env[name] !== null) return String(env[name])
  } catch (err) {}
  return ''
}

// 双花括号新模板 + 旧单花括号模板；未知变量保留原样（由 subParams 继续处理 {param}）。
export function applyTemplates(input, vars) {
  const v = isObj(vars) ? vars : {}
  const key = v.key === undefined || v.key === null ? '' : String(v.key)
  const base = v.baseUrl === undefined || v.baseUrl === null ? '' : String(v.baseUrl)
  const model = v.model === undefined || v.model === null ? '' : String(v.model)
  const currency = v.currency === undefined || v.currency === null ? '' : String(v.currency)
  const env = v.env
  let s = String(input === undefined || input === null ? '' : input)
  s = s.replace(/\{\{\s*(key|secret)\s*\}\}/gi, () => key)
  s = s.replace(/\{\{\s*baseUrl\s*\}\}/gi, () => base)
  s = s.replace(/\{\{\s*model\s*\}\}/gi, () => model)
  s = s.replace(/\{\{\s*currency\s*\}\}/gi, () => currency)
  s = s.replace(/\{\{\s*env:([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/gi, (m0, name) => envValue(env, name))
  // 旧单花括号（由旧配置推导出的 request 里仍可能出现）
  s = s.replace(/\{(key|secret)\}/gi, () => key)
  s = s.replace(/\{(baseUrl|base)\}/gi, () => base)
  s = s.replace(/\{model\}/gi, () => model)
  s = s.replace(/\{currency\}/gi, () => currency)
  return s
}

function subParams(input, params) {
  let s = String(input === undefined || input === null ? '' : input)
  if (!isObj(params)) return s
  for (const k of Object.keys(params)) {
    const pv = params[k]
    if (pv === undefined || pv === null || typeof pv === 'object') continue
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,30}$/.test(k)) continue
    s = s.split('{' + k + '}').join(String(pv))
  }
  return s
}

// 输入是否为字符串/对象/数组中含有密钥模板（{{key}}/{{secret}}/旧 {key}）；环境变量/baseUrl 等不算。
const SECRET_RE = /\{\{\s*(?:key|secret)\s*\}\}|\{key\}/i

export function usesSecretTemplate(input) {
  if (input === null || input === undefined) return false
  if (typeof input === 'string') return SECRET_RE.test(input)
  if (Array.isArray(input)) return input.some((x) => usesSecretTemplate(x))
  if (typeof input === 'object') {
    for (const k of Object.keys(input)) {
      if (usesSecretTemplate(input[k])) return true
    }
    return false
  }
  return false
}

/* ------------------------------ URL 校验 ------------------------------ */

// 与宿主原 assertSafeApiUrl 同口径：只放行 http/https；挡云元数据/link-local；禁 userinfo；放行回环与内网。
function assertSafeUrl(u) {
  let parsed
  try { parsed = new URL(u) } catch (err) { throw makeErr('BAD_URL', '无效的请求地址') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw makeErr('BAD_URL', '不支持的协议: ' + parsed.protocol)
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'metadata.google.internal' || host === 'metadata.goog' || host === '100.100.100.200') {
    throw makeErr('BAD_URL', '禁止访问云元数据地址')
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])]
    if (a === 169 && b === 254) throw makeErr('BAD_URL', '禁止访问 link-local 地址')
    if (a === 0) throw makeErr('BAD_URL', '禁止访问该地址')
  }
  if (/^fe[89ab][0-9a-f]:/i.test(host)) throw makeErr('BAD_URL', '禁止访问 link-local 地址')
  if (parsed.username || parsed.password) throw makeErr('BAD_URL', '请求地址不允许携带用户名/密码')
  return parsed
}

function makeErr(code, message) {
  const e = new Error(message)
  e.code = code
  return e
}

/* ------------------------------ 构建请求 ------------------------------ */

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const HEADER_DENY = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'te', 'upgrade',
  'cookie', 'proxy-authorization', 'proxy-connection', 'keep-alive'])
const BODY_TYPES = new Set(['json', 'form', 'raw', 'none'])
const MAX_BODY = 512 * 1024

function substituteDeep(v, vars, params) {
  if (typeof v === 'string') return subParams(applyTemplates(v, vars), params)
  if (Array.isArray(v)) return v.map((x) => substituteDeep(x, vars, params))
  if (isObj(v)) {
    const out = {}
    for (const k of Object.keys(v)) out[k] = substituteDeep(v[k], vars, params)
    return out
  }
  return v
}

function hasHeader(headers, lowerName) {
  return (headers || []).some((h) => String(h && h.name || '').toLowerCase() === lowerName)
}

/**
 * 构建请求。ctx: {key, baseUrl?, model?, currency?, env?, params?}
 * 返回 {method, url, headers:[{name,value}], body, timeoutMs, redirect:'error', secretUsed}
 * sendCredentials=false 且含密钥模板 → 抛 {code:'SEND_CREDENTIALS_FALSE_WITH_SECRET'}，不解析密钥、不发请求。
 */
export function buildRequest(model, ctx) {
  const m = isObj(model) ? model : {}
  const c = isObj(ctx) ? ctx : {}
  const legacy = !isObj(m.request)
  const reqRaw = legacy ? { ...deriveLegacyRequest(m), __legacyAllow: true } : m.request

  const vars = {
    key: c.key === undefined || c.key === null ? '' : String(c.key),
    baseUrl: c.baseUrl !== undefined ? String(c.baseUrl) : String(m.baseUrl || '').replace(/\/+$/, ''),
    model: c.model !== undefined ? String(c.model) : (m.model !== undefined ? String(m.model) : String(m.name || m.id || '')),
    currency: c.currency !== undefined ? String(c.currency) : String(m.currency || ''),
    env: isObj(c.env) ? c.env : process.env,
  }
  const params = isObj(c.params) ? c.params : (isObj(m.params) ? m.params : {})

  // 密钥模板检测必须在替换之前做：模板含密钥但未允许发送凭据 → 直接拒绝（绝不先展开再拦截）
  const secretUsed = usesSecretTemplate({ url: reqRaw.url, headers: reqRaw.headers, query: reqRaw.query, body: reqRaw.body })
  let sendCredentials = reqRaw.sendCredentials
  if (sendCredentials === undefined) sendCredentials = !!(reqRaw.__legacyAllow === true || m.allowCustomHost === true)
  if (secretUsed && sendCredentials !== true) {
    throw makeErr('SEND_CREDENTIALS_FALSE_WITH_SECRET', '该请求模板包含密钥（{{key}}/{{secret}}），但 sendCredentials=false：已拒绝发送凭据')
  }

  // URL + query
  const rawUrl = subParams(applyTemplates(String(reqRaw.url || ''), vars), params)
  if (!rawUrl.trim()) throw makeErr('BAD_URL', '未配置请求地址')
  const u = assertSafeUrl(rawUrl)
  for (const q of Array.isArray(reqRaw.query) ? reqRaw.query : []) {
    if (!isObj(q)) continue
    const name = subParams(applyTemplates(String(q.name == null ? '' : q.name), vars), params).trim()
    if (!name) continue
    const value = subParams(applyTemplates(String(q.value == null ? '' : q.value), vars), params)
    u.searchParams.append(name, value.slice(0, 4000))
  }

  // method
  const rawMethod = String(reqRaw.method || 'GET').trim().toUpperCase()
  const method = /^[A-Z]{3,7}$/.test(rawMethod) ? rawMethod : 'GET'

  // headers
  const headers = []
  for (const h of Array.isArray(reqRaw.headers) ? reqRaw.headers : []) {
    if (!isObj(h)) continue
    const name = String(h.name == null ? '' : h.name).trim()
    if (!name || name.length > 128 || !HEADER_NAME_RE.test(name)) continue
    if (HEADER_DENY.has(name.toLowerCase())) continue
    let value = subParams(applyTemplates(String(h.value == null ? '' : h.value), vars), params)
    value = value.replace(/[\r\n]+/g, ' ').slice(0, 4000)
    if (headers.length >= 40) break
    headers.push({ name, value })
  }

  // body
  let bodyType = BODY_TYPES.has(String(reqRaw.bodyType)) ? String(reqRaw.bodyType) : 'none'
  const bodyless = method === 'GET' || method === 'HEAD' || bodyType === 'none'
  let body
  if (!bodyless) {
    const rawBody = reqRaw.body
    if (bodyType === 'json') {
      if (isObj(rawBody) || Array.isArray(rawBody)) {
        body = JSON.stringify(substituteDeep(rawBody, vars, params))
      } else {
        const s = subParams(applyTemplates(String(rawBody == null ? '' : rawBody), vars), params)
        body = s
      }
      if (!hasHeader(headers, 'content-type')) headers.push({ name: 'Content-Type', value: 'application/json' })
    } else if (bodyType === 'form') {
      if (isObj(rawBody)) {
        const usp = new URLSearchParams()
        for (const k of Object.keys(rawBody)) {
          const v = rawBody[k]
          if (v === undefined || v === null || typeof v === 'object') continue
          usp.append(k, subParams(applyTemplates(String(v), vars), params))
        }
        body = usp.toString()
      } else {
        body = subParams(applyTemplates(String(rawBody == null ? '' : rawBody), vars), params)
      }
      if (!hasHeader(headers, 'content-type')) headers.push({ name: 'Content-Type', value: 'application/x-www-form-urlencoded' })
    } else if (bodyType === 'raw') {
      body = subParams(applyTemplates(String(rawBody == null ? '' : rawBody), vars), params)
    }
    if (typeof body === 'string' && body.length > MAX_BODY) throw makeErr('BODY_TOO_LARGE', '请求体过大')
    if (body === '') body = undefined
  }

  const tmo = Number(reqRaw.timeoutMs)
  const timeoutMs = Number.isFinite(tmo) && tmo > 0 ? Math.min(120000, Math.max(100, Math.round(tmo))) : 15000

  return {
    method,
    url: u.toString(),
    headers,
    body,
    timeoutMs,
    redirect: 'error', // 固定拒绝重定向（#307）
    secretUsed,
  }
}

/* ------------------------------ 执行请求 ------------------------------ */

function timeoutErr(timeoutMs) {
  return makeErr('TIMEOUT', '请求超时（' + timeoutMs + 'ms）')
}

function mapFetchError(err, timeoutMs) {
  const name = String((err && err.name) || '')
  const cause = err && err.cause
  const causeMsg = String((cause && cause.message) || '')
  if (name === 'TimeoutError' || name === 'AbortError' || (cause && (cause.name === 'TimeoutError' || cause.name === 'AbortError'))) {
    return timeoutErr(timeoutMs)
  }
  if (/redirect/i.test(causeMsg) || (cause && String(cause.code || '') === 'ERR_UNEXPECTED_REDIRECT')) {
    return makeErr('REDIRECT_NOT_ALLOWED', '请求被重定向，已拒绝跟随（redirect:error）')
  }
  // 不把 URL / 请求头 / 请求体带进错误消息，避免密钥经错误链路回显
  const code = (cause && String(cause.code || '')) || name || 'NETWORK'
  return makeErr('NETWORK', '请求失败（' + code + '）')
}

/**
 * 执行 buildRequest 产出的请求（fetch + redirect:'error' + 超时）。
 * 成功返回 {status, data, text}；失败抛 Error（带 code）：
 *   TIMEOUT / REDIRECT_NOT_ALLOWED / HTTP_<status> / INVALID_JSON / NETWORK
 * 错误消息/栈不包含密钥明文（不拼 URL、body、响应体）。
 */
export async function executeRequest(req) {
  const r = isObj(req) ? req : {}
  const method = String(r.method || 'GET').toUpperCase()
  const headers = new Headers()
  for (const row of Array.isArray(r.headers) ? r.headers : []) {
    if (!row || !row.name) continue
    try { headers.append(String(row.name), String(row.value == null ? '' : row.value)) } catch (err) {}
  }
  const tmo = Number.isFinite(Number(r.timeoutMs)) && Number(r.timeoutMs) > 0 ? Number(r.timeoutMs) : 15000
  const init = { method, headers, redirect: 'error', signal: AbortSignal.timeout(tmo) }
  if (method !== 'GET' && method !== 'HEAD' && r.body !== undefined && r.body !== null && r.body !== '') init.body = r.body
  let res
  try {
    res = await fetch(r.url, init)
  } catch (err) {
    throw mapFetchError(err, tmo)
  }
  let text
  try {
    text = await res.text()
  } catch (err) {
    throw mapFetchError(err, tmo)
  }
  if (!res.ok) {
    const e = makeErr('HTTP_' + res.status, 'HTTP ' + res.status)
    e.status = res.status
    throw e
  }
  if (text.length > 8 * 1024 * 1024) throw makeErr('RESPONSE_TOO_LARGE', '响应过大')
  try {
    return { status: res.status, data: JSON.parse(text), text }
  } catch (err) {
    throw makeErr('INVALID_JSON', '响应不是 JSON（HTTP ' + res.status + '）')
  }
}

/* ------------------------------ 响应解析 ------------------------------ */

function numOf(v, scale) {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  const s = Number.isFinite(Number(scale)) && Number(scale) !== 0 ? Number(scale) : 1
  return n * s
}

function parseItems(data, resp, model) {
  if (!resp || !resp.items) return null
  const arr = getPath(data, resp.items)
  if (!Array.isArray(arr)) return null
  const scale = resp.scale
  const out = []
  for (const it of arr) {
    if (!isObj(it)) continue
    const b = numOf(getPath(it, resp.itemBalance || 'balance'), scale)
    const cur = resp.itemCurrency ? getPath(it, resp.itemCurrency) : (it.currency !== undefined ? it.currency : '')
    if (b === null) continue
    out.push({ ...it, currency: String(cur || model.currency || ''), balance: b })
  }
  return out.length ? out : null
}

// 新模型：按 response 路径解析（items 多币种可选；total/used 兼容旧口径）。
function parseByResponse(data, model) {
  const resp = isObj(model.response) ? model.response : {}
  const scale = resp.scale
  const items = parseItems(data, resp, model)
  const get = (p) => (p ? getPath(data, p) : undefined)
  let remaining = resp.balance ? numOf(get(resp.balance), scale) : null
  const total = resp.total ? numOf(get(resp.total), scale) : null
  let used = resp.used ? numOf(get(resp.used), scale) : null
  if (remaining === null && total !== null) remaining = total - (used || 0)
  let currency = resp.currency ? String(get(resp.currency) === undefined || get(resp.currency) === null ? '' : get(resp.currency)) : ''
  if (!currency && items && items.length) currency = items[0].currency || ''
  if (!currency) currency = String(model.currency || '')
  if (remaining === null && items && items.length) {
    remaining = items[0].balance
    if (!currency) currency = items[0].currency || ''
  }
  if (remaining === null) {
    return { ok: false, code: 'SHAPE', error: '接口返回里没找到配置的字段（检查 response JSON 路径）' }
  }
  const out = { ok: true, remaining, currency: currency || String(model.currency || '') }
  if (items && items.length) out.items = items
  if (total !== null) out.total = total
  if (used !== null) out.used = used
  return out
}

// 旧模型：按 balance.json 解析（remaining/total/used/scale；balance_infos[] 多币种）。
function parseLegacy(data, model) {
  const b = isObj(model.balance) ? model.balance : {}
  const j = isObj(b.json) ? b.json : {}
  const scale = j.scale
  let remaining = j.remaining ? numOf(getPath(data, j.remaining), scale) : null
  const total = j.total ? numOf(getPath(data, j.total), scale) : null
  const usedSame = j.used ? numOf(getPath(data, j.used), scale) : null
  if (remaining === null && total !== null) remaining = total - (usedSame || 0)
  let currency = String(model.currency || '')
  let items = null
  // DeepSeek 旧响应：balance_infos 数组（CNY/USD…）
  if (data && typeof data === 'object' && Array.isArray(data.balance_infos)) {
    const list = []
    for (const it of data.balance_infos) {
      if (!isObj(it)) continue
      const raw = it.total_balance !== undefined ? it.total_balance : (it.balance !== undefined ? it.balance : it.remaining)
      const n = numOf(raw, scale)
      if (n === null) continue
      list.push({ ...it, currency: String(it.currency || currency), balance: n })
    }
    if (list.length) {
      items = list
      if (j.remaining && String(j.remaining).indexOf('balance_infos') === 0) remaining = list[0].balance
      if (list[0].currency) currency = list[0].currency
    }
  }
  if (remaining === null) {
    return { ok: false, code: 'SHAPE', error: '接口返回里没找到配置的字段（检查 JSON 路径）' }
  }
  const out = { ok: true, remaining, currency: currency || String(model.currency || '') }
  if (items) out.items = items
  if (total !== null) out.total = total
  if (usedSame !== null && usedSame !== 0) out.used = usedSame
  return out
}

/**
 * 解析余额响应。新模型（有 response）走 response 路径；旧模型（有 balance.json 且无 response，或带旧 balance 配置）走旧路径。
 * 返回 {ok:true, remaining, currency, items?, total?, used?} 或 {ok:false, code:'SHAPE', error}
 */
export function parseBalanceResponse(data, model) {
  const m = isObj(model) ? model : {}
  const hasResponse = isObj(m.response) && (m.response.balance || m.response.items || m.response.total)
  if (hasResponse) return parseByResponse(data, m)
  if (isObj(m.balance)) return parseLegacy(data, m)
  return { ok: false, code: 'SHAPE', error: '未配置响应字段路径（response.balance）' }
}
