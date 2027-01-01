(function () {
  'use strict';
  var YB_LOG_KEY = 'yb-app-log', ybLog = null, ybLogT = null;     // v87 (not a yb-maps- key: those are copied to the native store and exported)
  var YB_ICO_VOLON = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z"/><path d="M15.5 9a4 4 0 010 6M18 6.5a8 8 0 010 11"/></svg>', YB_ICO_VOLOFF = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';   // v23: drawn icons, not emoji

  var DEFAULT_CENTER = [-33.9249, 18.4241]; // Cape Town
  // v68: drivelog_14 (6 Dec): overpass.openstreetmap.fr answered 41 of 56; overpass-api.de gave 502 or timed out every time;
  // private.coffee and kumi.systems sent an error page every time (15 of 15 each), so they were dropped.
  // v70: drivelog_16 (7-8 Dec): overpass.openstreetmap.fr now answers "This service is only available to white-listed
  // usages" (HTTP 403 in a check on 8 Dec, the 53-byte answer in the log) every time, so it is dropped. overpass-api.de
  // failed every time (502 or 15 s time-out). kumi.systems is back as a second try: on 8 Dec it answered a tiny query but
  // a real one gave an error page (its database missing), so it may recover; a failing server costs one fast request.
  // v79: drivelogs 21-23 (10 Dec, on the phone): maps.mail.ru (SSL error), overpass.osm.jp (host not found) and
  // overpass.openstreetmap.ru (connect error after 12 s) failed 100% of the time and are dropped. overpass.kumi.systems
  // and overpass.private.coffee gave an error page in the work-sandbox check (database missing) so kumi stays last.
  // The two mirrors of overpass-api.de are new and NOT yet proven from a phone: read the next drive log. Two servers are
  // now asked at the same moment (see overpass()) so one dead server no longer costs the wait.
  var OVERPASS_URLS = [
    'https://yb-maps-overpass-cache.yasin-badaron90.workers.dev/api/interpreter',   // v98: own Cloudflare cache in front of the servers below (keeps good answers 24 h, never errors); worker source in tools/overpass-cache-worker.js
    'https://overpass-api.de/api/interpreter',
    'https://z.overpass-api.de/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter'
  ];   // v80: kumi.systems dropped
  var LIMIT_REFETCH_M = 150;     // re-fetch the road list after moving this far from where it was fetched
  var LIMIT_MIN_INTERVAL_MS = 3000;
  var HEADING_MIN_SPEED = 1.5;   // m/s, below this GPS heading is unreliable
  var DRIVABLE = {
    motorway: 1, motorway_link: 1, trunk: 1, trunk_link: 1,
    primary: 1, primary_link: 1, secondary: 1, secondary_link: 1,
    tertiary: 1, tertiary_link: 1, unclassified: 1, residential: 1,
    living_street: 1, service: 1, road: 1
  };

  var GL = !!window.YB_GL;   // v82: 3D vector map (see gl/gl-shim.js); off unless Settings > 3D map is on
  var glHead = false;
  var map = L.map('map', { zoomControl: false, attributionControl: true })
    .setView(DEFAULT_CENTER, 17);

  // Base map: CARTO Voyager when a (free) CARTO key is saved, else plain OpenStreetMap
  var CARTO_KEY = 'yb-maps-carto-key';
  var baseLayer = null;
  function cartoKey() { try { return localStorage.getItem(CARTO_KEY) || ''; } catch (e) { return ''; } }
  function setBase() {
    var k = cartoKey();
    if (baseLayer) map.removeLayer(baseLayer);
    baseLayer = k
      ? L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=' + encodeURIComponent(k), {
          subdomains: 'abcd', maxZoom: 20,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
        })
      : L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        });
    baseLayer.addTo(map);
    baseLayer.bringToBack();
    var fa = document.getElementById('attrib');
    if (fa) fa.innerHTML = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' + (k ? ' &copy; <a href="https://carto.com/attributions">CARTO</a>' : '');
  }
  map.attributionControl.setPrefix(false);   // the "Leaflet" credit is not required; keeps the line short
  setBase();

  var statusEl = document.getElementById('status');
  var speedEl = document.getElementById('speed');
  var limitEl = document.getElementById('limit');
  var limitValEl = document.getElementById('limit-val');

  var gpsStatus = true; // initial "Waiting for GPS" message is a GPS message

  function setStatus(text, isError) {
    if (!text) { statusEl.classList.add('hidden'); return; }
    if (text === 'Waiting for GPS…') { try { ybd('Waiting set by ' + String(new Error().stack).split('\n').slice(2, 5).join(' | ')); } catch (e) { } }
    statusEl.textContent = text;
    statusEl.classList.toggle('error', !!isError);
    statusEl.classList.remove('hidden');
  }

  // ---------- Arrow marker ----------
  var ARROW_SVG =
    '<svg viewBox="0 0 44 44" xmlns="http://www.w3.org/2000/svg">' +
    '<circle cx="22" cy="22" r="20" fill="rgba(37,99,235,0.18)"/>' +
    '<path d="M22 4 L36 38 L22 30 L8 38 Z" fill="#2563eb" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>' +
    '</svg>';

  var arrowIcon = L.divIcon({
    className: 'arrow-icon',
    html: ARROW_SVG,
    iconSize: [44, 44],
    iconAnchor: [22, 22]
  });

  var marker = null;
  var heading = 0;       // degrees, 0 = north, clockwise
  var shownHeading = 0;  // unwrapped angle so rotation takes the short way
  var rotOn = false;     // map turned so the road ahead is at the top (see "Heading-up map")

  function setHeading(deg) {
    // keep rotation continuous (avoid spinning 350 -> 10 the long way)
    var diff = ((deg - shownHeading) % 360 + 540) % 360 - 180;
    shownHeading += diff;
    heading = deg;
    if (marker) {
      var svg = marker.getElement() && marker.getElement().querySelector('svg');
      if (svg) svg.style.transform = 'rotate(' + (GL && glHead ? 0 : shownHeading) + 'deg)';
    }
    if (rotOn) setMapRot();
    if (GL && glHead && compassSvg) compassSvg.style.transform = 'rotate(' + (-shownHeading) + 'deg)';
  }

  function bearing(a, b) {
    var toRad = Math.PI / 180;
    var y = Math.sin((b.lng - a.lng) * toRad) * Math.cos(b.lat * toRad);
    var x = Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) -
            Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos((b.lng - a.lng) * toRad);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  // ---------- Geometry helpers ----------
  function distM(lat1, lon1, lat2, lon2) {
    var R = 6371000, toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad, dLon = (lon2 - lon1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // distance in metres from point p to segment a-b (local flat projection)
  function distToSegM(p, a, b) {
    var kx = 111320 * Math.cos(p.lat * Math.PI / 180), ky = 110540;
    var ax = (a.lon - p.lon) * kx, ay = (a.lat - p.lat) * ky;
    var bx = (b.lon - p.lon) * kx, by = (b.lat - p.lat) * ky;
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    var cx = ax + t * dx, cy = ay + t * dy;
    return Math.sqrt(cx * cx + cy * cy);
  }

  // ---------- Speed limit ----------
  function parseMaxspeed(raw) {
    if (!raw) return null;
    var s = String(raw).trim().toLowerCase();
    // "ZA:urban" etc: the legal default for that kind of road, written instead of a number (same table CoMaps uses)
    var imp = { 'za:urban': 60, 'za:rural': 100, 'za:motorway': 120 };
    if (imp[s] != null) return imp[s];
    var m = s.match(/^(\d+)\s*(mph|km\/h|kmh|kph)?$/);
    if (!m) return null; // "none", "signals" etc -> unknown, never guess
    var n = parseInt(m[1], 10);
    if (m[2] === 'mph') n = Math.round(n * 1.609344);
    return n;
  }

  var lastQuery = { time: 0 };
  var queryBusy = false;
  var currentLimit;                // undefined until the first limit is known

  // Name of the road you are on (from the same OSM road list as the speed limit). A new name must win 2 fixes in a row
  // before it replaces the one showing, so it does not flicker at junctions; no name (null) hides it.
  var streetShown = null, streetPend = null, streetPendN = 0;
  function showStreet(name) {
    if (!name) {
      streetShown = null; streetPend = null; streetPendN = 0;
      drawNames(true);
      return;
    }
    if (name === streetShown) { streetPend = null; streetPendN = 0; return; }
    if (streetShown != null) {
      if (name === streetPend) streetPendN++; else { streetPend = name; streetPendN = 1; }
      if (streetPendN < 2) return;
    }
    streetShown = name; streetPend = null; streetPendN = 0;
    drawNames();
  }

  // ---------- Street-name pills on the map (like Google Maps) ----------
  // White pill under the car = road you are on; blue pill at the next turn = the street you turn onto; grey pills = named
  // roads around you from the same OSM road list (no extra call). Redrawn on every GPS fix and zoom; pills never overlap
  // (the car's and the turn's are placed first, then side streets nearest first, at most 6).
  var nameLayer = null;
  var NAME_ABBR = { Street: 'St', Road: 'Rd', Avenue: 'Ave', Drive: 'Dr', Crescent: 'Cres', Court: 'Ct', Boulevard: 'Blvd', Lane: 'Ln', Close: 'Cl', Terrace: 'Tce', Place: 'Pl' };
  function abbrevName(n) {
    return String(n).replace(/\b(Street|Road|Avenue|Drive|Crescent|Court|Boulevard|Lane|Close|Terrace|Place)\b/g, function (m) { return NAME_ABBR[m]; });
  }
  var namesAt = 0;
  function drawNames(force) {
    if (!map) return;
    var now = Date.now();
    if (!force && now - namesAt < 700) return;
    namesAt = now;
    if (!nameLayer) nameLayer = L.layerGroup().addTo(map);
    nameLayer.clearLayers();
    if (gpsStatus || !lastLatLng) return;
    var placed = [];
    function free(pt, w, h) {
      for (var i = 0; i < placed.length; i++) {
        if (Math.abs(placed[i].x - pt.x) < (placed[i].w + w) / 2 + 4 && Math.abs(placed[i].y - pt.y) < (placed[i].h + h) / 2 + 2) return false;
      }
      return true;
    }
    var rotA = 0, carPt = map.latLngToContainerPoint(lastLatLng);
    if (mapEl.classList.contains('rot')) rotA = -(parseFloat(mapEl.style.getPropertyValue('--mr')) || 0) * Math.PI / 180;   // heading-up: work in screen directions
    function put(latlng, text, cls) {
      var pt = map.latLngToContainerPoint(latlng);
      var w = Math.min(150, 14 + text.length * 7.5);
      var sz = map.getSize();
      var rx = pt.x, ry = pt.y;
      if (rotA) {
        var dx = pt.x - carPt.x, dy = pt.y - carPt.y;
        rx = dx * Math.cos(rotA) - dy * Math.sin(rotA);
        ry = dx * Math.sin(rotA) + dy * Math.cos(rotA);
        if (Math.abs(rx) > 190 || Math.abs(ry) > 330) return false;     // roughly off the screen
      } else if (pt.x + w / 2 < 0 || pt.y < -20 || pt.x - w / 2 > sz.x || pt.y > sz.y + 20) return false;
      var cy = cls === 'cur' ? ry + 27 : cls === 'turn' ? ry - 22 : ry;     // where the pill really sits on screen
      var cp = { x: rx, y: cy, w: w, h: cls === 'side' ? 24 : 28 };
      if (!free(cp, w, cp.h)) return false;
      placed.push(cp);
      L.marker(latlng, {
        icon: L.divIcon({ className: 'nm-icon', html: '<div class="' + cls + '">' + esc(text) + '</div>', iconSize: [0, 0] }),
        interactive: false, keyboard: false, zIndexOffset: cls === 'side' ? -500 : cls === 'turn' ? 500 : 400
      }).addTo(nameLayer);
      return true;
    }
    var turnName = null;
    if (steps && steps[stepIdx] && steps[stepIdx].name && steps[stepIdx].type !== 'arrive' && steps[stepIdx].type !== 'stop' && steps[stepIdx].type !== 'depart') {
      turnName = steps[stepIdx].name;
      put({ lat: steps[stepIdx].lat, lng: steps[stepIdx].lon }, abbrevName(turnName), 'turn');
    }
    if (streetShown) put(lastLatLng, abbrevName(streetShown), 'cur');
    placed.push(rotA ? { x: 0, y: 0, w: 44, h: 44 } : { x: carPt.x, y: carPt.y, w: 44, h: 44 });   // the car arrow: side pills keep clear of it
    if (routePts) return;   // Android app (v20): no grey side-street names while a route is showing
    var near = roadsHere(lastLatLng.lat, lastLatLng.lng);
    if (!near || map.getZoom() < 15) return;
    var seen = {}; seen[streetShown || ''] = 1; seen[turnName || ''] = 1;
    var cand = [];
    near.forEach(function (w) {
      var nm = w.tags.name;
      if (!nm || seen[nm] || !nearBB(w, lastLatLng.lat, lastLatLng.lng, 260)) return;
      var bd = Infinity, bp = null;
      for (var i = 0; i < w.geometry.length; i++) {
        var d = distM(lastLatLng.lat, lastLatLng.lng, w.geometry[i].lat, w.geometry[i].lon);
        if (d < bd) { bd = d; bp = w.geometry[i]; }
      }
      if (bp && bd < 250 && bd > 12) cand.push({ n: nm, d: bd, p: bp });
    });
    cand.sort(function (x, y) { return x.d - y.d; });
    var n = 0;
    for (var k = 0; k < cand.length && n < 6; k++) {
      if (seen[cand[k].n]) continue;
      if (put({ lat: cand[k].p.lat, lng: cand[k].p.lon }, abbrevName(cand[k].n), 'side')) { seen[cand[k].n] = 1; n++; }
    }
  }

  // v71: say the new limit when it changes on a known road (works with the screen locked: speech goes through the phone's own voice).
  // Not for a guessed limit, not while standing still, and never twice for the same number in a row.
  var lastSaidLimit = null, lastSaidAt = 0;
  function sayLimit(val, guess) {
    if (val == null || guess || val === lastSaidLimit) return;
    var spd = parseInt(speedEl.textContent, 10);
    if (!(spd > 8)) return;                            // standing or crawling: the sign is on screen
    if (Date.now() - lastSaidAt < 6000) return;        // a junction flicker never chatters
    lastSaidLimit = val; lastSaidAt = Date.now();
    speak('Speed limit ' + val, 'info', 4000);
  }
  var limCandLogAt = 0, limSrc = '';   // v116: where the number being shown came from (drive log)
  function showLimit(val, guess) {
    if (val != null && val !== currentLimit) { sayLimit(val, guess); dlog('limit ' + val + ' [' + limSrc + ']' + (guess ? (limHeldNow ? ' (guess, held at the last number seen on this road)' : ' (guess)') : '') + (curWay ? ' on ' + curWay.name + ' (id ' + curWay.id + ')' : '')); }
    currentLimit = val;
    limitHeldShown = !!guess && limHeldNow; limHeldNow = false;   // v110: a held guess is not a known limit for the camera hint
    limitEl.classList.toggle('guess', !!guess && val != null);
    if (val == null) {
      limitValEl.textContent = '?';
      limitEl.classList.add('unknown');
      limitEl.classList.remove('three');
    } else {
      limitValEl.textContent = val;
      limitEl.classList.remove('unknown');
      limitEl.classList.toggle('three', String(val).length > 2);
    }
  }

  // Every network call goes through this: the time limit covers the reply body too, so a hung connection always ends.
  function fetchJson(url, ms, opts) {
    var o = {}, k;
    for (k in opts) o[k] = opts[k];
    var outer = o.signal, ctl = new AbortController();
    var abort = function () { ctl.abort(); };
    var timer = setTimeout(abort, ms);
    if (outer) { if (outer.aborted) abort(); else outer.addEventListener('abort', abort); }
    o.signal = ctl.signal;
    function done() { clearTimeout(timer); if (outer) outer.removeEventListener('abort', abort); }
    return fetch(url, o).then(function (r) {
      if (o.hdr) { try { o.hdr(r); } catch (e) {} }   // v109: lets the caller read the cache's X-Cache / X-Why header
      if (!r.ok) { var e = new Error('server ' + r.status); e.status = r.status; throw e; }
      return r.json();
    }).then(function (d) { done(); return d; }, function (e) { done(); throw e; });
  }

  // Ask the OSM data servers: two at once, then one more every 1.5 s; the first good answer wins and the others are stopped.
  // A server that fails is asked last for a while (1 min after a slow answer, 5 min after an error, 30 min after an error web page), never dropped,
  // so a recovered one is found again. An answer whose "remark" reports an error (Overpass ran out of time or memory)
  // counts as a failure, not as "no roads here".
  var ovBadUntil = {};
  var ovStrikes = {};   // v112: failures in a row per server; each one doubles the time it is left alone (24 Dec log: overpass-api.de answered 502 three times in an hour, each retry after 5 min)
  // v70: drivelog_16: with every server down, the speed-camera list and the road list asked again every 30 s for the whole
  // 45 min drive (about 190 failed requests, and on after arriving). Now, when every server fails, nothing is asked for a
  // while: 30 s, then 1, 2, 4, 8 and at most 10 min; any good answer ends it. Callers get the usual "busy" failure at once.
  var ovDownUntil = 0, ovDownN = 0;
  function dlog(t) { try { if (typeof ybd === 'function') ybd(t); } catch (e) {} }
  // v116 "full story" log helpers: words for a route step, and a step's metres along the route (null when unknown)
  function stepWords(x) { return x ? String(x.type || '?') + (x.modifier ? ' ' + x.modifier : '') + (x.name ? ' "' + x.name + '"' : '') : 'none'; }
  function stepAlong(x) {
    if (!x || x.lat == null || !routePts) return null;
    if (x.alGen !== routeGen) {
      if (steps && steps.indexOf(x) >= 0) alongSteps();
      else { var q = projectOn(routePts, routeCum, x.lat, x.lon, 0, 0); x.alGen = routeGen; x.al = q && q.off < 80 ? q.along : null; }
    }
    return x.al;
  }
  // v130 (30 Dec 16:19, a pickup in a side street, the same corners on the way in and out): every step was looked up on the whole route, so a
  // turn of the way out got the metres of the way in (-592 m). Now in route order: each step from the one before it onwards.
  function alongSteps() {
    var at = 0, m = 0;
    steps.forEach(function (s) {
      s.alGen = routeGen; s.al = null;
      if (s.lat == null) return;
      var q = null;
      [2, 8].forEach(function (near) {                             // the first place where the line runs through the step's own point (2 m), else just beside it
        for (var i = at; i < routePts.length - 1 && !(q && q.done); i++) {
          var c = projectOn([routePts[i], routePts[i + 1]], [routeCum[i], routeCum[i + 1]], s.lat, s.lon, 0, 0);
          if (c.along < m - 1) continue;                           // still before the last step, on the same piece
          if (c.off <= near && (!q || c.off < q.off)) { q = c; q.seg = i; }
          else if (q) break;
        }
        if (q) q.done = true;
      });
      if (!q) { q = projectOn(routePts, routeCum, s.lat, s.lon, at, 300); if (q && (q.off >= 80 || q.along < m - 1)) q = null; }   // its point lies beside the line
      if (!q) return;
      s.al = q.along; at = q.seg; m = q.along;
    });
  }
  function overpass(q, perServerMs) {
    if (Date.now() < ovDownUntil) return Promise.reject(new Error('OSM data servers busy'));
    var now = Date.now(), order = [], late = [];
    OVERPASS_URLS.forEach(function (u, i) { (now < (ovBadUntil[i] || 0) ? late : order).push(i); });
    order = order.concat(late);
    return new Promise(function (resolve, reject) {
      var n = 0, fails = 0, done = false, ctls = [], timer = null;
      function launch() {
        if (done || n >= order.length) return;
        var i = order[n++], ctl = new AbortController(), t0 = Date.now(), xc = '';
        ctls.push(ctl);
        fetchJson(OVERPASS_URLS[i], perServerMs, {
          hdr: function (r) { xc = (r.headers.get('X-Cache') || '') + (r.headers.get('X-Why') ? ' ' + r.headers.get('X-Why') : ''); },   // v109: the cache Worker says HIT / MISS, or why it failed
          method: 'POST',
          body: 'data=' + encodeURIComponent(q),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: ctl.signal
        }).then(function (d) {
          if (d && d.remark && /error/i.test(d.remark)) throw new Error('remark: ' + String(d.remark).slice(0, 60));
          if (done) return;
          done = true; clearTimeout(timer); ovBadUntil[i] = 0; ovStrikes[i] = 0; ovDownN = 0; ovDownUntil = 0;
          dlog('overpass server ' + (i + 1) + ' ok: ' + (xc || 'no cache header') + ', ' + (Date.now() - t0) + ' ms');   // v109
          ctls.forEach(function (c) { if (c !== ctl) c.abort(); });
          resolve(d);
        }).catch(function (e) {
          if (done) return;
          var slow = e && e.name === 'AbortError';
          // v77: a server that answers with a web page instead of data (SyntaxError, e.g. kumi.systems with its database
          // missing) is left alone for 30 min, not 5: it will not mend within the drive
          var page = e && e.name === 'SyntaxError';
          ovStrikes[i] = (ovStrikes[i] || 0) + 1;   // v112: 1st failure as before, 2nd twice as long, 3rd four times (never past 30 min)
          ovBadUntil[i] = Date.now() + Math.min(1800000, (slow ? 60000 : (page ? 1800000 : 300000)) * Math.pow(2, Math.min(ovStrikes[i], 3) - 1));
          dlog('overpass server ' + (i + 1) + ' failed: ' + String(e && (e.name + ' ' + e.message)).slice(0, 70) + ' after ' + (Date.now() - t0) + ' ms' + (xc ? ' [' + xc + ']' : ''));   // v109
          fails++;
          if (fails >= order.length) {
            done = true; clearTimeout(timer);
            if (Date.now() >= ovDownUntil) {   // requests that were already out when a pause began do not lengthen it
              ovDownN++;
              var waitS = Math.min(60, 15 * Math.pow(2, ovDownN - 1));   // v80
              ovDownUntil = Date.now() + waitS * 1000;
              dlog('every OSM data server failed (' + ovDownN + ' in a row): none asked for ' + waitS + ' s');
              // v90: say once (at most every 15 min) why limits and cameras may be missing
              if (ovDownN >= 3 && Date.now() - (window.__ybBusyAt || 0) > 1800000 && !(routePts && corridors && corridors.length)) {   // v99: not when the route's roads are already on the phone (limits and cameras still work then)
                window.__ybBusyAt = Date.now();
                try { flash('Map data servers are busy: speed limits use saved roads or TomTom, cameras may be missing', false, 5000); } catch (e) { }   // v99: no longer red
              }
            }
            reject(new Error('OSM data servers busy'));
          }
          else { clearTimeout(timer); launch(); }
        });
        if (n < order.length) { clearTimeout(timer); timer = setTimeout(launch, 1500); }
      }
      launch(); launch();   // v79: two servers at once
    });
  }

  // The limits of every road within 500 m are fetched in one go and kept; each GPS fix then just picks the nearest
  // road from that list (instant), so a new limit shows as soon as you turn into a road. Re-fetched every ~200 m.
  // Second opinion from TomTom (posted limit "where available") for roads OpenStreetMap has no limit for.
  var ttLimit = null;               // {lat, lon, way, val} last answer (val null = TomTom doesn't know either)
  var ttBusy = false, ttLastTry = 0, ttFails = 0, ttWaiting = false;   // v112: ttWaiting = no answer yet only because the 5 s gap between TomTom questions has not passed
  var TT_REUSE_M = 300;             // an answer holds for this far along the same OSM road
  var TT_REUSE_NOWAY_M = 250, TT_DAY_MAX = 700, TT_BUDGET_KEY = 'yb-maps-ttcalls';   // v86: no OSM road known: kept 250 m while heading holds; at most 700 calls a day
  function ttBudget(count) {
    var t = new Date(), ds = t.getFullYear() + '-' + (t.getMonth() + 1) + '-' + t.getDate();
    var b = lsGet(TT_BUDGET_KEY, null);
    if (!b || b.d !== ds) b = { d: ds, n: 0 };
    if (count) { b.n++; lsSet(TT_BUDGET_KEY, b); }
    return b.n < TT_DAY_MAX;
  }
  function parseTtLimit(s) {
    var m = String(s || '').match(/^([\d.]+)\s*(MPH|KPH)?/i);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!isFinite(n) || n <= 0) return null;
    return Math.round(/MPH/i.test(m[2] || '') ? n * 1.609344 : n);
  }
  // number = TomTom's limit, null = no limit known / no key / TomTom failing, undefined = asking right now
  function ttFallback(lat, lon, moving, wayId) {
    ttWaiting = false;
    var key = getKey();
    if (!key) return null;
    var near = ttLimit && ttLimit.way === wayId && distM(ttLimit.lat, ttLimit.lon, lat, lon) < (wayId == null ? TT_REUSE_NOWAY_M : TT_REUSE_M) &&
      (wayId != null || !moving || ttLimit.hd == null || angDiff(ttLimit.hd, heading) < 35);   // v86: no road id: same answer only while the heading holds
    if (near) return ttLimit.val;
    var wait = Math.min(60000, 5000 * Math.pow(2, ttFails));
    if (!ttBusy && Date.now() - ttLastTry > wait) {
      if (!ttBudget(false)) return null;     // v86: the day's share is used up: legal default instead
      ttBudget(true);
      ttBusy = true; ttLastTry = Date.now();
      var hd0 = moving ? heading : null;       // the heading the question is asked at
      var url = 'https://api.tomtom.com/search/2/reverseGeocode/' + lat.toFixed(6) + ',' + lon.toFixed(6) +
        '.json?key=' + encodeURIComponent(key) + '&returnSpeedLimit=true&radius=30' +
        (moving ? '&heading=' + Math.round(heading) : '');
      fetchJson(url, 6000)
        .then(function (d) {
          ttFails = 0;
          var ad = d && d.addresses && d.addresses[0] && d.addresses[0].address;
          ttLimit = { lat: lat, lon: lon, way: wayId, hd: hd0, val: ad ? parseTtLimit(ad.speedLimit) : null };
          if (gpsStatus) return;       // GPS lost while we waited: leave the sign on "?"
          var at = lastLatLng || { lat: lat, lng: lon };
          if (roadsHere(at.lat, at.lng)) pickLimit(at.lat, at.lng, moving);
          else if (!limitCache) { limitGuess = false; showLimit(ttLimit.val); }
        })
        .catch(function () { ttFails = Math.min(ttFails + 1, 4); })
        .then(function () { ttBusy = false; });
    }
    ttWaiting = !ttBusy && !ttFails;   // v112
    return ttBusy && !ttFails ? undefined : null;   // after a failure, don't wait on retries
  }

  var limitCache = null;           // {lat, lon, ways}
  var limitFails = 0, limitPend = undefined, limitPendN = 0, limitGuess = false, limitPendAt = 0, limitPendWay = null, limitPendSide = false, limitLastT = 0, linkMs = 0, rampOff = false;   // v111: limitPendAt = when the pending value first showed up
  var ROAD_RE = '^(' + Object.keys(DRIVABLE).join('|') + ')$';
  // moving = true: ignore roads running across our heading (side streets, junction crossings)
  // The number for a road: maxspeed, else the direction-specific one, else the legal default named in
  // maxspeed:type / source:maxspeed (e.g. "ZA:urban"). forward: true/false = travelling with/against the way's drawn direction.
  function wayLimit(t, forward) {
    var v = parseMaxspeed(t.maxspeed);
    if (v == null && forward != null) v = parseMaxspeed(forward ? t['maxspeed:forward'] : t['maxspeed:backward']);
    if (v == null && forward == null && (t['maxspeed:forward'] || t['maxspeed:backward'])) {
      // standing still: direction unknown. Same number both ways is fine; otherwise keep what the sign shows
      var fv = parseMaxspeed(t['maxspeed:forward']), bv = parseMaxspeed(t['maxspeed:backward']);
      return fv != null && fv === bv ? fv : undefined;
    }
    if (v == null) v = parseMaxspeed(t['maxspeed:type']);
    if (v == null) v = parseMaxspeed(t['source:maxspeed']);
    return v;
  }
  // ---------- Your own limits (typed in while parked) and the K53 / National Road Traffic Regulations defaults ----------
  // v123: a limit can also hold for one part of a road only (box = south, west, north, east, checked against the car): Yasin's word,
  // 29 Dec: 70 from Valhalla Drive to Modderdam Road; the map's pieces there say 60, 70 and 80. Outside the box the map's number stays.
  var NAME_LIMITS = { 'settlers way': 120, 'robert sobukwe road': { v: 70, box: [-33.9600, 18.5665, -33.9262, 18.6320] },
    'modderdam road': { v: 70, box: [-33.9268, 18.6312, -33.9240, 18.6533] } };   // v124, 29 Dec: from there to Peter Barlow Drive (the map: 60, then 80)
  function nameLimit(name, hw, lat, lon) {
    var k = String(name || '').toLowerCase(), x = Object.prototype.hasOwnProperty.call(NAME_LIMITS, k) ? NAME_LIMITS[k] : null;
    if (!x || !(x.box ? /^(trunk|primary|secondary|tertiary)$/ : /^(motorway|trunk|primary)$/).test(hw || '')) return null;
    if (!x.box) return x;
    return lat >= x.box[0] && lat <= x.box[2] && lon >= x.box[1] && lon <= x.box[3] ? x.v : null;
  }
  var LIMOV_KEY = 'yb-maps-limits', FLAGS_KEY = 'yb-maps-flags';
  function lsGet(k, d) { try { var v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  // Law (reg. 292): 60 in an urban area, 100 outside one, 120 on a freeway. Used only when OSM and TomTom have no number.
  // Urban or not is judged from how many streets sit around you; shown as a dashed sign so you know it is the general rule.
  var URBAN_STREETS = { residential: 1, living_street: 1, unclassified: 1, tertiary: 1 };   // not 'service': farmyards and petrol stations sit on rural roads too
  function legalDefault(tags, lat, lon) {
    var h = tags.highway;
    if (h === 'motorway' || h === 'motorway_link') return 120;
    if (h === 'residential' || h === 'living_street' || h === 'service') return 60;
    // v68: on the kept route roads only streets within 60 m of the route are known (side streets touching it), so fewer count
    var n = 0, need = corridorAt(lat, lon) ? 4 : 8;
    (roadsHere(lat, lon) || []).forEach(function (w) {
      if (!URBAN_STREETS[w.tags.highway] || n >= need || !nearBB(w, lat, lon, 250)) return;
      for (var i = 0; i < w.geometry.length; i++) {
        if (distM(lat, lon, w.geometry[i].lat, w.geometry[i].lon) < 250) { n++; return; }
      }
    });
    return n >= need ? 60 : 100;
  }
  var curWay = null;               // the road the sign is currently reading from {id, name}
  // v110 (21-23 Dec logs, Robert Sobukwe Road): OSM pieces of one road often carry no number, so a piece without one fell back to the
  // "100 outside town" guess for a few seconds between pieces tagged 60 or 80. The last real (tagged or TomTom) number seen on each named
  // road is kept; a guess that is HIGHER than it is held down to it while the car is still within 2 km of where it was seen (up to 15 min).
  // Only for the same road name, so the N2 / Settlers Way (a different name) never lends its 120 to a side road, and a guess that is lower
  // than the last real number is left alone. Still shown as a guess (dashed, never spoken).
  var realLimits = {}, limHeldNow = false, limitHeldShown = false, HOLD_M = 2000, HOLD_MS = 900000;
  function noteRealLimit(name, val, lat, lon) {
    if (!name || val == null) return;
    var now = Date.now();
    realLimits[name] = { val: val, lat: lat, lon: lon, t: now };
    var ks = Object.keys(realLimits);
    if (ks.length > 30) ks.forEach(function (k) { if (now - realLimits[k].t > HOLD_MS) delete realLimits[k]; });
  }
  function heldGuess(name, guessVal, lat, lon) {
    var r = name ? realLimits[name] : null;
    if (!r || Date.now() - r.t > HOLD_MS || distM(r.lat, r.lon, lat, lon) > HOLD_M) return guessVal;
    return r.val < guessVal ? r.val : guessVal;
  }

  function noTurnNear(lat, lon) {       // on the route, over 400 m before the next turn and over 400 m past the last one
    var car = steps && routePts ? carOnRoute(lat, lon) : null, n = car && stepAlong(steps[stepIdx]), p = car && stepIdx > 1 ? stepAlong(steps[stepIdx - 1]) : null;
    return !!car && car.off <= 20 && n != null && n - car.along > 400 && (p == null || car.along - p > 400);
  }
  function freewayHere(ways, lat, lon, moving) {   // v131: a freeway, a trunk road or a road with its own 100 or more (not a ramp) within 30 m, running the car's way
    var p = { lat: lat, lon: lon };
    return ways.some(function (w) {
      if (/_link$/.test(w.tags.highway) || !(/^(motorway|trunk)$/.test(w.tags.highway) || wayLimit(w.tags, null) >= 100) || !nearBB(w, lat, lon, 35)) return false;
      for (var i = 0; i < w.geometry.length - 1; i++) {
        if (distToSegM(p, w.geometry[i], w.geometry[i + 1]) > 30) continue;
        var b = gBrg(w.geometry[i], w.geometry[i + 1]);
        if (!moving || Math.min(angDiff(b, heading), angDiff(b + 180, heading)) <= 50) return true;
      }
      return false;
    });
  }
  function routeStaysOn(name, link, ways, lat, lon) {   // v131: the next 70 m of the route lie on the road called name, not on the slip road
    var car = steps && routePts ? carOnRoute(lat, lon) : null;
    if (!car || car.off > 8) return false;
    var main = ways.filter(function (w) { return (w.tags.name || w.tags.ref) === name && !/_link$/.test(w.tags.highway) && nearBB(w, lat, lon, 120); });
    return [0, 35, 70].every(function (o) {
      var q = pointAlong(car.along + o), d = Math.min.apply(null, main.map(function (w) { return wayDistM(w, q.lat, q.lng); }));
      return d <= 10 && d < wayDistM(link, q.lat, q.lng);
    });
  }
  var onLinkSeen = null;
  // v132 (1 Jan 11:58 and 17:50, "?" for 22 to 63 s on the freeway): does the route go from this link on to a freeway, with no normal road between?
  function linkToFreeway(lat, lon) {
    var car = steps && routePts ? carOnRoute(lat, lon) : null;
    if (!car || car.off > 15) return false;
    var total = routeCum[routeCum.length - 1], onLink = 0;
    for (var o = 0; o <= LINK_LOOK_M && car.along + o <= total; o += 25) {
      var along = false, q = pointAlong(car.along + o), ways = roadsHere(q.lat, q.lng), fw = Infinity, ln = Infinity, other = Infinity;
      if (!ways) return false;
      ways.forEach(function (w) {
        if (!nearBB(w, q.lat, q.lng, 20)) return;
        var d = wayDistM(w, q.lat, q.lng), h = w.tags.highway;
        if (d <= 8 && h !== 'motorway' && !/_link$/.test(h)) {   // a normal road ALONG the route (a bridge crosses it)
          var q2 = pointAlong(Math.min(total, car.along + o + 10)), rb = bearing(q, q2), pq = { lat: q.lat, lon: q.lng };
          for (var i = 0; i < w.geometry.length - 1; i++) if (distToSegM(pq, w.geometry[i], w.geometry[i + 1]) <= 8) { var wb = gBrg(w.geometry[i], w.geometry[i + 1]); if (Math.min(angDiff(wb, rb), angDiff(wb + 180, rb)) <= 25) along = true; }
        }
        if (/_link$/.test(h)) ln = Math.min(ln, d); else if (h === 'motorway') fw = Math.min(fw, d); else other = Math.min(other, d);
      });
      if (ways.some(function (w) {   // a normal road that shares a point with the ramp here = a junction on the level (a bridge shares none)
        if (w.tags.highway === 'motorway' || /_link$/.test(w.tags.highway) || !nearBB(w, q.lat, q.lng, 20)) return false;
        return w.geometry.some(function (g) {
          return distM(q.lat, q.lng, g.lat, g.lon) <= 15 && ways.some(function (l) { return /_link$/.test(l.tags.highway) && l.geometry.some(function (h) { return distM(g.lat, g.lon, h.lat, h.lon) < 1; }); });
        });
      })) return false;
      if (along) return false;
      if (ln <= 15) { onLink += 25; continue; }          // still on the link (a road crossing over or under it does not count)
      if (other <= 8) return false;                      // a normal road: an exit
      return fw <= 15 && onLink >= 50;
    }
    return false;
  }
  var LINK_LOOK_M = 2500;
  function pickLimit(lat, lon, moving) {
    limHeldNow = false;
    var sinceT = limitLastT ? Date.now() - limitLastT : 0; limitLastT = Date.now();
    var p = { lat: lat, lon: lon }, best = null, bestD = 30, bestB = 0, still = false;   // still: the road the sign reads from is also right here, running our way (v122)
    var ways = roadsHere(lat, lon);
    if (!ways) return;
    ways.forEach(function (w) {
      if (!nearBB(w, lat, lon, 35)) return;
      for (var i = 0; i < w.geometry.length - 1; i++) {
        var g0 = w.geometry[i], g1 = w.geometry[i + 1];
        var d = distToSegM(p, g0, g1);
        var mine = !still && d < 20 && !!curWay && curWay.name !== 'this road' && (w.tags.name || w.tags.ref) === curWay.name;
        if (d >= bestD && !mine) continue;
        var b = bearing({ lat: g0.lat, lng: g0.lon }, { lat: g1.lat, lng: g1.lon });
        if (moving && Math.min(angDiff(b, heading), angDiff(b + 180, heading)) > 50) continue;
        if (mine) still = true;
        if (d >= bestD) continue;
        bestD = d; best = w; bestB = b;
      }
    });
    if (!best) { curWay = null; return; }    // no road close by (GPS drift): keep what is showing, but flag/fix nothing
    var cand = { id: best.id, name: best.tags.name || best.tags.ref || 'this road', link: /_link$/.test(best.tags.highway || '') };
    if (best.tags.name || best.tags.ref) showStreet(best.tags.name || best.tags.ref);   // an unnamed road changes nothing
    var guess = false;
    limHeldNow = false;
    var roadName = best.tags.name || best.tags.ref || null;
    var ov = lsGet(LIMOV_KEY, {})[best.id];
    if (ov == null) ov = nameLimit(best.tags.name, best.tags.highway, lat, lon);   // v79h: roads whose OSM pieces carry a wrong number (Settlers Way is 120 all along)
    var val = ov != null ? ov : wayLimit(best.tags, moving ? angDiff(bestB, heading) < 90 : null);
    var hw = best.tags.highway || '?';
    if (!/_link$/.test(hw)) { linkMs = 0; rampOff = false; }   // v124: off the ramp; here, before any return
    limSrc = ov != null ? (lsGet(LIMOV_KEY, {})[best.id] != null ? 'your saved number for this road' : 'name list') : 'OSM maxspeed ' + (best.tags.maxspeed || best.tags['maxspeed:forward'] || best.tags['maxspeed:backward'] || '?') + ' on ' + hw;   // v116
    if (val === undefined) return;                           // one-way-only limits and we are not moving: keep the sign
    var bare = val == null && !!curWay && roadName !== curWay.name;   // v122: another road, and OSM has no number for it
    if (val == null) {                                       // OSM has no limit here: ask TomTom (once per road stretch)
      val = ttFallback(lat, lon, moving, best.id); limSrc = 'OSM has none on ' + hw + ', TomTom ' + (val === undefined ? 'pending' : val == null ? 'has none' : 'says ' + val);   // v116
      if (val === undefined) {                               // answer pending
        if (curWay && (curWay.id === best.id || (/_link$/.test(hw) && currentLimit != null && (currentLimit < 100 ? !limitGuess && curWay.link : !rampOff && linkToFreeway(lat, lon))))) { if (limitPendSide) { limitPend = undefined; limitPendN = 0; } return; }         // same road as the sign: keep it
        val = null;                                          // a different road: show "?", never the old road's number
      } else if (val == null) {
        // v112 (24 Dec 12:25, Robert Sobukwe Road): the next piece of the same named road showed a guess of 60 for 5 s while the TomTom
        // question for it waited its turn, then showed the real 70. While only that wait is the reason, the real number stays.
        if (ttWaiting && roadName && curWay && curWay.name === roadName && currentLimit != null && !limitGuess) { if (limitPendSide) { limitPend = undefined; limitPendN = 0; } return; }
        val = legalDefault(best.tags, lat, lon); guess = true; limSrc = 'guess: legal default for ' + hw + ' (OSM and TomTom have none)';   // v116
        var hv = heldGuess(roadName, val, lat, lon);   // v110
        if (hv !== val) { val = hv; limHeldNow = true; limSrc += ', held at the last number seen on this road'; }
      }
      // v131 (30 and 31 Dec 07:13, 45 s of 120 after a freeway exit): TomTom gives the freeway's number for its ramps. Away from the freeway that is
      // not the ramp's limit: "?" until the next road. Latched, a ramp can run beside the freeway again (loops).
      if (val != null && val >= 100 && /_link$/.test(hw)) {
        if (!rampOff && !freewayHere(ways, lat, lon, moving)) {
          if (currentLimit != null && (currentLimit < 100 ? !limitGuess && !!curWay && curWay.link : linkToFreeway(lat, lon))) {   // v132: keep the sign as it is
            if (onLinkSeen !== best.id) { onLinkSeen = best.id; dlog('ramp: ' + val + ' not used, sign stays ' + currentLimit + (currentLimit < 100 ? ' (the ramp\'s own number)' : ' (the route goes on to a freeway)') + ' (id ' + best.id + ')'); }
            limitPend = undefined; limitPendN = 0; return;
          }
          rampOff = true; dlog('ramp: ' + val + ' not used, shows ? until the next road [' + limSrc + '] (id ' + best.id + ')'); }
        if (rampOff) { val = null; guess = false; limHeldNow = false; }
      }
    }
    if (!guess) noteRealLimit(roadName, val, lat, lon);   // v110
    if (/_link$/.test(hw) && val === currentLimit && val >= 100 && (!curWay || curWay.id !== best.id)) dlog('ramp under the car keeps ' + val + ' [' + limSrc + '] (id ' + best.id + ')');   // v130, log only (30 Dec 07:15: 120 for 44 s after an exit)
    if (currentLimit == null || (val === currentLimit && guess === limitGuess)) { limitPend = val; limitPendN = 0; limitPendAt = Date.now(); limitGuess = guess; curWay = cand; showLimit(val, guess); return; }
    // a different value must win two fixes in a row before the sign changes (no flicker at junctions)
    // v111 (drive log 24 Dec: 60/80/60/80 within 3-10 s on Robert Sobukwe Road): the new number must also have held for a few
    // seconds, longer when the new piece has no name (a short unnamed piece beside a named main road). The sign never waits when it shows "?".
    // v122 (28 Dec morning log, a road with 80): passing a side street without a number turned the sign to "?" after 2 fixes, and its 60 from
    // TomTom was then shown and spoken at once, because a "?" is replaced without waiting. While the road the sign reads from is still under
    // the car (still), another road without a number (bare) now has to hold 6 s, a slip road 3.5 s; standing pauses that wait, and TomTom's
    // answer for the same street goes on with it. Once the old road is left, everything is as before.
    // v124 (29 Dec morning log, freeway with 120): a ramp with its own 60 beside the car for over 6 s was shown and spoken. While the freeway
    // is still under the car and the route has no turn near, a slip road is not the car's road, for 10 s of driving at most (then the normal waits decide: he may be on it).
    // v131: when the route itself goes on along the road the sign reads from, a slip road beside it is not his road, however long it runs there
    if (/_link$/.test(hw) && ov == null && still && roadName !== curWay.name && routeStaysOn(curWay.name, best, ways, lat, lon)) { limitPend = undefined; limitPendN = 0; return; }
    if (/_link$/.test(hw) && ov == null && still && linkMs < 10000 && roadName !== curWay.name && noTurnNear(lat, lon)) { if (moving) linkMs += Math.min(sinceT, 2000); limitPend = undefined; limitPendN = 0; return; }
    var side = bare && still;
    if (side && !moving) { if (limitPendN > 0) limitPendAt += sinceT; return; }
    var holdMs = side ? (/_link$/.test(hw) ? 3500 : 6000) : val == null ? 0 : !roadName && curWay && curWay.name && curWay.name !== 'this road' ? 6000 : 3500;
    if (val === limitPend || (side && limitPend === null && limitPendWay === best.id && limitPendN > 0)) { limitPend = val; limitPendN++; } else { limitPend = val; limitPendN = 1; limitPendAt = Date.now(); if (Date.now() - limCandLogAt > 4000) { limCandLogAt = Date.now(); dlog('limit candidate ' + (val == null ? '?' : val) + (guess ? ' (guess)' : '') + ' on ' + (roadName || 'unnamed road') + ' [' + limSrc + '] while showing ' + (currentLimit == null ? '?' : currentLimit) + (limitGuess ? ' (guess)' : '') + ': waits for 2 fixes + ' + Math.round(holdMs / 1000) + ' s'); } }   // v116
    limitPendWay = best.id; limitPendSide = side;
    if (limitPendN >= 2 && Date.now() - limitPendAt >= holdMs) { limitGuess = guess; curWay = cand; showLimit(val, guess); }
  }
  function lookupLimit(lat, lon, moving) {
    var now = Date.now();
    if (corridorAt(lat, lon)) { pickLimit(lat, lon, moving); return; }   // v68: roads of the route are on the phone, no server needed
    var off = limitCache ? distM(limitCache.lat, limitCache.lon, lat, lon) : Infinity;
    if (limitCache && off < 450) pickLimit(lat, lon, moving);
    else if (limitCache ? off >= 480 : limitFails > 0) {          // road list stale, or OSM servers failing: TomTom or "?"
      var ol = offLimit(lat, lon, moving);      // v86: the saved offline roads, when downloaded
      curWay = null;
      showStreet(ol && ol.name ? ol.name : null);     // no road list for here: show no name rather than an old one
      if (ol && ol.val != null) {                     // a real tagged limit from the saved roads: no TomTom call
        limitGuess = false; showLimit(ol.val);
      } else {
        var tv = ttFallback(lat, lon, moving, undefined);
        if (tv === null && ol && ol.cls) {            // TomTom answered "nothing" (or is off): the legal default of that road type
          limitGuess = true; showLimit(ol.cls, true);
        } else if (tv !== undefined) {
          limitGuess = false; showLimit(tv);
        } else if (!(ttLimit && ttLimit.way === undefined && distM(ttLimit.lat, ttLimit.lon, lat, lon) < 300)) {
          limitGuess = false; showLimit(null);        // waiting, and nothing recent to go on
        }
      }
    }
    var wait = Math.min(30000, LIMIT_MIN_INTERVAL_MS * Math.pow(2, limitFails));
    if (queryBusy || off < LIMIT_REFETCH_M || now - lastQuery.time < wait) return;
    queryBusy = true;
    lastQuery = { time: now };

    var q = '[out:json][timeout:10];way(around:500,' + lat.toFixed(6) + ',' + lon.toFixed(6) +
            ')[highway~"' + ROAD_RE + '"];out tags geom;';
    overpass(q, 8000)   // v111: was 15000; a dead server cost 15 s before the next one answered (drive log 24 Dec)
      .then(function (data) {
        limitFails = 0;
        limitCache = {
          lat: lat, lon: lon,
          ways: (data.elements || []).filter(function (w) {
            return w.geometry && w.tags && DRIVABLE[w.tags.highway];
          })
        };
        if (gpsStatus) return;
        var at = lastLatLng || { lat: lat, lng: lon };
        pickLimit(at.lat, at.lng, moving);
      })
      .catch(function () {
        limitFails = Math.min(limitFails + 1, 4);   // back off: 3, 6, 12, 24, 30 s
      })
      .then(function () {
        queryBusy = false;
      });
  }

  // ---------- Roads along the route (v68) ----------
  // drivelog_14: the 500 m road list above was asked for every ~150 m driven, and only one server answered
  // (often after 12 s, a quarter of the time not at all), so the sign went stale or showed "?".
  // Now, when a route is set, every road within 60 m of the whole route and its speed cameras come in ONE request
  // and are kept on the phone. While the car is within 40 m of a kept route line, the limit, street names and cameras
  // come from there: no server needed while driving, and a trip driven before (work, home) works with no signal.
  // Off the kept roads (detour, no route): the 500 m list as before. Kept: up to 12 stretches, 45 days, 2.5 MB (app) / 400 KB (browser). v79g: stretches driven with a picked stop are pinned (up to 40, never expire, dropped last).
  var ROADS_KEY = 'yb-maps-roads';
  var CORR_M = 60, CORR_ON_M = 40, CORR_HAVE_M = 25, CORR_STEP_M = 50, CORR_CHUNK = 300;
  // The Android app has its own storage (https://localhost); on github.io the browser app shares it with the dashboard,
  // whose money data must never run out of room, so the browser app keeps far less.
  var CORR_KEEP = 12, CORR_PIN_KEEP = 40, CORR_DAYS = 45, CORR_RETRY_MS = [20000, 60000, 120000, 300000, 600000, 900000];   // v97: was 3 tries and then given up for the whole drive (15 Dec: servers down all day); now 3 quick tries, then 5, 10 and 15 min while the same route is on
  var CORR_BYTES = location.hostname === 'localhost' ? 2500000 : 400000;
  var KEEP_TAGS = ['highway', 'name', 'ref', 'maxspeed', 'maxspeed:forward', 'maxspeed:backward', 'maxspeed:type', 'source:maxspeed'];
  var corridors = [];              // newest first: {t: last used, ft: fetched, pts:[{lat,lon}], bb:[s,w,n,e], ways:[{id,tags,geometry,bb}], cams:[{id,lat,lon,max}]}
  var corrHit = null, corrTimer = null, corrBusy = false, corrGen = 0, corrCams = [];

  function bbOf(pts, m) {
    var s = 90, w = 180, n = -90, e = -180;
    pts.forEach(function (g) { if (g.lat < s) s = g.lat; if (g.lat > n) n = g.lat; if (g.lon < w) w = g.lon; if (g.lon > e) e = g.lon; });
    var dy = m / 110540, dx = m / (111320 * Math.cos(((s + n) / 2) * Math.PI / 180));
    return [s - dy, w - dx, n + dy, e + dx];
  }
  // within m metres of a road's box (cheap test before the exact one); roads without a box always pass
  function nearBB(w, lat, lon, m) {
    var b = w.bb;
    if (!b) return true;
    var dy = m / 110540, dx = m / (111320 * Math.cos(lat * Math.PI / 180));
    return lat >= b[0] - dy && lat <= b[2] + dy && lon >= b[1] - dx && lon <= b[3] + dx;
  }
  function corrCovers(c, lat, lon, m) {
    var b = c.bb;
    if (lat < b[0] || lat > b[2] || lon < b[1] || lon > b[3]) return false;
    var p = { lat: lat, lon: lon };
    if (c.pts.length === 1) return distM(lat, lon, c.pts[0].lat, c.pts[0].lon) < m;
    for (var i = 0; i < c.pts.length - 1; i++) if (distToSegM(p, c.pts[i], c.pts[i + 1]) < m) return true;
    return false;
  }
  // the kept stretch the car is on (within 40 m of its line), or null
  function corridorAt(lat, lon) {
    if (!corridors) return null;                // asked before this part of the file has run
    if (corrHit && corridors.indexOf(corrHit) >= 0 && corrCovers(corrHit, lat, lon, CORR_ON_M)) return corrHit;
    corrHit = null;
    for (var i = 0; i < corridors.length; i++) {
      if (corrCovers(corridors[i], lat, lon, CORR_ON_M)) { corrHit = corridors[i]; break; }
    }
    return corrHit;
  }
  // the road list for here: the kept route roads first, else the 500 m list while it is fresh
  function roadsHere(lat, lon) {
    var c = corridorAt(lat, lon);
    if (c) return c.ways;
    if (limitCache && distM(limitCache.lat, limitCache.lon, lat, lon) < 450) return limitCache.ways;
    return null;
  }
  function corrUnpack(r) {
    var pts = r.line.map(function (a) { return { lat: a[0], lon: a[1] }; });
    return {
      t: r.t, ft: r.ft || r.t, pts: pts, bb: bbOf(pts, CORR_M),
      ways: r.ways.map(function (a) {
        var g = a[2].map(function (x) { return { lat: x[0], lon: x[1] }; });
        return { id: a[0], tags: a[1], geometry: g, bb: bbOf(g, 0) };
      }),
      cams: r.cams || [], pin: r.pin ? 1 : 0
    };
  }
  function corrPack(c) {
    var r6 = function (v) { return Math.round(v * 1e6) / 1e6; };
    return {
      t: c.t, ft: c.ft, pin: c.pin ? 1 : 0,
      line: c.pts.map(function (p) { return [r6(p.lat), r6(p.lon)]; }),
      ways: c.ways.map(function (w) { return [w.id, w.tags, w.geometry.map(function (g) { return [r6(g.lat), r6(g.lon)]; })]; }),
      cams: c.cams
    };
  }
  function hasStopPts() { return stops.some(function (s) { return s.pt; }); }   // an empty stop row does not pin a trip
  function corrSave() {
    // v79g: stretches driven with stops (the carpool runs) are PINNED: they never expire and are dropped last, so a run driven
    // once keeps its speed limits and cameras with no server needed, whatever the OSM servers do afterwards
    corridors.sort(function (a, b) { return ((b.pin ? 1 : 0) - (a.pin ? 1 : 0)) || (b.t - a.t); });
    var unp = 0, kept = [];
    corridors.forEach(function (c2) { if (c2.pin) { if (kept.length < CORR_PIN_KEEP) kept.push(c2); } else if (unp++ < CORR_KEEP) kept.push(c2); });
    corridors = kept;
    var packed = corridors.map(corrPack), sizes = packed.map(function (p) { return JSON.stringify(p).length + 1; });
    var total = 2; sizes.forEach(function (n) { total += n; });
    while (packed.length && total > CORR_BYTES) {   // too big for the phone's store: drop the oldest stretch (sizes counted once, not re-stringified)
      if (corridors[packed.length - 1] && corridors[packed.length - 1].pin) dlog('roads kept on the phone: store full, dropped the oldest pinned stretch');
      total -= sizes.pop(); packed.pop();
    }
    while (packed.length) {                         // a write can still fail (storage quota): drop one more and retry
      try { localStorage.setItem(ROADS_KEY, JSON.stringify(packed)); return; } catch (e) { packed.pop(); }
    }
    try { localStorage.removeItem(ROADS_KEY); } catch (e) {}
  }
  try {
    var savedRoads = JSON.parse(localStorage.getItem(ROADS_KEY) || '[]');
    var oldest = Date.now() - CORR_DAYS * 86400000;
    if (Array.isArray(savedRoads)) savedRoads.forEach(function (r) {
      if (r && (r.pin || (r.ft || r.t) > oldest) && r.line && r.line.length && r.ways) corridors.push(corrUnpack(r));   // 45 days after it was fetched, used or not
    });
  } catch (e) { corridors = []; }

  // points every 50 m along the route (the line the request asks around, and the test of what is kept already)
  function routeSamples() {
    var out = [];
    if (!routePts || !routePts.length) return out;
    out.push(routePts[0]);
    var left = CORR_STEP_M;
    for (var i = 0; i < routePts.length - 1; i++) {
      var a = routePts[i], b = routePts[i + 1], len = routeCum[i + 1] - routeCum[i], at = 0;
      while (len - at >= left) {
        at += left; left = CORR_STEP_M;
        var f = at / len;
        out.push({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
      }
      left -= len - at;
    }
    var last = routePts[routePts.length - 1], tail = out[out.length - 1];
    if (distM(tail.lat, tail.lon, last.lat, last.lon) > 1) out.push(last);
    return out;
  }
  function scheduleCorridor() {
    clearTimeout(corrTimer);
    var gen = ++corrGen;
    corrTimer = setTimeout(function () { fetchCorridor(gen, 0); }, 2500);   // trying several destinations quickly asks once
  }
  function corrQuery(pts) {
    var line = pts.map(function (p) { return p.lat.toFixed(5) + ',' + p.lon.toFixed(5); }).join(',');
    var a = 'around:' + CORR_M + ',' + line;
    return '[out:json][timeout:35];way(' + a + ')[highway~"' + ROAD_RE + '"]->.w;' +
           '(node(' + a + ')["highway"="speed_camera"];node(' + a + ')["enforcement"="maxspeed"];)->.c;' +
           '.w out tags geom;.c out;';
  }
  function fetchCorridor(gen, tries) {
    if (gen !== corrGen || !routePts) return;
    if (corrBusy) { corrTimer = setTimeout(function () { fetchCorridor(gen, tries); }, 3000); return; }
    // v70: during an outage pause wait it out instead of using up one of the 3 retries with no request made
    if (Date.now() < ovDownUntil) { corrTimer = setTimeout(function () { fetchCorridor(gen, tries); }, ovDownUntil - Date.now() + 500); return; }
    var s = routeSamples(), miss = [], nMiss = 0, used = [];
    s.forEach(function (p) {
      var c = null;
      for (var k = 0; k < corridors.length && !c; k++) if (corrCovers(corridors[k], p.lat, p.lon, CORR_HAVE_M)) c = corridors[k];
      if (c && used.indexOf(c) < 0) used.push(c);
      miss.push(!c); if (!c) nMiss++;
    });
    var now = Date.now();
    used.forEach(function (c) { c.t = now; if (hasStopPts()) c.pin = 1; });   // stretches this route uses are kept longest; with stops = pinned (v79g)
    if (nMiss <= 2) {
      if (used.length) corrSave();
      dlog(used.length ? 'roads along route: on the phone already (' + used.length + ' part' + (used.length === 1 ? '' : 's') + ')' : 'roads along route: route too short to ask');
      return;
    }
    // runs of points not kept yet (one kept point of overlap each side), cut into requests of at most 300 points (15 km)
    var chunks = [], cur = null, curNew = false;   // curNew: the part holds a point not kept yet (not only overlap)
    for (var i = 0; i < s.length; i++) {
      if (miss[i]) {
        if (!cur) { cur = []; if (i > 0) cur.push(s[i - 1]); }
        cur.push(s[i]); curNew = true;
        if (cur.length >= CORR_CHUNK) { chunks.push(cur); cur = [s[i]]; curNew = false; }
      } else if (cur) {
        if (curNew) { cur.push(s[i]); chunks.push(cur); }
        cur = null; curNew = false;
      }
    }
    if (cur && curNew && cur.length > 1) chunks.push(cur);
    corrBusy = true;
    var t0 = Date.now(), got = 0, nWays = 0, nCams = 0;
    function next(k) {
      if (k >= chunks.length || gen !== corrGen || !routePts) {
        corrBusy = false;
        if (got) dlog('roads along route: ' + nWays + ' roads, ' + nCams + ' cameras, ' + got + ' of ' + chunks.length + ' part' + (chunks.length === 1 ? '' : 's') + ' in ' + Math.round((Date.now() - t0) / 1000) + ' s');
        return;
      }
      overpass(corrQuery(chunks[k]), 40000).then(function (d) {
        var ways = [], cams = [], seen = {};
        (d.elements || []).forEach(function (e) {
          if (e.type === 'way' && e.geometry && e.tags && DRIVABLE[e.tags.highway]) {
            var tags = {};
            KEEP_TAGS.forEach(function (k2) { if (e.tags[k2] != null) tags[k2] = e.tags[k2]; });
            var g = e.geometry.filter(function (x) { return x && x.lat != null; });
            if (g.length > 1) ways.push({ id: e.id, tags: tags, geometry: g, bb: bbOf(g, 0) });
          } else if (e.type === 'node' && e.lat != null && !seen[e.id]) {
            seen[e.id] = 1;
            cams.push({ id: e.id, lat: e.lat, lon: e.lon, max: parseMaxspeed(e.tags && e.tags.maxspeed) });
          }
        });
        if (!ways.length) throw new Error('no roads in the answer');   // a route always has roads: something went wrong
        corridors.unshift({ t: Date.now(), ft: Date.now(), pin: hasStopPts() ? 1 : 0, pts: chunks[k], bb: bbOf(chunks[k], CORR_M), ways: ways, cams: cams });
        corrSave();
        rebuildCorrCams();
        got++; nWays += ways.length; nCams += cams.length;
        next(k + 1);
      }).catch(function (e) {
        corrBusy = false;
        dlog('roads along route failed (part ' + (k + 1) + ' of ' + chunks.length + '): ' + String(e && e.message || e).slice(0, 60) +
             (tries < CORR_RETRY_MS.length ? ' - again in ' + CORR_RETRY_MS[tries] / 1000 + ' s' : ' - then every 10 min for 2 h; the 500 m list carries on'));
        if (tries < CORR_RETRY_MS.length && gen === corrGen) corrTimer = setTimeout(function () { fetchCorridor(gen, tries + 1); }, CORR_RETRY_MS[tries]);
        else if (gen === corrGen && tries < CORR_RETRY_MS.length + 12) corrTimer = setTimeout(function () { fetchCorridor(gen, tries + 1); }, 600000);   // v79g: keep asking for good: ask again every 10 min while this route is set
      });
    }
    next(0);
  }

  // ---------- Destination search + route ----------
  var NOMINATIM = 'https://nominatim.openstreetmap.org/search';
  var OSRM_SERVERS = [
    'https://router.project-osrm.org/route/v1/driving/',
    'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
  ];
  var OFF_ROUTE_M = 50;
  var OFF_ROUTE_MS = 4000;
  var REROUTE_GAP_MS = 10000;
  // Faster reroute: act sooner when the GPS direction can be trusted (see fastCheck)
  var FAST_MIN_SPEED = 4, FAST_ACC_M = 25, FAST_FIX_GAP_MS = 2500, FAST_GAP_MS = 5000, REROUTE_FAIL_MS = 10000;
  var AGREE_M = 25, AGREE_DEG = 45, NEAR_SEG_M = 50;
  var AWAY_M = 25, AWAY_DEG = 15, AWAY_FIXES = 3, AWAY_RISE_M = 5;
  var WRONG_DEG = 135, WRONG_MS = 2500, WRONG_MOVE_M = 15, WRONG_MIN_KMH = 15;   // v103: 1500 ms / 10 m; v111: 2500 ms / 15 m and not below 15 km/h (a slow pick-up manoeuvre looked like wrong way)
  // v102: a turn the route did not ask for (or a turn missed) acts as soon as the car is TURN_M off the line and pointing
  // TURN_DEG away from where the route goes next. Before, driving straight past a turn took 7-14 s: the road behind still
  // counted as "running along the route" until the car was 50 m away.
  var TURN_M = 20, TURN_DEG = 40, TURN_ACC_M = 15, TURN_AHEAD_M = 25, TURN_FIXES = 2;
  var turnN = 0;
  // v103: driving on a side or parallel road within 50 m of the route looked like "on the route" (nothing measured which road
  // the car was on). Now the road the car is on (nearest road within 15 m running its way, from the roads kept on the phone)
  // is compared with the route: if fewer than 2 of 6 route points around the car lie within 9 m of that road, the car is on
  // a road the route does not use. 2 fixes and 12 m driven, and more than 10 m from the route line, then the route is worked out again.
  var OTHER_FIXES = 3, OTHER_MOVE_M = 25, OTHER_JUNC_M = 150, OTHER_ON_M = 9, OTHER_WAY_M = 15, OTHER_DEG = 40, OTHER_ACC_M = 12, OTHER_OFF_M = 10, OTHER_FORK_M = 500, OTHER_FORK_BEHIND_M = 300;
  var otherRun = null;
  var KEPT_M = 100;
  var FAST_DEST_M = 150, TURNED_AGAIN_DEG = 60, TT_REFUSED_MS = 1800000;

  var fromEl = document.getElementById('from');
  var toEl = document.getElementById('to');
  var goEl = document.getElementById('go');
  var resultsEl = document.getElementById('results');
  var tripEl = document.getElementById('trip');
  var clearEl = document.getElementById('clear');
  // While a route is showing, fold the From/To boxes away (like Google) so the map stays visible; ✎ opens them again
  var barEl = document.getElementById('bar');
  var editingTrip = false;
  function syncBarMode() {
    barEl.classList.toggle('driving', !tripEl.classList.contains('hidden') && !editingTrip);
    barEl.classList.toggle('editing', !tripEl.classList.contains('hidden') && editingTrip);   // v113: turn banner steps aside while typing
  }
  document.getElementById('edit-trip').addEventListener('click', function () {
    editingTrip = !editingTrip;
    syncBarMode();
  });

  // v95: swipe up on the search panel (saved places, chips, results) to fold it away, like Google Maps. Only when the list is
  // not scrolling (top and bottom both in view, or already at the bottom) and not while naming a place; tapping Where to? brings it back.
  (function () {
    // v96: smooth. The panel follows the finger while you swipe up (moves up and fades), then on release either slides away and
    // collapses (past 60 px) or springs back. Only transform, opacity and max-height are animated.
    var sy = null, sx = 0, atEnd0 = false, drag = false, busy = false, backT = null, seq0 = 0;
    function reset() {
      resultsEl.style.transition = ''; resultsEl.style.transform = ''; resultsEl.style.opacity = '';
      resultsEl.style.maxHeight = ''; resultsEl.style.overflow = '';
    }
    resultsEl.addEventListener('touchstart', function (e) {
      if (busy) { sy = null; return; }
      if (backT) { clearTimeout(backT); backT = null; reset(); }
      if (e.touches.length !== 1) { sy = null; if (drag) { drag = false; reset(); } return; }
      sy = e.touches[0].clientY; sx = e.touches[0].clientX; drag = false;
      atEnd0 = !(resultsEl.scrollHeight > resultsEl.clientHeight + 2 && resultsEl.scrollTop + resultsEl.clientHeight < resultsEl.scrollHeight - 2);   // judged before the finger moves the list
    }, { passive: true });
    resultsEl.addEventListener('touchmove', function (e) {
      if (sy === null || !atEnd0 || busy) return;
      var t = e.touches[0], dy = sy - t.clientY, dx = Math.abs(t.clientX - sx);
      if (dy <= 8 || dx > dy * 0.7 || resultsEl.querySelector('.namer, input')) { if (drag) { drag = false; reset(); } return; }
      drag = true;
      resultsEl.style.transition = 'none';
      resultsEl.style.transform = 'translateY(' + (-dy * 0.7) + 'px)';
      resultsEl.style.opacity = String(Math.max(0.25, 1 - dy / 220));
    }, { passive: true });
    resultsEl.addEventListener('touchend', function (e) {
      if (sy === null) { if (drag && !busy) { drag = false; reset(); } return; }
      var t = e.changedTouches[0], dy = sy - t.clientY, dx = Math.abs(t.clientX - sx);
      sy = null;
      var wasDrag = drag; drag = false;
      var commit = dy >= 60 && dx <= dy * 0.7 && atEnd0 && !resultsEl.querySelector('.namer, input');
      if (!commit) {
        if (wasDrag) {
          resultsEl.style.transition = 'transform .18s ease-out, opacity .18s ease-out';
          resultsEl.style.transform = ''; resultsEl.style.opacity = '';
          backT = setTimeout(function () { backT = null; reset(); }, 200);
        }
        return;
      }
      busy = true; seq0 = searchSeq;
      var h = resultsEl.offsetHeight;
      resultsEl.style.overflow = 'hidden'; resultsEl.style.maxHeight = h + 'px';
      void resultsEl.offsetHeight;
      resultsEl.style.transition = 'transform .2s ease-out, opacity .2s ease-out, max-height .2s ease-out';
      resultsEl.style.transform = 'translateY(' + (-h * 0.5) + 'px)'; resultsEl.style.opacity = '0'; resultsEl.style.maxHeight = '0px';
      setTimeout(function () {
        reset(); busy = false;
        if (seq0 === searchSeq) {   // a search typed during the 0.2 s is left alone (and keeps its keyboard)
          endSearch(); resultsEl.innerHTML = '';
          try { toEl.blur(); } catch (er) { }
        }
      }, 220);
    }, { passive: true });
    resultsEl.addEventListener('touchcancel', function () { sy = null; if (drag) { drag = false; reset(); } }, { passive: true });
  })();

  // v94: your own live-location link (replaces the v78 hand-off to Google Maps). The share button makes a random link
  // <page>?live=<token>; while it is on, this phone writes its position to one Firestore document (liveShares/<token>, REST, no SDK)
  // every 5 s, and anyone who opens the link sees the web Maps page with a moving dot and no controls. It ends on Stop (tap 📡 again),
  // or after 2 h (if the app is closed the document just stops updating and expires by its own exp time). Needs the Firestore rules in tools/live-share.rules.
  // Only lat, lon, speed, accuracy and times are sent: no name, no route, no places. The Firebase web key is public by design
  // (it names the project; the rules decide who may read or write).
  var LIVE_KEY = 'AIzaSyDF8tMtpqWufVg71B5LIVU4M-sEIo0mK3o';
  var LIVE_DOC = 'https://firestore.googleapis.com/v1/projects/my-dashboard-b3483/databases/(default)/documents/liveShares/';
  var LIVE_PAGE = 'https://yasinbadaron90-collab.github.io/yb-maps/';
  var LIVE_HOURS = 2, LIVE_EVERY_MS = 5000;
  var LIVE_VIEW = (/[?&]live=([A-Za-z0-9_-]{20,40})/.exec(location.search) || [])[1] || '';
  var liveTok = '', liveShareTimer = null, liveEnd = 0, liveFails = 0, liveAcc = 0, liveBusy = false;
  function liveToken() {
    var a = new Uint8Array(18); crypto.getRandomValues(a);
    return btoa(String.fromCharCode.apply(null, a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');   // 24 characters
  }
  function liveWrite(tok) {
    var f = lastLatLng, now = Date.now();
    if (!f) return Promise.resolve(false);
    var fields = { lat: { doubleValue: f.lat }, lon: { doubleValue: f.lng }, acc: { doubleValue: liveAcc || 0 },
                   spd: { doubleValue: lastKmh || 0 }, t: { integerValue: String(now) }, exp: { integerValue: String(liveEnd) } };
    return fetch(LIVE_DOC + tok + '?key=' + LIVE_KEY, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fields }) })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return true; });
  }
  function liveButton() {
    var b = document.getElementById('share-live'); if (!b) return;
    b.style.outline = liveTok ? '3px solid #e53935' : ''; b.style.outlineOffset = liveTok ? '-3px' : '';
    b.setAttribute('aria-label', liveTok ? 'Stop sharing live location' : 'Share live location');
  }
  function liveStop(why) {
    clearInterval(liveShareTimer); liveShareTimer = null;
    var t = liveTok; liveTok = ''; liveButton();
    if (t) { try { fetch(LIVE_DOC + t + '?key=' + LIVE_KEY, { method: 'DELETE', keepalive: true }).catch(function () { }); } catch (e) { } }
    if (why) flash(why, false, 4000);
    dlog('live share off' + (why ? ': ' + why : ''));
  }
  function liveStart() {
    if (liveBusy) return;
    if (!curFix()) { flash('Waiting for GPS, try again in a moment', true, 4000); return; }
    liveBusy = true;
    var tok = liveToken(); liveEnd = Date.now() + LIVE_HOURS * 3600000; liveFails = 0;
    liveWrite(tok).then(function () {
      liveBusy = false; liveTok = tok; liveButton();
      liveShareTimer = setInterval(function () {
        if (Date.now() > liveEnd) { liveStop('Live sharing ended (time limit)'); return; }
        if (!curFix()) return;   // no fresh GPS: the last position stays and the link shows how old it is
        var cur = liveTok; liveWrite(cur).then(function () { if (cur !== liveTok) { try { fetch(LIVE_DOC + cur + '?key=' + LIVE_KEY, { method: 'DELETE' }); } catch (e) { } } liveFails = 0; }).catch(function (e) {
          liveFails++; dlog('live share failed: ' + String(e && e.message).slice(0, 50));
          if (liveFails === 6) flash('Live location paused (weak signal). Still trying', false, 6000);   // v99: was a red 'not reaching the server' banner for a dropped signal
        });
      }, LIVE_EVERY_MS);
      var url = LIVE_PAGE + '?live=' + tok, text = 'Follow my live location (stops in ' + LIVE_HOURS + ' h): ' + url;
      dlog('live share on');
      if (navigator.share) { navigator.share({ title: 'My live location', text: 'Follow my live location (stops in ' + LIVE_HOURS + ' h)', url: url }).catch(function () { }); return; }
      try { navigator.clipboard.writeText(text).then(function () { flash('Link copied. Paste it to the person', false, 5000); }, function () { prompt('Copy the link:', text); }); }
      catch (e) { prompt('Copy the link:', text); }
    }).catch(function (e) {
      liveBusy = false; dlog('live share could not start: ' + String(e && e.message).slice(0, 50));
      flash('Live sharing is not set up on the server yet (' + String(e && e.message).slice(0, 20) + ')', true, 7000);
    });
  }
  document.getElementById('share-live').addEventListener('click', function () {
    if (liveTok) { if (confirm('Stop sharing your live location?')) liveStop('Live sharing stopped'); return; }
    liveStart();
  });

  // The person who opens the link: same page, no controls, a blue dot that moves. Asks no GPS permission and sends nothing back.
  function liveViewer(tok) {
    var st = document.createElement('style');
    st.textContent = '#bar,#nav,#trip,#warn,#undo,#card,#speed,#limit,#mute,#traffic,#recenter,#compass,#status,#save-place,#share-live{display:none!important}' +
      '#livebar{position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 12px);z-index:5000;background:#fff;color:#1b1f23;border-radius:16px;padding:12px 16px;font:600 15px/1.3 system-ui,sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.35)}' +
      '#livebar small{display:block;font-weight:400;color:#5b6570;margin-top:2px}';
    document.head.appendChild(st);
    var bar = document.createElement('div'); bar.id = 'livebar'; bar.innerHTML = '<span>📡 Live location</span><small>Looking for the location…</small>';
    document.body.appendChild(bar);
    var sub = bar.querySelector('small'), dot = null, ring = null, follow = true, ended = false, timer = null;
    map.on('dragstart', function () { follow = false; });
    bar.addEventListener('click', function () { follow = true; if (dot) map.setView(dot.getLatLng(), Math.max(map.getZoom(), 16)); });
    function end(msg) { ended = true; clearInterval(timer); sub.textContent = msg; if (dot) { dot.setStyle({ fillColor: '#9aa0a6' }); } }
    function num(f, k) { var v = f && f[k]; return v ? Number(v.doubleValue != null ? v.doubleValue : v.integerValue) : NaN; }
    function poll() {
      if (ended) return;
      fetch(LIVE_DOC + tok + '?key=' + LIVE_KEY).then(function (r) {
        if (r.status === 404 || r.status === 403) { end('Sharing has ended'); return null; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        if (!d) return;
        var f = d.fields, lat = num(f, 'lat'), lon = num(f, 'lon'), t = num(f, 't'), exp = num(f, 'exp'), spd = num(f, 'spd'), acc = num(f, 'acc');
        if (isNaN(lat) || isNaN(lon)) throw new Error('bad data');
        if (exp && Date.now() > exp) { end('Sharing has ended'); return; }
        var ll = L.latLng(lat, lon);
        if (!dot) { dot = L.circleMarker(ll, { radius: 10, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).addTo(map); map.setView(ll, 17); }
        else { dot.setLatLng(ll); if (follow) map.panTo(ll, { animate: true }); }
        var ago = Math.max(0, Math.round((Date.now() - t) / 1000));
        sub.textContent = (ago < 90 ? 'Updated ' + ago + ' s ago' : 'Last seen ' + Math.round(ago / 60) + ' min ago') + (spd >= 5 ? ' · ' + Math.round(spd) + ' km/h' : (spd >= 0 ? ' · stopped' : ''));
      }).catch(function () { if (!ended) sub.textContent = 'No signal, trying again…'; });
    }
    poll(); timer = setInterval(poll, 5000);
  }
  if (LIVE_VIEW) setTimeout(function () { liveViewer(LIVE_VIEW); }, 300);

  var MY_LOC = 'My location';
  var hereEl = document.getElementById('here');
  var lastKmh = null, lastFixT = 0;
  // v73: a GPS fix older than 2 min is not 'here' any more (indoors, or GPS stopped after arrival): drivelog_17 + screenshot 8 Dec 18:15,
  // the app said '10 m' from Astron and 'You are already here' while the phone was at home. curFix() is the fix only while it is fresh.
  var FIX_STALE_MS = 120000;
  function curFix() { return lastLatLng && Date.now() - lastFixT < FIX_STALE_MS ? lastLatLng : null; }
  function isStopped() { return lastKmh != null && lastKmh < 5 && Date.now() - lastFixT < 5000; }   // unknown counts as moving
  var lastLatLng = null;       // latest GPS fix
  var fromPt = null;           // null = use my GPS position
  var toPt = null;
  var routeLine = null, endMarker = null, startMarker = null;
  var routeOpts = [], routeSel = 0;            // only the fastest route is kept (a list of one)
  var routeBaseAt = 0, lastTrafficCheck = 0;
  var routeGen = 0;            // goes up when a route is set or cleared: a late traffic answer is then ignored
  var routePts = null;         // [{lat, lon}]
  var routeCum = null;         // metres along the route at each point
  var routeIdx = 0;            // where we are along routePts
  var tripFrac = 1;            // share of the route still to drive (1 = all)
  var routeFromGps = true;
  var routeInputs = null;       // {toText, fromText, fromPt} as they were when the route was made
  var offSince = 0, lastReroute = 0, routing = false;
  var armed = false;            // the fast rules only work once the car has been seen driving this route
  var agreeN = 0;               // fixes in a row that run along the route
  var awayRun = null, wrongRun = null, fastSince = 0;   // what the fast rules are counting
  var prevOff = null;           // metres off the route at the previous trusted fix
  var lastFixStamp = 0, trustedFix = null;              // trustedFix: {at, heading}, or null
  var unarmedReroutes = 0;      // automatic reroutes since the car was last seen on a route
  var keptFrom = null, keptAt = 0;   // metres along the route: where the car started following it, and the last place
  var rerouteHoldUntil = 0, ttRefusedUntil = 0;
  var pauseFollowUntil = 0;
  var resetZoom = false;

  var endIcon = L.divIcon({
    className: 'end-icon', html: '<div></div>', iconSize: [22, 22], iconAnchor: [11, 11]
  });

  // ---------- Stops (pickups on the way). Order = the order listed ----------
  var stopsEl = document.getElementById('stops');
  var stops = [];                 // [{row, input, pt, done}]
  var MAX_STOPS = 8;
  var stopLayer = L.layerGroup().addTo(map);

  function viaList() {            // stops still to do, in order
    return stops.filter(function (s) { return s.pt && !s.done; });
  }
  function drawStopMarkers() {
    stopLayer.clearLayers();
    stops.forEach(function (s, i) {
      if (!s.pt) return;
      L.marker(s.pt, {
        icon: L.divIcon({
          className: 'stop-icon' + (s.done ? ' done' : ''),
          html: '<div>' + (s.done ? '✓' : (i + 1)) + '</div>',
          iconSize: [26, 26], iconAnchor: [13, 13]
        }),
        interactive: false, keyboard: false
      }).addTo(stopLayer);
    });
  }
  function renumberStops() {
    stops.forEach(function (s, i) { s.num.textContent = i + 1; });
  }
  function resetStops() {
    stops.forEach(function (s) { s.row.remove(); });
    stops.length = 0;
    stopLayer.clearLayers();
  }
  function setTripText() {
    var rt = routeOpts[routeSel];
    if (!rt) return;
    var n = viaList().length;
    var dur = rt.duration * tripFrac;
    var eta = new Date(Date.now() + dur * 1000);
    var hh = ('0' + eta.getHours()).slice(-2) + ':' + ('0' + eta.getMinutes()).slice(-2);
    var m = rt.distance * tripFrac, delay = (rt.delay || 0) * tripFrac;
    var km = m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m';
    var late = [delay >= 60 ? '+' + Math.round(delay / 60) + ' min traffic' : '', n ? '📍' + n + ' · ' + viaList()[0].input.value.split(',')[0].trim().slice(0, 14) : ''].filter(Boolean).join(' ');   // v117: the next pickup by name
    document.getElementById('trip-eta').textContent = hh;
    document.getElementById('trip-rest').textContent = fmtDur(dur) + ' · ' + km;
    document.getElementById('trip-late').textContent = late;
  }

  var stopSaidAt = 0;
  var leftDest = false;           // with stops: only "arrived" once we have moved away from where we started or from the destination
  var routeStartPt = null;
  var routeViaS = [];             // stops this route was built with (legs match these, in order)
  function markStopDone(s) {
    if (!s || s.done) return;
    s.done = true;
    if (steps) { saveTrip(true); if (s.pt) wayDone(s.pt.lat, s.pt.lng); }
    drawStopMarkers();
    setTripText();
    var nm = s.input.value.trim();
    flash('Stop reached' + (nm ? ': ' + nm : ''), false, 4000);
    stopSaidAt = Date.now();
    if (steps) speak('Stop reached' + (nm ? ', ' + nm : ''), 'stop');   // v130: before the early call of the next turn (30 Dec: said 4 s after it)
  }

  function shortName(r) {
    var parts = String(r.display_name || '').split(',');
    return parts.slice(0, 2).join(',').trim();
  }

  var autoPickFn = null;   // set by a pasted Google link: the first result is used at once, no tap
  // v57: Go on a typed name that is clearly ONE place (top result has every typed word in its own name, no extra words, and no other
  // differently named place does too; the same mall listed twice counts as one) starts the route at once. Otherwise the list shows.
  var goAutoText = null;
  function coreName(r) { return nameWords(String(r.display_name).split(',')[0]).filter(function (w) { return !/^(the|mall|centre|center|shopping|complex|plaza)$/.test(w); }).join(' '); }   // name without the words that only mean "mall" (park, square, walk, gate... stay: "Vangate Park" is not "Vangate Mall"): "Vangate Mall" = "Vangate Shopping Centre"
  var ROAD_WORDS = /^(road|rd|street|st|drive|dr|avenue|ave|lane|ln|way|crescent|close|boulevard|blvd|highway|freeway|route|n1|n2|m3|m5|m7)$/;
  // Returns the place Go should route to, or null (show the list). Candidates are results that match as well as the first one does
  // (tier 0/1, no extra words). All candidates must have the same core name, else it is ambiguous. The same place is listed by TomTom
  // and OpenStreetMap, so candidates within 800 m of each other form one cluster; when the same name exists in several far-apart clusters
  // (a real mall plus an odd entry elsewhere) the cluster wins if it has 3+ entries and every other cluster is a single entry.
  function clearWinner(text, list) {
    if (!list.length) return null;
    var typed = nameWords(text), sig = typed.filter(function (w) { return !GENERIC_WORDS.test(w); });
    if (!sig.length) return null;
    var cand = list.filter(function (r) { return nameTier(text, r) <= 1 && nameExtra(text, r) === 0; });
    if (!cand.length || cand[0] !== list[0]) return null;           // the best-ranked result must itself be a clean match
    var core = coreName(cand[0]);
    if (cand.some(function (r) { return coreName(r) !== core; })) return null;      // different names match equally: ambiguous
    var clusters = [];
    cand.forEach(function (r) {
      var la = parseFloat(r.lat), lo = parseFloat(r.lon);
      for (var k = 0; k < clusters.length; k++) if (distM(clusters[k].la, clusters[k].lo, la, lo) < 800) { clusters[k].items.push(r); return; }
      clusters.push({ la: la, lo: lo, items: [r] });
    });
    var best = clusters[0];
    if (clusters.length > 1) {
      clusters.sort(function (a, b) { return b.items.length - a.items.length; });
      if (clusters[0].items.length < 3 || clusters[1].items.length > 1) return null;   // 3+ entries against lone odd ones only: two listings of one far branch must not beat a near one
      best = clusters[0];
    }
    var w = best.items[0], wW = nameWords(String(w.display_name).split(',')[0]);
    if (wW.some(function (x) { return ROAD_WORDS.test(x); })) return null;               // roads: "Main Road" exists in every suburb
    if (!sig.every(function (x) { return wW.indexOf(x) >= 0; }) && sig.join('') !== wW.filter(function (x) { return !MALL_WORDS.test(x); }).join('')) return null;   // whole words, not a start ("cape" is not "Cape Town")
    if (w._dist == null || !isFinite(w._dist) || w._dist - list[0]._dist > 20000) return null;      // a far branch listed 3 times does not beat a near one                              // no position: "nearest" means nothing
    return w;
  }
  // v62: a picture of the place (satellite view from Esri, free) so you can tell it is the right one; shown on every result row and on
  // the "Going to X" card. Not shown offline; a failed picture just disappears.
  var PLACE_ICO = {   // v27: shared by the saved-places row, the typed matches and plain result rows
    home: '<path d="M12 3.2 3.5 10.6V20h5.8v-5.4h5.4V20h5.8v-9.4z"/>',
    work: '<path d="M9 4h6a1.5 1.5 0 0 1 1.5 1.5V7H20a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h3.5V5.5A1.5 1.5 0 0 1 9 4zm0 1.5V7h6V5.5z"/>',
    pin: '<path d="M12 2.5a6.5 6.5 0 0 0-6.5 6.5c0 4.9 6.5 12.5 6.5 12.5S18.5 13.9 18.5 9A6.5 6.5 0 0 0 12 2.5zm0 8.9A2.4 2.4 0 1 1 12 6.6a2.4 2.4 0 0 1 0 4.8z"/>'
  };
  function placeIco(name, cls) {
    var nm = String(name || '').trim(), key = /^home\b/i.test(nm) ? 'home' : /^work\b|office/i.test(nm) ? 'work' : 'pin';
    var ic = document.createElement('span');
    ic.className = cls || 'pico';
    ic.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + PLACE_ICO[key] + '</svg>';
    return ic;
  }
  function placePic(r, w, h) {
    var la = parseFloat(r.lat), lo = parseFloat(r.lon), dl = 0.0016, dn = dl * (w / h) / Math.max(0.2, Math.cos(la * Math.PI / 180));
    var img = document.createElement('img');
    img.className = 'place-pic'; img.alt = ''; img.width = w; img.height = h; img.loading = 'lazy';
    img.src = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=' +
      (lo - dn).toFixed(6) + ',' + (la - dl).toFixed(6) + ',' + (lo + dn).toFixed(6) + ',' + (la + dl).toFixed(6) +
      '&bboxSR=4326&imageSR=4326&size=' + (w * 2) + ',' + (h * 2) + '&format=jpg&f=image';
    img.onerror = function () { img.style.visibility = 'hidden'; };   // v27: keep its space so the rows do not jump
    return img;
  }
  var goingCard = null, goingTimer = null;
  function hideGoingCard() { clearTimeout(goingTimer); if (goingCard) { goingCard.remove(); goingCard = null; } }
  function showGoingCard(r, name, onWrong) {
    hideGoingCard();
    var c = document.createElement('div'); c.className = 'going-card';
    c.appendChild(placePic(r, 300, 150));
    var n = document.createElement('b'); n.textContent = 'Going to ' + name; c.appendChild(n);
    var cr = document.createElement('small'); cr.textContent = 'Picture: Esri, Maxar, Earthstar Geographics'; c.appendChild(cr);
    var row = document.createElement('div'); row.className = 'going-btns';
    var ok = document.createElement('button'); ok.type = 'button'; ok.textContent = 'Right place'; ok.addEventListener('click', hideGoingCard);
    var wb = document.createElement('button'); wb.type = 'button'; wb.className = 'wrong-place'; wb.textContent = 'Wrong place';
    wb.addEventListener('click', function () { hideGoingCard(); onWrong(); });
    row.appendChild(ok); row.appendChild(wb); c.appendChild(row);
    document.body.appendChild(c); goingCard = c;
    goingTimer = setTimeout(hideGoingCard, 15000);
  }
  function showResults(list, onPick) {
    resultsEl.innerHTML = '';
    var gt = goAutoText; goAutoText = null;
    if (gt) gt = fixTypos(gt, list);
    var gw = (gt && !autoPickFn && onPick) ? clearWinner(gt, list) : null;
    if (gw) {
      var gp = String(gw.display_name).split(','), gn = gp[0] + (gp[1] ? ', ' + gp[1].trim() : '');
      var typedOrig = toEl.value;
      onPick(gw); flash('Going to ' + gn, false, 3000);
      // the route has started and the top panel is now the trip bar, so the check card floats under it (15 s, or ✕)
      showGoingCard(gw, gn, function () { if (steps) dlog('trip closed on the Going card'); cancelRouting(); setStatus(gpsStatus ? statusEl.textContent : ''); clearRoute(); resetStops(); toPt = null; toEl.value = typedOrig; showResults(list, onPick); });
      return;
    }
    if (autoPickFn) { var ap = autoPickFn; autoPickFn = null; if (list.length) { ap(list[0]); return; } }
    if (!list.length) {
      // v114: a saved place that matches what is typed is still offered when the online search finds nothing
      if (onPick === pickTo && document.activeElement === toEl && appendSavedMatches(toEl.value)) return;
      if (stopTyping && document.activeElement === stopTyping.input && appendSavedMatches(stopTyping.input.value, stopSavedPick(stopTyping))) return;
      var m = document.createElement('div');
      m.className = 'msg';
      m.textContent = 'No places found';
      resultsEl.appendChild(m);
      return;
    }
    var hasPic = false;
    if (onPick === pickTo && document.activeElement === toEl) appendSavedMatches(toEl.value);
    else if (stopTyping && document.activeElement === stopTyping.input) appendSavedMatches(stopTyping.input.value, stopSavedPick(stopTyping));   // v114
    list.forEach(function (r) {
      var d = document.createElement('div');
      d.className = 'res';
      var left = document.createElement('span');
      left.className = 'res-name';
      var parts = String(r.display_name).split(',');
      var t = document.createElement('b');
      t.textContent = parts[0];
      var rest = document.createElement('small');
      rest.textContent = parts.slice(1, 4).join(',').trim();
      left.appendChild(t);
      left.appendChild(rest);
      d.appendChild(left);
      if (navigator.onLine !== false && list.indexOf(r) < 4) { d.insertBefore(placePic(r, 72, 54), left); hasPic = true; }
      else d.insertBefore(placeIco('', 'pico'), left);
      if (r._dist != null) {
        var dist = document.createElement('span');
        dist.className = 'res-dist';
        dist.textContent = fmtDist(r._dist);
        d.appendChild(dist);
      }
      var hl = r._poi ? hoursLine(r._poi) : '';   // v85: Open / Closed on the row
      if (hl) { var ot = document.createElement('span'); ot.className = 'res-dist'; ot.style.color = hl.indexOf('🟢') === 0 ? '#1a8f3c' : '#c0392b'; ot.textContent = hl.indexOf('🟢') === 0 ? 'Open' : 'Closed'; d.appendChild(ot); }
      var info = document.createElement('button');   // v81: place page (the row itself still picks the place, as before)
      info.type = 'button'; info.className = 'res-info'; info.textContent = 'ⓘ'; info.setAttribute('aria-label', 'Place details');
      info.addEventListener('click', function (ev) {
        ev.stopPropagation();
        showPlace(r, function () { resultsEl.innerHTML = ''; onPick(r); }, function () { showResults(list, onPick); });
      });
      d.appendChild(info);
      d.addEventListener('click', function () {
        resultsEl.innerHTML = '';
        onPick(r);
      });
      resultsEl.appendChild(d);
    });
    if (hasPic) { var cr = document.createElement('div'); cr.className = 'pic-credit'; cr.textContent = 'Pictures: Esri, Maxar, Earthstar Geographics'; resultsEl.appendChild(cr); }
  }

  // v54: a result whose name has the words you typed comes first (any place: "vangate mall", "canal walk", "tyger valley centre").
  // Generic words (mall, centre, shopping...) may differ between what you type and how the map names the place.
  // Distance only orders results inside each group (v55: tiers 0 and 1 are ordered by distance plus 1 km per extra name word). Tier 0: all typed words in the place name. 1: all the non-generic words
  // in a mall-like name (centre, plaza...). 2: those words in any name or address. 3: the rest.
  var GENERIC_WORDS = /^(the|mall|centre|center|shopping|plaza|square|complex|market|park|village|junction|crossing|walk|gate|city|town|petrol|station|garage|fuel|filling|service|supermarket|shop|shops|restaurant|takeaway|takeaways|atm|hospital|pharmacy|chemist|police|parking|mosque|masjid|church)$/;
  function nameWords(t) { return String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean); }   // accents dropped, any alphabet kept
  function nameTier(text, r) {
    var words = nameWords(text);
    if (!words.length) return 3;
    var nm = ' ' + nameWords(String(r.display_name || '').split(',')[0]).join(' ') + ' ';
    var all = ' ' + nameWords(r.display_name).join(' ') + ' ';
    function has(h, w) { return h.indexOf(' ' + w + ' ') >= 0 || h.indexOf(' ' + w) >= 0; }
    var sig = words.filter(function (w) { return !GENERIC_WORDS.test(w); });
    if (!sig.length) return 0;      // only kind words ("petrol station", "mall"): nothing to rank by name, nearest first
    var nmJoin = nm.replace(/ /g, ''), sigJoin = sig.join('');
    var sigInName = sig.every(function (w) { return has(nm, w); }) || (sigJoin.length >= 5 && nmJoin.indexOf(sigJoin) >= 0);   // "tyger valley" = "Tygervalley"
    if (words.every(function (w) { return has(nm, w); })) return 0;
    if (sigInName && nameWords(nm).some(function (w) { return w !== 'the' && GENERIC_WORDS.test(w); })) return 1;   // "Vangate Shopping Centre" for "vangate mall"; not "Vangate Drive"
    if (sigInName || words.every(function (w) { return has(all, w); })) return 2;
    return 3;
  }
  // v55: how many words of the place's own name are neither typed nor a mall word ("Dental Studios - Vangate Mall Branch" = 4,
  // "Vangate Shopping Centre" = 0, "Vangate Mall Pharmacy" = 1). Among name matches the place that IS the thing typed beats the
  // shops inside it. Each extra word costs 1 km (max 4) in the sort, so a bare-name place 25 km away never beats a branch 1 km away.
  var MALL_WORDS = /^(the|mall|centre|center|shopping|plaza|square|complex|market|park|village|junction|crossing|walk|gate|city|town)$/;
  function nameExtra(text, r) {
    var typed = nameWords(text);
    if (!typed.some(function (w) { return !GENERIC_WORDS.test(w); })) return 0;      // only kind words: nearest first, as before
    var typedJoin = typed.join('');
    return nameWords(String(r.display_name || '').split(',')[0]).filter(function (w) {
      return typed.indexOf(w) < 0 && !(w.length >= 5 && typedJoin.indexOf(w) >= 0) && !MALL_WORDS.test(w) &&
        !typed.some(function (t) { return t.length >= 3 && w.indexOf(t) === 0; });   // "van" covers "vangate"; typedJoin: "tygervalley" = typed "tyger valley"
    }).length;
  }
  // v60: typos. A typed word of 5+ letters that is in no result's name but is 1 letter off (2 when 9+ letters) from a name word
  // that is ("summerset" -> "somerset", "vangatr" -> "vangate") is read as that word, so ranking and Go's auto-route treat it as typed.
  function editDist(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    if (a.length === b.length) for (var k = 0; k < a.length - 1; k++) if (a.charAt(k) !== b.charAt(k) && a.slice(0, k) + a.charAt(k + 1) + a.charAt(k) + a.slice(k + 2) === b) return 1;   // two letters swapped = 1 slip
    var p = [], i, j, c, t;
    for (j = 0; j <= b.length; j++) p[j] = j;
    for (i = 1; i <= a.length; i++) {
      t = p[0]; p[0] = i;
      for (j = 1; j <= b.length; j++) {
        c = p[j];
        p[j] = Math.min(p[j] + 1, p[j - 1] + 1, t + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
        t = c;
      }
    }
    return p[b.length];
  }
  function fixTypos(text, list) {
    var seen = {}, names = [];
    list.forEach(function (r) { nameWords(String(r.display_name).split(',')[0]).forEach(function (w) { if (!seen[w]) { seen[w] = 1; names.push(w); } }); });
    return nameWords(text).map(function (w) {
      if (w.length < 5 || seen[w] || names.some(function (n) { return n.indexOf(w) === 0; })) return w;   // exact, or a start of a name word ("van")
      var best = w, bd = w.length >= 9 ? 3 : 2;
      names.forEach(function (n) { if (n.length >= 5) { var d = editDist(w, n); if (d < bd) { bd = d; best = n; } } });
      return best;
    }).join(' ');
  }
  function rankResults(text, list) {
    text = fixTypos(text, list);
    list.forEach(function (r, i) {
      r._tier = nameTier(text, r); r._i = i;
      r._grp = r._tier <= 1 ? 0 : r._tier;      // tiers 0 and 1 are one group
      var dd = isFinite(r._dist) && r._dist != null ? r._dist : 0;
      r._key = r._grp === 0 ? Math.min(nameExtra(text, r), 4) * 1000 + dd : dd;
    });
    list.sort(function (x, y) {
      if (x._grp !== y._grp) return x._grp - y._grp;
      if (x._key !== y._key) return x._key - y._key;
      if (x._tier !== y._tier) return x._tier - y._tier;
      return x._i - y._i;      // no distance known: keep the server's own order
    });
    return list;
  }

  function nominatim(text, bounded, extra) {
    var url = NOMINATIM + '?format=jsonv2&limit=10&q=' + encodeURIComponent(text) + (extra || '');
    if (biasLL()) {
      var b = biasLL(), d = bounded ? 0.3 : 0.7; // ~30 km box, or soft bias
      url += '&viewbox=' + (b.lng - d) + ',' + (b.lat + d) + ',' + (b.lng + d) + ',' + (b.lat - d);
      if (bounded) url += '&bounded=1';
    }
    return fetchJson(url, 8000, { headers: { 'Accept': 'application/json' } });
  }

  // Looks within ~30 km of me, widens if nothing is found. Order: name match first, then nearest (rankResults).
  function osmSearch(text, onPick, note) {
    var alive = newSearch();
    if (note) {
      var nn = document.createElement('div');
      nn.className = 'msg';
      nn.textContent = note;
      resultsEl.insertBefore(nn, resultsEl.firstChild);
    }
    var first = biasLL() ? nominatim(text, true) : nominatim(text, false);
    var widened = false;
    first
      .then(function (list) {
        if (list.length || !biasLL()) return list;
        widened = true;
        return nominatim(text, false);
      })
      .then(function (list) {
        if (!alive()) return;
        if (curFix()) {
          list.forEach(function (r) {
            r._dist = distM(biasLL().lat, biasLL().lng, parseFloat(r.lat), parseFloat(r.lon));
          });
        }
        rankResults(text, list);
        showResults(list.slice(0, 8), onPick);
        if (widened && list.length) {
          var n = document.createElement('div');
          n.className = 'msg';
          n.textContent = 'None within 30 km. Showing the nearest found. Tip: press and hold the map to drop a pin.';
          resultsEl.insertBefore(n, resultsEl.firstChild);
        }
      })
      .catch(function () {
        if (!alive()) return;
        offlineSearchShow(text, onPick, function () { resultsEl.innerHTML = '<div class="msg">Search failed. Try again.</div>'; });   // v84: offline places, if downloaded
      });
  }

  // ---------- Business search key (TomTom), stored on this phone only ----------
  var KEY_NAME = 'yb-maps-tomtom-key';
  function getKey() { try { return localStorage.getItem(KEY_NAME) || ''; } catch (e) { return ''; } }
  function setKey(v) { checkFails = 0; checkWaitUntil = 0; ttRefusedUntil = 0; try { if (v) localStorage.setItem(KEY_NAME, v); else { var old = localStorage.getItem(KEY_NAME); try { if (old) localStorage.setItem(KEY_NAME + '-bak', old); } catch (e2) {} localStorage.removeItem(KEY_NAME); } } catch (e) {} }   // v67: a removed key is kept as a backup so one tap brings it back
  function bakKey() { try { return localStorage.getItem(KEY_NAME + '-bak') || ''; } catch (e) { return ''; } }

  var CAT_WORDS = /^(atm|cash ?machine|petrol( station)?|fuel|gas station|pharmacy|chemist|restaurant|coffee|cafe|supermarket|hospital|clinic|bank|mosque|parking|toilets?|hotel|takeaway|car wash|bakery|butcher|liquor( store)?|police( station)?|post office)s?$/i;
  function tomtom(text, onPick, key, idx) {
    var alive = newSearch();
    function call(withRadius) {
      var url = 'https://api.tomtom.com/search/2/search/' + encodeURIComponent(text) +
                '.json?key=' + encodeURIComponent(key) + '&limit=10&language=en-GB&openingHours=nextSevenDays';
      if (idx) url += '&idxSet=' + idx;
      if (biasLL()) {
        url += '&lat=' + biasLL().lat + '&lon=' + biasLL().lng;
        if (withRadius) url += '&radius=60000';
      }
      return fetchJson(url, 8000).then(function (d) { return d.results || []; });
    }
    // TomTom misses some places OSM has (and the other way round), so ask both and merge.
    var osmList = nominatim(text, !!biasLL())
      .then(function (l) { return l.length || !biasLL() ? l : nominatim(text, false); })
      .catch(function () { return []; });
    // v79j: "atm", "petrol", "pharmacy"...: ask TomTom's category search too (what is open around me, nearest first, like Google Maps);
    // the plain text search only finds places with that word in the name (banks 4 km away instead of the petrol station ATM 260 m away)
    var isCat = CAT_WORDS.test(text.trim()) && !!biasLL() && !!curFix();   // needs a fresh fix: nearest-first needs real distances
    var catList = !isCat ? Promise.resolve([]) : fetchJson('https://api.tomtom.com/search/2/categorySearch/' + encodeURIComponent(text.trim()) +
        '.json?key=' + encodeURIComponent(key) + '&limit=20&language=en-GB&lat=' + biasLL().lat + '&lon=' + biasLL().lng + '&radius=15000', 8000)
      .then(function (d) { return d.results || []; }).catch(function () { return []; });
    call(true)
      .then(function (list) { return list.length || !biasLL() ? list : call(false); })
      .then(function (list) { return catList.then(function (c) {
        var have = {}; list.forEach(function (r) { have[r.id] = 1; });
        c.forEach(function (r) { if (!have[r.id]) list.push(r); });
        return list;
      }); })
      .then(function (list) { return osmList.then(function (o) { return { tt: list, osm: o }; }); })
      .then(function (both) {
        if (!alive()) return;
        var list = both.tt;
        var out = list.map(function (r) {
          var addr = (r.address && r.address.freeformAddress) || '';
          var name = r.poi && r.poi.name;
          return {
            display_name: name ? name + ', ' + addr : addr,
            lat: r.position.lat, lon: r.position.lon, _poi: r.poi || null,
            _dist: curFix() ? distM(biasLL().lat, biasLL().lng, r.position.lat, r.position.lon) : null
          };
        });
        both.osm.forEach(function (r) {
          var la = parseFloat(r.lat), lo = parseFloat(r.lon);
          var rn = coreName(r);
          // v58: the same place only (same name, within 80 m). A mall's centre is within 80 m of the shops inside it, so a
          // distance-only check dropped the mall itself and left only its shops.
          var dup = out.some(function (o) { return distM(o.lat, o.lon, la, lo) < 80 && coreName(o) === rn; });
          if (dup) return;
          out.push({
            display_name: r.display_name, lat: la, lon: lo,
            _dist: curFix() ? distM(biasLL().lat, biasLL().lng, la, lo) : null
          });
        });
        if (isCat) {
          out.sort(function (x, y) { return (x._dist == null ? 1e12 : x._dist) - (y._dist == null ? 1e12 : y._dist); });   // category word: nearest first, whatever the name
        } else rankResults(text, out);
        showResults(out.slice(0, 8), onPick);
      })
      .catch(function (err) {
        if (!alive()) return;
        var why = err && err.status === 403 || err && err.status === 401 ? 'key not accepted'
                : err && err.status === 429 ? 'daily limit reached' : 'no connection';
        osmSearch(text, onPick, 'Business search failed (' + why + '). Using free map data.');
      });
  }

  // ---------- v56: suggestions while typing (like Google Maps) ----------
  // Only with a TomTom key: the free OpenStreetMap search server does not allow search-as-you-type. 3+ letters, 400 ms after the
  // last key, TomTom "typeahead", the place typed first (rankResults). One request per pause (two when the first is empty) counts on the
  // free TomTom allowance. A refused key / used-up allowance (401/403/429) pauses suggestions for 30 min, any other failure for 20 s.
  // Area searches ("mosque near X"), Google links and Go are unchanged. Tapping a suggestion works like tapping a result.
  var liveTimer = null, liveLast = '', liveOffUntil = 0, liveShown = false;   // liveShown: the list on screen came from liveSuggest
  function liveSuggest(text, onPick) {
    var key = getKey();
    if (!key || text.length < 3 || text === liveLast || Date.now() < liveOffUntil || googleLink(text) || splitAreaQuery(text)) return;
    liveLast = text;
    autoPickFn = null;
    var alive = newSearch();
    var b = (typeof biasLL === 'function') ? biasLL() : lastLatLng;
    function call(withRadius) {
      var url = 'https://api.tomtom.com/search/2/search/' + encodeURIComponent(text) +
                '.json?key=' + encodeURIComponent(key) + '&typeahead=true&limit=10&language=en-GB';
      if (b) { url += '&lat=' + b.lat + '&lon=' + b.lng; if (withRadius) url += '&radius=60000'; }
      return fetchJson(url, 8000).then(function (d) { return d.results || []; });
    }
    call(true).then(function (l) { return l.length || !b ? l : call(false); }).then(function (list) {
      if (!alive()) return;
      var out = list.map(function (r) {
        var addr = (r.address && r.address.freeformAddress) || '';
        var name = r.poi && r.poi.name;
        return { display_name: name ? name + ', ' + addr : addr, lat: r.position.lat, lon: r.position.lon,
                 _dist: curFix() ? distM(lastLatLng.lat, lastLatLng.lng, r.position.lat, r.position.lon) : null };   // v73: distance only from a fresh fix (b is just the search bias)
      });
      rankResults(text, out);
      showResults(out.slice(0, 8), onPick);
      liveShown = true;
    }).catch(function (e) {
      var refused = e && (e.status === 401 || e.status === 403 || e.status === 429);
      if (refused) liveOffUntil = Date.now() + TT_REFUSED_MS;
      if (!alive()) return;
      liveLast = '';
      if (!refused) liveOffUntil = Date.now() + 20000;
      liveShown = true;
      resultsEl.innerHTML = '<div class="msg">' + (refused ? 'Suggestions off: TomTom key refused or limit reached. Press Go to search.' : 'Suggestions failed. Press Go to search.') + '</div>';
    });
  }

  // ---------- "mosque Kasselsvlei" / "petrol station near Bellville": that kind of place around that area ----------
  var KINDS = [   // [words typed, what to search for, heading, how a result of this kind is named or categorised]
    ['mosques?|masjids?|musjids?|masaajid', 'mosque', 'Mosques', 'mosque|masjid|musjid|masaajid|jamaa?t'],
    ['church(?:es)?', 'church', 'Churches', 'church|kerk|cathedral|chapel'],
    ['petrol stations?|petrol|filling stations?|fuel|garages?', 'petrol station', 'Petrol stations', 'petrol|filling|fuel|garage|service station'],
    ['supermarkets?|shops?', 'supermarket', 'Shops', 'supermarket|shop|market'],
    ['restaurants?|take ?aways?', 'restaurant', 'Restaurants', 'restaurant|take ?away|fast.food'],
    ['atms?', 'atm', 'ATMs', '\\batm\\b|cash dispenser'],
    ['hospitals?', 'hospital', 'Hospitals', 'hospital'],
    ['pharmacy|pharmacies|chemists?', 'pharmacy', 'Pharmacies', 'pharmacy|chemist'],
    ['police stations?|police', 'police station', 'Police stations', 'police'],
    ['parking', 'parking', 'Parking', 'parking']
  ];
  var ROAD_WORD = /^(street|st|road|rd|avenue|ave|drive|dr|lane|way|close|crescent|square|bend|court|station)$/i;
  function kindOf(words) {
    for (var i = 0; i < KINDS.length; i++) if (new RegExp('^(?:' + KINDS[i][0] + ')$', 'i').test(words)) return KINDS[i];
    return null;
  }
  // -> null: ordinary search. {plain}: that kind, nearest to me. {what, label, match, where, loose}: that kind around an area.
  // loose = no "near"/"in" typed, so the words must turn out to be a real area or road
  function splitAreaQuery(text) {
    var t = text.replace(/\s+/g, ' ').trim().replace(/ please$/i, '').replace(/^(the )?(nearest|closest) /i, '');
    var _br = t.match(/^(engen|engine|enjen|shell|bp|caltex|sasol|total|astron)(?: (garage|petrol|petrol station|fuel|fuel station|filling station|station|service station))?(?: (?:near ?by|near me|close by|around me|here))?$/i);
    if (_br && (_br[2] || /^(engen|caltex|sasol|astron)$/i.test(_br[1]))) return { plain: (/^(engine|enjen)$/i.test(_br[1]) ? 'Engen' : _br[1]) + ' petrol station' };   // Android app (v20d)
    if (kindOf(t)) return null;                          // just "petrol station": nearest to me, as before
    var m, k = null;
    // "around me", "in the area", "near town"... = nearest to me, never a place name to look up
    m = t.match(/^(.+?) (?:near ?by(?: me)?|close ?by(?: me)?|(?:near|close to|around|in) (?:me(?: now)?|us|here|town|my area|the area|this area)|here)$/i);
    if (m) return { plain: kindOf(m[1]) ? kindOf(m[1])[1] : m[1] };
    var what, where, loose = false;
    m = t.match(/^(.+?) (near|close to|around|in) (.+)$/i);
    if (m && (kindOf(m[1]) || /^(near|close to)$/i.test(m[2]))) {      // "in"/"around" only after a known kind
      k = kindOf(m[1]); what = k ? k[1] : m[1]; where = m[3];
    } else {
      for (var i = 0; i < KINDS.length && !k; i++) {       // "Kasselsvlei mosque" (area first, kind last)
        var end = t.match(new RegExp('^(.+?) (?:' + KINDS[i][0] + ')$', 'i'));
        if (end) { k = KINDS[i]; what = k[1]; where = end[1]; loose = true; }
      }
      if (!k) return null;
    }
    where = where.trim();
    var words = where.split(' ');
    if (/^(near|in|close|around|nearest|closest|the)$/i.test(where) || ROAD_WORD.test(where) || kindOf(where) ||
        (loose && (/^\d/.test(where) || /\b(near|in|close to|around)$/i.test(where) || ROAD_WORD.test(words[0])))) return null;
    return { what: what, label: k ? k[2] : what, match: k ? k[3] : null, where: where, loose: loose };
  }
  function isAreaHit(r) {          // an area or a road, not a shop, building or bus stop
    var c = r.category || r['class'];
    return c === 'place' || c === 'boundary' || (c === 'highway' && r.type !== 'bus_stop') || (c === 'landuse' && r.type === 'residential');
  }
  function wordsIn(text, name) {
    name = String(name).toLowerCase();
    return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every(function (w) { return name.indexOf(w) >= 0; });
  }
  // where is that area? "home"/"work" = your saved place. Otherwise OpenStreetMap first, then TomTom
  function findArea(q, key) {
    var own = q.where.toLowerCase().replace(/^(my )/, '').replace(/^(house)$/, 'home');
    var saved = getPlaces().filter(function (p) { return p.name.toLowerCase() === own; })[0];
    if (saved) return Promise.resolve({ lat: saved.lat, lon: saved.lon, name: saved.name });
    if (/^(my |(home|work|house|me|me now|us|here|town|the area|this area)$)/i.test(q.where)) return Promise.resolve(null);   // never look these up on the world map
    return nominatim(q.where, false, '&countrycodes=za').catch(function () { return []; }).then(function (l) {
      if (l.length) {
        // a suburb or town with exactly that name wins (the top hit for "Bellville" is its train station)
        var hit = l.filter(function (r) {
          var c = r.category || r['class'];
          return (c === 'place' || c === 'boundary') && String(r.display_name).split(',')[0].toLowerCase() === q.where.toLowerCase();
        })[0] || l[0];
        if (q.loose && !(isAreaHit(hit) && wordsIn(q.where, hit.display_name))) return null;
        return { lat: parseFloat(hit.lat), lon: parseFloat(hit.lon), name: shortName(hit) };
      }
      if (!key) return null;
      var url = 'https://api.tomtom.com/search/2/geocode/' + encodeURIComponent(q.where) + '.json?key=' + encodeURIComponent(key) +
        '&limit=1&countrySet=ZA' + (biasLL() ? '&lat=' + biasLL().lat + '&lon=' + biasLL().lng : '');
      return fetchJson(url, 8000).then(function (d) {
        var r = d.results && d.results[0];
        if (!r || (q.loose && !/^(Geography|Street|Cross Street)$/.test(r.type))) return null;
        return { lat: r.position.lat, lon: r.position.lon, name: (r.address && r.address.freeformAddress) || q.where };
      });
    });
  }
  function ttItem(r) {
    var addr = (r.address && r.address.freeformAddress) || '';
    var name = r.poi && r.poi.name;
    return { display_name: name ? name + ', ' + addr : addr, lat: r.position.lat, lon: r.position.lon,
             cat: ((r.poi && r.poi.categories) || []).join(' ') };
  }
  function osmItem(r) {
    return { display_name: r.display_name, lat: parseFloat(r.lat), lon: parseFloat(r.lon), cat: (r.type || '').replace(/_/g, ' ') };
  }
  // places of one kind around a point, widening from 5 km to 15 km
  function around(what, area, key) {
    if (!key) {
      var d = 0.08;
      return fetchJson(NOMINATIM + '?format=jsonv2&limit=20&bounded=1&q=' + encodeURIComponent(what) + '&viewbox=' +
        (area.lon - d) + ',' + (area.lat + d) + ',' + (area.lon + d) + ',' + (area.lat - d), 8000)
        .then(function (l) { return l.map(osmItem); });
    }
    function call(radius) {
      return fetchJson('https://api.tomtom.com/search/2/search/' + encodeURIComponent(what) + '.json?key=' + encodeURIComponent(key) +
        '&limit=20&language=en-GB&idxSet=POI&lat=' + area.lat + '&lon=' + area.lon + '&radius=' + radius, 8000)
        .then(function (d) { return (d.results || []).map(ttItem); });
    }
    return call(5000).then(function (l) { return l.length ? l : call(15000); });
  }
  // a place actually called what was typed ("Kasselsvlei Mosque") goes on top: right area words AND right kind
  function namedMatches(text, q, key) {
    var req = key
      ? fetchJson('https://api.tomtom.com/search/2/search/' + encodeURIComponent(text) + '.json?key=' + encodeURIComponent(key) +
          '&limit=10&language=en-GB&idxSet=POI&countrySet=ZA' + (biasLL() ? '&lat=' + biasLL().lat + '&lon=' + biasLL().lng : ''), 8000)
          .then(function (d) { return (d.results || []).map(ttItem); })
      : nominatim(text, false, '&countrycodes=za').then(function (l) { return l.map(osmItem); });
    var kind = new RegExp(q.match || q.what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    return req.then(function (l) {
      return l.filter(function (r) {
        var name = String(r.display_name).split(',')[0];
        return wordsIn(q.where, name) && kind.test(name + ' ' + r.cat);
      });
    }).catch(function () { return []; });
  }
  // Only the newest search may write results, and only while its "Searching…" line is still on screen
  // (typing, ✕, settings, a dropped pin or another list all end it)
  var searchSeq = 0, pendingMark = null;
  function endSearch() {            // drop a search in progress and its "Searching…" line
    searchSeq++; goAutoText = null; hideGoingCard();
    if (pendingMark && pendingMark.parentNode) pendingMark.remove();
    pendingMark = null;
  }
  function newSearch() {
    var seq = ++searchSeq;
    resultsEl.innerHTML = '';
    var mark = document.createElement('div');
    mark.className = 'msg';
    mark.textContent = 'Searching…';
    resultsEl.appendChild(mark);
    pendingMark = mark;
    return function () { return seq === searchSeq && mark.parentNode === resultsEl; };
  }
  function areaSearch(text, q, onPick, key, idx) {
    var alive = newSearch();
    var plain = function () { if (alive()) plainSearch(text, onPick, idx); };
    var pause = function () { return new Promise(function (ok) { setTimeout(ok, key ? 0 : 1100); }); };  // free server: 1 a second
    findArea(q, key).then(function (area) {
      if (!alive()) return;
      if (!area) {
        if (/^(my |(home|work|house)$)/i.test(q.where)) return plainSearch(q.what, onPick, idx);   // nothing saved by that name
        return plain();
      }
      var named;
      return pause().then(function () { return namedMatches(text, q, key); })
        .then(function (n) { named = n; return pause(); })
        .then(function () { return around(q.what, area, key).catch(function () { return []; }); })
        .then(function (near) {
          if (!alive()) return;
          near.sort(function (x, y) { return distM(area.lat, area.lon, x.lat, x.lon) - distM(area.lat, area.lon, y.lat, y.lon); });
          var out = [];
          named.concat(near).forEach(function (r) {
            if (out.some(function (o) { return o.display_name.split(',')[0] === r.display_name.split(',')[0] && distM(o.lat, o.lon, r.lat, r.lon) < 80; })) return;
            if (curFix()) r._dist = distM(biasLL().lat, biasLL().lng, r.lat, r.lon);   // shown: how far from me
            out.push(r);
          });
          if (!out.length) return plain();
          showResults(out.slice(0, 10), onPick);
          var head = document.createElement('div');
          head.className = 'msg';
          head.textContent = q.label + ' near ' + area.name;
          resultsEl.insertBefore(head, resultsEl.firstChild);
        });
    }).catch(plain);
  }

  function plainSearch(text, onPick, idx) {
    var key = getKey();
    if (key) return tomtom(text, onPick, key, idx);
    osmSearch(text, onPick);
  }
  // ---------- Google Maps links: share a place from Google Maps, paste the link in a box ----------
  // Full links carry the place (pin position and/or name). Short links (maps.app.goo.gl) have to be opened first;
  // a browser may not follow them, so only the Android app does (window.__ybResolve, from its shim).
  var GLINK = /https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.|maps\.)?google\.[a-z.]+\/maps)[^\s"'<>]*/i;
  function googleLink(t) { var m = String(t).match(GLINK); return m ? m[0] : null; }
  function googleParse(u) {
    var dec;
    try { dec = decodeURIComponent(String(u).replace(/\+/g, ' ')); } catch (e) { dec = String(u).replace(/\+/g, ' '); }
    var c = dec.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || dec.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) ||
            dec.match(/[?&](?:q|ll|destination|query)=(-?\d+\.\d+)[, ]+(-?\d+\.\d+)/);
    var n = dec.match(/\/maps\/place\/([^\/@?]+)/) || dec.match(/[?&](?:q|query|destination)=([^&]+)/);
    var name = n ? n[1].trim() : '';
    if (/^-?\d+\.\d+[, ]+-?\d+\.\d+$/.test(name)) name = '';
    var lat = c ? parseFloat(c[1]) : null, lon = c ? parseFloat(c[2]) : null;
    if (lat != null && !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { lat = null; lon = null; }
    return { lat: lat, lon: lon, name: name };
  }
  function googleSay(t) { autoPickFn = null; resultsEl.innerHTML = ''; var m = document.createElement('div'); m.className = 'msg'; m.textContent = t; resultsEl.appendChild(m); }
  function googleNameSearch(name, onPick, idx, alive) {
    var parts = name.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    var tries = [name];
    if (parts.length > 2) tries.push(parts.slice(1).join(', '));                                   // without the shop name
    if (parts.length > 2) tries.push(parts.slice(1).join(', ').replace(/^\d+[A-Za-z]?\s+/, ''));   // without the house number
    var seen = {};
    tries = tries.filter(function (t) { return t && !seen[t] && (seen[t] = 1); });
    var i = 0;
    if (getKey()) return plainSearch(name, onPick, idx);   // TomTom finds a shop by name and address in one go
    function next() {
      if (!alive()) return;
      if (i >= tries.length) return plainSearch(name, onPick, idx);
      var t = tries[i++];
      nominatim(t, false).then(function (list) {
        if (!alive()) return;
        if (!list.length) return setTimeout(next, 1100);       // free server: 1 a second
        showResults(list.slice(0, 5), onPick);
      }).catch(function () { if (alive()) setTimeout(next, 1100); });
    }
    next();
  }
  function googleSearch(link, onPick, idx) {
    var alive = newSearch();
    autoPickFn = onPick;
    var isShort = !/google\.[a-z.]+\/maps/i.test(link);
    var get;
    if (!isShort) get = Promise.resolve(link);
    else if (window.__ybResolve) get = window.__ybResolve(link);
    else { googleSay('Short Google links only open in the YB Maps Android app. Paste the place name instead.'); return; }
    get.then(function (full) {
      if (!alive()) return;
      var g = googleParse(full || link);
      if (g.lat != null) {
        var r = { display_name: g.name || 'Place from Google Maps', lat: g.lat, lon: g.lon };
        resultsEl.innerHTML = '';
        onPick(r);
        return;
      }
      if (!g.name) { googleSay('Could not read a place from that link.'); return; }
      googleNameSearch(g.name, onPick, idx, alive);
    }).catch(function () { if (alive()) googleSay('Could not open the link. Check your signal and try again.'); });
  }
  function search(text, onPick, idx) {
    autoPickFn = null;
    goAutoText = null;
    var gl = googleLink(text);
    if ((!idx || idx === 'POI') && lastLatLng && isAtmWord(text)) return atmSearch(text, onPick);   // v92: the 🏧 ATM chip passes 'POI', which v91 skipped;   // v91: ATMs incl. those at petrol stations, like the V2 app
    if (!gl && typeof navigator !== 'undefined' && navigator.onLine === false) return offlineSearchShow(text, onPick, function () { plainSearch(text, onPick, idx); });   // v84: no signal
    if (gl) return googleSearch(gl, onPick, idx);
    if (!idx && getKey() && lastLatLng && catOf(text)) return catSearch(text, onPick, getKey());   // v85
    var q = splitAreaQuery(text);
    if (q && q.plain) return plainSearch(q.plain, onPick, idx);
    if (q) return areaSearch(text, q, onPick, getKey(), idx);
    plainSearch(text, onPick, idx);
  }

  // Tap the sign: moving = one-tap flag for later (no typing while driving); stopped = type the real limit.
  function flashStatus(t) { setStatus(t); setTimeout(function () { if (!gpsStatus) setStatus(''); }, 2500); }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  limitEl.addEventListener('click', function () {
    if (!isStopped()) {
      if (!curWay) { flashStatus('No road found here'); return; }
      var fl = lsGet(FLAGS_KEY, []).filter(function (f) { return f.way !== curWay.id; });
      fl.push({ way: curWay.id, name: curWay.name, lat: lastLatLng ? lastLatLng.lat : null, lon: lastLatLng ? lastLatLng.lng : null, t: Date.now() });
      lsSet(FLAGS_KEY, fl);
      flashStatus('Flagged ' + curWay.name + '. Fix it when you park.');
      return;
    }
    showLimitPanel();
  });
  var limPanelOpen = false;
  function closeLimitPanel() { limPanelOpen = false; if (resultsEl.querySelector('.namer .lim-tag')) resultsEl.innerHTML = ''; }
  function showLimitPanel() {
    if (!isStopped()) return;      // typing is locked while moving or when the speed is unknown
    limPanelOpen = true;
    editingTrip = true; syncBarMode();
    resultsEl.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'namer';
    var ov = lsGet(LIMOV_KEY, {}), fl = lsGet(FLAGS_KEY, []);
    var rows = [];
    if (curWay && !fl.some(function (f) { return f.way === curWay.id; })) rows.push({ way: curWay.id, name: curWay.name + ' (here)' });
    fl.slice().reverse().forEach(function (f) { rows.push({ way: f.way, name: f.name, flagged: true }); });
    var html = '<p class="state lim-tag">Road speed limits (saved on this phone)</p>';
    if (!rows.length) html += '<p>No roads yet. While driving, tap the sign to flag a road, then fix it here when parked.</p>';
    rows.forEach(function (r, i) {
      html += '<div class="srow" style="margin-bottom:8px;align-items:center"><span style="flex:1">' + esc(r.name) + '</span>' +
        '<input data-i="' + i + '" type="number" inputmode="numeric" min="5" max="130" placeholder="--" style="width:64px;text-align:center" value="' + (ov[r.way] != null ? ov[r.way] : '') + '">' +
        '<button data-s="' + i + '" type="button">Save</button>' +
        (ov[r.way] != null ? '<button data-r="' + i + '" type="button" class="btn2">Remove</button>' : '') + '</div>';
    });
    box.innerHTML = html;
    resultsEl.appendChild(box);
    // re-read the sign only if the changed road is the one under us; if no road can be found, show "?" rather than the removed number
    function resetSign(way) {
      if (!curWay || curWay.id !== way) return;
      limitPend = undefined; currentLimit = undefined;
      if (lastLatLng && roadsHere(lastLatLng.lat, lastLatLng.lng)) pickLimit(lastLatLng.lat, lastLatLng.lng, false);
      if (currentLimit === undefined) { limitGuess = false; showLimit(null); }
    }
    function done() { showLimitPanel(); }
    box.addEventListener('click', function (e) {
      var si = e.target.getAttribute && e.target.getAttribute('data-s'), ri = e.target.getAttribute && e.target.getAttribute('data-r');
      if (!isStopped()) { closeLimitPanel(); return; }
      if (si != null) {
        var r = rows[+si], n = parseInt(box.querySelector('input[data-i="' + si + '"]').value, 10);
        if (!(n >= 5 && n <= 130)) return;
        var o = lsGet(LIMOV_KEY, {}); o[r.way] = n; lsSet(LIMOV_KEY, o);
        lsSet(FLAGS_KEY, lsGet(FLAGS_KEY, []).filter(function (f) { return f.way !== r.way; }));
        resetSign(r.way); done();
      } else if (ri != null) {
        var r2 = rows[+ri], o2 = lsGet(LIMOV_KEY, {}); delete o2[r2.way]; lsSet(LIMOV_KEY, o2);
        resetSign(r2.way); done();
      }
    });
  }

  // Moving settings between two copies of the app (browser app to Android app): they cannot read each other's storage,
  // so the settings go out as text and come back in. Only 'yb-maps-' keys with text values; the camera list is a cache.
  function exportSettings() {
    var o = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('yb-maps-') === 0 && k !== CAM_KEY && k !== ROADS_KEY && k !== WAYS_KEY && k !== TRIP_KEY && k !== TRIPS_KEY && k !== MAIL_CODE_KEY) o[k] = localStorage.getItem(k);   // caches stay behind
      }
    } catch (e) {}
    return JSON.stringify({ ybmaps: 1, data: o });
  }
  var IMPORT_RULES = (function () {
    function prims(o) { var c = {}; Object.keys(o).forEach(function (k) { var v = o[k]; if (typeof v === 'string' ? v.length <= 200 : (typeof v === 'number' ? isFinite(v) : (typeof v === 'boolean' || v === null))) c[k] = v; }); return c; }
    function num(v) { return typeof v === 'number' && isFinite(v); }
    function parse(v) { try { return JSON.parse(v); } catch (e) { return null; } }
    function key(v) { return typeof v === 'string' && /^[A-Za-z0-9_.\-]{8,200}$/.test(v) ? v : null; }
    function flag(v) { return v === '0' || v === '1' ? v : null; }
    var r = {};
    r['yb-maps-tomtom-key'] = key; r['yb-maps-carto-key'] = key;
    r['yb-maps-muted'] = flag; r['yb-maps-traffic'] = flag; r['yb-maps-headup'] = flag;
    r['yb-maps-limits'] = function (v) {          // {wayId: km/h}
      var o = parse(v), c = {};
      if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
      Object.keys(o).forEach(function (k) { if (/^\d+$/.test(k) && num(o[k])) c[k] = o[k]; });
      return JSON.stringify(c);
    };
    r['yb-maps-flags'] = function (v) {           // [{way, name, lat, lon, t}]
      var a = parse(v);
      if (!Array.isArray(a)) return null;
      return JSON.stringify(a.filter(function (f) { return f && typeof f === 'object' && num(f.way) && typeof f.name === 'string'; }).map(prims));
    };
    r['yb-maps-places'] = function (v) {          // [{name, lat, lon, ...}]
      var a = parse(v);
      if (!Array.isArray(a)) return null;
      return JSON.stringify(a.filter(function (p) { return p && typeof p === 'object' && typeof p.name === 'string' && p.name && num(p.lat) && num(p.lon); }).map(prims));
    };
    r['yb-maps-doors'] = function (v) {           // v128: [{n, d: [[lat, lon], ...], no}]
      var a = parse(v);
      if (!Array.isArray(a)) return null;
      return JSON.stringify(a.filter(function (g) { return g && typeof g.n === 'string' && g.n && g.n.length <= 200 && Array.isArray(g.d) && g.d.length && g.d.length <= 4 && g.d.every(function (q) { return Array.isArray(q) && q.length === 2 && num(q[0]) && num(q[1]); }); })
        .map(function (g) { return g.no ? { n: g.n, d: g.d, no: 1 } : { n: g.n, d: g.d }; }));
    };
    return r;
  })();
  function importSettings(text) {       // returns {ok, skipped}, or null if the text is not our settings. Every value is checked: a pasted text must not break the app
    var obj;
    try { obj = JSON.parse(String(text || '').trim()); } catch (e) { return null; }
    if (!obj || obj.ybmaps !== 1 || !obj.data || typeof obj.data !== 'object' || Array.isArray(obj.data)) return null;
    var ok = 0, skipped = 0, clean = {};
    Object.keys(obj.data).forEach(function (k) {
      var rule = Object.prototype.hasOwnProperty.call(IMPORT_RULES, k) ? IMPORT_RULES[k] : null;
      var v = rule && typeof obj.data[k] === 'string' && obj.data[k].length <= 500000 ? rule(obj.data[k]) : null;
      if (v == null) skipped++; else clean[k] = v;
    });
    var done = [];
    try {
      Object.keys(clean).forEach(function (k) { done.push([k, localStorage.getItem(k)]); localStorage.setItem(k, clean[k]); ok++; });
    } catch (e) {                         // storage full: put back what was changed
      done.forEach(function (d) { try { if (d[1] == null) localStorage.removeItem(d[0]); else localStorage.setItem(d[0], d[1]); } catch (e2) {} });
      return { ok: 0, skipped: skipped + Object.keys(clean).length };
    }
    return { ok: ok, skipped: skipped };
  }

  var YB_WEB_VER = 'v132', YB_WEB_SEQ = 99;   // Android app (v21): web files version, shown in Settings and compared with the update on offer
  function otaWire() {   // Android app (v21)
    // v125 (29 Dec, "it doesn't allow me to"): only the words beside a switch could be tapped; now the switch too, in every row
    document.querySelectorAll('.settings .srow > .sw').forEach(function (sw) { sw.addEventListener('click', function () { var k = this.parentNode.querySelector('button'); if (k) k.click(); }); });
    var b = document.getElementById('otabtn'), m = document.getElementById('otamsg');
    if (!b || !m || !window.__ybOta) return;
    var offer = null;
    var why = function (e) { return String((e && e.message) || e || 'unknown').slice(0, 80); };
    b.addEventListener('click', function () {
      if (offer) {
        if (routePts) { m.textContent = 'Clear the route first: the app reloads when it updates.'; return; }
        b.disabled = true; m.textContent = 'Updating...';
        window.__ybOta.apply(offer).then(function () { m.textContent = 'Done, reloading...'; },
          function (e) { offer = null; b.disabled = false; b.textContent = '\u2B07 Check'; m.textContent = 'Update failed (' + why(e) + '). Nothing was changed. Tap to check again.'; });
        return;
      }
      b.disabled = true; m.textContent = 'Checking...';
      window.__ybOta.check().then(function (r) {
        b.disabled = false;
        if (r.minBinary > r.binary) { m.textContent = 'Update ' + r.ver + ' needs a new APK (it changes the phone part).'; return; }
        if (!(r.seq > YB_WEB_SEQ)) { m.textContent = 'Up to date (' + YB_WEB_VER + ').'; return; }
        offer = r.ver; b.textContent = '\u2B07 Install update ' + r.ver + ' (' + Math.max(1, Math.round(r.bytes / 1024)) + ' KB)';
        m.textContent = 'Update ' + r.ver + ' is ready. Running ' + YB_WEB_VER + '.';
      }, function (e) { b.disabled = false; m.textContent = 'Could not check (' + why(e) + '). Is there internet?'; });
    });
    var rs = document.getElementById('otareset');
    if (rs) rs.addEventListener('click', function () {
      if (routePts) { m.textContent = 'Clear the route first: the app reloads.'; return; }
      m.textContent = 'Going back to the built-in version...';
      window.__ybOta.reset().catch(function (e) { m.textContent = 'Reset failed (' + why(e) + ').'; });
    });
  }
  // v83: offline routing. A road file of Cape Town (OpenStreetMap, 7 MB download) and a small router run inside the phone.
  // Used only when TomTom and OSRM cannot be reached (no signal). It has no live traffic and no turn restrictions.
  var OFFR = { r: null, loading: null, asked: false };
  // v86: speed limit and street name from the saved offline road file when the OSM servers are down.
  // The file keeps one speed per road: a tagged maxspeed, or a default for the road type. A speed that differs from the
  // default is a real tagged limit; one equal to it is unknown (null). cls = legal default of the road type (only for types with a fixed one).
  var OFFLIM_HW = ['living_street', 'motorway', 'motorway_link', 'primary', 'primary_link', 'residential', 'road', 'secondary',
    'secondary_link', 'service', 'tertiary', 'tertiary_link', 'trunk', 'trunk_link', 'unclassified'];
  var OFFLIM_DEF = { motorway: 110, motorway_link: 70, trunk: 90, trunk_link: 60, primary: 70, primary_link: 50, secondary: 60, secondary_link: 45, tertiary: 50, tertiary_link: 40, unclassified: 40, residential: 40, living_street: 20, service: 20, road: 40 };
  var OFFLIM_CLS = { motorway: 120, motorway_link: 120, residential: 60, living_street: 60, service: 60 };
  function offEnsure() {          // load the saved road file once, in the background, if it was downloaded
    if (OFFR.r || OFFR.loading || OFFR.asked || !window.ybGl) return;
    OFFR.asked = true;
    window.ybGl.get('offr-ready').then(function (v) { if (v) offLoad().catch(function () {}); }, function () {});
  }
  function offLimit(lat, lon, moving) {
    var R = OFFR.r;
    if (!R) { offEnsure(); return undefined; }
    try {
      if (!R.covers(lat, lon)) return undefined;
      var s = R.snap(lat, lon);
      if (!s || s.d > 25) return undefined;
      if (moving) {
        var b = R.bearingAt(s.e, s.along);
        if (Math.min(angDiff(b, heading), angDiff(b + 180, heading)) > 50) return undefined;   // a crossing road, not ours
      }
      var hw = OFFLIM_HW[R.hw[s.e]], def = OFFLIM_DEF[hw], val = null;
      if (def && R.len[s.e] >= 60 && R.time[s.e] > 0) {
        var kmh = R.len[s.e] * 36 / R.time[s.e];
        if (Math.abs(kmh - def) > 6) val = Math.round(kmh / 5) * 5;
      }
      return { name: R.name(s.e), val: val, cls: OFFLIM_CLS[hw] || null };
    } catch (e) { return undefined; }
  }
  function offLoad() {
    if (OFFR.r) return Promise.resolve(OFFR.r);
    if (OFFR.loading) return OFFR.loading;
    if (!window.ybGl) return Promise.reject(new Error('no storage'));
    OFFR.loading = Promise.all([window.ybGl.get('offr-js'), window.ybGl.get('offr-graph')]).then(function (x) {
      if (!x[0] || !x[1]) throw new Error('offline routing not downloaded');
      return new Promise(function (res, rej) {
        if (window.YbRouter) return res();
        var s = document.createElement('script');
        s.src = URL.createObjectURL(new Blob([x[0]], { type: 'text/javascript' }));
        s.onload = function () { res(); };
        s.onerror = function () { rej(new Error('router script')); };
        document.head.appendChild(s);
      }).then(function () {
        return (x[1].arrayBuffer ? x[1].arrayBuffer() : Promise.resolve(x[1]));
      }).then(function (ab) { OFFR.r = window.YbRouter.load(ab); return OFFR.r; });
    }).catch(function (e) { OFFR.loading = null; throw e; });
    return OFFR.loading;
  }
  function offlineRoute(a, b, via, hdg) {
    return offLoad().then(function (R) {
      var pts = [a].concat(via || [], [b]), legs = [], coords = [], dist = 0, dur = 0, i;
      for (i = 0; i < pts.length; i++) if (!R.covers(pts[i].lat, pts[i].lng)) throw new Error('outside the offline map');
      for (i = 0; i < pts.length - 1; i++) {
        var o = R.route(pts[i].lat, pts[i].lng, pts[i + 1].lat, pts[i + 1].lng, i === 0 ? hdg : null);
        if (!o || o.error || !o.coords.length) throw new Error('no offline route');
        legs.push({ steps: o.steps });
        for (var k = 0; k < o.coords.length; k++) { if (i > 0 && k === 0) continue; coords.push([o.coords[k][1], o.coords[k][0]]); }
        dist += o.distance; dur += o.duration;
      }
      return { geometry: { coordinates: coords }, distance: dist, duration: dur, delay: 0, legs: legs, offline: true };
    });
  }
  // when the offline map is on and TomTom answered: write both answers to the log so they can be compared
  function offCompare(a, b, via, tt) {
    if (!OFFR.r || !tt) return;
    setTimeout(function () {
      try {
        offlineRoute(a, b, via).then(function (o) {
          if (typeof ybd === 'function') ybd('offline vs online: ' + (o.distance / 1000).toFixed(1) + ' km ' + Math.round(o.duration / 60) + ' min / ' +
            ((tt.distance || 0) / 1000).toFixed(1) + ' km ' + Math.round((tt.duration || 0) / 60) + ' min');
        }, function () {});
      } catch (e) {}
    }, 0);
  }
  function offDownload(say) {
    var G = window.ybGl;
    function get(url, onProg) {
      return fetch(url, { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        var total = Number(r.headers.get('content-length')) || 0;
        if (!onProg || !r.body || !r.body.getReader) return r.arrayBuffer();
        var rd = r.body.getReader(), parts = [], got = 0;
        return (function pump() {
          return rd.read().then(function (x) {
            if (x.done) { var out = new Uint8Array(got), o = 0; parts.forEach(function (c) { out.set(c, o); o += c.length; }); return out.buffer; }
            parts.push(x.value); got += x.value.length; onProg(got, total); return pump();
          });
        })();
      });
    }
    function unpack(gz) {
      var u8 = new Uint8Array(gz);
      if (u8[0] === 0x1f && u8[1] === 0x8b) {
        if (typeof DecompressionStream !== 'function') throw new Error('this phone cannot unpack the file');
        return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      }
      return Promise.resolve(gz);
    }
    var roads = function () {
    say('Downloading router…');
    return get(GL_BASE + 'router.js').then(function (js) {
      if (js.byteLength < 5000 || new TextDecoder().decode(new Uint8Array(js, 0, Math.min(js.byteLength, 400))).indexOf('YB offline router') < 0) throw new Error('router file incomplete');
      return G.put('offr-js', js);
    }).then(function () {
      return get(GL_BASE + 'ct.graph.gz', function (got, total) { say('Downloading Cape Town roads… ' + (total ? Math.round(got * 100 / total) + '%' : Math.round(got / 1048576) + ' MB')); });
    }).then(function (gz) {
      var u8 = new Uint8Array(gz);
      if (u8[0] === 0x1f && u8[1] === 0x8b) {
        if (typeof DecompressionStream !== 'function') throw new Error('this phone cannot unpack the file');
        say('Unpacking…');
        return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      }
      return gz;   // the server already unpacked it
    }).then(function (ab) {
      if (ab.byteLength < 15000000 || String.fromCharCode.apply(null, new Uint8Array(ab, 0, 4)) !== 'YBG1') throw new Error('road file incomplete');
      return G.put('offr-graph', new Blob([ab]));   // a Blob lives on disk, not in memory
    }).then(function () { return G.put('offr-ready', String(Date.now())); });
    };
    return G.get('offr-ready').then(function (have) { return have ? null : roads(); }).then(function () {
      say('Downloading places…');
      return get(GL_BASE + 'ct.search.gz');
    }).then(unpack).then(function (ab) {
      var head = new TextDecoder().decode(new Uint8Array(ab, 0, Math.min(ab.byteLength, 4)));
      if (ab.byteLength < 500000 || !/^[SO]\t/.test(head)) throw new Error('places file incomplete');
      return G.put('offs2', new Blob([ab]));
    });
  }

  // v84: offline place search. ~44,000 named streets, suburbs and places of Cape Town (OpenStreetMap), 0.5 MB download.
  // Used when there is no signal (or the online search fails). No house numbers; opening hours and phone numbers are not in it.
  var OFFS = { rows: null, loading: null };
  function offNorm(s) {
    s = String(s).toLowerCase();
    try { s = s.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) {}
    return s.replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function offsLoad() {
    if (OFFS.rows) return Promise.resolve(OFFS.rows);
    if (OFFS.loading) return OFFS.loading;
    if (!window.ybGl) return Promise.reject(new Error('no storage'));
    OFFS.loading = window.ybGl.get('offs2').then(function (b) {
      if (!b) throw new Error('offline search not downloaded');
      return b.text ? b.text() : Promise.resolve(String(b));
    }).then(function (txt) {
      var rows = [], lines = txt.split('\n'), i;
      for (i = 0; i < lines.length; i++) {
        var f = lines[i].split('\t');
        if (f.length < 5) continue;
        var n = offNorm(f[1]);
        if (!n) continue;
        rows.push({ name: f[1], cat: f[2], lat: parseFloat(f[3]), lon: parseFloat(f[4]), n: n, w: f[2] === 'street' ? n.split(' ') : n.split(' ').concat(f[2].toLowerCase().split(' ')) });
      }
      if (rows.length < 1000) throw new Error('search file incomplete');
      OFFS.rows = rows;
      return rows;
    }).catch(function (e) { OFFS.loading = null; throw e; });
    return OFFS.loading;
  }
  function offSearch(text) {
    return offsLoad().then(function (rows) {
      var q = offNorm(text), toks = q.split(' ').filter(function (t) { return t && !/^\d+$/.test(t); });   // house numbers are not in the file
      if (!toks.length) return [];
      var qq = toks.join(' '), c = lastLatLng || map.getCenter(), out = [], i, j, k;
      for (i = 0; i < rows.length; i++) {
        var r = rows[i], ok = true;
        for (j = 0; j < toks.length && ok; j++) {
          var hit = false;
          for (k = 0; k < r.w.length; k++) if (r.w[k].indexOf(toks[j]) === 0) { hit = true; break; }
          if (!hit && toks[j].length >= 4 && r.n.indexOf(toks[j]) >= 0) hit = true;
          ok = hit;
        }
        if (ok) out.push({ r: r, d: distM(c.lat, c.lng, r.lat, r.lon), p: r.n.indexOf(qq) === 0 ? 0 : 1 });
      }
      out.sort(function (x, y) { return x.p - y.p || x.d - y.d; });
      var seen = {}, uniq = [];   // one row per name and kind (streets are stored in pieces): the nearest
      for (i = 0; i < out.length && uniq.length < 8; i++) {
        var kk = out[i].r.n + '|' + out[i].r.cat + (out[i].r.cat === 'street' ? '' : '|' + out[i].r.lat.toFixed(4) + out[i].r.lon.toFixed(4));
        if (!seen[kk]) { seen[kk] = 1; uniq.push(out[i]); }
      }
      return uniq.map(function (o) {
        return { display_name: o.r.name + ', ' + o.r.cat, lat: o.r.lat, lon: o.r.lon, _dist: curFix() ? o.d : null, _offline: true };
      });
    });
  }
  // shows the offline answer; orElse runs when nothing is downloaded or nothing matches
  function offlineSearchShow(text, onPick, orElse) {
    var alive = newSearch();
    return offSearch(text).then(function (list) {
      if (!alive()) return;
      if (!list.length) { if (orElse) orElse(); else resultsEl.innerHTML = '<div class="msg">No places found offline</div>'; return; }
      showResults(list, onPick);
      if (!resultsEl.querySelector('.res')) return;   // auto-picked: no list on screen
      var n = document.createElement('div');
      n.className = 'msg';
      n.textContent = 'Offline search: streets and places saved on this phone (no signal)';
      resultsEl.insertBefore(n, resultsEl.firstChild);
    }, function () { if (alive() && orElse) orElse(); });
  }

  // v85: category search. "atm", "petrol", "pharmacy" ... list the nearest places of that TYPE (TomTom category search),
  // nearest first, with distance and open or closed, like Organic Maps. Anything else, or no result, searches as before.
  var CATWORDS = { atm: 7397, atms: 7397, 'cash machine': 7397, petrol: 7311, 'petrol station': 7311, fuel: 7311, pharmacy: 7326, chemist: 7326, hospital: 7321, restaurant: 7315, restaurants: 7315 };
  function catOf(text) { var k = String(text).trim().toLowerCase(); return CATWORDS.hasOwnProperty(k) ? CATWORDS[k] : 0; }
  // v91/v93: "atm" lists what V2 (Organic Maps) lists: stand-alone ATMs AND petrol stations that have an ATM. TomTom's ATM category only knows
  // stand-alone machines, so the nearest ATM looked 3+ km away. v93: the list comes from V2's own source, the OpenStreetMap Cape Town extract,
  // built into gl/ct.atm.json (ATMs, and petrol stations with atm=yes or an ATM within 60 m; tools/mka.py). It is fetched once, kept on the phone
  // (localStorage yb-maps-atmlist, 30 days) and works with no signal after that. TomTom ATMs (7397, 10 km) are added when a key is set.
  function isAtmWord(text) { var k = String(text).trim().toLowerCase(); return k === 'atm' || k === 'atms' || k === 'cash machine' || k === 'cash machines'; }
  var ATM_KEY = 'yb-maps-atmlist', atmMem = null;
  function atmRows() {
    if (atmMem) return Promise.resolve(atmMem);
    try { var c = JSON.parse(localStorage.getItem(ATM_KEY) || 'null'); if (c && c.rows && c.rows.length > 100 && Date.now() - c.t < 30 * 86400000) { atmMem = c.rows; return Promise.resolve(atmMem); } } catch (e) { }
    return fetchJson(GL_BASE + 'ct.atm.json', 10000).then(function (d) {
      if (!d || !d.rows || d.rows.length < 100) throw new Error('atm list incomplete');
      atmMem = d.rows;
      try { localStorage.setItem(ATM_KEY, JSON.stringify({ t: Date.now(), rows: d.rows })); } catch (e) { }
      return atmMem;
    });
  }
  function atmSearch(text, onPick) {
    var alive = newSearch(), c = lastLatLng, key = getKey(), all = [];
    function add(name, addr, lat, lon, fuel, poi) {
      for (var i = 0; i < all.length; i++) if (distM(all[i].lat, all[i].lon, lat, lon) < 60) return;   // same place from two sources: keep the first
      name = String(name).replace(/,/g, ' /');   // showResults splits on commas
      all.push({ display_name: name + (fuel ? ' (petrol station ATM)' : ' (ATM)') + (addr ? ', ' + addr : ''), lat: lat, lon: lon, _poi: poi || null, _dist: distM(c.lat, c.lng, lat, lon) });
    }
    var mine = atmRows().then(function (rows) {
      rows.forEach(function (r) { if (distM(c.lat, c.lng, r[1], r[2]) <= 15000) add(r[0], '', r[1], r[2], r[3] === 'f', null); });
    }).catch(function () { dlog('atm list not available'); });
    var tt = !key ? Promise.resolve() : fetchJson('https://api.tomtom.com/search/2/poiSearch/atm.json?key=' + encodeURIComponent(key) +
              '&categorySet=7397&lat=' + c.lat + '&lon=' + c.lng + '&radius=10000&limit=20&language=en-GB&openingHours=nextSevenDays', 8000).then(function (d) {
      (d.results || []).forEach(function (r) {
        add((r.poi && r.poi.name) || 'Cash machine', (r.address && r.address.freeformAddress) || '', r.position.lat, r.position.lon, false, r.poi);
      });
    }).catch(function () { });
    Promise.all([mine, tt]).then(function () {
      if (!alive()) return;
      if (!all.length) { if (key && catOf(text)) return catSearch(text, onPick, key); resultsEl.innerHTML = '<div class="msg">No ATMs found</div>'; return; }
      all.sort(function (a, b) { return a._dist - b._dist; });
      showResults(all.slice(0, 12), onPick);
    });
  }
  function catSearch(text, onPick, key) {
    var alive = newSearch();
    var url = 'https://api.tomtom.com/search/2/poiSearch/' + encodeURIComponent(text.trim()) + '.json?key=' + encodeURIComponent(key) +
              '&categorySet=' + catOf(text) + '&lat=' + lastLatLng.lat + '&lon=' + lastLatLng.lng +
              '&radius=10000&limit=20&language=en-GB&openingHours=nextSevenDays';
    fetchJson(url, 8000).then(function (d) {
      if (!alive()) return;
      var out = (d.results || []).map(function (r) {
        var addr = (r.address && r.address.freeformAddress) || '';
        var name = r.poi && r.poi.name;
        return { display_name: name ? name + ', ' + addr : addr, lat: r.position.lat, lon: r.position.lon, _poi: r.poi || null,
                 _dist: distM(lastLatLng.lat, lastLatLng.lng, r.position.lat, r.position.lon) };
      });
      if (!out.length) { tomtom(text, onPick, key); return; }
      out.sort(function (a, b) { return a._dist - b._dist; });
      showResults(out.slice(0, 12), onPick);
    }).catch(function () { if (alive()) tomtom(text, onPick, key); });
  }

  // v82: 3D map download. Files come from the app's web site and are kept in the phone (IndexedDB), so the map then works offline.
  var GL_BASE = 'https://yasinbadaron90-collab.github.io/yb-maps/gl/';
  function glDownload(say) {
    var names = ['maplibre-gl.js', 'maplibre-gl.css', 'pmtiles.js', 'gl-shim.js', 'style.json'];
    var stacks = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'], ranges = ['0-255', '256-511', '8192-8447'];
    var glyphs = {}, G = window.ybGl;
    function get(url, onProg) {
      return fetch(url, { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        var total = Number(r.headers.get('content-length')) || 0;
        if (!onProg || !r.body || !r.body.getReader) return r.arrayBuffer();
        var rd = r.body.getReader(), parts = [], got = 0;
        return (function pump() {
          return rd.read().then(function (x) {
            if (x.done) { var out = new Uint8Array(got), o = 0; parts.forEach(function (c) { out.set(c, o); o += c.length; }); return out.buffer; }
            parts.push(x.value); got += x.value.length; onProg(got, total); return pump();
          });
        })();
      });
    }
    var chain = Promise.resolve();
    names.forEach(function (n) { chain = chain.then(function () { say('Downloading ' + n + '…'); return get(GL_BASE + n).then(function (b) { return G.put(n, b); }); }); });
    stacks.forEach(function (st) { ranges.forEach(function (rg) {
      chain = chain.then(function () { return get(GL_BASE + 'fonts/' + encodeURIComponent(st) + '/' + rg + '.pbf').then(function (b) { glyphs[st + '/' + rg + '.pbf'] = b; }); });
    }); });
    chain = chain.then(function () { return G.put('glyphs', glyphs); });
    chain = chain.then(function () {
      return get(GL_BASE + 'ct.pmtiles', function (got, total) { say('Downloading Cape Town map… ' + (total ? Math.round(got * 100 / total) + '%' : Math.round(got / 1048576) + ' MB')); })
        .then(function (b) {
          if (b.byteLength < 20000000 || String.fromCharCode.apply(null, new Uint8Array(b, 0, 7)) !== 'PMTiles') throw new Error('map file incomplete');
          return G.put('ct.pmtiles', new Blob([b]));   // a Blob lives on disk, not in memory
        });
    });
    return chain.then(function () { return G.put('ready', String(Date.now())); });
  }

  // v87: Settings > Saved places (go, rename, remove, save where I am) and Drive log (share, copy, clear). v88: the places moved into a Bookmarks window
  function wireFavs(closeWin) {
    var list = document.getElementById('favlist'), msg = document.getElementById('favmsg');
    function say(t) { if (msg) msg.textContent = t || ''; }
    function render() {
      list.innerHTML = '';
      var l = getPlaces();
      if (!l.length) { var e = document.createElement('p'); e.className = 'state'; e.style.cssText = 'font-size:13px;font-weight:400'; e.textContent = 'No saved places yet. Search a place and tap the star, or use the button below.'; list.appendChild(e); doorRows(); return; }
      l.forEach(function (p, i) {
        var row = document.createElement('div'); row.className = 'srow'; if (i) row.style.marginTop = '8px';
        var go1 = document.createElement('button'); go1.type = 'button'; go1.className = 'btn2'; go1.textContent = '⭐ ' + p.name;
        go1.addEventListener('click', function () {
          closeWin(); resultsEl.classList.remove('full', 'drag'); resultsEl.style.transform = ''; resultsEl.innerHTML = '';
          toPt = L.latLng(p.lat, p.lon); toEl.value = p.name; go();
        });
        var ren = document.createElement('button'); ren.type = 'button'; ren.textContent = '✎'; ren.setAttribute('aria-label', 'Rename ' + p.name);
        ren.addEventListener('click', function () {
          row.innerHTML = '';
          var inp = document.createElement('input'); inp.type = 'text'; inp.value = p.name; inp.autocomplete = 'off';
          var ok = document.createElement('button'); ok.type = 'button'; ok.textContent = 'Save';
          ok.addEventListener('click', function () {
            var n = inp.value.trim(); if (!n) { inp.focus(); return; }
            if (n.toLowerCase() !== p.name.toLowerCase() && getPlaces().some(function (q) { return q.name.toLowerCase() === n.toLowerCase(); })) { say('A place called \u201C' + n + '\u201D already exists.'); return; }
            var cur = getPlaces().filter(function (q) { return q.name.toLowerCase() !== n.toLowerCase() || q.name === p.name; });
            cur.forEach(function (q) { if (q.name === p.name && q.lat === p.lat && q.lon === p.lon) q.name = n; });
            setPlaces(cur); say('Renamed to “' + n + '”.'); render();
          });
          var cn = document.createElement('button'); cn.type = 'button'; cn.textContent = '\u2715'; cn.setAttribute('aria-label', 'Cancel'); cn.addEventListener('click', render);
          row.appendChild(inp); row.appendChild(ok); row.appendChild(cn); inp.focus();
        });
        var del = document.createElement('button'); del.type = 'button'; del.textContent = '✕'; del.setAttribute('aria-label', 'Remove ' + p.name);
        var armed = null;
        del.addEventListener('click', function () {
          if (!armed) { del.textContent = 'Sure?'; armed = setTimeout(function () { armed = null; del.textContent = '✕'; }, 4000); return; }
          clearTimeout(armed);
          setPlaces(getPlaces().filter(function (q) { return !(q.name === p.name && q.lat === p.lat && q.lon === p.lon); }));
          say('Removed “' + p.name + '”.'); render();
        });
        row.appendChild(go1); row.appendChild(ren); row.appendChild(del); list.appendChild(row);
      });
      doorRows();
    }
    function doorRows() {   // v128: places with more than one entrance, each can be forgotten
      getDoors().filter(function (g) { return g.d.length > 1; }).forEach(function (g) {
        var row = document.createElement('div'), tx = document.createElement('p'), del = document.createElement('button'), armed = null, id = JSON.stringify(g.d);
        row.className = 'srow door-row'; row.style.marginTop = '8px';
        tx.className = 'state'; tx.style.cssText = 'flex:1;align-self:center;margin:0;min-width:0;overflow-wrap:anywhere'; tx.textContent = '🚪 ' + g.n + ': ' + g.d.length + ' entrances';
        del.type = 'button'; del.textContent = '✕'; del.setAttribute('aria-label', 'Forget the entrances of ' + g.n);
        del.addEventListener('click', function () {
          if (!armed) { del.textContent = 'Sure?'; armed = setTimeout(function () { armed = null; del.textContent = '✕'; }, 4000); return; }
          clearTimeout(armed);
          setDoors(getDoors().filter(function (x) { return JSON.stringify(x.d) !== id; }));
          say('“' + g.n + '” has one entrance again.'); render();
        });
        row.appendChild(tx); row.appendChild(del); list.appendChild(row);
      });
    }
    render();
    var add = document.getElementById('favadd'), nw = document.getElementById('favnew'), nm = document.getElementById('favname');
    add.addEventListener('click', function () {
      if (!curFix()) { say('No GPS fix yet. Wait for the GPS, then try again.'); return; }
      say(''); nw.classList.remove('hidden'); nm.focus();
    });
    document.getElementById('favsave').addEventListener('click', function () {
      var n = nm.value.trim(); if (!n) { nm.focus(); return; }
      var at = curFix(); if (!at) { say('No GPS fix yet. Wait for the GPS, then try again.'); return; }
      savePlace(n, at.lat, at.lng); nm.value = ''; nw.classList.add('hidden'); say('Saved “' + n + '” here.'); render();
    });
  }
  // v88: Bookmarks is its own window (full screen) opened from Settings; the saved places live in there
  function openBookmarks() {
    if (document.getElementById('favwin')) return;
    var w = document.createElement('div'); w.id = 'favwin'; w.className = 'favwin';
    w.innerHTML = '<div class="favhead"><button id="favback" type="button" aria-label="Back to Settings"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><span>Bookmarks</span></div>' +
      '<div class="settings"><div class="grp"><div id="favlist"></div></div>' +
      '<div class="grp" style="margin-top:12px"><div class="srow"><button id="favadd" type="button" class="btn2">\u2B50 Save where I am now</button></div>' +
      '<div id="favnew" class="hidden"><div class="srow"><input id="favname" type="text" placeholder="Name, e.g. Home" autocomplete="off"><button id="favsave" type="button">Save</button></div></div></div>' +
      '<p id="favmsg" class="state" style="margin-top:8px;font-size:13px;font-weight:400"></p></div>';
    (document.getElementById('bar') || document.body).appendChild(w);   // inside #bar so the Settings button styles (.bar .settings ...) apply
    function close() {
      if (w.parentNode) w.parentNode.removeChild(w);
      var b = document.getElementById('bookmarks'); if (b) b.textContent = '\u2B50 Bookmarks (' + getPlaces().length + ') \u25B8';
    }
    document.getElementById('favback').addEventListener('click', close);
    wireFavs(close);
  }
  function wireLog() {
    // drive log (Android app only)
    if (!document.getElementById('logshare')) return;
    var lm = document.getElementById('logmsg'), box = document.getElementById('logbox'), older = document.getElementById('logolder');
    function lsay(t) { lm.textContent = t; }
    // v101: one long paste was cut off by the chat (it lost the newest drive), so Copy hands over one part at a time, newest first
    var parts = ybLogParts(), at = 0;
    function about(i) { var pt = parts[i]; return 'part ' + (i + 1) + ' of ' + parts.length + ': ' + ybLogWhen(pt[0]) + ' to ' + ybLogWhen(pt[pt.length - 1]) + ', ' + pt.length + ' lines'; }
    function idle() { lsay(parts.length ? 'Newest line: ' + ybLogWhen(parts[0][parts[0].length - 1]) + '.' : 'Nothing logged yet.'); }
    idle();
    function copyText(t, ok, after) {
      function manual() { box.value = t; box.classList.remove('hidden'); box.focus(); box.select(); lsay('Could not copy by itself. Long-press the text above, Select all, Copy.'); }
      function done() { box.classList.add('hidden'); lsay(ok); if (after) after(); }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, manual);
      else {
        try { box.value = t; box.classList.remove('hidden'); box.select(); if (document.execCommand('copy')) { done(); return; } } catch (e) {}
        manual();
      }
    }
    function copyPart(i) {
      if (!parts.length) { idle(); return; }
      at = i;
      older.classList.toggle('hidden', i + 1 >= parts.length);
      copyText(ybLogPartText(parts, i), 'Copied ' + about(i) + '. Your paste must end with END OF PART ' + (i + 1) + '.');
    }
    document.getElementById('mailtoggle').addEventListener('click', function () { document.getElementById('mailpanel').classList.toggle('hidden'); });
    document.getElementById('mailsave').addEventListener('click', function () {   // v120: the code is checked with a small test mail before it is kept
      var c = document.getElementById('mailin').value.trim(), msg = document.getElementById('mailmsg'), btn = this;
      if (c.length < 12) { msg.textContent = 'Too short: use 12 characters or more.'; return; }
      btn.disabled = true; msg.textContent = 'Checking\u2026';
      mailPost({ code: c, test: 1 }).then(function (r) {
        btn.disabled = false;
        if (!r.ok) { msg.textContent = r.mine && r.st === 401 ? 'Wrong code. It must be the same as in Cloudflare.' : 'The mail service is not ready (' + r.st + '). Nothing was changed.'; return; }
        var s = mailSt(); delete s.bad;
        if (!s.end) s.end = ybLogSent().end || '';       // what he already copied by hand is not sent again
        try { localStorage.setItem(MAIL_CODE_KEY, c); } catch (e) { msg.textContent = 'Could not save on this phone.'; return; }
        mailStSave(s); document.getElementById('mailin').value = ''; document.getElementById('mailpanel').classList.add('hidden');
        document.querySelector('#mailtoggle + .sw').classList.add('on');
        msg.textContent = 'On. A test mail is on its way to your Gmail.';
        setTimeout(mailSoon, 2000);
      }, function () { btn.disabled = false; msg.textContent = 'No answer. Check your signal and tap Save again.'; });
    });
    var moff = document.getElementById('mailoff');
    if (moff) moff.addEventListener('click', function () {
      try { localStorage.removeItem(MAIL_CODE_KEY); localStorage.removeItem(MAIL_Q_KEY); } catch (e) {}
      mailDropped('');
      var s = mailSt(); delete s.bad; mailStSave(s);
      document.querySelector('#mailtoggle + .sw').classList.remove('on'); moff.parentNode.remove(); document.getElementById('mailmsg').textContent = mailText();
    });
    document.getElementById('logone').addEventListener('click', function () {   // v119
      var o = ybLogOne();
      if (!o) { idle(); return; }
      older.classList.add('hidden');
      copyText(o.text, (o.old ? 'Nothing new, so the last drives were copied again: ' : o.cut ? 'Too long for one paste. Copied the newest: ' : 'Copied everything new: ') + o.when + '. ' + (o.cut ? 'Anything older is in the full log below.' : 'Paste it once in the chat.'), function () { ybLogMarkSent(o); });
    });
    document.getElementById('logcopy').addEventListener('click', function () { parts = ybLogParts(); copyPart(0); });
    older.addEventListener('click', function () { copyPart(Math.min(at + 1, parts.length - 1)); });
    document.getElementById('logshare').addEventListener('click', function () {
      var t = ybLogText();
      parts = ybLogParts();
      function fail(err) { if (err && err.name === 'AbortError') { lsay('Share closed.'); return; } copyPart(0); }
      if (!navigator.share) { copyPart(0); return; }
      try {
        var f = new File([t], 'yb-maps-log.txt', { type: 'text/plain' }), d = { title: 'YB Maps log', files: [f] };
        if (navigator.canShare && navigator.canShare(d)) navigator.share(d).then(function () { lsay('Shared the whole log as a file.'); }, fail);
        else copyPart(0);
      } catch (e) { copyPart(0); }
    });
    document.getElementById('logclear').addEventListener('click', function () { ybLog = []; ybLogSave(); try { localStorage.removeItem(MAIL_Q_KEY); } catch (e) {} box.value = ''; box.classList.add('hidden'); older.classList.add('hidden'); parts = []; at = 0; lsay('Log cleared.'); });
  }
  function showSettings() {
    // tap the cog again to hide the panel
    if (resultsEl.querySelector('.settings')) { resultsEl.classList.remove('full', 'drag'); resultsEl.style.transform = ''; resultsEl.innerHTML = ''; return; }
    resultsEl.classList.remove('full', 'drag'); resultsEl.style.transform = '';
    resultsEl.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'settings';
    var has = !!getKey();
    box.innerHTML =
      '<div class="sethead"><div class="setgrab" aria-hidden="true"></div><span>Settings</span><button id="set-close" type="button" aria-label="Close settings"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
      (window.__ybOta ? '<div class="sec">Update</div><div class="otacard"><div class="otarow"><span id="otamsg" class="otasub">Web files ' + YB_WEB_VER + '</span>' +
        '<button id="otabtn" type="button" class="otabtn">\u2B07 Check</button></div>' +
        '<button id="otareset" type="button" class="otalink">Back to the built-in version</button></div>' : '') +
      '<div class="sec">Navigation</div><div class="grp">' +
      '<div class="srow"><button id="keytoggle" type="button" class="btn2">🔑 Business search key ▸</button><span class="sw' + (has ? ' on' : '') + '" role="img" aria-label="Business search ' + (has ? 'on' : 'off') + '"></span></div>' +
      (!has && bakKey() ? '<div class="srow" style="margin-top:8px"><button id="keyrestore" type="button">\u21A9 Put my saved key back</button></div>' : '') +
      '<div id="keypanel" class="hidden">' +
        '<p>Finds shops and businesses like Google Maps. Get a free key at developer.tomtom.com, then paste it here. It stays on this phone.</p>' +
        '<div class="srow"><input id="keyin" type="password" placeholder="Paste key" autocomplete="off">' +
        '<button id="keysave" type="button">Save</button></div>' +
        (has ? '<div class="srow" style="margin-top:8px"><button id="keyoff" type="button" class="btn2">Turn off and remove key</button></div>' : '') +
      '</div>' +
      '<div class="srow" style="margin-top:8px"><button id="styletoggle" type="button" class="btn2">🗺 Map style key (' + (cartoKey() ? 'Voyager ON' : 'OFF') + ') ▸</button></div>' +
      '<div id="stylepanel" class="hidden">' +
        '<p>Gives the cleaner CARTO Voyager map. Free key, no account: carto.com/basemaps/apikey. Paste it here. It stays on this phone.</p>' +
        '<div class="srow"><input id="stylein" type="password" placeholder="Paste CARTO key" autocomplete="off">' +
        '<button id="stylesave" type="button">Save</button></div>' +
        (cartoKey() ? '<div class="srow" style="margin-top:8px"><button id="styleoff" type="button" class="btn2">Back to standard map</button></div>' : '') +
      '</div>' +
      '<div class="srow" style="margin-top:8px"><button id="waystoggle" type="button" class="btn2">\uD83D\uDEE3 Use my usual roads</button><span class="sw' + (waysOn() ? ' on' : '') + '" role="img" aria-label="Usual roads ' + (waysOn() ? 'on' : 'off') + '"></span></div>' +
      '<div class="srow" style="margin-top:8px"><button id="waysforget" type="button" class="btn2">Forget my roads (' + waysList().length + ' drives kept on this phone)</button></div>' +
      '</div><div class="sec">Map data</div><div class="grp"><div class="srow" style="margin-top:8px"><button id="limpanel" type="button" class="btn2">🚩 Road speed limits (' + lsGet(FLAGS_KEY, []).length + ' flagged)</button></div>' +
      '</div><div class="sec">Places</div><div class="grp"><div class="srow" style="margin-top:8px"><button id="bookmarks" type="button" class="btn2">\u2B50 Bookmarks (' + getPlaces().length + ') \u25B8</button></div>' +
      '</div>' + (window.__ybOta ? '<div class="sec">Drive log</div><div class="grp">' +
      '<div class="srow"><button id="mailtoggle" type="button" class="btn2">\uD83D\uDCE7 Email my drives by itself \u25B8</button><span class="sw' + (mailCode() ? ' on' : '') + '" role="img" aria-label="Email my drives ' + (mailCode() ? 'on' : 'off') + '"></span></div>' +
      '<div id="mailpanel" class="hidden">' +
        '<p>After a drive the log goes to your own Gmail. It has street and place names, never GPS points. Type your private code once. It stays on this phone.</p>' +
        '<div class="srow"><input id="mailin" type="password" placeholder="Private code (12 or more)" autocomplete="off">' +
        '<button id="mailsave" type="button">Save</button></div>' +
        (mailCode() ? '<div class="srow" style="margin-top:8px"><button id="mailoff" type="button" class="btn2">Turn off</button></div>' : '') +
      '</div>' +
      '<p id="mailmsg" class="state" style="margin:6px 0;font-size:13px;font-weight:400">' + esc(mailText()) + '</p>' +
      '<div class="srow"><button id="logone" type="button">\uD83D\uDCCB Copy my drives (one paste)</button></div>' +
      '<div class="srow"><button id="logshare" type="button" class="btn2">\uD83D\uDCE4 Share full log</button></div>' +
      '<div class="srow"><button id="logcopy" type="button" class="btn2">Full log, part by part</button><button id="logclear" type="button" class="btn2">Clear</button></div>' +
      '<div class="srow"><button id="logolder" type="button" class="btn2 hidden">Copy the part before that</button></div>' +
      '<textarea id="logbox" class="hidden" rows="6" readonly></textarea>' +
      '<p id="logmsg" class="state" style="margin-top:6px;font-size:13px;font-weight:400"></p></div>' : '') +
      '<div class="sec">App</div><div class="grp"><div class="srow" style="margin-top:8px"><button id="movetoggle" type="button" class="btn2">📦 Move settings to another app ▸</button></div>' +
      '<div id="movepanel" class="hidden">' +
        '<p>In the old app tap Copy settings. In the new app paste into the box and tap Import. Your keys, saved places and speed-limit fixes come across. It contains your keys: paste it only into the new app.</p>' +
        '<div class="srow"><button id="movecopy" type="button">Copy settings</button></div>' +
        '<div class="srow"><button id="moveplaces" type="button">Copy saved places only (no keys)</button></div>' +
        '<textarea id="movebox" rows="3" placeholder="Paste settings here" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>' +
        '<div class="srow"><button id="moveimport" type="button">Import</button></div>' +
        '<p id="movemsg" class="state" style="margin-top:8px;font-size:13px"></p>' +
      '</div>' +
      '<div class="srow" style="margin-top:8px"><button id="gl3d" type="button" class="btn2">' + (GL ? '🧭 3D map is ON. Back to classic map' : '🧭 Turn on 3D map (downloads 30 MB once)') + '</button></div>' +
      '<p id="gl3dmsg" class="state" style="margin-top:6px;font-size:13px;font-weight:400">' + (window.YB_GL_FAIL ? '3D map could not start (' + esc(String(window.YB_GL_FAIL)) + '), using classic map.' : 'Tilted dark map that works without signal. Cape Town area only.') + '</p>' +
      '<div class="srow" style="margin-top:8px"><button id="offr" type="button" class="btn2">🚗 Offline routing and search ▸</button></div>' +
      '<p id="offrmsg" class="state" style="margin-top:6px;font-size:13px;font-weight:400">Routes and place search without signal in the Cape Town area, no live traffic. No house numbers. Map data © OpenStreetMap contributors.</p>' +
      '<div class="srow" style="margin-top:8px"><button id="refresh" type="button" class="btn2">🔄 Refresh app (get latest version)</button></div>' +
      '</div><details class="adv"><summary>Advanced: quicker route check, version info</summary>' +
      '<p class="state" style="margin-top:8px;font-size:13px;font-weight:400">' + trafficCheckText() + '</p>' +
      '<p class="state" style="margin-top:8px;font-size:13px;font-weight:400">App version 79' + (window.__ybOta ? ' / web files ' + YB_WEB_VER : '') + '</p></details>';
    resultsEl.appendChild(box);
    otaWire();
    wireLog();
    document.getElementById('bookmarks').addEventListener('click', openBookmarks);
    // v25: Settings is a bottom sheet: drag the handle/title down to close, up to fill the screen; also pull down from the top of the list, or swipe up from the very bottom edge
    (function () {
      var sh = box.querySelector('.sethead'), sheet = resultsEl, y0 = null, dy = 0, t0 = 0, mode = '';
      function close() { sheet.classList.remove('drag', 'full'); sheet.style.transform = ''; resultsEl.innerHTML = ''; }
      document.getElementById('set-close').addEventListener('click', close);
      function start(e, m) { y0 = e.touches[0].clientY; dy = 0; t0 = Date.now(); mode = m; }
      function move(e) {
        if (y0 === null) return;
        dy = e.touches[0].clientY - y0;
        if (mode === 'body' && sheet.scrollTop > 0) { y0 = e.touches[0].clientY; dy = 0; return; }
        if (mode === 'body' && dy <= 0) return;
        sheet.classList.add('drag');
        if (dy > 0) sheet.style.transform = 'translateY(' + dy + 'px)';
        else if (!sheet.classList.contains('full')) sheet.style.transform = 'translateY(' + Math.max(dy, -60) + 'px)';
        if (e.cancelable) e.preventDefault();
      }
      function end() {
        if (y0 === null) return;
        var v = dy / Math.max(Date.now() - t0, 1);
        sheet.classList.remove('drag'); sheet.style.transform = '';
        if (dy > 110 || (dy > 40 && v > 0.5)) { if (sheet.classList.contains('full') && dy < 260) sheet.classList.remove('full'); else close(); }
        else if (dy < -40 && mode === 'head') sheet.classList.add('full');
        y0 = null; dy = 0;
      }
      sh.addEventListener('touchstart', function (e) { start(e, 'head'); }, { passive: true });
      sh.addEventListener('touchmove', move, { passive: false });
      sh.addEventListener('touchend', end);
      sh.addEventListener('touchcancel', function () { sheet.classList.remove('drag'); sheet.style.transform = ''; y0 = null; });
      box.addEventListener('touchstart', function (e) { if (!sh.contains(e.target)) start(e, 'body'); }, { passive: true });
      box.addEventListener('touchmove', function (e) { if (mode === 'body') move(e); }, { passive: false });
      box.addEventListener('touchend', function () { if (mode === 'body') end(); });
      box.addEventListener('touchcancel', function () { sheet.classList.remove('drag'); sheet.style.transform = ''; y0 = null; });
      // swipe up from the bottom edge of the screen closes it (3-button phones)
      function edge(e) {
        if (!sheet.querySelector('.settings')) { document.removeEventListener('touchstart', edge, true); document.removeEventListener('touchend', edgeEnd, true); return; }
        var t = e.touches[0]; ey = (t.clientY > window.innerHeight - 28) ? t.clientY : null;
      }
      var ey = null;
      function edgeEnd(e) { if (ey !== null && ey - e.changedTouches[0].clientY > 80) close(); ey = null; }
      function edgeCancel() { ey = null; }
      if (window.__ybEdge) { document.removeEventListener('touchstart', window.__ybEdge[0], true); document.removeEventListener('touchend', window.__ybEdge[1], true); document.removeEventListener('touchcancel', window.__ybEdge[2], true); }
      window.__ybEdge = [edge, edgeEnd, edgeCancel];
      document.addEventListener('touchcancel', edgeCancel, true);
      document.addEventListener('touchstart', edge, true);
      document.addEventListener('touchend', edgeEnd, true);
    })();
    document.getElementById('limpanel').addEventListener('click', showLimitPanel);
    document.getElementById('gl3d').addEventListener('click', function () {
      var btn = this, gm = document.getElementById('gl3dmsg');
      if (GL) { try { localStorage.setItem('yb-maps-gl', '0'); } catch (e) {} location.reload(); return; }
      if (!window.ybGl) { gm.textContent = 'Not supported on this phone.'; return; }
      btn.disabled = true;
      window.ybGl.get('ready').then(function (r) {
        if (r) return true;
        return glDownload(function (t) { gm.textContent = t; });
      }).then(function () {
        try { localStorage.setItem('yb-maps-gl', '1'); } catch (e) {}
        location.reload();
      }, function (e) { btn.disabled = false; gm.textContent = 'Download failed (' + esc(String(e && e.message || e)) + '). Check signal and try again.'; });
    });
    (function () {
      var ob = document.getElementById('offr'), om = document.getElementById('offrmsg');
      var label = function (on) { ob.textContent = on ? '🚗 Offline routing is ON. Remove it' : '🚗 Turn on offline routing (downloads 8 MB once)'; };
      if (!window.ybGl) { om.textContent = 'Not supported on this phone.'; ob.disabled = true; return; }
      Promise.all([window.ybGl.get('offr-ready'), window.ybGl.get('offs2')]).then(function (r) { label(!!(r[0] && r[1])); }, function () { label(false); });
      ob.addEventListener('click', function () {
        ob.disabled = true;
        Promise.all([window.ybGl.get('offr-ready'), window.ybGl.get('offs2')]).then(function (r) {
          if (r[0] && r[1]) {
            OFFR.r = null; OFFR.loading = null; OFFR.asked = false; OFFS.rows = null; OFFS.loading = null;
            return Promise.all([window.ybGl.del('offr-ready'), window.ybGl.del('offr-graph'), window.ybGl.del('offr-js'), window.ybGl.del('offs2')]).then(function () { om.textContent = 'Offline routing and search removed.'; label(false); });
          }
          return offDownload(function (t) { om.textContent = t; }).then(function () { om.textContent = 'Done. Routes and place search now work without signal in the Cape Town area.'; label(true); });
        }).then(function () { ob.disabled = false; }, function (e) { ob.disabled = false; om.textContent = 'Failed (' + esc(String(e && e.message || e)) + '). Check signal and try again.'; });
      });
    })();
    document.getElementById('waystoggle').addEventListener('click', function () {   // v118
      var on = !waysOn(); try { localStorage.setItem(WAYS_OFF_KEY, on ? '0' : '1'); } catch (e) {}
      if (waysOn() !== on) { flash('Could not save that: the phone storage is full', true, 5000); return; }   // v125
      if (!on) wayRec = null;
      var sw = this.parentNode.querySelector('.sw');
      sw.classList.toggle('on', on); sw.setAttribute('aria-label', 'Usual roads ' + (on ? 'on' : 'off'));
      flash(on ? 'Your usual roads are used' : 'Usual roads off: TomTom\u2019s route only', false, 3000);
    });
    document.getElementById('waysforget').addEventListener('click', function () {
      if (!confirm('Forget the roads learned so far?')) return;
      try { localStorage.setItem(WAYS_KEY, '[]'); } catch (e) {}      // an empty list, not removed: the phone\u2019s copy would bring it back
      wayRec = null;
      this.textContent = 'Forget my roads (0 drives kept on this phone)';
    });
    document.getElementById('movetoggle').addEventListener('click', function () {
      var open = document.getElementById('movepanel').classList.toggle('hidden') === false;
      this.textContent = '📦 Move settings to another app ' + (open ? '▾' : '▸');
    });
    var moveMsg = function (t) { document.getElementById('movemsg').textContent = t; };   // inside the panel: showNote would close it
    document.getElementById('movecopy').addEventListener('click', function () {
      var box = document.getElementById('movebox'), text = exportSettings();
      box.value = text;
      var shown = function () { box.focus(); box.select(); moveMsg('Press and hold the box, then Copy.'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { moveMsg('Copied. Open the new app and paste it there.'); }, shown);
      } else {
        box.focus(); box.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) {}
        if (ok) moveMsg('Copied. Open the new app and paste it there.'); else shown();
      }
    });
    document.getElementById('moveplaces').addEventListener('click', function () {   // v79k: names and coordinates only, never a key
      var box = document.getElementById('movebox');
      var good = getPlaces().filter(function (p) { return p && p.name != null; });
      var text = JSON.stringify({ ybplaces: 1, places: good.map(function (p) { return { name: String(p.name), lat: p.lat, lon: p.lon }; }) });
      box.value = text;
      var shown = function () { box.focus(); box.select(); moveMsg('Press and hold the box, then Copy.'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { moveMsg('Copied ' + good.length + ' places.'); }, shown);
      } else shown();
    });
    var moveSure = false;
    document.getElementById('movebox').addEventListener('input', function () { moveSure = false; });
    document.getElementById('moveimport').addEventListener('click', function () {
      if (lastKmh != null && lastKmh >= 5 && Date.now() - lastFixT < 5000) { moveMsg('Park first. The app restarts after an import.'); return; }
      var box = document.getElementById('movebox');
      var has = lsGet(PLACES_KEY, []).length || lsGet(FLAGS_KEY, []).length || Object.keys(lsGet(LIMOV_KEY, {})).length;
      if (has && !moveSure) { moveSure = true; moveMsg('This replaces the saved places and speed-limit fixes in this app. Tap Import again to confirm.'); return; }
      var r = importSettings(box.value);
      if (!r) { moveMsg('That is not settings from YB Maps.'); return; }
      if (!r.ok) { moveMsg('Nothing was imported (' + r.skipped + ' skipped).'); return; }
      box.value = '';
      moveMsg('Imported ' + r.ok + (r.skipped ? ', skipped ' + r.skipped : '') + '. Reloading…');
      setTimeout(function () { location.reload(); }, 900);
    });
    document.getElementById('styletoggle').addEventListener('click', function () { document.getElementById('stylepanel').classList.toggle('hidden'); });
    document.getElementById('stylesave').addEventListener('click', function () {
      var v = document.getElementById('stylein').value.trim();
      if (!v) return;
      try { localStorage.setItem(CARTO_KEY, v); } catch (e) {}
      setBase();
      showNote('Saved. Voyager map is on.', 2500);
    });
    var so = document.getElementById('styleoff');
    if (so) so.addEventListener('click', function () { try { localStorage.removeItem(CARTO_KEY); } catch (e) {} setBase(); resultsEl.innerHTML = ''; });
    var kp = document.getElementById('keypanel'), kt = document.getElementById('keytoggle');
    kt.addEventListener('click', function () {
      var open = kp.classList.toggle('hidden') === false;
      kt.textContent = '🔑 Business search key ' + (open ? '▾' : '▸');
    });
    document.getElementById('keysave').addEventListener('click', function () {
      var v = document.getElementById('keyin').value.trim();
      if (!v) return;
      setKey(v);
      updateTrafficUi();
      showNote('Saved. Business search is on.', 2500);
    });
    document.getElementById('refresh').addEventListener('click', function () {
      this.textContent = 'Refreshing…';
      var done = function () { location.reload(); };
      var clear = function () {
        if (!window.caches) return Promise.resolve();
        return caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k.indexOf('yb-maps-') === 0; }).map(function (k) { return caches.delete(k); })); });
      };
      var unreg = (navigator.serviceWorker && navigator.serviceWorker.getRegistrations)
        ? navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.filter(function (r) { return r.scope === new URL('./', location.href).href; }).map(function (r) { return r.unregister(); })); })
        : Promise.resolve();
      unreg.then(clear).then(done, done);
    });
    var off = document.getElementById('keyoff'), offArm = 0;
    if (off) off.addEventListener('click', function () {   // v67: two taps, so a slip does not remove the key
      if (Date.now() - offArm > 4000) { offArm = Date.now(); off.textContent = 'Tap again to remove the key'; setTimeout(function () { if (off.isConnected) off.textContent = 'Turn off and remove key'; }, 4000); return; }
      setKey('');
      updateTrafficUi();
      showNote('Removed. Using free map data. Settings can put it back.', 3500);
      resultsEl.innerHTML = '';
    });
    var rs = document.getElementById('keyrestore');
    if (rs) rs.addEventListener('click', function () {
      var b = bakKey(); if (!b) return;
      setKey(b); updateTrafficUi();
      showNote('Key is back. Business search and live traffic are on.', 3000);
      resultsEl.innerHTML = '';
    });
  }
  document.getElementById('cog').addEventListener('click', showSettings);
  // tapping the map hides the settings panel
  map.on('click', function () { if (resultsEl.querySelector('.settings')) resultsEl.innerHTML = ''; });
  map.on('zoomend', function () { drawNames(true); });

  // Press and hold the map to drop a pin: then choose to save it as a place or drive there
  var pinMarker = null, pinPt = null, pinWasEditing = false;
  var pinIcon = L.divIcon({ className: 'pin-icon', html: '<div>📍</div>', iconSize: [34, 34], iconAnchor: [17, 32] });
  function clearPin() { if (pinMarker) { map.removeLayer(pinMarker); pinMarker = null; } pinPt = null; }
  function closePin(restoreBar) {          // pin and its panel away; a running route is left alone
    var had = !!pinMarker;
    clearPin();
    if (had && resultsEl.querySelector('.pin-panel')) resultsEl.innerHTML = '';
    if (had && restoreBar) { editingTrip = pinWasEditing; syncBarMode(); }
  }
  map.on('contextmenu', function (e) {
    if (!pinMarker) pinWasEditing = editingTrip;
    clearPin();
    pinPt = e.latlng;                       // toPt (the live destination) is only set when Go here is tapped
    pinMarker = L.marker(e.latlng, { icon: pinIcon, interactive: false, keyboard: false }).addTo(map);
    editingTrip = true; syncBarMode();      // the choices show in the results area, which is folded while a route shows
    resultsEl.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'namer pin-panel';
    box.innerHTML =
      '<p class="state">Dropped pin · ' + e.latlng.lat.toFixed(5) + ', ' + e.latlng.lng.toFixed(5) + '</p>' +
      '<div class="srow pin-acts"><button id="pin-save" type="button">⭐ Save place</button>' +
      '<button id="pin-go" type="button">🧭 Go here</button>' +
      (routePts && routePts.length && steps ? '<button id="pin-drop" type="button">🚏 Drop-off here</button>' : '') +
      '<button id="pin-x" type="button" class="btn2" aria-label="Cancel">✕</button></div>';
    var at = e.latlng, dp = doorPlaceNear(at);
    if (dp) {   // v128
      var dr = document.createElement('div'); dr.className = 'srow'; dr.style.marginTop = '8px';
      dr.innerHTML = '<button id="pin-door" type="button" class="btn2" style="flex:1"></button>';
      dr.firstChild.textContent = '🚪 Entrance of ' + doorName(dp.n).slice(0, 28);
      box.appendChild(dr);
    }
    resultsEl.appendChild(box);
    if (dp) document.getElementById('pin-door').addEventListener('click', function () { var g = addDoor(dp, dp.n, at); closePin(true); doorSaved(g); });
    document.getElementById('pin-save').addEventListener('click', function () {
      showNamePicker(at.lat, at.lng, '', function () { closePin(true); });
    });
    document.getElementById('pin-go').addEventListener('click', function () {
      toPt = at; toEl.value = 'Dropped pin';
      go();
    });
    var pd = document.getElementById('pin-drop');
    if (pd) pd.addEventListener('click', function () { if (dropAdd(at)) closePin(true); });
    document.getElementById('pin-x').addEventListener('click', function () { closePin(true); });
  });
  toEl.addEventListener('input', function () { closePin(false); });

  // ---------- v81: place page ----------
  // The ⓘ on a search result, or a tap on the map (stopped, or no route running; needs the TomTom key), shows the place:
  // name, address, kind, open or closed now and today's hours (TomTom `openingHours=nextSevenDays`), phone, website,
  // distance, 🧭 Use / ⭐ Save / ✕. Rows without TomTom details (OpenStreetMap results) show name and address only.
  var placeMk = null, placeWasEditing = false;
  function closePlace() { if (placeMk) { map.removeLayer(placeMk); placeMk = null; } }
  function dismissPlace() {                           // moving off, or the panel is stale: drop pin + panel, put the bar back
    var p = resultsEl.querySelector('.place-panel');
    if (!p && !placeMk) return;
    closePlace();
    if (p) { resultsEl.innerHTML = ''; editingTrip = placeWasEditing; syncBarMode(); }
  }
  function hoursLine(poi) {
    var tr = poi && poi.openingHours && poi.openingHours.timeRanges;
    if (!tr || !tr.length) return '';
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function day(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
    function hhmm(t) { return pad(t.hour) + ':' + pad(t.minute); }
    function stamp(t) { return t.date + 'T' + hhmm(t); }                 // sortable, local to the place
    var now = new Date(), nowS = day(now) + 'T' + pad(now.getHours()) + ':' + pad(now.getMinutes());
    var rs = tr.filter(function (x) { return x.startTime && x.endTime; })
               .map(function (x) { return { s: stamp(x.startTime), e: stamp(x.endTime), st: x.startTime, et: x.endTime }; })
               .sort(function (a, b) { return a.s < b.s ? -1 : a.s > b.s ? 1 : 0; });
    var merged = [];
    rs.forEach(function (x) {                                            // join ranges that touch (24 hours, past midnight)
      var last = merged[merged.length - 1];
      if (last && x.s <= last.e) { if (x.e > last.e) { last.e = x.e; last.et = x.et; } }
      else merged.push({ s: x.s, e: x.e, st: x.st, et: x.et });
    });
    var open = merged.filter(function (x) { return nowS >= x.s && nowS < x.e; })[0];
    if (open) {
      var span = (new Date(open.e + ':00') - now) / 3600000;
      return span > 24 * 6 ? '🟢 Open 24 hours' : '🟢 Open until ' + hhmm(open.et);
    }
    var next = merged.filter(function (x) { return x.s > nowS; })[0];
    if (!next) return '🔴 Closed today';
    return next.st.date === day(now) ? '🔴 Closed, opens ' + hhmm(next.st) : '🔴 Closed, opens ' + next.st.date.slice(5) + ' ' + hhmm(next.st);
  }
  function showPlace(r, onUse, onBack) {
    var poi = r._poi || null;
    var parts = String(r.display_name).split(',');
    var cat = poi && poi.categories && poi.categories[0] ? String(poi.categories[0]).replace(/_/g, ' ') : '';
    var hrs = hoursLine(poi);
    var phone = poi && poi.phone ? String(poi.phone) : '';
    var web = poi && poi.url ? String(poi.url) : '';
    if (web && !/^https?:\/\//i.test(web)) web = 'https://' + web;
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(web)) web = '';
    if (!/^[+0-9 ()-]+$/.test(phone)) phone = '';
    if (!placeMk) placeWasEditing = editingTrip;
    closePlace();
    placeMk = L.marker([r.lat, r.lon], { icon: pinIcon, interactive: false, keyboard: false }).addTo(map);
    if (!routePts || !routePts.length) map.panTo([r.lat, r.lon]);
    editingTrip = true; syncBarMode();
    resultsEl.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'namer pin-panel place-panel';
    box.innerHTML =
      '<p class="state" style="font-size:17px;font-weight:700;margin:0">' + esc(parts[0]) + '</p>' +
      '<p class="state" style="margin:2px 0">' + esc(parts.slice(1).join(',').trim()) + '</p>' +
      (cat ? '<p class="state" style="margin:2px 0;text-transform:capitalize">' + esc(cat) + '</p>' : '') +
      (hrs ? '<p class="state" style="margin:2px 0;font-weight:700">' + esc(hrs) + '</p>' : '') +
      (r._dist != null ? '<p class="state" style="margin:2px 0">' + esc(fmtDist(r._dist)) + ' away</p>' : '') +
      (phone ? '<p class="state" style="margin:2px 0">📞 <a href="tel:' + esc(phone.replace(/[^+0-9]/g, '')) + '">' + esc(phone) + '</a></p>' : '') +
      (web ? '<p class="state" style="margin:2px 0">🌐 <a href="' + esc(web) + '" target="_blank" rel="noopener">' + esc(web.replace(/^https?:\/\/(www\.)?/i, '').slice(0, 40)) + '</a></p>' : '') +
      '<div class="srow pin-acts"><button id="pl-use" type="button">🧭 Go here</button>' +
      '<button id="pl-save" type="button">⭐ Save place</button>' +
      '<button id="pl-x" type="button" class="btn2" aria-label="Close">✕</button></div>';
    resultsEl.appendChild(box);
    function leave() { closePlace(); if (onBack) { onBack(); return; } resultsEl.innerHTML = ''; editingTrip = placeWasEditing; syncBarMode(); }
    document.getElementById('pl-use').addEventListener('click', function () { closePlace(); onUse(); });
    document.getElementById('pl-save').addEventListener('click', function () {
      showNamePicker(r.lat, r.lon, parts[0], function () { leave(); });
    });
    document.getElementById('pl-x').addEventListener('click', leave);
  }
  var tapSeq = 0, tapBusy = false;
  map.on('click', function (e) {
    var key = getKey();
    if (!key || pinMarker || tapBusy) return;
    if (routePts && routePts.length && !isStopped()) return;       // never while driving
    if (resultsEl.querySelector('.namer:not(.place-panel)') || (pendingMark && pendingMark.parentNode === resultsEl)) return;   // keep what is open
    var at = e.latlng, seq = ++tapSeq;
    tapBusy = true;
    function useHere(r) { return function () { toPt = r._poi ? { lat: r.lat, lng: r.lon } : at; toEl.value = String(r.display_name).split(',')[0]; go(); }; }
    fetchJson('https://api.tomtom.com/search/2/nearbySearch/.json?key=' + encodeURIComponent(key) + '&lat=' + at.lat.toFixed(6) +
              '&lon=' + at.lng.toFixed(6) + '&radius=40&limit=3&language=en-GB&openingHours=nextSevenDays', 8000)
      .then(function (d) {
        var best = null, bd = 1e9;
        ((d && d.results) || []).forEach(function (x) {
          if (!x.position) return;
          var dd = distM(at.lat, at.lng, x.position.lat, x.position.lon);
          if (dd < bd) { bd = dd; best = x; }
        });
        if (best) {
          var addr = (best.address && best.address.freeformAddress) || '';
          var name = (best.poi && best.poi.name) || addr;
          return { display_name: (best.poi && best.poi.name) ? name + ', ' + addr : addr, lat: best.position.lat, lon: best.position.lon, _poi: best.poi || null };
        }
        return fetchJson('https://api.tomtom.com/search/2/reverseGeocode/' + at.lat.toFixed(6) + ',' + at.lng.toFixed(6) +
                         '.json?key=' + encodeURIComponent(key) + '&radius=60&language=en-GB', 8000).then(function (g) {
          var a = g && g.addresses && g.addresses[0];
          if (!a) return null;
          return { display_name: (a.address && a.address.freeformAddress) || 'Dropped pin', lat: at.lat, lon: at.lng, _poi: null };
        });
      })
      .then(function (r) {
        tapBusy = false;
        if (seq !== tapSeq || !r) return;
        if (routePts && routePts.length && !isStopped()) return;   // pulled away while it loaded
        if (curFix()) r._dist = distM(lastLatLng.lat, lastLatLng.lng, r.lat, r.lon);
        showPlace(r, useHere(r), null);
      })
      .catch(function () { tapBusy = false; });
  });

  // ---------- v71: drop-off on the route (no detour) ----------
  // Long-press a spot on the road ahead -> "Drop-off here". It is NOT a stop: the route is not changed, nothing reroutes.
  // Maps says "Drop-off in 500 m", "Drop-off here" and, once passed, clears it. Works with the screen locked (voice goes via the phone).
  var drops = [];            // [{lat, lon, mk, along, onPts, said:{}, closest}]
  var dropIcon = L.divIcon({ className: 'pin-icon', html: '<div>🚏</div>', iconSize: [34, 34], iconAnchor: [17, 32] });
  function dropAdd(at) {
    if (!routePts || !routePts.length) { flash('No route to drop off on', true, 3000); return false; }
    var pr = projectOn(routePts, routeCum, at.lat, at.lng, 0, 0);
    if (!pr || pr.off > 60) { flash('Drop-off must be on the route (within 60 m of the blue line)', true, 4000); return false; }
    var car = lastLatLng ? carOnRoute(lastLatLng.lat, lastLatLng.lng) : null;
    if (car && pr.along < car.along + 30) { flash('That spot is behind you', true, 3000); return false; }
    var d = { lat: pr.pt.lat, lon: pr.pt.lon, along: pr.along, onPts: routePts, said: {}, closest: Infinity };
    d.mk = L.marker([d.lat, d.lon], { icon: dropIcon, interactive: true, keyboard: false }).addTo(map);
    d.mk.on('click', function () { dropRemove(d, true); });   // tap the marker to take it off again
    drops.push(d);
    flash('Drop-off set. Tap the 🚏 to remove it', false, 4000);
    return true;
  }
  function dropRemove(d, said) {
    var i = drops.indexOf(d);
    if (i >= 0) drops.splice(i, 1);
    if (d.mk) { map.removeLayer(d.mk); d.mk = null; }
    if (said) flash('Drop-off removed', false, 2500);
  }
  function dropClear() { drops.slice().forEach(function (d) { dropRemove(d, false); }); }
  function dropTick(lat, lon) {
    if (!drops.length) return;
    if (!routePts || !routePts.length) return;
    var car = carOnRoute(lat, lon);
    drops.slice().forEach(function (d) {
      var near = distM(lat, lon, d.lat, d.lon);
      if (near < d.closest) d.closest = near;
      if (d.onPts !== routePts) {                      // a reroute: find the spot on the new line, or give up on it
        var pr = projectOn(routePts, routeCum, d.lat, d.lon, 0, 0);
        if (!pr || pr.off > 60) { if (near > 60) return; } else { d.along = pr.along; d.onPts = routePts; }
      }
      var ahead = car && car.off < 80 ? d.along - car.along : near;
      if (!muted && near < 30 && !d.said.here) { d.said.here = true; speak('Drop-off here', 'info', 2500); }
      if (near < 30 || (d.closest < 120 && near > d.closest + 60) || (car && car.off < 80 && ahead < -40)) {
        dropRemove(d, false);
        flash('Drop-off passed', false, 3000);
        return;
      }
      if (muted) return;
      if (ahead < 60 && !d.said.here) { d.said.here = true; d.said.near = d.said.far = true; speak('Drop-off here', 'info', 2500); }
      else if (ahead < 200 && !d.said.near) { d.said.near = true; d.said.far = true; speak('Drop-off in 200 metres', 'info', 2500); }
      else if (ahead < 500 && !d.said.far) { d.said.far = true; speak('Drop-off in 500 metres', 'info', 3000); }
    });
  }

  // Quick "near me" buttons
  var NEARBY = [
    ['⛽ Fuel', 'petrol station'], ['🛒 Shops', 'supermarket'], ['🍔 Food', 'restaurant'],
    ['🏧 ATM', 'atm'], ['🏥 Hospital', 'hospital'], ['🅿️ Parking', 'parking']
  ];
  // ---------- Saved places (Home, Work, favourites) — stored on this phone ----------
  var PLACES_KEY = 'yb-maps-places';
  function getPlaces() {
    try { var l = JSON.parse(localStorage.getItem(PLACES_KEY) || '[]'); return Array.isArray(l) ? l : []; }
    catch (e) { return []; }
  }
  function setPlaces(l) { try { localStorage.setItem(PLACES_KEY, JSON.stringify(l)); } catch (e) {} }
  function savePlace(name, lat, lon) {
    var l = getPlaces().filter(function (p) { return p.name.toLowerCase() !== name.toLowerCase(); });
    l.push({ name: name, lat: lat, lon: lon });
    setPlaces(l);
  }
  // ---------- v128: a place with more than one entrance ----------
  // 30 Dec, his ask: he stood at the other entrance of a building and the trip led him round the block to the one pin. A place can hold more entrances:
  // the route goes to the quickest one from where the car is, and any of them is "arrived". On this phone only: [{n: name, d: [[lat, lon], ...], no: 1}],
  // d[0] = the place's own pin, no = "not an entrance" was answered (do not ask there again).
  var DOORS_KEY = 'yb-maps-doors', DOOR_SAME_M = 15, DOOR_FAR_M = 150, DOORS_MAX = 4, doorGen = 0, doorCache = null;
  function getDoors() {
    try {
      var l = JSON.parse(localStorage.getItem(DOORS_KEY) || '[]');
      return Array.isArray(l) ? l.filter(function (g) { return g && typeof g.n === 'string' && Array.isArray(g.d) && g.d.length && g.d.every(function (q) { return Array.isArray(q) && isFinite(q[0]) && isFinite(q[1]) && q[0] != null && q[1] != null; }); }) : [];
    } catch (e) { return []; }
  }
  function setDoors(l) { doorGen++; try { localStorage.setItem(DOORS_KEY, JSON.stringify(l.slice(-60))); return true; } catch (e) { return false; } }
  function doorName(n) { return String(n || '').split(',')[0].trim(); }
  // the entry for this pin: one of its entrances, or the same name close by (a search can put the pin a little further on).
  // Another name matches only on the very same pin (a renamed place): the shop next to an entrance is a place of its own (Odin).
  function doorGroup(l, pt, name) {
    var nm = doorName(name).toLowerCase(), best = null, bd = Infinity;
    if (nm === 'dropped pin') nm = '';
    l.forEach(function (g) {
      var same = !!nm && nm === doorName(g.n).toLowerCase();
      g.d.forEach(function (q) {
        var d = distM(q[0], q[1], pt.lat, pt.lng);
        if (d <= (same ? DOOR_FAR_M : nm ? 3 : DOOR_SAME_M) && d < bd) { bd = d; best = g; }
      });
    });
    return best;
  }
  function doorsOf(pt, name) {            // every entrance of this destination, the pin itself first
    var g = doorGroup(getDoors(), pt, name), out = [pt];
    if (g) g.d.forEach(function (q) { if (out.length < DOORS_MAX && !out.some(function (o) { return distM(o.lat, o.lng, q[0], q[1]) <= DOOR_SAME_M; })) out.push(L.latLng(q[0], q[1])); });
    return out;
  }
  function doorsNow() {                   // of the trip being driven
    if (!doorCache || doorCache.pt !== toPt || doorCache.gen !== doorGen) doorCache = { pt: toPt, gen: doorGen, l: doorsOf(toPt, toEl.value) };
    return doorCache.l;
  }
  function doorDist(lat, lon, l) { return Math.min.apply(null, l.map(function (o) { return distM(lat, lon, o.lat, o.lng); })); }
  function addDoor(pt, name, at, no) {    // no: only remember that it is not an entrance
    var l = getDoors(), g = doorGroup(l, pt, name);
    if (!g) { g = { n: doorName(name) || 'Place', d: [[pt.lat, pt.lng]] }; l.push(g); }
    if (no) g.no = 1;
    else {
      delete g.no;
      if (!g.d.some(function (q) { return distM(q[0], q[1], at.lat, at.lng) <= DOOR_SAME_M; })) {
        if (g.d.length >= DOORS_MAX) g.d.splice(1, 1);
        g.d.push([Number(at.lat.toFixed(6)), Number(at.lng.toFixed(6))]);
      }
    }
    var ok = setDoors(l);
    if (!no) dlog('entrances: ' + g.d.length + ' for this place now');
    return ok ? g : null;
  }
  function doorSaved(g) { showNote(g ? '“' + g.n + '” has ' + g.d.length + ' entrances now. Maps takes the quickest one.' : 'Not saved: the phone storage is full.', 5000); }
  // where the car stands, when it is parked close to the destination but not at a known entrance
  function doorSpot(pt, name) {
    if (!pt || !standLL || !lastDroveLL || (lastKmh != null && lastKmh >= 7)) return null;
    var d = doorDist(standLL.lat, standLL.lon, doorsOf(pt, name)), g = doorGroup(getDoors(), pt, name);
    return d > 30 && d <= DOOR_FAR_M && !(g && g.no) ? { lat: standLL.lat, lng: standLL.lon } : null;
  }
  function offerDoor(pt, name, at) {
    resultsEl.innerHTML = '';
    var box = document.createElement('div'), p = document.createElement('p');
    box.className = 'namer door-ask';
    p.className = 'state'; p.style.overflowWrap = 'anywhere'; p.textContent = 'Is this another entrance of ' + (doorName(name) || 'this place') + '?';
    box.appendChild(p);
    var row = document.createElement('div'); row.className = 'srow';
    row.innerHTML = '<button id="door-yes" type="button">🚪 Yes, save it</button><button id="door-no" type="button" class="btn2">No</button>';
    box.appendChild(row); resultsEl.appendChild(box);
    document.getElementById('door-yes').addEventListener('click', function () { doorSaved(addDoor(pt, name, at)); });
    document.getElementById('door-no').addEventListener('click', function () { addDoor(pt, name, at, true); resultsEl.innerHTML = ''; });
  }
  // the place a dropped pin can be an entrance of: the destination, a saved place or the end of a recent trip, the nearest within 150 m
  function doorPlaceNear(at) {
    var c = getPlaces().map(function (p) { return { n: p.name, lat: p.lat, lng: p.lon }; });
    var tr = readJson(TRIPS_KEY); (Array.isArray(tr) ? tr : []).forEach(function (x) { if (okTrip(x)) c.push({ n: x.to.n, lat: Number(x.to.lat), lng: Number(x.to.lon) }); });
    if (toPt) c.unshift({ n: toEl.value, lat: toPt.lat, lng: toPt.lng });
    var best = null, bd = DOOR_FAR_M;
    c.forEach(function (x) { var d = distM(x.lat, x.lng, at.lat, at.lng); if (d > DOOR_SAME_M && d < bd && doorName(x.n) && doorName(x.n) !== 'Dropped pin') { bd = d; best = x; } });
    return best;
  }
  function placeSaved(name) {
    showNote('Saved “' + name + '”. Tap “Where to?” to use it.', 3000);
  }

  // a short message that later removes only itself, never a newer list or search
  function showNote(text, ms) {
    resultsEl.innerHTML = '';
    var note = document.createElement('div');
    note.className = 'msg';
    note.textContent = text;
    resultsEl.appendChild(note);
    setTimeout(function () { if (note.parentNode) note.parentNode.removeChild(note); }, ms);
  }

  // Ask what to call a place, then save it
  function showNamePicker(lat, lon, hint, onSaved) {
    resultsEl.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'namer';
    box.innerHTML =
      '<p class="state">Save this place as:</p>' +
      '<div class="chips" style="border:0;padding:0 0 8px"></div>' +
      '<div class="srow"><input id="pname" type="text" placeholder="Name, e.g. Home" autocomplete="off">' +
      '<button id="psave" type="button">Save</button></div>';
    resultsEl.appendChild(box);
    var input = document.getElementById('pname');
    if (hint) input.value = hint;
    var chips = box.querySelector('.chips');
    ['Home', 'Work'].forEach(function (n) {
      var c = document.createElement('button');
      c.type = 'button'; c.className = 'chip'; c.textContent = n;
      c.addEventListener('click', function () { input.value = n; });
      chips.appendChild(c);
    });
    document.getElementById('psave').addEventListener('click', function () {
      var name = input.value.trim();
      if (!name) { input.focus(); return; }
      savePlace(name, lat, lon);
      if (onSaved) onSaved();
      placeSaved(name);
    });
  }

  document.getElementById('save-place').addEventListener('click', function () {
    if (!toPt) { flash(toEl.value.trim() ? 'Pick a result from the list first, then tap ⭐.' : 'No destination to save. Tap Where to? and use “Save where I am”.', false, 4000); return; }
    editingTrip = true; syncBarMode();     // the name picker shows in the results area, which is folded while driving
    showNamePicker(toPt.lat, toPt.lng, '');
  });

  // v54: on arrival the route (and its ⭐) is gone, so offer to save the place right here, unless it is already saved
  function offerSaveArrived(pt, name) {
    if (!pt) return;
    var spot = doorSpot(pt, name);
    if (spot) { offerDoor(pt, name, spot); return; }   // v128
    var ds = doorsOf(pt, name), near = getPlaces().some(function (p) { return doorDist(p.lat, p.lon, ds) < 60; });
    if (near) return;
    resultsEl.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'namer';
    box.innerHTML = '<p class="state">You have arrived. Save this place?</p>' +
      '<div class="srow"><button id="arr-save" type="button">⭐ Save this place</button>' +
      '<button id="arr-no" type="button" class="btn2">Not now</button></div>';
    resultsEl.appendChild(box);
    document.getElementById('arr-no').addEventListener('click', function () { resultsEl.innerHTML = ''; });
    document.getElementById('arr-save').addEventListener('click', function () {
      showNamePicker(pt.lat, pt.lng, String(name || '').split(',')[0].trim());
    });
  }

  // v27: while typing, saved places that match come first (Home, Work...), straight away, before any online suggestion
  function savedMatches(t) {
    t = String(t || '').trim().toLowerCase();
    if (!t) return [];
    return getPlaces().filter(function (p) {
      var n = String(p.name || '').toLowerCase();
      return n.indexOf(t) === 0 || n.split(/\s+/).some(function (w) { return w.indexOf(t) === 0; }) || (t.length > 2 && n.indexOf(t) > -1);
    }).slice(0, 3);
  }
  var stopTyping = null;   // v114: the stop box being typed in
  function stopSavedPick(s) {
    return function (p) { s.pt = L.latLng(p.lat, p.lon); s.done = false; s.input.value = p.name; resultsEl.innerHTML = ''; go(); };
  }
  function appendSavedMatches(t, onSaved) {
    var m = savedMatches(t);
    m.forEach(function (p) {
      var d = document.createElement('div');
      d.className = 'res pm';
      d.appendChild(placeIco(p.name, 'pico'));
      var left = document.createElement('span');
      left.className = 'res-name';
      var b = document.createElement('b'); b.textContent = p.name;
      var sm = document.createElement('small'); sm.textContent = 'Saved place';
      left.appendChild(b); left.appendChild(sm);
      d.appendChild(left);
      if (curFix()) {
        var dist = document.createElement('span');
        dist.className = 'res-dist';
        dist.textContent = fmtDist(distM(lastLatLng.lat, lastLatLng.lng, p.lat, p.lon));
        d.appendChild(dist);
      }
      d.addEventListener('click', function () { if (onSaved) { onSaved(p); return; } resultsEl.innerHTML = ''; toPt = L.latLng(p.lat, p.lon); toEl.value = p.name; go(); });
      resultsEl.appendChild(d);
    });
    return m.length;
  }
  function showNearbyChips() {
    if (toEl.value.trim() || routePts) return;
    resultsEl.innerHTML = '';
    var tc = stops.length ? null : tripCard(); if (tc) resultsEl.appendChild(tc);   // v117

    var places = getPlaces();
    // v26: saved places are a swipeable row of cards right under the search field (Google Maps style)
    if (places.length) {
      var row = document.createElement('div');
      row.className = 'placerow';
      places.forEach(function (p, i) {
        var nm = String(p.name || '').trim();
        var d = document.createElement('div');
        d.className = 'pcard';
        d.setAttribute('role', 'button');
        d.appendChild(placeIco(nm));
        var tx = document.createElement('span');
        tx.className = 'ptx';
        var t = document.createElement('b');
        t.textContent = nm;
        tx.appendChild(t);
        if (curFix()) {
          var dist = document.createElement('small');
          dist.textContent = fmtDist(distM(lastLatLng.lat, lastLatLng.lng, p.lat, p.lon));
          tx.appendChild(dist);
        }
        d.appendChild(tx);
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'saved-del';
        del.setAttribute('aria-label', 'Remove ' + nm);
        del.textContent = '\u2715';
        del.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (!confirm('Remove \u201c' + nm + '\u201d?')) return;
          var l = getPlaces(); l.splice(i, 1); setPlaces(l);
          showNearbyChips();
        });
        d.appendChild(del);
        d.addEventListener('click', function () {
          toPt = L.latLng(p.lat, p.lon);
          toEl.value = p.name;
          go();
        });
        row.appendChild(d);
      });
      resultsEl.appendChild(row);
    }

    var wrap = document.createElement('div');
    wrap.className = 'chips';
    NEARBY.forEach(function (n) {
      var c = document.createElement('button');
      c.type = 'button';
      c.className = 'chip';
      c.textContent = n[0];
      c.addEventListener('click', function () {
        toEl.value = n[1];
        toPt = null;
        search(n[1], pickTo, 'POI');
      });
      wrap.appendChild(c);
    });
    var here = document.createElement('button');
    here.type = 'button';
    here.className = 'chip';
    here.textContent = '⭐ Save where I am';
    here.addEventListener('click', function () {
      if (!curFix()) { flash('Waiting for GPS…', false, 3000); return; }
      showNamePicker(lastLatLng.lat, lastLatLng.lng, '');
    });
    wrap.appendChild(here);
    resultsEl.appendChild(wrap);
    if (!places.length) {
      var hint = document.createElement('div');
      hint.className = 'msg';
      hint.textContent = 'No saved places yet. Pick a destination, then tap ⭐ to save it as Home, Work, etc.';
      resultsEl.appendChild(hint);
    }
  }

  // Saved places (favourites) to pick a stop from
  function showStopPlaces(s) {
    resultsEl.innerHTML = '';
    var places = getPlaces();
    if (!places.length) {
      var m = document.createElement('div');
      m.className = 'msg';
      m.textContent = 'No saved places yet. Type an address, then tap ⭐ on the stop to save it.';
      resultsEl.appendChild(m);
      return;
    }
    places.forEach(function (p) {
      var d = document.createElement('div');
      d.className = 'res';
      var left = document.createElement('span');
      left.className = 'res-name';
      var t = document.createElement('b');
      t.textContent = '⭐ ' + p.name;
      left.appendChild(t);
      d.appendChild(left);
      if (curFix()) {
        var dist = document.createElement('span');
        dist.className = 'res-dist';
        dist.textContent = fmtDist(distM(lastLatLng.lat, lastLatLng.lng, p.lat, p.lon));
        d.appendChild(dist);
      }
      d.addEventListener('click', function () {
        s.pt = L.latLng(p.lat, p.lon);
        s.done = false;
        s.input.value = p.name;
        resultsEl.innerHTML = '';
        go();
      });
      resultsEl.appendChild(d);
    });
  }

  function addStop() {
    dropUndo();
    if (stops.length >= MAX_STOPS) { flash('Up to ' + MAX_STOPS + ' stops', true, 3000); return; }
    var row = document.createElement('div');
    row.className = 'row stop-row';
    row.innerHTML =
      '<span class="stopnum"></span>' +
      '<input type="text" placeholder="Stop (pickup)" autocomplete="off" enterkeyhint="search">' +
      '<button type="button" class="icon-btn s-save" aria-label="Save this stop">⭐</button>' +
      '<button type="button" class="icon-btn s-del" aria-label="Remove this stop">✕</button>';
    stopsEl.appendChild(row);
    var s = { row: row, input: row.querySelector('input'), num: row.querySelector('.stopnum'), pt: null, done: false };
    stops.push(s);
    renumberStops();
    s.input.addEventListener('input', function () {
      if (s.pt && steps) dlog('pickup box changed during the trip: that pickup is off until a place is picked, pickups to do ' + (viaList().length - (s.done ? 0 : 1)));   // v130, log only
      s.pt = null; s.done = false; endSearch(); dropUndo();
      // v114: typing in a stop box shows matching saved places at once (Father, Home...) and online suggestions, like the destination box
      stopTyping = s; clearTimeout(liveTimer); liveLast = '';
      var t = s.input.value.trim();
      if (!t) { showStopPlaces(s); return; }
      if (savedMatches(t).length && !googleLink(t)) { resultsEl.innerHTML = ''; appendSavedMatches(t, stopSavedPick(s)); }
      else if (t.length < 3) resultsEl.innerHTML = '';
      if (t.length >= 3) liveTimer = setTimeout(function () {
        if (s.input.value.trim() === t && document.activeElement === s.input) liveSuggest(t, function (r) {
          s.pt = L.latLng(parseFloat(r.lat), parseFloat(r.lon)); s.done = false; s.input.value = shortName(r); resultsEl.innerHTML = ''; go();
        });
      }, 400);
    });
    s.input.addEventListener('focus', function () { if (!s.input.value.trim()) showStopPlaces(s); });
    s.input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { s.input.blur(); go(); } });
    row.querySelector('.s-save').addEventListener('click', function () {
      if (!s.pt) { flash('Pick the place first, then tap ⭐', true, 3000); return; }
      showNamePicker(s.pt.lat, s.pt.lng, s.input.value.trim());
    });
    row.querySelector('.s-del').addEventListener('click', function () {
      var i = stops.indexOf(s);
      if (i >= 0) stops.splice(i, 1);
      row.remove();
      renumberStops();
      drawStopMarkers();
      resultsEl.innerHTML = '';
      if (routePts && toPt) go();   // redo the route without it
    });
    // v80: drag a stop by its number badge to reorder; the route is redone on drop.
    // Move/up/cancel are listened for on window (moving the row in the DOM drops pointer capture on the badge).
    (function () {
      var drag = false, moved = false, pid = null;
      s.num.style.touchAction = 'none'; s.num.style.cursor = 'grab';
      function onMove(e) {
        if (!drag || e.pointerId !== pid) return;
        var i = stops.indexOf(s), j = i;
        for (var k = 0; k < stops.length; k++) {
          var r = stops[k].row.getBoundingClientRect();
          if (e.clientY >= r.top && e.clientY <= r.bottom) { j = k; break; }
        }
        if (j !== i) {
          stops.splice(i, 1); stops.splice(j, 0, s);
          var ref = stops[j + 1] ? stops[j + 1].row : null;
          stopsEl.insertBefore(row, ref);
          moved = true; renumberStops();
        }
      }
      function end(e) {
        if (!drag || (e && e.pointerId !== pid)) return;
        drag = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        row.classList.remove('stop-drag');
        if (moved) { drawStopMarkers(); resultsEl.innerHTML = ''; if (routePts && toPt) go(); }
      }
      s.num.addEventListener('pointerdown', function (e) {
        if (drag) return;
        drag = true; moved = false; pid = e.pointerId;
        row.classList.add('stop-drag'); e.preventDefault();
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
      });
    })();
    s.input.focus();
  }
  document.getElementById('add-stop').addEventListener('click', function () {
    var n = stops.length; addStop();
    if (stops.length > n) { var ni = stops[stops.length - 1].input; try { ni.focus(); ni.scrollIntoView({ block: 'nearest' }); } catch (e) {} }   // v113: cursor lands in the new box
  });

  function pickTo(r) {
    toPt = L.latLng(parseFloat(r.lat), parseFloat(r.lon));
    toEl.value = shortName(r);
    go();
  }
  function pickFrom(r) {
    fromPt = L.latLng(parseFloat(r.lat), parseFloat(r.lon));
    fromEl.value = shortName(r);
    go();
  }

  // v74: trip links (carpool morning / evening). A link carries only names: kind, the stops in order, and where it ends. The names are looked
  // up in YOUR saved places (⭐), so no address is ever in the link. If any name is not saved, nothing starts: the ones found are filled in and
  // the missing names are listed, so a passenger can never be skipped without you seeing it. The route is only previewed (Start is still yours).
  // Link forms: ybmaps://trip?kind=morning&stops=David,Jose&to=Work (Android app) or <page>?kind=morning&stops=...&to=... (browser).
  function tripLink(url) {
    var tok = ++tripTok;          // a new link cancels any earlier wait-for-GPS
    var q = '';
    try { var i = String(url).indexOf('?'); q = i >= 0 ? String(url).slice(i + 1).split('#')[0] : ''; } catch (e) { return; }
    var pr = {};
    q.split('&').forEach(function (kv) {
      var j = kv.indexOf('='); if (j < 1) return;
      try { pr[kv.slice(0, j)] = decodeURIComponent(kv.slice(j + 1).replace(/\+/g, ' ')); } catch (e) { }
    });
    if (pr.dest) { destLink(String(pr.dest).replace(/[<>]/g, '').trim().slice(0, 120)); return; }   // v90: from the Dashboard Lift quote: only a place name
    var want = String(pr.stops || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    var toName = String(pr.to || '').trim();
    if (!want.length || !toName) { flash('That trip link is incomplete', true, 4000); return; }
    if (steps) { flash('Finish or exit the current trip first', true, 4000); return; }
    cancelRouting();   // v117: a route still being asked for is the old one
    var places = getPlaces();
    function find(n) {            // exact name first; else the ONE saved place whose name starts with that word ("Astron" finds "Astron Energy, Garth avenue 2")
      var k = n.toLowerCase(), i, hit = null, cnt = 0;
      for (i = 0; i < places.length; i++) if (String(places[i].name).toLowerCase() === k) return places[i];
      for (i = 0; i < places.length; i++) { var nm = String(places[i].name).toLowerCase(); if (nm.indexOf(k) === 0 && /^[\s,]/.test(nm.slice(k.length))) { hit = places[i]; cnt++; } }
      return cnt === 1 ? hit : null;
    }
    resetStops();
    var missing = [];
    want.slice(0, MAX_STOPS).forEach(function (n) {
      var pl = find(n);
      if (!pl) { missing.push(n); return; }
      addStop();
      var st = stops[stops.length - 1];
      st.input.value = pl.name; st.pt = L.latLng(parseFloat(pl.lat), parseFloat(pl.lon));
      st.input.blur();
    });
    resultsEl.innerHTML = '';
    drawStopMarkers(); renumberStops();
    var dest = find(toName);
    if (!dest) missing.push(toName);
    else { toPt = L.latLng(parseFloat(dest.lat), parseFloat(dest.lon)); toEl.value = dest.name; }
    fromPt = null; fromEl.value = MY_LOC;
    if (want.length > MAX_STOPS) missing.push('(only ' + MAX_STOPS + ' stops fit)');
    if (missing.length) { flash('Save these places first (⭐): ' + missing.join(', '), true, 9000); return; }
    flash((pr.kind === 'evening' ? 'Evening' : pr.kind === 'morning' ? 'Morning' : 'Trip') + ' run: ' + want.length + ' stops', false, 4000);
    goWhenGps(tok, 30);
  }
  var tripTok = 0, goWaitAt = 0;   // goWaitAt: last moment a trip was waiting for GPS (v122: the log is not mailed then)
  function goWhenGps(tok, n) {          // cold start: wait for the first GPS fix (n seconds), then preview the route
    if (tok !== tripTok || steps || routing || !toPt) return;
    if (curFix() || (typeof roughStart === 'function' && roughStart())) { go(); return; }   // v76: a fresh rough (Wi-Fi/cell) fix is enough for the preview, like Go
    if (n <= 0) { flash('No GPS yet. Tap Go when it is ready', false, 8000); return; }
    goWaitAt = Date.now(); setStatus('Waiting for GPS…');
    setTimeout(function () { goWhenGps(tok, n - 1); }, 1000);
  }

  // ---------- v117: the trip is kept on this phone ----------
  // 'yb-maps-trip': the trip being driven, so a restart of the app (Android closed it) carries on by itself.
  // 'yb-maps-trips': the last few different trips driven, for the one-tap "same trip as usual" card. Names and places only, this phone only.
  var TRIP_KEY = 'yb-maps-trip', TRIPS_KEY = 'yb-maps-trips', RESUME_MS = 180000, tripNoted = false, tripSaveAt = 0;
  function readJson(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function writeJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function tripNow() {
    return { at: Date.now(), to: { n: toEl.value, lat: toPt.lat, lon: toPt.lng },
      stops: stops.filter(function (x) { return x.pt; }).map(function (x) { return { n: x.input.value, lat: x.pt.lat, lon: x.pt.lng, done: !!x.done }; }) };
  }
  function saveTrip(on) {
    tripSaveAt = Date.now();
    if (!on) { var o = readJson(TRIP_KEY); if (o && o.on) { o.on = false; writeJson(TRIP_KEY, o); } return; }
    if (!toPt || !routeFromGps) return;
    var t = tripNow(); t.on = true; writeJson(TRIP_KEY, t);
  }
  function tripSig(t) { return t.stops.concat([t.to]).map(function (p) { return Number(p.lat).toFixed(3) + ',' + Number(p.lon).toFixed(3); }).join('|'); }
  function noteTrip() {                  // really driving this trip: remember it, newest first, 8 different ones
    if (Date.now() - tripSaveAt > 60000) saveTrip(true);
    if (tripNoted || !toPt) return;
    tripNoted = true;
    var t = tripNow(), sig = tripSig(t), l = readJson(TRIPS_KEY);
    l = (Array.isArray(l) ? l : []).filter(function (x) { return okTrip(x) && tripSig(x) !== sig; });
    l.unshift(t); writeJson(TRIPS_KEY, l.slice(0, 8));
  }
  function okTrip(t) { var p = function (x) { return x && isFinite(x.lat) && isFinite(x.lon) && x.lat != null && x.lon != null; }; return !!t && p(t.to) && Array.isArray(t.stops) && t.stops.every(p); }
  function fillTrip(t, keepDone) {
    resetStops();
    t.stops.slice(0, MAX_STOPS).forEach(function (x) {
      addStop();
      var st = stops[stops.length - 1];
      st.input.value = x.n; st.pt = L.latLng(Number(x.lat), Number(x.lon)); st.done = !!(keepDone && x.done);
      st.input.blur();
    });
    resultsEl.innerHTML = '';
    fromPt = null; fromEl.value = MY_LOC;
    toPt = L.latLng(Number(t.to.lat), Number(t.to.lon)); toEl.value = t.to.n;
    drawStopMarkers(); renumberStops();
    goWhenGps(++tripTok, 60);
  }
  // the last trip driven at about this time of day (within 3 hours), weekdays and weekends apart
  function usualTrip() {
    var l = readJson(TRIPS_KEY), now = new Date();
    if (!Array.isArray(l)) return null;
    function we(d) { return d.getDay() === 0 || d.getDay() === 6; }
    return l.filter(function (t) {
      if (!okTrip(t)) return false;
      var d = new Date(t.at), h = Math.abs(d.getHours() + d.getMinutes() / 60 - now.getHours() - now.getMinutes() / 60);
      if (Math.min(h, 24 - h) > 3 || we(d) !== we(now)) return false;
      return !lastLatLng || distM(lastLatLng.lat, lastLatLng.lng, t.to.lat, t.to.lon) > 300;   // already there
    })[0] || null;
  }
  function tripCard() {                  // null when there is nothing to offer
    var t = usualTrip();
    if (!t) return null;
    var short = function (n) { return String(n || '').split(',')[0].trim(); };
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'tripcard';
    var a = document.createElement('b'), c = document.createElement('small');
    a.textContent = 'Same trip again: ' + short(t.to.n);
    c.textContent = t.stops.length ? 'Pick up ' + t.stops.map(function (x) { return short(x.n); }).join(', ') : 'No stops';
    b.appendChild(a); b.appendChild(c);
    b.addEventListener('click', function () { unlockSpeech(); fillTrip(t, false); });
    return b;
  }
  function idleCard() {
    if (steps || routePts || routing || toEl.value.trim() || stops.length || resultsEl.childNodes.length) return;
    var c = tripCard(); if (c) resultsEl.appendChild(c);
  }
  setTimeout(function () {
    mailOpen = true;                    // v126: before this nobody knows yet whether a trip will be carried on
    var t = readJson(TRIP_KEY);
    // v121 (27 Dec 05:12 and 18:18): two trips stopped in the log without a word. This tells a closed or killed app from the X
    dlog('app opened' + (t && t.on && !steps && !routing ? ', the last trip was never ended: app closed, stopped or reloaded during it (trip last saved ' + Math.round((Date.now() - t.at) / 60000) + ' min ago)' : '') + (window.__ybOta ? ', phone mail ' + (mailNative() ? 'yes' : 'no') : ''));
    if (t && t.on && Date.now() - t.at >= RESUME_MS && !steps && !routing) saveTrip(false);   // too old to carry on: said once, not at every opening
    if (t && t.on && Date.now() - t.at < RESUME_MS && okTrip(t) && !steps && !routing && !toPt && !toEl.value.trim() && !stops.length) {
      dlog('trip carried on after a restart, ' + Math.round((Date.now() - t.at) / 1000) + ' s later');
      fillTrip(t, true);
      flash('Carrying on with your trip', false, 5000);
      return;
    }
    idleCard();
    mailTick();                         // v122: was 15 s after opening; an app opened for a moment never got there
  }, 1500);
  // v90: ybmaps://trip?dest=Canal+Walk (or <page>?dest=...): fills To with that text and searches it; you pick the result, the route is
  // only previewed, Start stays yours. Nothing is saved and no money data is in the link.
  function destLink(text) {
    if (!text) { flash('That link has no place', true, 4000); return; }
    if (steps) { flash('Finish or exit the current trip first', true, 4000); return; }
    cancelRouting();
    resetStops();
    fromPt = null; fromEl.value = MY_LOC;
    toPt = null; toEl.value = text;
    search(text, pickTo);
  }
  window.ybTripLink = tripLink;
  setTimeout(function () {      // a link opened in the browser: ?kind=...&stops=...&to=...
    try {
      if (/[?&]dest=/.test(location.search) || (/[?&]stops=/.test(location.search) && /[?&]to=/.test(location.search))) {
        var u = location.href; try { history.replaceState(null, '', location.pathname); } catch (e) { }
        tripLink(u);
      }
    } catch (e) { }
  }, 900);

  function go() {
    clearTimeout(liveTimer); hideGoingCard();
    dropUndo();
    clearPin();
    unlockSpeech();
    var fromText = fromEl.value.trim();
    var toText = toEl.value.trim();
    if (fromText && fromText !== MY_LOC && !fromPt) return search(fromText, pickFrom);
    for (var i = 0; i < stops.length; i++) {
      var st = stops[i], txt = st.input.value.trim();
      if (txt && !st.pt) {
        return search(txt, (function (s) {
          return function (r) {
            s.pt = L.latLng(parseFloat(r.lat), parseFloat(r.lon));
            s.done = false;
            s.input.value = shortName(r);
            go();
          };
        })(st));
      }
    }
    if (!toText) { toEl.focus(); flash('Choose a destination first: type a place, or pick a saved one.', false, 4000); return; }
    if (!toPt) { var gtxt = toText; search(toText, pickTo); if (!googleLink(gtxt) && !splitAreaQuery(gtxt)) goAutoText = gtxt; return; }
    if (steps) dlog('go tapped or place picked during the trip, pickups to do ' + viaList().length);   // v130, log only (30 Dec 17:13: a pickup came in without a new route)
    var start = fromPt || curFix() || roughStart();
    if (!start) { goWhenGps(++tripTok, 60); return; }   // v117: Go before the first fix starts by itself when GPS arrives
    routeFromGps = !fromPt;
    drawRoute(start, toPt, false);
  }

  function useMyLocation() {
    fromPt = null;
    fromEl.value = MY_LOC;
    resultsEl.innerHTML = '';
    if (toPt) go();
  }
  hereEl.addEventListener('click', useMyLocation);
  fromEl.addEventListener('focus', function () { if (fromEl.value === MY_LOC) fromEl.select(); });
  fromEl.addEventListener('input', function () { fromPt = null; endSearch(); dropUndo(); });
  toEl.addEventListener('focus', showNearbyChips);
  toEl.addEventListener('input', function () {
    toPt = null; endSearch(); dropUndo();
    clearTimeout(liveTimer); liveLast = '';
    var t = toEl.value.trim();
    if (liveShown && (t.length < 3 || googleLink(t) || splitAreaQuery(t))) { liveShown = false; if (t.length < 3) showNearbyChips(); else resultsEl.innerHTML = ''; }
    // v27: saved places that match show at once, from the first letter
    if (resultsEl.querySelector('.settings')) { /* Settings sheet open: leave it alone */ }
    else if (!t) { showNearbyChips(); }
    else if (savedMatches(t).length && !googleLink(t)) { resultsEl.innerHTML = ''; appendSavedMatches(t); }
    else if (t.length < 3 && resultsEl.querySelector('.res, .chips, .placerow')) resultsEl.innerHTML = '';
    if (t.length >= 3) liveTimer = setTimeout(function () { if (toEl.value.trim() === t && document.activeElement === toEl) liveSuggest(t, pickTo); }, 400);
  });
  goEl.addEventListener('click', go);
  [fromEl, toEl].forEach(function (el) {
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { el.blur(); go(); } });
  });

  function fmtDur(s) {
    var min = Math.round(s / 60);
    return min >= 60 ? Math.floor(min / 60) + ' h ' + (min % 60) + ' min' : Math.max(1, min) + ' min';
  }
  // ---------- Turn-by-turn ----------
  var navEl = document.getElementById('nav');
  var navIconEl = document.getElementById('nav-icon');
  var navDistEl = document.getElementById('nav-dist');
  var navTextEl = document.getElementById('nav-text');
  var muteEl = document.getElementById('mute');
  var MUTE_KEY = 'yb-maps-muted';
  var muted = false;
  try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch (e) {}
  muteEl.innerHTML = muted ? YB_ICO_VOLOFF : YB_ICO_VOLON;
  var steps = null;     // [{type, modifier, name, lat, lon}] ; steps[0] = depart
  var stepIdx = 1;
  var said = {};        // which announcements were already spoken for stepIdx

  // One message at a time, so a new one does not cut off the one playing. A turn "now" cannot wait: it
  // interrupts anything (unless it is no longer true); an interrupted camera warning, or a message that had
  // barely started, is said again once afterwards (v76).
  // A newer turn also interrupts an older turn or "faster route". `text` may be a function, asked when
  // it is its turn to be spoken (null = no longer true, skip it).
  // v87: the page keeps its own copy of the drive log (times, states, voice and reroute decisions; never coordinates) so Settings
  // can share it. The phone-side log (GPS fixes, service) is still the Log button on the notification.
  function ybLogList() {
    if (ybLog) return ybLog;
    try { ybLog = JSON.parse(localStorage.getItem(YB_LOG_KEY) || '[]'); if (!Array.isArray(ybLog)) ybLog = []; } catch (e) { ybLog = []; }
    return ybLog;
  }
  function ybLogSave() { clearTimeout(ybLogT); ybLogT = null; try { localStorage.setItem(YB_LOG_KEY, JSON.stringify(ybLogList())); } catch (e) {} }
  function ybStamp(d) {
    function p(n, w) { n = String(n); while (n.length < (w || 2)) n = '0' + n; return n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + p(d.getMilliseconds(), 3);
  }
  function ybLogPush(t) {
    var l = ybLogList();
    l.push(ybStamp(new Date()) + ' ' + String(t).slice(0, 600));
    if (l.length > 2500) l.splice(0, l.length - 2500);   // v116: 2500 lines (trip lines every 15 s)
    if (!ybLogT) ybLogT = setTimeout(ybLogSave, 5000);
  }
  function ybLogText() {
    return 'YB Maps app log (this page only: no coordinates, but it has street and place names). Web files ' + (typeof YB_WEB_VER !== 'undefined' ? YB_WEB_VER : '?') + '\nThe phone-side log (GPS fixes, service) is the Log button on the notification.\n' + ybLogList().join('\n');
  }
  // v119: everything new since the last copy, short enough for one paste (Yasin copied 19 parts by hand). Lines that only repeat are left
  // out, trip lines are shortened, and thinned when a long day would still be too much. The full log stays available below it.
  var YB_ONE_CHARS = 20800, YB_SENT_KEY = 'yb-app-log-sent';
  function ybShort(list, every) {
    var out = [], day = '', n = 0, open = -1, lastTrip = '', rough = false;
    list.forEach(function (l) {
      var m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\.\d+ ([\s\S]*)$/.exec(l), t = m ? m[3] : l, x;
      if (!m) return;
      if (/^(Waiting set by|say queued|limit candidate|route answer in|route applied|roads along route: on|cam voice skipped|overpass server \d ok)/.test(t)) return;
      if (/^traffic: 0 stretches/.test(t)) return;
      if (/^rough position/.test(t)) { if (rough) return; rough = true; } else rough = false;      // GPS weak: the first line of each stretch
      if (/^say ended/.test(t)) { open = -1; return; }
      if ((x = /^say (now|turn|cam|info|start|stop|dest|route): ([\s\S]*) \| hidden=(\w+) age=(\d+)ms$/.exec(t))) {
        if (open >= 0 && out[open]) out[open] += ' [CUT]';
        t = '"' + x[2] + '"' + (x[3] === 'true' ? ' (screen off)' : '') + (+x[4] > 2000 ? ' late ' + Math.round(x[4] / 1000) + 's' : '');
        open = -2;
      } else if ((x = /^trip: ([\d.]+) of ([\d.]+) km, (?:under 50|\d+) m off(?: \((\d+) to the line\))?, next (.*?)(?: in (-?\d+) m)?, prev .*?, step (\d+) of (\d+), (\S+) km\/h, GPS \+-(\S+) m, on (.*), limit (.*)$/.exec(t))) {
        var same = x[1] + x[4] + x[8];
        if (same === lastTrip || n++ % every) { lastTrip = same; return; }     // standing still: once
        lastTrip = same;
        t = '~ ' + x[1] + '/' + x[2] + 'km off' + (x[3] || '?') + ' next ' + x[4] + ' ' + (x[5] || '?') + 'm ' + x[6] + '/' + x[7] + ' ' + x[8] + 'kmh gps' + x[9] + ' ' + x[10].replace('an unnamed road', '-') + ' L' + x[11].replace(' (guess)', 'g');
      }
      if (m[1] !== day) { day = m[1]; out.push('== ' + day); }
      out.push(m[2] + ' ' + t);
      if (open === -2) open = out.length - 1;
    });
    return out;
  }
  function ybLogSent() { try { return JSON.parse(localStorage.getItem(YB_SENT_KEY) || 'null') || {}; } catch (e) { return {}; } }
  function ybLogOne() {                 // {text, n, from, to, end} or null when the log is empty
    var l = ybLogList(), s = ybLogSent(), again = s.at && Date.now() - s.at < 1800000;       // tapped again within half an hour: the same start
    if (!l.length) return null;
    var after = String((again ? s.from : s.end) || ''), stamp = function (x) { return x.slice(0, 23); };
    var a = l.filter(function (x) { return stamp(x) > after; }), old = false;
    if (!a.length) { old = true; after = String(s.from || ''); a = l.filter(function (x) { return stamp(x) > after; }); if (!a.length) { after = ''; a = l; } }
    var every = 1, o, t, cut = false;
    do { o = ybShort(a, every); t = o.join('\n'); every *= 2; } while (t.length > YB_ONE_CHARS && every <= 8);
    if (t.length > YB_ONE_CHARS) {         // still too long: the newest lines, under their own date, and say so
      cut = true;
      var k = o.length, size = 12, d = '';
      while (k > 1 && size + o[k - 1].length + 1 <= YB_ONE_CHARS) size += o[--k].length + 1;
      for (var q = k; q >= 0 && !d; q--) if (o[q] && o[q].indexOf('== ') === 0) d = o[q];
      o = o.slice(k); if (o[0] !== d) o.unshift(d);
      t = o.join('\n');
    }
    var f = ybLogWhen(a[0]);
    if (cut) f = ybLogWhen(o[0].slice(3) + ' ' + (o[1] || '').slice(0, 8));
    return { from: after, end: stamp(l[l.length - 1]), n: o.length, old: old, cut: cut, when: f + ' to ' + ybLogWhen(a[a.length - 1]),
      text: 'YB Maps SHORT log, web ' + YB_WEB_VER + ', ' + f + ' to ' + ybLogWhen(a[a.length - 1]) + (cut ? ' (older lines did not fit)' : '') + '\n' + t + '\nEND OF LOG' };
  }
  function ybLogMarkSent(o) { try { localStorage.setItem(YB_SENT_KEY, JSON.stringify({ from: o.from, end: o.end, at: Date.now() })); } catch (e) {} }
  // v120: after a drive the short log goes to Yasin's own mailbox by itself (Cloudflare Worker, route /maps-log), so nobody copies it.
  // Off until his private code is saved in Settings. It never runs while driving, sends every line once, in order, and keeps
  // what did not go out for the next try (signal back, app opened, 5 to 60 minutes).
  var MAIL_URL = 'https://wispy-thunder-bc04.yasin-badaron90.workers.dev/maps-log', MAIL_CODE_KEY = 'yb-maps-log-code', MAIL_ST_KEY = 'yb-app-log-mail', MAIL_Q_KEY = 'yb-app-log-mailq';
  var MAIL_CHARS = 60000, MAIL_IDLE_MS = 300000, MAIL_DAY_MAX = 20, mailBusy = false, mailNext = 0, mailWait = 0, mailWhy = '', wheelsOn = false, wheelsN = 0, mailArrived = 0, mailMem = null, mailHeld = '', mailTried = false, mailDue = false, mailOpen = false;
  function mailCode() { try { return localStorage.getItem(MAIL_CODE_KEY) || ''; } catch (e) { return ''; } }
  function mailSt() {                   // mailMem: kept in memory too, so a full phone storage cannot make it send again
    var o; try { o = JSON.parse(localStorage.getItem(MAIL_ST_KEY) || 'null') || {}; } catch (e) { o = {}; }
    return mailMem ? JSON.parse(JSON.stringify(mailMem)) : o;
  }
  function mailStSave(o) { mailMem = JSON.parse(JSON.stringify(o)); try { localStorage.setItem(MAIL_ST_KEY, JSON.stringify(o)); return true; } catch (e) { return false; } }
  function noteWheels(kmh) {            // one line per drive, with or without a route: this is how a log shows that he drove
    if (Date.now() - lastDroveT > MAIL_IDLE_MS) wheelsOn = false;
    wheelsN = kmh >= 15 ? wheelsN + 1 : 0;                                  // one wild GPS speed is not a drive
    if (wheelsN < 3) return;
    if (Date.now() - mailArrived <= 60000) return;                          // still rolling into the parking is not a new drive
    mailArrived = 0;
    if (!wheelsOn) { wheelsOn = true; dlog('drive started'); }
  }
  function mailFrom() {                 // everything after this is unsent; null = the phone's clock was set back a little: wait
    var end = String(mailSt().end || ''), now = ybStamp(new Date());
    if (end > now) return end < ybStamp(new Date(Date.now() + 86400000)) ? null : '';      // far ahead: the clock was wrong once
    return end;
  }
  function mailLines(end) { var now = ybStamp(new Date()); return ybLogList().filter(function (x) { var k = x.slice(0, 23); return k > end && k <= now; }); }
  function mailDrove(a) { return a.some(function (x) { return / drive started/.test(x); }) || a.filter(function (x) { return / trip: .* ([2-9]\d|1[0-9]\d) km\/h,/.test(x); }).length >= 2; }
  // v122 (28 Dec: a drive mailed nearly two hours after arriving, nothing in the log about why): a drive that has to wait says so, once per reason
  function mailHold(why) {
    if (why === mailHeld) return;
    var end = mailFrom();
    if (end !== null && !mailDrove(mailLines(end))) return;
    mailHeld = why; dlog('log mail held back: ' + why);
  }
  function mailNew() {                  // the oldest unsent lines that fit one mail: {from, end, text, more}, or null when there was no drive
    var end = mailFrom(), l = ybLogList(), n, o, t;
    if (end === null) return null;
    var a = mailLines(end);
    if (!mailDrove(a)) return null;
    var lost = end && l.length >= 2500 && l[0].slice(0, 23) > end;                 // the log keeps 2500 lines
    n = a.length;
    do { o = ybShort(a.slice(0, n), 1); t = o.join('\n'); if (t.length <= MAIL_CHARS) break; n = Math.floor(n * 0.7); } while (n > 1);
    while (n < a.length && a[n].slice(0, 23) === a[n - 1].slice(0, 23)) n++;       // lines of the same moment stay together
    var w = ybLogWhen(a[0]) + ' to ' + ybLogWhen(a[n - 1]);
    return { from: a[0].slice(0, 23), end: a[n - 1].slice(0, 23), when: w, more: n < a.length,
      text: 'YB Maps SHORT log, web ' + YB_WEB_VER + ', ' + w + (n < a.length ? ' (more in the next mail)' : '') + (lost ? ' (older lines were lost: the log was full)' : '') + '\n' + ybShort(a.slice(0, n), 1).join('\n') + '\nEND OF LOG' };
  }
  function mailPost(body) {             // text/plain and the code in the body: no extra permission request, nothing private in the address
    var ctl = typeof AbortController === 'function' ? new AbortController() : null, t = ctl && setTimeout(function () { ctl.abort(); }, 20000);
    function off() { if (t) clearTimeout(t); }
    return fetch(MAIL_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined, cache: 'no-store' })
      .then(function (r) { return r.json().then(function (j) { off(); return { st: r.status, ok: r.ok && !!j && j.maps === 1 && j.ok === true, mine: !!j && j.maps === 1 }; }, function () { off(); return { st: r.status, ok: false, mine: false }; }); },
        function (e) { off(); throw e; });
  }
  function mailFail(why) { mailWhy = why; mailWait = Math.min(3600000, mailWait ? mailWait * 2 : 300000); mailNext = Date.now() + mailWait; dlog('log mail failed: ' + why + ', next try in ' + Math.round(mailWait / 60000) + ' min or when the app is opened'); }
  // v126 (app 2.15 and newer): the phone keeps a copy of the unsent log and mails it by itself when Maps is closed (MailJob.java). In an
  // older app YBStore has no mailKeep and nothing here does anything. All three calls answer at once.
  var mailKept = 0;
  function mailNative() { return !!(window.YBStore && typeof window.YBStore.mailKeep === 'function'); }
  function mailImport() {               // what the phone mailed while Maps was closed. True = it is mailing right now
    if (!mailNative()) return false;
    var o; try { o = JSON.parse(window.YBStore.mailState() || '{}'); } catch (e) { return false; }
    var s = mailSt(), end = String(o.sentEnd || '');
    if (end > String(s.end || '') && end <= ybStamp(new Date())) {
      var day = new Date(+o.sentAt || Date.now()).toDateString();
      s.n = (s.day === day ? s.n || 0 : 0) + 1; s.day = day; s.end = end; s.at = +o.sentAt || Date.now(); s.when = String(o.sentWhen || '');
      mailStSave(s);
      try { localStorage.removeItem(MAIL_Q_KEY); } catch (e) {}
      wheelsOn = false; mailWhy = ''; mailHeld = '';
      dlog('log mailed by the phone while Maps was closed: ' + s.when + ', at ' + ybStamp(new Date(s.at)).slice(11, 16));
    }
    return !!o.busy;
  }
  function mailKeep(now) {              // once a minute while driving, and when the app is hidden or a mail did not go out
    if (!mailNative() || !mailCode() || mailBusy || !mailOpen || (!now && Date.now() - mailKept < 60000)) return;
    mailKept = Date.now();
    try {
      if (mailImport() || mailSt().bad) return;
      var st = mailSt(), o = null;
      try { o = JSON.parse(localStorage.getItem(MAIL_Q_KEY) || 'null'); } catch (e) {}
      if (!o || !o.text || !o.end || o.end <= String(st.end || '')) o = mailNew();      // the waiting mail word for word, or the new lines
      if (!o) return;
      mailGive(o, steps || routing || Date.now() - goWaitAt < 3000 ? 600000 : !mailArrived && Date.now() - lastDroveT < MAIL_IDLE_MS ? MAIL_IDLE_MS : 60000);
    } catch (e) { dlog('log mail: no copy for the phone (' + String(e && e.message).slice(0, 200) + ')'); }
  }
  function mailGive(o, ms) { window.YBStore.mailKeep(JSON.stringify({ code: mailCode(), from: o.from, end: o.end, when: o.when, text: o.text }), o.end, o.when, ms); }
  function mailDropped(end) { try { if (mailNative()) window.YBStore.mailDone(end); } catch (e) {} }
  function mailTick() {
    var code = mailCode();
    if (!code || mailBusy || !mailOpen || !window.__ybOta || Date.now() < mailNext) return;
    if (mailSt().bad) return mailHold('the code is wrong, type it again in Settings');
    if (mailImport()) return mailHold('the phone is mailing it now');
    if (steps || routing) return mailHold('a trip is on');
    if (Date.now() - goWaitAt < 3000) return mailHold('a trip waits for GPS to start');
    if (!mailArrived && Date.now() - lastDroveT < MAIL_IDLE_MS) return mailHold('the car moved less than 5 minutes ago');
    if (navigator.onLine === false) return mailHold('the phone has no signal');
    if (mailFrom() === null) return mailHold('the phone clock was set back');
    var st = mailSt(), day = new Date().toDateString(), n = st.day === day ? st.n || 0 : 0;
    if (n >= MAIL_DAY_MAX) return mailHold('already ' + MAIL_DAY_MAX + ' mails today');
    var o = null;                       // a mail without an answer goes out again exactly as it was: the mail service then knows it is the same one
    try { o = JSON.parse(localStorage.getItem(MAIL_Q_KEY) || 'null'); } catch (e) {}
    if (!o || !o.text || !o.end || o.end <= String(st.end || '')) {
      o = mailNew();
      if (!o) return;
      try { localStorage.setItem(MAIL_Q_KEY, JSON.stringify(o)); } catch (e) { mailFail('phone storage is full'); return; }
      wheelsOn = false;                 // what he drives from here on belongs to the next mail and gets its own "drive started"
    } else if (!mailTried) dlog('log mail: sending again, the last try did not get through');       // the app was closed before the answer came
    try { if (mailNative()) mailGive(o, 60000); } catch (e) {}       // closed before the answer comes: the phone mails exactly this text
    mailTried = true; mailBusy = true;
    mailPost({ code: code, from: o.from, end: o.end, when: o.when, text: o.text }).then(function (r) {
      mailBusy = false;
      var s = mailSt();
      if (r.ok) {
        s.end = o.end; s.at = Date.now(); s.when = o.when; s.day = day; s.n = n + 1;
        mailStSave(s);
        try { localStorage.removeItem(MAIL_Q_KEY); } catch (e) {}
        mailDropped(o.end);
        mailWait = 0; mailWhy = ''; mailHeld = ''; mailNext = Date.now() + (o.more ? 5000 : 60000);
        dlog('log mailed: ' + o.when);
      } else if (r.mine && (r.st === 413 || r.st === 400)) {          // too big: cut it smaller next time, so it never blocks later drives
        try { localStorage.removeItem(MAIL_Q_KEY); } catch (e) {}
        mailDropped('');
        MAIL_CHARS = Math.max(8000, Math.floor(MAIL_CHARS / 2)); mailFail('mail too big');
      } else if (r.mine && r.st === 401) { if (mailCode() === code) { s.bad = 1; mailStSave(s); mailDropped(''); mailWhy = ''; dlog('log mail failed: the code is wrong'); } }       // wrong code: wait for a new one
      else mailFail('server said ' + r.st);
    }, function () { mailBusy = false; mailFail('no signal'); });
  }
  // the first try after arriving: from a timer, or from a GPS fix when the phone holds the timers back (screen off)
  function mailAfter() { if (mailDue && Date.now() - mailArrived >= 4000) { mailDue = false; mailSoon(); } }
  function mailSoon() { mailNext = 0; mailWait = 0; mailTick(); }
  setInterval(mailTick, 30000);
  setTimeout(mailTick, 15000);
  window.addEventListener('online', function () { setTimeout(mailSoon, 3000); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) { mailTick(); mailKeep(true); } else setTimeout(mailSoon, 300); });   // v122: also on leaving the app, it may be closed next
  window.addEventListener('pagehide', function () { mailKeep(true); });
  function mailText() {
    var s = mailSt();
    if (!mailCode()) return 'Off. Your drives stay on this phone until you copy them.';
    if (s.bad) return 'The code is wrong. Type the same code as in Cloudflare.';
    return 'On. ' + (s.at ? 'Last mail: ' + s.when + '.' : 'Nothing mailed yet.') + (mailWhy ? ' Waiting to try again (' + mailWhy + ').' : '');
  }
  var YB_PART_CHARS = 15000;    // v101: a paste of the whole log was cut off somewhere past 25,000 characters
  function ybLogParts() {       // newest part first; lines inside a part stay oldest to newest
    var l = ybLogList(), out = [], end = l.length, size = 0;
    for (var i = l.length - 1; i >= 0; i--) {
      if (size + l[i].length + 1 > YB_PART_CHARS && i + 1 < end) { out.push(l.slice(i + 1, end)); end = i + 1; size = 0; }
      size += l[i].length + 1;
    }
    if (end > 0) out.push(l.slice(0, end));
    return out;
  }
  function ybLogWhen(line) {    // '2026-12-17 15:40:02.001 ...' -> '17 Dec 15:40'
    var m = /^\d{4}-(\d\d)-(\d\d) (\d\d:\d\d)/.exec(line);
    return m ? +m[2] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[1] - 1] + ' ' + m[3] : '?';
  }
  function ybLogPartText(parts, i) {
    var pt = parts[i], n = i + 1;
    return 'YB Maps log, web ' + (typeof YB_WEB_VER !== 'undefined' ? YB_WEB_VER : '?') + '. PART ' + n + ' of ' + parts.length + ' (1 = newest). ' +
      ybLogWhen(pt[0]) + ' to ' + ybLogWhen(pt[pt.length - 1]) + ', ' + pt.length + ' lines.\n' + pt.join('\n') + '\nEND OF PART ' + n + ' (' + pt.length + ' lines)';
  }
  document.addEventListener('visibilitychange', function () {
    if (steps) dlog(document.hidden ? 'app hidden during the trip (screen off or another app)' : 'app in front again');   // v121
    if (document.hidden && ybLogT) ybLogSave();
  });
  window.addEventListener('pagehide', function () { if (ybLogT) ybLogSave(); });
  function ybd(s) { ybLogPush(s); try { if (window.__ybDbg) window.__ybDbg(s); } catch (e) {} }   // Android app only: voice decisions go to the drive log
  function sayWaitMs(kind) {     // Android app: with the screen off a turn may wait 3x longer (its words are checked when it is spoken)
    var w = SAY_WAIT_MS[kind];
    return document.hidden && (kind === 'turn' || kind === 'now' || kind === 'dest') ? w * 3 : w;
  }
  var SAY_RANK = { now: 4, start: 3.5, stop: 3.2, turn: 3, dest: 3, cam: 2, info: 1, route: 0 };   // v86: 'start' = "Route set, about N minutes", said before the first turn
  // longest wait. A camera warning has none: its function checks the camera is still ahead
  var SAY_WAIT_MS = { now: 10000, start: 6000, turn: 10000, dest: 10000, cam: Infinity, stop: 15000, info: 15000, route: 15000 };
  var sayQueue = [], sayNow = null;
  function speak(text, kind, maxWait, noAgain) {   // maxWait: say it only if it can start within this many ms, else skip (it is on screen anyway)
    if (muted || !('speechSynthesis' in window)) return;
    kind = kind || 'info';
    ybd('say queued ' + kind + ' hidden=' + document.hidden);
    var isTurn = kind === 'turn' || kind === 'now';
    if (isTurn || kind === 'route') {                // only the newest turn / route message matters
      sayQueue = sayQueue.filter(function (m) { return isTurn ? m.kind !== 'turn' && m.kind !== 'now' : m.kind !== kind; });
    }
    sayQueue.push({ kind: kind, text: text, at: Date.now(), maxWait: maxWait, noAgain: !!noAgain });
    if (sayNow) {
      var old = sayNow.kind;
      if (Date.now() >= sayNow.deadline) sayDrop();
      else if (isTurn && (old === 'turn' || (old === 'now' && kind === 'now') || old === 'dest' || old === 'route')) sayDrop();   // v129: an early call for the next turn waits for a "now" to finish (it cut "Take exit 15 ... now" 4 s in)
      else if (kind === 'now' && (typeof text !== 'function' || text())) {   // v76: a "now" that is no longer true cuts nothing
        // say the interrupted one again afterwards, once: a camera warning always, anything else only if it had barely started
        // (drivelog_18: "Stop reached, Astron Energy" was cut twice and said 3 times)
        if (!sayNow.again && !sayNow.noAgain && (old === 'cam' || Date.now() - (sayNow.started || 0) < 1500)) {
          sayQueue.push({ kind: old, text: sayNow.text, at: Date.now(), maxWait: sayNow.maxWait, again: true });
        }
        sayDrop();
      }
    }
    sayLater();
  }
  // Pick the next message only once everything from the same GPS update (or reroute) has been added, so
  // nothing starts just to be cut. A promise, not a timer: browsers slow timers down in the background.
  function sayLater() { Promise.resolve().then(sayNext); }
  function sayTimer(m, ms) {      // some phones never report the end: move on after a generous guess
    clearTimeout(m.timer);
    m.deadline = Date.now() + ms;
    m.timer = setTimeout(sayDone.bind(null, m), ms);
  }
  function sayWatch(m, ms, quiet) {   // no end report: move on once the phone says it has gone quiet
    m.watch = setTimeout(function () {
      if (sayNow !== m) return;
      var s = window.speechSynthesis;
      var q = s.speaking === false && s.pending === false ? quiet + 1 : 0;
      if (ms >= 4000 && q >= 3) sayDone(m);        // not in the first 4 s: some voices start late
      else sayWatch(m, ms + 500, q);
    }, 500);
  }
  function sayDrop() {            // forget the message playing now (sayNext's cancel() silences it)
    if (sayNow) { clearTimeout(sayNow.timer); clearTimeout(sayNow.watch); }
    sayNow = null;
  }
  function sayDone(m) {
    if (sayNow !== m) return;
    ybd('say ended ' + m.kind);
    sayDrop();
    sayNext();
  }
  function sayNext() {
    while (!sayNow && !muted && sayQueue.length) {
      var best = 0;
      for (var i = 1; i < sayQueue.length; i++) {
        if (SAY_RANK[sayQueue[i].kind] > SAY_RANK[sayQueue[best].kind]) best = i;
      }
      var m = sayQueue.splice(best, 1)[0];
      if (Date.now() - m.at > (m.maxWait || sayWaitMs(m.kind))) { ybd('say DROPPED (waited too long) ' + m.kind + ' age=' + (Date.now() - m.at) + 'ms hidden=' + document.hidden); continue; }
      var words = typeof m.text === 'function' ? m.text() : m.text;
      if (!words) { ybd('say SKIPPED (no longer true) ' + m.kind + ' hidden=' + document.hidden); continue; }
      try {
        var u = new SpeechSynthesisUtterance(words);
        u.lang = 'en-ZA';
        u.onend = u.onerror = sayDone.bind(null, m);
        u.onstart = function (msg, len) {           // the voice can start late: time it from here
          if (sayNow === msg) sayTimer(msg, 4000 + len * 150);
        }.bind(null, m, words.length);
        sayTimer(m, 4000 + words.length * 150);
        m.u = u;                  // keep a reference, or Chrome may never fire onend
        m.started = Date.now();
        sayNow = m;
        ybd('say ' + m.kind + ': ' + words + ' | hidden=' + document.hidden + ' age=' + (Date.now() - m.at) + 'ms');
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
        sayWatch(m, 500, 0);
      } catch (e) { sayDrop(); }
    }
  }
  function hush(kinds) {          // stop and forget these kinds of message (no list = everything)
    sayQueue = sayQueue.filter(function (m) { return kinds && kinds.indexOf(m.kind) < 0; });
    if (!kinds || (sayNow && kinds.indexOf(sayNow.kind) >= 0)) {
      sayDrop();
      try { window.speechSynthesis.cancel(); } catch (e) {}
      sayLater();
    }
  }
  function sayAgain() {   // a turn still playing or waiting is about to be dropped: let it be said again (Undo, unmute)
    var cut = (sayNow ? [sayNow] : []).concat(sayQueue).some(function (m) { return m.kind === 'now' || m.kind === 'turn' || m.kind === 'dest'; });
    if (cut) { delete said.near; delete said.far; delete said.mid; delete said.long; delete said.lastD; }
  }
  function unlockSpeech() {   // phones only allow speech after a tap
    if (!('speechSynthesis' in window)) return;
    try { var u = new SpeechSynthesisUtterance(' '); u.volume = 0; window.speechSynthesis.speak(u); } catch (e) {}
  }
  muteEl.addEventListener('click', function () {
    muted = !muted;
    muteEl.innerHTML = muted ? YB_ICO_VOLOFF : YB_ICO_VOLON;
    try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) {}
    if (muted) { dlog('voice off (button)'); sayAgain(); hush(); }   // v130: the log only had "Voice on"
    else { unlockSpeech(); speak('Voice on', 'info', undefined, true); }   // v112: if a turn cuts it, it is not said again 5 s later (24 Dec 12:56)
  });

  function turnWord(mod) {
    switch (mod) {
      case 'left': return 'left';
      case 'right': return 'right';
      case 'slight left': return 'slightly left';
      case 'slight right': return 'slightly right';
      case 'sharp left': return 'sharp left';
      case 'sharp right': return 'sharp right';
      case 'uturn': return 'around';
      default: return '';
    }
  }
  function turnIcon(st) {
    if (st.type === 'arrive') return '⚑';
    if (st.type === 'stop') return '📍';
    if (st.type === 'roundabout' || st.type === 'rotary' || st.type === 'roundabout turn') return '⟳';
    switch (st.modifier) {
      case 'left': return '←';
      case 'right': return '→';
      case 'slight left': return '↖';
      case 'slight right': return '↗';
      case 'sharp left': return '↰';
      case 'sharp right': return '↱';
      case 'uturn': return '↩';
      default: return '↑';
    }
  }
  // v117 (26 Dec log, N1 to Century City: "Take exit 10 onto the N1" while leaving the N1): at an exit TomTom's road number can still be
  // the freeway being left. Such an exit, and the forks on its ramp, say the street (or the signboard) instead of that number.
  function markLeaving(list) {
    var cur = '', left = '', name = '';
    list.forEach(function (s) {
      var round = s.type === 'roundabout' || s.type === 'rotary';
      if (s.exitNo && !round && s.road && s.road === cur) { s.leaves = true; left = s.road; }
      else if (left && s.type === 'fork' && s.road === left) s.leaves = true;
      else if (s.type !== 'stop') left = '';
      if (s.leaves && s.name && s.name === name) s.same = true;   // v119: "Take exit 11 onto Settlers Way" while on Settlers Way
      if (s.road) cur = s.road;
      if (s.name) name = s.name;
    });
  }
  // "turn left onto Main Road"
  function stepPhrase(st) {
    var onto = st.name ? ' onto ' + st.name : '';
    var w = turnWord(st.modifier);
    if (st.type === 'arrive') return 'Your destination';
    if (st.type === 'stop') return 'Stop at ' + (st.name || 'your stop');
    if (st.type === 'roundabout' || st.type === 'rotary') {
      return 'Take the ' + (st.exit ? ordinal(st.exit) + ' exit' : 'exit') + ' at the roundabout' + onto;
    }
    // v79h: a freeway exit says its number, a fork on a numbered road says the road ("Take exit 11 onto the M17", "Keep left onto the M17")
    var tgt = st.road ? ' onto the ' + st.road : st.name ? ' onto ' + st.name : '';
    if (st.leaves) tgt = st.name && st.name !== st.road && !st.same ? ' onto ' + st.name : st.sign && st.sign !== st.road ? ' towards ' + st.sign : '';   // v117
    if (st.exitNo && st.type !== 'roundabout' && st.type !== 'rotary') return 'Take exit ' + st.exitNo + tgt;
    if (st.type === 'fork') return 'Keep ' + (w || 'straight') + tgt;
    if (st.modifier === 'uturn') return 'Make a U-turn';
    if (st.type === 'continue' || st.type === 'new name' || !w || st.modifier === 'straight') {
      return 'Continue straight' + onto;
    }
    return 'Turn ' + w + onto;
  }
  function ordinal(n) {
    return ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'][n] || (n + 'th');
  }
  function fmtDist(m) {
    if (m >= 1000) return (m / 1000).toFixed(1) + ' km';
    return (Math.round(m / 10) * 10) + ' m';
  }
  function spokenDist(m) {
    if (m >= 950) { var k = Math.round(m / 100) / 10; return k === 1 ? '1 kilometre' : k + ' kilometres'; }
    return (m >= 150 ? Math.round(m / 50) * 50 : Math.round(m / 10) * 10) + ' metres';
  }

  // v86: Android app only (native-bridge sets window.__ybGps). 3 minutes after the route ends, if the screen is off and no
  // route is on and the car is not moving, the GPS service is stopped when the app is not visible (screen off or another app in front;
  // drivelog_29: it ran 45+ minutes after arriving). It starts again when the app is opened or a route is set.
  var gpsRestT = null;
  function gpsRestArm() {
    if (!window.__ybGps) return;
    clearTimeout(gpsRestT);
    gpsRestT = setTimeout(function chk() {
      if (steps || routePts || routeOpts.length) return;     // a route is on, or being rebuilt
      if (lastKmh != null && lastKmh >= 5 && Date.now() - lastFixT < 15000) { gpsRestT = setTimeout(chk, 60000); return; }   // driving: keep the voice
      if (document.hidden) { dlog('GPS rest: stopping the GPS service'); window.__ybGps.stop(); return; }
      gpsRestT = setTimeout(chk, 60000);
    }, 180000);
  }
  document.addEventListener('visibilitychange', function () {
    if (!window.__ybGps) return;
    if (document.hidden) { if (!steps && !routePts) gpsRestArm(); }
    else { clearTimeout(gpsRestT); window.__ybGps.start(); }
  });
  function navStart(rt, noUpdate) {
    clearTimeout(gpsRestT); if (window.__ybGps) window.__ybGps.start();     // v86
    steps = null;
    drawNames(true);
    if (!routeFromGps || !rt.legs) { navEl.classList.add('hidden'); document.getElementById('nav-then').classList.add('hidden'); return; }
    var list = [];
    rt.legs.forEach(function (leg) {
      (leg.steps || []).forEach(function (s) {
        if (!s.maneuver || !s.maneuver.location) return;
        list.push({
          type: s.maneuver.type,
          modifier: s.maneuver.modifier,
          exit: s.maneuver.exit,
          exitNo: s.maneuver.exitNo || '',
          sign: s.maneuver.sign || '',
          road: s.road || '',
          name: s.name || '',
          lat: s.maneuver.location[1],
          lon: s.maneuver.location[0]
        });
      });
    });
    // stops: a leg end is a stop, not the destination; later legs need no "depart"
    list = list.filter(function (s, i) { return !(i > 0 && s.type === 'depart'); });
    markLeaving(list);
    var vi = 0;
    list.forEach(function (s, i) {
      if (s.type === 'arrive' && i < list.length - 1) {
        s.type = 'stop';
        s.ref = routeViaS[vi] || null;
        s.name = s.ref ? s.ref.input.value.trim() : '';
        vi++;
      }
    });
    if (list.length < 2) { navEl.classList.add('hidden'); document.getElementById('nav-then').classList.add('hidden'); return; }
    steps = list;
    stepIdx = 1;
    said = {};
    navEl.classList.remove('hidden');
    navRender(null);
    if (lastLatLng && !noUpdate) navUpdate(lastLatLng.lat, lastLatLng.lng);
  }
  function navReset(arrived) {
    steps = null;
    drawNames(true);
    gpsGone = false; navEl.classList.remove('stale');
    navEl.classList.add('hidden'); document.getElementById('nav-then').classList.add('hidden');
    if (arrived) {          // on arrival the message playing is left to finish; waiting route news is now old
      sayQueue = sayQueue.filter(function (m) { return m.kind !== 'route' && m.kind !== 'start'; });
      return;
    }
    sayAgain();
    hush(['now', 'turn', 'dest', 'route', 'start']);   // a camera warning or "stop reached" carries on
  }
  function navRender(d) {
    var st = steps[stepIdx];
    navIconEl.textContent = turnIcon(st);
    navDistEl.textContent = d == null ? '' : (st.type === 'arrive' ? fmtDist(d) : fmtDist(d));
    navTextEl.textContent = stepPhrase(st);
    drawNames();
    var nx = st.type === 'arrive' ? null : steps[stepIdx + 1];
    var thenEl = document.getElementById('nav-then');
    thenEl.textContent = nx && nx.type !== 'stop' ? 'Then ' + turnIcon(nx) : '';
    thenEl.classList.toggle('hidden', !thenEl.textContent);
  }
  // v117: metres to a step along the road, not as the crow flies ("In 250 metres" was said with 392 m to drive, 26 Dec 07:19).
  // Falls back to the straight line when the car is off the route line or the two do not fit together (a route that loops).
  function roadLeft(st, lat, lon, d) {
    var a = stepAlong(st), car = a == null ? null : carOnRoute(lat, lon);
    if (!car || car.off > 40) return d;
    var m = a - car.along;
    return m >= d * 0.9 - 30 && m <= d * 4 + 300 ? Math.max(m, 0) : d;
  }
  // v117: a fix this rough (basement parking) cannot tell which turn the car is at: no turn is passed or called on it
  var WEAK_ACC_M = 75, wasWeak = false;
  // the route runs the way the car is heading there (false on the opposite carriageway of a divided road)
  function runsAlong(seg) {
    var a = routePts && routePts[seg], b = routePts && routePts[seg + 1];
    return !!(a && b) && lastKmh != null && lastKmh >= 10 && angDiff(bearing({ lat: a.lat, lng: a.lon }, { lat: b.lat, lng: b.lon }), heading) <= 60;
  }
  // v117: GPS weak or gone (tunnel, high buildings, garage): the turn call still comes, timed from the last good fix, and the driver is
  // told once. Before: total silence and a frozen banner.
  var good = null, gpsGone = false, gpsGoneAt = 0, GONE_MS = 10000, BLIND_MS = 15000, blindSaid = -1, goneSaid = false;   // good = {t, v, idx, gen, d}: the last good fix on this route
  function navBlind() {
    if (!steps || !routePts || !good || good.gen !== routeGen) return;
    var dt = Date.now() - good.t, st = steps[stepIdx];
    if (dt < 2500 || good.v < 4 || dt > 60000) return;                     // was not driving: parked, or walking away from the car
    if (stepIdx === good.idx && st && st.type !== 'arrive' && !said.near && dt < BLIND_MS && !muted &&
        good.d - good.v * dt / 1000 < Math.max(100, Math.min(170, good.v * 5))) {
      said.near = said.far = said.mid = said.long = true; blindSaid = stepIdx;
      dlog('turn called from the last good fix, ' + Math.round(dt / 1000) + ' s old');
      sayStep(st, 'near', stepPhrase(st) + ' now');
    }
    if (dt > GONE_MS && !gpsGone && toPt && lastGoodLL && distM(lastGoodLL.lat, lastGoodLL.lon, toPt.lat, toPt.lng) > 300) {   // not in the garage at the end of the trip
      gpsGone = true; gpsGoneAt = Date.now();
      navEl.classList.add('stale');
      goneSaid = !muted;
      speak('GPS signal lost', 'info');
    }
  }
  var lastGoodLL = null;
  function navSeen(lat, lon, acc) {      // called for every real fix, after navUpdate
    if (acc > WEAK_ACC_M) { if (lastKmh != null && lastKmh < 10) good = null; return; }   // standing (robot, queue): nothing to work out from the last speed
    lastGoodLL = { lat: lat, lon: lon };
    if (gpsGone) {
      gpsGone = false; navEl.classList.remove('stale');
      if (steps && goneSaid && Date.now() - gpsGoneAt > 10000) speak('GPS is back', 'info', 8000);
    }
    var st = steps && steps[stepIdx];
    good = st ? { t: Date.now(), v: (lastKmh || 0) / 3.6, idx: stepIdx, gen: routeGen, d: roadLeft(st, lat, lon, distM(lat, lon, st.lat, st.lon)) } : null;
    if (blindSaid >= 0) { if (good && stepIdx === blindSaid && good.d > 150) said = {}; blindSaid = -1; }   // the car had stood still: the real calls must still come
  }
  setInterval(navBlind, 1000);
  // v119 (26 Dec 20:02 to 20:11, v118): the car joined the route past its first turn (asked in a parking area on a rough fix), the turn was
  // never "passed", and the app waited for it in silence for 9 km. A turn 60 m or more behind on the route line, three fixes running, is skipped.
  var behindN = 0;
  function behindCheck(lat, lon) {
    var st = steps[stepIdx], al = st.type === 'arrive' || st.type === 'stop' ? null : stepAlong(st), car = al == null ? null : carOnRoute(lat, lon);
    if (!car || car.off > 25 || car.along - al < 60 || !runsAlong(car.seg)) { behindN = 0; return; }
    if (++behindN < 3) return;
    behindN = 0;
    var was = stepIdx;
    skipTurnsBehind(lat, lon);
    if (stepIdx !== was) dlog('turns behind the car skipped: ' + (stepIdx - was) + ', next ' + stepWords(steps[stepIdx]));
  }
  var standStart = false;   // v131: a new route was set while the car stood, and it has not moved yet
  function navUpdate(lat, lon) {
    if (!steps || stepIdx >= steps.length) return;
    if (lastAccM > WEAK_ACC_M) { wasWeak = true; navRender(roadLeft(steps[stepIdx], lat, lon, distM(lat, lon, steps[stepIdx].lat, steps[stepIdx].lon))); return; }
    if (good && Date.now() - good.t > 5000) wasWeak = true;   // no good fix for a while (tunnel): turns may have gone by
    if (wasWeak) {   // back to a good fix: catch up on turns driven meanwhile, once the car is really back at the line
      var wc = carOnRoute(lat, lon);
      if (wc && wc.off <= 60 && runsAlong(wc.seg)) { wasWeak = false; skipTurnsBehind(lat, lon); }
    }
    behindCheck(lat, lon);
    var st = steps[stepIdx];
    var d = distM(lat, lon, st.lat, st.lon);
    var isLast = st.type === 'arrive';
    // reached this manoeuvre: move on (a stop also counts as done once we drive past it)
    var reached = false;
    if (!isLast) {
      if (st.type === 'stop') {
        if (st._min == null || d < st._min) st._min = d;
        reached = d < 40 || (st._min < 150 && d > st._min + 80) || !!(st.ref && st.ref.done);   // v76: already counted reached (markStopDone)
      } else {
        reached = d < 25;
        // v117: driven past it more than 25 m to the side (a wide interchange): was close ahead, now behind on the route line
        // Two fixes in a row, getting further away and running along the route there: never the other carriageway, never a U-turn (Odin's fresh critic).
        var al = stepAlong(st), car = !reached && st.modifier !== 'uturn' && al != null ? carOnRoute(lat, lon) : null;
        if (car && car.off <= 20 && runsAlong(car.seg)) {
          if (al - car.along >= 0) { st._near = al - car.along < 150; st._beh = 0; }
          else if (st._near && car.along - al > 20 && car.along - al < 300 && st._ld != null && d > st._ld) reached = (st._beh = (st._beh || 0) + 1) >= 2;
        } else st._beh = 0;
        st._ld = d;
      }
    }
    if (reached) {
      if (st.type === 'stop' && (d < 40 || st._min < 100)) markStopDone(st.ref);  // drove past but never got close: leave it on the list
      dlog('step passed: ' + stepWords(st) + ', ' + Math.round(d) + ' m from it, step ' + stepIdx + ' of ' + (steps.length - 1) + ', ' + (lastKmh != null ? Math.round(lastKmh) : '?') + ' km/h');   // v116
      stepIdx++;
      said = {};
      st = steps[stepIdx];
      d = distM(lat, lon, st.lat, st.lon);
      isLast = st.type === 'arrive';
    }
    var line = d;
    d = roadLeft(st, lat, lon, d);
    navRender(d);
    if (isLast) {
      if (line < 120 && !said.far && !muted) { said.far = true; sayStep(st, 'ahead', 'Your destination is ahead'); }
      return;
    }
    var phrase = stepPhrase(st), early = phrase;
    // v117: a second turn within 150 m is said in the early call ("In 200 metres, turn left onto Main Road, then turn right"), so there is time to pick the lane
    var nx = steps[stepIdx + 1], g0 = stepAlong(st), g1 = nx ? stepAlong(nx) : null;
    if (st.type !== 'stop' && nx && nx.type !== 'arrive' && nx.type !== 'stop' && g0 != null && g1 != null && g1 > g0 && g1 - g0 <= 150) {
      var bare = stepPhrase({ type: nx.type, modifier: nx.modifier, exit: nx.exit });
      early += ', then ' + bare.charAt(0).toLowerCase() + bare.slice(1);
    }
    if (muted) return;
    if (onFoot()) { var fc = carOnRoute(lat, lon); if (!fc || fc.off > 40) return; }   // v119: walked away from the car
    // v79j: calls at about 1 km (freeway speed), 350 m, 200 m and "now", each once; a call is skipped when the one before it was
    // too close in distance to be worth saying again ("In 350 metres" then "In 200 metres" is fine, "In 260" then "In 200" is not)
    // v117 (24 Dec, five freeway turns: "In 350 metres, take ex-" cut by "In 200 metres" 5 to 7 s later): the first call and "now" come
    // earlier at speed (18 s and 5 s before the turn), and the middle call only when there is time to finish both calls around it
    var v = (lastKmh || 0) / 3.6, nearAt = Math.max(100, Math.min(170, v * 5)), farAt = Math.max(350, Math.min(650, v * 18));
    if (standStart && ((lastKmh || 0) >= 5 || !routeStartPt || distM(lat, lon, routeStartPt.lat, routeStartPt.lng) > 15)) standStart = false;   // or 15 m from where he stood: creeping, or a phone that gives no speed (Odin)
    if (d < nearAt && standStart) return;   // v131 (31 Dec 17:58): "Turn right now" was said a minute before he drove off, and not again. It comes when the car rolls.
    if (d < nearAt && !said.near) {
      said.near = said.far = said.mid = said.long = true;
      sayStep(st, 'near', phrase + ' now');
    } else if (d < 230 && d >= nearAt && !said.mid) {
      said.mid = said.far = said.long = true;
      // v100: under 150 m with no call yet (a turn right after the last one) "In 120 metres" was cut off by "now" 2 s later
      if (d >= 150 && !(said.lastD && said.lastD < 300) && (d - nearAt) / Math.max(v, 1) >= (said.at ? 6 : 4) && !(said.at && Date.now() - said.at < 8000)) sayStep(st, 'far', early);
      said.lastD = d;
    } else if (d < farAt && d >= 230 && !said.far) {
      said.far = said.long = true;
      said.lastD = d;
      sayStep(st, 'far', early);
    } else if (d < 1100 && d >= 750 && !said.long && (lastKmh || 0) >= 80) {
      said.long = true;
      said.lastD = d;
      sayStep(st, 'far', early);
    }
  }
  // A turn message may have to wait, so it is checked (and its distance worked out) when spoken
  function sayStep(st, when, phrase) {
    var mine = said, t0 = Date.now();
    speak(function () {
      if (!steps || steps[stepIdx] !== st) return null;      // already past it, or the route changed
      if (st.type === 'stop' && st.ref && st.ref.done) return null;   // v72: the stop was already counted reached (within 50 m): no "Stop at X now" after "Stop reached"
      if (when !== 'far') return phrase;
      var d = roadLeft(st, lastLatLng.lat, lastLatLng.lng, distM(lastLatLng.lat, lastLatLng.lng, st.lat, st.lon));
      if (d >= 100) mine.at = Date.now();
      if (d < 100 || (Date.now() - t0 > 1500 && d < Math.max(100, Math.min(170, (lastKmh || 0) / 3.6 * 5)) + (lastKmh || 0) / 3.6 * 4)) return null;   // too close now: the "now" message covers it (v130: after a wait, also when "now" would cut it at once)
      return 'In ' + spokenDist(d) + ', ' + phrase.charAt(0).toLowerCase() + phrase.slice(1);
    }, when === 'near' ? 'now' : when === 'ahead' ? 'dest' : 'turn');   // 'dest' waits: it never cuts a turn
  }

  var keepTraffic = false;        // set while a new route replaces the old one (no tile flicker)
  var keepResults = false;        // set while rerouting: leave an open search or panel alone
  function clearRoute(arrived) {
    routeGen++;
    if (!keepResults) dropClear();   // a reroute keeps the drop-off (dropTick finds it again on the new line)
    cancelCheck();
    if (routeLine && routeLine._extra) map.removeLayer(routeLine._extra);
    [routeLine, endMarker, startMarker].forEach(function (l) { if (l) map.removeLayer(l); });
    routeLine = endMarker = startMarker = null;
    routeOpts = [];
    routePts = null;
    offSince = 0; endT = 0;
    armed = false; fastReset();
    navReset(arrived === true);
    if (arrived === true) { mailArrived = Date.now(); mailDue = true; setTimeout(mailAfter, 4100); }   // v120, v122: at the destination the log goes out at once (4 s: "You have arrived" is in it), before he closes the app
    gpsRestArm();     // v86
    tripEl.classList.add('hidden');
    if (!keepResults) resultsEl.innerHTML = '';
    if (!keepTraffic) { saveTrip(false); wayRec = null; waysPaused = false; editingTrip = false; syncBarMode(); updateTrafficUi(); applyRotation(); }
  }

  var routeCtl = null;

  // Ask the route servers in turn (each gets 10 s). Returns the first good route.
  function fetchOsrm(a, b, signal, via, hdg) {
    var pts = [a].concat(via || [], [b]);
    var tail = pts.map(function (p) { return p.lng + ',' + p.lat; }).join(';') +
      '?overview=full&geometries=geojson&steps=true';
    // a reroute says which way the car is going: one entry per point, only the first filled in
    var dir = hdg == null ? '' : '&bearings=' + hdg + ',60' + new Array(pts.length).join(';');
    var lastErr = 'no answer';
    function tryServer(i) {
      if (i >= OSRM_SERVERS.length) return Promise.reject(new Error(lastErr));
      var ask = function (extra) { return fetchJson(OSRM_SERVERS[i] + tail + extra, 10000, { signal: signal }); };
      return ask(dir)
        .catch(function (err) {   // 400: no road in that direction here. Ask the same server once without it
          if (!dir || err.status !== 400 || signal.aborted) throw err;
          return ask('');
        })
        .then(function (data) {
          if (data.code !== 'Ok' || !data.routes || !data.routes.length) {
            throw new Error(data.code || 'no route');
          }
          var r0 = data.routes[0];
          r0.delay = 0;
          return r0;
        })
        .catch(function (err) {
          if (signal.aborted) throw err;
          lastErr = (err && err.name === 'AbortError') ? 'timed out' : (err && err.message) || 'failed';
          return tryServer(i + 1);
        });
    }
    return tryServer(0);
  }

  // ---------- TomTom routing: live traffic, fastest route ----------
  function mapTT(i) {
    var m = i.maneuver, t = i.instructionType, p = i.point;
    if (p && (t === 'LOCATION_WAYPOINT' || m === 'WAYPOINT_REACHED')) {
      return { maneuver: { type: 'arrive', location: [p.longitude, p.latitude] }, name: '' };
    }
    if (!p || t === 'DIRECTION_INFO') return null;
    var ang = i.turnAngleInDecimalDegrees || 0;
    var side = ang < -10 ? 'left' : ang > 10 ? 'right' : 'straight';
    var o = { type: 'turn', modifier: 'straight', exit: i.roundaboutExitNumber, exitNo: i.exitNumber ? String(i.exitNumber).trim() : '', sign: i.signpostText ? String(i.signpostText).split(/[\/,;]/)[0].trim() : '', location: [p.longitude, p.latitude] };
    switch (m) {
      case 'DEPART': o.type = 'depart'; break;
      case 'ARRIVE': case 'ARRIVE_LEFT': case 'ARRIVE_RIGHT': o.type = 'arrive'; break;
      case 'TURN_LEFT': o.modifier = 'left'; break;
      case 'TURN_RIGHT': o.modifier = 'right'; break;
      case 'SHARP_LEFT': o.modifier = 'sharp left'; break;
      case 'SHARP_RIGHT': o.modifier = 'sharp right'; break;
      case 'BEAR_LEFT': o.modifier = 'slight left'; break;
      case 'BEAR_RIGHT': o.modifier = 'slight right'; break;
      case 'KEEP_LEFT': o.type = 'fork'; o.modifier = 'left'; break;
      case 'KEEP_RIGHT': o.type = 'fork'; o.modifier = 'right'; break;
      case 'MAKE_UTURN': case 'TRY_MAKE_UTURN': o.modifier = 'uturn'; break;
      case 'ROUNDABOUT_CROSS': case 'ROUNDABOUT_RIGHT': case 'ROUNDABOUT_LEFT': case 'ROUNDABOUT_BACK':
        o.type = 'roundabout'; o.modifier = side; break;
      case 'MOTORWAY_EXIT_LEFT': o.type = 'fork'; o.modifier = 'left'; break;
      case 'MOTORWAY_EXIT_RIGHT': o.type = 'fork'; o.modifier = 'right'; break;
      case 'ENTER_MOTORWAY': case 'ENTER_FREEWAY': case 'ENTER_HIGHWAY': case 'TAKE_EXIT':
      case 'ENTRANCE_RAMP': case 'SWITCH_PARALLEL_ROAD': case 'SWITCH_MAIN_ROAD':
        o.type = 'fork'; o.modifier = side; break;
      default: return null; // straight on / follow the road: nothing to announce
    }
    var name = i.street || (i.roadNumbers && i.roadNumbers[0]) || '';
    return { maneuver: o, name: name, road: (i.roadNumbers && i.roadNumbers[0]) || '' };
  }

  // TomTom answer -> same shape the OSRM route has, so drawing + voice are shared
  // v105: what TomTom said about traffic on a route, one line in the drive log (no coordinates), at most one per 20 s
  var lastTLog = 0;
  function dash(v) { return v == null ? '-' : v; }
  function trafficLog(n, mc, drawn, sm) {
    var now = Date.now();
    if (now - lastTLog < 20000) return;
    lastTLog = now;
    try {
      ybd('traffic: ' + n + ' stretches (unknown ' + mc[0] + ', minor ' + mc[1] + ', moderate ' + mc[2] + ', major ' + mc[3] + ', closed ' + mc[4] + '), drawn ' + drawn +
        ', delay ' + (sm.trafficDelayInSeconds || 0) + ' s, time ' + dash(sm.travelTimeInSeconds) + ' s, no traffic ' + dash(sm.noTrafficTravelTimeInSeconds) +
        ' s, history ' + dash(sm.historicTrafficTravelTimeInSeconds) + ' s, live ' + dash(sm.liveTrafficIncidentsTravelTimeInSeconds) + ' s, ' + dash(sm.lengthInMeters) + ' m' +
        (n === 0 ? ' (normal)' : ''));   // v111
    } catch (e) {}
  }
  function fromTomTom(r) {
    var coords = [];
    (r.legs || []).forEach(function (l) {
      (l.points || []).forEach(function (p) { coords.push([p.longitude, p.latitude]); });
    });
    var steps = [];
    ((r.guidance && r.guidance.instructions) || []).forEach(function (i) {
      var st = mapTT(i);
      if (st) steps.push(st);
    });
    if (coords.length && (!steps.length || steps[0].maneuver.type !== 'depart')) {
      steps.unshift({ maneuver: { type: 'depart', location: coords[0] }, name: '' });
    }
    if (coords.length && steps[steps.length - 1].maneuver.type !== 'arrive') {
      steps.push({ maneuver: { type: 'arrive', location: coords[coords.length - 1] }, name: '' });
    }
    var tsec = [], secAll = 0, mc = [0, 0, 0, 0, 0];
    (r.sections || []).forEach(function (x) {
      if (x.sectionType !== 'TRAFFIC') return;
      secAll++;
      var mg = x.magnitudeOfDelay || 0;
      if (mg >= 0 && mg <= 4) mc[mg]++;
      // v105: a jam TomTom gives no delay size for (unknown, 0) is drawn too (it was dropped before)
      if (mg > 0 || x.simpleCategory === 'JAM') tsec.push({ s: x.startPointIndex, e: x.endPointIndex, mag: mg });
    });
    var sm = r.summary || {};
    trafficLog(secAll, mc, tsec.length, sm);
    return {
      tsec: tsec,            // jam stretches along the route (TomTom only); [] = flowing
      geometry: { coordinates: coords },
      distance: sm.lengthInMeters,
      duration: sm.travelTimeInSeconds,
      delay: sm.trafficDelayInSeconds || 0,
      legs: [{ steps: steps }]
    };
  }

  // ---------- v118: your usual roads ----------
  // Every leg (start to pickup, pickup to destination) where the driver left the suggested route is kept as the road really driven, on
  // this phone only ('yb-maps-ways'). When two such drives to the same place share their last stretch, and the driver's own turn is in
  // it, that stretch is "usual": the next route to that place is asked from TomTom along it (supportingPoints), so it still has live
  // traffic and directions. The quicker route is used instead when the usual one costs too much time, is closed, or anything looks odd.
  var WAYS_KEY = 'yb-maps-ways', WAYS_OFF_KEY = 'yb-maps-ways-off', WAY_END_M = 150, WAY_NEAR_M = 40, WAYS_MAX = 60, WAYS_PER_END = 8;
  var wayRec = null, waysPaused = false, waysCache = { raw: null, list: [] };
  function waysOn() { try { return localStorage.getItem(WAYS_OFF_KEY) !== '1'; } catch (e) { return true; } }
  function encPts(pts) {                 // Google polyline text, 1e-5 degrees
    var out = '', la = 0, lo = 0;
    function put(v) { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); }
    pts.forEach(function (p) { var a = Math.round(p.lat * 1e5), o = Math.round(p.lon * 1e5); put(a - la); put(o - lo); la = a; lo = o; });
    return out;
  }
  function decPts(t) {
    var i = 0, la = 0, lo = 0, out = [];
    function get() { var b, sh = 0, v = 0; do { b = t.charCodeAt(i++) - 63; if (!(b >= 0)) throw new Error('bad way'); v |= (b & 31) << sh; sh += 5; } while (b >= 32); return v & 1 ? ~(v >> 1) : v >> 1; }
    while (i < t.length) { la += get(); lo += get(); out.push({ lat: la / 1e5, lon: lo / 1e5 }); }
    return out;
  }
  function wayLine(pts) { return lineOf(pts.map(function (p) { return [p.lon, p.lat]; })); }
  function thinPts(pts, tol) {           // drops points that lie on the line between their neighbours
    if (pts.length < 3) return pts.slice();
    var keep = [0], st = [[0, pts.length - 1]], mark = {};
    while (st.length) {
      var s = st.pop(), m = 0, k = -1;
      for (var i = s[0] + 1; i < s[1]; i++) { var d = distToSegM(pts[i], pts[s[0]], pts[s[1]]); if (d > m) { m = d; k = i; } }
      if (m > tol) { mark[k] = 1; st.push([s[0], k], [k, s[1]]); }
    }
    for (var j = 1; j < pts.length - 1; j++) if (mark[j]) keep.push(j);
    keep.push(pts.length - 1);
    return keep.map(function (x) { return pts[x]; });
  }
  function pointAt(line, m) {
    var i = 0; while (i < line.pts.length - 2 && line.cum[i + 1] < m) i++;
    var len = line.cum[i + 1] - line.cum[i], t = len ? Math.max(0, Math.min(1, (m - line.cum[i]) / len)) : 0, a = line.pts[i], b = line.pts[i + 1];
    return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, seg: i };
  }
  function lineLen(l) { return l.cum[l.cum.length - 1]; }
  function segBrg(l, i) { return bearing({ lat: l.pts[i].lat, lng: l.pts[i].lon }, { lat: l.pts[i + 1].lat, lng: l.pts[i + 1].lon }); }
  function apart(a, b, tol) {            // metres of line a that are not at line b
    var n = 0;
    for (var m = 0; m <= lineLen(a); m += 25) { var p = pointAt(a, m), q = projectOn(b.pts, b.cum, p.lat, p.lon, 0); if (!q || q.off > tol) n += 25; }
    return n;
  }
  function waysList() {
    var raw = null; try { raw = localStorage.getItem(WAYS_KEY); } catch (e) {}
    if (raw === waysCache.raw) return waysCache.list;
    var l = []; try { l = JSON.parse(raw || '[]'); } catch (e) {}
    waysCache = { raw: raw, list: (Array.isArray(l) ? l : []).map(function (x) {
      try { var pts = decPts(String(x.p)); return pts.length > 1 && isFinite(x.e[0]) && isFinite(x.e[1]) && Array.isArray(x.d) ? { src: x, e: x.e, d: x.d, line: wayLine(pts) } : null; } catch (e) { return null; }
    }).filter(Boolean) };
    return waysCache.list;
  }
  // --- keeping the road driven
  function wayFix(lat, lon, acc, kmh) {
    if (!waysOn() || !steps || !routePts || !routeFromGps || !toPt || acc > 25 || kmh == null || kmh < 5) return;
    if (!wayRec) wayRec = { pts: [], len: 0, dev: [], gen: -1, along: null };
    var w = wayRec, car = carOnRoute(lat, lon), on = !!car && car.off <= 20, add = [];
    if (on && w.gen === routeGen && w.along != null) {
      if (car.along <= w.along && w.along - car.along < 60) return;               // GPS wobble
      if (car.along > w.along && car.along - w.along < 500) for (var i = 0; i < routePts.length; i++) if (routeCum[i] > w.along && routeCum[i] < car.along) add.push(routePts[i]);
    }
    add.push(on ? { lat: car.pt.lat, lon: car.pt.lon } : { lat: lat, lon: lon });
    var last = w.pts[w.pts.length - 1];
    if (last && distM(last.lat, last.lon, add[0].lat, add[0].lon) > 250) { w.pts = []; w.len = 0; w.dev = []; }   // a hole (tunnel, GPS lost): keep only what comes after it
    add.forEach(function (p) {
      var l = w.pts[w.pts.length - 1], d = l ? distM(l.lat, l.lon, p.lat, p.lon) : 0;
      if (l && d < 3) return;
      w.len += d; w.pts.push({ lat: p.lat, lon: p.lon });
    });
    w.gen = routeGen; w.along = on ? car.along : null;
  }
  function wayLeft(acc) {                // the driver took another road than the route
    var ur = routeOpts[routeSel], leg = routeViaS.filter(function (s) { return s.done; }).length;
    if (ur && ur.usual && (!ur.usualLegs || ur.usualLegs[leg]) && acc <= 25) waysPaused = true;   // v131: only when this leg itself was on the usual road (31 Dec 12:30: the leg to the pickup was, the leg home was not); left the usual road too (closed, jam): do not lead back to it on this leg
    if (wayRec && wayRec.pts.length && acc <= 25 && lastKmh != null && lastKmh >= 10) wayRec.dev.push(wayRec.len);
  }
  function wayDone(lat, lon) {           // a pickup or the destination was reached
    var w = wayRec; wayRec = null; waysPaused = false;
    try {
      if (!w || !w.dev.length || w.len < 300 || w.pts.length < 2 || !waysOn()) {   // v122: 28 Dec, own turns before three stops and not one line about it
        dlog('usual roads: this leg not kept, ' + (!waysOn() ? 'switched off in Settings' : !w ? 'no road noted' : !w.dev.length ? 'no own turn, ' + (w.len / 1000).toFixed(1) + ' km noted' : 'only ' + Math.round(w.len) + ' m noted'));
        return;
      }
      var e = w.pts[w.pts.length - 1];
      if (distM(e.lat, e.lon, lat, lon) > WAY_END_M) { dlog('usual roads: this leg not kept, last noted ' + Math.round(distM(e.lat, e.lon, lat, lon)) + ' m from the place'); return; }
      var pts = thinPts(w.pts, 4);
      if (pts.length > 2000) return;
      var rec = { e: [Number(lat.toFixed(5)), Number(lon.toFixed(5))], at: Date.now(), d: w.dev.slice(-20).map(function (x) { return Math.round(w.len - x); }), p: encPts(pts) };
      var n = 0, l = [rec].concat(waysList().map(function (x) { return x.src; })).filter(function (x) {
        return distM(x.e[0], x.e[1], lat, lon) > WAY_END_M || ++n <= WAYS_PER_END;
      }).slice(0, WAYS_MAX);
      localStorage.setItem(WAYS_KEY, JSON.stringify(l));
      dlog('usual roads: kept this drive, ' + (w.len / 1000).toFixed(1) + ' km, own turns ' + w.dev.length + ', drives kept to this place ' + n);
    } catch (e2) { dlog('usual roads: not kept (' + String(e2 && e2.message).slice(0, 40) + ')'); }
  }
  // --- using it
  // stretches to b that two drives share, newest first
  var tailsCache = {};
  function usualTails(b) {               // worked out once per place, until another drive is kept (it takes a moment on a phone)
    var l = waysList(), k = b.lat.toFixed(4) + ',' + b.lng.toFixed(4);
    if (tailsCache.of !== l) tailsCache = { of: l, at: {} };
    return tailsCache.at[k] || (tailsCache.at[k] = usualTails0(b));
  }
  function usualTails0(b) {
    var l = waysList().filter(function (x) { return distM(x.e[0], x.e[1], b.lat, b.lng) <= WAY_END_M; }).slice(0, 4), out = [];
    l.forEach(function (w, i) {
      var L1 = lineLen(w.line), best = 0;
      for (var j = i + 1; j < l.length; j++) {
        var v = l[j], T = 0, miss = 0;
        for (var m = 0; m <= L1; m += 50) {
          var p = pointAt(w.line, L1 - m), q = projectOn(v.line.pts, v.line.cum, p.lat, p.lon, 0);
          if (q && q.off <= WAY_NEAR_M) { T = m; miss = 0; } else if (++miss >= 2) break;
        }
        var own = function (x) { return x.d.some(function (d) { return d <= T; }); };
        if (T > best && own(w) && own(v)) best = T;
      }
      if (best >= 100) {
        var from = Math.max(0, L1 - best), s = pointAt(w.line, from);
        out.push(wayLine([{ lat: s.lat, lon: s.lon }].concat(w.line.pts.slice(s.seg + 1))));
      }
    });
    return out;
  }
  // the points to send for one leg, or null when the suggested route is already the usual one (or nothing is known)
  function usualPlan(legPts, a, b, hdg, isReroute) {
    if (legPts.length < 2) return null;
    var fast = wayLine(legPts), tails = usualTails(b);
    for (var i = 0; i < tails.length; i++) {
      var t = tails[i], cut = null, head = [], pa = projectOn(t.pts, t.cum, fast.pts[0].lat, fast.pts[0].lon, 0, 300);
      if (pa && pa.off <= WAY_NEAR_M && lineLen(t) - pa.along >= 200 && (hdg == null || angDiff(segBrg(t, pa.seg), hdg) <= 60)) cut = pa;
      else {                             // the suggested route joins the usual stretch further on
        for (var m = 0; m < lineLen(fast); m += 25) {
          var p = pointAt(fast, m), q = projectOn(t.pts, t.cum, p.lat, p.lon, 0);
          if (q && q.off <= 25 && lineLen(t) - q.along >= 100 && angDiff(segBrg(t, q.seg), segBrg(fast, p.seg)) <= 40) { cut = q; head = fast.pts.slice(0, p.seg + 1); break; }
        }
      }
      if (!cut) continue;
      var pts = head.concat([{ lat: cut.pt.lat, lon: cut.pt.lon }], t.pts.slice(cut.seg + 1)), pl = wayLine(pts);
      return apart(pl, fast, 30) < 75 ? null : pl;
    }
    return null;
  }
  function legLine(leg) { return (leg.points || []).map(function (p) { return { lat: p.latitude, lon: p.longitude }; }); }
  function closedRoad(raw) { return (raw.sections || []).some(function (x) { return x.simpleCategory === 'ROAD_CLOSURE'; }); }
  function askUsualLeg(plan, a, b, key, signal, ms) {     // one leg along the usual road; fails when the answer is not that road
    var s = plan.pts[0], url = ttRouteUrl(s.lat + ',' + s.lon + ':' + b.lat + ',' + b.lng, key) + '&maxAlternatives=0&reconstructionMode=track';   // track: TomTom's mode for a recorded drive, keeps to road rules (update may give an illegal route)
    return fetchJson(url, ms, { method: 'POST', signal: signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supportingPoints: plan.pts.map(function (p) { return { latitude: p.lat, longitude: p.lon }; }) }) }).then(function (d) {
      var raw = d && d.routes && d.routes[0];
      if (!raw || !raw.summary || !raw.guidance || !(raw.guidance.instructions || []).length) throw new Error('no directions');
      if (closedRoad(raw)) throw new Error('road closed');
      var rt = fromTomTom(raw), l = wayLine(rt.geometry.coordinates.map(function (c) { return { lat: c[1], lon: c[0] }; }));
      if (l.pts.length < 2 || apart(l, plan, 40) > 150 || apart(plan, l, 40) > 150 || Math.abs(lineLen(l) - lineLen(plan)) > Math.max(150, lineLen(plan) * 0.03)) throw new Error('answer is another road');
      return rt;
    });
  }
  function joinLegs(rs) {
    var o = { tsec: [], geometry: { coordinates: [] }, distance: 0, duration: 0, delay: 0, legs: [] };
    rs.forEach(function (x) {
      var k = o.geometry.coordinates.length;
      (x.tsec || []).forEach(function (t) { o.tsec.push({ s: t.s + k, e: t.e + k, mag: t.mag }); });
      o.geometry.coordinates = o.geometry.coordinates.concat(x.geometry.coordinates);
      o.distance += x.distance; o.duration += x.duration; o.delay += x.delay || 0;
      o.legs = o.legs.concat(x.legs);
    });
    return o;
  }
  // fast = TomTom's own answer (always usable). Resolves with the route to use, never rejects.
  function withUsual(raw, fast, a, via, b, key, signal, isReroute, hdg) {
    var plans, pts = [a].concat(via, [b]), t0 = Date.now(), ms = isReroute ? 2000 : 4000;   // the suggested route is ready: do not keep the driver waiting
    try {
      if (!waysOn() || !routeFromGps || !raw || !raw.legs || raw.legs.length !== pts.length - 1) return Promise.resolve(fast);
      plans = raw.legs.map(function (leg, i) { return !i && waysPaused ? null : usualPlan(legLine(leg), pts[i], pts[i + 1], i ? null : hdg, isReroute && !i); });
    } catch (e) { dlog('usual roads: skipped (' + String(e && e.message).slice(0, 60) + ')'); return Promise.resolve(fast); }
    if (!plans.some(Boolean)) return Promise.resolve(fast);
    return Promise.all(plans.map(function (pl, i) {
      if (pl) return askUsualLeg(pl, pts[i], pts[i + 1], key, signal, ms);
      return fetchJson(ttRouteUrl(pts[i].lat + ',' + pts[i].lng + ':' + pts[i + 1].lat + ',' + pts[i + 1].lng, key) + '&maxAlternatives=0' + (i || hdg == null ? '' : '&vehicleHeading=' + hdg), ms, { signal: signal })
        .then(function (d) { return fromTomTom(d.routes[0]); });
    })).then(function (rs) {
      var u = joinLegs(rs), more = u.duration - fast.duration, max = Math.min(300, 60 + fast.duration * 0.25);
      if (!(u.duration > 0) || !(u.distance > 0)) throw new Error('empty answer');
      dlog('usual roads: ' + Math.round(more) + ' s against the suggested route (' + Math.round(max) + ' s allowed), ' + (more <= max ? 'used' : 'not used') + ', asked in ' + (Date.now() - t0) + ' ms');
      if (more <= max) { u.usual = true; u.usualLegs = plans.map(Boolean); return u; }
      fast.usualSlow = Math.round(more / 60);
      return fast;
    }).catch(function (e) {
      if (!signal.aborted) dlog('usual roads: not used, ' + String(e && (e.status || e.message)).slice(0, 60));
      return fast;
    });
  }

  function ttRouteUrl(path, key) {
    return 'https://api.tomtom.com/routing/1/calculateRoute/' + path +
      '/json?key=' + encodeURIComponent(key) +
      '&traffic=true&routeType=fastest&travelMode=car&computeTravelTimeFor=all&sectionType=traffic&instructionsType=text&language=en-GB';
  }
  function fetchTomTomRoutes(a, b, signal, key, via, hdg, isReroute) {
    via = via || [];
    var path = [a].concat(via, [b]).map(function (p) { return p.lat + ',' + p.lng; }).join(':');
    var url = ttRouteUrl(path, key) + '&maxAlternatives=0' + (hdg == null ? '' : '&vehicleHeading=' + hdg);
    return fetchJson(url, 10000, { signal: signal })
      .then(function (d) {
        if (!d.routes || !d.routes.length) throw new Error('no route');
        var rs = d.routes.map(fromTomTom).filter(function (x) { return x.geometry.coordinates.length > 1; });
        if (rs.length !== 1) return rs;
        return withUsual(d.routes[0], rs[0], a, via, b, key, signal, isReroute, hdg).then(function (x) { return [x]; });   // v118
      });
  }

  var ttRouteErr = '';   // why the last TomTom route did not come (shown with "No live traffic"), '' = fine or no key
  // With a TomTom key: the live-traffic fastest route. Otherwise (or if TomTom fails): free OSRM.
  function fetchRoutes(a, b, signal, via, isReroute, hdg) {
    var key = getKey();
    var free = function () {
      var viaOsrm = function () { return fetchOsrm(a, b, signal, via, hdg).then(function (r) { return [r]; }); };
      var offline = function () { return offlineRoute(a, b, via, hdg).then(function (r) { return [r]; }); };   // v83: the offline roads, when downloaded
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return offline().catch(function () { return viaOsrm(); });
      // OSRM gets 3 s, or less if it fails sooner; then the offline roads may answer. OSRM still wins if it answers first.
      return new Promise(function (resolve, reject) {
        var settled = false, osrmErr = null, offErr = null, offStarted = false, osrmDone = false, offDone = false;
        function ok(r) { if (!settled) { settled = true; resolve(r); } }
        function check() { if (!settled && osrmDone && offDone) { settled = true; reject(osrmErr || offErr); } }
        function startOff() {
          if (offStarted || settled) return;
          offStarted = true;
          if (signal.aborted) { offDone = true; return; }
          offline().then(ok, function (e) { offErr = e; offDone = true; check(); });
        }
        viaOsrm().then(ok, function (e) { osrmErr = e; osrmDone = true; startOff(); check(); });
        setTimeout(startOff, 3000);
      });
    };
    if (!key || (isReroute && Date.now() < ttRefusedUntil)) return free();
    return fetchTomTomRoutes(a, b, signal, key, via, hdg, isReroute).then(function (rs) {
      if (!rs.length) throw new Error('no route');
      return rs;
    }).then(function (rs) { ttRouteErr = ''; if (!isReroute) offCompare(a, b, via, rs[0]); return rs; }, function (err) {
      if (signal.aborted) throw err;
      noteRefusal(err.status);
      ttRouteErr = err.status ? 'TomTom said ' + err.status : (err.name === 'AbortError' ? 'TomTom timed out' : (String(err.message) === 'no route' ? 'TomTom found no route' : 'TomTom did not answer'));
      try { if (typeof ybd === 'function') ybd('tomtom route failed: ' + (err.status || '') + ' ' + String(err.message || err).slice(0, 80)); } catch (e) {}
      return free();
    });
  }

  // v128: the route to the quickest entrance. Every entrance is asked at the same time; once one answer is in, the others get 3 s more.
  // A reroute asks only within DOOR_ASK_M of the place, further away the entrance chosen before stays.
  var DOOR_ASK_M = 3000;
  function fetchBest(a, b, signal, via, isReroute, hdg) {
    var ds = isReroute && distM(a.lat, a.lng, b.lat, b.lng) > DOOR_ASK_M ? [b] : doorsOf(b, toEl.value);
    if (ds.length < 2) return fetchRoutes(a, b, signal, via, isReroute, hdg).then(function (rs) { return { b: b, rs: rs }; });
    return new Promise(function (resolve, reject) {
      var got = [], left = ds.length, err = null, timer = null, done = false;
      function secs(x) { return Math.min.apply(null, x.rs.map(function (q) { return q.duration; })); }
      function finish() {
        if (done) return;
        done = true; clearTimeout(timer);
        if (!got.length) { reject(err || new Error('no route')); return; }
        var live = got.filter(function (x) { return x.rs[0].tsec; });       // a time without traffic is not compared with one that has it
        var l = (live.length ? live : got).sort(function (x, y) { return secs(x) - secs(y) || x.i - y.i; });
        if (!signal.aborted) dlog('entrances: ' + ds.length + ' asked, ' + got.length + ' answered, number ' + (l[0].i + 1) + ' used' + (l[1] ? ', ' + Math.round(secs(l[1]) - secs(l[0])) + ' s quicker than the next' : ''));
        resolve(l[0]);
      }
      ds.forEach(function (d, i) {
        fetchRoutes(a, d, signal, via, isReroute, hdg).then(function (rs) { if (rs && rs.length) got.push({ i: i, b: d, rs: rs }); }, function (e) { err = err || e; }).then(function () {
          if (--left === 0) finish(); else if (got.length && !timer) timer = setTimeout(finish, 3000);
        });
      });
    });
  }

  function flash(text, isError, ms) {
    setStatus(text, isError);
    setTimeout(function () { if (statusEl.textContent === text) setStatus(''); }, ms || 6000);
  }

  // Big banner for warnings, placed under the top bar (sideways: right of the turn banner, see style.css)
  var warnEl = document.getElementById('warn'), warnTimer = null;
  function placeWarn() {
    if (warnEl.classList.contains('hidden')) return;
    var side = window.matchMedia('(orientation: landscape) and (max-height: 560px)').matches;
    var under = barEl.getBoundingClientRect().bottom + 8;
    warnEl.style.top = side ? '' : Math.min(under, window.innerHeight * 0.55) + 'px';
  }
  function showWarn(title, sub) {
    document.getElementById('warn-title').textContent = title;
    document.getElementById('warn-sub').textContent = sub;
    warnEl.classList.remove('hidden');
    placeWarn();
    clearTimeout(warnTimer);
    warnTimer = setTimeout(function () { warnEl.classList.add('hidden'); }, 7000);
  }
  window.addEventListener('resize', placeWarn);

  function drawTrafficParts(group, latlngs, tsec, from) {
    tsec.forEach(function (x) {
      if (x.e <= from) return;
      var part = latlngs.slice(Math.max(x.s, from), x.e + 1);
      if (part.length < 2) return;
      var col = x.mag <= 1 ? '#eab308' : x.mag === 2 ? '#f97316' : x.mag === 3 ? '#dc2626' : '#7f1d1d';
      L.polyline(part, { color: col, weight: 8, opacity: 1 }).addTo(group);
    });
  }
  // the part of the route already driven is not drawn any more
  var lastTrimIdx = 0;
  function trimRouteLine() {
    var ln = routeLine;
    if (!ln || !ln._ll) return;
    if (GL && routeIdx === lastTrimIdx) return;   // 3D map: redraw only when the car has passed a new point
    ln.setLatLngs(ln._ll.slice(routeIdx));
    if (ln._extra) { ln._extra.clearLayers(); drawTrafficParts(ln._extra, ln._ll, ln._tsec, routeIdx); }
    lastTrimIdx = routeIdx;
  }
  function addRouteLine(rt) {
    var latlngs = rt.geometry.coordinates.map(function (c) { return [c[1], c[0]]; });
    // with live traffic: the route is green where it flows, yellow/orange/red where it is slow
    var live = trafficOn && !!rt.tsec;
    var line = L.polyline(latlngs, { color: live ? '#16a34a' : '#2563eb', weight: 7, opacity: 0.95, interactive: false });
    line._ll = latlngs;
    line._tsec = rt.tsec || [];
    if (live && rt.tsec.length) {
      var extra = L.layerGroup();
      drawTrafficParts(extra, latlngs, rt.tsec, 0);
      line._extra = extra;
    }
    line.addTo(map);
    if (line._extra) line._extra.addTo(map);
    return line;
  }

  function renderRoutes() {
    if (routeLine) {
      if (routeLine._extra) map.removeLayer(routeLine._extra);
      map.removeLayer(routeLine);
      routeLine = null;
    }
    routeLine = addRouteLine(routeOpts[routeSel]);
    lastTrimIdx = 0;
    if (routeIdx > 0) trimRouteLine();
    // v105: the road-by-road traffic colours lie on top of the route line
    // (3D map only: Leaflet has its own layer level for them; the jam colours are then put back above the tiles)
    if (GL && trafficLayer) { try { map.removeLayer(trafficLayer); } catch (e) {} trafficLayer = null; }
    updateTrafficUi();
    if (GL && routeLine && routeLine._extra) { try { map.removeLayer(routeLine._extra); routeLine._extra.addTo(map); } catch (e) {} }
  }

  // Make the chosen route the active one: path for off-route checks, voice steps, trip text
  function applyRoute(noNavUpdate) {
    stopRerouteDue = false;   // v69: a new route is in, a pending "ask again" is done
    var rt = routeOpts[routeSel];
    routePts = rt.geometry.coordinates.map(function (c) { return { lat: c[1], lon: c[0] }; });
    routeCum = [0];
    for (var k = 1; k < routePts.length; k++) {
      routeCum.push(routeCum[k - 1] + distM(routePts[k - 1].lat, routePts[k - 1].lon, routePts[k].lat, routePts[k].lon));
    }
    routeIdx = 0;
    tripFrac = 1;
    armed = false; fastReset(); keptFrom = null;
    navStart(rt, noNavUpdate);
    setTripText();
    tripEl.classList.remove('hidden');
    syncBarMode();
    routeBaseAt = Date.now();
    routeGen++;
    scheduleCorridor();
  }

  function spokenDur(sec) {
    var m = Math.max(1, Math.round(sec / 60)), h = Math.floor(m / 60), r = m % 60;
    var mins = function (n) { return n + (n === 1 ? ' minute' : ' minutes'); };
    if (!h) return mins(m);
    return h + (h === 1 ? ' hour' : ' hours') + (r ? ' ' + mins(r) : '');
  }
  // Says that a route was set. "Live traffic" only for a TomTom route (it alone has traffic stretches)
  function announceRoute(rt) {
    var words = 'Route set, ' + (rt.usual ? 'your usual way, ' : '') + 'about ' + spokenDur(rt.duration) + (rt.tsec ? ' with live traffic' : (rt.offline ? '. Offline route, no live traffic' : '. No live traffic')) + (rt.usualSlow >= 1 ? '. Your usual way is ' + rt.usualSlow + (rt.usualSlow === 1 ? ' minute' : ' minutes') + ' slower now' : '');
    var why = rt.tsec ? '' : (rt.offline ? ' (offline roads, no signal)' : !getKey() ? ' (no TomTom key saved)' : (ttRouteErr ? ' (' + ttRouteErr + ')' : ''));   // v66: say why there is no live traffic
    flash(words + why + (routeViaS.length ? '. With stops: no automatic quicker route' : ''), false, 6000);
    // v65: "Route set" is background news: skipped if a turn instruction or "Stop reached" (drive log: heard 5-8 s late, 3 times at one stop) holds it up
    if (Date.now() - stopSaidAt > 15000) speak(function () { return routeOpts[0] === rt ? words : null; }, 'start', 6000);   // also skipped if the route is gone
  }

  // mode: 'new' (fit map), 'reroute', 'faster' (quicker way), 'blocked' (road closed on the route)
  function showRoutes(routes, a, b, mode, savedSec, viaS) {
    routes.sort(function (x, y) { return x.duration - y.duration; });
    routes = routes.slice(0, 1);          // only the fastest is shown
    var switched = mode === 'faster' || mode === 'blocked';
    var hadLive = !!(routeOpts[0] && routeOpts[0].tsec);
    keepTraffic = true;
    keepResults = mode !== 'new';
    clearRoute();
    keepTraffic = keepResults = false;
    routeViaS = viaS || [];
    if (mode === 'new') {
      leftDest = false; routeStartPt = lastLatLng || a; editingTrip = false;
      lastDroveLL = null; tripNoted = false; wayRec = null; waysPaused = false;   // v117: only driving on this trip counts for parkTick and the last-trip card
      routeInputs = { toText: toEl.value, fromText: fromEl.value, fromPt: fromPt };
      lastSwitchAt = 0;
      checkFails = 0; checkWaitUntil = 0;
      unarmedReroutes = 0; rerouteHoldUntil = 0;
      standStart = lastKmh == null || lastKmh < 5; passBy = null;   // v131
    }
    routeOpts = routes;
    routeSel = 0;
    joinedRoute = false; var ra = lastLatLng || a; routeAskedAt = ra && ra.lat != null ? { lat: ra.lat, lon: ra.lng != null ? ra.lng : ra.lon } : null; routeAskedAcc = lastAccM || 0; routeAskedAt0 = Date.now();   // v88: where the car is when the route arrives
    endMarker = L.marker(b, { icon: endIcon, interactive: false, keyboard: false }).addTo(map);
    drawStopMarkers();
    if (!routeFromGps) {
      startMarker = L.circleMarker(a, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(map);
    }
    routeIdx = 0;
    renderRoutes();
    applyRoute(mode !== 'new');
    saveTrip(true);   // v117
    try { var r0 = routes[0] || {}; dlog('route set (' + mode + '): ' + (r0.distance ? (r0.distance / 1000).toFixed(1) + ' km, ' : '') + (r0.duration ? Math.round(r0.duration / 60) + ' min, ' : '') + (steps ? steps.length - 1 : 0) + ' steps, first ' + stepWords(steps && steps[1]) + ', ' + routes.length + ' route' + (routes.length === 1 ? '' : 's') + ' offered, car GPS +-' + Math.round(routeAskedAcc || 0) + ' m, ' + (lastKmh != null ? Math.round(lastKmh) : '?') + ' km/h, pickups ' + routeViaS.length + ', ' + (ra && ra.lat != null ? (distM(ra.lat, ra.lng != null ? ra.lng : ra.lon, b.lat, b.lng) / 1000).toFixed(1) + ' km in a straight line' : '') + (switched ? '' : ', answer in ' + (answerMs / 1000).toFixed(1) + ' s')); } catch (e) {}   // v116, v131 (31 Dec 17:34: 10.3 km for a place 1.5 km away, no way to see why)
    if (mode !== 'new' && lastLatLng) {    // the car has moved on while we asked: skip turns already behind it
      updateProgress(lastLatLng.lat, lastLatLng.lng);
      skipTurnsBehind(lastLatLng.lat, lastLatLng.lng);
      if (steps) { navRender(null); navUpdate(lastLatLng.lat, lastLatLng.lng); }
    }
    if (mode === 'new') {
      previewUntil = Date.now() + 8000;      // overview is north-up; turning starts when it ends
      applyRotation();
      var bnds = routeLine.getBounds();
      map.fitBounds(bnds, { padding: [40, 40] });
      pauseFollowUntil = Date.now() + 8000;
      resetZoom = true;
      announceRoute(routeOpts[0]);
    } else if (switched) {
      var words = mode === 'blocked' ? 'Road blocked on your route. New route'
                : 'Quicker route found, about ' + spokenDur(savedSec) + ' quicker';
      flash(words, false, 15000);
      speak(words, 'route');
    } else if (hadLive && !routeOpts[0].tsec) {
      flash(routeOpts[0].offline ? 'Rerouted offline. No live traffic' : 'Rerouted. No live traffic', false, 8000);
      speak(function () { return routeOpts.length ? (routeOpts[0].offline ? 'Rerouted offline. No live traffic' : 'Rerouted. No live traffic') : null; });   // not after the route is gone
    } else {
      flash('Rerouted', false, 2000);
    }
  }

  var failSaid = false;
  window.addEventListener('online', function () { if (failSaid) rerouteHoldUntil = 0; });   // v117: signal is back: ask again at once
  function drawRoute(a, b, isReroute) {
    if (routing) {
      if (isReroute) return;          // let the running request finish
      if (routeCtl) routeCtl.abort(); // a new destination replaces a stuck one
    }
    var viaS = viaList();
    var via = viaS.map(function (s) { return s.pt; });
    if (!isReroute) { viaS.forEach(function (s) { s.closest = null; }); stopWait = null; stopRerouteDue = false; }   // v69: per trip, kept across reroutes
    if (!isReroute && !via.length && doorDist(a.lat, a.lng, doorsOf(b, toEl.value)) < 40) {
      flash('You are already here');
      return;
    }
    routing = true;
    var ctl = new AbortController();
    routeCtl = ctl;
    if (!isReroute) setStatus('Finding route…');
    // v131 (31 Dec 17:37, a new route picked at 35 km/h): asked without his direction and from the car itself, it began with "Make a U-turn now"
    // and was replaced 7 s later. A new route from a driving car is asked like a reroute.
    var hdg = isReroute || routeFromGps ? headingNow() : null, askedAt = Date.now();
    var lead = hdg != null ? leadIn(a, hdg, via[0] || b) : null;
    (lead ? fetchBest(lead.at, b, ctl.signal, via, isReroute, lead.hdg).then(function (got) { return addLead(got, lead, isReroute) || fetchBest(a, b, ctl.signal, via, isReroute, hdg); })
          : fetchBest(a, b, ctl.signal, via, isReroute, hdg))
      .then(function (got) {
        var routes = got.rs;
        if (ctl.signal.aborted) { ybd('route answer dropped (cancelled)'); return; }
        failSaid = false;
        ybd('route answer in, applying');
        answerMs = Date.now() - askedAt;
        if (got.b !== b && toPt === b) { if (passedTo === toPt) passedTo = got.b; toPt = got.b; b = got.b; }   // v128: another entrance is quicker
        showRoutes(routes, a, b, isReroute ? 'reroute' : 'new', 0, viaS);
        ybd('route applied');
        // the car has turned again since we asked: this route was made for the old direction
        var h = headingNow();
        if (hdg != null && h != null && angDiff(h, hdg) > TURNED_AGAIN_DEG) armed = true;
      })
      .catch(function (err) {
        if (ctl.signal.aborted) return;
        try { ybd('route error ' + String(err && err.stack).split('\n').slice(0, 4).join(' | ')); } catch (e) { }
        if (isReroute) {
          rerouteHoldUntil = Date.now() + REROUTE_FAIL_MS;
          if (!failSaid) { failSaid = true; speak('I can\'t get a new route yet', 'info', 8000); }   // v117: was only on the screen
        }
        flash((isReroute ? 'Reroute failed: ' : 'No route: ') + ((err && err.message) || 'unknown'), true, 7000);
      })
      .then(function () { if (routeCtl === ctl) { routing = false; routeCtl = null; } });
  }

  // v130 (30 Dec 16:31 and 17:04, driving straight on past side streets): new routes started with a turn 13 to 24 m ahead, too late to take, and the
  // call after it was already said. A reroute is now asked from the place on his own road where he will be in about 3.5 s (35 to 60 m on).
  // Only when that road is known to go on under the same name; else from the car, as before.
  var LEAD_S = 3.5, LEAD_MIN_M = 35, LEAD_MAX_M = 60;
  // v131 (30 and 31 Dec, the same street on every drive): each new route wanted the next side street, he drove past three of them, "Turn left now"
  // every time. passBy counts the reroutes in a row on the same street in the same direction; from the third on each asks LEAD_PASS_M further on.
  var LEAD_PASS_M = 80, LEAD_PASS_MAX = 2, passBy = null, answerMs = 0;   // passBy = {n, street, hdg, at}, n = reroutes in a row before this one
  function notePassBy() {
    var h = headingNow(), now = Date.now(), p = passBy;
    var same = p && h != null && streetShown && p.street === streetShown && now - p.at < 60000 && angDiff(p.hdg, h) <= 40;
    passBy = h == null || !streetShown ? null : { n: same ? p.n + 1 : 0, street: streetShown, hdg: h, at: now };
  }
  function leadIn(a, hdg, next) {
    var n = passBy && Date.now() - passBy.at < 3000 ? Math.max(0, Math.min(passBy.n - 1, LEAD_PASS_MAX)) : 0, l = null;
    for (; n >= 0 && !l; n--) { l = leadIn0(a, hdg, next, n * LEAD_PASS_M); if (l) l.n = n; }   // his road ends sooner: less far ahead
    return l;
  }
  function leadIn0(a, hdg, next, more) {
    var v = (lastKmh || 0) / 3.6;
    if (v < 5 || lastAccM > OTHER_ACC_M || distM(a.lat, a.lng, next.lat, next.lng) < 250 + more) return null;
    var ways = roadsHere(a.lat, a.lng) || [].concat.apply(limitCache ? limitCache.ways : [], corridors.slice(0, 1).map(function (c) { return c.ways; }));   // just off the old route neither list counts as fresh, but his own road is still in them (Odin)
    var p = { lat: a.lat, lon: a.lng }, m = Math.max(LEAD_MIN_M, Math.min(LEAD_MAX_M, v * LEAD_S)) + more;
    var w = null, bd = OTHER_WAY_M, seg = 0, fwd = true;
    ways.forEach(function (x) {
      if (!nearBB(x, a.lat, a.lng, OTHER_WAY_M)) return;
      for (var i = 0; i < x.geometry.length - 1; i++) {
        var d = distToSegM(p, x.geometry[i], x.geometry[i + 1]);
        if (d >= bd) continue;
        var bb = gBrg(x.geometry[i], x.geometry[i + 1]), f = angDiff(bb, hdg) <= 30;
        if (!f && angDiff(bb + 180, hdg) > 30) continue;
        w = x; bd = d; seg = i; fwd = f;
      }
    });
    if (!w) return null;
    var l = lineOf(w.geometry.map(function (g) { return [g.lon, g.lat]; })), q = projectOn(l.pts, l.cum, a.lat, a.lng, seg, 1);
    var pts = [q.pt], left = m, i = fwd ? q.seg + 1 : q.seg, used = [w.id], dir = hdg;
    for (var guard = 0; guard < 60; guard++) {
      var g = w.geometry[i], from = pts[pts.length - 1];
      if (!g) {                            // the end of this piece: on along the same road, not round a corner
        var nx = null, end = from;
        ways.forEach(function (x) {
          if (nx || used.indexOf(x.id) >= 0 || x.geometry.length < 2 || !w.tags.name || x.tags.name !== w.tags.name) return;
          var n = x.geometry.length - 1, s0 = distM(end.lat, end.lon, x.geometry[0].lat, x.geometry[0].lon) < 3, s1 = distM(end.lat, end.lon, x.geometry[n].lat, x.geometry[n].lon) < 3;
          if (s0 && angDiff(gBrg(x.geometry[0], x.geometry[1]), dir) <= 35) nx = { w: x, fwd: true };
          else if (s1 && angDiff(gBrg(x.geometry[n], x.geometry[n - 1]), dir) <= 35) nx = { w: x, fwd: false };
        });
        if (!nx) return null;
        w = nx.w; fwd = nx.fwd; used.push(w.id); i = fwd ? 1 : w.geometry.length - 2;
        continue;
      }
      var d = distM(from.lat, from.lon, g.lat, g.lon);
      if (d > 0.5) {
        dir = gBrg(from, g);
        if (angDiff(dir, hdg) > 60) return null;                   // a sharp bend: where he will be is not sure
        var t = Math.min(1, left / d);
        pts.push({ lat: from.lat + (g.lat - from.lat) * t, lon: from.lon + (g.lon - from.lon) * t });
        left -= d * t;
        if (left <= 0.5) { var e = pts[pts.length - 1]; return { at: L.latLng(e.lat, e.lon), hdg: Math.round(dir) % 360, pts: pts, m: m, v: v }; }
      }
      i += fwd ? 1 : -1;
    }
    return null;
  }
  function gBrg(g0, g1) { return (bearing({ lat: g0.lat, lng: g0.lon }, { lat: g1.lat, lng: g1.lon }) + 360) % 360; }
  // the road up to that place is put in front of the answer, so the line starts at the car. null = the answer starts somewhere else: not used
  function addLead(got, lead, isReroute) {
    var what = isReroute ? 'reroute' : 'new route';
    if (got.rs.some(function (rt) { var c = rt.geometry.coordinates[0]; return !c || distM(c[1], c[0], lead.at.lat, lead.at.lng) > 20; })) { dlog(what + ' asked ' + Math.round(lead.m) + ' m ahead: the answer starts elsewhere, asked again from the car'); return null; }
    var head = lead.pts.slice(0, -1).map(function (p) { return [p.lon, p.lat]; }), k = head.length;
    got.rs.forEach(function (rt) {
      rt.geometry.coordinates = head.concat(rt.geometry.coordinates);
      (rt.tsec || []).forEach(function (x) { x.s += k; x.e += k; });
      rt.distance += lead.m; rt.duration += lead.m / lead.v;
    });
    dlog(what + ' asked ' + Math.round(lead.m) + ' m ahead on his own road' + (lead.n ? ', ' + passBy.n + ' turns passed by' : ''));
    return got;
  }

  // ---------- Quicker route while driving (TomTom routes only) ----------
  // About every minute TomTom is sent the road still to drive. It answers with that road priced with the
  // traffic now, plus a second route only if it has a better one. In any doubt the current route stays.
  var CHECK_MS = 60000, SWITCH_COOLDOWN_MS = 240000, SAVE_MIN_S = 120, TURN_CLEAR_M = 400, PARKED_MS = 600000;
  var checkCtl = null, checkFails = 0, checkWaitUntil = 0, lastSwitchAt = 0, movedPt = null, movedAt = 0;
  var lastCheck = null;                  // {at, text} shown in Settings

  function cancelCheck() {
    if (checkCtl) checkCtl.abort();
    checkCtl = null;
  }
  function noteCheck(text) { lastCheck = { at: Date.now(), text: text }; }
  function trafficCheckText() {
    var rt = routeOpts[routeSel], off = '';
    if (!getKey()) off = 'Off without a TomTom key. ';
    else if (rt && !rt.tsec) off = 'Off for this route (no live traffic). ';
    else if (rt && viaList().length) off = 'Off while there are stops. ';
    else if (rt && !routeFromGps) off = 'Off when From is not your location. ';
    else if (rt && Date.now() < checkWaitUntil) off = 'Waiting after a failure. ';
    else if (rt && lastSwitchAt && Date.now() - lastSwitchAt < SWITCH_COOLDOWN_MS) off = 'Waiting after a switch. ';
    var last = lastCheck ? new Date(lastCheck.at).toTimeString().slice(0, 5) + ', ' + lastCheck.text : 'none yet';
    return 'Quicker route check: ' + off + 'Last check: ' + last;
  }

  // Closest point on a line. Looks from segment `from`; with `ahead`, stops that many metres on
  // (so a road driven twice is not matched on the way back). Gives metres off the line and metres along it.
  function projectOn(pts, cum, lat, lon, from, ahead) {
    var best = null, k = Math.cos(lat * Math.PI / 180);
    for (var i = Math.max(0, from); i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      var bx = (b.lon - a.lon) * k, by = b.lat - a.lat, len2 = bx * bx + by * by;
      var t = len2 ? Math.max(0, Math.min(1, ((lon - a.lon) * k * bx + (lat - a.lat) * by) / len2)) : 0;
      var q = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
      var off = distM(lat, lon, q.lat, q.lon);
      if (!best || off < best.off) best = { off: off, pt: q, seg: i, along: cum[i] + (cum[i + 1] - cum[i]) * t };
      if (ahead && best.off < 60 && cum[i] - cum[best.seg] > ahead) break;
    }
    return best;
  }
  function lineOf(coords) {
    var pts = coords.map(function (c) { return { lat: c[1], lon: c[0] }; }), cum = [0];
    for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distM(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon));
    return { pts: pts, cum: cum };
  }
  function updProgAlong(lat, lon) { var c = routePts ? carOnRoute(lat, lon) : null; return c ? c.along : 0; }
  function carOnRoute(lat, lon) {
    var q = projectOn(routePts, routeCum, lat, lon, routeIdx - 2, 300);
    if (!q || lastKmh == null || lastKmh < 10 || segDiff(q.seg) <= 120) return q;
    // v130: the piece found here runs against the car: a street the route drives in and out again. The other pass, close by, that runs his way is meant
    var best = null, k = Math.max(0, routeIdx - 2);
    for (var i = k; i < routePts.length - 1 && routeCum[i] - Math.max(q.along, routeCum[routeIdx]) <= 300; i++) {
      if (segDiff(i) > 60) continue;
      var c = projectOn([routePts[i], routePts[i + 1]], [routeCum[i], routeCum[i + 1]], lat, lon, 0, 0);
      if (c.off <= q.off + 15 && (!best || c.off < best.off)) { best = c; best.seg = i; }
    }
    return best || q;
  }
  function segDiff(i) { var a = routePts[i], b = routePts[i + 1]; return angDiff(bearing({ lat: a.lat, lng: a.lon }, { lat: b.lat, lng: b.lon }), heading); }   // degrees between the car and this piece of the route
  // how far ahead (or closer) a change must be for the driver to have time: 400 m, or 20 s at this speed
  function clearM() { return Math.max(TURN_CLEAR_M, (lastKmh || 0) / 3.6 * 20); }
  function nearTurn(lat, lon) {
    if (!steps || !steps[stepIdx]) return false;
    return distM(lat, lon, steps[stepIdx].lat, steps[stepIdx].lon) < clearM();
  }
  // after a switch: move past turns that are already behind the car on the new route
  function skipTurnsBehind(lat, lon) {
    if (!steps || !routePts) return;
    var car = projectOn(routePts, routeCum, lat, lon, 0, 300), at = 0;
    if (!car || car.off > 80) return;
    for (var j = 1; j < steps.length - 1; j++) {
      var s = projectOn(routePts, routeCum, steps[j].lat, steps[j].lon, at, 300);
      if (!s) return;
      at = s.seg;
      if (j < stepIdx) continue;
      if (s.along > car.along - 10 || (steps[j].type === 'stop' && !(steps[j].ref && steps[j].ref.done))) return;   // a stop still to do is only passed by driving
      stepIdx = j + 1; said = {};
    }
  }

  // Is TomTom's answer safe to act on? `req` = what was true when we asked. Returns
  // {bad: why} (do not trust it), {keep: why} (stay on this route) or {alt, mode, saved}.
  function judgeCheck(d, req, lat, lon) {
    var raw = d && d.routes;
    if (!raw || !raw.length || !raw[0].summary) return { bad: 'empty answer' };
    var ref = fromTomTom(raw[0]);
    if (raw[0].summary.deviationDistance != null) return { bad: 'current road missing from answer' };
    if (!(ref.duration > 0) || !(Math.abs(ref.distance - req.left) <= Math.max(300, req.left * 0.03))) {
      return { bad: 'current road does not match' };
    }
    var rc = ref.geometry.coordinates;
    if (rc.length < 2) return { bad: 'current road does not match' };
    var every = Math.max(1, Math.floor(rc.length / 25));
    for (var i = 0; i < rc.length; i += every) {
      var p = projectOn(req.pts, req.cum, rc[i][1], rc[i][0], 0);
      if (!p || p.off > 60) return { bad: 'current road does not match' };
    }
    if (raw.length < 2) return { keep: 'no quicker way' };
    var sm = raw[1].summary || {}, why = sm.planningReason;
    if (why !== 'Better_Proposal' && why !== 'Blockage') return { keep: 'no quicker way' };
    var alt = fromTomTom(raw[1]), ac = alt.geometry.coordinates;
    var guide = raw[1].guidance && raw[1].guidance.instructions;
    if (!guide || guide.length < 2 || ac.length < 2 || !(alt.duration > 0)) return { bad: 'new route has no directions' };
    if (!(sm.deviationDistance > 0) || sm.deviationDistance > sm.lengthInMeters - 50) return { bad: 'new route is not different' };
    var end = ac[ac.length - 1], roadEnd = req.pts[req.pts.length - 1];     // the To pin can be far from any road
    if (distM(end[1], end[0], roadEnd.lat, roadEnd.lon) > 300) return { bad: 'new route ends elsewhere' };
    var closed = function (r) {
      return (r.sections || []).some(function (x) { return x.sectionType === 'TRAFFIC' && x.simpleCategory === 'ROAD_CLOSURE'; });
    };
    var saved = ref.duration - alt.duration;       // TomTom leaves closures out of the current road's time
    var blocked = closed(raw[0]) && !closed(raw[1]);   // TomTom may name either reason when both apply
    if (!blocked) {
      if (why === 'Blockage') return { bad: 'road block not confirmed' };
      if (closed(raw[1])) return { keep: 'new route has a closed road' };
      if (saved < (routeOpts[routeSel] && routeOpts[routeSel].usual ? 300 : SAVE_MIN_S)) return { keep: 'no way 2 min quicker' };   // v118: 5 min before leaving the usual roads
    }

    var car = carOnRoute(lat, lon);
    if (!car || car.off > OFF_ROUTE_M) return { keep: 'held: car is off the route' };
    var forkIn = sm.deviationDistance - (car.along - req.along);
    var line = lineOf(ac), onNew = projectOn(line.pts, line.cum, lat, lon, 0, 300);
    if (forkIn < clearM() || !onNew || onNew.off > 60) return { keep: 'held: too late to turn off' };
    if (nearTurn(lat, lon)) return { keep: 'held: close to a turn' };
    return { alt: alt, mode: blocked ? 'blocked' : 'faster', saved: saved };
  }

  function checkFailed(why, status) {
    checkFails++;
    var refused = status === 403 || status === 429;
    noteRefusal(status);
    // wait longer after each failure; much longer if TomTom refuses (key or free limit)
    checkWaitUntil = Date.now() + (refused ? 1800000 : Math.min(600000, CHECK_MS * Math.pow(2, checkFails - 1)));
    var text = refused ? 'TomTom refused (key or free limit)' : why;
    noteCheck('failed: ' + text);
    if ((refused || checkFails % 3 === 0) && !gpsStatus) flash('Quicker route check is failing: ' + text, true, 8000);
  }

  function trafficRefresh(lat, lon) {
    var now = Date.now();
    if (!movedPt || distM(movedPt.lat, movedPt.lon, lat, lon) > 50) { movedPt = { lat: lat, lon: lon }; movedAt = now; }
    var key = getKey(), rt = routeOpts[routeSel];
    if (!key || !routePts || !toPt || !routeFromGps || !rt || !rt.tsec) return;   // TomTom routes only
    if (viaList().length || routing || checkCtl || offSince || fastSince || document.hidden) return;
    if (now - routeBaseAt < CHECK_MS || now - lastTrafficCheck < CHECK_MS || now < checkWaitUntil) return;
    if (lastSwitchAt && now - lastSwitchAt < SWITCH_COOLDOWN_MS) return;
    if (now - movedAt > PARKED_MS) return;                        // parked
    if (rt.duration * tripFrac < 180) return;                     // nearly there
    var car = carOnRoute(lat, lon);
    if (!car || car.off > OFF_ROUTE_M) return;
    lastTrafficCheck = now;
    if (navigator.onLine === false) { checkFailed('no internet'); return; }
    var req = {
      gen: routeGen, dest: toPt, along: car.along, left: routeCum[routeCum.length - 1] - car.along,
      pts: [car.pt].concat(routePts.slice(car.seg + 1)), cum: null
    };
    req.cum = lineOf(req.pts.map(function (p) { return [p.lon, p.lat]; })).cum;
    var send = routePts.slice(Math.max(0, car.seg - 1));          // starts a little behind the car
    var url = ttRouteUrl(car.pt.lat + ',' + car.pt.lon + ':' + toPt.lat + ',' + toPt.lng, key) +
      '&maxAlternatives=1&alternativeType=betterRoute&reconstructionMode=update&minDeviationTime=60' +
      '&minDeviationDistance=' + Math.round(Math.max(800, (lastKmh || 0) / 3.6 * 40));
    var ctl = checkCtl = new AbortController();
    fetchJson(url, 10000, {
      method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supportingPoints: send.map(function (p) { return { latitude: p.lat, longitude: p.lon }; }) })
    }).then(function (d) {
      if (checkCtl !== ctl) return;
      checkCtl = null;
      // too old, or the destination is being changed
      if (routeGen !== req.gen || toPt !== req.dest || routing || offSince || fastSince || viaList().length || !lastLatLng) return;
      var res;
      try { res = judgeCheck(d, req, lastLatLng.lat, lastLatLng.lng); }
      catch (e) { res = { bad: 'could not read the answer' }; }
      if (res.bad) { checkFailed(res.bad); return; }
      checkFails = 0; checkWaitUntil = 0;
      if (res.keep) { noteCheck(res.keep); return; }
      noteCheck(res.mode === 'blocked' ? 'switched: road blocked' : 'switched to a quicker route');
      lastSwitchAt = Date.now();
      showRoutes([res.alt], lastLatLng, req.dest, res.mode, res.saved, []);
    }).catch(function (err) {
      if (checkCtl !== ctl) return;           // cancelled because the route changed
      checkCtl = null;
      checkFailed(err && err.name === 'AbortError' ? 'timed out' : (err && err.message) || 'no answer', err && err.status);
    });
  }

  // After Undo: move past any turns driven while the route was cleared (stops are never skipped)
  function skipPassedSteps() {
    var k = 0;
    for (var j = 0; j < steps.length - 1; j++) {
      var best = k, bestD = Infinity;
      for (var i = k; i < routePts.length; i++) {      // steps are in route order: first close match onwards
        var d = distM(steps[j].lat, steps[j].lon, routePts[i].lat, routePts[i].lon);
        if (d < bestD) { bestD = d; best = i; }
        if (bestD < 15 && d > bestD + 30) break;
      }
      k = best;
      if (j < stepIdx) continue;
      if (steps[j].type === 'stop' || k >= routeIdx) return;
      stepIdx = j + 1; said = {};
    }
  }

  // ✕ can be undone for 8 s. The route is kept in memory, so Undo works without signal.
  var undoEl = document.getElementById('undo'), undoData = null, undoTimer = null;
  function dropUndo() {
    undoData = null;
    clearTimeout(undoTimer);
    undoEl.classList.add('hidden');
  }
  function cancelRouting() {      // a route still being fetched must not come back after ✕
    if (routeCtl) routeCtl.abort();
    routeCtl = null; routing = false;
  }
  document.getElementById('undo-btn').addEventListener('click', function () {
    var u = undoData;
    if (!u) return;
    if (u.steps) dlog('trip put back with Undo');   // v121
    dropUndo();
    cancelRouting();
    closePin(false);
    resetStops();
    resultsEl.innerHTML = '';
    routeInputs = u.inputs;
    toPt = u.toPt; toEl.value = u.inputs.toText;
    fromPt = u.inputs.fromPt; fromEl.value = u.inputs.fromText;
    u.stops.forEach(function (s) { stopsEl.appendChild(s.row); stops.push(s); });
    renumberStops();
    routeFromGps = u.fromGps; routeViaS = u.viaS; leftDest = u.leftDest; routeStartPt = u.startPt;
    routeOpts = u.opts; routeSel = u.sel; routeIdx = 0; tripFrac = 1;
    endMarker = L.marker(u.toPt, { icon: endIcon, interactive: false, keyboard: false }).addTo(map);
    if (u.startAt) {
      startMarker = L.circleMarker(u.startAt, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(map);
    }
    editingTrip = false;
    drawStopMarkers();
    renderRoutes();
    applyRoute(true);
    routeIdx = u.idx; tripFrac = u.frac;      // carry on from where we were on the route
    lastTrimIdx = -1; trimRouteLine();
    setTripText();
    if (u.steps && steps) {
      steps = u.steps; stepIdx = u.stepIdx; said = u.said;
      if (lastLatLng && routeFromGps) {
        updateProgress(lastLatLng.lat, lastLatLng.lng);
        skipPassedSteps();
      }
      navRender(null);
      if (lastLatLng) navUpdate(lastLatLng.lat, lastLatLng.lng);
    }
    saveTrip(true);   // v117: ✕ had marked the kept trip as ended
    // no reroute here: the chosen route stays; if the car has left it, the normal off-route check reroutes
    applyRotation();
  });

  clearEl.addEventListener('click', function () {
    if (steps) dlog('trip closed with the X, step ' + stepIdx + ' of ' + (steps.length - 1) + (toPt && lastLatLng ? ', ' + Math.round(distM(lastLatLng.lat, lastLatLng.lng, toPt.lat, toPt.lng)) + ' m from the destination' : ''));   // v121
    var keep = routePts && endMarker && routeInputs ? {
      toPt: endMarker.getLatLng(), inputs: routeInputs, startAt: startMarker ? startMarker.getLatLng() : null,
      stops: stops.slice(), fromGps: routeFromGps, viaS: routeViaS, leftDest: leftDest, startPt: routeStartPt,
      opts: routeOpts, sel: routeSel, idx: routeIdx, frac: tripFrac, steps: steps, stepIdx: stepIdx, said: said
    } : null;
    var dPt = steps && routeFromGps && leftDest && !viaList().length ? toPt : null, dNm = toEl.value, dAt = dPt && Date.now() - parkT > 20000 ? doorSpot(dPt, dNm) : null;   // v128: closed by hand, parked close to the place
    cancelRouting();
    endSearch();
    setStatus(gpsStatus ? statusEl.textContent : '');
    clearRoute();
    closePin(false);
    resetStops();
    toPt = null; toEl.value = '';
    fromPt = null; fromEl.value = MY_LOC;
    dropUndo();
    if (dAt) offerDoor(dPt, dNm, dAt);
    if (keep) {
      undoData = keep;
      undoEl.classList.remove('hidden');
      undoTimer = setTimeout(dropUndo, 8000);
    }
  });

  // km and time left shrink as we drive (nearest point ahead of where we last were)
  var progGen = -1, progAl = 0;
  function updateProgress(lat, lon) {
    if (!routePts || !routeCum || routePts.length < 2) return;
    var best = -1, bestD = Infinity;
    function scan(from, to, firstMatch) {
      for (var i = from; i <= to; i++) {
        var d = distM(lat, lon, routePts[i].lat, routePts[i].lon);
        if (d < bestD) { bestD = d; best = i; }
        else if (firstMatch && bestD < 40 && d > bestD + 60) break;   // stop before the same road comes round again
      }
    }
    // nearby first, measured in metres along the route, so one bad fix cannot jump to the same road on the way back
    var hi = routeIdx;
    while (hi < routePts.length - 1 && (hi < routeIdx + 2 || routeCum[hi] - routeCum[routeIdx] < 300)) hi++;
    scan(routeIdx, hi);                                       // forwards first (wins ties)
    var lo = routeIdx;
    while (lo > 0 && (lo > routeIdx - 2 || routeCum[routeIdx] - routeCum[lo] < 150)) lo--;
    if (bestD > 40) scan(lo, routeIdx - 1);
    // v130 (30 Dec 16:37, a long straight driven in and later out again): only the route's points were measured. On a straight without points the
    // car was over 80 m from all of them while it was on the line, was taken for the way home ("11.5 km into the route") and rerouted twice.
    // Also when a point of the way home happens to lie close by (Odin: pickup 40 m into a side street).
    var onLine = carOnRoute(lat, lon), here = null;   // here: metres along the line, for km and time left
    // Never back to the way in once he is on the way home (progAl: the furthest place on this route).
    if (progGen !== routeGen) { progGen = routeGen; progAl = 0; }
    if (onLine && onLine.off <= 60 && (bestD > 80 || onLine.along > progAl - 30)) { best = onLine.seg; bestD = onLine.off; here = onLine.along; progAl = Math.max(progAl, onLine.along); }
    if (bestD > 80) scan(0, routePts.length - 1, true);       // after a GPS gap: look at the whole route
    if (best < 0 || bestD > 200) return;          // off the route: a reroute will reset this
    routeIdx = best;
    if (routeIdx - lastTrimIdx >= 3 || routeIdx < lastTrimIdx) trimRouteLine();
    var total = routeCum[routeCum.length - 1];
    var frac = total > 0 ? (total - (here == null ? routeCum[best] : here)) / total : 0;
    if (Math.abs(frac - tripFrac) < 0.0005 && Date.now() - tripTick < 20000) return;
    tripFrac = frac;
    tripTick = Date.now();
    setTripText();
  }
  var tripTick = 0;
  function noteRefusal(status) {   // TomTom refused (key or free limit): reroutes use the free route for a while
    if (status === 403 || status === 429) ttRefusedUntil = Date.now() + TT_REFUSED_MS;
  }
  function fastReset() { awayRun = null; wrongRun = null; turnN = 0; otherRun = null; fastSince = 0; prevOff = null; agreeN = 0; }
  // GPS direction is only trusted when the car is clearly moving and the fix is accurate
  function trustedHeading(c) {
    return !!c && typeof c.speed === 'number' && c.speed >= FAST_MIN_SPEED &&
      typeof c.heading === 'number' && c.heading >= 0 && c.heading <= 360 &&
      typeof c.accuracy === 'number' && c.accuracy >= 0 && c.accuracy <= FAST_ACC_M;
  }
  function headingNow() {
    return trustedFix && Date.now() - trustedFix.at < FAST_FIX_GAP_MS ? Math.round(trustedFix.heading) % 360 : null;
  }
  // Compares the car with the route: metres off it, whether it runs along it, and the smallest angle between the
  // car's direction and the road pieces within 50 m (or the nearest piece, when none is that close)
  function routeDirection(lat, lon, hdg) {
    var kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
    var p = { lat: lat, lon: lon }, off = Infinity, offDiff = 180, nearDiff = null, agrees = false;
    for (var i = 0; i < routePts.length - 1; i++) {
      var a = routePts[i], b = routePts[i + 1];
      var dx = (b.lon - a.lon) * kx, dy = (b.lat - a.lat) * ky;
      if (dx * dx + dy * dy < 0.25) continue;          // too short to have a direction
      var d = distToSegM(p, a, b);
      var diff = angDiff(hdg, Math.atan2(dx, dy) * 180 / Math.PI);
      if (d < off) { off = d; offDiff = diff; }
      if (d <= NEAR_SEG_M && (nearDiff == null || diff < nearDiff)) nearDiff = diff;
      if (d <= AGREE_M && diff <= AGREE_DEG) agrees = true;
    }
    return { off: off, diff: nearDiff == null ? offDiff : nearDiff, agrees: agrees };
  }
  // the point `m` metres along the route
  function pointAlong(m) {
    var i = 0;
    while (i < routePts.length - 2 && routeCum[i + 1] < m) i++;
    var a = routePts[i], b = routePts[i + 1], len = routeCum[i + 1] - routeCum[i];
    var t = len ? Math.max(0, Math.min(1, (m - routeCum[i]) / len)) : 0;
    return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lon + (b.lon - a.lon) * t };
  }
  function wayDistM(w, lat, lon) {
    var p = { lat: lat, lon: lon }, m = Infinity;
    for (var i = 0; i < w.geometry.length - 1; i++) { var d = distToSegM(p, w.geometry[i], w.geometry[i + 1]); if (d < m) m = d; }
    return m;
  }
  // true = on a road the route does not use here, false = on the route's road, null = cannot tell (no road data, GPS drift)
  function onOtherRoad(lat, lon, c) {
    if (c.accuracy > OTHER_ACC_M) return null;
    var ways = roadsHere(lat, lon);
    if (!ways) return null;
    var p = { lat: lat, lon: lon }, best = null, bestD = OTHER_WAY_M;
    ways.forEach(function (w) {
      if (!nearBB(w, lat, lon, OTHER_WAY_M)) return;
      for (var i = 0; i < w.geometry.length - 1; i++) {
        var g0 = w.geometry[i], g1 = w.geometry[i + 1], d = distToSegM(p, g0, g1);
        if (d >= bestD) continue;
        var b = bearing({ lat: g0.lat, lng: g0.lon }, { lat: g1.lat, lng: g1.lon });
        if (Math.min(angDiff(b, c.heading), angDiff(b + 180, c.heading)) > OTHER_DEG) continue;
        bestD = d; best = w;
      }
    });
    if (!best) return null;
    var car = carOnRoute(lat, lon);
    if (!car) return null;
    // v103b (18 Dec log, Jan Smuts Drive 59 km/h, 120 m before the Twelfth Avenue turn: "on a different road", a needless reroute):
    // roads split into turn lanes and slip roads just before a junction, so the rule waits until the next turn is behind the car
    var st = steps && steps[stepIdx];
    var stAl = stepAlong, held = null;   // v116: a guard now only notes why; the log says when it really held back a reroute
    if (st && st.type !== 'arrive' && st.type !== 'stop') {
      var jal = stAl(st);
      // v115 (24 Dec 14:31 and 17:28, "keep right" forks and ramps): a fork or exit is guarded longer ahead (500 m), and 300 m after it
      if (jal != null && jal >= car.along - 5 && jal - car.along < (st.type === 'fork' ? OTHER_FORK_M : OTHER_JUNC_M)) held = (st.type === 'fork' ? 'fork' : 'turn') + ' ahead: ' + stepWords(st) + ' in ' + Math.round(jal - car.along) + ' m';
    }
    var pv = steps && stepIdx > 0 ? steps[stepIdx - 1] : null;
    if (pv && pv.type === 'fork') { var pal = stAl(pv); if (pal != null && car.along - pal > -5 && car.along - pal < OTHER_FORK_BEHIND_M) held = held || 'just past a fork: ' + stepWords(pv) + ' ' + Math.round(car.along - pal) + ' m ago'; }
    // within 10 m of the route line: on its road (the other carriageway or a split way is not "another road")
    if (car.off <= OTHER_OFF_M) return false;
    // v132 (1 Jan 11:40, on the freeway with GPS +-10 m, 13 m from the line: two needless reroutes): where the route runs on a freeway, a weak
    // fix widens that to its accuracy + 5 m (17 m at most, the rule is off above 12). In town nothing changes: parallel streets are close there.
    if (car.off <= c.accuracy + 5) {
      var on = pointAlong(car.along);
      if (ways.some(function (w) { return w.tags.highway === 'motorway' && nearBB(w, on.lat, on.lng, 20) && wayDistM(w, on.lat, on.lng) <= 12; })) return false;
    }
    var total = routeCum[routeCum.length - 1], hit = 0, n = 0;
    [-15, -5, 5, 15, 25, 35].forEach(function (o) {
      var m = car.along + o;
      if (m < 0 || m > total) return;
      n++;
      var q = pointAlong(m);
      if (wayDistM(best, q.lat, q.lng) <= OTHER_ON_M) hit++;
    });
    if (n < 3) return held ? false : null;   // v116 (Odin): as v115, a guard answered false
    if (hit < 2 && held) {
      if (Date.now() - otherHeldLogAt > 15000) { otherHeldLogAt = Date.now(); dlog('reroute held back (on a different road, ' + Math.round(car.off) + ' m off, road ' + (best.tags && (best.tags.name || best.tags.ref) || 'unnamed') + '): ' + held); }   // v116
      return false;
    }
    return hit < 2;
  }
  var otherHeldLogAt = 0;
  function routeHead(lat, lon) { try { var car = carOnRoute(lat, lon); return Math.round((bearing(pointAlong(car.along), pointAlong(car.along + TURN_AHEAD_M)) + 360) % 360); } catch (e) { return '?'; } }   // v122, log only
  // True when the car points well away from where the route goes from the spot the car is level with
  function turnedOff(lat, lon, c) {
    if (c.accuracy > TURN_ACC_M) return false;
    var car = carOnRoute(lat, lon), total = routeCum[routeCum.length - 1];
    if (!car || total - car.along < TURN_AHEAD_M) return false;
    return angDiff(c.heading, bearing(pointAlong(car.along), pointAlong(car.along + TURN_AHEAD_M))) > TURN_DEG;
  }
  // True when the GPS direction shows the car has left the route: turned a way the route does not go, moving steadily
  // away at an angle to it, or driving the wrong way along it
  function fastCheck(lat, lon, c, stamp) {
    if (stamp === lastFixStamp) return false;          // the same fix again
    if (lastFixStamp && stamp - lastFixStamp > FAST_FIX_GAP_MS) fastReset();
    lastFixStamp = stamp;
    if (!trustedHeading(c)) { fastReset(); return false; }
    var r = routeDirection(lat, lon, c.heading);
    if (r.off === Infinity) { fastReset(); return false; }
    agreeN = r.agrees ? agreeN + 1 : 0;
    if (agreeN >= 2) { armed = true; if (r.off <= OTHER_OFF_M) unarmedReroutes = 0; }   // v103: on a parallel road 10-25 m away the retry back-off stays
    var was = prevOff;
    prevOff = r.off;
    if (!armed || distM(lat, lon, toPt.lat, toPt.lng) <= FAST_DEST_M) { awayRun = null; wrongRun = null; turnN = 0; otherRun = null; fastSince = 0; return false; }
    var before = awayRun ? awayRun.last : was;
    if (r.off > AWAY_M && r.diff > AWAY_DEG && before != null && r.off > before) {
      if (!awayRun) awayRun = { n: 0, first: r.off };
      awayRun.n++;
      awayRun.last = r.off;
    } else awayRun = null;
    if (r.diff > WRONG_DEG && (lastKmh == null || lastKmh >= WRONG_MIN_KMH)) {
      if (!wrongRun) wrongRun = { at: stamp, lat: lat, lon: lon };
    } else wrongRun = null;
    turnN = r.off > TURN_M && was != null && r.off > was && turnedOff(lat, lon, c) ? turnN + 1 : 0;
    var oo = onOtherRoad(lat, lon, c);
    if (oo === true) { if (!otherRun) otherRun = { n: 0, lat: lat, lon: lon }; otherRun.n++; }
    else if (oo === false) otherRun = null;
    var otherDue = !!otherRun && otherRun.n >= OTHER_FIXES && distM(otherRun.lat, otherRun.lon, lat, lon) >= OTHER_MOVE_M;
    fastSince = awayRun || wrongRun || turnN || otherRun ? (fastSince || stamp) : 0;
    if (turnN >= TURN_FIXES || otherDue) return true;
    if (awayRun && awayRun.n >= AWAY_FIXES && awayRun.last - awayRun.first >= AWAY_RISE_M) return true;
    return !!wrongRun && stamp - wrongRun.at >= WRONG_MS && distM(wrongRun.lat, wrongRun.lon, lat, lon) >= WRONG_MOVE_M;
  }
  // 100 m driven forward along the route also ends the longer waits (slow traffic or weak GPS gives no heading)
  function noteKept(lat, lon) {
    if (!unarmedReroutes) { keptFrom = null; return; }
    var car = carOnRoute(lat, lon);
    if (!car || car.off > AGREE_M) { keptFrom = null; return; }
    if (keptFrom == null || car.along < keptAt - 15 || car.along > keptAt + 60) keptFrom = car.along;
    keptAt = car.along;
    if (car.along - keptFrom >= KEPT_M) { unarmedReroutes = 0; keptFrom = null; }
  }
  // Time needed since the last attempt. It grows while new routes never reach the car (car park, unmapped road)
  var lastRerouteNext = '';
  function rerouteGap(base) {
    var n = unarmedReroutes;
    return Math.max(base, n >= 4 ? 60000 : n === 3 ? 40000 : n === 2 ? 20000 : 0);
  }

  // v69 (drivelog_15, 7 Dec): roadworks kept Yasin from Shireen's house; he picked her up about 110 m away and drove on.
  // The stop was never within 50 m, so it stayed "to do"; the road he took was part of the route AFTER her stop, so he
  // was never off the route and nothing rerouted; the directions stayed on a turn he never took for 23 minutes, silent.
  // Now the next stop also counts as reached when the car
  //  - waits (under 5 km/h) for 20 s within 150 m of it (picked up near the stop), or
  //  - after coming within 300 m of it, is on the route past it and 150 m further away again (picked up nearby and
  //    drove on along the route). Off the route this never counts: a wrong turn just short of a stop leads back to it.
  // Either way the route is worked out again from here (the remaining stops, then the destination). A stop the car
  // never came within 300 m of and is now past on the route: a reroute (which leads back to it), as when off the route.
  var STOP_WAIT_M = 150, STOP_WAIT_MS = 20000, STOP_NEAR_M = 300, STOP_AWAY_M = 150;
  // v77 (drivelog_19, Shireen 16:50): two quick "moving away from the route" reroutes within 20 s while pulling up to the
  // stop, each with the stop still in it, sent the car round the block ("turn right onto Geelhout Road", then "turn left
  // onto Geelhout Road") until the stop was counted at 50 m. Within this distance of the next stop the quick rule is held;
  // the plain rule (more than 50 m off the route for 4 s) and the stop rules still work.
  var STOP_HOLD_M = 150;
  // v112 (24 Dec 12:34 and 23 Dec 07:00, Shireen on Grass Street): the stop's pin sits 60-70 m off the road, so the plain rule (more than 50 m off
  // for 4 s) sent for a route that looped round to the pin, and about 10 s later the stop was counted at 50 m and the route was asked for again.
  // Within STOP_FARHOLD_M of the next stop, below 30 km/h, the plain rule now waits, for at most STOP_FARHOLD_MS once per stop; after that it works as before.
  var STOP_FARHOLD_M = 120, STOP_FARHOLD_MS = 20000;
  var stopWait = null, stopRerouteDue = false, stopAlongC = null;
  // where the stop's own step is on the route: the steps are walked in order (as skipTurnsBehind does), so a route that
  // passes near the stop earlier (and loops round to reach it) does not count that earlier pass. Cached per route.
  function stopOnRoute(s) {
    if (!steps || !routePts || !routeCum) return null;
    if (stopAlongC && stopAlongC.gen === routeGen && stopAlongC.s === s) return stopAlongC.p;
    var at = 0, p = null;
    for (var j = 1; j < steps.length; j++) {
      var q = projectOn(routePts, routeCum, steps[j].lat, steps[j].lon, at, 300);
      if (!q) break;
      at = q.seg;
      if (steps[j].type === 'stop' && steps[j].ref === s) { p = q; break; }
    }
    stopAlongC = { gen: routeGen, s: s, p: p };
    return p;
  }
  function pastStopOnRoute(lat, lon, s) {
    var sp = stopOnRoute(s);
    if (!sp || sp.off > 120) return false;
    var car = projectOn(routePts, routeCum, lat, lon, 0, 0);
    return !!(car && car.off < 40 && car.along > sp.along + 100);
  }
  // true = it acted (stop counted, or reroute asked): checkRoute stops here
  function stopNotReached(lat, lon, offM, now) {
    // a stop was counted but its reroute failed: the car is still on the old route (which leads to it), so ask again
    if (stopRerouteDue && !routing && now >= rerouteHoldUntil && now - lastReroute > REROUTE_GAP_MS) {
      lastReroute = now;
      dlog('reroute: again after a counted stop');
      setStatus('Rerouting…');
      drawRoute(L.latLng(lat, lon), toPt, true);
      return true;
    }
    var nx = viaList()[0];
    if (!nx || !nx.pt) { stopWait = null; return false; }
    var d = distM(lat, lon, nx.pt.lat, nx.pt.lng), nm = nx.input.value.trim() || 'the stop';
    if (nx.closest == null || d < nx.closest) nx.closest = d;
    if (d < STOP_WAIT_M && lastKmh != null && lastKmh < 5) {
      if (!stopWait || stopWait.s !== nx) stopWait = { s: nx, since: now };
    } else stopWait = null;
    var waited = !!(stopWait && now - stopWait.since >= STOP_WAIT_MS);
    // moving away again while ON the route past the stop. Off the route it is never counted (a wrong turn a little short
    // of the stop must still lead back to it); a pickup away from the stop off the route is caught by the wait rule.
    var pastOn = d > nx.closest + STOP_AWAY_M && offM <= OFF_ROUTE_M && pastStopOnRoute(lat, lon, nx);
    if (waited || (pastOn && nx.closest < STOP_NEAR_M)) {
      dlog('stop counted as reached: ' + nm + ', ' + (waited ? 'waited 20 s ' + Math.round(d) + ' m from it' : 'drove on after coming ' + Math.round(nx.closest) + ' m from it, now ' + Math.round(d) + ' m away'));
      stopWait = null;
      markStopDone(nx);
      stopRerouteDue = true;
      cancelRouting();   // a reroute still loading was asked with this stop in it: ask again without it
      lastReroute = now;
      setStatus('Rerouting…');
      drawRoute(L.latLng(lat, lon), toPt, true);
      return true;
    }
    if (pastOn && !routing && now >= rerouteHoldUntil && now - lastReroute > rerouteGap(REROUTE_GAP_MS)) {
      lastReroute = now;
      unarmedReroutes++;
      dlog('reroute: past ' + nm + ' on the route without coming within ' + STOP_NEAR_M + ' m of it (closest ' + Math.round(nx.closest) + ' m), try ' + unarmedReroutes);
      setStatus('Rerouting…');
      drawRoute(L.latLng(lat, lon), toPt, true);
      return true;
    }
    return false;
  }

  // v88 (drivelog_33, 15 Dec): 6 of the reroutes were "off route 4 s, 56-84 m off, 0 km into the route": a new route starts on the
  // road nearest the car, which can be 60-80 m away (driveway, unnamed road), so the car looked off a route it had not joined yet and
  // was sent for a new one that started in the same place. Until the car has been on the route once, the plain "more than 50 m off
  // for 4 s" rule waits, as long as the car is still within NOJOIN_M of where the route was asked. Past that it works as before.
  // v115 (23 Dec 17:50, 24 Dec 17:04: route asked from a rough fix, 73-110 m accuracy, then "off the route, 0 km in" at once): the not-joined-yet
  // window grows by that fix's accuracy (at most 150 m more).
  var NOJOIN_M = 150, joinedRoute = true, routeAskedAt = null, routeAskedAcc = 0, lastAccM = 0, routeAskedAt0 = 0, tripLogAt = 0;
  // v116: one line of where the car is on the route, in words and metres (never coordinates)
  function tripBits(lat, lon, off) { try { return tripBits0(lat, lon, off); } catch (e) { return 'trip details unavailable (' + String(e && e.message).slice(0, 40) + ')'; } }
  function tripBits0(lat, lon, off) {
    var car = routePts ? carOnRoute(lat, lon) : null, total = routeCum && routeCum.length ? routeCum[routeCum.length - 1] : 0;
    var nxs = steps && steps[stepIdx], pvs = steps && stepIdx > 0 ? steps[stepIdx - 1] : null, na = stepAlong(nxs), pa = stepAlong(pvs);
    return (car ? (car.along / 1000).toFixed(1) + ' of ' + (total / 1000).toFixed(1) + ' km' : 'off the line') + ', ' + (off < OFF_ROUTE_M ? 'under ' + OFF_ROUTE_M : Math.round(off)) + ' m off' + (car ? ' (' + Math.round(car.off) + ' to the line)' : '') +
      ', next ' + stepWords(nxs) + (na != null && car ? ' in ' + Math.round(na - car.along) + ' m' : '') + ', prev ' + stepWords(pvs) + (pa != null && car ? ' ' + Math.round(car.along - pa) + ' m ago' : '') + ', step ' + stepIdx + ' of ' + (steps ? steps.length - 1 : 0);
  }
  var weakLogAt = 0, footLogAt = 0;
  // v127 (29 Dec 16:54, and 27 Dec 18:18): parked 35 m from the destination with the route driven to its end, "arrived" (within 30 m) never came and he
  // had to close the trip himself. Standing END_STAND_MS within END_M, no stop and no turn still ahead, is arrived too.
  var END_M = 60, END_STAND_MS = 10000, endT = 0;
  function stoodAtEnd(lat, lon, c) {
    var st = steps && steps[stepIdx], car = null, al;
    var ok = st && routePts && routeFromGps && leftDest && lastDroveLL && !viaList().length && lastKmh != null && lastKmh < 5 && c && c.accuracy <= 30 &&
      distM(lat, lon, toPt.lat, toPt.lng) <= END_M && !!(car = carOnRoute(lat, lon)) && car.off <= 40 && routeCum[routeCum.length - 1] - car.along <= END_M &&
      ((al = stepAlong(steps[Math.max(0, steps.length - 2)])) == null ? st.type === 'arrive' : car.along - al >= 10);   // the last turn itself is behind: a step counts as passed 25 m before its corner (Odin: ended at the robot there)
    if (!ok) { endT = 0; return false; }
    if (!endT) endT = Date.now();
    return endDue();
  }
  function endDue() {
    if (!endT || Date.now() - endT < END_STAND_MS) return false;
    if (!lastLatLng || distM(lastLatLng.lat, lastLatLng.lng, toPt.lat, toPt.lng) > END_M) { endT = 0; return false; }   // another destination chosen meanwhile (Odin)
    dlog('arrived: standing at the end of the route, ' + Math.round(distM(lastLatLng.lat, lastLatLng.lng, toPt.lat, toPt.lng)) + ' m from the destination');
    return true;
  }
  function arrivedNow() {
    setStatus('You have arrived');
    setTimeout(function () { setStatus(''); }, 4000);
    var wasNav = !!steps;
    wayDone(toPt.lat, toPt.lng);   // v118
    var arrPt = toPt, arrName = toEl.value;
    cancelRouting();   // a reroute still loading must not bring the route back
    clearRoute(true);
    resetStops();
    offerSaveArrived(arrPt, arrName);
    if (wasNav) speak('You have arrived');
  }
  function checkRoute(lat, lon, coords, stamp) {
    if (!routePts || !toPt) return;
    // reached the next stop?
    var nx = viaList()[0];
    if (nx && routeFromGps && distM(lat, lon, nx.pt.lat, nx.pt.lng) < 50) {
      markStopDone(nx);
      // v70: drivelog_16 (8 Dec): Shireen was reached from the side; the route still looped round to her stop, so the
      // directions said "Turn left onto Firethorn Street" and "In 100 metres, stop at Shireen" for 3 min until a normal
      // reroute. When the stop's own step is not the next one, work the route out again now without it.
      // Only when the route still has a long way to go to the stop (150 m along it): a stop a few houses round the
      // last corner is reached within 50 m before that turn is passed, and must not reroute an ordinary pickup.
      var sp = stopOnRoute(nx), car = carOnRoute(lat, lon);
      if (sp && car && sp.along - car.along > 150 &&
          steps && steps.some(function (x, j) { return j > stepIdx && x.type === 'stop' && x.ref === nx; })) {
        dlog('stop reached before its step on the route (the route went round to it): route worked out again without it');
        stopWait = null;
        stopRerouteDue = true;
        cancelRouting();
        lastReroute = Date.now();
        setStatus('Rerouting…');
        drawRoute(L.latLng(lat, lon), toPt, true);
        return;
      }
    }
    // arrived: not while stops are still to do (unless nav is already on the final leg)
    var door = doorDist(lat, lon, doorsNow());   // v128: the nearest entrance
    if (door > 100 || (routeStartPt && distM(lat, lon, routeStartPt.lat, routeStartPt.lng) > 150)) leftDest = true;
    var onFinal = (leftDest || !routeViaS.length) && (!viaList().length || !steps || (steps[stepIdx] && steps[stepIdx].type === 'arrive'));
    var stood = stoodAtEnd(lat, lon, coords);   // v127
    // v130: passing the destination on the other side of the road, with a U-turn (or a block) still to drive, is not arrived. Slowing down there is.
    var pc = lastKmh != null && lastKmh >= 15 && distM(lat, lon, toPt.lat, toPt.lng) < 30 ? carOnRoute(lat, lon) : null, passing = !!pc && pc.off <= 20 && routeCum[routeCum.length - 1] - pc.along > 150;
    if (passing && onFinal) passedTo = toPt;   // parked opposite after all: parkedByDoor ends the trip, however far the U-turn is
    if (onFinal && (stood || (distM(lat, lon, toPt.lat, toPt.lng) < 30 && !passing) || (door < 30 && lastKmh != null && lastKmh < 15) || parkedByDoor())) {   // v128: another entrance only when slow, not driving past it
      arrivedNow(); return; }
    if (!routeFromGps) return; // custom start: no rerouting
    updateProgress(lat, lon);
    noteKept(lat, lon);
    var fast = fastCheck(lat, lon, coords, stamp);
    if (fast && nx && nx.pt && distM(lat, lon, nx.pt.lat, nx.pt.lng) < STOP_HOLD_M) fast = false;   // v77
    var p = { lat: lat, lon: lon }, min = Infinity;
    for (var i = 0; i < routePts.length - 1; i++) {
      var d = distToSegM(p, routePts[i], routePts[i + 1]);
      if (d < min) min = d;
      if (min < OFF_ROUTE_M) break;
    }
    var now = Date.now();
    if (now - tripLogAt > 15000) { tripLogAt = now; dlog('trip: ' + tripBits(lat, lon, min) + ', ' + (lastKmh != null ? Math.round(lastKmh) : '?') + ' km/h, GPS +-' + (coords && coords.accuracy != null ? Math.round(coords.accuracy) : '?') + ' m, on ' + (streetShown || 'an unnamed road') + ', limit ' + (currentLimit == null ? '?' : currentLimit) + (limitGuess ? ' (guess)' : '')); }   // v116
    var far = false;                       // the plain rule: well off the route for a while
    if (min > OFF_ROUTE_M) {
      if (!offSince) offSince = now;
      else far = now - offSince > OFF_ROUTE_MS;
    } else { offSince = 0; if (!joinedRoute && routeAskedAt) dlog('joined the route, ' + Math.round(distM(lat, lon, routeAskedAt.lat, routeAskedAt.lon)) + ' m from where it was asked (asked at GPS +-' + Math.round(routeAskedAcc || 0) + ' m)'); joinedRoute = true; }   // v116
    if (far && coords && coords.accuracy > 50 && min <= coords.accuracy) {   // v117 (26 Dec, Century City parking: "62 m off" at GPS +-108 m, rerouted twice): inside the GPS error the car may well be on the route
      far = false;
      if (now - weakLogAt > 60000) { weakLogAt = now; dlog('reroute held back: ' + Math.round(min) + ' m off but GPS only good to ' + Math.round(coords.accuracy) + ' m'); }
    }
    if (far && !joinedRoute && routeAskedAt && distM(lat, lon, routeAskedAt.lat, routeAskedAt.lon) < NOJOIN_M + Math.min(150, routeAskedAcc)) { far = false; offSince = offSince || now; }   // v88
    if (far && nx && nx.pt && lastKmh != null && lastKmh < 30 && min < 90 && distM(lat, lon, nx.pt.lat, nx.pt.lng) < STOP_FARHOLD_M) {   // v112 (Odin: not when clearly driving away, over 90 m off the route)
      if (!nx.farHoldSince) nx.farHoldSince = now;
      if (now - nx.farHoldSince < STOP_FARHOLD_MS) far = false;
    }
    if (stopNotReached(lat, lon, min, now)) return;
    if (routing || now < rerouteHoldUntil) return;
    if (onFoot()) {
      if ((fast || far) && now - footLogAt > 60000) { footLogAt = now; dlog('reroute held back: walking pace, not driven for ' + Math.round((now - lastDroveT) / 60000) + ' min'); }
      return;
    }
    var since = now - lastReroute;
    var nextNm = steps && steps[stepIdx] && steps[stepIdx].name ? steps[stepIdx].name : '';
    // v111: asked again for the same next street (Dale Road x3, 24 Dec log)
    // v127 (29 Dec 07:04 and 16:31): not when he is more than OFF_ROUTE_M off it. He drove past the turns of the new route and it stayed for 25 s, 95 to 119 m off.
    var sameNext = !!nextNm && nextNm === lastRerouteNext && now - lastReroute < 120000 && min <= OFF_ROUTE_M;
    if ((fast && since > rerouteGap(sameNext ? Math.max(FAST_GAP_MS, 25000) : FAST_GAP_MS)) || (far && since > rerouteGap(REROUTE_GAP_MS))) {
      lastReroute = now; lastRerouteNext = nextNm;
      wayLeft(coords && coords.accuracy != null ? coords.accuracy : 999);   // v118
      unarmedReroutes++;
      // drive log: why, and where in words (the log never holds coordinates): how far along the route, the street the car
      // is on and the street the route wanted next, so a needless reroute can be told from a real one
      var along = routeCum && routeCum.length ? Math.round(updProgAlong(lat, lon) / 100) / 10 : null;
      dlog('reroute: ' + (fast ? (turnN >= TURN_FIXES ? 'turned off the route' : otherRun && otherRun.n >= OTHER_FIXES ? 'on a different road than the route' : wrongRun ? 'driving the wrong way along the route' : 'moving away from the route') : 'off the route for ' + Math.round((now - offSince) / 1000) + ' s') +
           ', ' + (min < OFF_ROUTE_M ? 'under ' + OFF_ROUTE_M : Math.round(min)) + ' m off' + (along != null ? ', ' + along + ' km into the route' : '') +
           ', on ' + (streetShown || 'an unnamed road') + ', route next: ' + (steps && steps[stepIdx] && steps[stepIdx].name ? steps[stepIdx].name : '?') +
           ', ' + (lastKmh != null ? Math.round(lastKmh) : '?') + ' km/h, GPS +-' + (coords && coords.accuracy != null ? Math.round(coords.accuracy) : '?') + ' m, try ' + unarmedReroutes +
           // v116: the full story
           ' | ' + tripBits(lat, lon, min) + ', heading ' + Math.round(heading) + ', route heading ' + routeHead(lat, lon) + ', joined route ' + (joinedRoute ? 'yes' : 'no') + ', route asked ' + (routeAskedAt0 ? Math.round((now - routeAskedAt0) / 1000) + ' s ago' : '?') + ' at GPS +-' + Math.round(routeAskedAcc || 0) + ' m, offSince ' + (offSince ? Math.round((now - offSince) / 1000) + ' s' : '0') + ', turnN ' + turnN + ', otherRun ' + (otherRun ? otherRun.n : 0));
      fastSince = 0; awayRun = null; wrongRun = null; turnN = 0; otherRun = null;
      notePassBy();   // v131
      setStatus('Rerouting…');
      drawRoute(L.latLng(lat, lon), toPt, true);
    }
  }

  // v117 (26 Dec 09:21, Century City): GPS died in the parking garage, "arrived" (within 30 m) never came, and the trip stayed on for
  // hours: GPS service running, turns still waiting. Parked within PARK_M of the destination with no stops left and not
  // driving for PARK_MS now ends the trip.
  var PARK_M = 250, PARK_MS = 240000, PARK_MOVE_M = 40, PARK_LEFT_M = 400, lastDroveLL = null, lastDroveT = 0, lastSeenKmh = 0, parkLL = null, parkT = 0, standLL = null;
  function noteDrove(lat, lon, kmh, acc) {
    if (acc > 50) return;
    if (kmh != null) { lastSeenKmh = kmh; noteWheels(kmh); }
    if (kmh != null && kmh >= 10) { lastDroveLL = { lat: lat, lon: lon }; lastDroveT = Date.now(); if (steps && routeFromGps) noteTrip(); }
    if (kmh != null) { if (kmh >= 7) standLL = null; else if (kmh < 3 && (!standLL || (Date.now() - lastDroveT < 60000 && distM(standLL.lat, standLL.lon, lat, lon) > 15))) standLL = { lat: lat, lon: lon }; }   // v128: where the car stopped (also after creeping on into a parking); walking off later does not move it
    // the place the car has stood: any 40 m of movement (a slow queue too) starts the wait again
    if (!parkLL || distM(parkLL.lat, parkLL.lon, lat, lon) > PARK_MOVE_M) { parkLL = { lat: lat, lon: lon }; parkT = Date.now(); }
  }
  // v119 (26 Dec 17:38, parked at the Waterfront and walked off): 3 reroutes and "Turn left now" on foot, trip on for 12 minutes more.
  // On foot = drove on this trip, then nothing over 10 km/h for 2 minutes, and slow now. A traffic jam looks the same, so on the line nothing changes.
  function onFoot() { return !!lastDroveLL && Date.now() - lastDroveT > 120000 && lastKmh != null && lastKmh < 8; }
  function endParked(why) {
    dlog('trip ended: ' + why);
    var pt = toPt, nm = toEl.value;
    wayDone(pt.lat, pt.lng);
    cancelRouting(); clearRoute(true); resetStops();
    flash('Trip ended: parked near your destination', false, 8000);
    offerSaveArrived(pt, nm);
    speak('Trip ended');
  }
  // v128: standing DOOR_STAND_MS close to an entrance is arrived, also when the route still wants to go round the corner (30 Dec: parked at the other side)
  var DOOR_STAND_MS = 75000, passedTo = null;
  function parkedByDoor() {
    if (!steps || !routePts || !toPt || !routeFromGps || !lastDroveLL || !parkLL || !leftDest || viaList().length || (lastKmh != null && lastKmh >= 5) || lastSeenKmh >= 5 || Date.now() - parkT < DOOR_STAND_MS) return false;
    var d = doorDist(parkLL.lat, parkLL.lon, doorsNow()), car = carOnRoute(parkLL.lat, parkLL.lon);
    if (d > END_M || !car || (passedTo !== toPt && routeCum[routeCum.length - 1] - car.along > PARK_LEFT_M)) return false;
    dlog('arrived: standing ' + Math.round((Date.now() - parkT) / 1000) + ' s, ' + Math.round(d) + ' m from an entrance');
    return true;
  }
  // v129: parked at the destination with a pickup still open (not coming, or driven past): the trip never ended
  var OPEN_STAND_MS = 300000;
  function parkedPickupOpen() {
    var via = viaList(), n = via.length, at = standLL || parkLL;
    if (!steps || !routePts || !toPt || !routeFromGps || routing || !lastDroveLL || !parkLL || !leftDest || !n) return false;
    if (Date.now() - lastDroveT < OPEN_STAND_MS || Date.now() - parkT < 60000) return false;   // still for a minute now: creeping in a queue is not parked
    if (distM(parkLL.lat, parkLL.lon, at.lat, at.lon) > 150 || doorDist(at.lat, at.lon, doorsNow()) > END_M) return false;   // moved on since that stop
    if (via.some(function (s) { return distM(s.pt.lat, s.pt.lng, toPt.lat, toPt.lng) < 150; })) return false;   // a pickup at the destination: waiting there is expected
    if (routeStartPt && distM(routeStartPt.lat, routeStartPt.lng, toPt.lat, toPt.lng) < 150 && !stops.some(function (s) { return s.done; })) return false;   // round trip, back home before the first pickup
    endParked('parked at the destination for ' + Math.round((Date.now() - lastDroveT) / 60000) + ' min, ' + n + ' pickup(s) not done');
    return true;
  }
  function parkTick() {
    if (parkedPickupOpen()) return;
    if (!steps || !routePts || !toPt || !routeFromGps || routing || !lastDroveLL || !parkLL || !leftDest || viaList().length) return;
    if (endDue() || parkedByDoor()) { arrivedNow(); return; }   // v127: the phone sends few fixes, or none, while the car stands
    var still = Date.now() - lastDroveT, me = lastLatLng, near = distM(lastDroveLL.lat, lastDroveLL.lon, toPt.lat, toPt.lng);
    if (near <= 1000 && still > 300000 && me) {        // parked further off and walked away, or no GPS since (garage)
      var c0 = carOnRoute(me.lat, me.lng);
      if ((c0 && c0.off > OFF_ROUTE_M && distM(me.lat, me.lng, lastDroveLL.lat, lastDroveLL.lon) > 100) || (Date.now() - lastFixT > 300000 && lastSeenKmh < 15))   /* at the car (petrol, waiting for someone) or in a tunnel: the trip stays */ { endParked('left the car ' + Math.round(near) + ' m from the destination, not driving for ' + Math.round(still / 60000) + ' min'); return; }
    }
    if (Date.now() - parkT < PARK_MS) return;
    var d = distM(parkLL.lat, parkLL.lon, toPt.lat, toPt.lng), car = carOnRoute(parkLL.lat, parkLL.lon);
    if (d > PARK_M || !car || routeCum[routeCum.length - 1] - car.along > PARK_LEFT_M) return;   // passing near it on the way somewhere: not there yet
    endParked('parked ' + Math.round(d) + ' m from the destination, standing for ' + Math.round((Date.now() - parkT) / 60000) + ' min');
  }
  setInterval(parkTick, 15000);

  // ---------- Speed cameras (from OpenStreetMap) ----------
  var CAM_KEY = 'yb-maps-cams';
  var CAM_RADIUS_M = 10000, CAM_REFETCH_M = 4000, CAM_WARN_M = 500, CAM_CLEAR_M = 800, CAM_SAME_M = 30;
  var cams = [], camCenter = null, camBusy = false, camLastTry = 0, camWarned = {};
  var camSaidAt = 0, CAM_SAY_GAP_MS = 25000;   // Android app (v16)
  var camLayer = L.layerGroup().addTo(map);
  var camIcon = L.divIcon({ className: 'cam-icon', html: '<div>📷</div>', iconSize: [28, 28], iconAnchor: [14, 14] });

  function drawCams() {
    camLayer.clearLayers();
    cams.concat(corrCams).forEach(function (c) {
      L.marker([c.lat, c.lon], { icon: camIcon, interactive: false, keyboard: false }).addTo(camLayer);
    });
  }
  try {
    var savedCams = JSON.parse(localStorage.getItem(CAM_KEY) || 'null');
    if (savedCams && savedCams.cams) { cams = savedCams.cams; camCenter = savedCams.center; drawCams(); }
  } catch (e) {}

  // the cameras of the kept route roads that the 10 km list does not already have
  function rebuildCorrCams() {
    var seen = {};
    cams.forEach(function (c) { seen[c.id] = 1; });
    corrCams = [];
    corridors.forEach(function (c) {
      c.cams.forEach(function (k) { if (!seen[k.id]) { seen[k.id] = 1; corrCams.push(k); } });
    });
    drawCams();
  }
  rebuildCorrCams();

  function fetchCams(lat, lon) {
    var now = Date.now();
    if (camBusy || now - camLastTry < 30000) return;
    if (camCenter && distM(camCenter.lat, camCenter.lon, lat, lon) < CAM_REFETCH_M) return;
    camBusy = true;
    camLastTry = now;
    var a = 'around:' + CAM_RADIUS_M + ',' + lat.toFixed(5) + ',' + lon.toFixed(5);
    var q = '[out:json][timeout:25];(node["highway"="speed_camera"](' + a + ');node["enforcement"="maxspeed"](' + a + '););out;';
    overpass(q, 15000)
      .then(function (data) {
        var seen = {};
        cams = [];
        (data.elements || []).forEach(function (e) {
          if (e.lat == null || seen[e.id]) return;
          seen[e.id] = 1;
          cams.push({ id: e.id, lat: e.lat, lon: e.lon, max: parseMaxspeed(e.tags && e.tags.maxspeed) });
        });
        camCenter = { lat: lat, lon: lon };
        try { localStorage.setItem(CAM_KEY, JSON.stringify({ cams: cams, center: camCenter })); } catch (e) {}
        rebuildCorrCams();
      })
      .catch(function () {})
      .then(function () { camBusy = false; });
  }

  function angDiff(a, b) {
    var d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  // The warning may have to wait, so check when it is spoken that the camera is still ahead
  // Entries within CAM_SAME_M of each other share one warning, said while any of them is still ahead.
  function sayCam(c, lim) {
    if (muted) return;
    var all = (sayNow ? [sayNow] : []).concat(sayQueue);
    for (var i = 0; i < all.length; i++) {
      var group = all[i].kind === 'cam' && all[i].text.group;
      var missed = all[i] === sayNow && !(all[i].text && all[i].text.slow) &&     // already spoken without
                   lim != null && lastKmh != null && lastKmh > lim + 3;           // "slow down": say it again
      if (!missed && group && group.some(function (g) { return distM(g.c.lat, g.c.lon, c.lat, c.lon) < CAM_SAME_M; })) {
        group.push({ c: c, lim: lim });
        return;
      }
    }
    var words = function () {
      var me = lastLatLng;
      var ahead = words.group.filter(function (g) {
        return distM(me.lat, me.lng, g.c.lat, g.c.lon) <= CAM_CLEAR_M &&
               angDiff(bearing(me, L.latLng(g.c.lat, g.c.lon)), heading) <= 90 &&
               camAhead(g.c, me.lat, me.lng, distM(me.lat, me.lng, g.c.lat, g.c.lon)) != null;   // v118: the route may have changed meanwhile
      });
      if (!ahead.length) return null;                       // passed
      var slow = ahead.some(function (g) { return g.lim != null && lastKmh != null && lastKmh > g.lim + 3; });
      words.slow = slow;
      return 'Speed camera ahead' + (slow ? ', slow down' : '');
    };
    words.group = [{ c: c, lim: lim }];
    speak(words, 'cam');
  }
  var CAM_MIN_MS = 5;   // 18 km/h
  // v118 (Yasin 26 Dec: "only if it's on the route I'm taking"): metres to a camera ahead on the way being driven, or null.
  // With a route: the camera must be at the route line, ahead. Without one: on the road the car is on.
  // Before, any camera within 500 m and 45 degrees of straight ahead was called, on side roads and across the freeway too.
  function camRoad(c) {          // the road nearest to the camera (from the roads kept on the phone), or null when unknown
    var ways = roadsHere(c.lat, c.lon), best = null, bd = 30;
    (ways || []).forEach(function (w) {
      if (!nearBB(w, c.lat, c.lon, 30)) return;
      for (var i = 0; i < w.geometry.length - 1; i++) {
        var a = w.geometry[i], b = w.geometry[i + 1], d = distToSegM(c, a, b);
        if (d < bd) { bd = d; best = { w: w, d: d, brg: bearing({ lat: a.lat, lng: a.lon }, { lat: b.lat, lng: b.lon }) }; }
      }
    });
    return best;
  }
  function wayName(w) { return w && w.tags ? w.tags.name || w.tags.ref || '' : ''; }
  function sameRoad(a, b) { a = a || {}; b = b || {}; return (!a.name && !a.ref) || (!b.name && !b.ref) || (!!a.name && a.name === b.name) || (!!a.ref && a.ref === b.ref); }
  function camAhead(c, lat, lon, d) {
    var car = routePts && routeFromGps ? carOnRoute(lat, lon) : null, cr = camRoad(c);
    if (car && car.off <= OFF_ROUTE_M) {
      var best = null;
      for (var i = car.seg; i < routePts.length - 1 && routeCum[i] - car.along <= CAM_WARN_M; i++) {
        var o = distToSegM(c, routePts[i], routePts[i + 1]);
        if (!best || o < best.off) best = { off: o, seg: i };
      }
      if (!best || best.off > 30) return null;
      var q = projectOn(routePts, routeCum, c.lat, c.lon, best.seg, 1), m = q ? q.along - car.along : -1;
      if (m < 0 || m > CAM_WARN_M) return null;
      if (best.off > 15 && cr && cr.d < best.off - 5) {      // it stands at another road: only a crossing or a differently named road is silent
        var ra = routePts[best.seg], rb = routePts[best.seg + 1], x = angDiff(bearing({ lat: ra.lat, lng: ra.lon }, { lat: rb.lat, lng: rb.lon }), cr.brg);
        if (Math.min(x, 180 - x) > 30) return null;
        var mine = camRoad({ lat: q.pt.lat, lon: q.pt.lon });
        if (mine && !sameRoad(mine.w.tags, cr.w.tags)) return null;
      }
      return m;
    }
    var ang = angDiff(bearing(L.latLng(lat, lon), L.latLng(c.lat, c.lon)), heading);
    if (ang > 45) return null;
    if (cr && curWay) {
      if (cr.w.id === curWay.id || (curWay.name && wayName(cr.w) === curWay.name)) return d;
      var y = angDiff(cr.brg, heading); return Math.min(y, 180 - y) <= 30 && d * Math.sin(ang * Math.PI / 180) <= 25 ? d : null;
    }
    return d * Math.sin(ang * Math.PI / 180) <= 25 ? d : null;       // no road data: only straight ahead
  }
  function checkCams(lat, lon, speedMs, kmh, acc) {
    if (!cams.length && !corrCams.length) return;
    var moving = speedMs != null && speedMs >= CAM_MIN_MS && !(acc > 50);   // v117: a camera was called while walking in a mall (26 Dec 09:32)
    cams.concat(corrCams).forEach(function (c) {
      var d = distM(lat, lon, c.lat, c.lon);
      if (d > CAM_CLEAR_M) { delete camWarned[c.id]; return; }
      if (!moving || d > CAM_WARN_M || camWarned[c.id]) return;
      var ahead = camAhead(c, lat, lon, d);
      if (ahead == null) return;             // not on the way being driven; looked at again with the next fix
      d = ahead;
      camWarned[c.id] = true;
      var lim = c.max != null ? c.max : (limitHeldShown ? null : currentLimit);   // v110: a held guess may be lower than the real limit
      var slow = lim != null && kmh != null && kmh > lim + 3;
      showWarn('Speed camera ahead', (Math.round(d / 50) * 50) + ' m' + (slow ? ' · slow down' : ''));
      if (Date.now() - camSaidAt < CAM_SAY_GAP_MS) { ybd('cam voice skipped, one said ' + Math.round((Date.now() - camSaidAt) / 1000) + 's ago'); return; }
      camSaidAt = Date.now();
      sayCam(c, lim);
      try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) {}
    });
  }

  // ---------- Live traffic overlay (TomTom flow tiles) ----------
  var TRAFFIC_KEY = 'yb-maps-traffic';
  var trafficOn = true;
  try { trafficOn = localStorage.getItem(TRAFFIC_KEY) !== '0'; } catch (e) {}
  var trafficLayer = null;
  var trafficBtn = document.getElementById('traffic');
  function updateTrafficUi() {
    var key = getKey();
    trafficBtn.classList.toggle('hidden', !key);
    trafficBtn.classList.toggle('on', trafficOn && !!key);
    // v105: road-by-road traffic tiles also with a route (on top of the route line): TomTom's route answer only marks
    // jams it counts as delays, the flow map also shows roads that are merely slow. Drive 18 Dec: green route, Google showed traffic
    // v106: no road-by-road tiles at all: traffic shows only on the route you are taking (coloured line); Yasin 19 Dec
    var want = false;
    if (trafficLayer && (!want || trafficLayer._ybKey !== key)) { map.removeLayer(trafficLayer); trafficLayer = null; }
    if (want && !trafficLayer) {
      var tlOpts = { maxZoom: 19, opacity: 0.85 };
      if (map.createPane) {   // Leaflet map: own layer level above the route line (the 3D map orders layers by when they were added)
        try {
          if (!map.getPane('ybflow')) { var fp = map.createPane('ybflow'); fp.style.zIndex = 450; fp.style.pointerEvents = 'none'; }
          tlOpts.pane = 'ybflow';
        } catch (e) {}
      }
      trafficLayer = L.tileLayer('https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=' + encodeURIComponent(key), tlOpts).addTo(map);
      trafficLayer._ybKey = key;
    }
  }
  trafficBtn.addEventListener('click', function () {
    trafficOn = !trafficOn;
    try { localStorage.setItem(TRAFFIC_KEY, trafficOn ? '1' : '0'); } catch (e) {}
    updateTrafficUi();
    if (routeOpts.length) renderRoutes();
  });
  updateTrafficUi();

  // Touching the map (drag / pinch) pauses auto-follow for 10 s so the map stops snapping back.
  var recenterBtn = document.getElementById('recenter');
  function holdFollow() {
    pauseFollowUntil = Math.max(pauseFollowUntil, Date.now() + 10000);
    if (previewUntil > Date.now()) previewUntil = pauseFollowUntil;   // still reading the overview: don't turn it yet
    recenterBtn.classList.remove('hidden');
  }
  var mapBox = map.getContainer();
  ['touchstart', 'touchmove', 'touchend', 'wheel', 'mousedown'].forEach(function (ev) {
    mapBox.addEventListener(ev, holdFollow, { passive: true });
  });
  recenterBtn.addEventListener('click', function () {
    pauseFollowUntil = 0;
    recenterBtn.classList.add('hidden');
    if (lastLatLng) map.setView(lastLatLng, map.getZoom(), { animate: true });
  });
  setInterval(function () { if (Date.now() > pauseFollowUntil) recenterBtn.classList.add('hidden'); }, 1000);

  // ---------- Heading-up map: while driving a route the road ahead is at the top ----------
  // The map box is made bigger than the screen (so no corners show) and turned with CSS; the arrow's own
  // rotation then cancels out and it points up. Not used while previewing a route or when north-up is chosen.
  var HEADUP_KEY = 'yb-maps-headup';   // '1' = turn the map to the driving direction (default: north-up, labels always upright)
  var northLock = true;
  try { northLock = localStorage.getItem(HEADUP_KEY) !== '1'; if (GL && localStorage.getItem(HEADUP_KEY) == null) northLock = false; } catch (e) {}
  var mapEl = document.getElementById('map');
  var compassEl = document.getElementById('compass');
  var compassSvg = compassEl.querySelector('svg');
  var previewUntil = 0;           // route overview showing (north-up) until this time
  var rotBox = 0;
  var PIVOT_Y = 0.6;              // arrow sits 60% down the screen (45% sideways) so more road shows ahead

  function wantRot() { return !!(routePts && routeFromGps && lastLatLng && !northLock && Date.now() > previewUntil); }
  function setRotBox() {
    var vw = window.innerWidth, vh = window.innerHeight, px = vw / 2, py = vh * (vw > vh ? 0.45 : PIVOT_Y);
    rotBox = Math.ceil(2 * Math.hypot(Math.max(px, vw - px), Math.max(py, vh - py)));
    mapEl.style.width = rotBox + 'px';
    mapEl.style.height = rotBox + 'px';
    mapEl.style.left = (px - rotBox / 2) + 'px';
    mapEl.style.top = (py - rotBox / 2) + 'px';
    mapEl.style.right = 'auto';
    mapEl.style.bottom = 'auto';
  }
  function setMapRot() {
    mapEl.style.setProperty('--mr', shownHeading);   // markers use it to stay upright
    mapEl.style.transform = 'rotate(' + (-shownHeading) + 'deg)';
    compassSvg.style.transform = 'rotate(' + (-shownHeading) + 'deg)';
  }
  function glPad(on) { var vw = window.innerWidth, vh = window.innerHeight; return { top: on ? Math.round(vh * (vw > vh ? 0.1 : 0.2)) : 0, bottom: 0, left: 0, right: 0 }; }
  function glApplyRotation() {          // v82: the 3D map turns and tilts by itself; nothing to rotate with CSS
    var want = wantRot();
    compassEl.classList.remove('hidden');   // v106: map direction button always on the map
    compassEl.classList.toggle('on', !northLock);
    compassEl.setAttribute('aria-pressed', northLock ? 'false' : 'true');
    document.getElementById('attrib').classList.remove('hidden');
    if (want === glHead) return;
    glHead = want;
    compassSvg.style.transition = 'none';
    compassSvg.style.transform = want ? 'rotate(' + (-shownHeading) + 'deg)' : '';
    void compassSvg.offsetWidth;
    compassSvg.style.transition = '';
    var svg = marker && marker.getElement() && marker.getElement().querySelector('svg');
    if (svg) svg.style.transform = 'rotate(' + (want ? 0 : shownHeading) + 'deg)';
    map.glCamera(want ? shownHeading : 0, want ? 60 : 0, glPad(want), 700);
  }
  function applyRotation() {
    if (GL) return glApplyRotation();
    var want = wantRot();
    compassEl.classList.remove('hidden');   // v106: map direction button always on the map
    compassEl.classList.toggle('on', !northLock);
    compassEl.setAttribute('aria-pressed', northLock ? 'false' : 'true');
    document.getElementById('attrib').classList.toggle('hidden', !want);
    if (want === rotOn) return;
    var ctr = map.getCenter(), z = map.getZoom();
    rotOn = want;
    compassSvg.style.transition = 'none';      // needle jumps, never spins several turns
    if (want) {
      setRotBox();
      setMapRot();
      void mapEl.offsetWidth;
      mapEl.classList.add('rot');
      map.dragging.disable();
      map.options.touchZoom = 'center';
      map.options.doubleClickZoom = 'center';
    } else {
      mapEl.classList.remove('rot');
      ['width', 'height', 'left', 'top', 'right', 'bottom', 'transform'].forEach(function (k) { mapEl.style[k] = ''; });
      mapEl.style.setProperty('--mr', 0);
      compassSvg.style.transform = '';
      map.dragging.enable();
      map.options.touchZoom = true;
      map.options.doubleClickZoom = true;
    }
    void compassSvg.offsetWidth;
    compassSvg.style.transition = '';
    map.invalidateSize({ animate: false });
    map.setView(want && Date.now() > pauseFollowUntil && lastLatLng ? lastLatLng : ctr, z, { animate: false });
  }
  compassEl.addEventListener('click', function () {
    northLock = !northLock;
    try { localStorage.setItem(HEADUP_KEY, northLock ? '0' : '1'); } catch (e) {}
    applyRotation();
  });
  window.addEventListener('resize', function () {
    if (!rotOn) return;
    setRotBox();
    map.invalidateSize({ animate: false });
  });
  // a turned map: Leaflet's own drag and tap maths assume north is up, so pan by hand and un-turn taps
  var panLast = null;
  mapEl.addEventListener('touchstart', function (e) {
    panLast = (rotOn && e.touches.length === 1) ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  mapEl.addEventListener('touchmove', function (e) {
    if (!rotOn || !panLast) return;
    if (e.touches.length !== 1) { panLast = null; return; }
    var t = e.touches[0], dx = t.clientX - panLast.x, dy = t.clientY - panLast.y;
    var a = shownHeading * Math.PI / 180;
    map.panBy([-(dx * Math.cos(a) - dy * Math.sin(a)), -(dx * Math.sin(a) + dy * Math.cos(a))], { animate: false });
    panLast = { x: t.clientX, y: t.clientY };
  }, { passive: true });
  ['touchend', 'touchcancel'].forEach(function (ev) {
    mapEl.addEventListener(ev, function () { panLast = null; }, { passive: true });
  });
  var origMouseToPoint = map.mouseEventToContainerPoint;
  map.mouseEventToContainerPoint = function (e) {
    if (!rotOn) return origMouseToPoint.call(map, e);
    var r = mapEl.getBoundingClientRect(), a = shownHeading * Math.PI / 180;
    var dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    return L.point(dx * Math.cos(a) - dy * Math.sin(a) + rotBox / 2, dx * Math.sin(a) + dy * Math.cos(a) + rotBox / 2);
  };
  setInterval(applyRotation, 1000);

  // ---------- GPS ----------
  var prevPos = null;
  var firstFix = true;

  var roughLL = null, roughLLAt = 0, roughAcc = 9999;
  function roughStart() { return (!curFix() && roughLL && Date.now() - roughLLAt < 120000 && roughAcc <= 150) ? roughLL : null; }   // v21h: route can start from a fresh rough fix
  function biasLL() { return lastLatLng || (Date.now() - roughLLAt < 600000 ? roughLL : null); }   // search bias only
  var roughLogAt = 0, roughN = 0;
  function roughPosition(pos) {   // Android app (v19)
    var c = pos.coords, rl = L.latLng(c.latitude, c.longitude);
    roughN++;   // v117: one line a minute, not one every 6 s: it pushed real drives out of the log
    if (Date.now() - roughLogAt > 60000) { ybd('rough position acc=' + Math.round(c.accuracy || 0) + (roughN > 1 ? ' (' + roughN + ' since the last line)' : '')); roughLogAt = Date.now(); roughN = 0; }
    roughLL = rl; roughLLAt = Date.now(); roughAcc = c.accuracy || 9999;
    lastKmh = null; trustedFix = null; fastReset(); endT = 0; speedColour();
    speedEl.textContent = '--';
    curWay = null; limitPend = undefined; limitPendN = 0; limitGuess = false;
    showStreet(null); showLimit(null); closeLimitPanel();
    if (!marker) {
      marker = L.marker(rl, { icon: arrowIcon, keyboard: false, interactive: false, zIndexOffset: 1000 }).addTo(map);
      setHeading(heading);
      map.setView(rl, 17, { animate: false });
    } else {
      if (marker._icon) marker._icon.style.transitionDuration = '0s';
      marker.setLatLng(rl);
      if (Date.now() > pauseFollowUntil) map.setView(rl, map.getZoom(), { animate: true });   // never overrides a pan, zoom or route overview
    }
    // lastLatLng is NOT set: route start and "save where I am" must only use a real GPS position
    gpsStatus = true;
    setStatus('Weak GPS, approximate position');
  }

  var lastMoveT = 0, lastMoveLL = null;
  function onPosition(pos) {
    if (pos.rough) { roughPosition(pos); return; }
    var c = pos.coords;
    var latlng = L.latLng(c.latitude, c.longitude);

    // speed: m/s -> km/h
    var kmh = (c.speed != null && !isNaN(c.speed)) ? Math.round(c.speed * 3.6) : null;
    speedEl.textContent = kmh == null ? '--' : kmh;
    lastKmh = kmh; lastFixT = Date.now(); liveAcc = Math.round(c.accuracy || 0);
    if (limPanelOpen && !isStopped()) closeLimitPanel();

    // heading: GPS heading when moving, else bearing from last position, else keep
    var moving = c.speed != null && c.speed >= HEADING_MIN_SPEED;
    // v107: crawling or stopped (under 9 km/h) the GPS heading and speed are noise: the arrow swung left and right (video 19 Dec).
    // Under 2.5 m/s the arrow only turns when the new direction is within 60 degrees of the one it shows
    var slowNoise = function (h) { return c.speed < 2.5 && Math.abs(((h - shownHeading) % 360 + 540) % 360 - 180) > 60; };
    if (moving && c.heading != null && !isNaN(c.heading)) {
      if (!slowNoise(c.heading)) setHeading(c.heading);
    } else if (moving && prevPos && distM(prevPos.lat, prevPos.lng, latlng.lat, latlng.lng) > 3) {
      var bb = bearing(prevPos, latlng);
      if (!slowNoise(bb)) setHeading(bb);
    }
    if (moving || !prevPos) prevPos = latlng;

    // v79i: glide, never jump. The arrow and the map both travel to the new fix in a straight line over the time since the
    // last fix, so the arrow stays put on screen and the road scrolls smoothly (before: the arrow jumped at once and the
    // map eased after it, which looked like a bounce with the route line lagging behind the arrow). A gap over 2.5 s or a
    // jump over 150 m (screen was off, GPS came back) snaps instead.
    // v107: stopped (under 1 m/s): a fix that wanders less than the GPS error from where the arrow stands does not move the arrow or the map; crawling (1 to 2.5 m/s): the same for a wander under 4 m
    var holdPos = !!(marker && lastMoveLL && c.speed != null && c.speed < 2.5 && distM(lastMoveLL.lat, lastMoveLL.lng, latlng.lat, latlng.lng) < (c.speed < 1 ? Math.max(10, (c.accuracy || 0) * 0.6) : 4));
    if (holdPos) latlng = lastMoveLL;
    var nowT = Date.now(), gapMs = nowT - lastMoveT, glideS = 0;
    if (marker && lastMoveLL && gapMs < 2500 && distM(lastMoveLL.lat, lastMoveLL.lng, latlng.lat, latlng.lng) < 150) glideS = Math.min(1.5, Math.max(0.4, gapMs / 1000));
    lastMoveT = nowT; lastMoveLL = latlng;
    if (!marker) {
      marker = L.marker(latlng, { icon: arrowIcon, keyboard: false, interactive: false, zIndexOffset: 1000 }).addTo(map);
      setHeading(heading);
    } else {
      if (marker._icon) marker._icon.style.transitionDuration = glideS + 's';
      marker.setLatLng(latlng);
    }

    lastLatLng = latlng;
    trustedFix = trustedHeading(c) ? { at: Date.now(), heading: c.heading } : null;
    applyRotation();
    if (firstFix || Date.now() > pauseFollowUntil) {
      var z = (firstFix || resetZoom) ? (routePts ? 16 : 17) : map.getZoom();
      resetZoom = false;
      if (GL && glHead) map.glFollow(latlng, z, shownHeading, 60, glPad(true));
      else if (glideS > 0 && z === map.getZoom() && map.latLngToContainerPoint(latlng).distanceTo(map.getSize().divideBy(2)) < 200) map.panTo(latlng, { animate: true, duration: glideS, easeLinearity: 1, noMoveStart: true });
      else map.setView(latlng, z, { animate: false });
    }
    recenterBtn.classList.toggle('hidden', !firstFix && Date.now() > pauseFollowUntil);
    firstFix = false;

    if (gpsStatus) { gpsStatus = false; setStatus(''); }
    lookupLimit(latlng.lat, latlng.lng, moving);   // v107: the held position while stopped, so the road-name pill stops swapping
    fetchCams(c.latitude, c.longitude);
    checkCams(c.latitude, c.longitude, c.speed, kmh, c.accuracy);
    lastAccM = c.accuracy != null ? c.accuracy : 0;   // v115
    noteDrove(c.latitude, c.longitude, kmh, c.accuracy);   // v117
    try { mailAfter(); if (lastKmh != null && lastKmh >= 5) mailKeep(); } catch (e) {}   // v122, v126: never in the way of the navigation below
    wayFix(c.latitude, c.longitude, c.accuracy == null ? 999 : c.accuracy, kmh);   // v118
    checkRoute(c.latitude, c.longitude, c, pos.timestamp);
    trafficRefresh(c.latitude, c.longitude);
    navUpdate(c.latitude, c.longitude);
    navSeen(c.latitude, c.longitude, c.accuracy || 0);   // v117
    speedColour();
    dropTick(c.latitude, c.longitude);
    if (routePts && routePts.length && lastKmh != null && lastKmh >= 5) dismissPlace();
    drawNames();
    placeWarn();
  }

  // v117: the speed turns red over the limit. Never on a guessed limit.
  function speedColour() {
    var over = lastKmh != null && currentLimit != null && !limitGuess && !limitHeldShown && lastKmh > currentLimit + 3;
    speedEl.parentNode.classList.toggle('over', over);
  }
  function onError(err) {
    var msg = err.code === 1 ? 'Location blocked. Allow location for this site.'
            : err.code === 2 ? 'No GPS signal'
            : 'GPS timeout, retrying…';
    lastKmh = null; speedColour();
    trustedFix = null; fastReset();
    gpsStatus = true;
    speedEl.textContent = '--';                // never leave an old speed or limit on screen
    curWay = null; limitPend = undefined; limitPendN = 0; limitGuess = false;
    showStreet(null);
    showLimit(null);
    closeLimitPanel();
    setStatus(msg, err.code === 1);
  }

  if (!('geolocation' in navigator)) {
    setStatus('This device has no GPS', true);
  } else if (!LIVE_VIEW) {   // v94: someone opening a live link is not asked for their own location
    navigator.geolocation.watchPosition(onPosition, onError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 15000
    });
  }

  // ---------- Keep screen awake ----------
  var wakeLock = null;
  function requestWake() {
    if (!('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then(function (l) {
      wakeLock = l;
      l.addEventListener('release', function () { wakeLock = null; });
    }).catch(function () {});
  }
  requestWake();
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && !wakeLock) requestWake();
  });
  // some browsers only allow wake lock after a user gesture
  document.addEventListener('click', function () { if (!wakeLock) requestWake(); });
  document.addEventListener('touchstart', function () { if (!wakeLock) requestWake(); }, { passive: true });

  // ---------- Service worker ----------
  // the screen follows the phone (portrait or sideways). Drop any lock an older version set.
  try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
  try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen(); } catch (e) {}

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }

  // Android app (v21): tell the phone this version started fine (else it goes back to the built-in files at the next launch), then look for an update once
  if (window.__ybOta) setTimeout(function () {
    try { window.__ybOta.ok().catch(function () {}); } catch (e) {}
    try {
      window.__ybOta.check().then(function (r) {
        if (r && r.seq > YB_WEB_SEQ && r.minBinary <= r.binary) { document.querySelectorAll('#cog, #yb-fab').forEach(function (c) { c.setAttribute('data-upd', '1'); }); ybd('update on offer ' + r.ver); }
      }, function () {});
    } catch (e) {}
  }, 6000);
  // exposed for tests
  window.__ybmaps = { onPosition: onPosition, showLimit: showLimit, map: map };
})();
