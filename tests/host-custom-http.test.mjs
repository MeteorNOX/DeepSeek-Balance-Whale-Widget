// lib/custom-http.mjs：请求构建/模板替换/凭据安全/重定向拒绝/响应路径/多币种/旧模型兼容/错误脱敏/超时。
// 全部用本地 127.0.0.1 测试服务器验证“真实发出/未发出”的行为。
import assert from 'node:assert/strict'
import { test, run, installFatalHandlers } from './harness.mjs'
import { startServer, sendJson, headerValue } from './http-util.mjs'

installFatalHandlers()
const { getPath, applyTemplates, usesSecretTemplate, buildRequest, executeRequest, parseBalanceResponse } = await import('../lib/custom-http.mjs')

const KEY = 'sk-SECRET-abc123XYZ'
const ENV = { MY_ENV_VAL: 'env-value-9' }

function assertNoKey(text, label) {
  assert.equal(String(text).includes(KEY), false, `${label} 不应包含密钥明文: ${String(text).slice(0, 300)}`)
}

function itemAmount(it) {
  if (!it || typeof it !== 'object') return undefined
  for (const k of ['balance', 'remaining', 'amount', 'total']) {
    if (it[k] !== undefined && it[k] !== null) return Number(it[k])
  }
  return undefined
}

/* ------------------------------ 纯函数 ------------------------------ */

test('getPath：点/方括号/数组索引；缺失返回 undefined；0 值不被吞', () => {
  const obj = { data: { balance: 12.5, items: [{ total: 3 }, { total: 0 }], 'a.b': { c: 7 } }, flat: 0 }
  assert.equal(getPath(obj, 'data.balance'), 12.5)
  assert.equal(getPath(obj, 'data.items[0].total'), 3)
  assert.equal(getPath(obj, 'data.items[1].total'), 0)
  assert.equal(getPath(obj, 'flat'), 0)
  assert.equal(getPath(obj, 'data.items[5].total'), undefined)
  assert.equal(getPath(obj, 'nope.x'), undefined)
  assert.equal(getPath(null, 'a.b'), undefined)
  assert.equal(getPath(undefined, 'a'), undefined)
  assert.equal(getPath({ data: { arr: [{ v: 'x' }] } }, 'data.arr[0].v'), 'x')
})

test('applyTemplates：{{key}}/{{secret}}/{{baseUrl}}/{{model}}/{{currency}}/{{env:NAME}}', () => {
  const vars = { key: KEY, baseUrl: 'https://api.example.com', model: 'deepseek-chat', currency: 'CNY', env: ENV }
  assert.equal(applyTemplates('Bearer {{key}}', vars), `Bearer ${KEY}`)
  assert.equal(applyTemplates('{{secret}}', vars), KEY)
  assert.equal(applyTemplates('{{baseUrl}}/user/balance', vars), 'https://api.example.com/user/balance')
  assert.equal(applyTemplates('{{model}}/{{currency}}', vars), 'deepseek-chat/CNY')
  assert.equal(applyTemplates('env={{env:MY_ENV_VAL}}', vars), 'env=env-value-9')
  assert.equal(applyTemplates('no-template', vars), 'no-template')
  assert.equal(applyTemplates('{{env:MISSING_VAR_XYZ}}', vars), '')
})

test('usesSecretTemplate：识别 key/secret 模板（含嵌套），不把普通/环境变量模板当密钥', () => {
  assert.equal(usesSecretTemplate('Bearer {{key}}'), true)
  assert.equal(usesSecretTemplate('x={{secret}}'), true)
  assert.equal(usesSecretTemplate('{{key}}'), true)
  assert.equal(usesSecretTemplate({ headers: [{ name: 'X-API-Key', value: '{{key}}' }] }), true)
  assert.equal(usesSecretTemplate({ url: 'https://x/?k={{secret}}' }), true)
  assert.equal(usesSecretTemplate('https://api.example.com/user/balance'), false)
  assert.equal(usesSecretTemplate({ query: [{ name: 'a', value: '{{env:FOO}}' }] }), false)
  assert.equal(usesSecretTemplate('{{baseUrl}}/v1'), false)
  assert.equal(usesSecretTemplate(null), false)
  assert.equal(usesSecretTemplate(undefined), false)
})

/* ------------------------------ 构建请求 ------------------------------ */

test('buildRequest：POST + 自定义 header X-API-Key + query + JSON body + {{key}} 替换', async () => {
  const model = {
    id: 'm1', name: 'M', provider: 'custom', currency: 'CNY', keyRef: 'k',
    request: {
      method: 'POST',
      url: 'http://127.0.0.1:1/api/balance',
      headers: [{ name: 'X-API-Key', value: '{{key}}' }, { name: 'X-Static', value: 'yes' }],
      query: [{ name: 'q', value: '{{key}}' }, { name: 'page', value: '2' }],
      bodyType: 'json',
      body: '{"token":"{{key}}","amount":1}',
      timeoutMs: 4000,
      sendCredentials: true,
      redirect: 'error',
    },
    response: { balance: 'data.balance', currency: 'data.currency' },
  }
  const req = buildRequest(model, { key: KEY, env: ENV })
  assert.equal(req.method, 'POST')
  assert.equal(req.secretUsed, true)
  assert.equal(req.redirect, 'error')
  assert.equal(req.timeoutMs, 4000)
  assert.equal(headerValue(req, 'X-API-Key'), KEY)
  assert.equal(headerValue(req, 'X-Static'), 'yes')
  assert.match(headerValue(req, 'Content-Type'), /application\/json/i)
  const u = new URL(req.url)
  assert.equal(u.origin + u.pathname, 'http://127.0.0.1:1/api/balance')
  assert.equal(u.searchParams.get('q'), KEY)
  assert.equal(u.searchParams.get('page'), '2')
  assert.equal(req.body, `{"token":"${KEY}","amount":1}`)
  assertNoKey(JSON.stringify(Object.keys(req)), 'req 元信息')
})

test('buildRequest：form body（字符串/对象）与 raw body', () => {
  const base = { id: 'm', name: 'M', provider: 'custom', currency: 'CNY', response: {} }
  const formStr = buildRequest({
    ...base,
    request: {
      method: 'POST', url: 'http://127.0.0.1:1/f', headers: [], query: [],
      bodyType: 'form', body: 'a=1&b={{key}}&c=hello', sendCredentials: true,
    },
  }, { key: KEY, env: ENV })
  assert.equal(formStr.method, 'POST')
  assert.match(headerValue(formStr, 'Content-Type'), /application\/x-www-form-urlencoded/i)
  assert.equal(formStr.body, `a=1&b=${KEY}&c=hello`)

  const formObj = buildRequest({
    ...base,
    request: {
      method: 'POST', url: 'http://127.0.0.1:1/f', headers: [], query: [],
      bodyType: 'form', body: { a: '1', b: '{{key}}' }, sendCredentials: true,
    },
  }, { key: KEY, env: ENV })
  const params = new URLSearchParams(formObj.body)
  assert.equal(params.get('a'), '1')
  assert.equal(params.get('b'), KEY)

  const raw = buildRequest({
    ...base,
    request: {
      method: 'POST', url: 'http://127.0.0.1:1/r', headers: [], query: [],
      bodyType: 'raw', body: 'raw {{key}} end', sendCredentials: true,
    },
  }, { key: KEY, env: ENV })
  assert.equal(raw.method, 'POST')
  assert.equal(raw.body, `raw ${KEY} end`)

  const none = buildRequest({
    ...base,
    request: { method: 'GET', url: 'http://127.0.0.1:1/n', headers: [], query: [], bodyType: 'none', body: 'ignored {{key}}', sendCredentials: true },
  }, { key: KEY, env: ENV })
  assert.equal(none.method, 'GET')
  assert.ok(none.body === undefined || none.body === null || none.body === '', 'none 时不应发送 body')
})

test('buildRequest：sendCredentials=false 且模板含密钥 → 拒绝（抛错，不解析密钥）', () => {
  const model = {
    id: 'm', name: 'M', provider: 'custom', currency: 'CNY',
    request: {
      method: 'GET', url: 'http://127.0.0.1:1/x', headers: [{ name: 'Authorization', value: 'Bearer {{key}}' }],
      query: [], bodyType: 'none', sendCredentials: false,
    },
    response: {},
  }
  let err = null
  try { buildRequest(model, { key: KEY, env: ENV }) } catch (e) { err = e }
  assert.ok(err, 'sendCredentials=false 含密钥模板应抛错')
  assert.match(String(err.code || ''), /SEND_CREDENTIALS|SECRET|CREDENTIALS/i)
  assert.ok(err.message && err.message.length > 0)
  assert.equal(String(err.message).includes(KEY), false, '错误消息不应包含密钥明文')
})

test('buildRequest：sendCredentials=false 但无密钥模板 → 允许（env/baseUrl 模板不算密钥）', () => {
  const req = buildRequest({
    id: 'm', name: 'M', provider: 'custom', currency: 'CNY',
    request: {
      method: 'GET', url: 'http://127.0.0.1:1/x?e={{env:MY_ENV_VAL}}',
      headers: [{ name: 'X-Model', value: '{{model}}' }], query: [], bodyType: 'none', sendCredentials: false,
    },
    response: {},
  }, { key: KEY, env: ENV, model: 'm-1' })
  assert.equal(headerValue(req, 'X-Model'), 'm-1')
  assert.match(req.url, /e=env-value-9/)
  assert.equal(req.secretUsed, false)
})

test('buildRequest：旧 allowCustomHost:true 且未显式 sendCredentials → 视为允许；显式 false 仍拒绝', async () => {
  const base = {
    id: 'legacy', name: 'Legacy', provider: 'custom', currency: 'CNY',
    request: {
      method: 'GET', url: 'http://127.0.0.1:1/x',
      headers: [{ name: 'Authorization', value: 'Bearer {{key}}' }], query: [], bodyType: 'none',
    },
    response: {},
  }
  const okReq = buildRequest({ ...base, allowCustomHost: true }, { key: KEY, env: ENV })
  assert.equal(headerValue(okReq, 'Authorization'), `Bearer ${KEY}`)
  let err = null
  try {
    buildRequest({ ...base, allowCustomHost: true, request: { ...base.request, sendCredentials: false } }, { key: KEY, env: ENV })
  } catch (e) { err = e }
  assert.ok(err, '显式 sendCredentials:false 即使 allowCustomHost:true 也应拒绝')
})

/* ------------------------------ 真实 HTTP 执行 ------------------------------ */

test('executeRequest + 本地服务器：X-API-Key/POST/query/JSON body/响应解析全链路', async () => {
  let seen = null
  const srv = await startServer((req, res, body, hits, hit) => {
    seen = hit
    if (req.url.startsWith('/api/balance')) {
      return sendJson(res, 200, { data: { balance: 88.5, currency: 'CNY' } })
    }
    sendJson(res, 404, { error: 'not found' })
  })
  try {
    const model = {
      id: 'm1', name: 'M', provider: 'custom', currency: 'CNY',
      request: {
        method: 'POST',
        url: `${srv.url}/api/balance`,
        headers: [{ name: 'X-API-Key', value: '{{key}}' }, { name: 'X-Static', value: 'yes' }],
        query: [{ name: 'q', value: '{{key}}' }, { name: 'page', value: '2' }],
        bodyType: 'json',
        body: '{"token":"{{key}}","amount":1}',
        timeoutMs: 5000, sendCredentials: true, redirect: 'error',
      },
      response: { balance: 'data.balance', currency: 'data.currency' },
    }
    const req = buildRequest(model, { key: KEY, env: ENV })
    const { data } = await executeRequest(req)
    assert.ok(seen, '服务器应收到请求')
    assert.equal(seen.method, 'POST')
    assert.equal(seen.headers['x-api-key'], KEY)
    assert.equal(seen.headers['x-static'], 'yes')
    assert.equal(seen.headers['content-type'].includes('application/json'), true)
    const u = new URL(seen.url, srv.url)
    assert.equal(u.searchParams.get('q'), KEY)
    assert.equal(u.searchParams.get('page'), '2')
    assert.deepEqual(JSON.parse(seen.body), { token: KEY, amount: 1 })
    const parsed = parseBalanceResponse(data, model)
    assert.equal(parsed.ok, true)
    assert.equal(Number(parsed.remaining), 88.5)
    assert.equal(parsed.currency, 'CNY')
  } finally {
    await srv.close()
  }
})

test('executeRequest：form/raw body 实际发送内容正确', async () => {
  const hits = []
  const srv = await startServer((req, res, body, all, hit) => {
    hits.push(hit)
    sendJson(res, 200, { ok: true, got: hit.body })
  })
  try {
    const reqForm = buildRequest({
      id: 'f', name: 'F', provider: 'custom', currency: 'CNY', request: {
        method: 'POST', url: `${srv.url}/form`, headers: [], query: [],
        bodyType: 'form', body: { a: '1', b: '{{key}}' }, sendCredentials: true, timeoutMs: 5000,
      }, response: {},
    }, { key: KEY, env: ENV })
    await executeRequest(reqForm)
    const reqRaw = buildRequest({
      id: 'r', name: 'R', provider: 'custom', currency: 'CNY', request: {
        method: 'PUT', url: `${srv.url}/raw`, headers: [{ name: 'Content-Type', value: 'text/plain' }], query: [],
        bodyType: 'raw', body: 'raw {{key}} end', sendCredentials: true, timeoutMs: 5000,
      }, response: {},
    }, { key: KEY, env: ENV })
    await executeRequest(reqRaw)
    assert.equal(hits.length, 2)
    const formHit = hits.find((h) => h.url === '/form')
    assert.equal(formHit.method, 'POST')
    assert.match(formHit.headers['content-type'], /application\/x-www-form-urlencoded/i)
    const params = new URLSearchParams(formHit.body)
    assert.equal(params.get('a'), '1')
    assert.equal(params.get('b'), KEY)
    const rawHit = hits.find((h) => h.url === '/raw')
    assert.equal(rawHit.method, 'PUT')
    assert.equal(rawHit.body, `raw ${KEY} end`)
    assert.match(rawHit.headers['content-type'], /text\/plain/i)
  } finally {
    await srv.close()
  }
})

test('sendCredentials=false 的模型经 executeRequest 路径：服务器收不到任何请求', async () => {
  let hitCount = 0
  const srv = await startServer((req, res) => {
    hitCount++
    sendJson(res, 200, { data: { balance: 1 } })
  })
  try {
    let err = null
    try {
      const req = buildRequest({
        id: 'deny', name: 'D', provider: 'custom', currency: 'CNY',
        request: {
          method: 'GET', url: `${srv.url}/never`, headers: [{ name: 'Authorization', value: 'Bearer {{key}}' }],
          query: [{ name: 'k', value: '{{key}}' }], bodyType: 'none', sendCredentials: false,
        },
        response: { balance: 'data.balance' },
      }, { key: KEY, env: ENV })
      await executeRequest(req)
    } catch (e) { err = e }
    assert.ok(err, '应被拒绝')
    assert.equal(hitCount, 0, 'sendCredentials=false 时服务器不应收到任何请求')
    assertNoKey(err.message, '拒绝错误')
  } finally {
    await srv.close()
  }
})

test('executeRequest：302 重定向被拒绝（redirect:error），目标地址不被访问', async () => {
  let redirectedHit = 0
  const srv = await startServer((req, res) => {
    if (req.url === '/redirect') {
      res.statusCode = 302
      res.setHeader('Location', '/target')
      res.end('')
      return
    }
    if (req.url === '/target') { redirectedHit++; return sendJson(res, 200, { data: { balance: 1 } }) }
    sendJson(res, 404, { error: 'nf' })
  })
  try {
    const req = buildRequest({
      id: 'r', name: 'R', provider: 'custom', currency: 'CNY',
      request: { method: 'GET', url: `${srv.url}/redirect`, headers: [], query: [], bodyType: 'none', sendCredentials: false, timeoutMs: 5000 },
      response: { balance: 'data.balance' },
    }, { key: KEY, env: ENV })
    assert.equal(req.redirect, 'error')
    let err = null
    try { await executeRequest(req) } catch (e) { err = e }
    assert.ok(err, '遇到 3xx 应抛错')
    assert.match(`${err.code || ''} ${err.message || ''}`, /redirect|REDIRECT|3\d\d/i)
    assert.equal(redirectedHit, 0, '重定向目标不应被访问')
  } finally {
    await srv.close()
  }
})

test('executeRequest：HTTP 错误（401/500）抛出且错误消息不含密钥；非 JSON 响应处理', async () => {
  const srv = await startServer((req, res) => {
    if (req.url === '/401') return sendJson(res, 401, { error: 'invalid api key' })
    if (req.url === '/500') { res.statusCode = 500; res.setHeader('Content-Type', 'text/plain'); return res.end('internal boom') }
    if (req.url === '/html') { res.statusCode = 200; res.setHeader('Content-Type', 'text/html'); return res.end('<html>oops</html>') }
    sendJson(res, 200, { data: { balance: 5 } })
  })
  try {
    const mk = (path) => buildRequest({
      id: 'm', name: 'M', provider: 'custom', currency: 'CNY',
      request: {
        method: 'GET', url: `${srv.url}${path}`, headers: [{ name: 'X-API-Key', value: '{{key}}' }],
        query: [], bodyType: 'none', sendCredentials: true, timeoutMs: 5000,
      },
      response: { balance: 'data.balance' },
    }, { key: KEY, env: ENV })
    for (const path of ['/401', '/500']) {
      let err = null
      try { await executeRequest(mk(path)) } catch (e) { err = e }
      assert.ok(err, `${path} 应抛错`)
      assert.match(`${err.code || ''} ${err.message || ''}`, /HTTP|401|500|status/i)
      assertNoKey(err.message, `${path} 错误消息`)
      assertNoKey(err.stack || '', `${path} 错误栈`)
    }
    let parseErr = null
    try { await executeRequest(mk('/html')) } catch (e) { parseErr = e }
    assert.ok(parseErr, '非 JSON 响应应抛解析错误（或返回 data 后由 parseBalanceResponse 报错）')
    assertNoKey(parseErr.message, '解析错误消息')
  } finally {
    await srv.close()
  }
})

test('executeRequest：超时（timeoutMs）抛错且错误不含密钥', async () => {
  const srv = await startServer((req, res) => {
    // 故意延迟响应
    setTimeout(() => { try { sendJson(res, 200, { data: { balance: 1 } }) } catch { /* ignore */ } }, 1500)
  })
  try {
    const req = buildRequest({
      id: 't', name: 'T', provider: 'custom', currency: 'CNY',
      request: {
        method: 'GET', url: `${srv.url}/slow`, headers: [{ name: 'X-API-Key', value: '{{key}}' }],
        query: [], bodyType: 'none', sendCredentials: true, timeoutMs: 250,
      },
      response: { balance: 'data.balance' },
    }, { key: KEY, env: ENV })
    const t0 = Date.now()
    let err = null
    try { await executeRequest(req) } catch (e) { err = e }
    const elapsed = Date.now() - t0
    assert.ok(err, '超时应抛错')
    assert.ok(elapsed < 1400, `超时应尽快失败，实际 ${elapsed}ms`)
    assert.match(`${err.code || ''} ${err.message || ''}`, /TIMEOUT|timeout|超时/i)
    assertNoKey(err.message, '超时错误消息')
  } finally {
    await srv.close()
  }
})

/* ------------------------------ 响应解析 ------------------------------ */

test('parseBalanceResponse：新模型 response 路径 + 多币种 items', () => {
  const model = {
    id: 'multi', name: 'Multi', provider: 'custom', currency: 'CNY',
    request: { method: 'GET', url: 'http://127.0.0.1:1/x', sendCredentials: false },
    response: {
      balance: 'data.balance', currency: 'data.currency',
      items: 'data.balances', itemBalance: 'balance', itemCurrency: 'currency',
    },
  }
  const data = {
    data: {
      balance: 15.5, currency: 'CNY',
      balances: [
        { currency: 'CNY', balance: 15.5, extra: 'a' },
        { currency: 'USD', balance: 2.25 },
      ],
    },
  }
  const res = parseBalanceResponse(data, model)
  assert.equal(res.ok, true)
  assert.equal(Number(res.remaining), 15.5)
  assert.equal(res.currency, 'CNY')
  assert.ok(Array.isArray(res.items), 'items 应为数组')
  assert.equal(res.items.length, 2)
  assert.equal(res.items[0].currency, 'CNY')
  assert.equal(itemAmount(res.items[0]), 15.5)
  assert.equal(res.items[1].currency, 'USD')
  assert.equal(itemAmount(res.items[1]), 2.25)
})

test('parseBalanceResponse：单币种模型与缺失路径', () => {
  const model = {
    id: 'single', name: 'S', provider: 'custom', currency: 'USD',
    request: { method: 'GET', url: 'http://127.0.0.1:1/x', sendCredentials: false },
    response: { balance: 'data.total_credits', currency: 'data.currency' },
  }
  const good = parseBalanceResponse({ data: { total_credits: 9.99, currency: 'USD' } }, model)
  assert.equal(good.ok, true)
  assert.equal(Number(good.remaining), 9.99)
  assert.equal(good.currency, 'USD')
  assert.ok(!good.items || good.items.length === 0, '无 items 路径时不应编造多币种条目')
  // 路径缺失
  const bad = parseBalanceResponse({ data: {} }, model)
  assert.equal(bad.ok, false, 'balance 路径缺失应 ok:false')
  assert.ok(bad.error, '应带 error 说明')
})

test('parseBalanceResponse：旧模型 balance_infos（balance.json 形状）兼容', () => {
  const legacy = {
    id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', currency: 'CNY', keyRef: 'DEEPSEEK_API_KEY',
    balance: { url: 'https://api.deepseek.com/user/balance', auth: 'Bearer {key}', json: { remaining: 'balance_infos[0].total_balance' } },
  }
  const data = {
    is_available: true,
    balance_infos: [
      { currency: 'CNY', total_balance: '12.34', granted_balance: '2.00', topped_up_balance: '10.34' },
      { currency: 'USD', total_balance: '5.00', granted_balance: '0.00', topped_up_balance: '5.00' },
    ],
  }
  const res = parseBalanceResponse(data, legacy)
  assert.equal(res.ok, true)
  assert.equal(Number(res.remaining), 12.34)
  assert.equal(res.currency, 'CNY')
  assert.ok(Array.isArray(res.items) && res.items.length >= 1, '旧响应多币种应可用 items 表达')
  if (res.items && res.items.length >= 2) {
    assert.equal(res.items[0].currency, 'CNY')
    assert.equal(itemAmount(res.items[0]), 12.34)
    assert.equal(res.items[1].currency, 'USD')
    assert.equal(itemAmount(res.items[1]), 5)
  }
})

test('旧模型 buildRequest：按 balance.url + auth 构造 GET（Bearer 替换），可真实执行并解析', async () => {
  let seen = null
  const srv = await startServer((req, res, body, hits, hit) => {
    seen = hit
    sendJson(res, 200, {
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '2.00', topped_up_balance: '10.34' }],
    })
  })
  try {
    const legacy = {
      id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', currency: 'CNY', keyRef: 'DEEPSEEK_API_KEY',
      allowCustomHost: false,
      balance: { url: `${srv.url}/user/balance`, auth: 'Bearer {key}', json: { remaining: 'balance_infos[0].total_balance' } },
    }
    const req = buildRequest(legacy, { key: KEY, env: ENV })
    assert.equal(String(req.method).toUpperCase(), 'GET')
    assert.equal(req.url, `${srv.url}/user/balance`)
    assert.equal(headerValue(req, 'Authorization'), `Bearer ${KEY}`)
    assert.equal(req.redirect, 'error')
    const { data } = await executeRequest(req)
    assert.equal(seen.headers['authorization'], `Bearer ${KEY}`)
    const parsed = parseBalanceResponse(data, legacy)
    assert.equal(parsed.ok, true)
    assert.equal(Number(parsed.remaining), 12.34)
    assert.equal(parsed.currency, 'CNY')
  } finally {
    await srv.close()
  }
})

await run({ name: 'host-custom-http' })
