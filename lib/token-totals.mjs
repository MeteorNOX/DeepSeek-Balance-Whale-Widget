import { addMoney } from './accounting.mjs'

const fields = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']
function empty() {
  return {input:0, cacheRead:0, cacheWrite:0, output:0, reasoning:0,
    total:0, unclassified:0, amount:0, currency:'CNY'}
}
function bucket() { return {...empty(), byModel:Object.create(null)} }

function fold(acc, row) {
  const classified = (Number(row.input)||0) + (Number(row.cacheRead)||0) +
    (Number(row.cacheWrite)||0) + (Number(row.output)||0)
  const total = Number.isFinite(Number(row.tokens)) ? Number(row.tokens) : classified
  for (const k of fields) acc[k] += Number(row[k]) || 0
  acc.total += total
  // reasoning 已包含在 output 中。旧账本可能只有总量。
  acc.unclassified += Math.max(0, total - classified)
  acc.amount = addMoney(acc.amount, Number(row.cost) || 0)
}
function add(stats, row) {
  const name = String(row.model || '未知')
  if (!Object.hasOwn(stats.byModel, name)) {
    Object.defineProperty(stats.byModel, name, {value:empty(), enumerable:true, writable:true})
  }
  fold(stats, row)
  fold(stats.byModel[name], row)
}

function identity(row) {
  // 旧版先写归档再写主账本，异常退出可能在两处留下同一行。
  // 没有时间戳时无法判定重复。同一文件里的等值记录仍按出现次数计入。
  if (!Number.isFinite(row?.ts)) return null
  return JSON.stringify(Object.keys(row).sort().map(k => [k,row[k]]))
}

export function initializeTotals(ledger, archive, day) {
  const events = ledger.events || []
  const stats = {
    version:1, indexed:events.length, all:bucket(), daily:{[day]:bucket()},
    migration:{archived:archive.length, overlap:0, possibleTruncation:archive.length >= 200000}
  }
  const matches = new Map(), times = new Set()
  for (const row of events) {
    if (!row) continue
    const key = archive.length && identity(row)
    if (key) { times.add(row.ts); matches.set(key, (matches.get(key)||0)+1) }
    include(stats, row, day)
  }
  for (const row of archive) {
    if (!row) continue
    const key = times.has(row.ts) && identity(row)
    if (key && matches.get(key)) {
      matches.set(key, matches.get(key)-1)
      stats.migration.overlap++
    } else include(stats, row, day)
  }
  ledger.lifetime = stats
  return stats
}

function include(stats, row, day) {
  add(stats.all, row)
  if (row.day === day || Object.hasOwn(stats.daily, row.day)) {
    add(stats.daily[row.day] ||= bucket(), row)
  }
}

// 在账本锁内调用，处理上一次提交后新增、尚未计入的行。归档不冲减累计。
export function syncTotals(ledger, day, readArchive) {
  const events = ledger.events || []
  const stats = ledger.lifetime
  if (!stats) return initializeTotals(ledger, readArchive(), day)
  if (stats.version !== 1 || !stats.all?.byModel || !stats.daily ||
      !Number.isSafeInteger(stats.indexed) || stats.indexed < 0) throw new Error('累计统计格式无效')
  const start = Math.min(stats.indexed, events.length)
  if (!Object.hasOwn(stats.daily,day)) {
    // 跨日首次访问或系统校时跨过零点，只重建当天，不扫描历史归档。
    const today = stats.daily[day] = bucket()
    for (let i=0; i<start; i++) if (events[i]?.day === day) add(today,events[i])
    for (const k of Object.keys(stats.daily)) {
      if (Math.abs(Date.parse(k)-Date.parse(day)) > 86400000) delete stats.daily[k]
    }
  }
  for (let i=start; i<events.length; i++) if (events[i]) include(stats,events[i],day)
  stats.indexed = events.length
  return stats
}
