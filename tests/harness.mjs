// 零依赖测试骨架：每个 tests/*.test.mjs 导入 { test, run }，顺序执行并打印
// 机器可读末行 `HARNESS_RESULT {...}` 供 tests/run.mjs 汇总。
// 断言用 node:assert/strict；不引入任何第三方包。
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const ASSETS = path.join(REPO_ROOT, 'assets')
export const LIB = path.join(REPO_ROOT, 'lib')

const queue = []

/** 注册一个测试；fn 可为 async，抛错即失败。 */
export function test(name, fn) {
  queue.push({ name, fn })
}

/** 记录一个未执行项（原因必须写明，不伪造通过）。 */
export function skip(name, reason) {
  queue.push({ name, skip: String(reason || 'unavailable') })
}

function fmtError(err) {
  const msg = err && err.stack ? err.stack : String(err)
  return msg.split('\n').slice(0, 12).join('\n')
}

/**
 * 执行已注册测试。
 * @param {{name?: string, timeoutMs?: number}} [opts]
 */
export async function run(opts = {}) {
  const file = path.basename(process.argv[1] || 'tests')
  const title = opts.name || file.replace(/\.test\.mjs$/, '')
  const timeoutMs = opts.timeoutMs || 60000
  let pass = 0
  let fail = 0
  let skipped = 0
  const failed = []
  console.log(`\n== ${title} (${queue.length} tests) ==`)
  for (const t of queue) {
    if (t.skip) {
      skipped++
      console.log(`  - SKIP ${t.name} :: ${t.skip}`)
      continue
    }
    const t0 = Date.now()
    try {
      await Promise.race([
        Promise.resolve().then(t.fn),
        new Promise((_, rej) => {
          const timer = setTimeout(() => rej(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs)
          if (timer.unref) timer.unref()
        }),
      ])
      pass++
      console.log(`  + PASS ${t.name} (${Date.now() - t0}ms)`)
    } catch (err) {
      fail++
      failed.push(t.name)
      console.log(`  x FAIL ${t.name} (${Date.now() - t0}ms)`)
      console.log('    ' + fmtError(err).replace(/\n/g, '\n    '))
    }
  }
  console.log(`HARNESS_RESULT ${JSON.stringify({ file, pass, fail, skip: skipped, failed })}`)
  // 未捕获异常/未处理拒绝要显式失败，不让 runner 误判通过。
  if (fail > 0) process.exitCode = 1
  return { pass, fail, skip: skipped }
}

/** 把未捕获异常记为失败并退出 1（runner 只看退出码）。 */
export function installFatalHandlers() {
  process.on('uncaughtException', (err) => {
    console.error('UNCAUGHT: ' + fmtError(err))
    process.exit(1)
  })
  process.on('unhandledRejection', (err) => {
    console.error('UNHANDLED_REJECTION: ' + fmtError(err))
    process.exit(1)
  })
}
