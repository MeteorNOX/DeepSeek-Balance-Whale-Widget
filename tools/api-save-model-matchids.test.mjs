import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

let caseSeq = 0

async function createHost() {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dshw-matchids-'))
  process.env.DSH_HOME = tmpHome
  const modUrl = new URL(`../lib/index.js?case=${++caseSeq}-${Date.now()}`, import.meta.url)
  const { default: plugin } = await import(modUrl.href)

  const routes = new Map()
  const listeners = new Map()
  const cleanups = []

  const mockCtx = {
    get(name) {
      if (name === 'connection') return { requestRejection: () => null }
      return null
    },
    effect(fn) {
      cleanups.push(fn)
    },
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, [])
      listeners.get(evt).push(fn)
      return () => {}
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
      tapIndex() {
        return () => {}
      },
    },
    credentials: {
      async resolve() { return null },
      async set() {},
      async unset() {},
      async deleteRecord() {},
    },
    connection: {
      requestRejection: () => null,
    },
  }

  const root = {
    effect(fn) {
      cleanups.push(fn)
    },
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, [])
      listeners.get(evt).push(fn)
      return () => {}
    },
    inject(_deps, cb) {
      cb(mockCtx)
    },
  }

  plugin.apply(root)

  async function request(method, urlPath, bodyObj) {
    const route = routes.get(urlPath)
    assert.ok(route, `route registered: ${urlPath}`)
    const req = new EventEmitter()
    req.method = method
    req.url = urlPath
    req.headers = { host: '127.0.0.1:3000' }
    req.destroy = () => {}

    let statusCode = 200
    const chunks = []
    const res = {
      get statusCode() { return statusCode },
      set statusCode(v) { statusCode = v },
      writeHead(code) { statusCode = code },
      end(chunk) {
        if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      },
    }

    const done = route.handler(req, res)
    if (bodyObj !== undefined) {
      const payload = Buffer.from(JSON.stringify(bodyObj), 'utf8')
      queueMicrotask(() => {
        req.emit('data', payload)
        req.emit('end')
      })
    }
    await done
    const text = Buffer.concat(chunks).toString('utf8')
    return { statusCode, data: text ? JSON.parse(text) : null }
  }

  function emitSessionEvent(session, event) {
    for (const fn of listeners.get('session/event') || []) {
      fn(session, event)
    }
  }

  function readApiRegistry() {
    return JSON.parse(fs.readFileSync(path.join(tmpHome, '.dshw-api.json'), 'utf8'))
  }

  function cleanup() {
    for (const fn of cleanups) {
      try {
        const d = fn()
        if (typeof d === 'function') d()
      } catch {}
    }
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }

  return { request, emitSessionEvent, readApiRegistry, cleanup }
}

test('apiSaveModel persists normalized matchIds and returns them in apiModelsPayload', async () => {
  const host = await createHost()
  try {
    const saveRes = await host.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: {
        name: '本地 Qwen',
        provider: 'ollama',
        currency: 'CNY',
        keyRef: 'LOCAL_KEY',
        baseUrl: 'http://127.0.0.1:11434/v1',
        matchIds: [' qwen3.8-27b ', 'qwen3.8-27b', 'ab', '', 'llama3.3'],
      },
    })
    assert.equal(saveRes.statusCode, 200)
    assert.equal(saveRes.data.ok, true)

    const reg = host.readApiRegistry()
    assert.equal(reg.models.length, 1)
    assert.deepEqual(reg.models[0].matchIds, ['qwen3.8-27b', 'llama3.3'])

    const listRes = await host.request('GET', '/dsh-whale/api-models.json')
    assert.equal(listRes.statusCode, 200)
    const saved = listRes.data.models.find((m) => m.id === saveRes.data.id)
    assert.ok(saved)
    assert.deepEqual(saved.matchIds, ['qwen3.8-27b', 'llama3.3'])
  } finally {
    host.cleanup()
  }
})

test('apiSaveModel preserves matchIds when omitted, caps at 12, and clears on empty array or null', async () => {
  const host = await createHost()
  try {
    const createRes = await host.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: {
        name: 'Local Model',
        provider: 'ollama',
        keyRef: 'LOCAL_KEY',
        matchIds: ['qwen3.8-27b'],
      },
    })
    assert.equal(createRes.statusCode, 200)
    const id = createRes.data.id

    // Omitting matchIds in a partial update keeps existing matchIds intact
    const partialRes = await host.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: {
        id,
        name: 'Local Model Renamed',
        provider: 'ollama',
        keyRef: 'LOCAL_KEY',
      },
    })
    assert.equal(partialRes.statusCode, 200)
    assert.deepEqual(host.readApiRegistry().models[0].matchIds, ['qwen3.8-27b'])

    // Caps deduplicated entries at 12 (case-insensitive dedupe, preserving original casing)
    const many = ['KW_01', 'kw_01', ...Array.from({ length: 14 }, (_, i) => `kw_${String(i + 2).padStart(2, '0')}`)]
    const capRes = await host.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: { id, name: 'Local Model Renamed', provider: 'ollama', keyRef: 'LOCAL_KEY', matchIds: many },
    })
    assert.equal(capRes.statusCode, 200)
    assert.equal(host.readApiRegistry().models[0].matchIds.length, 12)
    assert.equal(host.readApiRegistry().models[0].matchIds[0], 'KW_01')

    // Explicit empty array clears custom matchIds
    const clearArrRes = await host.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: { id, name: 'Local Model Renamed', provider: 'ollama', keyRef: 'LOCAL_KEY', matchIds: [] },
    })
    assert.equal(clearArrRes.statusCode, 200)
    assert.equal(host.readApiRegistry().models[0].matchIds, undefined)
    const listAfterClear = await host.request('GET', '/dsh-whale/api-models.json')
    assert.deepEqual(listAfterClear.data.models.find((m) => m.id === id).matchIds, [])

    // Re-set then clear with null
    await host.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: { id, name: 'Local Model Renamed', provider: 'ollama', keyRef: 'LOCAL_KEY', matchIds: ['phi-4'] },
    })
    assert.deepEqual(host.readApiRegistry().models[0].matchIds, ['phi-4'])
    await host.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: { id, name: 'Local Model Renamed', provider: 'ollama', keyRef: 'LOCAL_KEY', matchIds: null },
    })
    assert.equal(host.readApiRegistry().models[0].matchIds, undefined)
  } finally {
    host.cleanup()
  }
})

test('saved matchIds drive custom pricing (including zero-cost local models) and event attribution', async () => {
  // 1) Zero-price local model: must not fall back to PRICING._default
  const freeHost = await createHost()
  try {
    const saveFree = await freeHost.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: {
        name: '本地模型',
        provider: 'ollama',
        currency: 'CNY',
        keyRef: 'LOCAL_KEY',
        matchIds: ['qwen3.8-27b'],
        price: { hit: 0, miss: 0, out: 0, cur: 'CNY' },
      },
    })
    assert.equal(saveFree.statusCode, 200)

    freeHost.emitSessionEvent({ id: 's1' }, {
      type: 'assistant/message',
      data: {
        turn: 1,
        usage: { inputTokens: 50000, cacheReadTokens: 0, outputTokens: 25000 },
        message: { source: { model: 'qwen3.8-27b' } },
      },
    })
    freeHost.emitSessionEvent({ id: 's1' }, { type: 'turn/end', data: {} })

    const lastTurnRes = await freeHost.request('GET', '/dsh-whale/last-turn.json')
    assert.equal(lastTurnRes.statusCode, 200)
    assert.equal(lastTurnRes.data.amount, null)
  } finally {
    freeHost.cleanup()
  }

  // 2) Custom non-zero price + event attribution via saved matchIds
  const paidHost = await createHost()
  try {
    const savePaid = await paidHost.request('POST', '/dsh-whale/api-models.json', {
      action: 'save',
      model: {
        name: '自定义计费模型',
        provider: 'ollama',
        currency: 'CNY',
        keyRef: 'LOCAL_KEY',
        matchIds: ['qwen3.8-27b'],
        price: { hit: 1, miss: 2, out: 4, cur: 'CNY' },
      },
    })
    assert.equal(savePaid.statusCode, 200)

    paidHost.emitSessionEvent({ id: 's2' }, {
      type: 'assistant/message',
      data: {
        turn: 1,
        usage: { inputTokens: 1000000, cacheReadTokens: 0, outputTokens: 500000 },
        message: { source: { model: 'qwen3.8-27b' } },
      },
    })
    paidHost.emitSessionEvent({ id: 's2' }, { type: 'turn/end', data: {} })

    const lastTurnRes = await paidHost.request('GET', '/dsh-whale/last-turn.json')
    assert.equal(lastTurnRes.statusCode, 200)
    assert.equal(lastTurnRes.data.amount, 4)

    const listRes = await paidHost.request('GET', '/dsh-whale/api-models.json')
    const saved = listRes.data.models.find((m) => m.id === savePaid.data.id)
    assert.ok(saved)
    assert.equal(saved.todayUsage, 4)
    assert.equal(saved.usageSource, 'events')
  } finally {
    paidHost.cleanup()
  }
})
