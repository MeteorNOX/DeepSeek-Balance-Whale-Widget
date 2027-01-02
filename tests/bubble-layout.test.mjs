// 真浏览器测量字体、翻转及 SVG 描边。使用临时配置及模拟接口，不读取用户数据。
import {ASSETS, test, skip, run} from './harness.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFileSync} from 'node:child_process'

const browser = [process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'
].find(p=>p && fs.existsSync(p))

const hook = `window.testNewModules=function(){
 try {
 apiModels=[{id:'m1',name:'OpenCode Go',planSupport:true,plan:{ok:true,windows:['rolling','weekly','monthly'].map((key,i)=>({key,label:['5h','周','月'][i],usedPct:[69,75,93][i],resetAt:Date.now()+19000000}))}},
 {id:'k',name:'Kimi',planSupport:true,plan:{ok:true,windows:[{key:'rolling',label:'5h',usedPct:70},{key:'monthly',label:'月',usedPct:80}]}}]
 apiModelsLoaded=true
 tokenUsageData={today:{total:1111},last:{total:123,input:20,cacheRead:25,cacheWrite:3,output:75,amount:0.3}}
 let model=newSubscriptionModule(), bar={...model,view:'bar',tpl:'{bar}',rgb:'aurora',size:10,row:1}
 var t=newTokenModule()

 let make=modules=>({kind:'custom',modules})

 const item=text=>make([{type:'text',text,size:24,bold:true}])
 bubbleCfg={items:[item("1.77亿"),item("¥11.2"),item("三"),make([{type:'text',row:1,size:6,text:'5h'},bar,{...model,row:1}])]}
 openBubbleEditorWithCache()
 bubblePairDrop(1,0,'pairR')
 bubblePairDrop(1,0,'pairL')
 const triple=bubbleStepToSaved(bubbleEditItems[0])
 const order=triple.options.map(o=>o.item.modules[0].text)
 bubbleUnpairStep(0)
 bubblePairDrop(2,1,'pairR')
 openBubbleItem(1,0)
 const grip=bubblePvPrevEl.querySelector('.dshwv-divider')
 const single=[...bubblePvPrevEl.querySelectorAll('.dshwv-col>.dshwv-trow')].map(r=>r.clientHeight < parseFloat(getComputedStyle(r).fontSize)*1.5)
 grip.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}))
 const moved=bubbleStepToSaved(bubbleEditItems[1]).cuts
 grip.dispatchEvent(new MouseEvent('dblclick'))
 const restored=bubbleStepToSaved(bubbleEditItems[1]).cuts
 openBubbleItem(2,0)
 const line=bubblePvPrevEl.querySelector('.dshwv-meterline')
 const track=line.querySelector('[role=progressbar]')
 const width=track.clientWidth
 const total=line.clientWidth
 const active=track.getAttribute('aria-valuenow')
 const rgb=track.firstChild.classList.contains('dshwv-bgrgb-aurora')
 bubbleModuleEdit(bubbleEditTarget().modules[1],bubblePvEl)
 let modelEl=qeditEl.querySelector('select[aria-label="模型"]')
 let style=qeditEl.querySelector('select[aria-label="样式"]')
 const dot=qeditEl.querySelector('.dshwv-askq')
 const tpl=qeditEl.querySelector('.dshwv-tplq:not(.dshwv-askq)')
 const expanded=el=>el.getAttribute('aria-expanded')==='true'
 const showing=()=>!!dshwvHintEl && dshwvHintEl.style.display==='block'
 for(const el of [dot,tpl]){
   el.dispatchEvent(new MouseEvent('mouseenter'))
   if(showing() || el.title)throw Error('悬停问号不应显示提示')
   const bg=getComputedStyle(el).backgroundColor
   el.click()
   if(!expanded(el)||!showing()||getComputedStyle(el).backgroundColor===bg)throw Error('点击后应展开并高亮')
   el.dispatchEvent(new MouseEvent('mouseleave'))
   if(!showing())throw Error('移开鼠标应保持展开')
   el.click()
   if(expanded(el)||showing())throw Error('再次点击应收起')
 }
 dot.click()
 tpl.click()
 if(expanded(dot)||!expanded(tpl)||!dshwvHintEl.textContent.includes('{plan}'))throw Error('切换问号未更新')
 qeditEl.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))
 if(expanded(tpl)||showing())throw Error('点击其他区域应收起')
 let before=style.options.length
 modelEl.value='k';modelEl.dispatchEvent(new Event('change'))
 let after=style.options.length
 style.value='monthly:pct';style.dispatchEvent(new Event('change'))
 const pct=qeditEl.querySelector('.dshwv-qpreview').textContent
 qeditClose()
 const edited={...t,tpl:'用量 {tokens_raw} / {input}'}
 tokenUsageData.today.input=500
 tokenUsageData.all={total:8888,input:4567}
 bubbleModuleEdit(edited,bubblePvEl)
 const chooser=qeditEl.querySelector('select[aria-label="范围"]')
 const scopes=['last','today','all','last'].map(scope=>{
   chooser.value=scope
   chooser.dispatchEvent(new Event('change'))
   const value=qeditEl.querySelector('input.dshwv-qedit-content').value
   return [value,bubbleTplHelpItems(edited).some(v=>v.k==='{'+tokenPrefix(scope)+'input}'),
     qeditEl.querySelector('.dshwv-qpreview').textContent]
 })
 tokenUsageData.all={input:9999,cacheRead:10000,cacheWrite:56789,output:123456789,reasoning:98765432,total:222331209,amount:12.34}
 const compact=bubbleTokenText({...t,scope:'all',tpl:'{all_input} {all_cache_read} {all_cache_write} {all_output} {all_reasoning} {all_tokens} {all_amount}'})
 let pool=bubblePaletteModule('random')
 const images=pool.lines.flatMap(l=>l.parts.filter(p=>p.imgId).map(p=>p.imgId))
 pool.lines.pop()
 return {compact,scopes,single,order,moved,restored,width,total,active,rgb,before,after,pct,token:bubbleTokenText(t),
    today:bubbleTokenText({...t,scope:'today',tpl:'{scope} {tokens_raw}'}),images:[...new Set(images)].sort(),len:bubbleDefaultSecondModules()[0].lines.length}
 } catch(e){return {error:e.stack}}
}
// 在两个像素密度下验证快速切换，替换网络图片和实际音频输出。
window.testRoleEntry=async function(){
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
 const sounds=[],effects=[],landings=[]
 roleUrl=id=>'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="90"><rect width="60" height="90" fill="'+id+'"/></svg>')
 soundOn=true
 dshwvSound=url=>({play:async()=>sounds.push(url.split('/').pop())})
 const select=(id,effect,soundOn,opts)=>applyRole({id,entry:{effect,soundOn,sound:'frag:entry_snow',vol:.45}},opts)
 select('blue','snow',true,{restore:true})
 await wait(50)
 const restored=!!roleEntryCancel
 for(const [id,effect] of [['red','ripple'],['blue','snow'],['red','jelly'],['blue','glitch'],['red','sakura'],['blue','firefly'],['red','maple'],['blue','stardust'],['red','osmanthus'],['blue','feather']]){
   root.classList.toggle('dshwv-left',id==='blue')
   select(id,effect,effect==='snow')
   await wait(80)
   const stages=body.querySelectorAll('.dshwv-entry')
   const stage=stages[0]
   const particle={sakura:'waltz-petal',firefly:'firefly',maple:'maple-leaf',stardust:'stardust',osmanthus:'osmanthus',feather:'feather'}[effect]
   const petal=particle && stage?.querySelector('.dshwv-pt-'+particle)
   if(stages.length===1 && stage.getAnimations({subtree:true}).length>2 &&
      (particle ? petal && petal.offsetWidth>0 && petal.getAnimations().length : stage.querySelector('[class*="dshwv-pt-'+effect+'-"]')) && getComputedStyle(stage).pointerEvents==='none')effects.push(effect)
   const anim=img.getAnimations().find(a=>typeof a.onfinish==='function')
   if(anim){
     anim.finish()
     const rect=()=>{const r=img.getBoundingClientRect();return [r.x,r.y,r.width,r.height,getComputedStyle(img).transform==='matrix(-1, 0, 0, 1, 0, 0)']}
     const pose=rect()
     roleEntryCancel()
     if(pose[2]>0 && pose[3]>0 && JSON.stringify(pose)===JSON.stringify(rect()))landings.push(effect)
   }
 }
 await wait(850)
 const cleaned=!roleEntryCancel && !body.querySelector('.dshwv-entry') && getComputedStyle(img).opacity==='1'
 select('red','none',false)
 return {restored,effects,cleaned,disabled:!roleEntryCancel,sounds,landings,firstMs:bubbleDefaultQueue()[0].durationMs}
}
window.testFitNote=function(){
  const preview=document.createElement('div')
  preview.className='dshwv-bubprev'
  document.body.appendChild(preview)
  const m={type:'balance',size:50,tpl:'{balance_ds}'}
  state.balance=shown=123456.78
  const check=mods=>{
    bubblePreviewInto(preview,mods)
    return preview.querySelector('.dshwv-fit-note').textContent
  }
  const results=[check([m]),m.size,check([{type:'text',text:'短句',size:3}]),
    check(Array.from({length:5},()=>({type:'text',text:'多行文字',size:24})))]
  preview.remove()
  return results
}
window.testReminderHelp=function(){
 const originalCopy=dshwvCopyText
 const modes=['cost','alert','budget','question','approval','periodAdvance','periodOpen','periodSwitch','local']
 const result=[]
 const box=document.createElement('div')
 box.style.setProperty('--dshw-u','1px')
 document.body.appendChild(box)
 bubbleRowsTo(box,[{type:'token',scope:'last',tpl:'{turn_amount}'},{type:'balance'},{type:'text',text:'示例'}])
 const heights=Array.from(box.querySelectorAll('.dshwv-trow'),el=>{
   const s=getComputedStyle(el)
   return +(parseFloat(s.lineHeight)/parseFloat(s.fontSize)).toFixed(2)
 })
 box.remove()
 try {
   for (const mode of modes) {
     usageAlertBudgetEditor(mode==='local'?'cost':mode,null,mode==='local'?{}:null)
     const mask=window.__dshwRemindMask
     const title=mask?.querySelector('.dshwv-editor-title')
     const btn=title?.querySelector('.dshwv-askq')
     if(!btn)return {mode,error:'missing help'}
     const check=mask.querySelector('.dshwv-autoclose .dshwv-check')
     const aligned=check && Math.abs(check.getBoundingClientRect().left-title.getBoundingClientRect().left)<.1
     const compact=aligned&&!mask.querySelector('.dshwv-phrow,.dshwv-bubintro')&&!title.textContent.includes('可拖动')
     btn.dispatchEvent(new MouseEvent('mouseenter'))
     const quiet=btn.getAttribute('aria-expanded')==='false'
     btn.click()
     const tip=dshwvHintEl
     const token=tip.querySelector('.dshwv-phtok')
     const rect=token.getBoundingClientRect()
     const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)
     const visible=btn.getAttribute('aria-expanded')==='true'&&tip.textContent.includes('额外可用占位符')&&tip.querySelector('.dshwv-bubintro')&&token===hit
     let copied=''
     dshwvCopyText=text=>{copied=text}
     tip.querySelector('.dshwv-phcopy').click()
     const ok=copied===token.textContent && (mode!=='local'||tip.textContent.includes('节省金额'))
     btn.click()
     const closed=tip.style.display==='none'&&btn.getAttribute('aria-expanded')==='false'
     btn.click()
     mask.querySelector('.dshwv-bubbtn-no').click()
     result.push([mode,compact,quiet,!!visible,ok,closed,tip.style.display==='none'])
   }
 } finally {dshwvCopyText=originalCopy}
 return {result,heights}
}
window.menuAnchors=function(){
 const prev=currentRole, originalFlip=root.classList.contains('dshwv-left')
 const samples=[]
 for(const enabled of [true,false]) {
   currentRole=roleNormRecord({collisionBox:{enabled,left:7,right:27,top:0,bottom:0}})
   applyPetLayout()
   for(const flip of [false,true]) {
     root.classList.toggle('dshwv-left',flip)
     for(const base of [132,347]) {
       root.style.setProperty('--dshw-base',base+'px')
       const r=root.getBoundingClientRect(), b=menuBtn.getBoundingClientRect()
       const inset=r.width*(enabled ? .27 : 0)
       const gap=flip ? b.left-r.left-inset : r.right-inset-b.right
       samples.push([enabled,flip,base,gap])
     }
   }
 }
 root.style.removeProperty('--dshw-base')
 root.classList.toggle('dshwv-left',originalFlip)
 currentRole=prev
 applyPetLayout()
 return samples
}
window.roleScales=function(){
 const samples=[]
 for(const flip of [false,true]){
   root.classList.toggle('dshwv-left',flip)
   samples.push([100,50,125,150].map(bubbleScale=>{
     currentRole=roleNormRecord({bubbleScale})
     applyPetLayout()
     const b=bubbleBox.getBoundingClientRect()
     return [bubbleScale,b.left+b.width/2,b.top+b.height/2,b.width,textBox.getBoundingClientRect().width,root.getBoundingClientRect().width]
   }))
 }
 return samples
}
window.runSample=function(s,num,dual,flip,kind){
 state.scale=s;root.style.setProperty('--dshw-scale',String(s));express();dshwSetTextScale(dshwCanvasWidth(root.getBoundingClientRect().width));
 state.balance=shown=num;state.currency='CNY';state.todayUsage=12;state.todayUsageCurrency='CNY';state.wallets=dual?[{currency:'USD',total:22}]:[];
 state.flip=flip;root.classList.toggle('dshwv-left',flip)
 var mods=bubbleDefaultFirstModules();
 if(kind==='budget')mods=usageAlertModsResolved(budgetLines(usageRemindDefaultLines(false),{day:'2026',at:Date.now(),actual:12,limit:10,currency:'CNY'}),null,10,null,null,{currency:'CNY'})
 if(kind==='multi')mods=[{type:'text',text:'这是一个自定义的提醒',size:10},{type:'text',text:'今天预算已经超过限额啦',size:10},{type:'text',text:'请注意余额',size:9},{type:'text',text:'测试最后一行',size:8}]
 sceneOpen('custom',function(){bubbleRenderModules(mods)},0)
 return [textBox,bubbleBox.querySelector('.dshwv-bshape')]
}
`
const page = `<!DOCTYPE html><meta charset="utf-8"><body><div id="host"></div><pre id="out"></pre>
<script>
const output=document.getElementById('out')
window.onerror=(msg,url,l)=>{output.textContent+=msg+'@'+l}
window.fetch=async url=>Response.json({ok:true,roles:[],models:[],settings:{},items:[],frames:[],lib:{},scale:1,bubbleOn:true,totalBalance:33,currency:'CNY',todayUsage:12})
</script>
<script src="./probe.js"></script>
<script>
__dshWhaleKernel.mount(document.getElementById('host'),{force:true})
setTimeout(async()=>{
const style=document.createElement('style')
style.textContent='*{transition:none!important;animation:none!important}'
document.head.appendChild(style)
const results=[]
for(const sc of [0.6,0.8,1,1.5,2.5])for(const flip of [false,true])for(const [num,dual,kind] of [[33,false,'normal'],[123456.78,false,'long'],[33,true,'dual'],[1234567.89,true,'both'],[33,false,'budget'],[33,false,'multi']]){
 const [t,b]=runSample(sc,num,dual,flip,kind)
 await new Promise(r=>setTimeout(r,260))
 const bb=b.getBoundingClientRect(),m=b.getScreenCTM().inverse()
 const dim=x=>+(x.toFixed(2))
 const rows=[]
 const nodes=document.createTreeWalker(t,NodeFilter.SHOW_TEXT)
 for(let e=nodes.nextNode();e;e=nodes.nextNode()){
 const range=document.createRange();range.selectNodeContents(e)
 for(const r of range.getClientRects()){
 if(r.width<.01)continue;
 let miss=0;for(const x of [r.left,r.right])for(const y of [r.top,r.bottom]){const p=new DOMPoint(x,y).matrixTransform(m);if(!b.isPointInFill(p)||b.isPointInStroke(p))miss++}
 rows.push([e.textContent.slice(0,23),miss,...[r.left-bb.left,r.top-bb.top,r.width,r.height].map(dim)])
 }}
 results.push({sc,flip,kind,bb:[dim(bb.width),dim(bb.height)],rows})
}
parent.postMessage({anchors:menuAnchors(),notes:testFitNote(),scales:roleScales(),modules:testNewModules(),results,entry:await testRoleEntry(),help:testReminderHelp(),w:innerWidth,h:innerHeight,dpr:devicePixelRatio},'*')
},200)
</script></body>`

const name = '#159 #245 #312 经典气泡 5 档大小、两个朝向，单钱包、长金额、双钱包、预算和多行文字'
if (!browser) skip(name, '未找到 Chromium，可用 CHROME_PATH 指定路径')
else test(name,()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'whale-layout-'))
  try {
    const kernel=fs.readFileSync(path.join(ASSETS,'whale-widget.js'),'utf8')
    fs.writeFileSync(path.join(dir,'probe.js'),kernel.replace('dshwWidgetApi = {',hook+'dshwWidgetApi = {'))
    const file=path.join(dir,'index.html')
    fs.writeFileSync(path.join(dir,'probe.html'),page)
    fs.writeFileSync(file,`<!DOCTYPE html><meta charset="utf-8"><pre id="out"></pre>
      <script>onmessage=e=>document.getElementById('out').textContent=JSON.stringify(e.data)</script>
      <iframe width="859" height="608" src="./probe.html"></iframe>`)
    for (const dpr of [1,2.75]) {
      const dom=execFileSync(browser,[
        '--force-device-scale-factor='+dpr,
        '--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-gpu',
        '--user-data-dir='+path.join(dir,'profile'),'--window-size=1024,800','--virtual-time-budget=22000',
        '--dump-dom',pathToFileURL(file).href
      ],{encoding:'utf8',timeout:35000,maxBuffer:8*1024*1024,windowsHide:true,stdio:['ignore','pipe','pipe']})
      const {anchors,notes,scales,modules,results,entry,help,w,h,dpr:actualDpr}=JSON.parse(dom.match(/<pre id="out">([^<]+)<\/pre>/)[1])
      assert.deepEqual([w,h,actualDpr],[859,608,dpr])
      assert.deepEqual(help.heights,[1,1,1.2],JSON.stringify(help))
      assert.equal(help.result.length,9)
      for (const row of help.result) assert.ok(row.slice(1).every(Boolean),JSON.stringify(row))
      assert.equal(anchors.length,8)
      for (const sample of anchors) assert.ok(Math.abs(sample[3]-4)<.1,'菜单按钮到翻转后对应碰撞边缘的距离 '+JSON.stringify(sample))
      assert.deepEqual(entry,{firstMs:5000,restored:false,landings:entry.effects,effects:['ripple','snow','jelly','glitch','sakura','firefly','maple','stardust','osmanthus','feather'],cleaned:true,disabled:true,sounds:['audio-fragment?id=entry_snow']})
      assert.deepEqual(notes,['金额过宽，已自动缩小显示',50,'','内容超出气泡，已自动缩小显示'])
      for(const samples of scales){
        const [,cx,cy,w0,t0,role0]=samples[0]
        assert.ok(w0>0 && t0>0)
        for(const [pct,x,y,width,text,role] of samples){
          assert.ok(Math.abs(x-cx)<0.1 && Math.abs(y-cy)<0.1)
          assert.equal(role,role0)
          assert.ok(Math.abs(width/w0-pct/100)<0.001 && Math.abs(text/t0-pct/100)<0.001)
        }
      }
      assert.ok(!modules.error,modules.error)
      assert.deepEqual(modules.order,['三','1.77亿','¥11.2'])
      assert.deepEqual(modules.single,[true,true])
      assert.deepEqual(modules.moved,[51])
      assert.deepEqual(modules.restored,[50])
      assert.ok(modules.width>modules.total/2 && modules.width<modules.total)
      assert.deepEqual([modules.active,modules.rgb,modules.before,modules.after,modules.pct],['69',true,9,6,'80%'])
      assert.equal(modules.compact,'9999 1万 5.7万 1.23亿 9876.5万 222331209 ¥12.34')
      assert.deepEqual(modules.scopes,[
        ['用量 {turn_tokens} / {turn_input}',true,'用量 123 / 20'],
        ['用量 {today_tokens} / {today_input}',true,'用量 1111 / 500'],
        ['用量 {all_tokens} / {all_input}',true,'用量 8888 / 4567'],
        ['用量 {turn_tokens} / {turn_input}',true,'用量 123 / 20']
      ])
      assert.equal(modules.today,'今日 1111')
      assert.equal(modules.token,'本轮 123 tokens · 输入 20 · 缓存读 25 · 缓存写 3 · 输出 75 · ¥0.30')
      assert.equal(modules.len,82)
      assert.deepEqual(modules.images,['bimg_money1','bimg_petpet','bimg_rice','bimg_sdqsz'])
      assert.equal(results.length,60)
      const frames = new Map()
      for(const sample of results){
        const {kind,rows,bb}=sample
        assert.ok(bb[0]>0 && bb[1]>0 && rows.length>0)
        const key = sample.sc + '/' + sample.flip
        const first = frames.get(key)
        if (!first) frames.set(key,bb)
        else assert.ok(bb.every((n,i)=>Math.abs(n-first[i])<1),'同尺寸切换内容时外框发生变化 '+JSON.stringify(sample))
        assert.ok(rows.every(r=>r[1]===0),JSON.stringify(sample))
        if (!['budget','multi'].includes(kind)) {
          const amounts=rows.filter(r=>r[0].startsWith('¥'))
          assert.equal(amounts.length,1,JSON.stringify(sample))
          assert.equal(amounts[0][0].includes('$'),['dual','both'].includes(kind))
        }
      }
    }
  } finally {
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
})
await run({name:'bubble-layout'})
