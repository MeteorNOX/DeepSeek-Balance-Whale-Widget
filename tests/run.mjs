#!/usr/bin/env node
// 零依赖测试运行器：顺序运行 tests/*.test.mjs（每个文件独立子进程，隔离 env/模块缓存/全局桩），
// 汇总通过/失败/跳过与失败文件，任一失败或异常退出码非 0。
// 用法：node tests/run.mjs [--filter=<substr>] [--verbose]
import { spawnSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const filterArg = argv.find((a) => a.startsWith('--filter='))
const filter = filterArg ? filterArg.slice('--filter='.length) : ''
const verbose = argv.includes('--verbose')
const timeoutArg = argv.find((a) => a.startsWith('--timeout='))
const timeoutMs = timeoutArg ? Number(timeoutArg.slice('--timeout='.length)) || 180000 : 180000

const files = fs.readdirSync(HERE)
  .filter((f) => f.endsWith('.test.mjs'))
  .filter((f) => !filter || f.includes(filter))
  .sort()

if (!files.length) {
  console.error('tests/run.mjs: 没有找到 tests/*.test.mjs' + (filter ? `（filter=${filter}）` : ''))
  process.exit(1)
}

let gitHead = ''
try {
  gitHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
} catch { /* 非 git 环境不阻塞 */ }

console.log(`dsh-whale-widget tests  root=${ROOT}  node=${process.version}  git=${gitHead || 'n/a'}`)
console.log(`files=${files.length}  timeout=${timeoutMs}ms  ${new Date().toISOString()}`)

const rows = []
let totalPass = 0
let totalFail = 0
let totalSkip = 0

for (const f of files) {
  const t0 = Date.now()
  const res = spawnSync(process.execPath, [path.join(HERE, f)], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, WHALE_TESTS: '1' },
  })
  const ms = Date.now() - t0
  const out = String(res.stdout || '')
  const err = String(res.stderr || '')
  const combined = out + (err ? '\n[stderr]\n' + err : '')
  const m = /HARNESS_RESULT (\{.*\})/.exec(out)
  let result = null
  if (m) { try { result = JSON.parse(m[1]) } catch { /* ignore */ } }
  const timedOut = res.error && (res.error.code === 'ETIMEDOUT' || /timed out/i.test(String(res.error.message || '')))
  const exit = res.status
  // 「断言失败」是正常的 FAIL（退出码 1 且 HARNESS_RESULT 里 fail>0），不能记成 CRASH；
  // 只有拿不到 HARNESS_RESULT、超时、spawn 出错，或退出码非 0 却自称 0 失败时才算崩溃。
  const crashed = timedOut || !!res.error || !result || (exit !== 0 && result.fail === 0)
  const pass = result ? result.pass : 0
  const fail = result ? result.fail : (crashed ? 1 : 0)
  const skip = result ? result.skip : 0
  totalPass += pass
  totalFail += fail
  totalSkip += skip
  rows.push({ f, pass, fail, skip, exit, ms, crashed, timedOut, result })
  const flag = crashed ? 'CRASH' : fail ? 'FAIL ' : 'OK   '
  console.log(`\n[${flag}] ${f}  pass=${pass} fail=${fail} skip=${skip} exit=${exit == null ? 'null' : exit} ${(ms / 1000).toFixed(2)}s`)
  if (crashed) {
    if (res.error) console.log('  spawn error: ' + String(res.error.message || res.error))
    if (verbose || !result) {
      const lines = combined.split(/\r?\n/)
      console.log(lines.slice(-40).map((l) => '  | ' + l).join('\n'))
    } else {
      console.log('  (无 HARNESS_RESULT；用 --verbose 看完整输出)')
    }
  } else if (result && result.failed && result.failed.length) {
    console.log('  failed: ' + result.failed.join(' ; '))
    if (verbose) {
      const lines = combined.split(/\r?\n/)
      console.log(lines.slice(-60).map((l) => '  | ' + l).join('\n'))
    }
  }
}

const failedFiles = rows.filter((r) => r.crashed)
const problemFiles = rows.filter((r) => r.crashed || r.fail > 0)
console.log('\n================ 汇总 ================')
for (const r of rows) {
  const flag = r.crashed ? 'CRASH' : r.fail ? 'FAIL ' : 'OK   '
  console.log(`${flag} ${r.f.padEnd(32)} pass=${String(r.pass).padStart(3)} fail=${String(r.fail).padStart(2)} skip=${String(r.skip).padStart(2)} exit=${String(r.exit == null ? 'null' : r.exit).padEnd(4)} ${(r.ms / 1000).toFixed(2)}s`)
}
console.log(`\n总计: files=${files.length}  pass=${totalPass}  fail=${totalFail}  skip=${totalSkip}  failing_files=${problemFiles.length}`)
if (problemFiles.length) {
  console.log('失败文件: ' + problemFiles.map((r) => r.f + (r.crashed ? '(crash)' : '')).join(', '))
  if (failedFiles.length) console.log('崩溃/超时文件: ' + failedFiles.map((r) => r.f).join(', '))
  process.exitCode = 1
} else {
  process.exitCode = 0
}
