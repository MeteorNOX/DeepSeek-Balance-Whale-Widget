import {magnet,attachedPosition,followSpring,restoredPosition} from './motion.mjs'

(async function () {
  'use strict'
  const pet=window.whalePet, kernel=window.__dshWhaleKernel
  const control=kernel.desktopControl
  const read=(init=false)=>fetch(init?'/state?init=1':'/state',{cache:'no-store'}).then(r=>r.json())
  const post=data=>fetch('/event',{method:'POST',body:JSON.stringify(data)})
  let config=await read(true), area, cursor, locked=false, moving=false, offset, near=false, timer
  let windows=[], snap=null, leaving=false, lastRole=config.role, dropTimer=0
  const dot=document.getElementById('return-point'),hint=document.getElementById('return-hint')
  localStorage.setItem('dshw-role',config.role || 'default')
  window.__dshWhaleBase=location.origin+'/dsh-whale/'
  kernel.mount(document.getElementById('host'),{skipChatCheck:true,reminders:config.reminders})
  const root=kernel.widget.getRoot()
  let savedBounce=config.bounce, saving=Promise.resolve(),revision=0
  const syncBounce=control('bouncePanel',{settings:savedBounce,commit(_key,_value,settings){
    const id=++revision
    saving=saving.then(async()=>{
      const res=await post({kind:'bounce',...settings})
      if (!res.ok) throw Error('save failed')
      savedBounce=settings
    }).catch(()=>{
      if (id===revision) {
        syncBounce(savedBounce)
        control('toast','桌面模式Q弹设置保存失败')
      }
    })
  }})
  const textBox=root.querySelector('.dshwv-text')
  // In DSH the bubble inherits the conversation UI's typography. Restore
  // these inherited values without overriding explicit per-module fonts.
  if (textBox && config.bubbleStyle) {
    if (typeof config.bubbleStyle.lang==='string') textBox.lang=config.bubbleStyle.lang
    for (const key of ['fontFamily','fontWeight','fontSize','letterSpacing','fontFeatureSettings','fontVariantNumeric','wordSpacing']) {
      const value=config.bubbleStyle[key]
      if (typeof value==='string') textBox.style[key]=value
    }
  }
  const body=root.querySelector('.dshwv-body')
  const motion=document.createElement('div')
  motion.className='dshwv-follow-motion'
  root.insertBefore(motion,body)
  motion.appendChild(body)
  const spring=followSpring()
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let frame=0, prevTime=0, previous=null, missingTimer=0, handoff=false
  let {width,height}=root.getBoundingClientRect()
  const mods=window.__DSHWhaleMods=window.__DSHWhaleModsFactory({base:window.__dshWhaleBase,platform:'desktop'})
  await mods.init()
  const hands=mods.get('typing-hands')?.active
  const systemHands=!!(hands && config.typing && navigator.platform.startsWith('Win'))
  if (hands) {
    const tap=side=>window.dispatchEvent(new CustomEvent('dshw:desktop-hands',{detail:side}))
    if (systemHands) pet.on('hands',tap)
    else {
      const events=new EventSource('/hands')
      events.onmessage=e=>tap(JSON.parse(e.data))
      events.onerror=()=>tap(null)
    }
  }
  let rhythm
  if (config.rhythm) {
    try {
      const {mountRhythm}=await import('./rhythm.mjs')
      rhythm=mountRhythm(config.rhythm,control,settings=>{
        saving=saving.then(async()=>{
          const result=await post({kind:'rhythm',...settings})
          if (!result.ok) throw Error('save failed')
        }).catch(()=>control('toast','律动设置保存失败'))
      },()=>moving || handoff || leaving)
      window.addEventListener('pagehide',rhythm.stop,{once:true})
    } catch (error) {console.error(error);control('toast','律动模块加载失败')}
  }
  const rect=()=>root.getBoundingClientRect()
  // Save the base of the pet in monitor-local DIP, independent of DSH's
  // composer anchors and the transient deformation of the artwork.
  let positionTimer=0,lastSaved='',positionWarning=false
  function remember() {
    clearTimeout(positionTimer)
    positionTimer=0
    if (!area || leaving || moving || handoff || control('dragging')) return
    const r=rect()
    const position={kind:'position',displayId:area.displayId,width:area.width,height:area.height,
      x:r.left+r.width/2,y:r.bottom,flip:root.classList.contains('dshwv-left')}
    const key=JSON.stringify(position)
    if (lastSaved===key) return
    lastSaved=key
    saving=saving.then(async()=>{
      if (!(await post(position)).ok) throw Error('save failed')
      positionWarning=false
    }).catch(()=>{
      if (key===lastSaved) lastSaved=''
      if (!positionWarning) control('toast','桌面位置保存失败')
      positionWarning=true
    })
  }
  function schedulePosition() {
    if (!positionTimer) positionTimer=setTimeout(remember,250)
  }
  function resetMotion() {
    previous=null
    if (frame) cancelAnimationFrame(frame)
    frame=prevTime=0
    spring.reset()
    motion.style.transform=''
    root.dshwLeanSlope=0
  }
  function unlock() {
    clearTimeout(dropTimer)
    dropTimer=0
    snap=null
    clearTimeout(missingTimer)
    missingTimer=0
    resetMotion()
    pet.send('track','')
  }
  function checkHit() {
    if (!area || !cursor || leaving || handoff) return
    const hit=moving || control('hit',{x:cursor.x-area.x,y:cursor.y-area.y})
    if (!!hit!==locked) { locked=!!hit;pet.send('interactive',locked) }
  }
  function place(x,y) {
    control('place',{x,y,width,height})
    checkHit()
  }
  function schedule() {
    if (snap && !frame && !moving && !leaving) frame=requestAnimationFrame(follow)
  }
  function follow(now) {
    frame=0
    if (!snap || moving || !area || leaving) return
    const w=windows.find(w=>w.id===snap.id)
    if (!w) {
      // A short gap in the window list can occur during a monitor switch.
      resetMotion()
      if (!missingTimer) missingTimer=setTimeout(unlock,2000)
      return
    }
    clearTimeout(missingTimer)
    missingTimer=0
    const position=attachedPosition(snap,w,area,width,height)
    if (!previous || previous.x!==position.x || previous.y!==position.y || previous.flip!==position.flip) {
      const point=control('place',position)
      if (!point) return
      if (previous && !reduced.matches) {
        const dx=point.x-previous.point.x,dy=point.y-previous.point.y
        if (Math.abs(dx)>.2 || Math.abs(dy)>.2) spring.impulse(dx,dy,control('bounce'))
      }
      previous={...position,point}
      schedulePosition()
    }
    const dt=prevTime?Math.min(.04,(now-prevTime)/1000):1/120
    const {lean,stretch,active}=spring.step(dt,control('sway'))
    motion.style.transform=active?'scaleY('+(1+stretch).toFixed(4)+') skewX('+lean.toFixed(3)+'deg)':''
    root.dshwLeanSlope=active ? Math.tan(lean*Math.PI/180)/(1+stretch) : 0
    prevTime=active?now:0
    if (active) schedule()
  }
  function attach() {
    const r=rect()
    const plan=magnet(r,area,control('limits',r),windows || [])
    if (!plan) {
      // The top may be clipped during a drag to reach a high window, but a
      // free pet must remain accessible once the mouse is released.
      if (r.top<4) place(r.left,r.top)
      return
    }
    if (!plan.id) return place(plan.x,plan.y)
    snap=plan
    pet.send('track',snap.id)
    schedule()
  }
  function carry(point) {
    cursor=point
    control('place',{x:point.x-area.x-width/2,y:point.y-area.y-height/2,width,height,follow:true,topEdge:true})
  }
  async function home() {
    if(leaving) return
    leaving=true
    rhythm?.stop()
    clearTimeout(timer)
    dot.hidden=hint.hidden=true
    root.style.transition='opacity .16s'
    root.style.opacity='0'
    try {await saving;await post({kind:'return',reminders:control('reminders')})} finally {setTimeout(()=>pet.send('exit'),170)}
  }
  function returnPoint() {
    if (leaving) return
    const a=config.anchor
    dot.hidden=!moving || !a
    let inside=false
    if (!dot.hidden && area) {
      const r=rect(), x=a.x-area.x,y=a.y-area.y
      dot.style.left=x+'px';dot.style.top=y+'px'
      hint.style.left=Math.max(114,Math.min(area.width-114,x))+'px'
      hint.style.top=Math.max(52,y-18)+'px'
      inside=Math.hypot(r.left+r.width/2-x,r.bottom-y)<=90
    }
    if (near===inside) return
    near=inside
    hint.hidden=!near
    dot.classList.toggle('near',near)
    clearTimeout(timer)
    if (near) timer=setTimeout(()=>{
      // Recheck after the hold: the pointer or DSH window can move mid-dwell.
      returnPoint()
      if (near && moving && control('dragging')) home()
    },500)
  }
  pet.on('home',home)
  window.addEventListener('dshw:desktop-home',home)
  pet.on('display',d=>{
    area=d
    const r=rect()
    width=r.width; height=r.height
    resetMotion()
    if (d.why==='handoff' || (d.why==='drag' && handoff)) {
      handoff=true
      carry(d.point)
      if (d.why==='handoff') root.animate([{opacity:0},{opacity:1}],{duration:180})
    } else if (d.why==='drag' && moving && offset) {
      control('cross',{x:d.point.x-d.x,y:d.point.y-d.y,offsetX:offset.x,offsetY:offset.y})
    } else if (d.why==='recall' || d.why==='start') {
      unlock()
      if (d.why==='start' && config.position) {
        control('place',restoredPosition(config.position,d,r))
        checkHit()
      } else {
        const x=d.why==='recall'?(d.width-r.width)/2:config.side==='left'?24:d.width-r.width-24
        place(x,d.why==='recall'?(d.height-r.height)/2:d.height-r.height-20)
      }
      remember()
      root.animate([{opacity:0},{opacity:1}],{duration:220})
    } else if (snap) schedule()
    else {place(r.left,r.top);schedulePosition()}
  })
  pet.on('windows',list=>{
    windows=list
    if (dropTimer) finishDrop()
    else schedule()
  })
  pet.on('cursor',p=>{
    cursor=p
    if (handoff) carry(p)
    else checkHit()
  })
  pet.on('released',p=>{
    if (!handoff) return
    carry(p)
    handoff=false
    attach()
    remember()
    checkHit()
  })
  window.addEventListener('dshw:body-pointerdown',e=>{
    if (dropTimer) { clearTimeout(dropTimer);dropTimer=0;pet.send('drag',false) }
    try {root.setPointerCapture(e.detail.pointerId)} catch {}
    const r=rect()
    offset={x:cursor?cursor.x-area.x-r.left:r.width/2,y:cursor?cursor.y-area.y-r.top:r.height/2}
  })
  window.addEventListener('pointermove',()=>{
    if (!area || handoff) return
    if (!control('dragging')) { if (moving) release({type:'pointerup'});return }
    if (!moving) {moving=true;unlock();windows=null;pet.send('drag',true)}
    returnPoint()
  })
  function finishDrop() {
    clearTimeout(dropTimer)
    dropTimer=0
    pet.send('drag',false)
    if (!moving && !leaving) {attach();remember()}
    checkHit()
  }
  function release(e) {
    if (!moving) return
    moving=false
    returnPoint()
    // Capture runs before the widget commits the drag. A very quick flick
    // may also precede the first native window sample.
    if (e.type==='pointerup') dropTimer=setTimeout(finishDrop,windows===null?120:0)
    else {pet.send('drag',false);checkHit()}
  }
  window.addEventListener('pointerup',release,true)
  window.addEventListener('pointercancel',release,true)
  // Losing focus to DSH during a captured drag is not a release.
  window.addEventListener('blur',e=>{if (!control('dragging')) release(e)})
  new ResizeObserver(([entry])=>{
    if (!entry.contentRect.width || !entry.contentRect.height) return
    width=entry.contentRect.width
    height=entry.contentRect.height
    schedulePosition()
    previous=null
    schedule()
    checkHit()
  }).observe(root)
  window.addEventListener('dshw:desktop-role',e=>{
    if(lastRole!==e.detail) {
      lastRole=e.detail
      post({kind:'role',id:lastRole}).catch(()=>{})
    }
  })
  let missed=0,reading=false
  setInterval(async()=>{
    if (reading || leaving) return
    reading=true
    try {
      const {anchor}=await read()
      if (anchor) config.anchor=anchor
      missed=0;returnPoint();checkHit()
    } catch {if (++missed>=5) pet.send('exit')}
    finally {reading=false}
  },200)
  for (let i=0;i<120 && !kernel.widget.getState().revealed;i++) await new Promise(r=>setTimeout(r,40))
  if (!kernel.widget.getState().revealed) throw Error('挂件未就绪')
  pet.send('ready',{typing:systemHands,filter:!!mods.get('typing-hands')?.settings.filterShortcutKeys,handoff:!!config.handoff})
})().catch(e=>{console.error(e);window.whalePet.send('exit')})
