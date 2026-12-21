// YB Maps Overpass cache. POST /api/interpreter with the same body the app sends (data=<query>).
// v1.2: answers are kept in Workers KV (binding CACHE), keyed by the query; Cloudflare's own cache does nothing on workers.dev.
// A kept answer is always served at once; one older than 24 h is refreshed in the background. Kept 30 days. Misses are asked of four public Overpass servers
// (staggered, first good answer wins). Errors are never kept. No keys, no logs of the query.
const UP = [
  'https://overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];
// overpass-api.de refuses requests with no User-Agent of their own (since April 2026); a Worker sends none unless set.
const UA = 'yb-maps-cache/1.4 (+https://yasinbadaron90-collab.github.io/yb-maps/)';
const TTL = 86400, KEEP = 2592000, MAX_BODY = 24000, STAGGER_MS = 1500, UP_TIMEOUT_MS = 40000;
const ORIGINS = ['https://yasinbadaron90-collab.github.io', 'https://localhost', 'http://localhost', 'capacitor://localhost'];

function cors(req) {
  const o = req.headers.get('Origin') || '';
  const h = { 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Expose-Headers': 'X-Cache, X-Why', 'Access-Control-Max-Age': '86400' };
  if (ORIGINS.includes(o)) h['Access-Control-Allow-Origin'] = o;
  return h;
}
function reply(req, status, body, extra) {
  return new Response(body, { status, headers: Object.assign({ 'Content-Type': 'application/json' }, cors(req), extra || {}) });
}
async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function ask(url, body, ctl) {
  return fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(body), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, 'Referer': 'https://yasinbadaron90-collab.github.io/yb-maps/' }, signal: ctl.signal })
    .then(async r => {
      if (!r.ok) throw new Error('server ' + r.status);
      const t = await r.text();
      let d; try { d = JSON.parse(t); } catch (e) { throw new Error('not json'); }
      if (!d || !Array.isArray(d.elements) || (d.remark && /error/i.test(d.remark))) throw new Error('bad answer');
      return t;
    });
}
function firstGood(body) {
  return new Promise((resolve, reject) => {
    const ctls = [], timers = []; let fails = 0, done = false; const why = [];
    const end = () => { timers.forEach(clearTimeout); ctls.forEach(c => { try { c.abort(); } catch (e) {} }); };
    UP.forEach((u, i) => {
      timers.push(setTimeout(() => {
        if (done) return;
        const ctl = new AbortController(); ctls.push(ctl);
        const to = setTimeout(() => ctl.abort(), UP_TIMEOUT_MS); timers.push(to);
        ask(u, body, ctl).then(t => { if (!done) { done = true; end(); resolve(t); } },
          (e) => { why.push((i + 1) + ':' + String((e && e.message) || 'x').slice(0, 20)); if (!done && ++fails >= UP.length) { done = true; end(); reject(new Error(why.join(','))); } });
      }, i * STAGGER_MS));
    });
  });
}
// v1.3: the 500 m live-GPS road query is never stored (unique key each time, would burn the 1000 KV writes/day)
async function refill(env, key, q) {
  const t = await firstGood(q);
  if (q.indexOf('around:500,') < 0) try { await env.CACHE.put(key, JSON.stringify({ t: t, at: Date.now() }), { expirationTtl: KEEP }); } catch (e) {}
  return t;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    if (url.pathname === '/' || url.pathname === '/health') return reply(req, 200, '{"ok":true}');
    if (req.method !== 'POST' || url.pathname !== '/api/interpreter') return reply(req, 404, '{"error":"not found"}');
    const raw = await req.text();
    if (raw.length > MAX_BODY) return reply(req, 413, '{"error":"too big"}');
    const m = /^data=(.*)$/s.exec(raw);
    let q; try { q = m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : ''; } catch (e) { q = ''; }
    if (!q.startsWith('[out:json]')) return reply(req, 400, '{"error":"bad query"}');
    const key = 'ov:' + await sha(q);
    let hit = null;
    try { hit = await env.CACHE.get(key, 'json'); } catch (e) { hit = null; }
    if (hit && typeof hit.t === 'string') {
      if (Date.now() - (hit.at || 0) > TTL * 1000) ctx.waitUntil(refill(env, key, q).catch(() => {}));
      return reply(req, 200, hit.t, { 'X-Cache': 'HIT' });
    }
    const pr = refill(env, key, q);
    ctx.waitUntil(pr.catch(() => {}));
    try {
      const t = await pr;
      return reply(req, 200, t, { 'X-Cache': 'MISS' });
    } catch (e) {
      return reply(req, 502, '{"error":"data servers busy"}', { 'X-Why': String((e && e.message) || '').replace(/[^ -~]/g, '').slice(0, 120) });
    }
  }
};
