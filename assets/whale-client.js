/*
 * dsh-whale-widget — DSH client entry (double-package: dsh.client + ./client export)
 *
 * Hand-written classic script (no build step, no ESM import/export, no JSX).
 * DSH concatenates ./client into the /plugins/ combo bundle and expects a
 * synchronous window.__ModuleLoader__.load({ id: <package name>, factory }).
 *
 * The factory has no side effects. Everything happens inside apply(ctx):
 *   - shell.overlay slot renders a zero-size host container; the command-style
 *     kernel (assets/whale-widget.js) is mounted into it.
 *   - MOD runtime (assets/whale-mods.js) and kernel are loaded on demand from
 *     our own host routes (GET <prefix>/dsh-whale/widget.js, /dsh-whale/asset/*),
 *     so subpath deployments (--public-url) work through document.baseURI.
 *   - The native DSH settings section was removed; the kernel owns its own
 *     built-in menu. bridge.emit/subscribe keep the `dshw:` event bus
 *     (including `dshw:settings-changed`) working for the kernel and MODs.
 */
(function () {
  'use strict';

  if (typeof window === 'undefined' || !window.__ModuleLoader__ || typeof window.__ModuleLoader__.load !== 'function') {
    try { console.warn('[dsh-whale-widget] __ModuleLoader__ unavailable; client plugin was not registered'); } catch (e) {}
    return;
  }

  window.__ModuleLoader__.load({
    id: 'dsh-whale-widget',
    factory: function (require) {
      var React = require('react');

      /* ------------------------------------------------------------------ *
       * Small shared helpers (pure, no DOM side effects at factory time)
       * ------------------------------------------------------------------ */
      function createEventBus() {
        var listeners = {};
        function on(name, fn) {
          if (typeof name !== 'string' || typeof fn !== 'function') return function () {};
          var list = listeners[name] || (listeners[name] = []);
          list.push(fn);
          return function off() {
            var i = list.indexOf(fn);
            if (i >= 0) list.splice(i, 1);
          };
        }
        function emit(name, payload) {
          var list = (listeners[name] || []).slice();
          for (var i = 0; i < list.length; i++) {
            try { list[i](payload); } catch (e) {
              try { console.error('[dsh-whale-widget] eventBus listener failed for "' + name + '":', e); } catch (e2) {}
            }
          }
        }
        function once(name, fn) {
          var off = on(name, function (payload) {
            try { off(); } catch (e) {}
            try { fn(payload); } catch (e) {
              try { console.error('[dsh-whale-widget] eventBus once-listener failed for "' + name + '":', e); } catch (e2) {}
            }
          });
          return off;
        }
        function clear() { listeners = {}; }
        function count(name) { return (listeners[name] || []).length; }
        return { on: on, once: once, emit: emit, clear: clear, listenerCount: count };
      }

      function computeBase() {
        if (typeof window !== 'undefined' && window.__dshWhaleBase) return String(window.__dshWhaleBase);
        try {
          return new URL('dsh-whale/', document.baseURI).href;
        } catch (e) {
          try { return new URL('dsh-whale/', window.location.href).href; } catch (e2) { return 'dsh-whale/'; }
        }
      }

      function detectPlatform() {
        try {
          if (typeof location !== 'undefined' && (location.protocol === 'dsh-app:' || String(location.protocol).indexOf('dsh-app') === 0)) return 'desktop';
        } catch (e) {}
        return 'web';
      }

      function stripSlashes(path) {
        return String(path == null ? '' : path).replace(/^\/+/, '');
      }

      function makeBridge(base, state) {
        function api(path, opts) {
          opts = opts || {};
          var url = base + stripSlashes(path);
          var init = {
            method: String(opts.method || 'GET').toUpperCase(),
            credentials: 'same-origin',
            headers: {}
          };
          if (opts.signal) init.signal = opts.signal;
          if (opts.headers) {
            for (var k in opts.headers) {
              if (Object.prototype.hasOwnProperty.call(opts.headers, k)) init.headers[k] = opts.headers[k];
            }
          }
          if (opts.body !== undefined && opts.body !== null) {
            if (typeof opts.body === 'string') {
              if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
              init.body = opts.body;
            } else {
              if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
              init.body = JSON.stringify(opts.body);
            }
          }
          var fetchFn = (typeof window !== 'undefined' && typeof window.fetch === 'function') ? window.fetch.bind(window) : fetch;
          return fetchFn(url, init).then(function (res) {
            return res.text().then(function (text) {
              var data = null;
              var parsed = false;
              if (text) {
                try { data = JSON.parse(text); parsed = true; } catch (e) { parsed = false; }
              }
              if (!res.ok) {
                var message = (data && (data.error || data.message)) || ('HTTP ' + res.status + (text && !parsed ? (': ' + text.slice(0, 200)) : ''));
                var err = new Error(message);
                err.status = res.status;
                err.data = data;
                throw err;
              }
              if (!parsed) {
                if (!text) return null;
                if (data && data.ok === false) { /* unreachable for raw text */ }
                return { ok: true, raw: text };
              }
              if (data && typeof data === 'object' && data.ok === false) {
                var err2 = new Error(data.error || data.message || 'request failed');
                err2.status = res.status;
                err2.data = data;
                throw err2;
              }
              return data;
            });
          });
        }

        function emit(name, detail) {
          try {
            window.dispatchEvent(new CustomEvent('dshw:' + name, { detail: detail }));
          } catch (e) {
            try { console.warn('[dsh-whale-widget] window event emit failed: ' + name, e); } catch (e2) {}
          }
          try {
            if (window.__dshWhaleEventBus && typeof window.__dshWhaleEventBus.emit === 'function') {
              window.__dshWhaleEventBus.emit(name, detail);
            }
          } catch (e3) {
            try { console.warn('[dsh-whale-widget] eventBus emit failed: ' + name, e3); } catch (e4) {}
          }
        }

        function subscribe(name, fn) {
          if (typeof fn !== 'function') return function () {};
          var handler = function (ev) {
            try { fn(ev && ev.detail); } catch (e) {
              try { console.warn('[dsh-whale-widget] event listener failed: ' + name, e); } catch (e2) {}
            }
          };
          window.addEventListener('dshw:' + name, handler);
          return function unsubscribe() { window.removeEventListener('dshw:' + name, handler); };
        }

        return {
          base: base,
          api: api,
          platform: detectPlatform(),
          emit: emit,
          subscribe: subscribe,
          kernel: function () { return window.__dshWhaleKernel || null; },
          mods: function () { return window.__DSHWhaleMods || null; }
        };
      }

      /* ------------------------------------------------------------------ *
       * Plugin module exports
       * ------------------------------------------------------------------ */
      return {
        name: 'dsh-whale-widget',
        inject: ['slots'],
        apply: function (ctx) {
          if (!React) {
            try { console.error('[dsh-whale-widget] React module is unavailable'); } catch (e) {}
            return;
          }
          var createdEventBus = false;
          if (!window.__dshWhaleEventBus) {
            window.__dshWhaleEventBus = createEventBus();
            createdEventBus = true;
          }
          var eventBusRef = window.__dshWhaleEventBus;

          var base = computeBase();
          window.__dshWhaleBase = base;

          var state = {
            active: true,
            mods: null,
            modsPromise: null,
            modsError: null
          };
          var bridge = makeBridge(base, state);
          window.__dshWhaleBridge = bridge;

          /* Shared script loader (classic <script>, cached across re-applies). */
          function loadScript(url) {
            var cache = window.__dshWhaleScripts || (window.__dshWhaleScripts = {});
            if (cache[url]) return cache[url];
            var p = new Promise(function (resolve, reject) {
              var s = document.createElement('script');
              s.src = url;
              s.async = false;
              s.setAttribute('data-dshw-script', '1');
              var settled = false;
              var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                try { s.remove(); } catch (e) {}
                reject(new Error('timeout loading ' + url));
              }, 15000);
              s.onload = function () {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { s.remove(); } catch (e) {}
                resolve();
              };
              s.onerror = function () {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { s.remove(); } catch (e) {}
                reject(new Error('failed to load ' + url));
              };
              (document.head || document.documentElement).appendChild(s);
            });
            cache[url] = p;
            p.catch(function () { if (cache[url] === p) delete cache[url]; });
            return p;
          }

          function ensureMods() {
            if (state.mods) return Promise.resolve(state.mods);
            if (state.modsPromise) return state.modsPromise;
            state.modsError = null;
            state.modsPromise = loadScript(base + 'asset/whale-mods.js').then(function () {
              var factory = window.__DSHWhaleModsFactory;
              if (typeof factory !== 'function') throw new Error('whale-mods.js did not define window.__DSHWhaleModsFactory');
              var rt = factory({
                base: base,
                api: bridge.api,
                eventBus: window.__dshWhaleEventBus,
                platform: bridge.platform,
                storage: null
              });
              if (!rt || typeof rt.init !== 'function') throw new Error('mods factory returned no runtime');
              state.mods = rt;
              window.__DSHWhaleMods = rt;
              return Promise.resolve().then(function () { return rt.init(); }).then(
                function () { return rt; },
                function (e) {
                  try { console.warn('[dsh-whale-widget] MOD runtime init failed:', e); } catch (e2) {}
                  return rt;
                }
              );
            }).catch(function (e) {
              state.modsError = e;
              try { console.warn('[dsh-whale-widget] MOD runtime load failed:', e); } catch (e2) {}
              return null;
            });
            return state.modsPromise;
          }

          /* ---------------------------------------------------------------- *
           * Thin React shell: zero-size host for the kernel. The native DSH
           * settings section is gone; the kernel renders its own menu again.
           * ---------------------------------------------------------------- */
          var hostElRef = null;

          /* Kept from the settings era: ensures the MOD runtime is loaded
           * (the kernel's MOD popup needs it). It no longer loads any
           * settings module — the removed settings component is not
           * referenced here. */
          function useSettingsModule() {
            React.useEffect(function () { ensureMods(); }, []);
            return state.mods;
          }

          function WhaleOverlay() {
            var hostRef = React.useRef(null);
            useSettingsModule();

            React.useEffect(function () {
              var el = hostRef.current;
              if (!el) return;
              hostElRef = el;
              var cancelled = false;

              loadScript(base + 'widget.js').then(function () {
                if (cancelled || !state.active) return;
                var kernel = window.__dshWhaleKernel;
                if (!kernel || typeof kernel.mount !== 'function') {
                  try { console.warn('[dsh-whale-widget] kernel did not expose __dshWhaleKernel.mount'); } catch (e) {}
                  return;
                }
                try {
                  kernel.mount(el);
                } catch (e) {
                  try { console.error('[dsh-whale-widget] kernel mount failed:', e); } catch (e2) {}
                }
              }).catch(function (e) {
                try { console.warn('[dsh-whale-widget] kernel script load failed:', e); } catch (e2) {}
              });

              return function () {
                cancelled = true;
                if (hostElRef === el) hostElRef = null;
                try {
                  var kernel = window.__dshWhaleKernel;
                  if (kernel && typeof kernel.unmount === 'function') kernel.unmount();
                } catch (e) {
                  try { console.warn('[dsh-whale-widget] kernel unmount failed:', e); } catch (e2) {}
                }
              };
            }, []);

            return React.createElement('div', {
              key: 'whale-host',
              'data-whale-host': '1',
              ref: hostRef,
              style: { width: 0, height: 0, position: 'static', overflow: 'visible' }
            });
          }

          var overlayHandle = {
            getContainer: function () { return hostElRef; },
            getRoot: function () { return hostElRef; }
          };
          window.__dshWhaleOverlay = overlayHandle;

          /* ---------------------------------------------------------------- *
           * Slot registrations (auto-disposed with the plugin context)
           * ---------------------------------------------------------------- */
          try {
            ctx.slots.inject('shell.overlay', function () {
              return ctx.slots.register({ name: 'shell.overlay', id: 'whale-widget', order: 100 }, WhaleOverlay);
            });
          } catch (e) {
            try { console.error('[dsh-whale-widget] failed to register shell.overlay:', e); } catch (e2) {}
          }

          /* ---------------------------------------------------------------- *
           * Lifecycle cleanup via ctx.effect (also covers direct dispose)
           * ---------------------------------------------------------------- */
          function teardown() {
            if (!state.active) return;
            state.active = false;
            try {
              var kernel = window.__dshWhaleKernel;
              if (kernel && typeof kernel.unmount === 'function') kernel.unmount();
            } catch (e) {
              try { console.warn('[dsh-whale-widget] kernel unmount during teardown failed:', e); } catch (e2) {}
            }
            try {
              if (state.mods && typeof state.mods.dispose === 'function') state.mods.dispose();
            } catch (e3) {
              try { console.warn('[dsh-whale-widget] MOD runtime dispose failed:', e3); } catch (e4) {}
            }
            if (window.__DSHWhaleMods === state.mods) window.__DSHWhaleMods = null;
            if (window.__dshWhaleBridge === bridge) {
              try { delete window.__dshWhaleBridge; } catch (e6) { window.__dshWhaleBridge = undefined; }
            }
            if (window.__dshWhaleOverlay === overlayHandle) {
              try { delete window.__dshWhaleOverlay; } catch (e7) { window.__dshWhaleOverlay = undefined; }
            }
            if (window.__dshWhaleBase === base) {
              try { delete window.__dshWhaleBase; } catch (e8) { window.__dshWhaleBase = undefined; }
            }
            if (createdEventBus && window.__dshWhaleEventBus === eventBusRef) {
              try { delete window.__dshWhaleEventBus; } catch (e9) { window.__dshWhaleEventBus = undefined; }
            }
            hostElRef = null;
          }

          if (ctx && typeof ctx.effect === 'function') {
            try { ctx.effect(function () { return teardown; }); }
            catch (e) { try { console.warn('[dsh-whale-widget] ctx.effect registration failed:', e); } catch (e2) {} }
          }
        }
      };
    }
  });
})();
