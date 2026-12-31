/*!
 * dsh-whale-widget — MOD runtime (classic script, no ESM / JSX / bundler)
 *
 * Defines window.__DSHWhaleModsFactory(deps) and returns a self-contained runtime:
 *   deps = { base, api, eventBus, platform, storage? }
 *   runtime = factory(deps); window.__DSHWhaleMods = runtime; await runtime.init();
 *
 * MOD files are classic scripts under <base>asset/mods/ and register themselves
 * with window.__DSHWhaleMods.define(id, { setup(ctx){...}, renderSettings?(container, ctx){...} }).
 *
 * Contract: see MOD-API.md. Design notes: refactor-notes/mod-notes.md.
 */
(function (root) {
  'use strict';
  if (!root || typeof root !== 'object') return;

var RUNTIME_VERSION = '0.5.0';
  var LOG_PREFIX = '[dsh-whale:mods]';

  /* Logical route prefix for ctx.host.request(); stored without a leading slash
   * so this file never hardcodes an absolute /dsh-whale/ URL. */
  var ROUTE_PREFIX = 'dsh-whale/';
  var MOD_SCRIPT_PREFIX = 'asset/mods/';
  var MANIFEST_ROUTE = 'mods.json';
  var STORAGE_NS = 'dsh-whale:mods:';
  var DEFAULT_SCRIPT_TIMEOUT_MS = 8000;

  var MOD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  var MOD_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*\.js$/;
  /* Optional manifest image: relative path under assets/mods, data:image DataURL,
   * or absolute http(s) URL. Bounded so a manifest cannot smuggle huge payloads. */
  var MOD_IMAGE_MAX = 512;
  var MOD_IMAGE_DATA_RE = /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml)(?:;[a-z0-9=._-]+)*,/i;
  var MOD_IMAGE_HTTP_RE = /^https?:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?(?:[/?#][^\s"'<>\\]*)?$/i;
  var MOD_IMAGE_REL_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
  var MOD_IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;

  /* Capabilities the runtime can actually satisfy in this version. */
  var SUPPORTED_CAPABILITIES = ['window', 'dom', 'host-routes', 'storage', 'audio'];
  /* Capabilities reserved for future MODs; always unavailable here, with a reason. */
  var UNSUPPORTED_CAPABILITIES = {
    'electron': '通用 MOD 接口不提供 Electron 原生桥',
    'native': '通用 MOD 接口不提供原生组件访问',
    'global-input': '通用 MOD 接口不提供全局键盘输入事件',
    'system-audio': '通用 MOD 接口不提供系统音频采集',
    'desktop-window': '通用 MOD 接口不提供独立桌面窗口'
  };

  /* ---------------------------------------------------------------------- *
   * Small pure helpers
   * ---------------------------------------------------------------------- */
  function hasOwn(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function clone(value) {
    if (value === undefined) return undefined;
    if (value === null || typeof value !== 'object') return value;
    try { return JSON.parse(JSON.stringify(value)); } catch (e) { return value; }
  }

  function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function errorMessage(err) {
    if (!err) return '';
    if (typeof err === 'string') return err;
    try {
      if (err.message) return String(err.message);
      return String(err);
    } catch (e) { return '未知错误'; }
  }

  function sameValue(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
  }

  function onceFn(fn) {
    var called = false;
    return function () {
      if (called) return undefined;
      called = true;
      return fn.apply(this, arguments);
    };
  }

  function noop() {}

  function consoleCall(win, level, args) {
    try {
      var c = (win && win.console) || (typeof console !== 'undefined' ? console : null);
      if (!c) return;
      var fn = c[level] || c.log;
      if (typeof fn !== 'function') return;
      fn.apply(c, args);
    } catch (e) { /* logging must never break the runtime */ }
  }

  function baseLog(level) {
    return function () {
      var args = [LOG_PREFIX];
      for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
      consoleCall(root, level, args);
    };
  }

  var baseLogInfo = baseLog('info');
  var baseLogWarn = baseLog('warn');
  var baseLogError = baseLog('error');

  function createInternalEventBus() {
    var listeners = {};
    function on(name, fn) {
      if (typeof name !== 'string' || typeof fn !== 'function') return noop;
      var list = listeners[name] || (listeners[name] = []);
      list.push(fn);
      return function off() {
        var i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      };
    }
    function off(name, fn) {
      var list = listeners[name];
      if (!list) return;
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    function emit(name, payload) {
      var list = (listeners[name] || []).slice();
      for (var i = 0; i < list.length; i++) {
        try { list[i](payload); } catch (e) { baseLogError('eventBus listener failed for "' + name + '":', e); }
      }
    }
    function clear() { listeners = {}; }
    function count(name) { return (listeners[name] || []).length; }
    return { on: on, off: off, emit: emit, clear: clear, listenerCount: count };
  }

  /* ---------------------------------------------------------------------- *
   * Factory
   * ---------------------------------------------------------------------- */
  root.__DSHWhaleModsFactory = function (deps) {
    deps = deps || {};
    var win = root;
    var scriptTimeoutMs = (typeof deps.scriptTimeoutMs === 'number' && deps.scriptTimeoutMs > 0) ? deps.scriptTimeoutMs : DEFAULT_SCRIPT_TIMEOUT_MS;
    /* warn once per runtime when a MOD calls ctx.widget.* without kernel.widget ready */
    var kernelMissingWarned = false;

    /* ---- environment / platform / base / bus / api ---- */
    function resolvePlatform() {
      if (deps.platform === 'desktop' || deps.platform === 'web') return deps.platform;
      try {
        var proto = win.location && win.location.protocol;
        if (typeof proto === 'string' && proto.indexOf('dsh-app') === 0) return 'desktop';
      } catch (e) {}
      return 'web';
    }

    function normalizeBase(input) {
      var b = (typeof input === 'string' && input) ? input :
        (typeof win.__dshWhaleBase === 'string' && win.__dshWhaleBase) ? win.__dshWhaleBase : '';
      if (b) return b.charAt(b.length - 1) === '/' ? b : b + '/';
      try {
        if (win.document && win.document.baseURI) {
          var URLCtor = win.URL || (typeof URL !== 'undefined' ? URL : null);
          if (URLCtor) return new URLCtor('dsh-whale/', win.document.baseURI).href;
        }
      } catch (e) {}
      return 'dsh-whale/';
    }

    var platform = resolvePlatform();
    var base = normalizeBase(deps.base);
    var basePathname = '/';
    try {
      var URLCtor2 = win.URL || (typeof URL !== 'undefined' ? URL : null);
      basePathname = URLCtor2 ? new URLCtor2(base, 'http://localhost/').pathname : base;
    } catch (e2) { basePathname = base; }
    if (basePathname.charAt(0) !== '/') basePathname = '/' + basePathname;
    /* Keep for diagnostics / host route validation docs; base remains the URL prefix. */
    var routeBasePath = basePathname;

    var testLoadScript = typeof deps.loadScript === 'function' ? deps.loadScript : null;

    function hasFetch() {
      return typeof win.fetch === 'function' || typeof fetch !== 'undefined';
    }

    function resolveApi() {
      if (typeof deps.api === 'function') return deps.api;
      var fetchFn = typeof win.fetch === 'function' ? win.fetch.bind(win) : (typeof fetch === 'function' ? fetch : null);
      if (!fetchFn) {
        return function (path) {
          return Promise.reject(new Error('宿主 API 不可用（deps.api 与 fetch 均缺失），无法请求：' + path));
        };
      }
      return function (path, opts) {
        opts = opts || {};
        var url = base + String(path == null ? '' : path).replace(/^\/+/, '');
        var init = { method: String(opts.method || 'GET').toUpperCase(), credentials: 'same-origin', headers: {} };
        if (opts.body !== undefined && opts.body !== null) {
          init.headers['Content-Type'] = 'application/json';
          init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
        }
        return Promise.resolve(fetchFn(url, init)).then(function (res) {
          return res.text().then(function (text) {
            var data = null;
            var parsed = false;
            if (text) { try { data = JSON.parse(text); parsed = true; } catch (e) { parsed = false; } }
            if (!res.ok) {
              var msg = (data && (data.error || data.message)) || ('HTTP ' + res.status);
              throw new Error(msg);
            }
            if (!parsed) return text ? { ok: true, raw: text } : null;
            if (data && typeof data === 'object' && data.ok === false) {
              throw new Error(data.error || data.message || 'request failed');
            }
            return data;
          });
        });
      };
    }

    function resolveBus() {
      var b = deps.eventBus;
      if (b && typeof b.on === 'function' && typeof b.emit === 'function') return b;
      b = win.__dshWhaleEventBus;
      if (b && typeof b.on === 'function' && typeof b.emit === 'function') return b;
      var internal = createInternalEventBus();
      try { if (!win.__dshWhaleEventBus) win.__dshWhaleEventBus = internal; } catch (e) {}
      return internal;
    }

    var api = resolveApi();
    var bus = resolveBus();

    /* ---- timers / window events (native fallbacks for fake/vm environments) ---- */
    function nativeSetTimeout(fn, ms) {
      if (typeof win.setTimeout === 'function') return win.setTimeout(fn, ms);
      if (typeof setTimeout === 'function') return setTimeout(fn, ms);
      return null;
    }
    function nativeClearTimeout(id) {
      if (id === null || id === undefined) return;
      if (typeof win.clearTimeout === 'function') { win.clearTimeout(id); return; }
      if (typeof clearTimeout === 'function') clearTimeout(id);
    }
    function nativeSetInterval(fn, ms) {
      if (typeof win.setInterval === 'function') return win.setInterval(fn, ms);
      if (typeof setInterval === 'function') return setInterval(fn, ms);
      return null;
    }
    function nativeClearInterval(id) {
      if (id === null || id === undefined) return;
      if (typeof win.clearInterval === 'function') { win.clearInterval(id); return; }
      if (typeof clearInterval === 'function') clearInterval(id);
    }
    function nativeRaf(fn) {
      if (typeof win.requestAnimationFrame === 'function') return win.requestAnimationFrame(fn);
      return nativeSetTimeout(function () { fn(Date.now()); }, 16);
    }
    function nativeCancelRaf(id) {
      if (id === null || id === undefined) return;
      if (typeof win.cancelAnimationFrame === 'function') { win.cancelAnimationFrame(id); return; }
      nativeClearTimeout(id);
    }

    function dispatchWindowEvent(name, detail) {
      try {
        if (typeof win.dispatchEvent !== 'function') return;
        var CE = win.CustomEvent || (typeof CustomEvent !== 'undefined' ? CustomEvent : null);
        if (CE) {
          win.dispatchEvent(new CE(name, { detail: detail }));
        } else {
          win.dispatchEvent({ type: name, detail: detail });
        }
      } catch (e) { baseLogWarn('派发 window 事件失败：' + name + '：' + errorMessage(e)); }
    }

    function emitBus(name, payload) {
      try {
        if (bus && typeof bus.emit === 'function') bus.emit(name, payload);
      } catch (e) { baseLogWarn('eventBus.emit(' + name + ') 失败：' + errorMessage(e)); }
    }

    /* ---- runtime state ---- */
    var manifest = [];          /* normalized manifest rows */
    var manifestLoaded = false;
    var manifestLoading = null;
    var refreshPromise = null;
    var entries = [];
    var entriesById = {};
    var defs = {};              /* id -> { id, setup, renderSettings } */
    var subscribers = [];
    var mountedSettings = [];
    var scriptLoads = {};       /* url -> in-flight promise */
    var runtimeGen = 0;
    var disposed = false;
    var initialized = false;
    var initPromise = null;
    var suppressNotify = 0;

    /* persistence state */
    var persistedBase = { raw: {}, enabled: {}, settings: {}, loaded: false };
    var mutSeq = 0;
    var pendingMutations = [];
    var writeWaiters = [];
    var writeLoopRunning = false;
    var drainWaiters = [];

    function logFor(id) {
      var prefix = LOG_PREFIX + ' [' + id + ']';
      function call(level, args) {
        var list = [prefix];
        for (var i = 0; i < args.length; i++) list.push(args[i]);
        consoleCall(win, level, list);
      }
      return {
        debug: function () { call('debug', arguments); },
        info: function () { call('info', arguments); },
        warn: function () { call('warn', arguments); },
        error: function () { call('error', arguments); }
      };
    }

    /* ------------------------------------------------------------------ *
     * Persistence: GET size.json -> merge mods -> PUT size.json
     * ------------------------------------------------------------------ */
    function callApi(path, opts) {
      try {
        if (typeof api !== 'function') return Promise.reject(new Error('deps.api 不可用'));
        return Promise.resolve(api(path, opts || {}));
      } catch (e) {
        return Promise.reject(e);
      }
    }

    function extractSize(res) {
      if (!res || typeof res !== 'object' || Array.isArray(res)) return {};
      if (res.ok === false) throw new Error(res.error || res.message || '请求失败');
      var out = res;
      if (isPlainObject(res.size) && !hasOwn(res, 'mods') && !hasOwn(res, 'scale')) out = res.size;
      else if (isPlainObject(res.data) && !hasOwn(res, 'mods') && !hasOwn(res, 'scale')) out = res.data;
      /* `{ok:true, ...size}` envelopes: drop the transport flag before merging/writing. */
      if (isPlainObject(out) && hasOwn(out, 'ok')) {
        var copy = clone(out) || {};
        delete copy.ok;
        out = copy;
      }
      return out;
    }

    function sanitizeEnabledMap(value) {
      var out = {};
      if (isPlainObject(value)) {
        for (var k in value) if (hasOwn(value, k) && typeof value[k] === 'boolean') out[k] = value[k];
      }
      return out;
    }

    function sanitizeSettingsMap(value) {
      var out = {};
      if (isPlainObject(value)) {
        for (var k in value) if (hasOwn(value, k) && isPlainObject(value[k])) out[k] = clone(value[k]);
      }
      return out;
    }

    function loadPersisted() {
      return callApi('size.json', { method: 'GET' }).then(function (res) {
        var size = extractSize(res);
        var mods = (size && isPlainObject(size.mods)) ? size.mods : {};
        persistedBase = {
          raw: clone(mods) || {},
          enabled: sanitizeEnabledMap(mods.enabled),
          settings: sanitizeSettingsMap(mods.settings),
          loaded: true
        };
        return true;
      }, function (err) {
        baseLogWarn('读取 size.json 的 mods 失败，按默认（全部关闭）处理：' + errorMessage(err));
        persistedBase = { raw: {}, enabled: {}, settings: {}, loaded: false };
        return false;
      });
    }

    function captureKnownState() {
      var enabled = {};
      var settings = {};
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        enabled[entry.id] = entry.desired === true;
        settings[entry.id] = clone(entry.overrides) || {};
      }
      return { enabled: enabled, settings: settings };
    }

    function buildModsPayload(baseMods, known) {
      var out = isPlainObject(baseMods) ? clone(baseMods) : {};
      var enabledOut = isPlainObject(out.enabled) ? out.enabled : {};
      var settingsOut = isPlainObject(out.settings) ? out.settings : {};
      for (var id in known.enabled) {
        if (hasOwn(known.enabled, id)) enabledOut[id] = known.enabled[id] === true;
      }
      for (var id2 in known.settings) {
        if (!hasOwn(known.settings, id2)) continue;
        var knownSettings = known.settings[id2];
        /* Empty overrides mean "use defaults". The host deep-merges mods maps, so
         * omitting a key would keep the old persisted value; an explicit null
         * tombstone is what actually removes it (host normalizeMods keeps the null,
         * all readers ignore non-object settings entries, and a later
         * updateSetting replaces the null with a real object). Unknown ids are
         * left untouched so settings for not-yet-installed MODs survive. */
        if (isPlainObject(knownSettings) && Object.keys(knownSettings).length === 0) {
          if (hasOwn(settingsOut, id2)) settingsOut[id2] = null;
          else delete settingsOut[id2];
          continue;
        }
        settingsOut[id2] = clone(knownSettings) || {};
      }
      out.enabled = enabledOut;
      out.settings = settingsOut;
      return out;
    }

    function applyWriteSuccess(modsPayload) {
      persistedBase.raw = clone(modsPayload) || {};
      persistedBase.enabled = sanitizeEnabledMap(modsPayload.enabled);
      persistedBase.settings = sanitizeSettingsMap(modsPayload.settings);
      persistedBase.loaded = true;
    }

    function doWrite() {
      /* Capture mutation/state boundaries synchronously before any network I/O. */
      var seqAtSnapshot = mutSeq;
      var known = captureKnownState();
      var putMods = function (body) {
        return callApi('size.json', { method: 'PUT', body: body }).then(function (putRes) {
          if (putRes && putRes.ok === false) throw new Error(putRes.error || putRes.message || '写入 size.json 失败');
          applyWriteSuccess(body.mods);
          return { ok: true, seqAtSnapshot: seqAtSnapshot };
        });
      };
      return callApi('size.json', { method: 'GET' }).then(function (res) {
        var size = extractSize(res);
        if (!isPlainObject(size)) size = {};
        var baseMods = isPlainObject(size.mods) ? size.mods : persistedBase.raw;
        var modsPayload = buildModsPayload(baseMods, known);
        var body = clone(size);
        body.mods = modsPayload;
        return putMods(body);
      }, function (getErr) {
        baseLogWarn('写入前读取 size.json 失败，退化为只提交 mods 字段：' + errorMessage(getErr));
        var modsPayload = buildModsPayload(persistedBase.raw, known);
        return putMods({ mods: modsPayload });
      }).then(function (result) {
        return result;
      }, function (err) {
        return { ok: false, error: errorMessage(err) || '写入 size.json 失败', seqAtSnapshot: seqAtSnapshot };
      });
    }

    function whenPersistIdle() {
      if (!writeLoopRunning && writeWaiters.length === 0) return Promise.resolve();
      return new Promise(function (resolve) { drainWaiters.push(resolve); });
    }

    function enqueuePersist() {
      return new Promise(function (resolve) {
        writeWaiters.push(resolve);
        ensureWriteLoop();
      });
    }

    function ensureWriteLoop() {
      if (writeLoopRunning) return;
      writeLoopRunning = true;
      function run() {
        if (!writeWaiters.length) {
          writeLoopRunning = false;
          var drains = drainWaiters.slice();
          drainWaiters.length = 0;
          for (var i = 0; i < drains.length; i++) { try { drains[i](); } catch (e) {} }
          return;
        }
        var batch = writeWaiters.slice();
        writeWaiters.length = 0;
        doWrite().then(function (result) {
          var seq = (typeof result.seqAtSnapshot === 'number') ? result.seqAtSnapshot : mutSeq;
          if (result.ok) {
            pendingMutations = pendingMutations.filter(function (m) { return m.seq > seq; });
          } else {
            var toRollback = pendingMutations.filter(function (m) { return m.seq <= seq; });
            pendingMutations = pendingMutations.filter(function (m) { return m.seq > seq; });
            rollbackPersist(toRollback, result.error || '持久化失败');
          }
          for (var j = 0; j < batch.length; j++) { try { batch[j](result); } catch (e) {} }
          run();
        }, function (err) {
          /* doWrite never rejects, but stay defensive. */
          var fail = { ok: false, error: errorMessage(err) || '持久化失败' };
          for (var j = 0; j < batch.length; j++) { try { batch[j](fail); } catch (e) {} }
          run();
        });
      }
      run();
    }

    function rollbackEnabledMutation(m) {
      var entry = entriesById[m.id];
      if (!entry) return;
      if (entry.desired !== m.next) return; /* superseded by a newer mutation */
      entry.desired = m.prev === true;
      if (entry.desired) {
        if (entry.available && !entry.active && !entry.starting) startEntry(entry);
      } else {
        stopEntry(entry, { status: 'disabled' });
      }
    }

    function rollbackSettingMutation(m) {
      var entry = entriesById[m.id];
      if (!entry) return;
      if (!sameValue(entry.settings[m.key], m.next)) return; /* superseded */
      if (m.prev && m.prev.had) {
        entry.overrides[m.key] = clone(m.prev.value);
        entry.settings[m.key] = clone(m.prev.effective);
      } else {
        delete entry.overrides[m.key];
        if (hasOwn(entry.defaults, m.key)) entry.settings[m.key] = clone(entry.defaults[m.key]);
        else delete entry.settings[m.key];
      }
      notifySettingsChange(entry, m.key, entry.settings[m.key], { source: 'rollback' });
      emitSettingsEvent(entry, m.key, entry.settings[m.key], 'rollback');
    }

    function rollbackClearSettingsMutation(m) {
      var entry = entriesById[m.id];
      if (!entry) return;
      if (!sameValue(entry.overrides, m.nextOverrides)) return; /* superseded by a newer mutation */
      entry.overrides = clone(m.prevOverrides) || {};
      entry.settings = materializeSettings(entry);
      notifySettingsChange(entry, null, clone(entry.settings), { source: 'rollback' });
      emitSettingsEvent(entry, null, clone(entry.settings), 'rollback');
    }

    function rollbackPersist(mutations, error) {
      baseLogWarn('持久化失败，回滚 ' + mutations.length + ' 项内存变更：' + error);
      for (var i = mutations.length - 1; i >= 0; i--) {
        var m = mutations[i];
        try {
          if (m.kind === 'enabled') rollbackEnabledMutation(m);
          else if (m.kind === 'setting') rollbackSettingMutation(m);
          else if (m.kind === 'settings-clear') rollbackClearSettingsMutation(m);
        } catch (e) { baseLogError('回滚变更失败：' + errorMessage(e)); }
      }
      notify('rollback', { error: error, count: mutations.length });
    }

    function recordMutation(mutation) {
      mutation.seq = ++mutSeq;
      pendingMutations.push(mutation);
      return mutation;
    }

    /* ------------------------------------------------------------------ *
     * Manifest + script loading
     * ------------------------------------------------------------------ */
    function validateModFile(file) {
      if (typeof file !== 'string' || !file) return false;
      if (!MOD_FILE_RE.test(file)) return false;
      if (file.indexOf('..') >= 0 || file.indexOf('\\') >= 0) return false;
      return true;
    }

    /* Returns the normalized image URL, or '' when absent/invalid. Accepted forms:
     *   - data:image/(png|jpeg|jpg|gif|webp|svg+xml)[;params],<printable payload>
     *   - absolute http(s):// URL
     *   - relative path under assets/mods (letters/digits/._-/, no leading slash,
     *     no "..", no backslash, no colon, image extension)
     * Rejects whitespace, control characters, quotes/angle brackets and anything
     * longer than MOD_IMAGE_MAX. */
    function sanitizeModImage(value) {
      if (value === undefined || value === null || value === '') return '';
      if (typeof value !== 'string') return '';
      var s = value.trim();
      if (!s || s.length > MOD_IMAGE_MAX) return '';
      if (/[\u0000-\u001f\u007f]/.test(s)) return '';
      if (s.slice(0, 5).toLowerCase() === 'data:') {
        if (!MOD_IMAGE_DATA_RE.test(s)) return '';
        var comma = s.indexOf(',');
        if (comma < 0 || comma === s.length - 1) return '';
        var payload = s.slice(comma + 1);
        if (!payload) return '';
        if (/[\s"'<>\\]/.test(payload)) return '';
        return s;
      }
      if (s.slice(0, 7).toLowerCase() === 'http://' || s.slice(0, 8).toLowerCase() === 'https://') {
        if (!MOD_IMAGE_HTTP_RE.test(s)) return '';
        return s;
      }
      if (s.charAt(0) === '/' || s.indexOf('..') >= 0 || s.indexOf('\\') >= 0 || s.indexOf('//') >= 0) return '';
      if (s.indexOf(':') >= 0) return '';
      if (!MOD_IMAGE_REL_RE.test(s)) return '';
      if (!MOD_IMAGE_EXT_RE.test(s)) return '';
      return s;
    }

    function normalizeManifest(raw) {
      var out = [];
      if (!Array.isArray(raw)) return out;
      var seen = {};
      for (var i = 0; i < raw.length; i++) {
        var item = raw[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          baseLogWarn('清单第 ' + i + ' 项不是对象，已忽略');
          continue;
        }
        var id = typeof item.id === 'string' ? item.id.trim() : '';
        if (!id || !MOD_ID_RE.test(id)) {
          baseLogWarn('清单第 ' + i + ' 项 id 非法，已忽略：' + String(item.id));
          continue;
        }
        if (seen[id]) { baseLogWarn('清单存在重复 id「' + id + '」，已忽略后一项'); continue; }
        seen[id] = true;

        var file = typeof item.file === 'string' ? item.file.trim() : '';
        file = file.replace(/^\.?\//, '');
        if (file.indexOf('asset/mods/') === 0) file = file.slice('asset/mods/'.length);
        if (file.indexOf('mods/') === 0) file = file.slice('mods/'.length);

        var schema = isPlainObject(item.settingsSchema) ? clone(item.settingsSchema) : {};
        var defaults = isPlainObject(item.settingsDefaults) ? clone(item.settingsDefaults) : {};
        var caps = [];
        if (Array.isArray(item.capabilities)) {
          for (var ci = 0; ci < item.capabilities.length; ci++) {
            var cap = item.capabilities[ci];
            if (typeof cap === 'string' && cap && caps.indexOf(cap) < 0) caps.push(cap);
          }
        }
        var plats = [];
        if (Array.isArray(item.platforms)) {
          for (var pi = 0; pi < item.platforms.length; pi++) {
            var p = item.platforms[pi];
            if (typeof p === 'string' && p && plats.indexOf(p) < 0) plats.push(p);
          }
        }
        if (!plats.length) plats = ['web', 'desktop'];

        var order = (typeof item.order === 'number' && isFinite(item.order)) ? item.order : 100;
        var image = sanitizeModImage(item.image);
        if (item.image !== undefined && item.image !== null && item.image !== '' && !image) {
          baseLogWarn('清单「' + id + '」image 非法或超过 ' + MOD_IMAGE_MAX + ' 字符，已忽略');
        }
        var meta = clone(item) || {};
        meta.id = id;
        meta.file = file;
        meta.name = (typeof item.name === 'string' && item.name) ? item.name : id;
        meta.description = typeof item.description === 'string' ? item.description : '';
        meta.version = typeof item.version === 'string' ? item.version : '';
        meta.author = typeof item.author === 'string' ? item.author : '';
        meta.order = order;
        meta.defaultEnabled = item.defaultEnabled === true;
        meta.capabilities = caps;
        meta.platforms = plats;
        meta.settingsSchema = schema;
        meta.settingsDefaults = defaults;
        meta.hasCustomUi = item.hasCustomUi === true;
        meta.image = image;

        out.push({
          id: id,
          file: file,
          fileValid: validateModFile(file),
          image: image,
          name: meta.name,
          description: meta.description,
          version: meta.version,
          author: meta.author,
          order: order,
          defaultEnabled: meta.defaultEnabled,
          capabilities: caps,
          platforms: plats,
          settingsSchema: schema,
          settingsDefaults: defaults,
          hasCustomUi: meta.hasCustomUi,
          meta: meta,
          index: i
        });
      }
      return out;
    }

    function loadSingleScript(url) {
      if (testLoadScript) {
        return Promise.resolve().then(function () { return testLoadScript(url); });
      }
      var doc = win.document;
      if (!doc || typeof doc.createElement !== 'function') {
        return Promise.reject(new Error('无法加载脚本（缺少 document）：' + url));
      }
      return new Promise(function (resolve, reject) {
        var el;
        try { el = doc.createElement('script'); } catch (e) { reject(e); return; }
        var settled = false;
        var timer = null;
        function cleanup() {
          if (timer !== null && timer !== undefined) { try { nativeClearTimeout(timer); } catch (e) {} timer = null; }
          try { el.onload = null; el.onerror = null; } catch (e2) {}
        }
        function finish(ok, err) {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            if (el.parentNode && typeof el.parentNode.removeChild === 'function') el.parentNode.removeChild(el);
            else if (typeof el.remove === 'function') el.remove();
          } catch (e3) {}
          if (ok) resolve();
          else reject(err || new Error('脚本加载失败：' + url));
        }
        try {
          el.async = true;
          el.src = url;
        } catch (e4) { reject(e4); return; }
        el.onload = function () { finish(true); };
        el.onerror = function () { finish(false, new Error('脚本加载失败：' + url)); };
        timer = nativeSetTimeout(function () { finish(false, new Error('脚本加载超时（' + scriptTimeoutMs + 'ms）：' + url)); }, scriptTimeoutMs);
        var parent = doc.head || doc.documentElement || doc.body;
        if (!parent || typeof parent.appendChild !== 'function') {
          finish(false, new Error('无法挂载 script 标签（缺少 document.head）：' + url));
          return;
        }
        try { parent.appendChild(el); } catch (e5) { finish(false, e5); }
      });
    }

    function loadScriptWithRetry(url) {
      var attempts = 0;
      var maxAttempts = 2;
      function tryOnce() {
        attempts++;
        return loadSingleScript(url).catch(function (err) {
          if (attempts < maxAttempts) {
            baseLogWarn('脚本加载失败，重试一次：' + url + '（' + errorMessage(err) + '）');
            return tryOnce();
          }
          throw err;
        });
      }
      return tryOnce();
    }

    /* Reads the MOD manifest: host scans assets/mods/<id>/mod.json and returns
     * { ok: true, mods: [...] }. A global __DSHWhaleModsManifest array is still
     * honored as an override (used by tests and advanced embedding). */
    function fetchManifestRaw() {
      if (Array.isArray(win.__DSHWhaleModsManifest)) return Promise.resolve(win.__DSHWhaleModsManifest);
      return callApi(MANIFEST_ROUTE, { method: 'GET' }).then(function (res) {
        if (Array.isArray(res)) return res;
        if (res && Array.isArray(res.mods)) return res.mods;
        if (res && Array.isArray(res.manifest)) return res.manifest;
        throw new Error('mods.json 未返回 mods 数组');
      });
    }

    function ensureManifest() {
      if (Array.isArray(win.__DSHWhaleModsManifest)) {
        manifest = normalizeManifest(win.__DSHWhaleModsManifest);
        manifestLoaded = true;
        return Promise.resolve(manifest);
      }
      if (manifestLoaded) return Promise.resolve(manifest);
      if (manifestLoading) return manifestLoading;
      var p = fetchManifestRaw().then(function (raw) {
        manifest = normalizeManifest(raw);
        manifestLoaded = true;
        return manifest;
      }, function (err) {
        manifest = [];
        manifestLoaded = false;
        baseLogWarn('MOD 清单加载失败：' + errorMessage(err));
        throw err;
      });
      manifestLoading = p;
      p.then(function () { if (manifestLoading === p) manifestLoading = null; }, function () { if (manifestLoading === p) manifestLoading = null; });
      return p;
    }

    /* ------------------------------------------------------------------ *
     * Capabilities / settings validation / defaults
     * ------------------------------------------------------------------ */
    function capabilityState(cap) {
      if (cap === 'window') {
        return { ok: !!win, reason: '缺少 window 全局对象' };
      }
      if (cap === 'dom') {
        try {
          if (win.document && typeof win.document.createElement === 'function') return { ok: true, reason: '' };
        } catch (e) {}
        return { ok: false, reason: '当前环境缺少 DOM（document.createElement 不可用）' };
      }
      if (cap === 'host-routes') {
        if (typeof api === 'function' && (typeof deps.api === 'function' || hasFetch())) return { ok: true, reason: '' };
        return { ok: false, reason: '宿主路由 API 不可用（deps.api 缺失）' };
      }
      if (cap === 'storage') {
        return { ok: true, reason: '' };
      }
      if (cap === 'audio') {
        var Ctor = win.AudioContext || win.webkitAudioContext;
        if (typeof Ctor === 'function') return { ok: true, reason: '' };
        return { ok: false, reason: '当前环境不支持 AudioContext（音频能力不可用）' };
      }
      return { ok: false, reason: '未知能力「' + cap + '」（本版不支持）' };
    }

    function evaluateAvailability(entry) {
      var reasons = [];
      var details = [];
      var available = true;

      if (entry.platforms.indexOf(platform) < 0) {
        available = false;
        reasons.push('当前平台（' + platform + '）不在该 MOD 支持的平台列表（' + entry.platforms.join(' / ') + '）中');
      }
      if (!entry.fileValid) {
        available = false;
        reasons.push('清单 file 字段非法（应为 MOD 文件夹内的入口脚本，例如 typing-hands/index.js）');
      }
      for (var i = 0; i < entry.capabilities.length; i++) {
        var cap = entry.capabilities[i];
        var detail = { id: cap, supported: false, available: false, reason: '' };
        if (hasOwn(UNSUPPORTED_CAPABILITIES, cap)) {
          detail.reason = UNSUPPORTED_CAPABILITIES[cap];
        } else if (SUPPORTED_CAPABILITIES.indexOf(cap) < 0) {
          detail.reason = '未知能力「' + cap + '」（本版不支持）';
        } else {
          detail.supported = true;
          var state = capabilityState(cap);
          detail.available = !!state.ok;
          detail.reason = state.ok ? '' : state.reason;
        }
        details.push(detail);
        if (!detail.available) {
          available = false;
          if (detail.reason && reasons.indexOf(detail.reason) < 0) reasons.push(detail.reason);
        }
      }
      return { available: available, reasons: reasons, reason: reasons.join('；'), details: details };
    }

    function computeDefaults(schema, settingsDefaults) {
      var out = {};
      var key;
      if (isPlainObject(settingsDefaults)) {
        for (key in settingsDefaults) if (hasOwn(settingsDefaults, key)) out[key] = clone(settingsDefaults[key]);
      }
      if (isPlainObject(schema)) {
        for (key in schema) {
          if (!hasOwn(schema, key)) continue;
          var def = schema[key];
          if (!hasOwn(out, key) && isPlainObject(def) && def.default !== undefined) out[key] = clone(def.default);
        }
      }
      return out;
    }

    function optionValues(schemaEntry) {
      var raw = null;
      if (isPlainObject(schemaEntry)) {
        if (Array.isArray(schemaEntry.options)) raw = schemaEntry.options;
        else if (Array.isArray(schemaEntry.enum)) raw = schemaEntry.enum;
        else if (Array.isArray(schemaEntry.values)) raw = schemaEntry.values;
      }
      if (!raw) return null;
      var out = [];
      for (var i = 0; i < raw.length; i++) {
        var o = raw[i];
        if (o && typeof o === 'object') out.push(o.value);
        else out.push(o);
      }
      return out;
    }

    function validateSettingValue(schemaEntry, value) {
      if (!isPlainObject(schemaEntry)) return { ok: true, value: clone(value) };
      var type = schemaEntry.type;
      if (type === 'number' || type === 'range') {
        var n = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
        if (typeof n !== 'number' || !isFinite(n)) return { ok: false, error: '需要数字' };
        if (typeof schemaEntry.min === 'number' && n < schemaEntry.min) n = schemaEntry.min;
        if (typeof schemaEntry.max === 'number' && n > schemaEntry.max) n = schemaEntry.max;
        return { ok: true, value: n };
      }
      if (type === 'boolean') {
        if (typeof value === 'boolean') return { ok: true, value: value };
        if (value === 'true' || value === '1' || value === 1) return { ok: true, value: true };
        if (value === 'false' || value === '0' || value === 0) return { ok: true, value: false };
        return { ok: false, error: '需要布尔值' };
      }
      var allowed = optionValues(schemaEntry);
      if (type === 'select' || type === 'enum' || (allowed && type !== 'string' && type !== 'text' && type !== 'textarea')) {
        if (!allowed) return { ok: true, value: clone(value) };
        if (allowed.indexOf(value) >= 0) return { ok: true, value: value };
        if (allowed.indexOf(Number(value)) >= 0) return { ok: true, value: Number(value) };
        if (allowed.indexOf(String(value)) >= 0) return { ok: true, value: String(value) };
        return { ok: false, error: '不在可选值中：' + allowed.join(' / ') };
      }
      if (type === 'string' || type === 'text' || type === 'textarea' || type === undefined) {
        if (typeof value === 'string') return { ok: true, value: value };
        if (typeof value === 'number' || typeof value === 'boolean') return { ok: true, value: String(value) };
        return { ok: false, error: '需要字符串' };
      }
      return { ok: true, value: clone(value) };
    }

    function materializeSettings(entry) {
      var out = clone(entry.defaults) || {};
      for (var key in entry.overrides) {
        if (hasOwn(entry.overrides, key)) out[key] = clone(entry.overrides[key]);
      }
      return out;
    }

    /* ------------------------------------------------------------------ *
     * Entries
     * ------------------------------------------------------------------ */
    function buildEntries() {
      entries = [];
      entriesById = {};
      var sorted = manifest.slice().sort(function (a, b) { return (a.order - b.order) || (a.index - b.index); });
      for (var i = 0; i < sorted.length; i++) {
        var m = sorted[i];
        var entry = {
          id: m.id,
          file: m.file,
          fileValid: m.fileValid === true,
          meta: clone(m.meta),
          image: m.image || '',
          name: m.name,
          description: m.description,
          version: m.version,
          author: m.author,
          order: m.order,
          defaultEnabled: m.defaultEnabled === true,
          capabilities: m.capabilities.slice(),
          platforms: m.platforms.slice(),
          settingsSchema: clone(m.settingsSchema) || {},
          settingsDefaults: clone(m.settingsDefaults) || {},
          hasCustomUi: m.hasCustomUi === true,
          def: defs[m.id] || null,
          desired: false,
          active: false,
          starting: false,
          status: 'disabled',
          lastError: null,
          available: true,
          unavailableReason: '',
          unavailableReasons: [],
          capabilityDetails: [],
          defaults: {},
          overrides: {},
          settings: {},
          settingSubs: [],
          session: null,
          gen: 0,
          startPromise: null,
          scriptLoading: null,
          scriptLoaded: false,
          scriptError: null,
          autoDisablePromise: null
        };
        if (entry.def) entry.hasCustomUi = m.hasCustomUi === true || !!(entry.def && entry.def.renderSettings);

        var avail = evaluateAvailability(entry);
        entry.available = avail.available;
        entry.unavailableReason = avail.reason;
        entry.unavailableReasons = avail.reasons;
        entry.capabilityDetails = avail.details;

        entry.defaults = computeDefaults(entry.settingsSchema, entry.settingsDefaults);
        var persisted = persistedBase.settings[entry.id];
        if (isPlainObject(persisted)) {
          for (var key in persisted) {
            if (!hasOwn(persisted, key)) continue;
            var schemaEntry = (entry.settingsSchema && hasOwn(entry.settingsSchema, key)) ? entry.settingsSchema[key] : null;
            var validated = validateSettingValue(schemaEntry, persisted[key]);
            if (validated.ok) entry.overrides[key] = clone(validated.value);
            else baseLogWarn('持久化设置「' + entry.id + '.' + key + '」无效，已忽略：' + validated.error);
          }
        }
        entry.settings = materializeSettings(entry);

        if (hasOwn(persistedBase.enabled, entry.id)) entry.desired = persistedBase.enabled[entry.id] === true;
        else entry.desired = entry.defaultEnabled === true;

        entry.status = entry.available ? 'disabled' : 'unavailable';
        entries.push(entry);
        entriesById[entry.id] = entry;
      }
      entries.forEach(function (item) {
        if (desktopBlocked(item)) item.desired = false;
      });
    }

    function desktopBlocked(entry) {
      var desktop = entriesById['desktop-mode'];
      return entry.meta.requiresDesktop === true &&
        !(desktop && desktop.available && desktop.desired);
    }

    function stopDesktopDependents(track) {
      entries.forEach(function (item) {
        if (!item.desired || item.meta.requiresDesktop !== true) return;
        item.desired = false;
        if (track) recordMutation({kind:'enabled', id:item.id, prev:true, next:false});
        stopEntry(item, {status:'disabled'});
      });
    }

    function entrySnapshot(entry) {
      var blocked = desktopBlocked(entry);
      return {
        id: entry.id,
        file: entry.file,
        image: entry.image || '',
        name: entry.name,
        description: entry.description,
        version: entry.version,
        author: entry.author,
        order: entry.order,
        defaultEnabled: entry.defaultEnabled === true,
        enabled: entry.desired === true,
        active: entry.active === true,
        starting: entry.starting === true,
        available: entry.available === true && !blocked,
        unavailableReason: blocked ? '请先启用桌面模式' : entry.unavailableReason || '',
        unavailableReasons: blocked ? ['请先启用桌面模式'] : (entry.unavailableReasons || []).slice(),
        status: blocked ? 'unavailable' : entry.status,
        lastError: entry.lastError || null,
        hasCustomUi: entry.hasCustomUi === true,
        capabilities: (entry.capabilities || []).slice(),
        platforms: (entry.platforms || []).slice(),
        capabilityDetails: clone(entry.capabilityDetails || []),
        settingsSchema: clone(entry.settingsSchema) || {},
        settingsDefaults: clone(entry.defaults) || {},
        settings: clone(entry.settings) || {}
      };
    }

    function list() {
      var out = [];
      for (var i = 0; i < entries.length; i++) out.push(entrySnapshot(entries[i]));
      return out;
    }

    function get(id) {
      var entry = entriesById[id];
      return entry ? entrySnapshot(entry) : null;
    }

    function isEnabled(id) {
      var entry = entriesById[id];
      return !!(entry && entry.desired === true);
    }

    /* ------------------------------------------------------------------ *
     * Notification
     * ------------------------------------------------------------------ */
    function notifySettingsChange(entry, key, value, meta) {
      var subs = entry.settingSubs.slice();
      for (var i = 0; i < subs.length; i++) {
        var rec = subs[i];
        if (!rec || typeof rec.fn !== 'function') continue;
        try {
          var r = rec.fn(clone(entry.settings), {
            id: entry.id,
            key: key,
            value: clone(value),
            source: (meta && meta.source) || 'mods'
          });
          if (r && typeof r.then === 'function') {
            r.then(null, function (e) { baseLogError('设置订阅回调异步异常：' + errorMessage(e)); });
          }
        } catch (e) { baseLogError('设置订阅回调异常：' + errorMessage(e)); }
      }
    }

    function emitSettingsEvent(entry, key, value, source) {
      var detail = { scope: 'mods', id: entry.id, key: key, value: clone(value), source: source || 'mods' };
      dispatchWindowEvent('dshw:settings', detail);
      emitBus('settings', detail);
    }

    function notify(type, detail) {
      if (suppressNotify > 0 || disposed) return;
      var snapshot = list();
      var data = { type: type };
      if (detail && typeof detail === 'object') {
        for (var k in detail) if (hasOwn(detail, k)) data[k] = detail[k];
      }
      data.snapshot = snapshot;
      var subs = subscribers.slice();
      for (var i = 0; i < subs.length; i++) {
        try {
          var r = subs[i](snapshot, data);
          if (r && typeof r.then === 'function') {
            r.then(null, function (e) { baseLogError('subscribe 回调异步异常：' + errorMessage(e)); });
          }
        } catch (e) { baseLogError('subscribe 回调异常：' + errorMessage(e)); }
      }
      dispatchWindowEvent('dshw:mods-changed', data);
      emitBus('mods-changed', data);
    }

    function subscribe(fn) {
      if (typeof fn !== 'function') return noop;
      subscribers.push(fn);
      return function unsubscribe() {
        var i = subscribers.indexOf(fn);
        if (i >= 0) subscribers.splice(i, 1);
      };
    }

    /* ------------------------------------------------------------------ *
     * Sessions, timers, listeners, widget proxy, storage, audio
     * ------------------------------------------------------------------ */
    function createSession(entry) {
      return {
        entry: entry,
        disposed: false,
        disposers: [],
        timers: [],
        audio: [],
        ctx: null
      };
    }

    function addSessionDisposer(session, fn) {
      if (typeof fn !== 'function') return noop;
      if (session.disposed) {
        try { fn(); } catch (e) { baseLogError('清理回调异常：' + errorMessage(e)); }
        return noop;
      }
      session.disposers.push(fn);
      return function remove() {
        var i = session.disposers.indexOf(fn);
        if (i >= 0) session.disposers.splice(i, 1);
      };
    }

    function teardownSession(entry, session) {
      if (!session || session.disposed) return;
      session.disposed = true;
      if (entry && Array.isArray(entry.settingSubs)) {
        entry.settingSubs = entry.settingSubs.filter(function (s) { return s.session !== session; });
      }
      var timers = session.timers.slice();
      session.timers.length = 0;
      for (var ti = 0; ti < timers.length; ti++) {
        var t = timers[ti];
        try {
          if (t.kind === 'interval') nativeClearInterval(t.id);
          else if (t.kind === 'raf') nativeCancelRaf(t.id);
          else nativeClearTimeout(t.id);
        } catch (e) {}
      }
      var audios = session.audio.slice();
      session.audio.length = 0;
      for (var ai = 0; ai < audios.length; ai++) {
        var ac = audios[ai];
        try {
          if (ac && typeof ac.close === 'function') {
            var pr = ac.close();
            if (pr && typeof pr.catch === 'function') pr.catch(noop);
          }
        } catch (e2) {}
      }
      var listCopy = session.disposers.slice();
      session.disposers.length = 0;
      for (var i = listCopy.length - 1; i >= 0; i--) {
        try { listCopy[i](); } catch (e3) { baseLogError('清理回调异常：' + errorMessage(e3)); }
      }
      session.ctx = null;
    }

    function trackTimer(session, kind, id) {
      if (id === null || id === undefined) return id;
      var rec = { kind: kind, id: id };
      session.timers.push(rec);
      return id;
    }

    function clearTrackedTimer(session, id) {
      if (id === null || id === undefined) return;
      for (var i = session.timers.length - 1; i >= 0; i--) {
        if (session.timers[i].id === id) {
          var kind = session.timers[i].kind;
          session.timers.splice(i, 1);
          try {
            if (kind === 'interval') nativeClearInterval(id);
            else if (kind === 'raf') nativeCancelRaf(id);
            else nativeClearTimeout(id);
          } catch (e) {}
          return;
        }
      }
      /* Not tracked (already fired or foreign id): clear defensively. */
      try { nativeClearTimeout(id); nativeClearInterval(id); } catch (e2) {}
    }

    function guardCallback(log, label, fn) {
      return function () {
        try {
          var r = fn.apply(this, arguments);
          if (r && typeof r.then === 'function') {
            r.then(null, function (e) { log.error(label + ' 异步异常：' + errorMessage(e)); if (e && e.stack) log.error(e.stack); });
          }
          return r;
        } catch (e) {
          log.error(label + ' 异常：' + errorMessage(e));
          if (e && e.stack) log.error(e.stack);
          return undefined;
        }
      };
    }

    function sessionSetTimeout(session, log, fn, ms, extraArgs) {
      if (session.disposed || typeof fn !== 'function') return null;
      var args = extraArgs || [];
      var wrapped = guardCallback(log, 'setTimeout 回调', function () {
        /* Remove from tracked timers once fired (keeps teardown list small). */
        for (var i = session.timers.length - 1; i >= 0; i--) {
          if (session.timers[i].id === id) { session.timers.splice(i, 1); break; }
        }
        return fn.apply(null, args);
      });
      var id = nativeSetTimeout(wrapped, ms);
      return trackTimer(session, 'timeout', id);
    }

    function sessionSetInterval(session, log, fn, ms) {
      if (session.disposed || typeof fn !== 'function') return null;
      var wrapped = guardCallback(log, 'setInterval 回调', fn);
      var id = nativeSetInterval(wrapped, ms);
      return trackTimer(session, 'interval', id);
    }

    function sessionRaf(session, log, fn) {
      if (session.disposed || typeof fn !== 'function') return null;
      var wrapped = guardCallback(log, 'requestAnimationFrame 回调', fn);
      var id = nativeRaf(wrapped);
      return trackTimer(session, 'raf', id);
    }

    function sessionListen(entry, session, log, target, type, handler, options) {
      if (!target || typeof target.addEventListener !== 'function' || typeof type !== 'string' || !type || typeof handler !== 'function') {
        log.warn('listen 参数无效（需要可 addEventListener 的目标、事件名与处理函数）');
        return noop;
      }
      var wrapped = guardCallback(log, 'DOM 事件「' + type + '」', handler);
      try { target.addEventListener(type, wrapped, options); } catch (e) {
        log.warn('注册事件监听失败：' + errorMessage(e));
        return noop;
      }
      var cleanup = function () {
        try { target.removeEventListener(type, wrapped, options); } catch (e) {}
      };
      addSessionDisposer(session, cleanup);
      return cleanup;
    }

    function createWidgetProxy(entry, log) {
      function callWidget(method, args, fallback) {
        try {
          var kernel = win.__dshWhaleKernel;
          if (!kernel) return fallback;
          var widget = kernel.widget;
          var target = null;
          var fn = null;
          if (widget && typeof widget[method] === 'function') { target = widget; fn = widget[method]; }
          else if (typeof kernel[method] === 'function') { target = kernel; fn = kernel[method]; }
          if (!fn) {
            if (!kernelMissingWarned) {
              kernelMissingWarned = true;
              log.warn('kernel.widget 未就绪（' + method + ' 请求已安全忽略；后续同类告警不再重复）');
            }
            return fallback;
          }
          var r = fn.apply(target, args || []);
          if (r === undefined) {
            if (method.indexOf('trigger') === 0 || method === 'setText') return true;
            return fallback;
          }
          return r;
        } catch (e) {
          log.warn('widget.' + method + ' 调用失败：' + errorMessage(e));
          return fallback;
        }
      }
      return {
        triggerPress: function (opts) { return callWidget('triggerPress', [opts], false); },
        triggerRelease: function (opts) { return callWidget('triggerRelease', [opts], false); },
        playSound: function (opts) { return callWidget('playSound', [opts], false); },
        triggerBeat: function (opts) { return callWidget('triggerBeat', [opts], false); },
        triggerTyping: function (opts) { return callWidget('triggerTyping', [opts], false); },
        setText: function (text) { return callWidget('setText', [text], false); },
        getState: function () { return callWidget('getState', [], null); },
        getRoot: function () { return callWidget('getRoot', [], null); }
      };
    }

    function createModStorage(id, log) {
      var prefix = STORAGE_NS + id + ':';
      var memory = {};
      var backend = null;
      var memoryOnly = true;

      function detectBackend() {
        var cand = null;
        try {
          if (deps.storage && typeof deps.storage.getItem === 'function' && typeof deps.storage.setItem === 'function' && typeof deps.storage.removeItem === 'function') cand = deps.storage;
          else if (win.localStorage && typeof win.localStorage.getItem === 'function' && typeof win.localStorage.setItem === 'function' && typeof win.localStorage.removeItem === 'function') cand = win.localStorage;
        } catch (e) { cand = null; }
        if (!cand) return null;
        try {
          var probe = prefix + '__probe__';
          cand.setItem(probe, '1');
          var got = cand.getItem(probe);
          cand.removeItem(probe);
          return got === '1' ? cand : null;
        } catch (e2) { return null; }
      }
      backend = detectBackend();
      memoryOnly = !backend;
      if (memoryOnly) log.info('localStorage 不可用，MOD 存储使用内存降级');

      function readRaw(key) {
        var k = prefix + key;
        if (!memoryOnly && backend) {
          try {
            var v = backend.getItem(k);
            if (v !== null && v !== undefined) return v;
          } catch (e) {
            memoryOnly = true;
            log.warn('localStorage 读取失败，切换为内存存储：' + errorMessage(e));
          }
        }
        return hasOwn(memory, k) ? memory[k] : null;
      }

      function writeRaw(key, raw) {
        var k = prefix + key;
        memory[k] = raw;
        if (!memoryOnly && backend) {
          try { backend.setItem(k, raw); }
          catch (e) {
            memoryOnly = true;
            log.warn('localStorage 写入失败，保留内存存储：' + errorMessage(e));
          }
        }
      }

      function removeRaw(key) {
        var k = prefix + key;
        delete memory[k];
        if (backend) {
          try { backend.removeItem(k); } catch (e) {}
        }
      }

      function allKeys() {
        var seen = {};
        var out = [];
        var k;
        for (k in memory) {
          if (hasOwn(memory, k) && k.indexOf(prefix) === 0) {
            var suffix = k.slice(prefix.length);
            if (suffix !== '__probe__' && !seen[suffix]) { seen[suffix] = true; out.push(suffix); }
          }
        }
        if (!memoryOnly && backend) {
          try {
            if (typeof backend.length === 'number' && typeof backend.key === 'function') {
              for (var i = 0; i < backend.length; i++) {
                var bk = backend.key(i);
                if (typeof bk === 'string' && bk.indexOf(prefix) === 0) {
                  var s2 = bk.slice(prefix.length);
                  if (s2 !== '__probe__' && !seen[s2]) { seen[s2] = true; out.push(s2); }
                }
              }
            }
          } catch (e) {}
        }
        return out;
      }

      return {
        get: function (key, fallback) {
          var raw = readRaw(String(key));
          if (raw === null || raw === undefined) return fallback;
          try { return JSON.parse(raw); } catch (e) { return raw; }
        },
        set: function (key, value) {
          var raw;
          try { raw = JSON.stringify(value === undefined ? null : value); } catch (e) { raw = String(value); }
          writeRaw(String(key), raw);
          return value;
        },
        remove: function (key) { removeRaw(String(key)); },
        clear: function () {
          var keys = allKeys();
          for (var i = 0; i < keys.length; i++) removeRaw(keys[i]);
        },
        keys: function () { return allKeys(); }
      };
    }

    function createAudioApi(session, log) {
      function getCtor() {
        var Ctor = win.AudioContext || win.webkitAudioContext || null;
        return typeof Ctor === 'function' ? Ctor : null;
      }
      function makeContext() {
        var Ctor = getCtor();
        if (!Ctor) { log.warn('当前环境不支持 AudioContext'); return null; }
        try {
          var ac = new Ctor();
          session.audio.push(ac);
          return ac;
        } catch (e) { log.warn('创建 AudioContext 失败：' + errorMessage(e)); return null; }
      }
      function closeOne(ac) {
        if (!ac) return;
        var idx = session.audio.indexOf(ac);
        if (idx >= 0) session.audio.splice(idx, 1);
        try {
          if (typeof ac.close === 'function') {
            var r = ac.close();
            if (r && typeof r.catch === 'function') r.catch(noop);
          }
        } catch (e) {}
      }
      function closeAll() {
        var copy = session.audio.slice();
        for (var i = 0; i < copy.length; i++) closeOne(copy[i]);
      }
      return {
        isAvailable: function () { return !!getCtor(); },
        create: function () { return makeContext(); },
        get: function () {
          for (var i = 0; i < session.audio.length; i++) {
            var ac = session.audio[i];
            if (ac && ac.state !== 'closed') return ac;
          }
          return makeContext();
        },
        close: function (ac) {
          if (ac) closeOne(ac);
          else closeAll();
        },
        closeAll: closeAll
      };
    }

    /* ------------------------------------------------------------------ *
     * ctx.host.request — only /dsh-whale/ relative paths
     * ------------------------------------------------------------------ */
    function normalizeHostPath(path) {
      if (typeof path !== 'string') throw new Error('host.request 需要字符串路径');
      var p = path.trim();
      if (!p) throw new Error('host.request 路径不能为空');
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p) || p.indexOf('//') === 0) {
        throw new Error('host.request 只允许 /dsh-whale/ 下的相对路径（禁止外部 URL）：' + path);
      }
      p = p.replace(/^\/+/, '');
      if (p.indexOf(ROUTE_PREFIX) !== 0) {
        throw new Error('host.request 只允许 /dsh-whale/ 下的相对路径：' + path);
      }
      p = p.slice(ROUTE_PREFIX.length);
      var decoded = p;
      try { decoded = decodeURIComponent(p); } catch (e) {}
      if (!p || p.indexOf('\\') >= 0 || p.indexOf('..') >= 0 || decoded.indexOf('\\') >= 0 || decoded.indexOf('..') >= 0) {
        throw new Error('host.request 路径非法（禁止目录穿越或空路径）：' + path);
      }
      return p;
    }

    function hostRequest(path, opts) {
      var rel;
      try { rel = normalizeHostPath(path); } catch (e) { return Promise.reject(e); }
      opts = opts || {};
      var req = { method: (typeof opts.method === 'string' && opts.method) ? opts.method.toUpperCase() : 'GET' };
      if (opts.body !== undefined) req.body = opts.body;
      return callApi(rel, req);
    }

    /* ------------------------------------------------------------------ *
     * ctx.ui helpers: renderSettings / schemaForm / mountOverlay
     * ------------------------------------------------------------------ */
    function isElementLike(node) {
      return !!(node && typeof node === 'object' && typeof node.appendChild === 'function');
    }

    /* A container is "usable" unless it is a zero-size static box (e.g. the client's
     * 0x0 position:static host div): appending an in-flow element there would be
     * invisible, so we prefer the kernel root's parent (document body/app root) when
     * available. Without layout info (tests / non-browser), accept the container. */
    function overlayContainerIsUsable(node) {
      if (!isElementLike(node)) return false;
      try {
        var cs = null;
        try { if (typeof win.getComputedStyle === 'function') cs = win.getComputedStyle(node); } catch (e0) {}
        if (cs && cs.position && cs.position !== 'static') return true;
        var w = 0, h = 0, hasLayout = false;
        if (typeof node.getBoundingClientRect === 'function') {
          var r = node.getBoundingClientRect();
          if (r) { w = r.width || 0; h = r.height || 0; hasLayout = true; }
        } else if (typeof node.offsetWidth === 'number' || typeof node.offsetHeight === 'number') {
          w = node.offsetWidth || 0; h = node.offsetHeight || 0; hasLayout = true;
        }
        if (!hasLayout) return true;
        return w > 0 || h > 0;
      } catch (e1) {
        return true;
      }
    }

    function resolveOverlayContainer() {
      var candidates = [];
      try {
        var ov = win.__dshWhaleOverlay;
        if (ov) {
          var c = null;
          if (typeof ov.getContainer === 'function') c = ov.getContainer();
          else if (typeof ov === 'function') c = ov();
          else if (isElementLike(ov)) c = ov;
          if (isElementLike(c)) candidates.push(c);
          if (typeof ov.getRoot === 'function') {
            var r = ov.getRoot();
            if (isElementLike(r)) candidates.push(r);
          }
        }
      } catch (e) {}
      try {
        var kernel = win.__dshWhaleKernel;
        var rootEl = null;
        if (kernel) {
          if (kernel.widget && typeof kernel.widget.getRoot === 'function') rootEl = kernel.widget.getRoot();
          else if (typeof kernel.getRoot === 'function') rootEl = kernel.getRoot();
        }
        if (isElementLike(rootEl)) {
          if (isElementLike(rootEl.parentElement)) candidates.push(rootEl.parentElement);
          if (isElementLike(rootEl.parentNode)) candidates.push(rootEl.parentNode);
        }
      } catch (e2) {}
      for (var i = 0; i < candidates.length; i++) {
        if (overlayContainerIsUsable(candidates[i])) return candidates[i];
      }
      if (candidates.length) return candidates[0];
      return null;
    }

    function mountOverlayElement(entry, session, element, opts, log) {
      if (!isElementLike(element)) { log.warn('mountOverlay 需要可挂载的 DOM 元素'); return null; }
      var container = resolveOverlayContainer();
      if (!container) {
        log.warn('mountOverlay 不可用：未找到挂载容器（__dshWhaleOverlay.getContainer() 与 kernel getRoot().parentElement 均不可用）');
        return null;
      }
      var layer = (opts && typeof opts === 'object' && opts.layer) ? opts.layer : (typeof opts === 'string' ? opts : 'overlay');
      try {
        if (typeof element.setAttribute === 'function') {
          element.setAttribute('data-dshw-mod', entry.id);
          element.setAttribute('data-dshw-mod-layer', String(layer));
        }
        container.appendChild(element);
        /* The client's overlay host is a 0x0 static div; make sure a plain MOD
         * element is visible even if the MOD did not set position:fixed itself. */
        try {
          var ecs = null;
          try { if (typeof win.getComputedStyle === 'function') ecs = win.getComputedStyle(element); } catch (e3) {}
          if (!ecs || !ecs.position || ecs.position === 'static') {
            if (element.style && (!element.style.position || element.style.position === 'static')) element.style.position = 'fixed';
          }
        } catch (e4) {}
      } catch (e) {
        log.warn('mountOverlay 挂载失败：' + errorMessage(e));
        return null;
      }
      var done = false;
      var dispose = function () {
        if (done) return;
        done = true;
        try {
          if (element.parentNode && typeof element.parentNode.removeChild === 'function') element.parentNode.removeChild(element);
          else if (typeof element.remove === 'function') element.remove();
        } catch (e2) {}
      };
      addSessionDisposer(session, dispose);
      return dispose;
    }

    function getDocFor(container) {
      try { if (container && container.ownerDocument) return container.ownerDocument; } catch (e) {}
      try { if (win.document) return win.document; } catch (e2) {}
      return null;
    }

    function buildSchemaForm(entry, session, ctx, container, opts, log) {
      if (!isElementLike(container)) { log.warn('schemaForm 需要可挂载的 DOM 元素'); return null; }
      var doc = getDocFor(container);
      if (!doc || typeof doc.createElement !== 'function') { log.warn('schemaForm 不可用：缺少 document'); return null; }
      opts = opts || {};
      var schema = entry.settingsSchema || {};
      var keys = Object.keys(schema);
      var rootEl = doc.createElement('div');
      rootEl.className = 'dshw-mod-schema-form';
      if (typeof rootEl.setAttribute === 'function') rootEl.setAttribute('data-dshw-mod-form', entry.id);
      var controls = [];

      function rowFor(labelText, control, key) {
        var row = doc.createElement('div');
        row.className = 'dshw-mod-schema-row';
        if (typeof row.setAttribute === 'function') row.setAttribute('data-dshw-setting', key);
        var label = doc.createElement('label');
        label.className = 'dshw-mod-schema-label';
        label.textContent = labelText;
        if (typeof label.setAttribute === 'function' && control && control.id) label.setAttribute('for', control.id);
        row.appendChild(label);
        row.appendChild(control);
        return row;
      }

      for (var i = 0; i < keys.length; i++) {
        (function (key) {
          var def = schema[key] || {};
          var labelText = (typeof def.label === 'string' && def.label) ? def.label : key;
          var current = entry.settings[key];
          var type = def.type || (typeof current === 'boolean' ? 'boolean' : 'string');
          var control;
          var getValue;
          var setValue;
          if (type === 'boolean') {
            control = doc.createElement('input');
            control.type = 'checkbox';
            control.checked = current === true;
            getValue = function () { return control.checked === true; };
            setValue = function (v) { control.checked = v === true; };
            control.addEventListener('change', function () { ctx.settings.set(key, getValue()); });
          } else if (type === 'number' || type === 'range') {
            control = doc.createElement('input');
            var useRange = type === 'range' || (typeof def.min === 'number' && typeof def.max === 'number');
            control.type = useRange ? 'range' : 'number';
            if (typeof def.min === 'number') control.min = String(def.min);
            if (typeof def.max === 'number') control.max = String(def.max);
            if (typeof def.step === 'number') control.step = String(def.step);
            var num = Number(current);
            control.value = isFinite(num) ? String(num) : '';
            getValue = function () { var n = Number(control.value); return isFinite(n) ? n : undefined; };
            setValue = function (v) { control.value = (v === undefined || v === null) ? '' : String(v); };
            var onNum = function () { var v = getValue(); if (v !== undefined) ctx.settings.set(key, v); };
            control.addEventListener(useRange ? 'input' : 'change', onNum);
          } else if (type === 'select' || type === 'enum' || Array.isArray(def.options) || Array.isArray(def.enum)) {
            control = doc.createElement('select');
            var rawOpts = Array.isArray(def.options) ? def.options : (Array.isArray(def.enum) ? def.enum : (Array.isArray(def.values) ? def.values : []));
            var vals = [];
            for (var oi = 0; oi < rawOpts.length; oi++) {
              var o = rawOpts[oi];
              var val = (o && typeof o === 'object') ? o.value : o;
              var lab = (o && typeof o === 'object') ? (o.label !== undefined ? o.label : String(o.value)) : String(o);
              vals.push(val);
              var optEl = doc.createElement('option');
              optEl.value = String(oi);
              optEl.textContent = lab;
              control.appendChild(optEl);
              if (sameValue(val, current)) control.value = String(oi);
            }
            getValue = function () {
              var idx = Number(control.value);
              return (isFinite(idx) && idx >= 0 && idx < vals.length) ? vals[idx] : undefined;
            };
            setValue = function (v) {
              for (var k = 0; k < vals.length; k++) {
                if (sameValue(vals[k], v)) { control.value = String(k); return; }
              }
            };
            control.addEventListener('change', function () {
              var v = getValue();
              if (v !== undefined) ctx.settings.set(key, v);
            });
          } else if (type === 'textarea' || def.multiline === true) {
            control = doc.createElement('textarea');
            control.value = current === undefined || current === null ? '' : String(current);
            getValue = function () { return String(control.value); };
            setValue = function (v) { control.value = v === undefined || v === null ? '' : String(v); };
            control.addEventListener('change', function () { ctx.settings.set(key, getValue()); });
          } else {
            control = doc.createElement('input');
            control.type = 'text';
            control.value = current === undefined || current === null ? '' : String(current);
            getValue = function () { return String(control.value); };
            setValue = function (v) { control.value = v === undefined || v === null ? '' : String(v); };
            control.addEventListener('change', function () { ctx.settings.set(key, getValue()); });
          }
          control.className = (control.className ? control.className + ' ' : '') + 'dshw-mod-schema-control';
          if (typeof control.setAttribute === 'function') {
            control.setAttribute('data-dshw-setting-input', key);
            if (!control.id) control.id = 'dshw-setting-' + entry.id + '-' + key;
          }
          rootEl.appendChild(rowFor(labelText, control, key));
          controls.push({ key: key, setValue: setValue, control: control });
        })(keys[i]);
      }

      container.appendChild(rootEl);
      var unsub = ctx.settings.subscribe(function (values) {
        for (var c = 0; c < controls.length; c++) {
          var rec = controls[c];
          try {
            var active = doc.activeElement;
            if (active && active === rec.control) continue;
            if (hasOwn(values, rec.key)) rec.setValue(values[rec.key]);
          } catch (e) {}
        }
      });
      var disposed = false;
      var dispose = function () {
        if (disposed) return;
        disposed = true;
        try { unsub(); } catch (e) {}
        try {
          if (rootEl.parentNode && typeof rootEl.parentNode.removeChild === 'function') rootEl.parentNode.removeChild(rootEl);
          else if (typeof rootEl.remove === 'function') rootEl.remove();
        } catch (e2) {}
      };
      var wrapped = onceFn(dispose);
      addSessionDisposer(session, wrapped);
      return wrapped;
    }

    function invokeRenderSettings(entry, ctx, container, log) {
      if (!entry.def || typeof entry.def.renderSettings !== 'function') return null;
      if (!isElementLike(container)) { log.warn('renderSettings 需要可挂载的 DOM 元素'); return null; }
      try {
        var d = entry.def.renderSettings(container, ctx);
        if (typeof d === 'function') return d;
        if (d && typeof d.dispose === 'function') return function () { d.dispose(); };
        return null;
      } catch (e) {
        log.error('renderSettings 异常：' + errorMessage(e));
        if (e && e.stack) log.error(e.stack);
        return null;
      }
    }

    function createContext(entry, session) {
      var id = entry.id;
      var log = logFor(id);
      var ctxRef = { ctx: null };
      var storage = createModStorage(id, log);
      var ctx = {
        id: id,
        meta: clone(entry.meta),
        platform: platform,
        widget: createWidgetProxy(entry, log),
        on: function (event, handler) { return ctxOn(entry, session, log, event, handler); },
        host: { request: function (path, opts) { return hostRequest(path, opts); } },
        settings: createSettingsApi(entry, session, log),
        ui: {
          renderSettings: function (container) {
            var d = invokeRenderSettings(entry, ctxRef.ctx, container, log);
            if (!d) return null;
            var wrapped = onceFn(d);
            addSessionDisposer(session, wrapped);
            return wrapped;
          },
          schemaForm: function (container, opts) { return buildSchemaForm(entry, session, ctxRef.ctx, container, opts, log); },
          mountOverlay: function (element, opts) { return mountOverlayElement(entry, session, element, opts, log); }
        },
        audio: createAudioApi(session, log),
        storage: storage,
        log: log,
        onDispose: function (fn) { return addSessionDisposer(session, fn); },
        setTimeout: function (fn, ms) { return sessionSetTimeout(session, log, fn, ms, Array.prototype.slice.call(arguments, 2)); },
        clearTimeout: function (t) { clearTrackedTimer(session, t); },
        setInterval: function (fn, ms) { return sessionSetInterval(session, log, fn, ms); },
        clearInterval: function (t) { clearTrackedTimer(session, t); },
        requestAnimationFrame: function (fn) { return sessionRaf(session, log, fn); },
        cancelAnimationFrame: function (t) { clearTrackedTimer(session, t); },
        listen: function (target, type, handler, options) { return sessionListen(entry, session, log, target, type, handler, options); },
        onWindow: function (type, handler, options) { return sessionListen(entry, session, log, win, type, handler, options); },
        onDocument: function (type, handler, options) { return sessionListen(entry, session, log, win.document, type, handler, options); }
      };
      ctxRef.ctx = ctx;
      return ctx;
    }

    function createSettingsApi(entry, session, log) {
      return {
        get: function (key) {
          if (key === undefined || key === null) return clone(entry.settings);
          if (!hasOwn(entry.settings, key)) return undefined;
          return clone(entry.settings[key]);
        },
        all: function () { return clone(entry.settings); },
        set: function (key, value) { return applySetting(entry, key, value, { source: 'ctx' }); },
        subscribe: function (fn) {
          if (typeof fn !== 'function') return noop;
          var rec = { fn: fn, session: session };
          entry.settingSubs.push(rec);
          var off = function () {
            var i = entry.settingSubs.indexOf(rec);
            if (i >= 0) entry.settingSubs.splice(i, 1);
          };
          addSessionDisposer(session, off);
          return off;
        }
      };
    }

    function ctxOn(entry, session, log, event, handler) {
      if (typeof event !== 'string' || !event) { log.warn('on 需要非空事件名'); return noop; }
      if (typeof handler !== 'function') { log.warn('on 需要处理函数'); return noop; }
      var active = true;
      var wrapped = function () {
        if (!active || session.disposed) return;
        try {
          var r = handler.apply(null, arguments);
          if (r && typeof r.then === 'function') {
            r.then(null, function (e) {
              log.error('事件「' + event + '」处理器异步异常：' + errorMessage(e));
              if (e && e.stack) log.error(e.stack);
            });
          }
        } catch (e) {
          log.error('事件「' + event + '」处理器异常：' + errorMessage(e));
          if (e && e.stack) log.error(e.stack);
        }
      };
      var off = null;
      try { off = bus.on(event, wrapped); } catch (e) { log.error('订阅事件失败：' + errorMessage(e)); }
      var cleaned = false;
      function cleanup() {
        if (cleaned) return;
        cleaned = true;
        active = false;
        try { if (typeof off === 'function') off(); } catch (e) {}
        try { if (typeof bus.off === 'function') bus.off(event, wrapped); } catch (e) {}
        try { if (typeof bus.removeListener === 'function') bus.removeListener(event, wrapped); } catch (e) {}
      }
      addSessionDisposer(session, cleanup);
      return cleanup;
    }

    /* ------------------------------------------------------------------ *
     * Setting mutation
     * ------------------------------------------------------------------ */
    function applySetting(entry, key, value, opts) {
      var log = logFor(entry.id);
      if (typeof key !== 'string' || !key) {
        log.warn('设置键必须是非空字符串');
        return Promise.resolve({ ok: false, id: entry.id, key: key, error: '设置键必须是非空字符串' });
      }
      var schemaEntry = (entry.settingsSchema && hasOwn(entry.settingsSchema, key)) ? entry.settingsSchema[key] : null;
      var validated = validateSettingValue(schemaEntry, value);
      if (!validated.ok) {
        log.warn('设置「' + key + '」校验失败：' + validated.error);
        return Promise.resolve({ ok: false, id: entry.id, key: key, error: validated.error });
      }
      var next = validated.value;
      var source = (opts && opts.source) || 'runtime';
      var hadOverride = hasOwn(entry.overrides, key);
      if (hadOverride && sameValue(entry.overrides[key], next)) {
        return Promise.resolve({ ok: true, id: entry.id, key: key, value: clone(entry.settings[key]), changed: false });
      }
      var prevEffective = hasOwn(entry.settings, key) ? clone(entry.settings[key]) : undefined;
      var prevOverride = hadOverride ? clone(entry.overrides[key]) : undefined;
      recordMutation({
        kind: 'setting',
        id: entry.id,
        key: key,
        next: next,
        prev: { had: hadOverride, value: prevOverride, effective: prevEffective }
      });
      entry.overrides[key] = clone(next);
      entry.settings[key] = clone(next);
      var persistP = enqueuePersist();
      notifySettingsChange(entry, key, next, { source: source });
      emitSettingsEvent(entry, key, next, source);
      notify('settings', { id: entry.id, key: key, value: clone(next) });
      return persistP.then(function (w) {
        if (w && w.ok) return { ok: true, id: entry.id, key: key, value: clone(entry.settings[key]), changed: true };
        return { ok: false, id: entry.id, key: key, error: (w && w.error) || '持久化失败', rolledBack: true, value: clone(entry.settings[key]) };
      });
    }

    function updateSetting(id, key, value) {
      var entry = entriesById[id];
      if (!entry) {
        baseLogWarn('updateSetting：未知 MOD「' + id + '」');
        return Promise.resolve({ ok: false, id: id, key: key, error: '未知 MOD：' + id });
      }
      return applySetting(entry, key, value, { source: 'runtime' });
    }

    /* Clear a MOD's persisted settings (overrides) back to schema/default values.
     * Resolves { ok:true, id, changed, cleared:true, keys, settings } or
     * { ok:false, id, error, rolledBack? }. Unknown ids resolve { ok:false } without throwing. */
    function clearSettings(id) {
      var entry = entriesById[id];
      if (!entry) {
        baseLogWarn('clearSettings：未知 MOD「' + id + '」');
        return Promise.resolve({ ok: false, id: id, error: '未知 MOD：' + id });
      }
      var prevOverrides = clone(entry.overrides) || {};
      var keys = Object.keys(prevOverrides);
      if (!keys.length) {
        entry.overrides = {};
        entry.settings = materializeSettings(entry);
        return Promise.resolve({ ok: true, id: entry.id, changed: false, cleared: true, keys: [] });
      }
      var nextOverrides = {};
      recordMutation({ kind: 'settings-clear', id: entry.id, prevOverrides: prevOverrides, nextOverrides: nextOverrides });
      entry.overrides = nextOverrides;
      entry.settings = materializeSettings(entry);
      var persistP = enqueuePersist();
      /* Aggregate notifications: ctx.settings.subscribe gets the full reset values
       * with meta { key: null, value: full, source: 'clear' }; the window
       * `dshw:settings` / eventBus `settings` event mirrors that; runtime.subscribe
       * gets { type: 'settings', id, cleared: true, keys, settings }. */
      notifySettingsChange(entry, null, clone(entry.settings), { source: 'clear' });
      emitSettingsEvent(entry, null, clone(entry.settings), 'clear');
      notify('settings', { id: entry.id, cleared: true, keys: keys.slice(), settings: clone(entry.settings) });
      return persistP.then(function (w) {
        if (w && w.ok) {
          return { ok: true, id: entry.id, changed: true, cleared: true, keys: keys.slice(), settings: clone(entry.settings) };
        }
        return { ok: false, id: entry.id, error: (w && w.error) || '持久化失败', rolledBack: true, keys: keys.slice(), settings: clone(entry.settings) };
      });
    }

    /* ------------------------------------------------------------------ *
     * Enable / disable / start / stop
     * ------------------------------------------------------------------ */
    function ensureModScript(entry) {
      if (entry.def) return Promise.resolve(entry.def);
      if (!entry.available) return Promise.reject(new Error(entry.unavailableReason || 'MOD 不可用'));
      if (entry.scriptLoading) return entry.scriptLoading;
      var url = base + MOD_SCRIPT_PREFIX + entry.file;
      var p = loadScriptWithRetry(url).then(function () {
        if (!defs[entry.id]) throw new Error('MOD 脚本已加载但未调用 define(\'' + entry.id + '\')');
        entry.def = defs[entry.id];
        entry.scriptLoaded = true;
        entry.scriptError = null;
        entry.hasCustomUi = entry.meta.hasCustomUi === true || !!(entry.def && entry.def.renderSettings);
        return entry.def;
      }, function (err) {
        entry.scriptError = errorMessage(err);
        entry.scriptLoaded = false;
        throw err;
      });
      entry.scriptLoading = p;
      p.then(function () { if (entry.scriptLoading === p) entry.scriptLoading = null; }, function () { if (entry.scriptLoading === p) entry.scriptLoading = null; });
      return p;
    }

    function startEntry(entry) {
      if (entry.startPromise) return entry.startPromise;
      if (!entry.available) { entry.status = 'unavailable'; return Promise.resolve(); }
      if (entry.active) return Promise.resolve();
      entry.starting = true;
      entry.status = 'starting';
      entry.lastError = null;
      var gen = ++entry.gen;
      var session = null;

      var p = (async function () {
        try {
          await ensureModScript(entry);
          if (disposed || entry.gen !== gen || entry.desired !== true) {
            if (entry.gen === gen) {
              entry.starting = false;
              entry.active = false;
              entry.status = entry.available ? 'disabled' : 'unavailable';
            }
            return;
          }
          session = createSession(entry);
          entry.session = session;
          var ctx = createContext(entry, session);
          session.ctx = ctx;

          var ret;
          try {
            ret = entry.def.setup(ctx);
          } catch (setupErr) {
            throw wrapSetupError(setupErr);
          }
          if (ret && typeof ret.then === 'function') {
            try {
              ret = await ret;
            } catch (setupErr2) {
              throw wrapSetupError(setupErr2);
            }
          }
          var disposeFn = null;
          if (typeof ret === 'function') disposeFn = ret;
          else if (ret && typeof ret.dispose === 'function') disposeFn = function () { ret.dispose(); };

          if (disposed || entry.gen !== gen || entry.desired !== true || session.disposed) {
            if (disposeFn) { try { disposeFn(); } catch (e) {} }
            if (entry.session === session) entry.session = null;
            teardownSession(entry, session);
            if (entry.gen === gen) {
              entry.starting = false;
              entry.active = false;
              entry.status = entry.available ? 'disabled' : 'unavailable';
            }
            return;
          }
          if (disposeFn) addSessionDisposer(session, disposeFn);

          entry.active = true;
          entry.starting = false;
          entry.status = 'active';
          entry.lastError = null;
          entry.startPromise = null;
          notify('status', { id: entry.id, status: 'active', active: true, enabled: true });
        } catch (err) {
          var msg = errorMessage(err) || '未知错误';
          if (session) {
            if (entry.session === session) entry.session = null;
            teardownSession(entry, session);
          }
          if (disposed || entry.gen !== gen) return;
          if (entry.session && entry.session !== session) {
            /* A different session is active (should not happen); avoid touching it. */
          }
          entry.active = false;
          entry.starting = false;
          entry.status = 'error';
          entry.lastError = msg;
          entry.startPromise = null;
          var log = logFor(entry.id);
          log.error('MOD 初始化失败，已自动禁用：' + msg);
          if (err && err.stack) log.error(err.stack);

          /* Auto-disable in memory so a throwing setup never leaves a half-live MOD.
           * Persist the disabled state best-effort (not rollback-tracked). */
          var wasDesired = entry.desired === true;
          entry.desired = false;
          if (entry.id === 'desktop-mode') stopDesktopDependents(false);
          if (wasDesired) {
            try {
              entry.autoDisablePromise = enqueuePersist();
              entry.autoDisablePromise.then(null, function () {});
            } catch (e) { entry.autoDisablePromise = null; }
          }
          notify('status', { id: entry.id, status: 'error', active: false, enabled: false, error: msg });
        }
      })();
      entry.startPromise = p;
      return p;
    }

    function wrapSetupError(err) {
      var msg = errorMessage(err) || '未知错误';
      var wrapped = new Error('setup 抛出异常：' + msg);
      try { wrapped.cause = err; } catch (e) {}
      return wrapped;
    }

    function stopEntry(entry, opts) {
      entry.gen = (entry.gen || 0) + 1;
      if (entry.session) {
        var session = entry.session;
        entry.session = null;
        teardownSession(entry, session);
      }
      entry.active = false;
      entry.starting = false;
      entry.startPromise = null;
      entry.autoDisablePromise = null;
      entry.status = entry.available ? ((opts && opts.status) || 'disabled') : 'unavailable';
    }

    function waitForAutoDisable(entry) {
      var p = entry.autoDisablePromise;
      if (!p || typeof p.then !== 'function') return Promise.resolve();
      return p.then(function () {}, function () {});
    }

    function setEnabled(id, bool) {
      bool = !!bool;
      var entry = entriesById[id];
      if (!entry) {
        baseLogWarn('setEnabled：未知 MOD「' + id + '」');
        return Promise.resolve({ ok: false, id: id, error: '未知 MOD：' + id });
      }
      if (bool && desktopBlocked(entry)) {
        return Promise.resolve({ok:false,id:id,enabled:false,available:false,error:'请先启用桌面模式'});
      }
      if (bool && !entry.available) {
        var reason = entry.unavailableReason || '当前环境不支持该 MOD';
        baseLogWarn('拒绝启用不可用 MOD「' + id + '」：' + reason);
        return Promise.resolve({ ok: false, id: id, enabled: entry.desired === true, available: false, status: entry.status, error: reason });
      }
      if (entry.desired === bool) {
        return Promise.resolve({ ok: true, id: id, enabled: entry.desired === true, active: entry.active === true, status: entry.status, changed: false });
      }

      // Record dependents first so a failed write restores the parent first.
      if (!bool && id === 'desktop-mode') stopDesktopDependents(true);
      var prev = entry.desired;
      entry.desired = bool;
      if (bool) entry.lastError = null;
      recordMutation({ kind: 'enabled', id: id, prev: prev, next: bool });
      var persistP = enqueuePersist();
      var startP;
      if (bool) {
        startP = startEntry(entry);
        notify('enabled', { id: id, enabled: true, status: entry.status });
      } else {
        stopEntry(entry, { status: 'disabled' });
        notify('enabled', { id: id, enabled: false, status: entry.status });
        startP = Promise.resolve();
      }
      return Promise.all([startP, persistP]).then(function (res) {
        var w = res[1] || { ok: true };
        if (!w.ok) {
          return {
            ok: false,
            id: id,
            enabled: entry.desired === true,
            active: entry.active === true,
            status: entry.status,
            error: w.error || '持久化失败',
            rolledBack: true
          };
        }
        if (bool) {
          if (entry.status === 'error' || entry.desired !== true) {
            return waitForAutoDisable(entry).then(function () {
              return {
                ok: false,
                id: id,
                enabled: entry.desired === true,
                active: entry.active === true,
                status: entry.status,
                error: entry.lastError || 'MOD 初始化失败',
                autoDisabled: entry.desired !== true
              };
            });
          }
          return { ok: true, id: id, enabled: true, active: entry.active === true, status: entry.status, changed: true };
        }
        return { ok: true, id: id, enabled: false, active: false, status: entry.status, changed: true };
      });
    }

    /* ------------------------------------------------------------------ *
     * Registry: define / mountSettings
     * ------------------------------------------------------------------ */
    function define(id, def) {
      if (typeof id !== 'string' || !MOD_ID_RE.test(id)) {
        baseLogError('define：MOD id 非法：' + String(id));
        return false;
      }
      if (!def || typeof def !== 'object' || typeof def.setup !== 'function') {
        baseLogError('define「' + id + '」：缺少 setup(ctx) 函数');
        return false;
      }
      if (manifestLoaded) {
        var found = null;
        for (var i = 0; i < manifest.length; i++) { if (manifest[i].id === id) { found = manifest[i]; break; } }
        if (!found) {
          baseLogError('define「' + id + '」：清单中不存在该 MOD，已忽略');
          return false;
        }
      }
      var record = {
        id: id,
        setup: def.setup,
        renderSettings: typeof def.renderSettings === 'function' ? def.renderSettings : null
      };
      defs[id] = record;
      var entry = entriesById[id];
      if (entry) {
        entry.def = record;
        entry.hasCustomUi = entry.meta.hasCustomUi === true || !!record.renderSettings;
      }
      return true;
    }

    function mountSettings(id, container) {
      var entry = entriesById[id];
      if (!entry) {
        baseLogWarn('mountSettings：未知 MOD「' + id + '」');
        return null;
      }
      if (!isElementLike(container)) {
        baseLogWarn('mountSettings：container 不是可挂载的 DOM 元素');
        return null;
      }
      var log = logFor(id);
      var uiSession = createSession(entry);
      var disposed = false;
      var mounted = false;
      var inner = null;
      /* 容器在挂载前已有的直接子节点：卸载时只移除 MOD 新加的那些，
       * 这样即使 renderSettings 忘了移除自己的 DOM，mountSettings 返回的
       * dispose 也能把 UI 清干净，同时不误删 settings-dev 预先放入的内容。 */
      var baselineChildren = [];
      try {
        var baselineKids = container.children || container.childNodes || [];
        for (var bi = 0; bi < baselineKids.length; bi++) baselineChildren.push(baselineKids[bi]);
      } catch (eBase) {}

      function cleanup() {
        if (disposed) return;
        disposed = true;
        if (inner) {
          var f = inner;
          inner = null;
          try { f(); } catch (e) { log.error('renderSettings 清理异常：' + errorMessage(e)); }
        }
        var session = uiSession;
        if (!session.disposed) {
          /* Avoid running inner twice: it is removed from the session list here. */
          if (session.disposers.length) {
            var copy = session.disposers.slice();
            session.disposers.length = 0;
            for (var i = copy.length - 1; i >= 0; i--) {
              try { copy[i](); } catch (e2) { log.error('设置 UI 清理回调异常：' + errorMessage(e2)); }
            }
          }
          teardownSession(entry, session);
        }
        var idx = mountedSettings.indexOf(cleanup);
        if (idx >= 0) mountedSettings.splice(idx, 1);
        try {
          var nowKids = container.children || container.childNodes || [];
          for (var ri = nowKids.length - 1; ri >= 0; ri--) {
            var node = nowKids[ri];
            if (baselineChildren.indexOf(node) < 0) {
              if (node.parentNode === container && typeof container.removeChild === 'function') container.removeChild(node);
              else if (typeof node.remove === 'function') node.remove();
            }
          }
        } catch (ePrune) { log.warn('mountSettings 清理残留节点异常：' + errorMessage(ePrune)); }
      }

      function mountNow() {
        if (disposed || mounted) return;
        if (!entry.def) return;
        var hasCustom = typeof entry.def.renderSettings === 'function';
        var schemaKeys = entry.settingsSchema ? Object.keys(entry.settingsSchema) : [];
        if (!hasCustom && !schemaKeys.length) return;
        mounted = true;
        var ctx = createContext(entry, uiSession);
        uiSession.ctx = ctx;
        var d;
        if (hasCustom) {
          d = invokeRenderSettings(entry, ctx, container, log);
        } else {
          /* MOD 只声明了 settingsSchema、没有自定义 renderSettings：
           * mountSettings 自动渲染默认设置表单，settings-dev 无需自己拼表单。 */
          d = buildSchemaForm(entry, uiSession, ctx, container, {}, log);
        }
        if (typeof d === 'function') {
          inner = onceFn(d);
          uiSession.disposers.push(function () {
            var f = inner;
            inner = null;
            if (f) { try { f(); } catch (e) {} }
          });
        }
      }

      if (entry.def) {
        mountNow();
      } else if (entry.available) {
        /* Lazy-load the MOD script (without running setup) so custom settings UI
         * is available even while the MOD is disabled. */
        ensureModScript(entry).then(function () {
          if (!disposed) mountNow();
        }, function (err) {
          log.warn('mountSettings：加载 MOD 脚本失败：' + errorMessage(err));
        });
      } else {
        log.warn('mountSettings：MOD 不可用（' + (entry.unavailableReason || '未知原因') + '），未挂载自定义设置 UI');
      }
      mountedSettings.push(cleanup);
      return cleanup;
    }

    /* ------------------------------------------------------------------ *
     * emit / init / dispose
     * ------------------------------------------------------------------ */
    function emit(event, payload) {
      if (typeof event !== 'string' || !event) {
        baseLogWarn('emit 需要非空事件名');
        return false;
      }
      emitBus(event, payload);
      return true;
    }

    function init() {
      if (initPromise) return initPromise;
      if (initialized) {
        if (manifestLoaded || Array.isArray(win.__DSHWhaleModsManifest)) return Promise.resolve(list());
        initialized = false;
      }
      disposed = false;
      try { if (!win.__DSHWhaleMods) win.__DSHWhaleMods = runtime; } catch (e0) {}
      var gen = ++runtimeGen;
      suppressNotify++;
      var p = (async function () {
        try {
          await whenPersistIdle();
          if (gen !== runtimeGen) return list();
          try {
            await ensureManifest();
          } catch (e) {
            baseLogWarn('MOD 清单加载失败，list 将为空：' + errorMessage(e));
          }
          if (gen !== runtimeGen) return list();
          await loadPersisted();
          if (gen !== runtimeGen) return list();
          buildEntries();
          var jobs = [];
          for (var i = 0; i < entries.length; i++) {
            var entry = entries[i];
            if (entry.desired === true && entry.available) jobs.push(startEntry(entry));
          }
          if (jobs.length) {
            await Promise.all(jobs.map(function (j) {
              return j.then(null, function (e) { baseLogError('MOD 启动异常：' + errorMessage(e)); });
            }));
          }
          if (gen !== runtimeGen) return list();
          try { await whenPersistIdle(); } catch (e2) {}
          if (gen !== runtimeGen) return list();
          return list();
        } catch (e) {
          baseLogError('init 失败：' + errorMessage(e));
          if (e && e.stack) baseLogError(e.stack);
          return list();
        } finally {
          suppressNotify = Math.max(0, suppressNotify - 1);
          if (gen === runtimeGen) {
            initialized = true;
            notify('init');
          }
        }
      })();
      initPromise = p;
      p.then(function () { if (initPromise === p) initPromise = null; }, function () { if (initPromise === p) initPromise = null; });
      return p;
    }

    /* Re-scan the MOD directory (GET mods.json), rebuild the list and restart
     * enabled MODs. Used by the "刷新 MOD 列表" button in the kernel drawer. */
    function refresh() {
      if (disposed) return Promise.resolve(list());
      if (refreshPromise) return refreshPromise;
      var gen = ++runtimeGen;
      suppressNotify++;
      var p = (async function () {
        try {
          await whenPersistIdle();
          if (gen !== runtimeGen) return list();
          var raw;
          try {
            raw = await fetchManifestRaw();
          } catch (e) {
            baseLogWarn('刷新 MOD 清单失败：' + errorMessage(e));
            throw e;
          }
          if (gen !== runtimeGen) return list();
          await loadPersisted();
          if (gen !== runtimeGen) return list();
          for (var i = 0; i < entries.length; i++) stopEntry(entries[i], { status: 'disabled' });
          var nextIds = {};
          for (var r = 0; r < raw.length; r++) {
            var it = raw[r];
            if (it && typeof it === 'object' && typeof it.id === 'string') nextIds[it.id] = true;
          }
          for (var id in defs) {
            if (hasOwn(defs, id) && !nextIds[id]) delete defs[id];
          }
          manifest = normalizeManifest(raw);
          manifestLoaded = true;
          buildEntries();
          var jobs = [];
          for (var j = 0; j < entries.length; j++) {
            var en = entries[j];
            if (en.desired === true && en.available) jobs.push(startEntry(en));
          }
          if (jobs.length) {
            await Promise.all(jobs.map(function (job) {
              return job.then(null, function (e) { baseLogError('MOD 启动异常：' + errorMessage(e)); });
            }));
          }
          if (gen !== runtimeGen) return list();
          try { await whenPersistIdle(); } catch (e2) {}
          if (gen !== runtimeGen) return list();
          initialized = true;
          return list();
        } catch (e) {
          if (gen === runtimeGen) {
            baseLogError('refresh 失败：' + errorMessage(e));
            throw e;
          }
          return list();
        } finally {
          suppressNotify = Math.max(0, suppressNotify - 1);
          if (gen === runtimeGen) notify('refresh');
        }
      })();
      refreshPromise = p;
      p.then(function () { if (refreshPromise === p) refreshPromise = null; }, function () { if (refreshPromise === p) refreshPromise = null; });
      return p;
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      runtimeGen++;
      suppressNotify = 0;

      /* Notify once before dropping listeners (type 'dispose', empty snapshot). */
      var disposeEvent = { type: 'dispose', snapshot: [] };
      var subs = subscribers.slice();
      subscribers.length = 0;
      for (var si = 0; si < subs.length; si++) {
        try { subs[si]([], disposeEvent); } catch (e) { baseLogError('subscribe 回调异常：' + errorMessage(e)); }
      }
      dispatchWindowEvent('dshw:mods-changed', disposeEvent);
      emitBus('mods-changed', disposeEvent);

      var mounted = mountedSettings.slice();
      mountedSettings.length = 0;
      for (var mi = 0; mi < mounted.length; mi++) {
        try { mounted[mi](); } catch (e2) { baseLogError('设置 UI 清理异常：' + errorMessage(e2)); }
      }

      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        entry.gen = (entry.gen || 0) + 1;
        if (entry.session) {
          var session = entry.session;
          entry.session = null;
          teardownSession(entry, session);
        }
        entry.active = false;
        entry.starting = false;
        entry.startPromise = null;
        entry.autoDisablePromise = null;
        entry.settingSubs.length = 0;
        entry.status = entry.available ? 'disabled' : 'unavailable';
      }
      entries = [];
      entriesById = {};
      initialized = false;
      initPromise = null;
      refreshPromise = null;
      try { if (win.__DSHWhaleMods === runtime) win.__DSHWhaleMods = null; } catch (e3) {}
    }

    function createRuntime() {
      return {
        version: RUNTIME_VERSION,
        init: init,
        list: list,
        get: get,
        define: define,
        setEnabled: setEnabled,
        isEnabled: isEnabled,
        emit: emit,
        subscribe: subscribe,
        mountSettings: mountSettings,
        updateSetting: updateSetting,
        clearSettings: clearSettings,
        refresh: refresh,
        dispose: dispose
      };
    }
    var runtime = createRuntime();

    /* Expose early so MOD scripts loaded by init() can resolve window.__DSHWhaleMods
     * even if the host forgot to assign it before calling init(). */
    try { if (!win.__DSHWhaleMods) win.__DSHWhaleMods = runtime; } catch (e) {}

    return runtime;
  };
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
