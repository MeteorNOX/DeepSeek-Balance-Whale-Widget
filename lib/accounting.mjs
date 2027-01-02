// Balance observations are not a transaction API. Keep them separate from
// token estimates and require explicit credits/debits for reconciliation.
export const ACCOUNTING_VERSION = 1
const SCALE = 100000000

export function moneyUnits(value) {
  const n = Number(value)
  const units = Math.round(n * SCALE)
  if (!Number.isFinite(n) || !Number.isSafeInteger(units)) throw new Error('金额无效或超出可记账范围')
  return units
}

export function preciseMoney(value) { return moneyUnits(value) / SCALE }
export function addMoney(a, b) { return sumMoney([a, b]) }
export function sumMoney(values) {
  let units = 0
  for (const value of values) units += moneyUnits(value)
  if (!Number.isSafeInteger(units)) throw new Error('金额合计超出可记账范围')
  return units / SCALE
}

export function beijingDay(time = Date.now()) {
  const d = new Date(Number(time) + 8 * 3600000)
  if (!Number.isFinite(d.getTime())) throw new Error('无效的观测时间')
  return d.toISOString().slice(0, 10)
}

export function dayOffset(day, offset) {
  return beijingDay(Date.parse(day + 'T00:00:00+08:00') + offset * 86400000)
}

// v789（issue #184）：partialDay 改为**按实际观测缺口就地计算**，不再是硬编码 true。
//   为什么要有这个：记账只发生在「客户端界面开着 + 余额能取到」的时候，任一条不成立就完全不观测；
//   跨零点的那一段（新建当日行时 openingUnits 直接取"此刻余额"）会被新当天的起点吞掉，
//   于是「今日已用」长期显示一个明显偏小的数字，而界面上**没有任何"这是部分数据"的提示**。
//   判据（issue 里给出的算法）：观测起点距当日 00:00、或（对已经过去的日子）最后一次观测距次日 00:00，
//   超过 GAP_MS 就视为部分数据。正常运行时两个缺口都只有几分钟 ⇒ false，不会误伤正常日。
const PARTIAL_GAP_MS = 10 * 60 * 1000
function partialDayOf(day, row, now) {
  try {
    const start = Date.parse(String(day) + 'T00:00:00+08:00')
    if (!Number.isFinite(start)) return true
    const end = start + 86400000
    const first = Number(row && row.firstAt)
    const last = Number(row && row.lastAt)
    if (!Number.isFinite(first) || !Number.isFinite(last)) return true
    const beforeGap = first - start
    const afterGap = Number(now) >= end ? (end - last) : 0
    return beforeGap > PARTIAL_GAP_MS || afterGap > PARTIAL_GAP_MS
  } catch (err) { return true }
}
export function partialDayInfo(day, row, now = Date.now()) {
  const start = Date.parse(String(day) + 'T00:00:00+08:00')
  const partialDay = partialDayOf(day, row, now)
  const first = Number(row && row.firstAt)
  const last = Number(row && row.lastAt)
  return {
    partialDay,
    // 给界面用：从几点才开始有观测（缺口在起点）/ 那天几点之后就没再观测（缺口在末尾）
    observedFromMs: Number.isFinite(first) ? first : null,
    observedToMs: Number.isFinite(last) ? last : null,
    leadingGapMs: Number.isFinite(first) && Number.isFinite(start) ? Math.max(0, first - start) : null,
    trailingGapMs: Number.isFinite(last) && Number.isFinite(start) && now >= start + 86400000 ? Math.max(0, start + 86400000 - last) : 0,
  }
}

function currentBook(ledger) {
  const a = ledger.accounting
  return a && a.version === ACCOUNTING_VERSION && a.books && a.books[a.active]
}

// v776（issue #163）：**按密钥指纹分本**造成的"旧账本看不见"。
// 背景：API key 路径的 scope = 密钥的 sha256 前 24 位 ⇒ 换/删 key 就是换一本账；
// 而 `currentBook()` 只认 `a.active`，于是换 key 之后：
//   · 更早的天数在界面上退化成「本地估算 ¥0.00」（数据其实还在 books[旧本].days 里）；
//   · 切换当天的数字只剩"切换之后那一小段"。
// 这里只补**展示侧**的聚合（不改写入、不做迁移、也不把不同账户的余额基线混在一起）：
function booksOf(ledger) {
  const a = ledger.accounting
  if (!a || a.version !== ACCOUNTING_VERSION || !a.books) return []
  const out = []
  for (const scope of Object.keys(a.books)) {
    const book = a.books[scope]
    if (!book || !book.days) continue
    out.push({ scope, book, active: scope === a.active, lastAt: Number(book.lastAt) || 0 })
  }
  return out
}

// 某一天在各记账本里的明细：当前本排最前，其余按"最近观测"倒序
export function bookBreakdown(ledger, day) {
  const rows = []
  for (const { scope, book, active, lastAt } of booksOf(ledger)) {
    const row = book.days[day]
    if (!row) continue
    rows.push({
      scope, currency: book.currency, active, lastAt,
      amount: preciseMoney(observedAmount(row)),
      firstObservedAt: row.firstAt, lastObservedAt: row.lastAt,
      needsReview: row.creditUnits > (row.correction ? row.correction.creditUnits : 0),
    })
  }
  return rows.sort((a, b) => (a.active === b.active ? (b.lastAt - a.lastAt) : (a.active ? -1 : 1)))
}

// 所有记账本的日期并集（原来只返回当前本的天数 ⇒ 换 key 后旧日期不进列表）
export function accountingDays(ledger) {
  const set = new Set()
  for (const { book } of booksOf(ledger)) for (const d of Object.keys(book.days || {})) set.add(d)
  return Array.from(set).sort()
}

function observedAmount(day) {
  const c = day.correction
  return (c ? c.amountUnits + day.debitUnits - c.debitUnits : day.debitUnits) / SCALE
}

function revisionOf(ledger, day) {
  return [ledger.accounting.active, day.day, day.firstAt, day.lastUnits,
    day.debitUnits, day.creditUnits, day.revision || 0].join(':')
}

export function balanceSummary(ledger, day = beijingDay(), now = Date.now()) {
  const book = currentBook(ledger)
  const row = book && book.days && book.days[day]
  if (!row) return null
  const correction = row.correction
  const needsReview = row.creditUnits > (correction ? correction.creditUnits : 0)
  const source = needsReview ? 'balance-needs-review' : correction ? 'balance-corrected' : 'balance-observed'
  return {
    day, amount: preciseMoney(observedAmount(row)), currency: book.currency, source,
    label: needsReview ? '已观测消费 · 待核对余额调整' : correction ? '已校正消费' : '已观测消费',
    firstObservedAt: row.firstAt, lastObservedAt: row.lastAt,
    openingBalance: row.openingUnits / SCALE, currentBalance: row.lastUnits / SCALE,
    observedDecrease: row.debitUnits / SCALE, observedIncrease: row.creditUnits / SCALE,
    needsReview, revision: revisionOf(ledger, row),
    ...partialDayInfo(day, row, now),
    credits: correction ? correction.creditsUnits / SCALE : null,
    otherDebits: correction ? correction.otherDebitsUnits / SCALE : null,
    correctedAt: correction ? correction.at : null,
  }
}

// Mutates the caller-owned ledger; this module itself never reads or writes files.
export function observeBalance(ledger, snapshot) {
  const at = Number(snapshot.at ?? Date.now())
  const day = beijingDay(at)
  const units = moneyUnits(snapshot.balance)
  const currency = String(snapshot.currency || 'CNY').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('余额币种无效')
  const scope = String(snapshot.scope || 'default')
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(scope)) throw new Error('账户标识无效')
  const context = scope + '-' + currency
  let a = ledger.accounting
  if (!a || a.version !== ACCOUNTING_VERSION) {
    // Legacy totals have no trustworthy recharge metadata. Preserve them for
    // reference; begin a new explicitly timed observation window.
    a = ledger.accounting = {
      version: ACCOUNTING_VERSION, active: context, books: {}, migratedAt: at,
      legacyHistory: { ...(ledger.history || {}) },
    }
  }
  a.books ||= {}
  let book = a.books[context]
  if (!book) book = a.books[context] = { currency, days: {} }
  // Ignore duplicate/out-of-order samples, including a late sample from yesterday.
  if (book.lastAt != null && at <= book.lastAt) return balanceSummary(ledger, ledger.date, at)
  a.active = context
  let row = book.days[day]
  if (!row) {
    row = book.days[day] = {
      day, firstAt: at, lastAt: at, openingUnits: units, lastUnits: units,
      debitUnits: 0, creditUnits: 0, revision: 0, correction: null,
    }
  } else {
    const delta = row.lastUnits - units
    if (delta > 0) row.debitUnits += delta
    if (delta < 0) row.creditUnits -= delta
    row.lastUnits = units
    row.lastAt = at
  }
  book.lastAt = at
  ledger.date = day
  // Compatibility fields for the existing UI and old settings writers.
  ledger.dayStart = row.openingUnits / SCALE
  ledger.lastBalance = row.lastUnits / SCALE
  const summary = balanceSummary(ledger, day, at)
  ledger.todayUsage = summary.amount
  ledger.history ||= {}
  ledger.history[day] = summary.amount
  return summary
}

function adjustmentUnits(value, required = false) {
  if (value === '' || value === null || value === undefined) {
    if (required) throw new Error('请填写本统计区间的累计到账金额，未充值请填 0')
    return 0
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/.test(String(value))) {
    throw new Error('金额须为非负数，最多保留 8 位小数')
  }
  const units = moneyUnits(value)
  if (units < 0) throw new Error('金额不能为负数')
  return units
}

export function reconcileBalance(ledger, input, now = Date.now()) {
  const day = String(input.day || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('请选择有效的记账日期')
  const book = currentBook(ledger)
  const row = book && book.days && book.days[day]
  if (!row) throw new Error('这一天没有余额观测记录，无法校正')
  if (input.revision !== revisionOf(ledger, row)) {
    const err = new Error('余额或校正记录已更新，请重新打开校正窗口后核对金额')
    err.status = 409
    throw err
  }
  if (input.action !== 'reset' && input.confirmed !== true) throw new Error('请先确认已核对本统计区间的全部余额调整')
  let correction = null
  if (input.action !== 'reset') {
    const creditsUnits = adjustmentUnits(input.credits, true)
    const otherDebitsUnits = adjustmentUnits(input.otherDebits)
    const amountUnits = row.openingUnits + creditsUnits - otherDebitsUnits - row.lastUnits
    if (!Number.isSafeInteger(amountUnits) || amountUnits < 0) {
      throw new Error('校正后消费为负或超出范围，请核对统计起点与累计到账金额')
    }
    correction = {
      at: Number(now), creditsUnits, otherDebitsUnits, amountUnits,
      debitUnits: row.debitUnits, creditUnits: row.creditUnits,
    }
  }
  row.correctionLog ||= []
  row.correctionLog.push({ at: Number(now), previous: row.correction, next: correction })
  if (row.correctionLog.length > 50) row.correctionLog.splice(0, row.correctionLog.length - 50)
  row.correction = correction
  row.revision = (row.revision || 0) + 1
  const summary = balanceSummary(ledger, day, now)
  ledger.history ||= {}
  ledger.history[day] = summary.amount
  if (ledger.date === day) ledger.todayUsage = summary.amount
  return summary
}

export function eventEstimate(ledger, day) {
  const lifetime = ledger.lifetime
  const saved = lifetime?.daily?.[day]?.amount
  if (lifetime?.version === 1 && lifetime.indexed === ledger.events?.length && Number.isFinite(saved)) return saved
  return sumMoney((Array.isArray(ledger.events) ? ledger.events : [])
    .filter(e => e.day === day).map(e => Number(e.cost) || 0))
}

// v886（用户报"今日已用 1.96，实际 12.91"）：余额差是**按密钥指纹分本**的 ⇒ 换过 API key 之后，
//   当天的消费被拆进多本，而旧实现只把 active 那本当"今日已用"（其余只塞进悬停提示）✗
//   ⇒ 换 key 的那天少显示一大段（本例：只显示 2.00，实际 12.95）。
// 合并规则（两种情形分开处理，目的是"不重复计"）：
//   · 与当前本**观测窗不重叠**（纯前一段 / 纯后一段）⇒ 时间上互补，**相加**；
//   · 与当前本**观测窗重叠** ⇒ 可能是同一账户的另一个 key（余额同源，两本看到的是同一批扣费）
//     ⇒ 只取较大者，不相加（宁可保守，也不虚高）。
function mergeBookSpend(observed, otherSame) {
  const from = Number(observed.firstObservedAt)
  const to = Number(observed.lastObservedAt)
  const hasWin = Number.isFinite(from) && Number.isFinite(to)
  let extra = 0
  let overlapMax = 0
  let mergedFrom = hasWin ? from : null
  let mergedTo = hasWin ? to : null
  let mergedCount = 0
  let overlapCount = 0
  for (const b of otherSame) {
    const bf = Number(b.firstObservedAt)
    const bt = Number(b.lastObservedAt)
    const bHasWin = Number.isFinite(bf) && Number.isFinite(bt)
    const overlaps = (hasWin && bHasWin) ? (Math.min(to, bt) > Math.max(from, bf)) : true
    if (overlaps) {
      overlapCount++
      if (Number(b.amount) > overlapMax) overlapMax = Number(b.amount)
    } else {
      mergedCount++
      extra = addMoney(extra, b.amount)
      if (mergedFrom === null || (Number.isFinite(bf) && bf < mergedFrom)) mergedFrom = bf
      if (mergedTo === null || (Number.isFinite(bt) && bt > mergedTo)) mergedTo = bt
    }
  }
  const base = Math.max(Number(observed.amount) || 0, overlapMax)
  const amount = addMoney(base, extra)
  const bits = []
  if (mergedCount) bits.push('另有 ' + mergedCount + ' 个历史记账本已并入（换过 API key，观测时段不重叠）· +' + extra.toFixed(2))
  if (overlapCount) bits.push(overlapCount + ' 个记账本与当前本时段重叠，按较大者计（' + overlapMax.toFixed(2) + '）以免同一账户重复计')
  return { amount, extra, from: mergedFrom, to: mergedTo, hint: bits.join('；') }
}

export function daySummary(ledger, day, now = Date.now()) {
  const observed = balanceSummary(ledger, day, now)
  const estimate = eventEstimate(ledger, day)
  const books = bookBreakdown(ledger, day)
  const others = books.filter(b => !b.active)
  // 同币种才谈"合计"；不同币种只列明本数
  const otherSame = others.filter(b => !observed || b.currency === observed.currency)
  const common = { eventEstimate: estimate, eventCurrency: 'CNY', bookBreakdown: books, bookCount: books.length }
  if (observed) {
    if (!otherSame.length) return { ...observed, ...common }
    // v886：时段不重叠的历史本**并入**当天金额（见 mergeBookSpend 的说明）
    const merged = mergeBookSpend(observed, otherSame)
    const tail = others.length > otherSame.length ? '（另有其它币种 ' + (others.length - otherSame.length) + ' 本未计入）' : ''
    // ⚠️ 不要把金额拼进 label：`label` 会被前端直接当"今日已用"的**前缀**显示
    //    （「<label> <金额>」），塞第二个数字会读成两个数。另给 historyHint 供面板/悬停提示用。
    return {
      ...observed, ...common,
      amount: merged.amount,
      otherBookAmount: merged.extra,
      historyHint: merged.hint + tail,
      // 观测窗按**所有并入的账本**合并：否则"当前本只有一小段"会被误标成 partialDay
      ...partialDayInfo(day, { firstAt: merged.from, lastAt: merged.to }, now),
    }
  }
  // 当前本没有这一天的记录，但别的记账本有（换/删过 API key）⇒ 显示成「已观测消费 · 历史账户」，
  // 而不是退化成「本地估算 ¥0.00」（issue #163：数据没丢，只是没有任何入口能再看到它）
  const fromOther = others[0]
  if (fromOther) {
    return {
      day, amount: fromOther.amount, currency: fromOther.currency,
      source: 'balance-observed-other-account', label: '已观测消费 · 历史账户',
      firstObservedAt: fromOther.firstObservedAt, lastObservedAt: fromOther.lastObservedAt,
      needsReview: fromOther.needsReview, ...common,
      ...partialDayInfo(day, { firstAt: fromOther.firstObservedAt, lastAt: fromOther.lastObservedAt }, now),
    }
  }
  // An explicit historical total (even zero) wins over a conflicting estimate.
  const history = ledger.accounting ? ledger.accounting.legacyHistory : ledger.history
  const h = history && history[day]
  const hasHistory = typeof h === 'number' && Number.isFinite(h)
  return {
    day, amount: hasHistory ? preciseMoney(h) : estimate, currency: 'CNY',
    source: hasHistory ? 'legacy' : 'events', label: hasHistory ? '旧版记录 · 未校正' : '本地估算',
    partialDay: true, ...common,
  }
}

export function recordWalletDelta(cur, remaining) {
  // A one-sample dip can be a partial wallet response. Reconcile only
  // the most recent drop, retaining earlier spending across top-ups.
  const last = cur.lastBalance, drop = cur.pendingDrop
  cur.pendingDrop = null
  if (typeof last === 'number' && remaining < last) {
    cur.pendingDrop = {from:last, before:cur.delta || 0}
    cur.delta = addMoney(cur.delta, last - remaining)
  } else if (drop && remaining > last && remaining <= drop.from) {
    cur.delta = addMoney(drop.before, drop.from - remaining)
  }
  cur.lastBalance = remaining
}
