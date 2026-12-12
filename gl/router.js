/* YB offline router: A* on the compact road file (ct.graph, format YBG1). ES5, no dependencies.
   Works in a page, a worker or Node. Not a full OSRM: no turn restrictions, no traffic lights, no roundabout exits. */
(function (root) {
  'use strict';
  var HWNAMES = ['living_street', 'motorway', 'motorway_link', 'primary', 'primary_link', 'residential', 'road', 'secondary',
    'secondary_link', 'service', 'tertiary', 'tertiary_link', 'trunk', 'trunk_link', 'unclassified'];
  var MAXSPEED_MS = 140 / 3.6;   // the fastest road in the file (maxspeed up to 140) so the heuristic never overestimates
  var CELL = 0.002;

  function Router(buf) {
    var dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x31474259) throw new Error('not a YBG1 road file');   // 'YBG1'
    var n = dv.getUint32(4, true), E = dv.getUint32(8, true), G = dv.getUint32(12, true), N = dv.getUint32(16, true);
    var off = 20;
    function cut(Type, count, size) { var a = new Type(buf.slice(off, off + count * size)); off += count * size; return a; }
    this.n = n; this.E = E;
    this.vlat = cut(Int32Array, n, 4); this.vlon = cut(Int32Array, n, 4);
    this.first = cut(Uint32Array, n + 1, 4);
    this.to = cut(Uint32Array, E, 4); this.len = cut(Uint32Array, E, 4); this.time = cut(Uint32Array, E, 4);
    this.gs = cut(Uint32Array, E, 4); this.gc = cut(Uint16Array, E, 2); this.nm = cut(Uint32Array, E, 4);
    this.hw = cut(Uint8Array, E, 1);
    this.geom = cut(Int32Array, G * 2, 4);
    this.noff = cut(Uint32Array, N + 1, 4);
    this.nbytes = new Uint8Array(buf.slice(off, off + this.noff[N]));
    var i, e, v;
    this.from = new Uint32Array(E);
    for (v = 0; v < n; v++) for (e = this.first[v]; e < this.first[v + 1]; e++) this.from[e] = v;
    // bounding box and the grid of geometry points -> edges
    var minLa = 1e12, maxLa = -1e12, minLo = 1e12, maxLo = -1e12;
    for (i = 0; i < n; i++) {
      if (this.vlat[i] < minLa) minLa = this.vlat[i]; if (this.vlat[i] > maxLa) maxLa = this.vlat[i];
      if (this.vlon[i] < minLo) minLo = this.vlon[i]; if (this.vlon[i] > maxLo) maxLo = this.vlon[i];
    }
    this.minLa = minLa / 1e6 - 0.01; this.minLo = minLo / 1e6 - 0.01;
    this.nx = Math.ceil((maxLo / 1e6 - this.minLo + 0.02) / CELL); this.ny = Math.ceil((maxLa / 1e6 - this.minLa + 0.02) / CELL);
    var cells = this.nx * this.ny, cnt = new Uint32Array(cells + 1), p, c;
    var self0 = this;
    function eachCell(e, fn) {   // every cell the edge's line crosses (not only the cells holding its points)
      var last = -1, q, k, nn, la, lo, la2, lo2, cc;
      for (q = self0.gs[e]; q < self0.gs[e] + self0.gc[e] - 1; q++) {
        la = self0.geom[q * 2] / 1e6; lo = self0.geom[q * 2 + 1] / 1e6; la2 = self0.geom[q * 2 + 2] / 1e6; lo2 = self0.geom[q * 2 + 3] / 1e6;
        nn = Math.max(1, Math.ceil(Math.max(Math.abs(la2 - la), Math.abs(lo2 - lo)) / (CELL / 2)));
        for (k = 0; k <= nn; k++) {
          cc = self0.cellOf(la + (la2 - la) * k / nn, lo + (lo2 - lo) * k / nn);
          if (cc !== last) { fn(cc); last = cc; }
        }
      }
    }
    for (e = 0; e < E; e++) eachCell(e, function (cc) { cnt[cc + 1]++; });
    for (i = 0; i < cells; i++) cnt[i + 1] += cnt[i];
    this.cstart = cnt; this.cedge = new Uint32Array(cnt[cells]);
    var fill = new Uint32Array(cells);
    var cedge = this.cedge, cstart = this.cstart;
    for (e = 0; e < E; e++) eachCell(e, (function (ee) { return function (cc) { cedge[cstart[cc] + fill[cc]++] = ee; }; })(e));
    this.g = new Float64Array(n); this.prev = new Int32Array(n);
    this.cosLat = Math.cos(-33.9 * Math.PI / 180);
  }
  var P = Router.prototype;

  P.cellOf = function (la, lo) {
    var x = Math.floor((lo - this.minLo) / CELL), y = Math.floor((la - this.minLa) / CELL);
    if (x < 0) x = 0; if (y < 0) y = 0; if (x >= this.nx) x = this.nx - 1; if (y >= this.ny) y = this.ny - 1;
    return y * this.nx + x;
  };
  P.name = function (e) {
    var k = this.nm[e], a = this.noff[k], b = this.noff[k + 1], s = '';
    if (b <= a) return '';
    try { s = new TextDecoder('utf-8').decode(this.nbytes.subarray(a, b)); } catch (x) { s = String.fromCharCode.apply(null, this.nbytes.subarray(a, b)); }
    return s;
  };
  P.covers = function (la, lo) {
    return la >= this.minLa && lo >= this.minLo && la <= this.minLa + this.ny * CELL && lo <= this.minLo + this.nx * CELL;
  };
  function mdist(aLa, aLo, bLa, bLo, cosLat) {
    var dy = (bLa - aLa) * 110574, dx = (bLo - aLo) * 111320 * cosLat;
    return Math.sqrt(dx * dx + dy * dy);
  }

  // nearest edge to a point: {e, d (m), along (m from the edge start)}
  P.snap = function (la, lo) {
    var cx = Math.floor((lo - this.minLo) / CELL), cy = Math.floor((la - this.minLa) / CELL);
    var best = null, r, x, y, k, e, p, cos = this.cosLat;
    for (r = 0; r <= 25; r++) {
      for (y = cy - r; y <= cy + r; y++) {
        if (y < 0 || y >= this.ny) continue;
        for (x = cx - r; x <= cx + r; x++) {
          if (x < 0 || x >= this.nx) continue;
          if (r > 0 && y > cy - r && y < cy + r && x > cx - r && x < cx + r) continue;
          var c = y * this.nx + x;
          for (k = this.cstart[c]; k < this.cstart[c + 1]; k++) {
            e = this.cedge[k];
            var along = 0, a0 = this.gs[e];
            for (p = a0; p < a0 + this.gc[e] - 1; p++) {
              var aLa = this.geom[p * 2] / 1e6, aLo = this.geom[p * 2 + 1] / 1e6, bLa = this.geom[p * 2 + 2] / 1e6, bLo = this.geom[p * 2 + 3] / 1e6;
              var ax = 0, ay = 0, bx = (bLo - aLo) * 111320 * cos, by = (bLa - aLa) * 110574;
              var qx = (lo - aLo) * 111320 * cos, qy = (la - aLa) * 110574;
              var L2 = bx * bx + by * by, t = L2 > 0 ? (qx * bx + qy * by) / L2 : 0;
              if (t < 0) t = 0; else if (t > 1) t = 1;
              var dx = qx - t * bx, dy = qy - t * by, d = Math.sqrt(dx * dx + dy * dy), seg = Math.sqrt(L2);
              if (!best || d < best.d) best = { e: e, d: d, along: along + t * seg };
              along += seg;
            }
          }
        }
      }
      if (best && best.d <= r * 180) break;
    }
    if (best) { var tot = this.geomLen(best.e); if (best.along > tot) best.along = tot; }
    return best;
  };
  P.geomLen = function (e) {
    var s = 0, p, a0 = this.gs[e];
    for (p = a0; p < a0 + this.gc[e] - 1; p++)
      s += mdist(this.geom[p * 2] / 1e6, this.geom[p * 2 + 1] / 1e6, this.geom[p * 2 + 2] / 1e6, this.geom[p * 2 + 3] / 1e6, this.cosLat);
    return s;
  };
  // coordinates [lat, lon] of edge e between two distances along it (m, from its own start). from > to is not used.
  P.sub = function (e, d0, d1) {
    var out = [], p, a0 = this.gs[e], acc = 0, cos = this.cosLat;
    for (p = a0; p < a0 + this.gc[e]; p++) {
      var la = this.geom[p * 2] / 1e6, lo = this.geom[p * 2 + 1] / 1e6;
      if (p > a0) {
        var pla = this.geom[p * 2 - 2] / 1e6, plo = this.geom[p * 2 - 1] / 1e6, sl = mdist(pla, plo, la, lo, cos);
        if (acc + sl >= d0 && acc <= d1) {
          if (out.length === 0) { var t0 = sl > 0 ? (d0 - acc) / sl : 0; if (t0 < 0) t0 = 0; out.push([pla + (la - pla) * t0, plo + (lo - plo) * t0]); }
          if (acc + sl <= d1) out.push([la, lo]);
          else { var t1 = sl > 0 ? (d1 - acc) / sl : 0; out.push([pla + (la - pla) * t1, plo + (lo - plo) * t1]); }
        }
        acc += sl;
      }
    }
    if (out.length === 1) out.push(out[0].slice());
    return out;
  };
  P.bearingAt = function (e, along) {
    var c = this.sub(e, Math.max(0, along - 8), along + 8);
    return c.length > 1 ? bearing(c[0], c[c.length - 1], this.cosLat) : 0;
  };
  P.reverseOf = function (e) {
    var u = this.from[e], v = this.to[e], k;
    for (k = this.first[v]; k < this.first[v + 1]; k++)
      if (this.to[k] === u && Math.abs(this.len[k] - this.len[e]) <= 2) return k;
    return -1;
  };
  function Heap() { this.k = []; this.v = []; }
  Heap.prototype.push = function (key, val) {
    var k = this.k, v = this.v, i = k.length; k.push(key); v.push(val);
    while (i > 0) { var p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  };
  Heap.prototype.pop = function () {
    var k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length, i = 0;
    if (n > 0) {
      while (true) { var c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; }
      k[i] = lk; v[i] = lv;
    }
    return top;
  };

  // a leg of an edge: edge e driven from distance a to b along it (b>a), cost in deciseconds
  P.leg = function (e, a, b) { var t = this.len[e] > 0 ? this.time[e] * (b - a) / this.len[e] : 0; return t; };

  P.route = function (fLa, fLo, tLa, tLo, hdg) {
    var cos = this.cosLat, s = this.snap(fLa, fLo), t = this.snap(tLa, tLo);
    if (!s || !t) return null;
    if (s.d > 400 || t.d > 400) return { error: 'far' };
    var self = this, n = this.n, g = this.g, prev = this.prev, i;
    g.fill(Infinity); prev.fill(-1);
    var heap = new Heap(), starts = {}, targets = {}, best = Infinity, bestInfo = null;
    var sLen = this.geomLen(s.e), tLen = this.geomLen(t.e);
    var sr = this.reverseOf(s.e), tr = this.reverseOf(t.e);
    // start and end on the same road piece (or on its two carriageways): drive straight, forwards or back
    function direct(e, a, b) { var tm = self.leg(e, a, b); if (tm < best) { best = tm; bestInfo = { direct: true, e: e, a: a, b: b }; } }
    if (s.e === t.e) {
      if (t.along >= s.along) direct(s.e, s.along, t.along);
      else if (sr >= 0) { var srL = this.geomLen(sr); direct(sr, srL - s.along, srL - t.along); }
    }
    if (sr >= 0 && sr === t.e) {   // the end sits on the opposite carriageway
      var ra = tLen - s.along;
      if (t.along >= ra) direct(t.e, ra, t.along);
      var fb = sLen - t.along;
      if (fb >= s.along) direct(s.e, s.along, fb);
    }
    // starts: leave on s.e forward, or on its reverse from the projection
    // the car's heading (a reroute) picks the way to leave when the road goes both ways
    var okFwd = true, okRev = sr >= 0;
    if (hdg != null && sr >= 0) {
      var dh = Math.abs(((hdg - this.bearingAt(s.e, s.along) + 540) % 360) - 180);
      if (dh > 100) okFwd = false; else if (dh < 80) okRev = false;
    }
    var v1 = this.to[s.e], c1 = this.leg(s.e, s.along, sLen);
    if (okFwd) {
      starts[v1] = { e: s.e, a: s.along, b: sLen, cost: c1 };
      if (c1 < g[v1]) { g[v1] = c1; heap.push(c1 + this.h(v1, tLa, tLo), v1); }
    }
    if (okRev) {
      var srLen = this.geomLen(sr), v0 = this.from[s.e], c0 = this.leg(sr, srLen - s.along, srLen);
      if (!starts[v0] || c0 < starts[v0].cost) starts[v0] = { e: sr, a: srLen - s.along, b: srLen, cost: c0 };
      if (c0 < g[v0]) { g[v0] = c0; heap.push(c0 + this.h(v0, tLa, tLo), v0); }
    }
    // targets: reach the start of t.e then drive to the projection, or reach its end and drive the reverse edge to it
    var u1 = this.from[t.e], x1 = this.leg(t.e, 0, t.along);
    (targets[u1] = targets[u1] || []).push({ e: t.e, a: 0, b: t.along, extra: x1 });
    if (tr >= 0) { var u0 = this.to[t.e], x0 = this.leg(tr, 0, tLen - t.along); (targets[u0] = targets[u0] || []).push({ e: tr, a: 0, b: tLen - t.along, extra: x0 }); }
    var bestEnd = null, guard = 0;
    while (heap.k.length) {
      var topKey = heap.k[0];
      if (topKey >= best) break;
      var u = heap.pop();
      if (++guard > 4000000) break;
      if (targets[u]) {
        for (i = 0; i < targets[u].length; i++) { var tot = g[u] + targets[u][i].extra; if (tot < best) { best = tot; bestEnd = { node: u, tg: targets[u][i] }; bestInfo = null; } }
      }
      for (var k = this.first[u]; k < this.first[u + 1]; k++) {
        var w = this.to[k], pen = this.hw[k] === 1 || this.hw[k] === 2 ? 0 : 30;
        var ng = g[u] + this.time[k] + pen;
        if (ng < g[w]) { g[w] = ng; prev[w] = k; heap.push(ng + this.h(w, tLa, tLo), w); }
      }
    }
    if (best === Infinity) return { error: 'noroute' };
    // rebuild: list of pieces {e, a, b}
    var pieces = [];
    if (bestInfo && bestInfo.direct) {
      if (bestInfo.e !== undefined) pieces.push({ e: bestInfo.e, a: bestInfo.a, b: bestInfo.b });
      else pieces.push({ e: s.e, a: s.along, b: t.along });
    } else {
      pieces.push({ e: bestEnd.tg.e, a: bestEnd.tg.a, b: bestEnd.tg.b, last: true });
      var node = bestEnd.node, guard2 = 0;
      while (prev[node] >= 0 && guard2++ < 2000000) { var pe = prev[node]; pieces.push({ e: pe, a: 0, b: this.len[pe] }); node = this.from[pe]; }
      var st = starts[node]; if (!st) return { error: 'noroute' };
      pieces.push({ e: st.e, a: st.a, b: st.b });
      pieces.reverse();
    }
    return this.build(pieces, best, s, t, bestInfo);
  };
  P.h = function (v, tLa, tLo) { return mdist(this.vlat[v] / 1e6, this.vlon[v] / 1e6, tLa, tLo, this.cosLat) / MAXSPEED_MS * 10; };

  P.build = function (pieces, cost, s, t, info) {
    var coords = [], segs = [], i, j, dist = 0, cos = this.cosLat;
    for (i = 0; i < pieces.length; i++) {
      var pc = pieces[i], c;
      c = this.sub(pc.e, pc.a, pc.b);
      if (!c.length) continue;
      var L = 0; for (j = 0; j < c.length - 1; j++) L += mdist(c[j][0], c[j][1], c[j + 1][0], c[j + 1][1], cos);
      var tm = this.leg(pc.e, pc.a, pc.b) / 10;
      segs.push({ coords: c, len: L, time: tm + (this.hw[pc.e] === 1 || this.hw[pc.e] === 2 ? 0 : 3), name: this.name(pc.e), hw: this.hw[pc.e] });
      for (j = 0; j < c.length; j++) if (!coords.length || coords[coords.length - 1][0] !== c[j][0] || coords[coords.length - 1][1] !== c[j][1]) coords.push(c[j]);
      dist += L;
    }
    return { distance: dist, duration: cost / 10, coords: coords, steps: this.steps(segs), snapStart: s.d, snapEnd: t.d };
  };
  function bearing(a, b, cos) {
    var dy = (b[0] - a[0]) * 110574, dx = (b[1] - a[1]) * 111320 * cos;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }
  function modifier(d) {
    var a = Math.abs(d), side = d > 0 ? 'right' : 'left';
    if (a < 20) return 'straight'; if (a < 60) return 'slight ' + side; if (a < 135) return side; if (a < 170) return 'sharp ' + side; return 'uturn';
  }
  P.steps = function (segs) {
    var cos = this.cosLat, out = [], i, acc = null;
    function endBearing(c) { var k = c.length - 1; while (k > 0 && c[k][0] === c[k - 1][0] && c[k][1] === c[k - 1][1]) k--; return k > 0 ? bearing(c[k - 1], c[k], cos) : 0; }
    function startBearing(c) { var k = 0; while (k < c.length - 1 && c[k][0] === c[k + 1][0] && c[k][1] === c[k + 1][1]) k++; return k < c.length - 1 ? bearing(c[k], c[k + 1], cos) : 0; }
    if (!segs.length) return out;
    acc = { maneuver: { type: 'depart', modifier: '', location: [segs[0].coords[0][1], segs[0].coords[0][0]] }, name: segs[0].name, distance: 0, duration: 0 };
    for (i = 0; i < segs.length; i++) {
      var sg = segs[i];
      if (i > 0) {
        var d = ((startBearing(sg.coords) - endBearing(segs[i - 1].coords) + 540) % 360) - 180;
        var changed = sg.name !== segs[i - 1].name && sg.name !== '' && segs[i - 1].name !== '';
        if (Math.abs(d) >= 30 || (changed && Math.abs(d) >= 12)) {
          out.push(acc);
          acc = { maneuver: { type: 'turn', modifier: modifier(d), location: [sg.coords[0][1], sg.coords[0][0]] }, name: sg.name, distance: 0, duration: 0 };
        }
      }
      acc.distance += sg.len; acc.duration += sg.time;
    }
    out.push(acc);
    var last = segs[segs.length - 1].coords[segs[segs.length - 1].coords.length - 1];
    out.push({ maneuver: { type: 'arrive', modifier: '', location: [last[1], last[0]] }, name: '', distance: 0, duration: 0 });
    return out;
  };

  var api = { load: function (buf) { return new Router(buf); } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.YbRouter = api;
}(typeof self !== 'undefined' ? self : this));
