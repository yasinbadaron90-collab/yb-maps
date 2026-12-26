// YB Maps drive log mail (v120). NOT a Worker of its own: two pieces added by hand to the existing Worker `wispy-thunder-bc04`.
// Needs one new secret, MAPS_LOG_CODE (12 or more characters), typed by Yasin himself in Cloudflare and in Maps > Settings > Drive log.
// Uses the secrets that are already there: RESEND_API_KEY and REPORT_TO_EMAIL. The mail can only go to REPORT_TO_EMAIL.
//
// PIECE 1: in fetch(), straight after the line   const _path = new URL(request.url).pathname;
//     if (_path === '/maps-log') return handleMapsLog(request, env);
//
// PIECE 2: at the very end of the file:

// ── YB Maps drive log (v120) ──
let _mapsLogBad = [], _mapsLogSent = [];
async function handleMapsLog(request, env) {
  const out = (status, o) => new Response(JSON.stringify(Object.assign({ maps: 1 }, o)), { status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
  if (request.method !== 'POST') return out(405, { ok: false });
  if (!env.MAPS_LOG_CODE || env.MAPS_LOG_CODE.trim().length < 12 || !env.RESEND_API_KEY || !env.REPORT_TO_EMAIL) return out(503, { ok: false, error: 'not set up' });
  const now = Date.now();
  _mapsLogBad = _mapsLogBad.filter(t => now - t < 600000);
  _mapsLogSent = _mapsLogSent.filter(t => now - t < 3600000);
  if (_mapsLogBad.length >= 20 || _mapsLogSent.length >= 30) return out(429, { ok: false });
  if (+(request.headers.get('Content-Length') || 0) > 300000) return out(413, { ok: false });
  const raw = await request.text();
  if (raw.length > 100000) return out(413, { ok: false });
  let b; try { b = JSON.parse(raw); } catch (e) { b = null; }
  if (!b || typeof b.code !== 'string') return out(400, { ok: false });
  const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(b.code.trim()), hash(env.MAPS_LOG_CODE.trim())]);
  let diff = 0; for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  if (diff) { _mapsLogBad.push(now); return out(401, { ok: false }); }
  const test = b.test === 1;
  if (!test && (typeof b.text !== 'string' || !b.text)) return out(400, { ok: false });
  const when = String(b.when || '').replace(/[^\w :]/g, '').slice(0, 60);
  const id = [...await hash(test ? 'test' + now : b.text)].map(v => v.toString(16).padStart(2, '0')).join('').slice(0, 40);
  _mapsLogSent.push(now);
  let res;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json', 'Idempotency-Key': 'maps-log-' + id },   // a retry after a lost answer does not send it twice
      body: JSON.stringify({ from: 'onboarding@resend.dev', to: env.REPORT_TO_EMAIL, subject: test ? 'YB Maps drive log: test' : 'YB Maps drive log ' + when, text: test ? 'The code works. Your drives will arrive here by themselves.' : b.text })
    });
  } catch (e) { return out(502, { ok: false }); }
  return res.ok ? out(200, { ok: true }) : out(502, { ok: false, mail: res.status });
}
