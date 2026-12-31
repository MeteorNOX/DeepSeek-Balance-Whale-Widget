// 本地 HTTP 测试服务器（127.0.0.1 随机端口）与请求辅助，供 custom-http / 路由测试使用。
import http from 'node:http'

/**
 * @param {(req: http.IncomingMessage, res: http.ServerResponse, body: string, hits: Array) => void|Promise<void>} handler
 */
export async function startServer(handler) {
  const hits = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const hit = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body,
      }
      hits.push(hit)
      try {
        await handler(req, res, body, hits, hit)
      } catch (err) {
        try {
          res.statusCode = 500
          res.end('handler error: ' + (err && err.message))
        } catch { /* ignore */ }
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = server.address().port
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    hits,
    server,
    async close() {
      try { server.closeAllConnections?.() } catch { /* ignore */ }
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

/** 发 JSON 响应。 */
export function sendJson(res, status, obj) {
  const text = JSON.stringify(obj)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(text)
}

/** 从 buildRequest 结果里取 header（兼容 plain object 与 [{name,value}] 两种表示）。 */
export function headerValue(req, name) {
  const lower = name.toLowerCase()
  const h = req && req.headers
  if (!h) return undefined
  if (Array.isArray(h)) {
    const row = h.find((x) => x && String(x.name).toLowerCase() === lower)
    return row ? row.value : undefined
  }
  for (const k of Object.keys(h)) {
    if (k.toLowerCase() === lower) return h[k]
  }
  return undefined
}
