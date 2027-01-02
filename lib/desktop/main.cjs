// Bongo-compatible work-area geometry. Renderer has no Node or filesystem access.
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, session, desktopCapturer, Notification, shell } = require('electron')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
// Keep rendering while another application owns the drag.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
const port = Number(process.env.WHALE_PORT)
const origin = 'http://127.0.0.1:' + port
const headers = { Authorization:'Bearer ' + process.env.WHALE_SESSION }
const parent = Number(process.env.WHALE_PARENT)
if (!parent || !port || !process.env.WHALE_SESSION) process.exit(1)
delete process.env.WHALE_SESSION
app.setPath('userData',path.join(app.getPath('appData'),'DSH-Whale-Widget-Desktop'))
const gap = Math.min(64,Math.max(0,Math.round(Number(process.env.DSH_WHALE_TOP_GAP ?? 8)) || 0))
let win, tray, monitor, display, dragging=false, lastPoint='', currentWindows=[], tracked=''
function bounds(d) {
  const a=d.workArea, top=Math.min(gap,a.height-1)
  return {...a,y:a.y+top,height:a.height-top}
}
function send(name,data) {
  if (win && !win.isDestroyed()) win.webContents.send('pet:'+name,data)
}
// Match Bongo's overlay level. A fullscreen player can reorder topmost
// windows when focus changes. Raise the pet without activating the window.
function restoreOverlayLevel() {
  if (!win || win.isDestroyed()) return
  win.setAlwaysOnTop(true,'screen-saver')
  if (process.platform==='win32' && dragging && win.isVisible()) win.moveTop()
}
function moveTo(d,why,point) {
  display=d
  const rect=bounds(d)
  win.setBounds(rect)
  if (why==='drag') restoreOverlayLevel()
  send('display',{...rect,displayId:d.id,why,point:point || screen.getCursorScreenPoint()})
  lastPoint=''
}
let handoff=false, handoffTimeout, nativeDropTimer, capturedDrop
const dropRequest=process.env.WHALE_HANDOFF==='1' ? new AbortController() : null
if (dropRequest) {
  fetch(origin+'/drop',{headers,signal:dropRequest.signal}).then(res=>res.json()).then(p=>{
    if (!Number.isSafeInteger(p?.x) || !Number.isSafeInteger(p?.y)) return
    capturedDrop=p
    if (handoff) finishHandoff(p)
  }).catch(()=>{}) // Windows helper still provides an independent fallback.
}
function sample(mode) {
  if (monitor?.stdin.writable) monitor.stdin.write(mode+'\n')
}
function finishHandoff(point) {
  if (!handoff) return
  handoff=false
  clearTimeout(handoffTimeout)
  clearTimeout(nativeDropTimer)
  nativeDropTimer=null
  dropRequest?.abort()
  dragging=false
  sample('idle')
  const p=point || capturedDrop || screen.getCursorScreenPoint()
  const target=screen.getDisplayNearestPoint(p)
  if (target.id!==display.id) moveTo(target,'drag',p)
  lastPoint=''
  send('released',p)
}
function nativeDrop(point) {
  if (!handoff || nativeDropTimer) return
  // Allow the pointerup from DSH to win if both sources report at once.
  nativeDropTimer=setTimeout(()=>finishHandoff(point),dropRequest?80:0)
}
function recall() {
  finishHandoff()
  tracked=''
  sample('idle')
  moveTo(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),'recall')
  win.showInactive()
}
function returnHome() { send('home') }
function watchWindows(typing,filter) {
  if (process.platform!=='win32') return
  monitor=spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'windows.ps1')],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,WHALE_HANDS:typing?'1':'0',WHALE_FILTER:filter?'1':'0',DSH_WHALE_HELPER_PID:String(process.pid)}})
  monitor.stdin.on('error',()=>{})
  monitor.stderr.on('data',()=>{})
  function disconnected() {
    monitor=null
    if (typing) send('hands',null)
    if (!dropRequest) finishHandoff()
  }
  monitor.once('exit',disconnected)
  monitor.once('error',disconnected)
  createInterface({input:monitor.stdout}).on('line',line=>{
    try {
      if (line==='released') return nativeDrop(screen.getCursorScreenPoint())
      if (line.startsWith('released ')) {
        const [,x,y]=line.split(' ').map(Number)
        return nativeDrop(screen.screenToDipPoint({x,y}))
      }
      if (line.startsWith('hands ')) {
        if (typing) send('hands',JSON.parse(line.slice(6)))
        return
      }
      const list=JSON.parse(line)
      if (!Array.isArray(list)) return
      currentWindows=list.map(w=>({
        id:String(w.hwnd),...screen.screenToDipRect(null,{x:w.left,y:w.top,width:w.right-w.left,height:w.bottom-w.top})
      }))
      const target=currentWindows.find(w=>w.id===tracked)
      if (target && !dragging) {
        const d=screen.getDisplayMatching(target)
        if (d.id!==display.id) moveTo(d,'follow')
      }
      if (dragging || tracked) send('windows',currentWindows)
    } catch {}
  })
}
function cursorTick() {
  if (nativeDropTimer) return
  const point=screen.getCursorScreenPoint()
  if (dragging) {
    const d=screen.getDisplayNearestPoint(point)
    if (d.id!==display.id) moveTo(d,'drag')
  }
  const key=point.x+','+point.y
  if (lastPoint!==key) { lastPoint=key; send('cursor',point) }
}
app.whenReady().then(()=>{
  const ses=session.defaultSession
  const rhythm=process.env.WHALE_RHYTHM==='1' && ['win32','darwin'].includes(process.platform)
  ses.setPermissionRequestHandler((wc,permission,cb,details)=>{
    // Electron 43 reports getDisplayMedia as "media" with no camera or
    // microphone types. Reject device requests and all other frames.
    const displayRequest=permission==='display-capture' || (permission==='media' &&
      Array.isArray(details?.mediaTypes) && details.mediaTypes.length===0)
    cb(!!(rhythm && displayRequest && details?.isMainFrame && win && !win.isDestroyed() &&
      wc===win.webContents && wc.getURL()===origin+'/' && details.requestingUrl===origin+'/'))
  })
  if (rhythm && ses.setDisplayMediaRequestHandler) {
    ses.setDisplayMediaRequestHandler(async (request,reply)=>{
      // Only the trusted, top-level pet may request local system playback.
      function allowed() {
        return win && !win.isDestroyed() && request.audioRequested && request.videoRequested &&
          request.frame===win.webContents.mainFrame && request.frame.url===origin+'/'
      }
      function decline() {
        // Missing video can also throw after Electron rejects the promise.
        try {reply({})} catch {}
      }
      if (!allowed()) return decline()
      let source
      try {
        const list=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0},fetchWindowIcons:false})
        source=list.find(item=>item.display_id===String(display.id)) || list[0]
      } catch {}
      if (!source || !allowed()) return decline()
      reply({video:source,audio:'loopback'})
    })
  }
  ses.webRequest.onBeforeSendHeaders((details,done)=>{
    if (!details.url.startsWith(origin+'/')) return done({cancel:true})
    done({requestHeaders:{...details.requestHeaders,...headers}})
  })
  const savedDisplay=Number(process.env.WHALE_DISPLAY_ID)
  display=Number.isSafeInteger(savedDisplay)
    ? screen.getAllDisplays().find(d=>d.id===savedDisplay) || screen.getPrimaryDisplay()
    : screen.getDisplayNearestPoint(capturedDrop || screen.getCursorScreenPoint())
  win=new BrowserWindow({...bounds(display),show:false,transparent:true,frame:false,skipTaskbar:true,
    hasShadow:false,alwaysOnTop:true,resizable:false,backgroundColor:'#00000000',
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,
      autoplayPolicy:'no-user-gesture-required',preload:path.join(__dirname,'preload.cjs')}})
  win.webContents.setBackgroundThrottling(false)
  try { win.webContents.setFrameRate(Math.min(120,Math.max(30,Number(process.env.DSH_WHALE_FRAME_RATE)||60))) } catch {}
  restoreOverlayLevel()
  if (process.platform==='darwin') win.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true})
  win.on('blur',restoreOverlayLevel)
  win.setIgnoreMouseEvents(true,{forward:true})
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  win.webContents.on('render-process-gone',()=>app.exit(1))
  win.on('closed',()=>app.quit())
  ipcMain.on('pet:interactive',(_,value)=>win.setIgnoreMouseEvents(!value,{forward:true}))
  ipcMain.on('pet:track',(_,id)=>{
    tracked=/^[0-9]+$/.test(id) ? String(id) : ''
    if (!dragging) sample(tracked ? 'track:'+tracked : 'idle')
  })
  ipcMain.on('pet:drag',(_,v)=>{
    dragging=!!v
    if (dragging) {
      restoreOverlayLevel()
      tracked=''
      sample('scan')
    } else sample('idle')
  })
  function fromOverlay(event) {
    return win && !win.isDestroyed() && event.sender===win.webContents &&
      event.senderFrame===win.webContents.mainFrame && event.senderFrame?.url===origin+'/'
  }
  ipcMain.on('pet:openLink',async(event,raw)=>{
    if (!fromOverlay(event) || typeof raw!=='string' || raw.length>8192 || !/^https?:\/\//i.test(raw)) return
    try {
      const url=new URL(raw)
      if (!['https:','http:'].includes(url.protocol) || !url.hostname || url.username || url.password) return
      await shell.openExternal(url.href)
    } catch (err) { console.warn('无法打开网页',err.message) }
  })
  ipcMain.on('pet:notice',(event,data)=>{
    if (!fromOverlay(event)) return
    if (typeof data?.title!=='string' || typeof data.body!=='string') return
    try {
      if (Notification.isSupported()) {
        const options={title:data.title.slice(0,32),body:data.body.slice(0,160),silent:true}
        if (typeof data.icon==='string' && data.icon.length<=65536 && data.icon.startsWith('data:image/png;base64,')) {
          try {
            const icon=nativeImage.createFromDataURL(data.icon)
            if (!icon.isEmpty()) options.icon=icon
          } catch (err) { /* 缩略图损坏时保留文字通知 */ }
        }
        new Notification(options).show()
      }
    } catch (err) { console.warn('系统通知不可用',err.message) }
  })
  ipcMain.on('pet:exit',()=>app.quit())
  ipcMain.once('pet:ready',async(_,opts)=>{
    watchWindows(!!opts?.typing,!!opts?.filter)
    handoff=!!opts?.handoff
    if (handoff) {
      display=screen.getDisplayNearestPoint(capturedDrop || screen.getCursorScreenPoint())
      dragging=true
    }
    moveTo(display,handoff?'handoff':'start',capturedDrop)
    if (handoff) {
      if (capturedDrop) finishHandoff(capturedDrop)
      else {
        if (monitor) sample('handoff')
        handoffTimeout=setTimeout(finishHandoff,30000)
      }
    }
    win.showInactive()
    const icon=nativeImage.createFromPath(path.join(__dirname,'../../icon.png')).resize({width:20,height:20})
    tray=new Tray(icon)
    tray.setToolTip('小鲸鱼余额挂件')
    tray.on('click',recall)
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'召回挂件到当前屏幕',click:recall},
      {label:'回到 DSH 内部',click:returnHome}
    ]))
    setInterval(cursorTick,8)
    try { await fetch(origin+'/event',{method:'POST',headers,body:JSON.stringify({kind:'ready'})}) }
    catch { app.exit(1) }
  })
  function refreshDisplay() {
    const next=screen.getAllDisplays().find(d=>d.id===display.id)
    if (next) moveTo(next,'resize')
    else recall()
  }
  screen.on('display-removed',refreshDisplay)
  screen.on('display-metrics-changed',refreshDisplay)
  win.on('move',()=>{
    const d=screen.getDisplayMatching(win.getBounds())
    if (d.id!==display.id && !dragging) moveTo(d,'recall')
  })
  setInterval(()=>{try {process.kill(parent,0)}catch{app.quit()}},2000)
  win.loadURL(origin+'/').catch(()=>app.exit(1))
}).catch(()=>app.exit(1))
app.on('before-quit',()=>{monitor?.kill();tray?.destroy()})
