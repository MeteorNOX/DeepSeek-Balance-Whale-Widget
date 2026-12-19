import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createInterface } from 'node:readline'

const COOKIE = 'dshw-overlay-session'
const START_MS = 30000
const STALE_MS = 6500
const GRACE_MS = 2500

function validSpeechPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function loopback(address) {
  return address === '::1' || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(address)
}

// 仅使用实际绑定的监听器。服务启动期间 getOrigin() 可能尚不可用。
function localOrigin(server) {
  try {
    const url = new URL(server.getOrigin())
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/') return null
    return loopback(host) ? url : null
  } catch { return null }
}

function localRequest(req, origin) {
  if (!origin || !loopback(req.socket?.remoteAddress)) return false
  const host = req.headers?.host
  return host === origin.host || host === 'localhost' + (origin.port ? ':' + origin.port : '')
}

function matchesCookie(raw, token) {
  if (!token || typeof raw !== 'string') return false
  const values = raw.split(';').map(part => part.trim()).filter(part => part.startsWith(COOKIE + '='))
  if (values.length !== 1) return false
  const value = Buffer.from(values[0].slice(COOKIE.length + 1))
  return value.length === token.length && timingSafeEqual(value, Buffer.from(token))
}

export function createDesktopWindow(server, home, root) {
  const script = path.join(root, 'native', 'window', 'whale-window.ps1')
  const config = path.join(home, '.dshw-window.json')
  const profile = path.join(home, 'whale-window-profile')
  const supported = process.platform === 'win32' && process.arch === 'x64' && fs.existsSync(script)
  const prefs = { enabled: false, topmost: false, speech: false, speechPort: 8793 }
  let error = ''
  try {
    const saved = JSON.parse(fs.readFileSync(config, 'utf8'))
    for (const key of ['enabled', 'topmost', 'speech']) prefs[key] = saved?.[key] === true
    if (validSpeechPort(saved?.speechPort)) prefs.speechPort = saved.speechPort
  } catch (err) {
    if (err.code !== 'ENOENT') error = 'CONFIG_READ_FAILED'
  }

  function save(changes) {
    const next = { ...prefs, ...changes }
    try {
      fs.mkdirSync(home, { recursive: true })
      const temp = config + '.' + process.pid + '.tmp'
      fs.writeFileSync(temp, JSON.stringify(next), 'utf8')
      fs.renameSync(temp, config)
      Object.assign(prefs, next)
      return true
    } catch {
      error = 'CONFIG_WRITE_FAILED'
      return false
    }
  }

  // 每个子进程独占自己的管道和凭据。没有跨进程共享的命令和心跳文件。
  let run = null
  let disposed = false
  let restoreTimer
  let generation = 0
  const memory = Object.create(null)

  function authorized(req) {
    if (!run || disposed || !run.token || !localRequest(req, run.origin)) return false
    const { host, origin, cookie } = req.headers
    return host === run.origin.host && (!origin || origin === run.origin.origin) && matchesCookie(cookie, run.token)
  }

  function shutdown(reason) {
    const current = run
    if (!current || current.phase === 'closing') return
    if (reason) error = reason
    current.phase = 'closing'
    current.token = null
    generation++
    clearTimeout(current.deadline)
    if (current.child.stdin.writable) current.child.stdin.end('quit\n')
    current.deadline = setTimeout(() => current.child.kill(), GRACE_MS)
    current.deadline.unref()
  }

  function launch() {
    if (disposed || run || !supported) return false
    const origin = localOrigin(server)
    if (!origin) { error = 'LOCAL_LISTENER_REQUIRED'; return false }
    const token = randomBytes(32).toString('base64url')
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    let child
    try {
      fs.mkdirSync(profile, { recursive: true })
      child = spawn(powershell, [
        '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', script, '-Url', origin.origin + '/dsh-whale/window.html',
        '-HostPid', String(process.pid), '-ProfileDir', profile,
        '-LogFile', path.join(home, '.dshw-window.log'), '-Topmost', prefs.topmost ? '1' : '0',
      ], {
        stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
        env: { ...process.env, DSHW_WINDOW_AUTH_COOKIE: COOKIE + '=' + token },
      })
    } catch { error = 'SPAWN_FAILED'; return false }

    error = ''
    const current = { child, origin, token, phase: 'starting', topmost: prefs.topmost }
    run = current
    function arm(ms) {
      clearTimeout(current.deadline)
      current.deadline = setTimeout(() => {
        if (run === current) shutdown(current.phase === 'starting' ? 'START_TIMEOUT' : 'HEARTBEAT_TIMEOUT')
      }, ms)
      current.deadline.unref()
    }
    arm(START_MS)
    child.stdin.on('error', () => { if (run === current) shutdown('COMMAND_PIPE_FAILED') })
    child.on('error', () => { if (run === current) shutdown('SPAWN_FAILED') })
    const lines = createInterface({ input: child.stdout })
    lines.on('error', () => { if (run === current) shutdown('HEARTBEAT_PIPE_FAILED') })
    lines.on('line', line => {
      if (run !== current || current.phase === 'closing') return
      if (line === 'whale:failed') return shutdown('PAGE_FAILED')
      if (line !== 'whale:ready:0' && line !== 'whale:ready:1') return
      if (current.phase !== 'ready') generation++
      current.phase = 'ready'
      current.topmost = line.endsWith(':1')
      arm(STALE_MS)
    })
    function finished() {
      if (run !== current) return
      clearTimeout(current.deadline)
      lines.close()
      current.token = null
      run = null
      if (current.phase !== 'closing') {
        generation++
        error = 'WINDOW_EXITED'
      }
      if (!disposed && prefs.enabled) save({ enabled: false })
    }
    child.once('exit', finished)
    child.once('close', finished) // spawn 失败时没有 exit 事件
    return true
  }

  // 只保留展示所需的去重标记，不保存字幕正文或凭据。
  function remember(data) {
    for (const key of ['role', 'waitSound', 'waitDismissed', 'speechDismissed', 'budget']) {
      if (typeof data[key] === 'string' && data[key].length <= 256) memory[key] = data[key]
    }
    if (Number.isSafeInteger(data.seq) && data.seq >= 0) memory.seq = data.seq
    if (typeof data.alert === 'boolean') memory.alert = data.alert
    for (const key of ['modelAlerts', 'modelBudgets']) {
      if (Array.isArray(data[key])) {
        memory[key] = data[key].filter(id => typeof id === 'string' && id.length <= 128).slice(0, 64)
      }
    }
  }

  function status(req) {
    const native = authorized(req)
    const open = run?.phase === 'ready'
    return {
      ok: true, supported, phase: run?.phase || 'closed', open,
      active: native === open, generation, memory: { ...memory },
      topmost: run?.topmost ?? prefs.topmost, topmostWanted: prefs.topmost,
      speech: prefs.speech, speechPort: prefs.speechPort, error,
    }
  }

  function command(req, data) {
    const native = authorized(req)
    if (disposed || !data || typeof data !== 'object') return 400
    if (data.generation !== generation || native !== (run?.phase === 'ready')) return 409
    switch (data.action) {
      case 'open':
        if (!supported || native || run) return 409
        clearTimeout(restoreTimer)
        remember(data)
        if (!launch()) return 503
        if (!save({ enabled: true })) { shutdown(); return 500 }
        return 200
      case 'close':
        clearTimeout(restoreTimer)
        remember(data)
        shutdown()
        return save({ enabled: false }) ? 200 : 500
      case 'topmost':
        if (!native || typeof data.on !== 'boolean') return 400
        if (!save({ topmost: data.on })) return 500
        run.child.stdin.write(data.on ? 'topmost:1\n' : 'topmost:0\n')
        return 200
      case 'speech':
        if (typeof data.on !== 'boolean') return 400
        return save({ speech: data.on }) ? 200 : 500
      case 'speechPort':
        if (!validSpeechPort(data.port)) return 400
        if (data.port === prefs.speechPort) return 200
        if (!save({ speechPort: data.port })) return 500
        // 不同服务可以使用相同的字幕版本号。
        memory.speechDismissed = ''
        return 200
      case 'claim':
        // 只允许当前展示端认领一次。晚到的旧页面请求在上面的代次检查中被拒绝。
        if (Number.isSafeInteger(data.seq) && data.seq > 0) {
          if (memory.seq >= data.seq) return 409
          memory.seq = data.seq
        } else if (typeof data.waitSound === 'string' && data.waitSound.length <= 256) {
          if (memory.waitSound === data.waitSound) return 409
          memory.waitSound = data.waitSound
        } else return 400
        return 200
      case 'remember':
        remember(data)
        return 200
      default: return 400
    }
  }

  function restore() {
    if (disposed || !prefs.enabled || run) return
    if (server.port === undefined && Date.now() < restoreUntil) {
      restoreTimer = setTimeout(restore, 500)
      restoreTimer.unref()
      return
    }
    launch()
  }
  const restoreUntil = Date.now() + START_MS
  if (supported && prefs.enabled) {
    restoreTimer = setTimeout(restore, 1500)
    restoreTimer.unref()
  }
  return {
    authorized, status, command,
    local: req => localRequest(req, localOrigin(server)),
    dispose() {
      disposed = true
      clearTimeout(restoreTimer)
      shutdown()
    },
  }
}
