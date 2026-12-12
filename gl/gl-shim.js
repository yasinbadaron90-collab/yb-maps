/* YB Maps 3D map shim (web v82). Gives app.js the small part of the Leaflet API it uses, drawn by MapLibre GL
   (tilted, vector, offline). Loaded only when the user turned "3D map" on and the files are downloaded.
   Leaflet zoom z == MapLibre zoom z-1 (256 px vs 512 px tiles). */
(function () {
  var ML = window.maplibregl, A = window.YB_GLASSETS, ZO = 1, uid = 0;
  function ll(a, b) {
    if (a && typeof a === 'object' && !Array.isArray(a)) return { lat: a.lat, lng: a.lng != null ? a.lng : a.lon };
    if (Array.isArray(a)) return { lat: a[0], lng: a[1] };
    return { lat: a, lng: b };
  }
  function pt(x, y) { return { x: x, y: y, divideBy: function (n) { return pt(x / n, y / n); }, distanceTo: function (o) { return Math.hypot(x - o.x, y - o.y); } }; }
  function lngLat(p) { p = ll(p); return [p.lng, p.lat]; }

  // ---- layers ----
  function Group() { this._items = []; this._map = null; }
  Group.prototype.addTo = function (m) { this._map = m; this._items.forEach(function (l) { l._add(m); }); return this; };
  Group.prototype._add = function (m) { return this.addTo(m); };
  Group.prototype._remove = function () { this._items.forEach(function (l) { l._remove(); }); this._map = null; };
  Group.prototype.addLayer = function (l) { this._items.push(l); if (this._map) l._add(this._map); return this; };
  Group.prototype.removeLayer = function (l) { var i = this._items.indexOf(l); if (i >= 0) this._items.splice(i, 1); l._remove(); return this; };
  Group.prototype.clearLayers = function () { this._items.forEach(function (l) { l._remove(); }); this._items = []; return this; };

  function addTo(layer, target) {
    if (target && target.addLayer && !target.getContainer) target.addLayer(layer); else layer._add(target);
    return layer;
  }

  function Marker(pos, o) {
    o = o || {};
    this._ll = ll(pos); this._o = o; this._ev = {}; this._mk = null;
    var icon = o.icon || {}, sz = icon.iconSize || [12, 12];
    var el = document.createElement('div');
    el.className = (icon.className || '') + ' yb-gl-marker';
    el.style.width = sz[0] + 'px'; el.style.height = sz[1] + 'px';
    el.innerHTML = icon.html || '';
    el.style.pointerEvents = o.interactive === false ? 'none' : 'auto';
    if (o.zIndexOffset != null) el.style.zIndex = String(1000 + o.zIndexOffset);
    var self = this;
    el.addEventListener('click', function (e) { if (self._ev.click) { e.stopPropagation(); self._ev.click.forEach(function (f) { f(e); }); } });
    this._el = el; this._icon = el;
    var an = icon.iconAnchor || [sz[0] / 2, sz[1] / 2];
    this._an = an;
  }
  Marker.prototype._add = function (m) {
    if (this._mk) return;
    this._mk = new ML.Marker({ element: this._el, anchor: 'top-left', offset: [-this._an[0], -this._an[1]],
                               rotationAlignment: 'viewport', pitchAlignment: 'viewport' })
      .setLngLat([this._ll.lng, this._ll.lat]).addTo(m._gl);
  };
  Marker.prototype._remove = function () { if (this._mk) { this._mk.remove(); this._mk = null; } };
  Marker.prototype.addTo = function (t) { return addTo(this, t); };
  Marker.prototype.setLatLng = function (p) { this._ll = ll(p); if (this._mk) this._mk.setLngLat([this._ll.lng, this._ll.lat]); return this; };
  Marker.prototype.getLatLng = function () { return this._ll; };
  Marker.prototype.getElement = function () { return this._el; };
  Marker.prototype.on = function (n, f) { (this._ev[n] = this._ev[n] || []).push(f); return this; };

  function Circle(pos, o) {   // circleMarker: radius, color (border), weight, fillColor
    o = o || {};
    var r = o.radius || 8, w = o.weight || 3, d = (r + w) * 2;
    return new Marker(pos, { interactive: false, icon: {
      className: 'yb-gl-circle', iconSize: [d, d], iconAnchor: [d / 2, d / 2],
      html: '<div style="width:' + (d - 2 * w) + 'px;height:' + (d - 2 * w) + 'px;border-radius:50%;border:' + w + 'px solid ' + (o.color || '#fff') +
            ';background:' + (o.fillColor || '#2563eb') + ';box-sizing:content-box"></div>' } });
  }

  function Poly(pts, o) {
    this._o = o || {}; this._id = 'ybl' + (++uid); this._pts = (pts || []).map(lngLat); this._m = null;
  }
  Poly.prototype._geo = function () { return { type: 'Feature', geometry: { type: 'LineString', coordinates: this._pts.length > 1 ? this._pts : [[0, 0], [0, 0]] } }; };
  Poly.prototype._add = function (m) {
    if (this._m || this._want) return;
    this._want = true; var self = this;
    m._when(function () { if (self._want) self._real(m); });
  };
  Poly.prototype._real = function (m) {
    if (this._m) return;
    this._m = m; var g = m._gl, o = this._o;
    if (!g.getSource(this._id)) g.addSource(this._id, { type: 'geojson', data: this._geo() });
    g.addLayer({ id: this._id, type: 'line', source: this._id, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': o.color || '#2563eb', 'line-width': o.weight || 5, 'line-opacity': o.opacity != null ? o.opacity : 1 } }, m._labelsAt());
  };
  Poly.prototype._remove = function () {
    this._want = false;
    if (!this._m) return; var g = this._m._gl;
    if (g.getLayer(this._id)) g.removeLayer(this._id);
    if (g.getSource(this._id)) g.removeSource(this._id);
    this._m = null;
  };
  Poly.prototype.addTo = function (t) { return addTo(this, t); };
  Poly.prototype.setLatLngs = function (pts) {
    this._pts = pts.map(lngLat);
    if (this._m) { var s = this._m._gl.getSource(this._id); if (s) s.setData(this._geo()); }
    return this;
  };
  Poly.prototype.getBounds = function () {
    var sw = { lat: 90, lng: 180 }, ne = { lat: -90, lng: -180 };
    this._pts.forEach(function (p) { sw.lat = Math.min(sw.lat, p[1]); sw.lng = Math.min(sw.lng, p[0]); ne.lat = Math.max(ne.lat, p[1]); ne.lng = Math.max(ne.lng, p[0]); });
    return { sw: sw, ne: ne };
  };

  function Tiles(url, o) { this._url = url; this._o = o || {}; this._id = 'ybt' + (++uid); this._m = null; }
  Tiles.prototype._add = function (m) {
    if (!/tomtom/.test(this._url) || this._m || this._want) return;      // the street map itself comes from the offline file
    this._want = true; var self = this;
    m._when(function () { if (self._want) self._real(m); });
  };
  Tiles.prototype._real = function (m) {
    if (this._m) return;
    this._m = m; var g = m._gl;
    g.addSource(this._id, { type: 'raster', tiles: [this._url.replace('{s}', 'a')], tileSize: 256, maxzoom: 18 });
    g.addLayer({ id: this._id, type: 'raster', source: this._id, paint: { 'raster-opacity': this._o.opacity != null ? this._o.opacity : 1 } }, m._labelsAt());
  };
  Tiles.prototype._remove = function () {
    this._want = false;
    if (!this._m) return; var g = this._m._gl;
    if (g.getLayer(this._id)) g.removeLayer(this._id);
    if (g.getSource(this._id)) g.removeSource(this._id);
    this._m = null;
  };
  Tiles.prototype.addTo = function (t) { return addTo(this, t); };
  Tiles.prototype.bringToBack = function () { return this; };

  // ---- map ----
  function GMap(id, opts) {
    var self = this;
    this._ev = {}; this._q = []; this._ok = false;
    this.options = {};
    this.dragging = { enable: function () { self._gl.dragPan.enable(); }, disable: function () { self._gl.dragPan.disable(); } };
    this.attributionControl = { setPrefix: function () {} };
    var proto = new window.pmtiles.Protocol();
    ML.addProtocol('pmtiles', proto.tile);
    proto.add(new window.pmtiles.PMTiles(new window.pmtiles.FileSource(A.file)));
    ML.addProtocol('ybfont', function (p) {
      return A.glyph(p.url.replace(/^ybfont:\/\//, '')).then(function (buf) { return { data: buf }; });
    });
    function giveUp(why) {   // back to the classic map for good, with a note in Settings
      try { localStorage.setItem('yb-maps-gl', '0'); localStorage.setItem('yb-maps-gl-note', why); localStorage.removeItem('yb-maps-gl-boot'); } catch (e) {}
      location.reload();
    }
    try {
    this._gl = new ML.Map({ container: id, style: A.style, center: [18.5, -33.95], zoom: 16, pitch: 0, bearing: 0,
                            maxPitch: 70, attributionControl: false, fadeDuration: 0, dragRotate: false, pitchWithRotate: false,
                            touchPitch: false, maxZoom: 20 });
    } catch (e) { giveUp('3D map could not start'); throw e; }
    (function arm() { setTimeout(function () { if (self._ok) return; if (document.hidden) { arm(); return; } giveUp('3D map was too slow to load'); }, 20000); })();
    this._gl.on('load', function () { self._ok = true; try { localStorage.removeItem('yb-maps-gl-boot'); } catch (e) {} self._q.splice(0).forEach(function (f) { f(); }); });
    this._gl.touchZoomRotate.disableRotation();
    this._gl.doubleClickZoom.disable();
    this._gl.on('error', function (e) { if (window.console) console.warn('map', String(e && e.error && e.error.message || '').replace(/key=[^&\s]*/g, 'key=…')); });
    // long press = Leaflet's contextmenu on a phone
    var t = null, sx = 0, sy = 0, cv = this._gl.getCanvasContainer();
    cv.addEventListener('touchstart', function (e) {
      clearTimeout(t); if (e.touches.length !== 1) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
      t = setTimeout(function () {
        var r = cv.getBoundingClientRect(), p = self._gl.unproject([sx - r.left, sy - r.top]);
        self._fire('contextmenu', { latlng: { lat: p.lat, lng: p.lng } });
      }, 600);
    }, { passive: true });
    cv.addEventListener('touchmove', function (e) {
      if (t && Math.hypot(e.touches[0].clientX - sx, e.touches[0].clientY - sy) > 10) { clearTimeout(t); t = null; }
    }, { passive: true });
    ['touchend', 'touchcancel'].forEach(function (n) { cv.addEventListener(n, function () { clearTimeout(t); t = null; }, { passive: true }); });
    this._gl.on('click', function (e) { self._fire('click', { latlng: { lat: e.lngLat.lat, lng: e.lngLat.lng }, originalEvent: e.originalEvent }); });
    this._gl.on('contextmenu', function (e) { self._fire('contextmenu', { latlng: { lat: e.lngLat.lat, lng: e.lngLat.lng } }); });
    this._gl.on('zoomend', function () { self._fire('zoomend', {}); });
  }
  GMap.prototype._when = function (f) { if (this._ok) f(); else this._q.push(f); };
  GMap.prototype._fire = function (n, e) { (this._ev[n] || []).slice().forEach(function (f) { f(e); }); };
  GMap.prototype.on = function (n, f) { (this._ev[n] = this._ev[n] || []).push(f); return this; };
  GMap.prototype._labelsAt = function () {
    var ls = this._gl.getStyle().layers;
    for (var i = 0; i < ls.length; i++) if (ls[i].type === 'symbol') return ls[i].id;
    return undefined;
  };
  GMap.prototype.setView = function (c, z, o) {
    var p = { center: lngLat(c) }; if (z != null) p.zoom = z - ZO;
    if (o && o.animate === false || !this._gl.loaded()) this._gl.jumpTo(p); else { p.duration = 700; this._gl.easeTo(p); }
    return this;
  };
  // one smooth move to the car: position, zoom and turn together (heading-up)
  GMap.prototype.glFollow = function (c, z, bearing, pitch, pad) {
    this._gl.easeTo({ center: lngLat(c), zoom: z - ZO, bearing: bearing, pitch: pitch, padding: pad, duration: 900, easing: function (x) { return x; } });
  };
  GMap.prototype.glCamera = function (bearing, pitch, pad, ms) {
    this._gl.easeTo({ bearing: bearing, pitch: pitch, padding: pad, duration: ms });
  };
  GMap.prototype.panTo = function (c, o) { this._gl.easeTo({ center: lngLat(c), duration: o && o.duration ? o.duration * 1000 : 500, easing: o && o.duration ? function (x) { return x; } : undefined }); return this; };
  GMap.prototype.fitBounds = function (b, o) {
    var pad = o && o.padding ? o.padding[0] : 40;
    this._gl.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    this._gl.fitBounds([[b.sw.lng, b.sw.lat], [b.ne.lng, b.ne.lat]], { padding: pad, bearing: 0, pitch: 0, duration: 700, maxZoom: 18 });
    return this;
  };
  GMap.prototype.getZoom = function () { return this._gl.getZoom() + ZO; };
  GMap.prototype.getCenter = function () { var c = this._gl.getCenter(); return { lat: c.lat, lng: c.lng }; };
  GMap.prototype.getBearing = function () { return this._gl.getBearing(); };
  GMap.prototype.getSize = function () { var c = this._gl.getCanvas(); return pt(c.clientWidth, c.clientHeight); };
  GMap.prototype.getContainer = function () { return this._gl.getContainer(); };
  GMap.prototype.latLngToContainerPoint = function (p) { var q = this._gl.project(lngLat(p)); return pt(q.x, q.y); };
  GMap.prototype.invalidateSize = function () { this._gl.resize(); return this; };
  GMap.prototype.removeLayer = function (l) { l._remove(); return this; };

  window.L = {
    map: function (id, o) { return new GMap(id, o); },
    latLng: ll, point: pt,
    divIcon: function (o) { return o; },
    marker: function (p, o) { return new Marker(p, o); },
    circleMarker: function (p, o) { return new Circle(p, o); },
    polyline: function (p, o) { return new Poly(p, o); },
    layerGroup: function () { return new Group(); },
    tileLayer: function (u, o) { return new Tiles(u, o); }
  };
})();
