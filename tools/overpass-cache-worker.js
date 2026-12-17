// YB Maps Overpass cache. POST /api/interpreter with the same body the app sends (data=<query>).
// Answers are kept 24 h at Cloudflare, keyed by the query. Misses are asked of four public Overpass servers
// (staggered, first good answer wins). Errors are never kept. No keys, no logs of the query.
const UP = [
  'https://overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];
// overpass-api.de refuses requests with no User-Agent of their own (since April 2026); a Worker sends none unless set.
const UA = 'yb-maps-cache/1.1 (+https://yasinbadaron90-collab.github.io/yb-maps/)';
const TTL = 86400, MAX_BODY = 24000, STAGGER_MS = 1500, UP_TIMEOUT_MS = 40000;
const ORIGINS = ['https://yasinbadaron90-collab.github.io', 'https://localhost', 'http://localhost', 'capacitor://localhost'];

function cors(req) {
  const o = req.headers.get('Origin') || '';
  const h = { 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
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
    const ctls = [], timers = []; let fails = 0, done = false;
    const end = () => { timers.forEach(clearTimeout); ctls.forEach(c => { try { c.abort(); } catch (e) {} }); };
    UP.forEach((u, i) => {
      timers.push(setTimeout(() => {
        if (done) return;
        const ctl = new AbortController(); ctls.push(ctl);
        const to = setTimeout(() => ctl.abort(), UP_TIMEOUT_MS); timers.push(to);
        ask(u, body, ctl).then(t => { if (!done) { done = true; end(); resolve(t); } },
          () => { if (!done && ++fails >= UP.length) { done = true; end(); reject(new Error('all failed')); } });
      }, i * STAGGER_MS));
    });
  });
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
    const key = new Request('https://yb-maps-cache.invalid/ov/' + await sha(q));
    const cache = caches.default;
    const hit = await cache.match(key);
    if (hit) return reply(req, 200, await hit.text(), { 'X-Cache': 'HIT' });
    try {
      const t = await firstGood(q);
      ctx.waitUntil(cache.put(key, new Response(t, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + TTL } })));
      return reply(req, 200, t, { 'X-Cache': 'MISS' });
    } catch (e) {
      return reply(req, 502, '{"error":"data servers busy"}');
    }
  }
};
