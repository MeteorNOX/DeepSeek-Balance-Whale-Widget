import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

// 通过排他创建目录占锁，兼容旧版同路径文件锁。只清理已退出进程的唯一标记。
function recover(lock) {
  try {
    const st = fs.lstatSync(lock)
    if (st.isSymbolicLink()) return
    if (st.isFile()) {
      // 旧版空文件没有进程标记，沿用原有的超时回收。
      if (!st.size && Date.now() - st.mtimeMs > 30000) fs.unlinkSync(lock)
      return
    }
    const names = fs.readdirSync(lock)
    if (!names.length && Date.now() - st.mtimeMs > 30000) { fs.rmdirSync(lock); return }
    const match = names.length === 1 && /^(\d+)-[a-f0-9-]{36}$/.exec(names[0])
    if (!match) return
    try { process.kill(Number(match[1]), 0); return }
    catch (e) { if (e.code !== 'ESRCH') return }
    fs.unlinkSync(path.join(lock, names[0]))
    fs.rmdirSync(lock)
  } catch {} // 持有者已变化时不能删除新的标记。
}

export function withUsageLock(dir, fn) {
  fs.mkdirSync(dir, {recursive:true})
  const lock = path.join(dir, 'usage.json.lock')
  const id = process.pid + '-' + randomUUID()
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break }
    catch (e) {
      if (e.code !== 'EEXIST') throw e
      if (i >= 7) throw new Error('账本正忙，请稍后重试')
      recover(lock)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  const marker = path.join(lock,id)
  try {
    fs.writeFileSync(marker, '', {flag:'wx'})
    if (fs.readdirSync(lock).length !== 1) throw new Error('账本锁异常')
    return fn()
  } finally {
    try { fs.unlinkSync(marker) } catch (e) {
      if (e.code !== 'ENOENT') console.warn('[whale-ledger] 释放锁标记失败', e.code)
    }
    try { fs.rmdirSync(lock) } catch (e) {
      if (e.code !== 'ENOENT') console.warn('[whale-ledger] 释放锁失败', e.code)
    }
  }
}

// 每轮一个待写文件。写入凭据与本轮所有明细一同提交，崩溃后即使残留文件也不重复入账。
export function turnJournal(dir, commit) {
  const folder = path.join(dir, 'pending-turns')
  const memory = new Map()
  let timer, delay = 400, stopped = false
  function stage() {
    for (const [name, rows] of memory) {
      fs.mkdirSync(folder, {recursive:true})
      const file = path.join(folder, name)
      fs.writeFileSync(file + '.tmp', JSON.stringify(rows), {mode:0o600})
      fs.renameSync(file + '.tmp', file)
      memory.delete(name)
    }
  }
  function flush() {
    clearTimeout(timer)
    try {
      stage()
      if (!fs.existsSync(folder)) return
      withUsageLock(dir, () => {
        const files = fs.readdirSync(folder).filter(n => /^[a-f0-9-]{36}\.json$/.test(n))
        if (!files.length) return
        const batches = []
        for (const name of files) {
          const file = path.join(folder, name)
          const data = fs.readFileSync(file,'utf8')
          let rows
          try { rows = JSON.parse(data) } catch {}
          if (!Array.isArray(rows) || !rows.length || rows.some(row => !Number.isFinite(row?.ts) || typeof row.day !== 'string')) {
            // 保留损坏的原件，避免一份异常文件阻塞所有后续轮次。
            fs.renameSync(file, file + '.corrupt-' + Date.now())
            console.warn('[whale-ledger] 已隔离损坏的待写明细', name)
            continue
          }
          batches.push({name, rows})
        }
        if (!batches.length) return
        commit(batches)
        for (const {name} of batches) fs.unlinkSync(path.join(folder,name))
      })
      delay = 400
    } catch (e) {
      console.warn('[whale-ledger] 明细暂未写入，将自动重试', e.code || e.message)
      if (!stopped) {
        timer = setTimeout(flush, delay)
        timer.unref?.()
        delay = Math.min(30000, delay * 2)
      }
    }
  }
  return {
    flush,
    append(rows) { memory.set(randomUUID()+'.json',rows); flush() },
    dispose() { stopped = true; clearTimeout(timer); if (memory.size) flush() },
  }
}
