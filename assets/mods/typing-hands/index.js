/*! Typing geometry adapted from dsh-whale-bongo v0.3.5, MIT, Copyright (c) 2026 MeteorNOX. See LICENSE.txt. */
(function (root) {
  'use strict';
  if (!root || !root.__DSHWhaleMods) return;
  var positions = {"Escape":0.025,"F1":0.09,"F2":0.15,"F3":0.21,"F4":0.27,"F5":0.34,"F6":0.4,"F7":0.46,"F8":0.52,"F9":0.59,"F10":0.65,"F11":0.71,"F12":0.77,"PrintScreen":0.84,"ScrollLock":0.89,"Pause":0.94,"Backquote":0.02,"Digit1":0.08,"Digit2":0.14,"Digit3":0.2,"Digit4":0.26,"Digit5":0.32,"Digit6":0.38,"Digit7":0.44,"Digit8":0.5,"Digit9":0.56,"Digit0":0.62,"Minus":0.68,"Equal":0.74,"Backspace":0.81,"Tab":0.02,"KeyQ":0.08,"KeyW":0.14,"KeyE":0.2,"KeyR":0.26,"KeyT":0.32,"KeyY":0.38,"KeyU":0.44,"KeyI":0.5,"KeyO":0.56,"KeyP":0.62,"BracketLeft":0.68,"BracketRight":0.74,"Backslash":0.81,"CapsLock":0.03,"KeyA":0.1,"KeyS":0.16,"KeyD":0.22,"KeyF":0.28,"KeyG":0.34,"KeyH":0.4,"KeyJ":0.46,"KeyK":0.52,"KeyL":0.58,"Semicolon":0.64,"Quote":0.7,"Enter":0.81,"ShiftLeft":0.04,"KeyZ":0.12,"KeyX":0.18,"KeyC":0.24,"KeyV":0.3,"KeyB":0.36,"KeyN":0.42,"KeyM":0.48,"Comma":0.54,"Period":0.6,"Slash":0.66,"ShiftRight":0.82,"ControlLeft":0.04,"MetaLeft":0.1,"AltLeft":0.16,"Space":0.38,"AltRight":0.6,"MetaRight":0.66,"ContextMenu":0.72,"ControlRight":0.8,"Insert":0.84,"Home":0.89,"PageUp":0.94,"Delete":0.84,"End":0.89,"PageDown":0.94,"ArrowUp":0.89,"ArrowLeft":0.84,"ArrowDown":0.89,"ArrowRight":0.94,"NumLock":0.84,"NumpadDivide":0.89,"NumpadMultiply":0.94,"NumpadSubtract":0.94,"Numpad7":0.84,"Numpad8":0.89,"Numpad9":0.94,"NumpadAdd":0.995,"Numpad4":0.84,"Numpad5":0.89,"Numpad6":0.94,"Numpad1":0.84,"Numpad2":0.89,"Numpad3":0.94,"Numpad0":0.89,"NumpadDecimal":0.94,"NumpadEnter":0.995,"NumpadEqual":0.94,"NumpadComma":0.94,"NumpadParenLeft":0.97,"NumpadParenRight":0.97,"NumpadMemoryAdd":0.97,"NumpadMemoryClear":0.97,"NumpadMemoryRecall":0.97,"NumpadMemoryStore":0.97,"NumpadMemorySubtract":0.97,"IntlBackslash":0.06,"IntlRo":0.72,"IntlYen":0.74,"KanaMode":0.02,"Lang1":0.02,"Lang2":0.08,"Convert":0.6,"NonConvert":0.56,"HangulMode":0.02,"HanjaMode":0.08,"AudioVolumeMute":0.9,"AudioVolumeDown":0.92,"AudioVolumeUp":0.94,"MediaTrackNext":0.86,"MediaTrackPrevious":0.84,"MediaStop":0.88,"MediaPlayPause":0.9,"BrowserBack":0.84,"BrowserForward":0.86,"BrowserRefresh":0.88,"BrowserStop":0.9,"BrowserSearch":0.92,"BrowserFavorites":0.94,"BrowserHome":0.96,"LaunchMail":0.9,"LaunchApp1":0.92,"LaunchApp2":0.94,"Power":0.96,"Sleep":0.97,"WakeUp":0.98,"Cut":0.48,"Copy":0.5,"Paste":0.52,"Undo":0.46,"Again":0.54};
  var defaults = {
    "handWidthPct": 15,
    "handAspectPct": 80,
    "handSpreadPct": 35,
    "handAxisPct": 43.76,
    "handCenterYPct": 95,
    "handOutlinePct": 100,
    "skinColor": "#FFEDE6",
    "inkColor": "#4C2326",
    "typingAngleMode": "position-split",
    "handTypingAngleDeg": 60,
    "filterShortcutKeys": false,
    "showTrails": true,
    "pressDistancePct": 75,
    "typingBodyPress": true,
    "typingSound": false,
    "typingSoundSel": "builtin:hit",
    "typingVolumePct": 5
  };
  var ranges = {handWidthPct:[8,25],handAspectPct:[1,100],handSpreadPct:[0,100],
    handAxisPct:[0,100],handCenterYPct:[-5,120],pressDistancePct:[0,250],typingVolumePct:[0,200],handOutlinePct:[0,250],handTypingAngleDeg:[0,60]};
  var modifiers = {Shift:true,Control:true,Alt:true,Meta:true,CapsLock:true,AltGraph:true,ContextMenu:true};
  function config(raw) {
    var out = {}, key, n, range, v;
    raw = raw || {};
    for (key in defaults) {
      v = raw[key];
      if (ranges[key]) {
        range = ranges[key];
        n = typeof v === 'number' ? v : NaN;
        out[key] = Math.round((isFinite(n) ? Math.max(range[0],Math.min(range[1],n)) : defaults[key])*100)/100;
      } else if (key === 'skinColor' || key === 'inkColor') {
        out[key] = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : defaults[key];
      } else if (key === 'typingAngleMode') {
        out[key] = ['off','random','position','position-split'].indexOf(v) >= 0 ? v : defaults[key];
      } else if (key === 'typingSoundSel') {
        out[key] = typeof v === 'string' && /^(builtin|preset|frag|grp):[a-zA-Z0-9_:-]+$/.test(v) ? v : defaults[key];
      } else out[key] = typeof v === 'boolean' ? v : defaults[key];
    }

    return out;
  }
  function sideFor(x,mode,last,same,onDesktop) {
    if (mode === 'position-split') {
      if (typeof x === 'number' && x < .30) return 0;
      if (typeof x === 'number' && x > .45) return 1;
      if (onDesktop) same=false; // Bongo alternates in the shared centre.
    }
    return last === null ? 0 : same ? last : 1-last;
  }
  function angleFor(x, side, cfg) {
    if (cfg.typingAngleMode === 'off') return 0;
    if (cfg.typingAngleMode === 'random') return (Math.random() * 2 - 1) * cfg.handTypingAngleDeg;
    if (typeof x !== 'number') return 0;
    var hx = (cfg.handAxisPct + (side ? 1 : -1) * cfg.handSpreadPct / 2) / 100;
    return Math.max(-1, Math.min(1, (x - hx) / 0.5)) * 60;
  }
  var depth = .36;
  var css = [
    '.dshw-typing-hands{position:fixed;inset:0;pointer-events:none!important;z-index:9999;overflow:visible}',
    // Match the image's scaleX transition. Move the axis with signed progress,
    // but use its magnitude for the span so screen-left stays screen-left.
    '@property --dshw-th-turn{syntax:"<number>";inherits:false;initial-value:1}',
    '.dshw-typing-hands{transition:--dshw-th-turn .3s ease;',
    'transform:translateX(calc(var(--dshw-th-turn) * var(--th-offset))) ',
    'scaleX(max(var(--dshw-th-turn),calc(-1 * var(--dshw-th-turn)))) ',
    'translateX(var(--th-recenter))}',
    '.dshwv-noflipanim .dshw-typing-hands{transition:none}',
    '@media(prefers-reduced-motion:reduce){.dshw-typing-hands{transition:none}}',
    '.dshw-typing-hands *{pointer-events:none!important;box-sizing:border-box}',
    '.dshw-th-hand{position:absolute;transform:translate(-50%,-50%)}',
    '.dshw-th-motion,.dshw-th-ball,.dshw-th-trail{position:absolute;inset:0}',
    '.dshw-th-ball,.dshw-th-trail{border-radius:50%;corner-shape:superellipse(1.5);background:var(--th-skin);border:var(--th-border) solid var(--th-ink)}',
    '.dshw-th-trail{opacity:0;filter:blur(2.5px)}',
    '.dshw-th-trail--far{filter:blur(5px)}',
    '@media(prefers-reduced-motion:reduce){.dshw-typing-hands *{transition:none!important;filter:none!important}}'
  ].join('');
  root.__DSHWhaleMods.define('typing-hands', {
    setup: function (ctx) {
      var doc = root.document, cfg = config(ctx.settings.get()), overlay = doc.createElement('div');
      overlay.className = 'dshw-typing-hands';
      overlay.setAttribute('aria-hidden','true');
      var style = doc.createElement('style');
      style.textContent = css;
      overlay.appendChild(style);
      var desktop = !!root.whalePet;
      var bands = [.035,.10,.16,.22,.27,.335,.408,.48,.54,.60,.675,.775,.90];
      var held = bands.map(function(){return [];});
      var hands = [], keys = Object.create(null), last = null, lastCode = null, disposed = false, lastGeometry = '';
      var handSize = 0, mirrored = false, imageSquash = spring(900,24), imageBody = null, frame = null, lastFrame = null;
      var reduced = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
      // Keep the frame handle separate from the runtime's timeout and interval IDs.
      var nativeFrames = typeof root.requestAnimationFrame === 'function' && typeof root.cancelAnimationFrame === 'function';
      function requestFrame(fn) {
        return nativeFrames ? root.requestAnimationFrame(fn) : ctx.setTimeout(function () { fn(Date.now()); },16);
      }
      function cancelFrame(id) {
        if (nativeFrames) root.cancelAnimationFrame(id);
        else ctx.clearTimeout(id);
      }
      function spring(stiffness,damping) {
        return {value:0,velocity:0,target:0,stiffness:stiffness,damping:damping};
      }
      function stepSpring(p,dt) {
        p.velocity += ((p.target-p.value)*p.stiffness-p.velocity*p.damping)*dt;
        p.value += p.velocity*dt;
      }
      for (var i = 0; i < 2; i++) {
        var el = doc.createElement('div'), motion = doc.createElement('div');
        el.className = 'dshw-th-hand';
        el.setAttribute('data-side',i ? 'right' : 'left');
        el.setAttribute('data-down','false');
        motion.className = 'dshw-th-motion';
        var trail = doc.createElement('div'), far = doc.createElement('div'), ball = doc.createElement('div');
        trail.className = 'dshw-th-trail'; far.className = 'dshw-th-trail dshw-th-trail--far'; ball.className = 'dshw-th-ball';
        motion.appendChild(ball); el.appendChild(far); el.appendChild(trail); el.appendChild(motion); overlay.appendChild(el);
        hands.push({el:el,motion:motion,ball:ball,trail:trail,far:far,count:0,timer:null,
          y:spring(1500,31),squash:spring(1050,14),down:false,hit:false,seq:null,tap:0,
          trailY:0,farY:0,alpha:0,farAlpha:0,angle:0,downAt:0});
      }
      var unmount = ctx.ui.mountOverlay(overlay);
      if (!unmount && doc.body) {
        doc.body.appendChild(overlay);
        unmount = function () { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); };
      }
      var bodyPointer = null, bodySquash = spring(1700,34);
      function place() {
        if (disposed) return;
        var widget = ctx.widget.getRoot(), rect;
        if (!widget || !widget.getBoundingClientRect) { overlay.style.display = 'none'; return; }
        try {
          rect = widget.getBoundingClientRect();
          if (!rect || rect.width <= 0 || rect.height <= 0) { overlay.style.display = 'none'; return; }
        } catch (e) { overlay.style.display = 'none'; return; }
        overlay.style.display = '';
        var parent = root.whalePet && widget.querySelector('.dshwv-follow-motion') || widget;
        if (overlay.parentNode !== parent) parent.appendChild(overlay);
        overlay.style.position = 'absolute';
        var width = rect.width * cfg.handWidthPct / 100;
        var height = width * cfg.handAspectPct / 100;
        var cy = rect.height * cfg.handCenterYPct / 100;
        handSize = width; mirrored = !!(widget.classList && widget.classList.contains('dshwv-left'));
        var axis = mirrored ? 100-cfg.handAxisPct : cfg.handAxisPct;
        var geometry = [mirrored,rect.width,cy,width,height,cfg.handAxisPct,cfg.handSpreadPct,cfg.handOutlinePct,cfg.skinColor,cfg.inkColor,cfg.showTrails].join('|');
        if (geometry === lastGeometry) return;
        // Recenter the final layout before scaling. At rest these translations cancel.
        overlay.style.setProperty('--th-offset',(cfg.handAxisPct-50)+'%');
        overlay.style.setProperty('--th-recenter',(50-axis)+'%');
        overlay.style.setProperty('--dshw-th-turn',mirrored ? '-1' : '1');
        lastGeometry = geometry;
        for (var j = 0; j < 2; j++) {
          var s = hands[j].el.style;
          s.left = (rect.width * (axis + (j ? 1 : -1) * cfg.handSpreadPct / 2) / 100) + 'px';
          s.top = cy + 'px'; s.width = width + 'px'; s.height = height + 'px';
          s.setProperty('--th-skin',cfg.skinColor); s.setProperty('--th-ink',cfg.inkColor);
          s.setProperty('--th-border',Math.max(0,Math.min(5.2,Math.max(2.4,width * .12)) * cfg.handOutlinePct / 100) + 'px');
          hands[j].el.setAttribute('data-trails',String(cfg.showTrails));
        }
      }
      var midpoint = depth * .5;
      function now() { return Date.now(); }
      function clamp(n,lo,hi) { return Math.max(lo,Math.min(hi,n)); }
      function setPressed(h,down) {
        h.down = down; h.hit = false;
        h.y.stiffness = down ? 2600 : 1100; h.y.damping = down ? 46 : 26;
        h.y.target = down ? depth : 0;
        h.squash.stiffness = down ? 1700 : 1100; h.squash.damping = down ? 34 : 25;
        h.el.setAttribute('data-down',String(down));
      }
      function cancelRelease(h) {
        if (h.timer !== null) { ctx.clearTimeout(h.timer); h.timer = null; }
      }
      function release(h,delay) {
        cancelRelease(h);
        if (delay > 0) h.timer = ctx.setTimeout(function () {
          h.timer = null; if (!h.count && !h.seq) { setPressed(h,false); wake(); }
        },delay);
        else if (!h.count) setPressed(h,false);
      }
      function press(h) {
        if (!h.down) { h.downAt = now(); setPressed(h,true); }
        h.tap = Math.min(1.25,h.tap+.95);
        h.y.velocity = Math.max(0,h.y.velocity)+2.4;
        h.squash.velocity = Math.max(0,h.squash.velocity)+1.2;
        if (desktop) { draw(h); impact(); }
      }
      function resting(h) {
        return !h.down && h.tap < .04 && Math.abs(h.y.value)<.02 &&
          Math.abs(h.squash.value)<.03 && Math.abs(h.y.velocity)<.5;
      }
      function returnToMid(h) {
        h.seq = 'toA'; h.down = false; h.hit = false;
        h.el.setAttribute('data-down','false');
        h.y.stiffness = 9000; h.y.damping = 115; h.y.target = midpoint;
        h.squash.stiffness = 6500; h.squash.damping = 95;
        h.trailY = Math.max(h.trailY,h.y.value); h.farY = Math.max(h.farY,h.y.value);
        h.alpha = Math.max(h.alpha,.30); h.farAlpha = Math.max(h.farAlpha,.18);
      }
      function finishDown(h) {
        h.seq = 'finish'; h.down = true; h.hit = false; h.el.setAttribute('data-down','true');
        h.y.stiffness = 8500; h.y.damping = 105; h.y.target = depth;
        h.squash.stiffness = 6500; h.squash.damping = 95;
        if (h.y.value < depth*.85) h.y.velocity = Math.max(h.y.velocity,4.5);
      }
      function down(side,x,same) {
        var h = hands[side], first = !h.count;
        cancelRelease(h); h.count++;
        var random=cfg.typingAngleMode==='random';
        if (desktop ? first && !(random && same) : first || random) {
          h.angle = angleFor(x,side,Object.assign({},cfg,{handAxisPct:mirrored ? 100-cfg.handAxisPct : cfg.handAxisPct}));
        }
        if (reduced) { setPressed(h,true); h.y.value = depth; h.squash.value = .26; draw(h); if (desktop) impact(); return; }
        if (!h.seq) {
          if (!resting(h)) {
            var movingDown = h.down && (h.y.velocity > .2 || h.y.value >= depth-.02);
            if (movingDown) finishDown(h);
            else if (h.y.value > midpoint+.004) returnToMid(h);
            else press(h);
          } else press(h);
        }
        wake();
      }
      function up(side) {
        var h = hands[side];
        h.count = Math.max(0,h.count-1);
        if (!h.count && !h.seq) {
          if (reduced) { setPressed(h,false); h.y.value=0; h.squash.value=0; draw(h); }
          else release(h,Math.max(0,80-(now()-h.downAt)));
        }
        if (!reduced) wake();
      }
      function step(h,dt) {
        stepSpring(h.y,dt);
        if (h.seq === 'finish' && h.y.value >= depth*.94) returnToMid(h);
        else if (h.seq === 'toA' && h.y.value <= midpoint+.004) {
          h.seq = null; press(h);
          if (!h.count) release(h,80);
        }
        if (h.down && !h.hit && h.y.value > depth*.78 && h.y.velocity > .9) {
          h.hit = true; h.squash.velocity += 1.55;
        }
        if (!h.down) h.hit = false;
        h.squash.target = h.down ? .26*Math.pow(clamp(h.y.value/depth,0,1),1.18) : 0;
        stepSpring(h.squash,dt);
        h.tap *= Math.exp(-dt*20); if (h.tap < .001) h.tap = 0;
        var speed = Math.max(Math.abs(h.y.velocity),Math.abs(h.squash.velocity)*.45);
        var strength = clamp((speed-.7)/9.5,0,1);
        h.alpha += (strength*.40-h.alpha)*(1-Math.exp(-dt*19));
        h.farAlpha += (strength*.40*.52-h.farAlpha)*(1-Math.exp(-dt*10));
        h.trailY += (h.y.value-h.trailY)*(1-Math.exp(-dt*23));
        h.farY += (h.y.value-h.farY)*(1-Math.exp(-dt*10.5));
        h.y.value = clamp(h.y.value,-.20,.62);
      }
      function draw(h) {
        var squash = clamp(h.squash.value+h.tap*.09+bodySquash.value,-.11,.48);
        if (!desktop) h.motion.style.transformOrigin = bodySquash.value > .001 || bodySquash.target > 0 ? '50% 100%' : '50% 50%';
        var sx = 1+squash*.58, sy = 1-squash*.74;
        var travel = (h.y.value+h.tap*.085)*handSize*cfg.pressDistancePct/100;
        var shift = Math.tan(h.angle*Math.PI/180)*travel;
        // Keep one transform origin throughout the rebound. Only the pointer
        // squash gets bottom anchoring, even when a keystroke overlaps it.
        if (desktop) {
          travel+=bodySquash.value*.74*handSize*cfg.handAspectPct/200;
          travel=travel.toFixed(2); shift=shift.toFixed(2);
          sx=sx.toFixed(4); sy=sy.toFixed(4);
        }
        h.el.style.transform = 'translate(-50%,-50%) translate3d('+shift+'px,0,0)';
        h.motion.style.transform = 'translate3d(0,'+(travel)+'px,0) scale('+sx+','+sy+')';
        h.trail.style.opacity = cfg.showTrails && !reduced ? String(h.alpha) : '0';
        h.far.style.opacity = cfg.showTrails && !reduced ? String(h.farAlpha) : '0';
        h.trail.style.transform = 'translate3d(0,'+(h.trailY*handSize*cfg.pressDistancePct/100)+'px,0) scale('+sx*.985+','+sy*.985+')';
        h.far.style.transform = 'translate3d(0,'+(h.farY*handSize*cfg.pressDistancePct/100)+'px,0) scale('+sx*.96+','+sy*.96+')';
      }
      function tick(time) {
        frame = null; if (disposed) return;
        var dt = lastFrame === null ? 1/60 : Math.min(Math.max((time-lastFrame)/1000,0),1/30);
        lastFrame = time;
        var steps = Math.max(1,Math.ceil(dt*240)), sub = dt/steps;
        for (var b=0;b<steps;b++) {
          stepSpring(bodySquash,sub);
          stepSpring(imageSquash,sub);
        }
        for (var k=0;k<steps;k++) hands.forEach(function (h) { step(h,sub); });
        var moving = Math.abs(bodySquash.value-bodySquash.target)>.001 || Math.abs(bodySquash.velocity)>.03;
        if (imageBody) {
          var sq=clamp(imageSquash.value,-.18,.18);
          var widthSq=sq;
          if (root.__dshWhaleKernel && root.__dshWhaleKernel.desktopControl) {
            widthSq=root.__dshWhaleKernel.desktopControl('settle',{value:sq,velocity:imageSquash.velocity,horizontal:true});
            sq=root.__dshWhaleKernel.desktopControl('settle',{value:sq,velocity:imageSquash.velocity});
          }
          if (Math.abs(imageSquash.value)>.0001 || Math.abs(imageSquash.velocity)>.005) {
            imageBody.style.scale=(1+widthSq*.8).toFixed(4)+' '+(1-sq*1.1).toFixed(4);
            moving=true;
          } else releaseTypingBody();
        }
        hands.forEach(function (h) {
          draw(h);
          if (h.seq || h.tap || Math.abs(h.y.value-h.y.target)>.001 || Math.abs(h.y.velocity)>.03 ||
              Math.abs(h.squash.value-h.squash.target)>.001 || Math.abs(h.squash.velocity)>.03 ||
              h.alpha>.005 || h.farAlpha>.005) moving = true;
        });
        if (moving) wake();
        else {
          lastFrame = null;
          if (desktop) {
            bodySquash.value=bodySquash.target; bodySquash.velocity=0;
            hands.forEach(function(h){
              h.y.value=h.y.target; h.y.velocity=h.squash.velocity=h.alpha=h.farAlpha=0;
              h.squash.value=h.down ? .26 : 0;
              draw(h);
            });
          }
        }
      }
      function wake() {
        if (!disposed && frame === null) frame = requestFrame(tick);
      }
      // Bongo kickImage: one velocity impulse per key. The target stays at rest.
      // Individual scale composes with the native mouse press transform.
      function releaseTypingBody() {
        if (imageBody) imageBody.style.scale=desktop && !disposed ? '1 1' : '';
        imageBody=null;
        imageSquash.value=imageSquash.velocity=0;
      }
      function typingFeedback() {
        if (!cfg.typingBodyPress || bodyPointer!==null || (desktop && root.__dshwRhythmHandsOnly)) return;
        var widget=ctx.widget.getRoot();
        if (root.__dshWhaleKernel && root.__dshWhaleKernel.desktopControl &&
            root.__dshWhaleKernel.desktopControl('typingImpulse',{})===true) {
          if (imageBody) releaseTypingBody();
          return;
        }
        imageBody=widget && widget.querySelector && widget.querySelector('.dshwv-body');
        if (!imageBody) return;
        var level=desktop ? root.__dshWhaleKernel.desktopControl('bounce') : 10;
        var strength=level/3+Math.max(0,level-10)*.5;
        imageSquash.velocity+=(reduced ? .10 : .90)*strength;
        wake();
      }
      function impact() {
        typingFeedback();
        if (cfg.typingSound) ctx.widget.playSound({sel:cfg.typingSoundSel,
          vol:cfg.typingVolumePct/100*(desktop && root.__dshwRhythmMusic ? .22 : 1),polyphonic:true});
      }
      function away() {
        return !desktop && doc.documentElement && doc.documentElement.hasAttribute('data-whale-away');
      }
      function relay(action) {
        root.dispatchEvent(new CustomEvent('dshw:hand-tap',{detail:action}));
      }
      function releaseAll() {
        if (away() && Object.keys(keys).length) relay({reset:true});
        held.forEach(function(group){group.length=0;});
        releaseTypingBody();
        bodyPointer = null; bodySquash.value = 0; bodySquash.velocity = 0; bodySquash.target = 0;
        keys = Object.create(null); last = null; lastCode = null;
        if (frame !== null) { cancelFrame(frame); frame = null; }
        lastFrame = null;
        hands.forEach(function (h) {
          cancelRelease(h); h.count=0; h.seq=null; h.tap=0; h.alpha=0; h.farAlpha=0;
          h.trailY=0; h.farY=0; h.y.value=0; h.y.velocity=0; h.squash.value=0; h.squash.velocity=0;
          setPressed(h,false); h.squash.target=0; draw(h);
        });
      }
      function excluded(target) {
        return !!(target && target.closest && target.closest('.dshwv-menu,.dshwv-modmask,.dshwv-moddrawer,.dshwv-mod-mask,.dshwv-mod-dialog,.dshw-mod-schema-form,.dshw-typing-hands,[data-dshw-setting-input]'));
      }
      function keydown(e) {
        var code = e.code || e.key;
        if (!code || e.repeat || keys[code] !== undefined || excluded(e.target)) return;
        var remote=away();
        if (cfg.filterShortcutKeys && (modifiers[e.key] || e.ctrlKey || e.altKey || e.metaKey || (!remote && e.shiftKey))) return;
        var same=code===lastCode, x=positions[code];
        var side=sideFor(x,cfg.typingAngleMode,last,same,remote);
        keys[code]=side; last=side; lastCode=code;
        if (remote) return relay({side:side,down:true,x:x,same:same});
        down(side,x,same); impact();
      }
      function keyup(e) {
        var code = e.code || e.key, side = keys[code];
        if (side === undefined) return;
        delete keys[code];
        if (away()) return relay({side:side,down:false});
        up(side);
      }
      function sampleBands(counts) {
        if (counts.length!==bands.length || !counts.every(function(n){return Number.isInteger(n) && n>=0 && n<=24;})) return;
        held.forEach(function(group,i){
          while (group.length>counts[i]) up(group.shift());
        });
        held.forEach(function(group,i){
          var x=bands[i];
          while (group.length<counts[i]) {
            var same=lastCode===i && !group.length;
            var side=sideFor(x,cfg.typingAngleMode,last,same,true);
            group.push(side); last=side; lastCode=i;
            down(side,x,same);
          }
        });
      }
      if (desktop) {
        ctx.onWindow('dshw:rhythm-press',function(e) {
          if (bodyPointer!==null) return;
          if (e.detail && hands.some(function(h){return h.count || h.down || h.seq;})) {
            // Keep busy hands on the keyboard. Let the body keep its beat when decoupled.
            if (!root.__dshwRhythmHandsOnly) e.preventDefault();
            return;
          }
          bodySquash.target=e.detail ? .26 : 0;
          if (reduced) { bodySquash.value=bodySquash.target; hands.forEach(draw); }
          else wake();
        });
        ctx.onWindow('dshw:desktop-hands',function(e) {
          var a=e.detail;
          if (!a || a.reset) return releaseAll();
          if (Array.isArray(a)) return sampleBands(a);
          if (a.side!==0 && a.side!==1) return;
          if (a.down) down(a.side,a.x,a.same);
          else up(a.side);
        });
      } else {
        ctx.onDocument('keydown',keydown,true); ctx.onDocument('keyup',keyup,true);
        ctx.onWindow('dshw:hand-reset',releaseAll);
      }
      ctx.onWindow('dshw:body-pointerdown',function (e) {
        if (!e.detail) return;
        releaseTypingBody(); bodyPointer = e.detail.pointerId; bodySquash.target = .26;
        if (reduced) { bodySquash.value=.26; hands.forEach(draw); }
        else wake();
      },true);
      function releaseBody(e) {
        if (bodyPointer === null || (e.pointerId !== undefined && e.pointerId !== bodyPointer)) return;
        bodyPointer = null; bodySquash.target = 0;
        if (reduced) { bodySquash.value=0; hands.forEach(draw); } else wake();
      }
      ctx.onWindow('pointerup',releaseBody,true); ctx.onWindow('pointercancel',releaseBody,true);
      if (!desktop) ctx.onWindow('blur',releaseAll);
      ctx.onWindow('pagehide',releaseAll);
      ctx.onDocument('visibilitychange',function () { if (doc.visibilityState !== 'visible') releaseAll(); });
      ctx.onWindow('resize',place);
      function warmSound() {
        if (cfg.typingSound) ctx.widget.playSound({sel:cfg.typingSoundSel,warmOnly:true});
      }
      warmSound();
      ctx.settings.subscribe(function (values) { cfg = config(values); warmSound(); if (!cfg.typingBodyPress) releaseTypingBody(); lastGeometry = ''; place(); hands.forEach(draw); });
      if (root.MutationObserver && ctx.widget.getRoot()) {
        var observer = new root.MutationObserver(function () {
          var widget = ctx.widget.getRoot();
          if (widget && widget.classList && widget.classList.contains('dshwv-left') !== mirrored) place();
        });
        observer.observe(ctx.widget.getRoot(),{attributes:true,attributeFilter:['class']});
        ctx.onDispose(function () { observer.disconnect(); });
      }
      // The overlay is a child of the widget. Scrolling and dragging move both together.
      if (root.ResizeObserver && root.MutationObserver && ctx.widget.getRoot()) {
        var sizeObserver = new root.ResizeObserver(place);
        sizeObserver.observe(ctx.widget.getRoot());
        ctx.onDispose(function () { sizeObserver.disconnect(); });
      } else ctx.setInterval(place,120);
      place();
      return function () {
        disposed = true; releaseAll();
        if (unmount) unmount();
      };
    },
    renderSettings: function (container,ctx) {
      var doc = container.ownerDocument || root.document;
      var draft=config(ctx.settings.get()), controls={}, closed=false;
      function node(parent,tag,css,label) {
        var el=doc.createElement(tag);
        el.style.cssText=css||'';
        if (label) el.textContent=label;
        parent.appendChild(el);
        return el;
      }
      var panel=node(container,'div','display:flex;flex-direction:column;min-height:0;max-height:min(65vh,535px);color:#203170;font:13px/1.5 system-ui;accent-color:#203170');
      var list=node(panel,'div','overflow:auto;min-height:0;padding:0 6px 6px;overscroll-behavior:contain');
      var widget=ctx.widget.getRoot(), rect=widget && widget.getBoundingClientRect();
      var ratio=rect && rect.height && rect.width ? rect.width/rect.height : 1;
      var flipped=!!(widget && widget.classList && widget.classList.contains('dshwv-left'));
      var stage=node(list,'div','position:relative;margin:3px auto 10px;background:#fff;touch-action:none;user-select:none;-webkit-user-select:none;overflow:hidden');
      stage.style.width='min(100%, '+(192*ratio)+'px)';
      stage.style.aspectRatio=String(1.2*ratio/1.25);
      stage.setAttribute('aria-label','手手范围编辑预览');
      var box=node(stage,'div','position:absolute;left:8.333333%;top:4%;width:83.333333%;height:80%;outline:2px dashed #414577;border-radius:4px;pointer-events:none');
      var source=widget && widget.querySelector && widget.querySelector('.dshwv-img:not(.dshwv-img-xfade)');
      if (source && (source.currentSrc||source.src)) {
        var picture=node(box,'img','display:block;width:100%;height:100%;object-fit:contain');
        picture.src=source.currentSrc||source.src; picture.draggable=false; picture.alt='当前挂件角色';
        if (flipped) picture.style.transform='scaleX(-1)';
      }
      var area=node(box,'div','position:absolute;background:rgba(255,148,76,.36);border:1px solid #c46c3977;box-sizing:border-box');
      var balls=[0,1].map(function () { return node(box,'div','position:absolute;transform:translate(-50%,-50%);border-radius:50%;corner-shape:superellipse(1.5);box-sizing:border-box;border:solid'); });
      // 坐标相对角色盒。边缘把手超出预览时保留可抓取的一端。
      function handle(name,title,level,cursor,css,ink) {
        var el=node(stage,'div','position:absolute;transform:translate(-50%,-50%);touch-action:none;cursor:'+cursor+';z-index:'+level+';'+css);
        el.title=title; el.setAttribute('data-handle',name);
        node(el,'div','position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);pointer-events:none;'+ink);
        var start=null;
        el.addEventListener('pointerdown',function (e) {
          e.preventDefault(); el.setPointerCapture(e.pointerId);
          start={id:e.pointerId,x:e.clientX,y:e.clientY,values:config(draft),rect:box.getBoundingClientRect()};
        });
        el.addEventListener('pointermove',function (e) {
          if (!start || start.id!==e.pointerId) return;
          var v=start.values, dx=(e.clientX-start.x)*100/start.rect.width, dy=(e.clientY-start.y)*100/start.rect.height;
          if (name==='left'||name==='right') draft.handSpreadPct=v.handSpreadPct+dx*(name==='left'?-2:2);
          if (name==='bottom') draft.pressDistancePct=v.pressDistancePct+dy*100/(depth*v.handWidthPct*ratio);
          if (name==='axis'||name==='center') draft.handAxisPct=v.handAxisPct+(flipped?-dx:dx);
          if (name==='height'||name==='center') draft.handCenterYPct=v.handCenterYPct+dy;
          draft=config(draft); refresh();
        });
        function stop() { start=null; }
        ['pointerup','pointercancel','lostpointercapture'].forEach(function (type) { el.addEventListener(type,stop); });
        return el;
      }
      var axisLine=handle('axis','拖动调整对称轴',1,'ew-resize','width:10px;height:100%;top:50%','height:100%;border-left:1px dashed #213059');
      var heightLine=handle('height','拖动调整垂直位置',1,'ns-resize','width:100%;height:10px;left:50%','width:100%;border-top:1px dashed #213059');
      var center=handle('center','拖动调整位置',2,'move','width:16px;height:16px','width:7px;height:7px;border-radius:50%;corner-shape:round;background:#203170;box-shadow:0 0 0 1px white');
      var bottom=handle('bottom','拖动调整下压距离',3,'ns-resize','height:10px','width:100%;height:2px;background:#633524');
      var sides=['left','right'].map(function (name) { return handle(name,'拖动调整双手间距',4,'ew-resize','width:10px','height:100%;width:2px;background:#864b34'); });
      function preview() {
        var x=flipped?100-draft.handAxisPct:draft.handAxisPct, y=draft.handCenterYPct;
        var w=draft.handWidthPct, h=w*ratio*draft.handAspectPct/100, spread=draft.handSpreadPct;
        var travel=w*ratio*depth*draft.pressDistancePct/100;
        var left=x-(spread+w)/2, top=y-h/2, base=y+h/2+travel;
        area.style.left=left+'%'; area.style.top=top+'%'; area.style.width=(spread+w)+'%'; area.style.height=(h+travel)+'%';
        function px(n) { return (n+10)/1.2+'%'; }
        function py(n) { return (n+5)/1.25+'%'; }
        axisLine.style.left=center.style.left=px(x);
        heightLine.style.top=center.style.top=py(y);
        var l=Math.max(-9,left), r=Math.min(109,x+(spread+w)/2), b=Math.min(119,base), t=Math.max(-5,top);
        bottom.style.left=px((l+r)/2); bottom.style.top=py(b); bottom.style.width=(r-l)/1.2+'%';
        balls.forEach(function (ball,i) {
          var s=ball.style;
          s.left=(x+(i?1:-1)*spread/2)+'%'; s.top=y+'%'; s.width=w+'%'; s.height=h+'%';
          s.background=draft.skinColor; s.borderColor=draft.inkColor;
          s.borderWidth=Math.min(5.2,Math.max(2.4,box.getBoundingClientRect().width*w*.0012))*draft.handOutlinePct/100+'px';
          sides[i].style.left=px(i?r:l); sides[i].style.top=py((t+b)/2); sides[i].style.height='max(12px,'+(b-t)/1.25+'%)';
        });
      }
      var rowCss='display:flex;align-items:center;gap:6px;margin:5px 0;min-height:23px;';
      var grid='display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;margin:6px 0';
      var card=rowCss+'margin:0;background:#f3f4f8;border-radius:6px;padding:4px 7px';
      function button(parent,label,fn,css) {
        var el=node(parent,'button','cursor:pointer;color:inherit;font:inherit;border:0;background:transparent;padding:0;'+(css||''),label);
        el.type='button'; el.addEventListener('click',fn); return el;
      }
      // Match dshwvFoldEntry timing, with intrinsic height for nested rows.
      var reduceMotion=root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
      function fold(parent,open,indent) {
        var frame=node(parent,'div','display:grid;flex-shrink:0;overflow:hidden;transition:'+
          (reduceMotion?'none':'grid-template-rows .24s ease, opacity .18s ease'));
        var inner=node(frame,'div','min-height:0;overflow:hidden;padding-left:'+(indent||0)+'px');
        function show(value) {
          if (frame.inert===!value && frame.style.gridTemplateRows) return;
          frame.inert=!value;
          frame.style.gridTemplateRows=value?'1fr':'0fr';
          frame.style.opacity=value?'1':'0';
          frame.setAttribute('aria-hidden',String(!value));
        }
        show(open);
        return {inner:inner,show:show};
      }
      function section(title) {
        var open=false;
        var head=button(list,title,function () {
          open=!open; group.show(open); arrow.textContent=open?'▾':'▸';
          head.setAttribute('aria-expanded',String(open));
        },'display:flex;align-items:center;justify-content:space-between;width:100%;margin:10px 0 2px;background:rgba(32,49,112,.05);border-radius:6px;padding:6px');
        head.className='dshwv-menu-row';
        head.addEventListener('mouseenter',function () { head.style.background='rgba(32,49,112,.09)'; });
        head.addEventListener('mouseleave',function () { head.style.background='rgba(32,49,112,.05)'; });
        head.setAttribute('aria-expanded',String(open));
        var arrow=node(head,'span','opacity:.6;margin-left:2px','▸');
        var group=fold(list,open,10);
        return group.inner;
      }
      function reset(row,key,label) {
        var el=button(row,'↺',function () { draft[key]=defaults[key]; refresh(); },'font-size:13px;width:16px;flex:none');
        el.title='重置'+label; el.setAttribute('aria-label',el.title);
      }
      function bind(el,key,label) {
        controls[key]=el; el.setAttribute('data-setting',key); el.setAttribute('aria-label',label);
        el.addEventListener(el.type==='color'?'input':'change',function () {
          if (el.type==='checkbox') draft[key]=el.checked;
          else if (el.value!=='') draft[key]=ranges[key]?Number(el.value):el.value;
          draft=config(draft); refresh();
        });
      }
      function slider(parent,key,label,unit) {
        var row=node(parent,'div',rowCss);
        node(row,'span','min-width:5.3em',label);
        var bar=node(row,'input','flex:1;min-width:0;width:0;margin:0;accent-color:#203170;cursor:pointer');
        var input=node(row,'input','width:53px;padding:0;border:0;background:transparent;color:inherit;font:12px system-ui;text-align:right;appearance:textfield');
        bar.type='range'; input.type='number';
        bar.min=input.min=ranges[key][0]; bar.max=input.max=ranges[key][1]; bar.step='1'; input.step='0.01';
        bar.setAttribute('aria-label',label+'滑块');
        bar.addEventListener('input',function () { draft[key]=Math.round(Number(bar.value)); refresh(); });
        bind(input,key,label); input.slider=bar;
        node(row,'span','margin-left:-5px;font-size:12px',unit||'%'); reset(row,key,label);
        return row;
      }
      var pos=section('⚲ 手手位置设置');
      slider(pos,'handSpreadPct','手手间距'); slider(pos,'handAxisPct','横向位置');
      slider(pos,'handCenterYPct','垂直位置'); slider(pos,'pressDistancePct','下压距离');
      var look=section('★ 手手外观设置'), colors=node(look,'div',grid);
      function color(key,label) {
        var row=node(colors,'div',card,label);
        var el=node(row,'input','flex:1;min-width:0;width:40px;height:24px;cursor:pointer;border:1px solid #203170;border-radius:6px;padding:0');
        el.type='color'; bind(el,key,label); reset(row,key,label);
      }
      color('skinColor','填充色'); color('inkColor','描边色');
      slider(look,'handOutlinePct','描边粗细'); slider(look,'handWidthPct','手手宽度'); slider(look,'handAspectPct','手手厚度');
      var behavior=section('★ 手手行为设置');
      function select(row,key,label) {
        var el=node(row,'select','flex:1;min-width:0;padding:4px;border:1px solid #a5afc8;background:#f3f4f8;color:inherit;border-radius:4px;font:inherit');
        bind(el,key,label); return el;
      }
      var modeRow=node(behavior,'div',rowCss,'打字敲敲角度偏移');
      var mode=select(modeRow,'typingAngleMode','角度偏移');
      var modes={off:'关闭',random:'左右随机角度',position:'按键位偏移','position-split':'按键位偏移并左右分工'};
      Object.keys(modes).forEach(function (v) { node(mode,'option','',modes[v]).value=v; });
      reset(modeRow,'typingAngleMode','角度偏移');
      var randomFold=fold(behavior,draft.typingAngleMode==='random');
      slider(randomFold.inner,'handTypingAngleDeg','随机最大角度','°');
      var checks=node(behavior,'div',grid);
      function check(key,label) {
        var row=node(checks,'div',card), wrap=node(row,'label',rowCss+'flex:1;margin:0;cursor:pointer');
        var el=node(wrap,'input','width:17px;height:17px;margin:0;accent-color:#203170');
        el.type='checkbox'; bind(el,key,label); node(wrap,'span','',label); reset(row,key,label);
      }
      check('typingBodyPress','打字时本体轻按'); check('filterShortcutKeys','过滤快捷键');
      check('showTrails','显示残影'); check('typingSound','打字音效');
      var soundFold=fold(behavior,draft.typingSound), sounds=soundFold.inner, soundRow=node(sounds,'div',rowCss,'打字音效');
      var soundSelect=select(soundRow,'typingSoundSel','打字音效选择'), options={};
      function addSound(id,label) {
        if (!options[id]) options[id]=node(soundSelect,'option');
        options[id].value=id; options[id].textContent=label;
      }
      addSound('builtin:hit','手手打字 · 默认');
      addSound('preset:duck:press','小黄鸭 · 按压'); addSound('preset:duck:release','小黄鸭 · 松开');
      addSound('preset:fx1:press','音效1 · 按压'); addSound('preset:fx1:release','音效1 · 松开');
      if (!options[draft.typingSoundSel]) addSound(draft.typingSoundSel,'已保存的音效');
      button(soundRow,'▶',function () { ctx.widget.playSound({sel:draft.typingSoundSel,vol:draft.typingVolumePct/100,preview:true}); },'color:#828db1').title='试听打字音效';
      reset(soundRow,'typingSoundSel','音效选择'); slider(sounds,'typingVolumePct','提示音量');
      ctx.host.request('/dsh-whale/audio.json').then(function (data) {
        if (closed || !data || !data.ok) return;
        (data.groups||[]).forEach(function (g) { addSound('grp:'+g.id,g.name||g.id); });
        (data.fragments||[]).forEach(function (f) { addSound('frag:'+f.id,f.name||f.id); });
        soundSelect.value=draft.typingSoundSel;
      }).catch(function () {});
      function refresh() {
        Object.keys(controls).forEach(function (key) {
          var el=controls[key];
          if (el.type==='checkbox') el.checked=draft[key];
          else if (el.slider) { el.slider.value=draft[key]; el.value=draft[key].toFixed(2); }
          else el.value=draft[key];
        });
        randomFold.show(draft.typingAngleMode==='random');
        soundFold.show(draft.typingSound);
        preview();
      }
      var footer=node(panel,'div',rowCss+'justify-content:center;flex-shrink:0;padding:6px 0;position:relative');
      var status=node(footer,'span','position:absolute;right:0;font-size:11px');
      var action='border:1px solid #a5afc8;border-radius:6px;background:#f3f4f8;padding:5px 13px;';
      button(footer,'取消',function () { draft=config(ctx.settings.get()); refresh(); status.textContent='已取消'; },action);
      button(footer,'重置',function () { draft=config({}); refresh(); status.textContent='待保存'; },action);
      var save=button(footer,'保存',function () {
        var snapshot=config(draft), saved=config(ctx.settings.get()), chain=Promise.resolve();
        save.disabled=true;
        Object.keys(snapshot).forEach(function (key) {
          if (snapshot[key]===saved[key]) return;
          chain=chain.then(function () { return ctx.settings.set(key,snapshot[key]); }).then(function (r) {
            if (r && r.ok===false) throw new Error('保存失败');
          });
        });
        chain.then(function () { save.disabled=false; status.textContent='已保存'; },function () { save.disabled=false; status.textContent='保存失败'; });
      },action+'background:#203170;color:white');
      refresh();
      return function () { closed=true; if (panel.parentNode) panel.parentNode.removeChild(panel); };
    }
  });
})(typeof window !== 'undefined' ? window : null);
