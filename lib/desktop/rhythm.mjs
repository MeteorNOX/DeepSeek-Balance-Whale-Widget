// Adapted from Bongo assets/mods/audio-beat.js and pressWidgetForBeat.
// Audio sampling and beat scheduling are confined to the desktop overlay.
import './audio-beat-worker.js'
import './beat-clock.js'
import './audio-beat.js'
import './dsh-whale/asset/mods/audio-beat/index.js'

export function mountRhythm(settings,control,save,busy) {
  const host=document.querySelector('.dshwv-desktop-q').parentNode
  const sep=document.createElement('div')
  sep.className='dshwv-menu-sep'
  host.appendChild(sep)
  let detector=null, releaseTimer=0, period=0, running=false
  function syncMusic() {
    window.__dshwRhythmMusic=period>0
    window.__dshwRhythmHandsOnly=period>0 && settings.typingHandsOnly===true
  }
  const panel=control('rhythmPanel',host) || host
  if (typeof ResizeObserver==='function') {
    const observer=new ResizeObserver(()=>control('relayout'))
    observer.observe(panel)
    window.addEventListener('pagehide',()=>observer.disconnect(),{once:true})
  }
  const ui=window.createRhythmControls(panel,settings,(key,next)=>{
    settings=next
    syncMusic()
    if (key==='audioBeat') {
      if (next.audioBeat) start()
      else stop()
      control('relayout')
    }
    save(next)
  },true)

  function hands(down) {
    return window.dispatchEvent(new CustomEvent('dshw:rhythm-press',{cancelable:true,detail:down}))
  }
  function release(cancel=false) {
    if (!releaseTimer) return
    clearTimeout(releaseTimer)
    releaseTimer=0
    hands(false)
    // The body rebounds on its own frame clock. Only interrupt a pending press on stop.
    if (cancel) control('rhythmPress',false)
  }
  function press(beat) {
    if (!running) return
    if (busy() || control('dragging') || releaseTimer || !hands(true)) return
    if (!control('rhythmPress',beat)) {hands(false);return}
    releaseTimer=setTimeout(release,beat.duration)
  }
  function status({state,error,bpm}) {
    running=state==='active'
    period=running && bpm>0 ? 60000/bpm : 0
    syncMusic()
    if (!period) release(true)
    const text=running ? '已连接系统音频'+(period?' · '+Math.round(bpm)+' BPM':'，等待节拍')
      : state==='starting' ? '正在连接系统音频…'
      : state==='error' ? error || '系统音频不可用'
      : '系统音频已断开，重新勾选可重试'
    ui.status(text,state==='error')
    control('relayout')
  }
  function start() {
    if (detector) return
    const current=window.createWhaleAudioBeat({
      onLock:()=>{if (detector===current) control('rhythmLock')},
      onBeat:beat=>{if (detector===current) press(beat)},
      onStatus:info=>{if (detector===current) status(info)}
    })
    detector=current
    current.start()
  }
  function stop() {
    const current=detector
    detector=null
    running=false
    period=0
    syncMusic()
    current?.stop()
    release(true)
  }
  if (settings.audioBeat) start()
  return {stop}
}
