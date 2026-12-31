// Adapted from dsh-whale-bongo/assets/widget.js (see BONGO-LICENSE.txt).
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n))

// Bottom-centre to finite line segments, in screen DIP. The work area wins
// over a maximised window's bottom edge, so a pet on the taskbar stays put.
export function magnet(rect,area,limits,windows) {
  const cx=area.x+rect.left+rect.width/2, cy=area.y+rect.top+rect.height
  let best=null
  function consider(d,bias,plan) {
    if (!best || d-bias<best.score) best={d,score:d-bias,plan}
  }
  for (const w of windows) {
    if (w.width<40 || w.height<40) continue
    const dx=cx-clamp(cx,w.x,w.x+w.width)
    const ratio=(cx-w.x)/w.width
    const mode=ratio<.15?'left':ratio>.85?'right':'ratio'
    const value=mode==='left'?cx-w.x:mode==='right'?w.x+w.width-cx:ratio
    for (const bottom of [false,true]) {
      const dy=cy-w.y-(bottom?w.height:0)
      consider(Math.hypot(dx,dy),4,{id:w.id,bottom,mode,value})
    }
  }
  for (const x of [limits.minX+4,limits.maxX-4]) consider(Math.abs(rect.left-x),0,{x,y:rect.top})
  consider(Math.abs(rect.top-limits.minY-4),0,{x:rect.left,y:limits.minY+4})
  consider(Math.abs(rect.top-limits.maxY),10,{x:rect.left,y:limits.maxY})
  return best && best.d<=36 ? best.plan : null
}

// Restore the bottom centre. A different work area preserves the relative
// location. The kernel still applies the current character's collision box.
export function restoredPosition(saved,area,{width,height}) {
  const x=saved.x*area.width/saved.width-width/2
  const y=saved.y*area.height/saved.height-height
  return {x,y,width,height,flip:saved.flip,topEdge:saved.displayId===area.displayId && saved.height===area.height && y<4}
}

export function attachedPosition(snap,w,area,width,height) {
  const offset=snap.mode==='left'?snap.value:snap.mode==='right'?w.width-snap.value:w.width*snap.value
  const ratio=offset/w.width
  return {x:w.x+offset-area.x-width/2,y:w.y+(snap.bottom?w.height:0)-area.y-height,
    width,height,flip:ratio<.45?true:ratio>.55?false:undefined,follow:true,topEdge:!snap.bottom}
}

// Only deform the art. The position of the feet always comes from the latest
// window sample, so spring lag never displaces the attachment.
export function followSpring() {
  let lean=0,leanV=0,pendingLean=0,stretch=0,stretchV=0,q=0
  function reset() { lean=leanV=pendingLean=stretch=stretchV=0 }
  function impulse(dx,dy,level) {
    level=clamp(level,0,15)
    q=level/15+Math.max(0,level-10)*.07
    if (!q) return reset()
    pendingLean+=clamp(dx*6.5*q,-260*q,260*q)
    stretchV+=clamp(dy*.02*q,-.4*q,.4*q)
  }
  function advanceLean(dt) {
    leanV+=(-lean*(420+180*q)-leanV*(8-.6*q))*dt
    const limit=9*q
    lean=clamp(lean+leanV*dt,-limit,limit)
    if (Math.abs(lean)<.01 && Math.abs(leanV)<.05) lean=leanV=0
  }
  function advanceStretch(dt) {
    stretchV+=(-stretch*(520+220*q)-stretchV*(10-.6*q))*dt
    stretch=clamp(stretch+stretchV*dt,-.03*q,.03*q)
    if (Math.abs(stretch)<.0005 && Math.abs(stretchV)<.001) stretch=stretchV=0
  }
  function step(dt,swayPct=100) {
    // Scale the visible angle, including its peak, without changing the
    // spring timing, the vertical motion or the attachment coordinates.
    const scale=clamp(swayPct,0,200)/100
    if (!scale) lean=leanV=pendingLean=0
    const count=Math.max(1,Math.ceil(dt*120))
    // While the window is in motion, keep Bongo's inertia at the tilt
    // limit. On the first stationary or reversed sample discard only the
    // blocked velocity. Clearing it on every sample makes the angle chatter.
    if (Math.abs(lean)>=9*q && leanV*lean>0 && pendingLean*lean<=0) leanV=0
    advanceLean(Math.min(dt,1/30))
    for (let i=0;i<count;i++) advanceStretch(dt/count)
    // Bongo runs the free spring on the frame clock and gives each new
    // window displacement its own immediate 1/120 s step.
    if (pendingLean) {
      leanV+=pendingLean
      pendingLean=0
      advanceLean(1/120)
    }
    return {lean:lean*scale,stretch,active:!!(lean || leanV || stretch || stretchV)}
  }
  return {reset,impulse,step}
}
