/* YB Maps Android shim. Loaded before app.js (scripts/build-www.sh adds the tag).
 * It swaps three browser features for native ones, so the web app itself stays unchanged:
 *   speechSynthesis    -> Android TextToSpeech with navigation audio focus (music ducks)
 *   navigator.geolocation -> GPS from a foreground service (keeps running with the screen off)
 *   turn banner        -> notification text with an Exit button
 *   fetch (screen off) -> requests made by the phone itself with a hard time limit (YBNav.http)
 * Outside the Android app (no Capacitor) it does nothing. */
(function () {
  'use strict';
  var cap = window.Capacitor;
  if (!cap || !(cap.isNativePlatform ? cap.isNativePlatform() : cap.getPlatform && cap.getPlatform() !== 'web')) return;
  var P = (cap.Plugins && cap.Plugins.YBNav) || (cap.registerPlugin && cap.registerPlugin('YBNav'));
  if (!P) return;

  // ---------- drive log (times, states and turn text only: never coordinates) ----------
  // Goes to the native log file; the notification's "Log" button shares it.
  function dbg(s) { try { P.log({ line: String(s) }).catch(function () {}); } catch (e) {} }
  dbg('page start, hidden=' + document.hidden);
  document.addEventListener('visibilitychange', function () { dbg('page ' + document.visibilityState); });
  // v2.14: trip links (ybmaps://trip?...) made by the Dashboard. The phone keeps the link; the page asks for it at start and whenever it comes back.
  window.__ybLink = function () {
    if (!window.ybTripLink) return;
    try { P.takeLink().then(function (r) { if (r && r.url) { dbg('trip link opened'); if (window.ybTripLink) window.ybTripLink(r.url); } }).catch(function () {}); } catch (e) {}
  };
  setTimeout(window.__ybLink, 1500); setTimeout(window.__ybLink, 4000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) window.__ybLink(); });
  window.__ybDbg = dbg;    // the app's voice queue writes its decisions to the same log (scripts/patch-www.py)
  // in-app update of the web files (NavPlugin ota*; the page's Settings panel uses these)
  window.__ybOta = {
    check: function () { return P.otaCheck(); },
    apply: function (ver) { return P.otaApply({ ver: ver }); },
    reset: function () { return P.otaReset(); },
    ok: function () { return P.otaOk(); }
  };

  // ---------- network while the screen is off ----------
  // v13 drive log: a reroute started with the screen off took 111 s and failed "timed out" only after the phone was
  // unlocked, so a hidden page holds its timers (and with them every request's time limit) back. While the page is
  // hidden, data requests are made by the phone itself (YBNav.http) with a hard limit of 10 s (15 s for Overpass,
  // 40 s for the roads-along-the-route request of web v68).
  // Visible page: the normal browser fetch, unchanged. The page's own abort (cancel a route) still works.
  var origFetch = window.fetch, netN = 0, pendingNet = {};
  var loadTag = Date.now().toString(36) + '-';   // a late answer from before a page reload never matches a new request
  P.addListener('httpDone', function (e) { var f = e && e.rid && pendingNet[e.rid]; if (f) f(e, 'event'); });
  function netHeaders(h) {
    var o = {};
    if (!h) return o;
    try {
      if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach(function (v, k) { o[k] = String(v); });
      else if (Array.isArray(h)) h.forEach(function (kv) { if (kv && kv.length > 1) o[kv[0]] = String(kv[1]); });
      else Object.keys(h).forEach(function (k) { o[k] = String(h[k]); });
    } catch (e) {}
    return o;
  }
  if (typeof origFetch === 'function' && typeof Response === 'function') {
    window.fetch = function (input, init) {
      var o = init || {};
      var go = typeof input === 'string' && document.hidden && /^https:\/\//i.test(input) &&
               (o.body == null || typeof o.body === 'string');
      if (!go) return origFetch.apply(window, arguments);
      var url = input, id = ++netN, t0 = Date.now(), sig = o.signal;
      var host = url.replace(/^https:\/\/([^\/?#]+).*$/i, '$1');
      return new Promise(function (resolve, reject) {
        var settled = false, rid = 'n' + loadTag + id;
        function fail(name, msg) { var e = new Error(msg); e.name = name; return e; }
        function finish() { delete pendingNet[rid]; if (sig) sig.removeEventListener('abort', onAbort); }
        function onAbort() {
          if (settled) return;
          settled = true;
          finish();
          dbg('net #' + id + ' ' + host + ' cancelled by the app after ' + Math.round((Date.now() - t0) / 100) / 10 + 's');
          reject(fail('AbortError', 'aborted'));
        }
        // v16: the answer comes back twice, as the call's result and as an "httpDone" event; the first one is used.
        // The log line says which one it was and what the body looked like (length and first character only).
        function got(r, via) {
          if (settled) return;
          if (via === 'event' && r && r.error == null && r.body == null) return;   // too big for an event: wait for the call result
          settled = true;
          finish();
          if (r && r.error != null) {
            var m = String(r.error);
            dbg('net #' + id + ' ' + host + ' result via ' + via + ' error: ' + m + ' after ' + (Date.now() - t0) + 'ms');
            reject(m.indexOf('timed out') >= 0 ? fail('AbortError', 'timed out') : fail('TypeError', 'network failed'));
            return;
          }
          var st = r && r.status, b = r && r.body != null ? r.body : '', res;
          var c0 = String(b).replace(/^\s+/, '').charAt(0), cls = c0 === '{' || c0 === '[' || c0 === '<' ? c0 : (c0 ? 'other' : 'empty');
          dbg('net #' + id + ' ' + host + ' result via ' + via + ' status=' + st + ' len=' + String(b).length + ' start=' + cls + ' after ' + (Date.now() - t0) + 'ms');
          // v17: a plain object instead of a Response. In drive log 3 (15:37) and 4 (18:25) the phone's answer reached the page
          // (len=5512, start={) but the route was not used until the screen was unlocked; the Response body stream is the one
          // step left that needs the browser's own (throttled while hidden) task queue. This object only uses promises.
          var text = String(b);
          res = {
            ok: st >= 200 && st < 300, status: st, statusText: '', url: url, redirected: false, type: 'basic',
            headers: { get: function () { return null; }, has: function () { return false; } },
            json: function () {
              dbg('net #' + id + ' json read');
              return new Promise(function (ok, bad) {
                try { var parsed = JSON.parse(text); dbg('net #' + id + ' json parsed'); ok(parsed); } catch (e2) { dbg('net #' + id + ' json failed'); bad(new SyntaxError('Unexpected response (not JSON)')); }
              });
            },
            text: function () { return Promise.resolve(text); },
            clone: function () { return res; }
          };
          resolve(res);
        }
        if (sig) { if (sig.aborted) { onAbort(); return; } sig.addEventListener('abort', onAbort); }
        dbg('net #' + id + ' ' + host + ' via phone (page hidden)');
        pendingNet[rid] = got;
        P.http({
          url: url, method: o.method || 'GET', body: o.body == null ? undefined : o.body,
          headers: netHeaders(o.headers), timeoutMs: /overpass/i.test(host) ? (/around%3A60%2C/.test(String(o.body || '')) ? 40000 : 15000) : 10000, rid: rid
        }).then(function (r) { got(r, 'call'); }, function (e) { got({ error: String(e && e.message || e) }, 'call'); });
      });
    };
  }

  // ---------- v18: smaller turn and camera banners when the phone is sideways (they covered the road ahead) ----------
  var COMPACT_CSS = '@media (orientation: landscape) and (max-height: 560px) {' +
    '#bar.driving > .nav { padding: 3px 9px; gap: 7px; border-radius: 8px; }' +
    '.nav-icon { font-size: 19px; width: 22px; }' +
    '.nav-dist { font-size: 15px; }' +
    '.nav-text { font-size: 12px; }' +
    '#bar.driving > .nav-then:not(.hidden) { font-size: 12px; padding: 3px 10px 2px; margin-top: -2px; }' +
    '.warn { top: calc(env(safe-area-inset-top, 0px) + 6px); left: auto; right: calc(env(safe-area-inset-right, 0px) + 84px); max-width: 300px; display: block; padding: 4px 10px; border-width: 2px; border-radius: 10px; box-shadow: 0 3px 12px rgba(0,0,0,0.4); }' +
    '.warn-icon { display: inline-block; font-size: 17px; vertical-align: middle; margin-right: 6px; }' +
    '.warn > span:last-child { display: inline; }' +
    '.warn b { display: inline; font-size: 13px; }' +
    '.warn #warn-sub { display: inline; font-size: 13px; margin-left: 6px; }' +
    '}';
  function addCompactCss() {
    try { var st = document.createElement('style'); st.textContent = COMPACT_CSS; (document.head || document.documentElement).appendChild(st); } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addCompactCss); else addCompactCss();

  // ---------- settings kept outside the WebView ----------
  // The WebView can lose its localStorage (app killed, storage cleared). So every 'yb-maps-' value is also copied
  // to the phone's own storage (YBStore / YBNav.setStore) and put back at start if it is missing.
  // BEGIN store
  var STORE_SKIP = { 'yb-maps-cams': 1, 'yb-maps-roads': 1 };   // caches (camera list; v21x: roads along recent routes, up to 2.5 MB)
  function storeSnapshot() {
    var o = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('yb-maps-') === 0 && !STORE_SKIP[k]) o[k] = localStorage.getItem(k);
      }
    } catch (e) { return null; }           // storage unreadable: never overwrite the copy with an empty list
    return JSON.stringify(o);
  }
  function storeRestore(text) {            // puts back only what is missing; returns how many keys came back
    var o, n = 0;
    try { o = JSON.parse(text || ''); } catch (e) { return 0; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return 0;
    Object.keys(o).forEach(function (k) {
      if (k.indexOf('yb-maps-') !== 0 || STORE_SKIP[k] || typeof o[k] !== 'string') return;
      try { if (localStorage.getItem(k) == null) { localStorage.setItem(k, o[k]); n++; } } catch (e) {}
    });
    return n;
  }
  var storeTimer = null, storeLast = null, storeReady = false;   // nothing is saved before the copy has been read back
  function storeSave() {
    if (!storeReady) return;
    var snap = storeSnapshot();
    if (snap == null || snap === storeLast) return;
    storeLast = snap;
    try {
      if (window.YBStore) window.YBStore.set(snap);
      else P.setStore({ json: snap }).catch(function () {});
    } catch (e) {}
  }
  function storeLater() { if (storeTimer) clearTimeout(storeTimer); storeTimer = setTimeout(function () { storeTimer = null; storeSave(); }, 400); }
  function storeStart(nativeText) {
    var back = storeRestore(nativeText);
    storeReady = true;
    storeLast = null;
    storeSave();                           // first run after an update: copies what the app already has
    return back;
  }
  // END store
  try {
    var sp = Storage.prototype, oSet = sp.setItem, oDel = sp.removeItem;
    sp.setItem = function (k, v) { oSet.call(this, k, v); if (this === window.localStorage) storeLater(); };
    sp.removeItem = function (k) { oDel.call(this, k); if (this === window.localStorage) storeLater(); };
  } catch (e) {}
  document.addEventListener('visibilitychange', function () { if (document.hidden) storeSave(); });
  window.addEventListener('pagehide', storeSave);
  if (window.YBStore) {
    storeStart(window.YBStore.get());      // runs before app.js, so the app starts with its keys and places
  } else {
    // the page started before the native interface was attached: read through the plugin, then reload once
    P.getStore().then(function (r) {
      var back = storeStart(r && r.json);
      var done = false;
      try { done = sessionStorage.getItem('yb_store_reloaded') === '1'; } catch (e) {}
      if (back > 0 && !done) { try { sessionStorage.setItem('yb_store_reloaded', '1'); } catch (e) {} location.reload(); }
    }).catch(function () {});
  }

  // no service worker: the files are inside the app, and a stale cache would only hide updates
  try {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.register = function () { return Promise.reject(new Error('not used in the app')); };
    }
  } catch (e) {}

  // ---------- speech ----------
  var origSynth = window.speechSynthesis, OrigUtt = window.SpeechSynthesisUtterance;
  var mode = 'starting';  // 'native' once the service runs, 'web' if location was refused
  var current = {};      // id -> utterance
  var nextId = 0;
  function Utterance(text) {
    this.text = text == null ? '' : String(text);
    this.lang = ''; this.volume = 1; this.rate = 1; this.pitch = 1; this.voice = null;
    this.onend = null; this.onerror = null; this.onstart = null;
  }
  var synth = {
    speaking: false,
    paused: false,
    speak: function (u) {
      if (!u || !u.text || !u.text.trim() || u.volume === 0) return;     // the silent "unlock" utterance
      if (mode === 'web' && origSynth && OrigUtt) {                       // no service: plain browser voice
        var w = new OrigUtt(u.text); w.lang = u.lang || 'en-ZA';
        w.onend = function (e) { if (typeof u.onend === 'function') u.onend(e); };
        w.onerror = function (e) { if (typeof u.onerror === 'function') u.onerror(e); };
        w.onstart = function (e) { if (typeof u.onstart === 'function') u.onstart(e); };
        u.__web = w; synth.speaking = true; origSynth.speak(w); return;
      }
      var id = 'u' + (++nextId);
      u.__id = id;
      current[id] = u;
      synth.speaking = true;
      P.speak({ id: id, text: u.text }).catch(function () { finish(id, true); });
      Promise.resolve().then(function () { if (current[id] && typeof u.onstart === 'function') { try { u.onstart({}); } catch (e) {} } });
    },
    cancel: function () {
      if (mode === 'web' && origSynth) { try { origSynth.cancel(); } catch (e) {} }
      current = {};
      synth.speaking = false;
      P.silence().catch(function () {});
    },
    get pending() { return false; },
    pause: function () {}, resume: function () {},
    getVoices: function () { return []; },
    addEventListener: function () {}, removeEventListener: function () {}
  };
  function finish(id, failed) {
    var u = current[id];
    if (!u) return;
    delete current[id];
    synth.speaking = Object.keys(current).length > 0;
    var fn = failed ? u.onerror : u.onend;
    if (typeof fn === 'function') { try { fn({}); } catch (e) {} }
  }
  P.addListener('speechDone', function (e) { finish(e && e.id, false); });
  try {
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    window.SpeechSynthesisUtterance = Utterance;
  } catch (e) {}

  // ---------- GPS ----------
  var origGeo = navigator.geolocation;
  var watchers = {};     // id -> {ok, err, opts, native}
  var geoId = 0;
  var lastPos = null;
  function toPos(f) {
    return {
      coords: {
        latitude: f.lat, longitude: f.lon, accuracy: f.acc || 0,
        altitude: null, altitudeAccuracy: null,
        speed: f.speed != null && f.speed >= 0 ? f.speed : null,
        heading: f.heading != null && f.heading >= 0 ? f.heading : null
      },
      timestamp: f.t || Date.now(),
      rough: !!f.rough      // v19: Wi-Fi/cell stand-in position (no GPS fix)
    };
  }
  var lastFixAt = 0, errTimer = null, roughAt = 0;
  function gpsError(code, msg) {
    Object.keys(watchers).forEach(function (k) {
      var w = watchers[k];
      if (w && w.native && w.err) { try { w.err({ code: code, message: msg, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }); } catch (e) {} }
    });
  }
  function armErr() {      // same as the browser: no fix for 15 s -> timeout error
    clearTimeout(errTimer);
    errTimer = setTimeout(function () {
      if (mode === 'native' && Date.now() - lastFixAt >= 14000 && Date.now() - roughAt > 60000) gpsError(3, 'Timeout');
      armErr();
    }, 15000);
  }
  P.addListener('gps', function (e) { if (e && e.ok === false) gpsError(2, 'GPS is off'); });
  var jsFixes = 0, jsLastFix = 0;
  P.addListener('fix', function (f) {
    if (f && f.rough) {     // v19: approximate position; never counts as a GPS fix (no timer reset, not kept as lastPos)
      roughAt = Date.now();
      var rp = toPos(f);
      Object.keys(watchers).forEach(function (k) {
        var w = watchers[k];
        if (w && w.native) { try { w.ok(rp); } catch (e) { setTimeout(function () { throw e; }); } }
      });
      return;
    }
    var nowT = Date.now();
    jsFixes++;
    if (jsLastFix && nowT - jsLastFix > 3000) dbg('fix gap ' + Math.round((nowT - jsLastFix) / 1000) + 's, hidden=' + document.hidden);
    else if (jsFixes === 1 || jsFixes % 60 === 0) dbg('fix #' + jsFixes + ' hidden=' + document.hidden);
    jsLastFix = nowT;
    lastFixAt = Date.now();
    lastPos = toPos(f);
    Object.keys(watchers).forEach(function (k) {
      var w = watchers[k];
      if (w && w.native) { try { w.ok(lastPos); } catch (e) { setTimeout(function () { throw e; }); } }
    });
  });
  function toWeb(w) {
    if (w.web != null || !origGeo) return;
    w.native = false;
    w.web = origGeo.watchPosition(w.ok, w.err || function () {}, w.opts);
  }
  var geo = {
    watchPosition: function (ok, err, opts) {
      var id = ++geoId;
      var w = { ok: ok, err: err, opts: opts, native: mode !== 'web', web: null };
      watchers[id] = w;
      if (mode === 'web') toWeb(w);
      else if (lastPos && Date.now() - lastFixAt < 5000) { try { ok(lastPos); } catch (e) {} }
      return id;
    },
    clearWatch: function (id) {
      var w = watchers[id];
      if (w && w.web != null && origGeo) origGeo.clearWatch(w.web);
      delete watchers[id];
    },
    getCurrentPosition: function (ok, err, opts) {
      if (mode === 'web' && origGeo) return origGeo.getCurrentPosition(ok, err, opts);
      if (lastPos && Date.now() - lastFixAt < 5000) return ok(lastPos);
      var id = geo.watchPosition(function (p) { geo.clearWatch(id); ok(p); }, err, opts);
    }
  };
  try { Object.defineProperty(navigator, 'geolocation', { value: geo, configurable: true }); } catch (e) {}

  // v86: the page can rest the GPS service (arrived, screen off) and wake it again. Resting stops the service, which removes the
  // notification and stops all fixes; start() brings it back (the page is visible then, so Android allows it).
  var gpsRested = false;
  window.__ybGps = {
    stop: function () {
      if (mode !== 'native' || gpsRested) return;
      gpsRested = true; clearTimeout(errTimer);
      dbg('GPS service resting (arrived, screen off)');
      P.stop().catch(function () {});
    },
    start: function () {
      if (!gpsRested) return;
      gpsRested = false; lastFixAt = Date.now(); lastSent = '';
      dbg('GPS service waking');
      P.start().then(function () { lastFixAt = Date.now(); armErr(); later(); }).catch(function () {
        if (document.hidden) { gpsRested = true; dbg('GPS wake refused in the background, will retry when visible'); return; }   // Android 12+: no foreground start from the background
        mode = 'web';
        Object.keys(watchers).forEach(function (k) { toWeb(watchers[k]); });
      });
    }
  };

  function startService() {
    P.start().then(function () { mode = 'native'; lastFixAt = Date.now(); armErr(); }).catch(function () {
      mode = 'web';     // location refused: fall back to the plain browser GPS (stops with the screen)
      Object.keys(watchers).forEach(function (k) { toWeb(watchers[k]); });
    });
  }
  startService();

  // ---------- notification: next turn ----------
  var timer = null, lastSent = '', lastBody = '';
  function text(id) { var el = document.getElementById(id); return el ? (el.textContent || '').trim() : ''; }
  function push() {
    timer = null;
    if (gpsRested) return;
    var nav = document.getElementById('nav');
    var title = 'YB Maps', body = 'Navigation is running';
    if (nav && !nav.classList.contains('hidden')) {
      var d = text('nav-dist'), ic = text('nav-icon'), t = text('nav-text'), then = text('nav-then');
      title = (ic + ' ' + d).trim() || title;
      body = (t + (then ? '  ' + then : '')).trim() || body;
    }
    var lv = parseInt(text('limit-val'), 10);
    var lim = lv > 0 && lv <= 200 ? lv : 0;      // v21: the sign's number goes to the status-bar icon (0 = unknown)
    var key = title + '|' + body + '|' + lim;
    if (key === lastSent) return;
    lastSent = key;
    var changed = body !== lastBody;
    lastBody = body;
    if (changed) dbg('send notification: ' + title + ' | ' + body + ', hidden=' + document.hidden);
    P.setNotification({ title: title, text: body, limit: lim }).then(function () {
      if (changed) dbg('notification call ok');
    }).catch(function (e) { dbg('notification call FAILED ' + (e && e.message || e)); });
  }
  function later() { if (!timer) { timer = true; Promise.resolve().then(push); } }   // a promise, not a timer: timers slow down with the screen off
  function watchBanner() {
    var nav = document.getElementById('nav');
    if (!nav) return;
    var mo = new MutationObserver(later);
    mo.observe(nav, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    var lvEl = document.getElementById('limit-val');
    if (lvEl) new MutationObserver(later).observe(lvEl, { childList: true, characterData: true, subtree: true });
    var then = document.getElementById('nav-then');
    if (then) mo.observe(then, { childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    var st = document.getElementById('status'), lastSt = '';
    if (st) {
      new MutationObserver(function () {
        var t = st.classList.contains('hidden') ? '' : (st.textContent || '').trim();
        if (t && t !== lastSt) dbg('status: ' + t.slice(0, 80));
        lastSt = t;
      }).observe(st, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    later();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchBanner);
  else watchBanner();

  // asked once, after the first tap: stops Xiaomi/HyperOS from killing the app while the phone is locked
  var asked = false;
  try { asked = localStorage.getItem('yb_battery_asked') === '1'; } catch (e) {}
  if (!asked) {
    document.addEventListener('click', function once() {
      document.removeEventListener('click', once);
      try { localStorage.setItem('yb_battery_asked', '1'); } catch (e) {}
      setTimeout(function () { P.batterySettings().catch(function () {}); }, 1500);
    });
  }

  // short Google Maps links: the app asks the phone to follow the link and return the full address
  window.__ybResolve = function (u) { return P.resolveUrl({ url: u }).then(function (r) { return r && r.url; }); };

  window.__ybAndroid = { synth: synth, geo: geo, push: push };

  // ---------- v21d layout: one menu button, one bottom sheet (see shim/android.css) ----------
  function ui() {
    try {
      var bar = document.getElementById('bar'), body = document.body;
      if (!bar || document.getElementById('yb-fab')) return;
      var svg = function (d) { return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; };
      var fab = document.createElement('button'); fab.id = 'yb-fab'; fab.type = 'button'; fab.setAttribute('aria-label', 'Menu');
      fab.innerHTML = svg('<path d="M4 7h16M4 12h16M4 17h16"/>').replace('width="22" height="22"', 'width="26" height="26"');
      var menu = document.createElement('div'); menu.id = 'yb-menu'; menu.className = 'hidden';
      var closeMenu = function () { menu.classList.add('hidden'); };
      function own(label, icon, fn) {
        var row = document.createElement('div'); row.className = 'yb-mi';
        var b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', label); b.innerHTML = svg(icon);
        b.addEventListener('click', fn); row.appendChild(b);
        var t = document.createElement('span'); t.textContent = label; t.addEventListener('click', function () { b.click(); }); row.appendChild(t);
        menu.appendChild(row); return row;
      }
      function moved(id, label) {
        var el = document.getElementById(id); if (!el) return;
        var row = document.createElement('div'); row.className = 'yb-mi'; el.parentNode.insertBefore(row, el); row.appendChild(el);
        var t = document.createElement('span'); t.textContent = label; t.addEventListener('click', function () { el.click(); }); row.appendChild(t);
        menu.appendChild(row);
      }
      var from = document.getElementById('from'), to = document.getElementById('to'), forced = false;
      own('Search', '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>', function () { closeMenu(); if (to) to.focus(); });
      moved('here', 'My location');
      own('Change start', '<path d="M12 21s-6-5.5-6-10a6 6 0 1112 0c0 4.5-6 10-6 10z"/><circle cx="12" cy="11" r="2"/>', function () { closeMenu(); forced = true; bar.classList.remove('fromdef'); if (from) { from.focus(); from.select && from.select(); } });
      moved('compass', 'Map direction');
      moved('cog', 'Settings');
      var col = document.createElement('div'); col.id = 'yb-col';
      ['traffic', 'recenter'].forEach(function (id) { var e = document.getElementById(id); if (e) col.appendChild(e); });
      var card = document.querySelector('.card'); if (card) col.appendChild(card);
      col.appendChild(fab);
      body.appendChild(menu); body.appendChild(col);
      fab.addEventListener('click', function (e) { e.stopPropagation(); menu.classList.toggle('hidden'); });
      document.addEventListener('click', function (e) { if (!menu.contains(e.target) && e.target !== fab) closeMenu(); });
      menu.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('button')) setTimeout(closeMenu, 50); });
      // the From row only shows when the start is not "My location" (or when Change start was picked)
      setInterval(function () {
        var def = !from || from.value.trim().toLowerCase() === 'my location';
        if (!def) forced = false;
        bar.classList.toggle('fromdef', def && !forced && document.activeElement !== from);
      }, 400);
      // camera warning joins the bottom sheet (it sits between the turn and the trip row)
      var warn = document.getElementById('warn'), trip = document.getElementById('trip');
      if (warn && trip && trip.parentNode === bar) bar.insertBefore(warn, trip);
      // the gauges, the menu button and the notes sit above the sheet: tell the CSS how tall it is
      var setH = function () { document.documentElement.style.setProperty('--sheet-h', (bar.classList.contains('driving') ? bar.offsetHeight : 0) + 'px'); };
      if (window.ResizeObserver) new ResizeObserver(setH).observe(bar);
      new MutationObserver(setH).observe(bar, { attributes: true, attributeFilter: ['class'], subtree: true });
      setH();
    } catch (e) { dbg('ui error ' + e); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ui); else ui();
})();
