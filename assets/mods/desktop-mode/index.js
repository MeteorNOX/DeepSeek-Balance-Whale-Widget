(function (win) {
  'use strict'
  var active=null, panel=null
  function kernel(action,value) {
    var k=win.__dshWhaleKernel
    return k && k.desktopControl && k.desktopControl(action,value)
  }
  function call(ctx,action,data) {
    return ctx.host.request('/dsh-whale/desktop.json',{method:'POST',body:Object.assign({action:action},data)})
  }
  function message(text) {
    if (panel) panel.status.textContent=text
    else kernel('toast',text)
  }
  function corner(e,w,h) {
    // Test the pointer, not a clamped (or custom) collision rectangle.
    if (e.clientY < h-14) return ''
    return e.clientX <= 14 ? 'left' : e.clientX >= w-14 ? 'right' : ''
  }
  function bubbleStyle(widget) {
    var node=widget.querySelector('.dshwv-text')
    if (!node) return null
    var css=win.getComputedStyle(node)
    return {lang:node.closest('[lang]')?.lang || win.navigator.language,
      fontFamily:css.fontFamily,fontWeight:css.fontWeight,fontSize:css.fontSize,
      letterSpacing:css.letterSpacing,fontFeatureSettings:css.fontFeatureSettings,
      fontVariantNumeric:css.fontVariantNumeric,wordSpacing:css.wordSpacing}
  }
  function setup(ctx) {
    var away=false, busy=false, failures=0, stopped=false, timer=0, hold=0, zone='', polling=false
    var initial=true,hiddenRoot=null,transfer=null,pointerId=null,fade=null
    var style=document.createElement('style')
    style.textContent='html[data-whale-away] .dshwv-root,html[data-whale-away] .dshw-typing-hands{visibility:hidden!important;pointer-events:none!important}'
    document.head.appendChild(style)
    var hint=document.createElement('div')
    hint.style.cssText='position:fixed;z-index:2147483646;pointer-events:none;background:#202941ef;color:white;border-radius:10px;font:13px/20px system-ui;padding:8px 14px;overflow:hidden;transform:translate(-50%,-100%)'
    hint.textContent='保持 0.5 秒进入桌面'
    var bar=document.createElement('div')
    bar.style.cssText='position:absolute;bottom:0;left:0;width:100%;height:3px;background:#94bcff;transform-origin:left'
    hint.appendChild(bar)
    hint.hidden=true
    document.body.appendChild(hint)
    function hide() {
      var root=ctx.widget.getRoot()
      if (away && root===hiddenRoot) return
      hiddenRoot=root
      win.dispatchEvent(new CustomEvent('dshw:hand-reset'))
      away=true
      document.documentElement.setAttribute('data-whale-away','')
      if (root) kernel('away')
      if (fade) {
        ctx.clearTimeout(fade.timer)
        fade.animation.cancel()
        fade=null
      }
    }
    function show(s) {
      // 启动失败或卸载时先清理冻结的拖动及动画，再恢复页内原位。
      if (fade) hide()
      if (away) {
        document.documentElement.removeAttribute('data-whale-away')
        win.dispatchEvent(new CustomEvent('dshw:hand-reset'))
        var result=s && s.returned
        kernel('back',result)
        if (result && result.rhythm && !stopped) win.dispatchEvent(new CustomEvent('dshw:rhythm-return',{detail:result.rhythm}))
        // Keep the page runtime's cached overrides in sync with desktop edits.
        if (result && result.bounce && !stopped) {
          ;['qMode','qLevel','swayPct','flipMode'].forEach(function(key){
            if (ctx.settings.get(key)!==result.bounce[key]) ctx.settings.set(key,result.bounce[key])
          })
        }
        hiddenRoot=null
        away=false
      }
    }
    function sync(s) {
      if (stopped) return
      failures=0
      if (initial) {
        initial=false
        if (s.resume && !s.running && s.available && !busy) {
          start('right',false,true)
          return
        }
      }
      busy=s.running
      if (s.ready && !fade) hide()
      if (!s.running) show(s)
      if (panel) panel.draw(s)
      if (timer) ctx.clearTimeout(timer)
      if (s.running) timer=ctx.setTimeout(poll,s.ready?350:140)
      else if (s.error) message(s.error)
    }
    function poll() {
      if (stopped || polling) return
      polling=true
      call(ctx,'status',{anchor:kernel('anchor')}).then(sync,function () {
        if (stopped) return
        if (busy && ++failures<6) {timer=ctx.setTimeout(poll,500);return}
        show();busy=false;message('桌面服务未连接，请重启 DSH 后重试')
      }).finally(function () {polling=false})
    }
    function start(side,handoff,resume) {
      if (busy || stopped) return
      var widget=ctx.widget.getRoot()
      if (!widget && !resume) return message('请先打开一个 DSH 对话')
      busy=true
      var role='default'
      try { role=localStorage.getItem('dshw-role') || role } catch {}
      var settings=ctx.settings.get()
      var data={side:side,role:role,anchor:kernel('anchor'),typing:!!settings.systemHands,
        rhythm:!!(win.__DSHWhaleMods?.get?.('audio-beat')?.active || (resume && win.__DSHWhaleMods?.isEnabled?.('audio-beat'))),
        bounce:{qMode:settings.qMode,qLevel:settings.qLevel,swayPct:settings.swayPct,flipMode:settings.flipMode},
        handoff:!!handoff,resume:!!resume,bubbleStyle:widget ? bubbleStyle(widget) : null,reminders:kernel('reminders')}
      if (resume) hide()
      if (handoff) {
        reset()
        data.dropId=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)
        transfer={id:data.dropId,pointerId:pointerId}
        // 先冻结拖出位置再转移捕获，渐隐只改变透明度，桌面启动与动画并行。
        if (kernel('freezeDrag',pointerId) && widget.animate) {
          try {
            var animation=widget.animate([{opacity:win.getComputedStyle(widget).opacity},{opacity:0}],
              {duration:180,fill:'forwards'})
            fade={animation:animation,timer:ctx.setTimeout(hide,180)}
          } catch { hide() }
        } else hide()
        // 页面继续捕获指针，桌宠启动前松手也能传递真实的屏幕坐标。
        try { document.documentElement.setPointerCapture(pointerId) } catch {}
      }
      var started=call(ctx,'start',data)
      if (handoff) transfer.started=started
      started.then(sync,function(e){
        transfer=null;busy=false;show();message(e.message || '启动失败，请检查桌面组件')
      })
    }
    function released(e) {
      reset()
      var current=transfer
      if (!current || !e || (current.pointerId!=null && e.pointerId!==current.pointerId)) return
      transfer=null
      if (!Number.isFinite(e.screenX) || !Number.isFinite(e.screenY)) return
      var drop={dropId:current.id,x:e.screenX,y:e.screenY}
      current.started.then(function(){
        if (!stopped) return call(ctx,'drop',drop)
      }).catch(function(){ /* native mouse-up detection remains available */ })
    }
    function reset() {
      zone=''
      hint.hidden=true
      if (hold) ctx.clearTimeout(hold)
      hold=0
    }
    function move(e) {
      var root=ctx.widget.getRoot()
      if (!root || busy || !kernel('dragging')) return reset()
      var side=corner(e,win.innerWidth,win.innerHeight)
      if (zone===side) return
      reset()
      zone=side
      if (!side) return
      var point=kernel('hint')
      hint.style.left=(point?point.x:win.innerWidth/2)+'px'
      hint.style.top=(point?point.y:win.innerHeight-48)+'px'
      hint.hidden=false
      bar.animate([{transform:'scaleX(0)'},{transform:'scaleX(1)'}],500)
      hold=ctx.setTimeout(function () {
        if (kernel('dragging') && zone===side) start(side,true)
        else reset()
      },500)
    }
    active={start:start}
    // Serialize the short loopback requests so key-up cannot overtake key-down.
    var pending=Promise.resolve()
    ctx.onWindow('dshw:hand-tap',function(e){
      if (!away || (ctx.settings.get('systemHands') && win.navigator.platform.indexOf('Win')===0)) return
      var a=e.detail
      if (!a) return
      var motion={side:a.side,down:a.down,x:a.x,same:a.same,reset:a.reset}
      pending=pending.then(function(){
        if (!stopped && away) return call(ctx,'tap',motion)
      }).catch(function(){if (!stopped && away) return call(ctx,'tap',{reset:true}).catch(function(){})})
    })
    ctx.onWindow('dshw:body-pointerdown',function(e){
      transfer=null
      pointerId=e.detail.pointerId
      var root=ctx.widget.getRoot()
      try { root.setPointerCapture(e.detail.pointerId) } catch {}
    })
    ctx.onWindow('pointermove',move,false)
    ctx.onWindow('pointerup',released,true)
    ctx.onWindow('pointercancel',reset,true)
    ctx.onWindow('blur',reset)
    poll()
    ctx.onDispose(function () {
      stopped=true;active=null;reset();show();style.remove();hint.remove()
      var disabled=win.__DSHWhaleMods?.isEnabled?.('desktop-mode')===false
      if (busy || disabled) call(ctx,'stop',{disabled:disabled}).catch(function(){})
    })
  }
  function renderSettings(box,ctx) {
    function add(tag,text) {
      var el=document.createElement(tag)
      el.textContent=text;box.appendChild(el);return el
    }
    box.style.lineHeight='1.65'
    add('p','启用后，按住挂件，将鼠标拖到 DSH 左下角或右下角停留 0.5 秒，进入桌面后松手放置。拖到输入框上沿中心停留 0.5 秒返回，也可以右键托盘图标返回。下次启动 DSH 时将自动恢复上次的模式和位置。')
    var status=add('p','检查桌面组件…')
    var button=add('button','检查中')
    button.disabled=true
    var bounceBox=add('div','')
    bounceBox.style.marginTop='14px'
    var syncBounce=kernel('bouncePanel',{host:bounceBox,settings:ctx.settings.get(),commit:function(key,value){
      ctx.settings.set(key,value).then(function(r){
        if (r && r.ok===false) {syncBounce(ctx.settings.get());status.textContent='Q弹设置保存失败'}
      })
    }})
    var unsubscribe=syncBounce && ctx.settings.subscribe(syncBounce)
    var label=add('label',' 响应系统键盘（Windows）')
    label.style.cssText='display:block;margin-top:16px'
    var check=document.createElement('input')
    check.type='checkbox';check.checked=!!ctx.settings.get().systemHands
    label.prepend(check)
    check.disabled=win.navigator.platform.indexOf('Win')!==0
    add('p','仅在手手打字 MOD 已启用时生效。默认关闭。开启后在本机按键盘分区驱动手手，不记录输入内容。关闭时仅同步 DSH 内的打字动作。')
    check.onchange=function(){ctx.settings.set('systemHands',check.checked).then(function(r){if(r && r.ok===false) check.checked=!check.checked})}
    var dead=false, timer
    function draw(s) {
      if(dead) return
      var preparing=['ready','failed','cancelled','idle'].indexOf(s.state)<0
      status.textContent=s.error || s.installError || (s.ready?'已进入桌面':s.running?'正在打开桌面窗口…':s.available?'Electron 已就绪':preparing?'正在准备组件 '+Math.round(s.percent||0)+'%':'首次使用需要安装 Electron。将校验下载文件。')
      button.disabled=!!s.running || (s.available && !active)
      button.textContent=s.available?(active?'进入桌面':'请先启用 MOD'):preparing?'取消安装':'安装桌面组件'
      button.onclick=function(){
        if(s.available && active) active.start('right')
        else update(preparing?'cancel':'prepare')
      }
      if (preparing) timer=ctx.setTimeout(function(){update('status')},500)
    }
    function update(action) {
      if(timer) ctx.clearTimeout(timer)
      call(ctx,action).then(draw,function(e){status.textContent='桌面服务不可用，请重启 DSH。'+e.message})
    }
    panel={draw:draw,status:status}
    update('status')
    return function(){dead=true;if(unsubscribe)unsubscribe();if(timer)ctx.clearTimeout(timer);if(panel && panel.status===status) panel=null}
  }
  win.__DSHWhaleMods.define('desktop-mode',{setup:setup,renderSettings:renderSettings})
})(window)
