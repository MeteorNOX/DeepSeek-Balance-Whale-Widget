// 2027 节假日谷价回归（#352）：从 lib/index.js 切出真实 HOLIDAY_VALLEY / isHolidayValley / isPeakTime
// 在 vm 里跑，不抄第二份实现；覆盖 2027 春节（2/5–2/13，9 天）与国庆（10/1–10/7，7 天）全天谷价、
// 调休上班周末仍谷价、峰时段边界、2026 生效边界与下发清单。
// 依据：lib/index.js 的 HOLIDAY_VALLEY 表（国办发明电〔2026〕10 号）与 PEAK_HOURS = [9,12],[14,18]。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test, run, installFatalHandlers, LIB } from './harness.mjs'

installFatalHandlers()

function sliceFrom(text, needle) {
  const i = text.indexOf(needle)
  if (i < 0) return ''
  let j = text.indexOf('{', i)
  let depth = 0
  for (; j < text.length; j++) {
    if (text[j] === '{') depth++
    else if (text[j] === '}') { depth--; if (depth === 0) return text.slice(i, j + 1) }
  }
  return ''
}

const HOST = path.join(LIB, 'index.js')
const src = fs.readFileSync(HOST, 'utf8')

function extract() {
  const need = (re, label) => {
    const m = re.exec(src)
    assert.ok(m, `lib/index.js 缺少 ${label}（2027 节假日/峰谷实现被改动？）`)
    return m[0]
  }
  const pieces = [
    need(/const PEAK_HOURS = \[[\s\S]*?\n\]/, 'PEAK_HOURS'),
    need(/const HOLIDAY_VALLEY = \{[\s\S]*?\n\}/, 'HOLIDAY_VALLEY'),
    need(/const WEEKEND_VALLEY_FROM_SEC = [^\n]+/, 'WEEKEND_VALLEY_FROM_SEC'),
    need(/const HOLIDAY_VALLEY_FROM_SEC = [^\n]+/, 'HOLIDAY_VALLEY_FROM_SEC'),
    need(/const HOLIDAY_VALLEY_LIST = [^\n]+/, 'HOLIDAY_VALLEY_LIST'),
    need(/function isHolidayValley\(/, 'isHolidayValley'),
  ]
  pieces[pieces.length - 1] = sliceFrom(src, 'function isHolidayValley(')
  const peak = sliceFrom(src, 'function isPeakTime(')
  assert.ok(peak.length > 100, 'lib/index.js 缺少 isPeakTime')
  pieces.push(peak)
  // eslint-disable-next-line no-new-func
  const api = new Function(pieces.join('\n') + '\nreturn { isPeakTime, isHolidayValley, HOLIDAY_VALLEY, HOLIDAY_VALLEY_LIST, HOLIDAY_VALLEY_FROM_SEC };')()
  return api
}

const api = extract()
const { isPeakTime, isHolidayValley, HOLIDAY_VALLEY_LIST } = api
// 北京时间 → epoch 秒
const bj = (y, m, d, hh, mm) => Math.floor(Date.UTC(y, m - 1, d, hh - 8, mm || 0) / 1000)
// isHolidayValley 的入参是 isPeakTime 内构造的“北京日历日”Date（epoch 秒 +8h 平移），按其真实签名调用
const bjDate = (y, m, d, hh, mm) => new Date(bj(y, m, d, hh || 0, mm || 0) * 1000 + 8 * 3600 * 1000)

test('2027 春节（2/5–2/13，9 天）：每天全天谷价，工作日峰时段也返回 false', () => {
  const days = ['05', '06', '07', '08', '09', '10', '11', '12', '13']
  for (const dd of days) {
    const date = `2027-02-${dd}`
    assert.equal(isHolidayValley(bjDate(2027, 2, Number(dd), 10, 30)), true, `${date} 应命中 HOLIDAY_VALLEY`)
    assert.equal(isPeakTime(bj(2027, 2, Number(dd), 10, 30)), false, `${date} 10:30（北京）应为谷价`)
    assert.equal(isPeakTime(bj(2027, 2, Number(dd), 15, 0)), false, `${date} 15:00（北京）应为谷价`)
  }
  // 节前/节后工作日峰时段仍为峰价（对照，防表扩大化）
  assert.equal(isPeakTime(bj(2027, 2, 4, 10, 30)), true, '2027-02-04（周四）10:30 应为峰价')
  assert.equal(isPeakTime(bj(2027, 2, 15, 10, 30)), true, '2027-02-15（周一）10:30 应为峰价')
})

test('2027 国庆（10/1–10/7，7 天）：每天全天谷价，节后 10/8（周五）峰时段恢复峰价', () => {
  for (let dd = 1; dd <= 7; dd++) {
    const date = `2027-10-0${dd}`
    assert.equal(isHolidayValley(bjDate(2027, 10, dd, 10, 30)), true, `${date} 应命中 HOLIDAY_VALLEY`)
    assert.equal(isPeakTime(bj(2027, 10, dd, 10, 30)), false, `${date} 10:30（北京）应为谷价`)
    assert.equal(isPeakTime(bj(2027, 10, dd, 16, 0)), false, `${date} 16:00（北京）应为谷价`)
  }
  assert.equal(isPeakTime(bj(2027, 10, 1, 9, 0)), false, '2027-10-01（周五）09:00 应为谷价')
  assert.equal(isPeakTime(bj(2027, 10, 8, 10, 30)), true, '2027-10-08（周五）10:30 应为峰价')
  assert.equal(isPeakTime(bj(2027, 10, 9, 10, 30)), false, '2027-10-09（周六，调休上班）仍按周末谷价')
})

test('2027 其余节假日（元旦/清明/劳动节/端午/中秋）覆盖，共 29 天', () => {
  const expect = {
    '2027-01-01': 1, '2027-01-02': 1, '2027-01-03': 1,
    '2027-04-03': 1, '2027-04-04': 1, '2027-04-05': 1,
    '2027-05-01': 1, '2027-05-02': 1, '2027-05-03': 1, '2027-05-04': 1, '2027-05-05': 1,
    '2027-06-09': 1, '2027-09-15': 1,
  }
  for (const date of Object.keys(expect)) {
    assert.ok(HOLIDAY_VALLEY_LIST.includes(date), `清单缺少 ${date}`)
    const [y, m, d] = date.split('-').map(Number)
    assert.equal(isHolidayValley(bjDate(y, m, d, 10, 30)), true, `${date} 应命中 HOLIDAY_VALLEY`)
  }
  const y2027 = HOLIDAY_VALLEY_LIST.filter((d) => d.startsWith('2027-'))
  assert.equal(y2027.length, 29, '2027 年法定放假日应为 29 天（3+9+3+5+1+1+7）')
  // 下拉/倒计时用的清单必须有序且与表一致
  assert.deepEqual(y2027, [...y2027].sort(), 'peakHolidays 清单应按日期升序')
  // 调休上班日落在周末：按周末谷价，无需单列（不能因“工作日”误判为峰价）
  for (const [m, d] of [[1, 31], [2, 14], [5, 8], [9, 26], [10, 9]]) {
    assert.equal(isHolidayValley(bjDate(2027, m, d, 10, 30)), false, `2027-${m}-${d} 是调休上班日，不应列入放假表`)
    assert.equal(isPeakTime(bj(2027, m, d, 10, 30)), false, `2027-${m}-${d} 是周末，10:30 应为谷价`)
    assert.equal(isPeakTime(bj(2027, m, d, 20, 0)), false, `2027-${m}-${d} 是周末，20:00 应为谷价`)
  }
})

test('峰谷时段边界：工作日 09:00–12:00、14:00–18:00 为峰，其余（含午休）为谷', () => {
  // 2027-03-03（周三）普通工作日
  assert.equal(isPeakTime(bj(2027, 3, 3, 8, 59)), false, '08:59 应谷价')
  assert.equal(isPeakTime(bj(2027, 3, 3, 9, 0)), true, '09:00 应峰价')
  assert.equal(isPeakTime(bj(2027, 3, 3, 11, 59)), true, '11:59 应峰价')
  assert.equal(isPeakTime(bj(2027, 3, 3, 12, 0)), false, '12:00 应谷价（午休）')
  assert.equal(isPeakTime(bj(2027, 3, 3, 13, 59)), false, '13:59 应谷价')
  assert.equal(isPeakTime(bj(2027, 3, 3, 14, 0)), true, '14:00 应峰价')
  assert.equal(isPeakTime(bj(2027, 3, 3, 17, 59)), true, '17:59 应峰价')
  assert.equal(isPeakTime(bj(2027, 3, 3, 18, 0)), false, '18:00 应谷价')
  assert.equal(isPeakTime(bj(2027, 3, 6, 10, 30)), false, '周六 10:30 应谷价')
  assert.equal(isPeakTime(bj(2027, 3, 7, 10, 30)), false, '周日 10:30 应谷价')
  assert.equal(isPeakTime('not-a-number'), false, '非法入参应回退谷价（false）')
})

test('2026 生效边界：2026-10-01（周四）节假日全天谷价，此前 2026-09-18 不适用节假日分支', () => {
  assert.equal(isHolidayValley(bjDate(2026, 10, 1, 10, 30)), true, '2026-10-01 应在放假表')
  assert.equal(isPeakTime(bj(2026, 10, 1, 10, 30)), false, '2026-10-01 10:30 应为谷价')
  // 2026-09-18（周五）早于 HOLIDAY_VALLEY_FROM_SEC（北京 2026-09-19 00:00）→ 峰时段仍按峰价
  assert.equal(isPeakTime(bj(2026, 9, 18, 10, 30)), true, '2026-09-18 10:30 应为峰价（节假日规则尚未生效）')
  // 生效日当天（2026-09-19 为周六）→ 周末谷价；下周一 2026-09-21 10:30 恢复峰价
  assert.equal(isPeakTime(bj(2026, 9, 21, 10, 30)), true, '2026-09-21（周一）10:30 应为峰价')
})

await run({ name: 'host-holiday' })
