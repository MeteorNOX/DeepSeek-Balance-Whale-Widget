// 只提供业务时间。动画、超时、节流及任务时长沿用原时钟。
const HOUR = 3600000
export function networkClock({wall = Date.now, mono = () => performance.now(),
  request = (...args) => fetch(...args)} = {}) {
  let enabled = true, probe = false, sample, pending, inflight
  let nextProbe = 0, nextManual = 0, generation = 0
  function configure(settings = {}) {
    const on = settings?.networkClock !== false
    const extra = settings?.clockProbe === true
    if (enabled !== on || extra !== probe) generation++
    enabled = on
    probe = extra
    if (!enabled) { sample = pending = null }
  }
  function current() {
    const local = wall()
    if (!enabled || !sample) return local
    const elapsed = mono() - sample.tick
    // 系统休眠或手动改钟后，等下一份可靠响应重新锚定。
    if (elapsed < 0 || elapsed > 24*HOUR || Math.abs(local - sample.local - elapsed) > 3000) {
      sample = pending = null
      return local
    }
    return Math.round(sample.time + elapsed)
  }
  function begin() { return {local:wall(), tick:mono(), generation} }
  function accept(response, start, source = 'balance') {
    if (!enabled || generation !== start.generation || response.redirected) return false
    const date = response.headers?.get?.('date')
    const age = response.headers?.get?.('age')
    const server = Date.parse(date)
    const tick = mono(), local = wall(), rtt = tick - start.tick
    if (!Number.isFinite(server) || (age != null && Number(age) !== 0) ||
        rtt < 0 || rtt > 2000 || Math.abs(local-start.local-rtt) > 1000) return false
    // HTTP Date 为整秒，按该秒中点和半程延迟估算到达时刻。
    const time = server + 500 + rtt/2
    const offset = time - local
    if (Math.abs(offset) > 86400000) return false
    const delta = time - current()
    if (Math.abs(delta) > 2000 && !(pending && tick-pending.tick < 5*60000 &&
        Math.abs(offset-pending.offset) < 1500)) {
      pending = {offset,tick}
      return false
    }
    pending = null
    // 避免 Date 的量化误差导致整秒倒计时来回跳。
    sample = {time:sample && Math.abs(delta)<750 ? time-delta : time, local, tick, source}
    return true
  }
  function status() {
    const now = current()
    return {enabled, probe, now, offset:Math.round(now-wall()), source: sample?.source || 'local',
      ageMs:sample ? Math.round(mono()-sample.tick) : null, confirming:!!pending}
  }
  // 固定官方域名、匿名 HEAD，不携带用户密钥。自动兜底须显式开启。
  async function check(manual = false) {
    if (!enabled) return false
    if (inflight) return inflight
    const at = mono()
    current()
    if (manual ? at < nextManual : (!probe || at < nextProbe || (sample && at-sample.tick < 6*HOUR))) return false
    nextManual = at + 10000
    nextProbe = at + 6*HOUR
    const rev = generation
    inflight = (async () => {
      try {
        for (let i=0; i<2 && rev === generation; i++) {
          const start = begin()
          const res = await request('https://api.deepseek.com/', {
            method:'HEAD', redirect:'error', cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(2500)
          })
          // 匿名访问 API 根地址通常返回 401，同样有服务器 Date。
          if (!res.ok && res.status !== 401) return false
          if (accept(res, start, 'probe')) return true
          if (!pending) break
        }
      } catch {}
      return false
    })()
    try { return await inflight } finally { inflight = null }
  }
  return {configure, now:current, begin, accept, status, check}
}
