// Shared controls for MOD settings and the desktop overlay.
(function (win) {
  'use strict'
  function controls(host,settings,commit,desktop) {
    function add(parent,tag,text,cls) {
      var node=document.createElement(tag)
      if (cls) node.className=cls
      if (text) node.textContent=text
      parent.appendChild(node)
      return node
    }
    var box=add(host,'div','','dshwv-rhythm')
    box.style.cssText='color:#203170;font-size:12px;line-height:1.5'
    var row=add(box,'label','','dshwv-menu-row')
    add(row,'span','随背景音乐律动')
    var check=add(row,'input','','dshwv-check')
    check.type='checkbox'
    var detail=add(box,'div')
    var status=add(detail,'div',desktop?'等待桌面音频':'仅在桌面模式生效')
    status.style.cssText='font-size:11px;color:#556794;white-space:normal;overflow-wrap:anywhere'
    var handsRow=add(detail,'label','','dshwv-menu-row')
    add(handsRow,'span','律动时打字只动手手')
    var handsOnly=add(handsRow,'input','','dshwv-check')
    handsOnly.type='checkbox'
    handsRow.title='识别到节拍后，本体只随音乐律动。没有节拍时沿用手手打字的轻按设置。'
    var leadRow=add(detail,'div','','dshwv-menu-row')
    leadRow.style.justifyContent='space-between'
    add(leadRow,'span','额外提前量')
    var value=add(leadRow,'span')
    var lead=add(detail,'input','','dshwv-range')
    lead.style.cssText='display:block;width:100%;margin:0 0 6px'
    lead.type='range'; lead.min='-100'; lead.max='150'; lead.step='5'
    lead.setAttribute('aria-label','额外提前量')
    lead.title='调整按压最低点，正值提前，负值延后'
    if (!desktop) {
      add(box,'p','默认在拍点压到最低，随后回弹。可再提前 150 毫秒或延后 100 毫秒。')
      add(box,'p','需要桌面模式。开启后仅在桌面分析系统播放的声音，不使用麦克风，不保存或上传音频。关闭桌面模式会同时禁用律动。')
    }
    function display() {
      var ms=Number(lead.value)
      value.textContent=ms?(ms>0?'提前 ':'延后 ')+Math.abs(ms)+' ms':'对齐节拍'
      detail.hidden=!check.checked
      if (desktop) win.__DSH_WHALE_AUDIO_BEAT_LEAD=ms
    }
    function sync(cfg) {
      check.checked=cfg.audioBeat!==false
      handsOnly.checked=cfg.typingHandsOnly===true
      lead.value=String(cfg.audioBeatLead || 0)
      display()
    }
    lead.oninput=display
    function change(key) {
      display()
      commit(key,{audioBeat:check.checked,typingHandsOnly:handsOnly.checked,audioBeatLead:Number(lead.value)})
    }
    lead.onchange=function(){change('audioBeatLead')}
    check.onchange=function(){change('audioBeat')}
    handsOnly.onchange=function(){change('typingHandsOnly')}
    sync(settings)
    return {sync:sync,status:function(text,error){
      status.textContent=text
      status.style.color=error?'#b32335':'#556794'
    }}
  }
  if (win.whalePet) {
    win.createRhythmControls=controls
    return
  }
  win.__DSHWhaleMods.define('audio-beat',{
    // The desktop helper owns audio access. DSH only manages preferences.
    setup:function(ctx){
      return ctx.onWindow('dshw:rhythm-return',function(e){
        var cfg=e.detail
        if (!cfg) return
        ;['audioBeat','audioBeatLead','typingHandsOnly'].forEach(function(key){
          if (cfg[key]!==undefined && ctx.settings.get(key)!==cfg[key]) ctx.settings.set(key,cfg[key])
        })
      })
    },
    renderSettings:function(host,ctx){
      var ui=controls(host,ctx.settings.get(),function(key,cfg){
        ctx.settings.set(key,cfg[key]).then(function(result){
          if (result && !result.ok) ui.sync(ctx.settings.get())
        })
      },false)
      return ctx.settings.subscribe(ui.sync)
    }
  })
})(window)
