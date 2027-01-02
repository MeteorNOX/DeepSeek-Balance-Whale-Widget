// Only the built-in desktop renderer receives the per-launch loopback credential.
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createElectronPreparer, findElectron } from './electron-runtime.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const reads = new Set(('size.json roles.json role-lines.json image.png rua.gif balance.json last-turn.json wait.json about.json update-check.json usage-records.json usage-settings.json api-models.json role-image.png role-expr.png audio.json audio-fragment audio-fragment.wav sound/press.mp3 sound/release.mp3 bubble.json token-usage.json bubble-imgs.json bubble-img.png').split(' '))
const assets = new Set(['whale-widget.js','whale-mods.js','mods/typing-hands/index.js','hit.wav','period-switch-default.wav'])
function json(res,data,code=200) {
  res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'})
  res.end(JSON.stringify(data))
}
async function body(req) {
  let text = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    text += part
    if (text.length > 8192) throw Error('请求过大')
  }
  return JSON.parse(text || '{}')
}

function validAnchor(point) {
  return Number.isFinite(point?.x) && Number.isFinite(point?.y)
}
function bounceSettings(input) {
  return {qMode:input?.qMode==='custom'?'custom':'classic',
    flipMode:['always','never'].includes(input?.flipMode)?input.flipMode:'auto',
    swayPct:Number.isFinite(input?.swayPct)?Math.min(200,Math.max(0,Math.round(input.swayPct/10)*10)):100,
    qLevel:Number.isFinite(input?.qLevel)?Math.min(15,Math.max(0,Math.round(input.qLevel))):10}
}

const rhythmFiles=new Set(['/rhythm.mjs','/audio-beat.js','/audio-beat-worker.js','/beat-clock.js'])
function rhythmSettings(settings) {
  const lead=settings?.audioBeatLead
  return {audioBeat:settings?.audioBeat!==false,
    typingHandsOnly:settings?.typingHandsOnly!==false,
    audioBeatLead:Number.isFinite(lead)?Math.max(-100,Math.min(150,Math.round(lead/5)*5)):80}
}

// Keep only the last committed placement. Window handles and reminder data
// are valid for a single live overlay and must not be restored after restart.
function positionOf(p) {
  if (!validAnchor(p) || !Number.isSafeInteger(p.displayId) ||
      !(p.width>0 && p.height>0) || !Number.isFinite(p.width+p.height)) return null
  return {displayId:p.displayId,x:p.x,y:p.y,width:p.width,height:p.height,flip:p.flip===true}
}
function desktopMemory(file) {
  let mode='dsh', position=null, role
  if (file && fs.existsSync(file)) {
    try {
      const saved=JSON.parse(fs.readFileSync(file,'utf8'))
      position=positionOf(saved.position)
      if (saved.mode==='desktop' && position) mode='desktop'
      if (typeof saved.role==='string' && /^[\w.-]{1,128}$/.test(saved.role)) role=saved.role
    } catch { /* A damaged snapshot must not prevent starting in DSH. */ }
  }
  let last=''
  return {
    read(){return {mode,position,role}},
    save(next,point,id) {
      if (next==='desktop') {
        const valid=positionOf(point)
        if (!valid) return false
        position=valid
        if (typeof id==='string' && /^[\w.-]{1,128}$/.test(id)) role=id
      }
      mode=next
      const data=JSON.stringify({mode,position,role})
      if (!file || data===last) return true
      try {
        fs.mkdirSync(path.dirname(file),{recursive:true})
        const tmp=file+'.'+process.pid+'.tmp'
        fs.writeFileSync(tmp,data,'utf8')
        fs.renameSync(tmp,file)
        last=data
        return true
      } catch {return false}
    }
  }
}
export function desktopSupervisor({root, routes, saveSize, readSize, placementFile, selectRole,
    resolveElectron=findElectron, launch=spawn}) {
  const memory=desktopMemory(placementFile)
  const runtime = createElectronPreparer()
  let active = null, error = '', returned = null
  function close(s, reason='') {
    if (!s || s !== active) return
    active = null
    clearTimeout(s.timeout)
    s.server.close()
    s.server.closeAllConnections?.()
    if (s.child && s.child.exitCode === null) s.child.kill()
    returned = {role:s.role, anchor:s.returning,bounce:s.editedBounce,rhythm:s.editedRhythm,reminders:s.returnReminders}
    error = reason
  }
  async function serve(s,req,res) {
    if (active !== s || req.headers.authorization !== 'Bearer '+s.secret ||
        req.headers.host !== '127.0.0.1:'+s.port) return json(res,{},403)
    const url = new URL(req.url,'http://localhost')
    const name = url.pathname
    // One outstanding request from Electron. The initiating DSH window may
    // have already captured pointerup before Electron finished launching.
    if (name === '/drop' && req.method === 'GET' && s.handoff) {
      if (s.drop) return json(res,s.drop)
      if (s.dropWaiter) return json(res,{},409)
      s.dropWaiter=res
      res.on('close',()=>{ if (s.dropWaiter===res) s.dropWaiter=null })
      return
    }
    if (name === '/hands' && req.method === 'GET') {
      s.stream?.end()
      res.socket?.setNoDelay(true)
      s.stream=res
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
      res.write(': ready\n\n')
      res.on('close',()=>{if(s.stream===res) s.stream=null})
      return
    }
    if (name === '/state' && req.method === 'GET') {
      const state={anchor:s.anchor,role:s.role,side:s.side,typing:s.typing,handoff:s.handoff}
      if (url.searchParams.has('init')) {
        state.position=s.position
        state.bubbleStyle=s.bubbleStyle
        state.reminders=s.reminders
        state.bounce=s.bounce
        state.rhythm=s.rhythm
      }
      return json(res,state)
    }
    if (name === '/event' && req.method === 'POST') {
      const msg = await body(req)
      if (s!==active) return json(res,{},409)
      if (msg.kind === 'ready') { s.ready = true; clearTimeout(s.timeout) }
      if (msg.kind === 'position' && !s.returning) {
        const position=positionOf(msg)
        if (!position) return json(res,{ok:false},400)
        s.position=position
      }
      if (msg.kind === 'return') {
        s.returning = true
        memory.save('dsh')
        s.returnReminders = msg.reminders
      }
      if (msg.kind === 'rhythm' && s.rhythm) {
        const settings=rhythmSettings(msg)
        const result=saveSize({mods:{settings:{'audio-beat':settings}}})
        if (!result.ok) return json(res,{ok:false},500)
        s.rhythm=s.editedRhythm=settings
      }
      if (msg.kind === 'bounce') {
        const bounce=bounceSettings(msg)
        const result=saveSize({mods:{settings:{'desktop-mode':bounce}}})
        if (!result.ok) return json(res,{ok:false},500)
        s.bounce=s.editedBounce=bounce
      }
      if (msg.kind === 'role' && typeof msg.id==='string' && /^[\w.-]{1,128}$/.test(msg.id) && msg.id !== s.role) {
        if (selectRole && !selectRole(msg.id)) return json(res,{ok:false},404)
        s.role = msg.id
      }
      if (!s.returning && s.ready && s.position && ['position','ready','role'].includes(msg.kind)) {
        if (!memory.save('desktop',s.position,s.role)) return json(res,{ok:false},500)
      }
      return json(res,{ok:true})
    }
    if (name === '/dsh-whale/size.json' && ['POST','PUT'].includes(req.method)) {
      const data = await body(req)
      const patch = {}
      for (const key of ['scale','opacity','bubbleOn','menuBtnHide']) {
        if (typeof data[key] === 'boolean' || Number.isFinite(data[key])) patch[key] = data[key]
      }
      return json(res,saveSize(patch))
    }
    if ((name === '/dsh-whale/last-turn.json' || name === '/dsh-whale/wait.json') && req.method === 'POST') return routes.get(name)(req,res)
    if (req.method !== 'GET') return json(res,{},405)
    if (name === '/' || name === '/renderer.js' || name === '/motion.mjs' || (s.rhythm && rhythmFiles.has(name))) {
      res.writeHead(200,{'Content-Type':name==='/'?'text/html; charset=utf-8':'text/javascript',
        'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'"})
      return res.end(fs.readFileSync(path.join(dir,name==='/'?'index.html':name.slice(1))))
    }
    if (!name.startsWith('/dsh-whale/')) return json(res,{},404)
    const rel = name.slice('/dsh-whale/'.length)
    if (rel === 'mods.json') {
      const file=path.join(root,'assets/mods/typing-hands/mod.json')
      const mods=fs.existsSync(file) ? [{...JSON.parse(fs.readFileSync(file,'utf8')),id:'typing-hands',entry:'index.js',file:'typing-hands/index.js'}] : []
      return json(res,{ok:true,mods})
    }
    if (rel === 'asset/mods/audio-beat/index.js' && s.rhythm) return routes.get('/dsh-whale/asset')(req,res)
    if (rel.startsWith('asset/') && assets.has(rel.slice(6))) return routes.get('/dsh-whale/asset')(req,res)
    if (reads.has(rel) && routes.has(name)) return routes.get(name)(req,res)
    return json(res,{},404)
  }
  async function start(data) {
    if (active) return
    const exe = resolveElectron()
    if (!exe) throw Error('请先在桌面模式设置中安装 Electron')
    error = ''
    returned = null
    const mods=readSize()?.mods
    const previous=memory.read()
    if (data.resume && (previous.mode!=='desktop' || !mods?.enabled?.['desktop-mode'])) return
    const rhythm=data.rhythm===true && mods?.enabled?.['desktop-mode']===true && mods.enabled['audio-beat']===true
      ? rhythmSettings(mods.settings?.['audio-beat']) : null
    const s = active = {rhythm,secret:randomBytes(32).toString('hex'),
      position:data.handoff ? null : previous.position,
      dropId:data.handoff && typeof data.dropId==='string' ? data.dropId : null,
      role:(data.resume && previous.role) || data.role,side:data.side,anchor:validAnchor(data.anchor)?data.anchor:null,bounce:bounceSettings(data.bounce),
      typing:process.platform==='win32' && !!data.typing,handoff:data.handoff===true,bubbleStyle:data.bubbleStyle,reminders:data.reminders}
    s.server = http.createServer((req,res)=>serve(s,req,res).catch(()=>{
      if (!res.headersSent) json(res,{},500)
      else res.destroy()
    }))
    try {
      await new Promise((resolve,reject)=>s.server.once('error',reject).listen(0,'127.0.0.1',resolve))
      if (active !== s) { s.server.close(); return }
      s.port=s.server.address().port
      const env = { WHALE_HANDOFF:s.dropId?'1':'0', WHALE_RHYTHM:s.rhythm?'1':'0', WHALE_PORT:String(s.port), WHALE_SESSION:s.secret, WHALE_PARENT:String(process.pid) }
      if (s.position) env.WHALE_DISPLAY_ID=String(s.position.displayId)
      for (const k of ['PATH','HOME','USERPROFILE','SystemRoot','TEMP','TMP','APPDATA','LOCALAPPDATA','DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','LANG','DSH_WHALE_TOP_GAP','DSH_WHALE_FRAME_RATE']) {
        if (process.env[k]) env[k]=process.env[k]
      }
      s.child = launch(exe,[path.join(dir,'main.cjs')],{env,windowsHide:true,stdio:'ignore'})
      s.child.once('error',e=>close(s,e.message))
      s.child.once('exit',code=>close(s,code || !s.ready ? '桌面窗口已异常关闭' : ''))
      s.timeout=setTimeout(()=>close(s,'桌面窗口启动超时'),20000)
    } catch(e) { close(s,e.message); throw e }
  }
  async function handler(req,res) {
    try {
      if (req.method !== 'POST') return json(res,{},405)
      const ip=req.socket?.remoteAddress?.replace(/^::ffff:/,'')
      if (ip!=='::1' && ip!=='127.0.0.1') return json(res,{ok:false,error:'桌面模式仅供本机使用'},403)
      const data=await body(req)
      switch (data.action) {
        case 'tap':
          if (active?.ready && !active.typing && active.stream) {
            const motion=data.reset ? {reset:true} : {
              side:data.side===1?1:0,down:data.down===true,same:data.same===true,
              x:Number.isFinite(data.x) && data.x>=0 && data.x<=1 ? data.x : null
            }
            active.stream.write('data: '+JSON.stringify(motion)+'\n\n')
          }
          return json(res,{ok:true})
        case 'prepare': runtime.start(); break
        case 'cancel': runtime.cancel(); break
        case 'start': await start(data); break
        case 'drop':
          if (active?.dropId && data.dropId===active.dropId && !active.drop && validAnchor(data)) {
            active.drop={x:Math.round(data.x),y:Math.round(data.y)}
            if (active.dropWaiter) json(active.dropWaiter,active.drop)
          }
          return json(res,{ok:true})
        case 'stop':
          if (data.disabled) memory.save('dsh')
          close(active)
          break
        case 'status':
          // During a DSH view change the composer can be absent for a poll.
          if (active && validAnchor(data.anchor)) active.anchor=data.anchor
          break
        default: return json(res,{},400)
      }
      const {state,percent,error:installError} = runtime.state()
      json(res,{ok:true,available:!!active || !!resolveElectron(),state,percent,installError,error,
        running:!!active,ready:!!active?.ready,resume:!active && memory.read().mode==='desktop',returned})
    } catch(e) { json(res,{ok:false,error:e.message},400) }
  }
  return {handler,dispose(){runtime.dispose();close(active)}}
}
