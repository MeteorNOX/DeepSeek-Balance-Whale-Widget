import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { ASSETS, LIB, test, run } from './harness.mjs'
import os from 'node:os'
import { Readable } from 'node:stream'
import { desktopSupervisor } from '../lib/desktop/supervisor.mjs'
import { magnet, attachedPosition, followSpring, restoredPosition } from '../lib/desktop/motion.mjs'

const area={x:-1920,y:8,width:1920,height:1032}
const w={id:'7',x:-1420,y:408,width:800,height:400}
const limits={minX:0,maxX:1800,minY:0,maxY:932}
const pet=(cx,bottom)=>({left:cx-60,top:bottom-100,width:120,height:100})

test('桌面模式按指针判定左右下角，提前离开取消，停留半秒后传递泡泡字体和拖动状态',async()=>{
  let mod
  const timers=new Map(), listeners={}, calls=[], sequence=[]
  const win={dispatchEvent(){},innerWidth:1000,innerHeight:700,navigator:{language:'zh-CN'},
    getComputedStyle:()=>({opacity:'0.72',fontFamily:'Segoe UI',fontWeight:'400',letterSpacing:'normal'}),
    __dshWhaleKernel:{desktopControl(action){
      if(action==='freezeDrag'){sequence.push('freeze');return true}
      if(action==='away'||action==='back') sequence.push(action)
      return action==='reminders'?{seq:123,items:[]}:action==='dragging'
    }},
    __DSHWhaleMods:{define(id,m){mod=m}}}
  const el=()=>({style:{},appendChild(){},animate(){},closest(){},querySelector:()=>el(),remove(){}})
  const root=el()
  root.setPointerCapture=()=>{}
  root.animate=(frames,opts)=>{
    assert.deepEqual(JSON.parse(JSON.stringify(frames)),[{opacity:'0.72'},{opacity:0}])
    assert.equal(opts.duration,180)
    sequence.push('fade')
    return {cancel(){sequence.push('cancel')}}
  }
  const html={setAttribute(){sequence.push('hide')},removeAttribute(){sequence.push('show')},
    setPointerCapture(id){sequence.push('capture:'+id)}}
  vm.runInNewContext(fs.readFileSync(path.join(ASSETS,'mods/desktop-mode/index.js'),'utf8'),
    {window:win,CustomEvent:class{},document:{body:el(),head:el(),createElement:el,documentElement:html}})
  let dispose
  const ctx={widget:{getRoot:()=>root},settings:{get:()=>({})},
    onWindow:(name,fn)=>{listeners[name]=fn},onDispose:fn=>{dispose=fn},
    setTimeout(fn,ms){timers.set(fn,ms);return fn},clearTimeout:fn=>timers.delete(fn),
    host:{request(url,opts){
      calls.push(opts.body)
      const ready=opts.body.action==='start' && opts.body.side==='right'
      return Promise.resolve({running:ready,ready})
    }}}
  const move=(clientX,clientY)=>listeners.pointermove({clientX,clientY})
  for (const [x,side] of [[986,'right'],[14,'left']]) {
    mod.setup(ctx)
    await Promise.resolve()
    move(980,699)
    assert.equal(timers.size,0)
    move(x,686)
    assert.deepEqual([...timers.values()],[500])
    move(x,685)
    assert.equal(timers.size,0)
    move(x,697)
    listeners.pointerup()
    assert.equal(timers.size,0)
    sequence.length=0
    listeners['dshw:body-pointerdown']({detail:{pointerId:9}})
    move(x,690)
    const hold=timers.keys().next().value
    hold()
    const data=calls.at(-1)
    assert.equal(data.action,'start')
    assert.equal(data.side,side)
    assert.equal(data.handoff,true)
    assert.equal(data.reminders.seq,123)
    assert.deepEqual(sequence,['freeze','fade','capture:9'])
    const finish=[...timers.keys()].find(fn=>timers.get(fn)===180)
    assert.ok(finish)
    listeners.pointerup({pointerId:9,screenX:-350,screenY:173})
    move(581,239)
    await Promise.resolve()
    if(side==='right'){
      assert.ok(!sequence.includes('hide'),'桌面先就绪时也要完成渐隐')
      finish()
      assert.deepEqual(sequence.slice(-3),['hide','away','cancel'])
    }else{
      assert.deepEqual(sequence.slice(-5),['hide','away','cancel','show','back'],'启动未成功时恢复页内显示')
    }
    assert.ok(!timers.has(finish))
    const drop=calls.findLast(c=>c.action==='drop')
    assert.equal(drop.dropId,data.dropId)
    assert.equal(drop.x,-350)
    assert.equal(drop.y,173)
    assert.equal(data.bubbleStyle.fontFamily,'Segoe UI')
    dispose()
    timers.clear()
  }
})

test('启动时仅恢复一次桌面，晚挂载的 DSH 挂件保持隐藏，主动返回后恢复显示',async()=>{
  let mod,root=null,poll,dispose,hidden=false,running=false
  const calls=[],actions=[]
  const win={dispatchEvent(){},__DSHWhaleMods:{define(id,m){mod=m},isEnabled:()=>true},
    __dshWhaleKernel:{desktopControl(action){actions.push(action)}}}
  const el=()=>({style:{},appendChild(){},remove(){}})
  const html={setAttribute(){hidden=true},removeAttribute(){hidden=false}}
  vm.runInNewContext(fs.readFileSync(path.join(ASSETS,'mods/desktop-mode/index.js'),'utf8'),
    {window:win,CustomEvent:class{},document:{body:el(),head:el(),createElement:el,documentElement:html}})
  mod.setup({widget:{getRoot:()=>root},settings:{get:()=>({})},onWindow(){},onDispose(fn){dispose=fn},
    setTimeout(fn){poll=fn;return 1},clearTimeout(){},host:{async request(url,{body}){
      calls.push(body)
      if (body.action==='start') running=true
      return {running,ready:running,available:true,resume:!running}
    }}})
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  assert.equal(hidden,true)
  assert.equal(calls[1].resume,true)
  assert.equal(calls[1].handoff,false)
  assert.equal(calls[1].rhythm,true)
  root=el()
  poll()
  await flush()
  assert.equal(actions.filter(a=>a==='away').length,1)
  running=false
  poll()
  await flush()
  assert.equal(hidden,false)
  assert.ok(actions.includes('back'))
  assert.equal(calls.filter(c=>c.action==='start').length,1)
  dispose()
})

test('桌面吸附按底边中心到线段距离判定，端点有效，超出 36 DIP 不吸附',()=>{
  const pick=(x,y)=>magnet(pet(x,y),area,limits,[w])
  assert.equal(pick(480,380).id,'7')
  assert.equal(pick(480,360),null)
  assert.equal(pick(900,436).bottom,false)
  assert.equal(pick(900,437),null)
  assert.equal(pick(900,783).bottom,true)
  const maximized={...w,height:632}
  assert.deepEqual(magnet(pet(800,1026),area,limits,[maximized]),{x:740,y:932})
})

test('窗口移动和缩放保留两端距离及中间比例，翻转保持 45 到 55% 迟滞区',()=>{
  const next={...w,x:w.x+31,y:w.y-15,width:1200,height:560}
  for (const [cx,mode,dx,flip] of [[550,'left',50,true],[900,'ratio',600,undefined],[1250,'right',1150,false]]) {
    for(const bottom of [false,true]){
      const snap=magnet(pet(cx,bottom?800:400),area,limits,[w])
      assert.equal(snap.mode,mode)
      const p=attachedPosition(snap,next,area,120,100)
      assert.equal(p.x+60,531+dx)
      assert.equal(p.y+100,385+(bottom?560:0))
      assert.equal(p.flip,flip)
      assert.equal(p.topEdge,!bottom)
    }
  }
})

test('窗口惯性倾斜及伸缩可回弹归零，Q 弹 0 关闭形变',()=>{
  for (const hz of [30,60,120,144]) {
    const s=followSpring()
    s.impulse(35,50,10)
    let v=s.step(1/hz)
    assert.ok(v.lean>0 && v.lean<=6)
    assert.ok(v.stretch>0 && v.stretch<=.02)
    let reversed=false
    for (let i=0;i<hz*4;i++) {
      v=s.step(1/hz)
      if (v.lean<0) reversed=true
    }
    assert.ok(reversed)
    assert.deepEqual(v,{lean:0,stretch:0,active:false})
    s.impulse(-40,-10,0)
    assert.equal(s.step(1/hz).active,false)
  }
})

test('横向晃动沿用 Bongo 的冲量、倾角上限和回弹，反向后可归零',()=>{
  const s=followSpring(),q=10/15
  s.impulse(10,0,10)
  const expected=65*q*(1-(8-.6*q)/120)/120
  assert.ok(Math.abs(s.step(1/120).lean-expected)<1e-9)
  for(const sign of [1,-1]){
    for(let i=0;i<120;i++){
      s.impulse(40*sign,0,10)
      const {lean}=s.step(1/60)
      assert.ok(Math.abs(lean)<=9*q)
      if(i===119) assert.equal(lean,sign*9*q)
    }
  }
  for(let i=0;i<240;i++)s.step(1/60)
  assert.equal(s.step(1/60).active,false)
})

test('幅度等比调节横向倾角和峰值，零值关闭横向晃动，始终保留垂直伸缩',()=>{
  const samples=[undefined,0,40,100,200].map(pct=>({pct,s:followSpring()}))
  for(let i=0;i<180;i++){
    const [base,off,low,normal,high]=samples.map(({s,pct})=>{
      if(i<60) s.impulse(45,12,10)
      return s.step(1/60,pct)
    })
    assert.deepEqual(base,normal)
    assert.equal(off.lean,0)
    assert.equal(low.lean,base.lean*.4)
    assert.equal(high.lean,base.lean*2)
    for(const v of [off,low,high]) assert.equal(v.stretch,base.stretch)
  }
  const s=followSpring()
  s.impulse(20,0,10)
  assert.equal(s.step(1/60,0).active,false)
})

test('吸附窗口到达倾角上限后，停下或反向的首帧就回弹，匀速时不颤动',()=>{
  for(const hz of [30,60,120,144]) for(const sign of [-1,1]) for(const reverse of [false,true]){
    const s=followSpring(),dt=1/hz
    for(let i=0;i<hz;i++){
      s.impulse(sign*40,0,10)
      const angle=s.step(dt).lean
      if(i>=hz-5) assert.equal(angle,sign*6)
    }
    if(reverse) s.impulse(-sign*20,0,10)
    const next=s.step(dt)
    assert.ok(Math.abs(next.lean)<6,JSON.stringify({hz,sign,reverse,next}))
    assert.ok(next.active)
  }
})

test('按 Bongo 的采样和帧时钟分开推进，常速拖动不提前到顶',()=>{
  for(const [hz,expected] of [[60,5.82],[120,4.59]]){
    const s=followSpring()
    let angle
    for(let i=0;i<hz/2;i++){
      s.impulse(1200/hz,0,10)
      angle=s.step(1/hz).lean
    }
    assert.ok(Math.abs(angle-expected)<.01)
    assert.ok(s.step(1/hz).lean<angle)
    s.impulse(40,0,10)
    s.reset()
    assert.equal(s.step(1/hz).active,false)
  }
})

test('桌面浮层保留顶部 8 DIP，拖动和失焦时恢复置顶且不抢焦点',async()=>{
  const ipcMain=new EventEmitter(),screen=new EventEmitter()
  const noop=()=>{}, levels=[]
  let overlay,raised=0
  const app=Object.assign(new EventEmitter(),{whenReady:async()=>{},getPath:()=>'',setPath:noop,
    commandLine:{appendSwitch:noop},exit:()=>assert.fail('desktop overlay startup failed')})
  screen.getCursorScreenPoint=()=>({x:0,y:0})
  screen.getDisplayNearestPoint=()=>({id:1,workArea:area})
  class BrowserWindow extends EventEmitter {
    constructor(options){
      super()
      overlay=this
      this.options=options
      this.webContents=Object.assign(new EventEmitter(),{setBackgroundThrottling:noop,setFrameRate:noop,setWindowOpenHandler:noop})
    }
    setAlwaysOnTop(flag,level){levels.push([flag,level])}
    isDestroyed(){return false}
    isVisible(){return true}
    moveTop(){raised++}
    setIgnoreMouseEvents(){}
    async loadURL(){}
  }
  let permission,displayRequest
  const session={defaultSession:{setPermissionRequestHandler:fn=>{permission=fn},
    setDisplayMediaRequestHandler:fn=>{displayRequest=fn},webRequest:{onBeforeSendHeaders:noop}}}
  const notices=[]
  class Notification {
    static isSupported(){return true}
    constructor(opts){this.opts=opts}
    show(){notices.push({...this.opts})}
  }
  const thumb={isEmpty:()=>false}
  const nativeImage={createFromDataURL:url=>{
    if(url.endsWith('broken')) throw Error('invalid')
    return thumb
  }}
  const opened=[]
  const electron={app,screen,BrowserWindow,ipcMain,session,Notification,nativeImage,shell:{openExternal:url=>opened.push(url)}}
  vm.runInNewContext(fs.readFileSync(path.join(LIB,'desktop/main.cjs'),'utf8'),{
    URL,__dirname:LIB,setInterval:noop,process:{platform:'win32',env:{WHALE_PORT:'1',WHALE_SESSION:'test',WHALE_PARENT:'1',WHALE_RHYTHM:'1'}},
    require:id=>id==='electron'?electron:id==='node:path'?path:{}
  })
  await new Promise(resolve=>setImmediate(resolve))
  const requestingUrl='http://127.0.0.1:1/'
  overlay.webContents.getURL=()=>requestingUrl
  const sender=overlay.webContents
  sender.mainFrame={url:requestingUrl}
  for (const url of ['file:///C:/test','javascript:1','https://bad@host/','https://example.org/link']) {
    ipcMain.emit('pet:openLink',{sender,senderFrame:{url:requestingUrl}},url)
    ipcMain.emit('pet:openLink',{sender,senderFrame:sender.mainFrame},url)
  }
  assert.deepEqual(opened,['https://example.org/link'])
  const info={title:'测试',body:'提问提示'}
  ipcMain.emit('pet:notice',{sender,senderFrame:{url:requestingUrl}},info)
  ipcMain.emit('pet:notice',{sender,senderFrame:sender.mainFrame},info)
  assert.deepEqual(notices,[{...info,silent:true}])
  for(const icon of ['file:///local.png','data:image/png;base64,broken','data:image/png;base64,AA==']){
    ipcMain.emit('pet:notice',{sender,senderFrame:sender.mainFrame},{...info,icon})
  }
  assert.deepEqual(notices.slice(1).map(x=>x.icon),[undefined,undefined,thumb])
  assert.equal(typeof displayRequest,'function')
  for(const [mediaTypes,isMainFrame,allowed] of [[[],true,true],[[],false,false],[['audio'],true,false],[['video'],true,false]]){
    let decision
    permission(overlay.webContents,'media',v=>{decision=v},{isMainFrame,requestingUrl,mediaTypes})
    assert.equal(decision,allowed)
  }
  let rejected
  await displayRequest({frame:{url:requestingUrl},audioRequested:true,videoRequested:true},grant=>{rejected=grant})
  assert.equal(Object.keys(rejected).length,0)
  assert.equal(overlay.options.y,area.y+8)
  assert.equal(overlay.options.height,area.height-8)
  assert.deepEqual(levels,[[true,'screen-saver']])
  ipcMain.emit('pet:drag',{},true)
  assert.equal(raised,1)
  overlay.emit('blur')
  assert.equal(raised,2)
  ipcMain.emit('pet:drag',{},false)
  overlay.emit('blur')
  assert.equal(raised,2)
  assert.deepEqual(levels,Array(4).fill([true,'screen-saver']))
})

test('桌面窗口创建时用松手点选择屏幕，恢复时优先选原屏，断开后回主屏',async()=>{
  const primary={id:1,workArea:{...area,x:0}},other={id:9,workArea:area}
  const drop={x:-740,y:301},cursor={x:420,y:510}
  async function start(env,displays){
    const sent=[],ipcMain=new EventEmitter(),noop=()=>{}
    const app=Object.assign(new EventEmitter(),{whenReady:async()=>{},getPath:()=>'',setPath:noop,
      commandLine:{appendSwitch:noop},exit:()=>assert.fail('desktop overlay startup failed')})
    const screen=Object.assign(new EventEmitter(),{getAllDisplays:()=>displays,getPrimaryDisplay:()=>primary,
      getCursorScreenPoint:()=>cursor,getDisplayNearestPoint:p=>p.x<0?other:primary})
    class BrowserWindow extends EventEmitter {
      webContents=Object.assign(new EventEmitter(),{setBackgroundThrottling:noop,setWindowOpenHandler:noop,
        send:(name,value)=>sent.push([name,value])})
      setAlwaysOnTop(){}
      isDestroyed(){return false}
      setIgnoreMouseEvents(){}
      setBounds(){}
      showInactive(){}
      async loadURL(){}
    }
    class Tray extends EventEmitter {setToolTip(){} setContextMenu(){}}
    const electron={app,screen,BrowserWindow,ipcMain,Tray,Menu:{buildFromTemplate:noop},
      nativeImage:{createFromPath:()=>({resize:noop})},
      session:{defaultSession:{setPermissionRequestHandler:noop,webRequest:{onBeforeSendHeaders:noop}}}}
    let tick
    vm.runInNewContext(fs.readFileSync(path.join(LIB,'desktop/main.cjs'),'utf8'),{
      __dirname:LIB,AbortController,setTimeout:noop,clearTimeout:noop,setInterval(fn,ms){if(ms===8)tick=fn},
      fetch:async()=>({json:async()=>drop}),
      process:{platform:'linux',env:{WHALE_PORT:'1',WHALE_SESSION:'test',WHALE_PARENT:'1',...env}},
      require:id=>id==='electron'?electron:id==='node:path'?path:{}
    })
    await new Promise(resolve=>setImmediate(resolve))
    ipcMain.emit('pet:ready',{}, {handoff:env.WHALE_HANDOFF==='1'})
    tick()
    return sent
  }
  const sent=await start({WHALE_HANDOFF:'1'},[primary,other])
  assert.equal(sent[0][1].displayId,9)
  assert.deepEqual(sent[0][1].point,drop)
  assert.deepEqual(sent.slice(1),[['pet:released',drop],['pet:cursor',cursor]])
  for (const displays of [[primary,other],[primary]]) {
    const restored=await start({WHALE_DISPLAY_ID:'9'},displays)
    assert.equal(restored[0][1].displayId,displays.at(-1).id)
    assert.equal(restored[0][1].why,'start')
  }
})

test('桌面恢复：负坐标副屏上原位恢复，尺寸改变按工作区比例还原',()=>{
  const saved={displayId:9,x:870,y:556,width:1920,height:1032,flip:true}
  const shape={width:120,height:100}
  assert.deepEqual(restoredPosition(saved,{...area,displayId:9},shape),
    {x:810,y:456,width:120,height:100,topEdge:false,flip:true})
  const resized=restoredPosition(saved,{width:960,height:516,displayId:8},shape)
  assert.equal(resized.x,375)
  assert.equal(resized.y,178)
  assert.equal(resized.topEdge,false)
})

test('桌面服务：先松手、后松手、连续交接隔离，重启定位，主动返回后取消自动启动',async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'whale-placement-'))
  const placementFile=path.join(temp,'desktop-position.json')
  let env,host,proc
  const selected=[]
  function boot() {
    const routes=new Map([['/dsh-whale/role-lines.json',(_,res)=>res.end(JSON.stringify({ok:true,enabled:true}))]])
    host=desktopSupervisor({routes,placementFile,selectRole:id=>{selected.push(id);return true},resolveElectron:()=> 'mock-electron',
      readSize:()=>({mods:{enabled:{'desktop-mode':true}}}),
      launch(_exe,_args,opts) {
        env=opts.env
        proc=Object.assign(new EventEmitter(),{exitCode:null,kill(){}})
        return proc
      }})
  }
  const call=async (action,props={})=>{
    let result
    const req=Readable.from([JSON.stringify({action,...props})])
    req.method='POST'
    req.socket={remoteAddress:'127.0.0.1'}
    await host.handler(req,{writeHead(status){assert.equal(status,200)},end(data){result=JSON.parse(data)}})
    return result
  }
  const pet=async (url,msg)=>{
    const response=await fetch('http://127.0.0.1:'+env.WHALE_PORT+url,{
      headers:{Authorization:'Bearer '+env.WHALE_SESSION},
      signal:AbortSignal.timeout(3000),
      ...(msg ? {method:'POST',body:JSON.stringify(msg)} : {})})
    assert.ok(response.ok)
    return response.json()
  }
  const event=data=>pet('/event',data)
  const pos={displayId:734,x:220,y:471,width:1500,height:892,flip:true}
  try {
    boot()
    assert.equal((await call('status')).resume,false)
    await call('start',{handoff:true,dropId:'A',role:'fox'})
    assert.equal((await pet('/dsh-whale/role-lines.json')).enabled,true)
    const write=await fetch('http://127.0.0.1:'+env.WHALE_PORT+'/dsh-whale/role-lines.json',{
      method:'PUT',headers:{Authorization:'Bearer '+env.WHALE_SESSION},signal:AbortSignal.timeout(3000)})
    assert.equal(write.status,405)
    await call('drop',{dropId:'A',x:-1253,y:208})
    await call('drop',{dropId:'A',x:999,y:999})
    assert.deepEqual(await pet('/drop'),{x:-1253,y:208})
    await event({kind:'ready'})
    await event({kind:'position',...pos})
    host.dispose()
    boot()
    assert.equal((await call('status')).resume,true)
    await call('start',{resume:true})
    const config=await pet('/state?init=1')
    assert.deepEqual(config.position,pos)
    assert.equal(config.role,'fox')
    assert.equal(env.WHALE_DISPLAY_ID,'734')
    await event({kind:'role',id:'owl'})
    assert.deepEqual(selected,['owl'])
    assert.equal((await pet('/state')).role,'owl')
    await event({kind:'ready'})
    await event({kind:'return'})
    await event({kind:'position',...pos,x:810})
    proc.emit('exit',0)
    host.dispose()
    boot()
    assert.equal((await call('status')).resume,false)
    await call('start',{handoff:true,dropId:'B'})
    assert.equal((await pet('/state?init=1')).position,null)
    const pending=pet('/drop')
    await call('drop',{dropId:'A',x:800,y:900})
    await call('drop',{dropId:'B',x:100,y:300})
    assert.deepEqual(await pending,{x:100,y:300})
    await event({kind:'position',...pos,x:830})
    await event({kind:'ready'})
    await call('stop',{disabled:true})
    assert.equal((await call('status')).resume,false)
    const file=JSON.parse(fs.readFileSync(placementFile))
    assert.equal(file.mode,'dsh')
    assert.equal(file.position.x,830)
    assert.equal(file.dropId,undefined)
  } finally {
    host?.dispose()
    if(fs.existsSync(placementFile)) fs.unlinkSync(placementFile)
    fs.rmdirSync(temp)
  }
})

await run({name:'desktop-motion'})
