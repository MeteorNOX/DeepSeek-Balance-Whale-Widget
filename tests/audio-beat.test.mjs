import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { LIB,REPO_ROOT,test,run } from './harness.mjs'

const read=file=>fs.readFileSync(path.join(LIB,'desktop',file),'utf8')
function tracker() {
  const window={}
  const sandbox=vm.createContext({window})
  for(const file of ['audio-beat-worker.js','beat-clock.js','audio-beat.js']) vm.runInContext(read(file),sandbox)
  const clock=window.createWhaleTempo()
  const fsHz=48000
  let grid,first,time=0,latest=0
  const bands=new window.WhaleBands(fsHz,frame=>{
    clock.frame(frame)
    latest=frame.time+bands.size*500/fsHz
    grid=clock.read(latest)
    if(grid && first==null) first=frame.time
  })
  function pulse(bpm,seconds,hat=false) {
    const samples=new Float32Array(fsHz*seconds)
    const start=time
    if (bpm) for(let j=0;j<samples.length;j++) {
      const t=(j/fsHz)%(60/bpm)
      samples[j]=.7*Math.sin(2*Math.PI*85*t)*Math.exp(-32*t)
      if(hat && t>=30/bpm) samples[j]+=.65*Math.sin(2*Math.PI*6600*t)*Math.exp(-60*(t-30/bpm))
    }
    bands.push(samples,time)
    time+=seconds*1000
    return {bpm:grid?.rawBpm||0,action:grid?.bpm||0,first,at:grid?latest-grid.phase*grid.period:0,start}
  }
  return pulse
}
test('律动：区分检测 BPM 与壁纸四拍动作频率，反拍、倍速和半速按原谱处理',()=>{
  const slow=tracker()(60,12,false)
  assert.ok(Math.abs(slow.bpm-60)<1 && Math.abs(slow.action-120)<1)
  for(const bpm of [60,75,88,100,117.5,120,144,172,180]) {
    const result=tracker()(bpm,12,true)
    // 60 BPM with a strong alternating treble pulse is read as 120 in the source.
    const expected=bpm===60?120:bpm
    const motion=bpm<86?bpm*2:bpm>=172?bpm/2:bpm
    assert.ok(Math.abs(result.bpm-expected)<1,bpm+' '+JSON.stringify(result))
    assert.ok(Math.abs(result.action-motion)<1,'motion '+JSON.stringify(result))
    const beat=result.at*(bpm<86?motion:bpm)/60000
    assert.ok(Math.abs(beat-Math.round(beat))<.08,'phase '+JSON.stringify(result))
    assert.ok(result.first>1000 && result.first<8000)
  }
})
test('律动：零星脉冲不触发，静音清空时钟后可锁定不同速度',()=>{
  const play=tracker()
  assert.equal(play(120,1).bpm,0)
  assert.equal(play(0,2).bpm,0)
  assert.ok(Math.abs(play(120,5).bpm-120)<1)
  assert.equal(play(0,1).bpm,0)
  assert.ok(Math.abs(play(90,7).bpm-90)<1)
})

test('律动：连续切换到半速或倍速时跟上新速度',()=>{
  for(const [first,next] of [[145,73],[75,150]]) {
    const play=tracker()
    assert.ok(Math.abs(play(first,7).action-(first<86?first*2:first))<1)
    assert.ok(Math.abs(play(next,9).action-(next<86?next*2:next))<1)
  }
})

test('律动：44.1/48 kHz 输入每秒输出 30 帧，左右各 64 频段，单声道复用',()=>{
  const window={}
  vm.runInNewContext(read('audio-beat-worker.js'),{window})
  for(const rate of [44100,48000]){
    const frames=[]
    const source=new window.WhaleBands(rate,f=>frames.push(f))
    const left=Float32Array.from({length:rate},(_,i)=>.4*Math.sin(2*Math.PI*80*i/rate))
    const right=Float32Array.from({length:rate},(_,i)=>.3*Math.sin(2*Math.PI*6000*i/rate))
    for(let i=0;i<rate;i+=128) source.push(left.subarray(i,i+128),1000*i/rate,right.subarray(i,i+128))
    assert.equal(frames.length,30)
    const {bins,time}=frames[29]
    assert.equal(bins.length,128)
    assert.ok(Math.abs(time+source.size*500/rate-1000)<.01)
    assert.ok(Math.max(...bins.slice(0,6))>.2 && Math.max(...bins.slice(6,64))<.01)
    assert.ok(Math.max(...bins.slice(64,94))<.01 && Math.max(...bins.slice(94))>.15)
    source.push(left,1000)
    assert.deepEqual(frames.at(-1).bins.slice(0,64),frames.at(-1).bins.slice(64))
  }
})

test('律动：动作使用归一化拍位与四拍重音，提前量不改 BPM，跳帧不补按',()=>{
  const window={}
  vm.runInNewContext(read('audio-beat.js'),{window})
  const beats=[]
  let locks=0
  const clock={accents:[1,.79,.91,.79],read:now=>now<0?null:{
    position:now/400,period:400,bpm:150,rawBpm:75,gridId:1,strength:1,accent:true
  }}
  const update=window.createWhaleBeatOutput(clock,{onBeat:b=>beats.push(b),onLock:()=>locks++})
  for(let t=0;t<=1600;t+=4) assert.equal(update(t),75)
  assert.deepEqual(beats.map(b=>b.beat),[1,2,3,4])
  assert.deepEqual(beats.map(b=>b.strength),[.79,.91,.79,1])
  assert.equal(locks,1)
  assert.equal(update(3100,50),75)
  assert.equal(beats.length,5)
  assert.equal(beats.at(-1).beat,8)
  assert.equal(Math.round(beats.at(-1).duration),50)
  update(3101,50)
  assert.equal(beats.length,5)
  update(-1);update(3500)
  assert.equal(locks,2)
})

function springFixture() {
  const src=fs.readFileSync(path.join(REPO_ROOT,'assets/whale-widget.js'),'utf8')
  let next=null
  const ctx=vm.createContext({
    window:{whalePet:{}},body:{style:{}},performance:{now:()=>0},
    desktopBounce:{mode:'custom',level:10},pressing:false,drag:null,
    clamp:(x,a,b)=>Math.max(a,Math.min(x,b)),
    requestAnimationFrame(fn){assert.equal(next,null);next=fn;return 1},
    cancelAnimationFrame(){next=null}
  })
  vm.runInContext(src.slice(src.indexOf('var pressSpring = null'),src.indexOf('function pressDown(opts)')),ctx)
  vm.runInContext(src.slice(src.indexOf('function desktopControl(action,data)'),src.indexOf('dshwWidgetApi = {')),ctx)
  vm.runInContext(read('audio-beat.js'),ctx)
  function frame(time) {
    const fn=next
    next=null
    fn?.(time)
    const scale=ctx.body.style.transform?.match(/^scale\([^,]+,([\d.]+)\)/)
    return scale?Number(scale[1]):1
  }
  return {ctx,frame}
}

test('律动：实际纵向缩放最低帧对齐拍点，快慢拍、Q 弹力度与额外提前量不引入滞后',()=>{
  const {ctx,frame}=springFixture()
  for(const hz of [60,120]) for(const period of [350,500,695]) for(const level of [3,10,15]) {
    ctx.desktopBounce.level=level
    const dt=1000/hz
    for(const lead of [-100,0,150]) for(const phase of [.1,.41,.68,.93]) {
      const clock={accents:[1,.79,.91,.79],read:now=>({position:now/period,period,strength:1,gridId:1})}
      const update=ctx.window.createWhaleBeatOutput(clock,{onBeat:b=>ctx.desktopControl('rhythmPress',b)})
      // AudioContext and requestAnimationFrame have different time origins.
      const origin=1234+phase*dt
      const at=origin+period-lead
      const samples=[]
      for(let t=1200;t<at+130;t+=dt) {
        update(t-origin,lead,t)
        if(t>at-100) samples.push({t,y:frame(t)})
      }
      const min=samples.reduce((a,b)=>a.y<b.y?a:b)
      assert.ok(min.y<1 && Math.abs(min.t-at)<=dt/2+1e-6,
        JSON.stringify({hz,period,level,lead,phase,at,min}))
      ctx.stopPressSpring()
    }
  }
})

test('律动：中断预压、手动接管和窗口长时间卡帧都不补按',()=>{
  const {ctx,frame}=springFixture()
  const beat={duration:50,span:65,frameTime:0,strength:1}
  ctx.desktopControl('rhythmPress',beat)
  const start=frame(15)
  assert.equal(ctx.desktopControl('rhythmPress',false),true)
  assert.ok(frame(30)>start)
  ctx.desktopControl('rhythmPress',beat)
  ctx.setPressSpring(10,true)
  assert.equal(ctx.desktopControl('rhythmPress',false),false)
  assert.equal(ctx.pressSpring.target,.1)
  ctx.desktopControl('rhythmPress',beat)
  assert.equal(frame(500),1)
  assert.equal(ctx.pressSpring,null)
})

test('律动：采集请求未完成即关闭时丢弃全部轨道，不启动分析',async()=>{
  let resolve,stopped=0
  const source=new Promise(r=>{resolve=r})
  const window={}
  vm.runInNewContext(read('beat-clock.js'),{window})
  vm.runInNewContext(read('audio-beat.js'),{window,navigator:{mediaDevices:{getDisplayMedia:()=>source}}})
  const detector=window.createWhaleAudioBeat({})
  const pending=detector.start()
  detector.stop()
  resolve({getTracks:()=>[{stop:()=>stopped++},{stop:()=>stopped++}]})
  await pending
  assert.equal(stopped,2)
  assert.equal(detector.state().running,false)
})

test('律动：按乐谱给出的时长和力度静音按压，跳过拖动和打字，切换与退出释放资源',()=>{
  let now=1000,timer,busy=false,typing=false,detector,stops=0,change
  let locks=0
  const presses=[],hands=[]
  const root={appendChild(){}},panel={}
  const sandbox={
    document:{querySelector:()=>({parentNode:root}),createElement:()=>({})},
    CustomEvent:class { constructor(type,opts){this.detail=opts.detail} },
    performance:{now:()=>now},
    setTimeout(fn,ms){assert.equal(ms,65);timer=fn;return 1},
    clearTimeout(){timer=null},
    window:{
      dispatchEvent(event){hands.push(event.detail);return !event.detail || !typing},
      createRhythmControls(_host,_settings,fn){assert.equal(_host,panel);change=fn;return {status(){}}},
      createWhaleAudioBeat(options){
        detector=options
        return {start(){options.onStatus({state:'active',bpm:120})},stop(){stops++}}
      }
    }
  }
  vm.runInNewContext(read('rhythm.mjs').replace(/^import .*$/gm,'').replace('export function','function'),sandbox)
  const handle=sandbox.mountRhythm({audioBeat:true},(key,value)=>{
    if(key==='rhythmPanel'){assert.equal(value,root);return panel}
    if(key==='rhythmLock') locks++
    if(key==='rhythmPress'){presses.push(value && value.strength);return true}
  },()=>{},()=>busy)
  const beat=()=>detector.onBeat({bpm:120,duration:65,strength:.79})
  const win=sandbox.window
  assert.equal(locks,0)
  detector.onLock()
  assert.equal(locks,1)
  detector.onStatus({state:'active',bpm:121})
  assert.equal(locks,1)
  assert.equal(win.__dshwRhythmHandsOnly,false)
  change('typingHandsOnly',{audioBeat:true,typingHandsOnly:true})
  assert.equal(win.__dshwRhythmHandsOnly,true)
  detector.onStatus({state:'active',bpm:0})
  assert.equal(win.__dshwRhythmHandsOnly,false)
  detector.onStatus({state:'active',bpm:120})
  assert.equal(win.__dshwRhythmHandsOnly,true)
  change('typingHandsOnly',{audioBeat:true,typingHandsOnly:false})
  assert.equal(win.__dshwRhythmHandsOnly,false)
  beat();timer()
  assert.deepEqual(hands,[true,false])
  assert.deepEqual(presses,[.79])
  detector.onLock()
  now+=500;busy=true;beat()
  now+=500;busy=false;typing=true;beat()
  now+=500;typing=false;beat()
  assert.equal(locks,2)
  assert.deepEqual(presses,[.79,.79])
  change('audioBeat',{audioBeat:false})
  assert.deepEqual(presses,[.79,.79,false])
  assert.equal(timer,null)
  assert.equal(stops,1)
  now+=500;beat()
  assert.equal(presses.length,3)
  change('audioBeat',{audioBeat:true,typingHandsOnly:true})
  assert.equal(win.__dshwRhythmHandsOnly,true)
  handle.stop()
  assert.equal(win.__dshwRhythmHandsOnly,false)
  assert.equal(stops,2)
})

test('律动菜单：切换只动手手保留提前量，重新打开与设置同步',()=>{
  const nodes=[], window={whalePet:{}}
  const document={createElement(){
    const el={style:{},appendChild(){},setAttribute(){}}
    nodes.push(el)
    return el
  }}
  const src=fs.readFileSync(path.join(REPO_ROOT,'assets/mods/audio-beat/index.js'),'utf8')
  vm.runInNewContext(src,{window,document})
  let saved
  const ui=window.createRhythmControls(document.createElement(),{audioBeat:true,audioBeatLead:-25},
    (key,cfg)=>{saved={key,...cfg}},true)
  const [master,hands]=nodes.filter(el=>el.type==='checkbox')
  assert.equal(hands.checked,false)
  hands.checked=true
  hands.onchange()
  assert.deepEqual(saved,{key:'typingHandsOnly',audioBeat:true,typingHandsOnly:true,audioBeatLead:-25})
  master.checked=false
  master.onchange()
  assert.equal(saved.typingHandsOnly,true)
  ui.sync({audioBeat:true,typingHandsOnly:false})
  assert.equal(master.checked,true)
  assert.equal(hands.checked,false)
})

await run({name:'audio-beat'})
