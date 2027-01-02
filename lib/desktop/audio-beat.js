// Convert the wallpaper's continuous score to one press per numbered beat.
(function () {
  'use strict'
  const clamp=(x,a,b)=>Math.min(b,Math.max(a,x))
  window.createWhaleBeatOutput=function (clock,opts) {
    let gridId=null,last=-Infinity,locked=false
    return function update(now,lead=0,frameTime=now) {
      const grid=clock.read(now)
      if (!grid) {
        locked=false
        return 0
      }
      if (grid.accent && !locked) {
        locked=true
        opts.onLock?.()
      }
      if (gridId!==grid.gridId) {
        gridId=grid.gridId
        last=-Infinity
      }
      // Spectrum.pulse starts its pickup at .87. Map the remaining audio
      // time to the animation clock so the deepest frame lands on the crest.
      const pickup=.13
      const position=grid.position+lead/grid.period
      const beat=Math.floor(position+pickup)
      if (beat>last) {
        last=beat
        const until=(beat-position)*grid.period
        if (until>0) opts.onBeat?.({
          bpm:grid.bpm, beat, duration:until, span:pickup*grid.period, frameTime,
          strength:clock.accents[beat&3]*grid.strength
        })
      }
      return grid.rawBpm
    }
  }

  window.createWhaleAudioBeat=function (opts) {
    let stream,context,source,processor,gain,timer
    let starting=false,running=false,announced=0
    const clock=window.createWhaleTempo()
    const update=window.createWhaleBeatOutput(clock,opts)
    function status(state,bpm=0,error='') {
      announced=bpm
      opts.onStatus?.({state,bpm,error})
    }
    function receive(frame) {
      if (running) clock.frame(frame)
    }
    function tick(frameTime) {
      if (!running) return
      const lead=clamp(Number(window.__DSH_WHALE_AUDIO_BEAT_LEAD)||0,-100,150)
      const bpm=update(context.currentTime*1000,lead,frameTime)
      if (Math.round(bpm)!==Math.round(announced)) status('active',bpm)
      timer=requestAnimationFrame(tick)
    }
    function release() {
      if (timer) cancelAnimationFrame(timer)
      clock.reset()
      if (processor?.port) processor.port.onmessage=null
      for (const node of [source,processor,gain]) node?.disconnect()
      for (const track of stream?.getTracks() || []) {track.onended=null;track.stop()}
      context?.close().catch(()=>{})
      source=processor=gain=context=stream=timer=null
    }
    function stop() {
      running=starting=false
      release()
      status('stopped')
    }
    async function start() {
      if (running || starting) return
      starting=true
      status('starting')
      try {
        const next=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true})
        if (!starting) {next.getTracks().forEach(t=>t.stop());return}
        stream=next
        stream.getVideoTracks().forEach(t=>t.stop())
        const audio=stream.getAudioTracks()[0]
        if (!audio) throw Error('未获得系统音频轨道')
        audio.onended=stop
        context=new window.AudioContext({latencyHint:'interactive'})
        if (context.state==='suspended') await context.resume()
        if (!starting) return
        source=context.createMediaStreamSource(stream)
        try {
          await context.audioWorklet.addModule('./audio-beat-worker.js')
          if (!starting) return
          processor=new AudioWorkletNode(context,'whale-bands',{channelCount:2,channelCountMode:'explicit'})
          processor.port.onmessage=e=>receive(e.data)
        } catch {
          if (!starting) return
          const bands=new window.WhaleBands(context.sampleRate,receive)
          processor=context.createScriptProcessor(1024,2,1)
          processor.onaudioprocess=e=>{
            const buffer=e.inputBuffer
            if (running) bands.push(buffer.getChannelData(0),1000*(context.currentTime-buffer.duration),
              buffer.numberOfChannels>1 ? buffer.getChannelData(1) : undefined)
          }
        }
        gain=context.createGain()
        gain.gain.value=0
        source.connect(processor)
        processor.connect(gain)
        gain.connect(context.destination)
        starting=false
        running=true
        status('active')
        timer=requestAnimationFrame(tick)
      } catch (err) {
        if (!starting) return
        starting=false
        release()
        status('error',0,err.name==='NotAllowedError'?'系统音频权限被拒绝':'无法读取系统音频，请重新勾选后重试')
      }
    }
    return {start,stop,state:()=>({running,bpm:announced})}
  }
})()
