// Zeezicht live — relay-server voor AISStream.io
// Houdt één WebSocket-verbinding met AISStream open, bewaart van elk schip de laatste gegevens
// in het geheugen en levert die aan de Zeezicht-pagina. Je API-sleutel blijft op de server.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORTS } from './ports.js';

const DIR = dirname(fileURLToPath(import.meta.url));
import { existsSync } from 'node:fs';
// De pagina staat in de map public/, of (als die ontbreekt) naast server.js
const PUB = existsSync(join(DIR, 'public', 'index.html')) ? join(DIR, 'public') : DIR;
const FILES = new Set(['index.html', 'land-110m.json', 'land-50m.json']);
const KEY = process.env.AISSTREAM_API_KEY;
// Bron: 'digitraffic' (standaard, gratis, Oostzee) of 'aisstream' (wereldwijd, sleutel nodig)
const SOURCE = (process.env.SOURCE || (KEY ? 'aisstream' : 'digitraffic')).toLowerCase();
const SRC = {
  digitraffic: { area: 'Oostzee', view: [9, 53.5, 31, 66.5], attr: 'Bron: Fintraffic / digitraffic.fi, licentie CC BY 4.0. Dekking: Oostzee en Finse wateren.' },
  aisstream: { area: 'wereldwijd', view: null, attr: 'Bron: AISStream.io, een netwerk van ontvangers aan land. Midden op zee is de dekking beperkt.' }
}[SOURCE] || {};
const PORT = +process.env.PORT || 3000;
// Optioneel: beperk het gebied, bv. Europa: "30,-30,72,45" (zuid,west,noord,oost). Meerdere vakken scheiden met ";".
const BOXES = (process.env.AIS_BBOX || '-90,-180,90,180').split(';').map(b => {
  const [s, w, n, e] = b.split(',').map(Number);
  return [[s, w], [n, e]];
});
const MAX_AGE = 90 * 60 * 1000; // schepen zonder bericht in 90 min verdwijnen

const V = new Map();
const ST = { connected: false, started: Date.now(), msgs: 0, rate: 0, lastMsg: 0, error: null };
const now = () => Date.now();
const clean = s => String(s || '').replace(/@+/g, ' ').replace(/\s+/g, ' ').trim();
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/* ---------- Bestemming herkennen ---------- */
for (const p of PORTS) {
  p.r = [0, 4, 6, 9, 12, 15][p.size] || 8; // straal van het havengebied in km
  p.toks = [norm(p.name), ...p.al.map(norm)].filter(t => t.length >= 5);
}
const PIDX = Object.fromEntries(PORTS.map((p, i) => [p.code, i]));
function matchDest(d) {
  if (!d) return null;
  let s = String(d).toUpperCase();
  if (s.includes('>')) s = s.slice(s.lastIndexOf('>') + 1);
  const n = norm(s);
  if (n.length < 4) return null;
  for (const p of PORTS) if (n === p.code || n.startsWith(p.code) || n.endsWith(p.code)) return p.code;
  let best = null, bl = 0; // langste herkende naam wint
  for (const p of PORTS) for (const t of p.toks) if (t.length > bl && n.includes(t)) { best = p.code; bl = t.length; }
  return best;
}
function etaOf(e) {
  if (!e || !e.Month || !e.Day || e.Hour > 23 || e.Minute > 59) return null;
  const y = new Date().getUTCFullYear();
  let t = Date.UTC(y, e.Month - 1, e.Day, e.Hour, e.Minute);
  if (t < now() - 182 * 864e5) t = Date.UTC(y + 1, e.Month - 1, e.Day, e.Hour, e.Minute);
  return t;
}

/* ---------- Gegevens bijwerken (gemeenschappelijk voor alle bronnen) ---------- */
function get(m) {
  let v = V.get(m);
  if (!v) { v = { m, tr: [], c0: now() }; V.set(m, v); }
  return v;
}
function track(v) {
  const t = Math.round(v.ts / 1000), tr = v.tr, n = tr.length;
  if (n && (Math.abs(tr[n - 3] - v.lo) > 5 || Math.abs(tr[n - 2] - v.la) > 5)) tr.length = 0; // sprong: spoor opnieuw
  const k = tr.length;
  if (!k || Math.abs(tr[k - 3] - v.lo) + Math.abs(tr[k - 2] - v.la) > 0.03 || (t - tr[k - 1] > 900 && (v.s || 0) > 0.5)) {
    tr.push(+v.lo.toFixed(4), +v.la.toFixed(4), t);
    if (tr.length > 72) tr.splice(0, 3);
  }
}
const okNum = (x, max) => (typeof x === 'number' && x >= 0 && x < max ? x : null);
// p: { la, lo, s, c, h, ns, cls, ts }
function setPos(m, p) {
  ST.msgs++; ST.lastMsg = now();
  if (!m || !(Math.abs(p.la) <= 90 && Math.abs(p.lo) <= 180) || (p.la === 0 && p.lo === 0)) return;
  const v = get(m), ts = Math.min(p.ts || now(), now());
  if (v.ts && ts < v.ts) return; // ouder bericht dan wat we al hebben
  v.la = p.la; v.lo = p.lo;
  v.s = okNum(p.s, 102.2); v.c = okNum(p.c, 360); v.h = okNum(p.h, 360);
  if (p.ns != null && p.ns !== 15) v.ns = p.ns;
  if (p.cls) v.cls = p.cls;
  v.ts = ts;
  track(v);
}
// o: { n, i, cs, t, L, B, dr, d, e, cls }
function setMeta(m, o) {
  ST.msgs++; ST.lastMsg = now();
  if (!m) return;
  const v = get(m);
  for (const k in o) if (o[k] != null && o[k] !== '' && o[k] !== 0) v[k] = o[k];
  if (o.d != null) v.dp = matchDest(v.d);
  v.st = now();
}
const dims = (a, b, c, d) => ({ L: (a || 0) + (b || 0) || null, B: (c || 0) + (d || 0) || null });

/* ---------- Bron 1: Digitraffic (Fintraffic, open data, Oostzee) ---------- */
const DT_USER = process.env.DIGITRAFFIC_USER || 'Zeezicht/1.0';
const etaPacked = e => e ? etaOf({ Month: (e >> 16) & 15, Day: (e >> 11) & 31, Hour: (e >> 6) & 31, Minute: e & 63 }) : null;
function dtMeta(j) {
  setMeta(j.mmsi, { n: clean(j.name), i: j.imo || null, cs: clean(j.callSign), t: j.type ?? j.shipType, ...dims(j.refA, j.refB, j.refC, j.refD), dr: j.draught ? j.draught / 10 : null, d: clean(j.destination), e: etaPacked(j.eta), cls: 'A' });
}
function dtPos(m, j, lo, la, ts) {
  setPos(m, { la, lo, s: j.sog, c: j.cog, h: j.heading, ns: j.navStat, ts });
}
async function dtSnapshot() {
  const h = { 'Digitraffic-User': DT_USER, 'Accept-Encoding': 'gzip' };
  try {
    const meta = await (await fetch('https://meri.digitraffic.fi/api/ais/v1/vessels', { headers: h })).json();
    for (const j of meta) dtMeta(j);
    const loc = await (await fetch('https://meri.digitraffic.fi/api/ais/v1/locations', { headers: h })).json();
    for (const f of loc.features || []) { const p = f.properties || {}, c = f.geometry && f.geometry.coordinates; if (c) dtPos(f.mmsi || p.mmsi, p, c[0], c[1], p.timestampExternal); }
    console.log(`Digitraffic-momentopname: ${meta.length} schepen, ${(loc.features || []).length} posities`);
  } catch (e) { ST.error = 'Digitraffic REST: ' + e.message; console.error(ST.error); }
}
async function digitraffic() {
  const { default: mqtt } = await import('mqtt');
  await dtSnapshot();
  const c = mqtt.connect('wss://meri.digitraffic.fi:443/mqtt', {
    clientId: 'zeezicht_' + Math.random().toString(16).slice(2, 10),
    reconnectPeriod: 5000, keepalive: 60,
    wsOptions: { headers: { 'Digitraffic-User': DT_USER } }
  });
  c.on('connect', () => { ST.connected = true; ST.error = null; c.subscribe('vessels-v2/#'); console.log('Verbonden met Digitraffic MQTT'); });
  c.on('close', () => { ST.connected = false; });
  c.on('error', e => { ST.error = 'Digitraffic MQTT: ' + e.message; });
  c.on('message', (topic, buf) => {
    const [, mm, kind] = topic.split('/'), m = +mm;
    if (!m || !kind) return;
    try {
      const j = JSON.parse(buf);
      if (kind.startsWith('location')) dtPos(m, j, j.lon, j.lat, j.time ? j.time * 1000 : null);
      else if (kind === 'metadata') dtMeta({ ...j, mmsi: m });
    } catch { }
  });
  setInterval(dtSnapshot, 30 * 60 * 1000); // af en toe volledig bijwerken
}

/* ---------- Bron 2: AISStream.io (wereldwijd, API-sleutel nodig) ---------- */
const POS = new Set(['PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport']);
function handle(j) {
  const md = j.MetaData || {}, m = md.MMSI, type = j.MessageType, b = j.Message && j.Message[type];
  if (!m || !b) return;
  const mn = clean(md.ShipName);
  if (mn && !(V.get(m) || {}).n) setMeta(m, { n: mn });
  if (POS.has(type)) {
    setPos(m, { la: b.Latitude, lo: b.Longitude, s: b.Sog, c: b.Cog, h: b.TrueHeading, ns: type === 'PositionReport' ? b.NavigationalStatus : null, cls: type === 'PositionReport' ? 'A' : 'B' });
    if (type === 'ExtendedClassBPositionReport') setMeta(m, { n: clean(b.Name), t: b.Type });
  } else if (type === 'ShipStaticData') {
    const D = b.Dimension || {};
    setMeta(m, { n: clean(b.Name), i: b.ImoNumber || null, cs: clean(b.CallSign), t: b.Type, ...dims(D.A, D.B, D.C, D.D), dr: b.MaximumStaticDraught || null, d: clean(b.Destination), e: etaOf(b.Eta), cls: 'A' });
  } else if (type === 'StaticDataReport') {
    if (b.ReportA && b.ReportA.Valid) setMeta(m, { n: clean(b.ReportA.Name) });
    if (b.ReportB && b.ReportB.Valid) { const D = b.ReportB.Dimension || {}; setMeta(m, { t: b.ReportB.ShipType, cs: clean(b.ReportB.CallSign), ...dims(D.A, D.B, D.C, D.D) }); }
  }
}
let wait = 2000, ws = null;
async function aisstream() {
  const { default: WebSocket } = await import('ws');
  const go = () => {
    ws = new WebSocket('wss://stream.aisstream.io/v0/stream');
    ws.on('open', () => {
      ST.connected = true; ST.error = null; wait = 2000;
      ws.send(JSON.stringify({ APIKey: KEY, BoundingBoxes: BOXES, FilterMessageTypes: ['PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport', 'ShipStaticData', 'StaticDataReport'] }));
      console.log('Verbonden met AISStream');
    });
    ws.on('message', d => { try { const j = JSON.parse(d); if (j.error) { ST.error = j.error; console.error('AISStream:', j.error); } else handle(j); } catch { } });
    ws.on('close', () => { ST.connected = false; setTimeout(go, wait); wait = Math.min(wait * 2, 60000); });
    ws.on('error', e => { ST.error = e.message; });
  };
  go();
  setInterval(() => { if (ws && ST.connected && now() - ST.lastMsg > 90000) ws.terminate(); }, 30000); // waakhond
}

/* ---------- Opruimen, tempo en havenstatistieken ---------- */
let lastMsgs = 0;
setInterval(() => {
  const t = now();
  for (const [m, v] of V) if (t - (v.ts || v.st || v.c0) > MAX_AGE) V.delete(m);
  ST.rate = ST.msgs - lastMsgs; lastMsgs = ST.msgs;
}, 60000);

let PS = PORTS.map(() => ({ moor: [], anc: [], inb: [] }));
function portStats() {
  const res = PORTS.map(() => ({ moor: [], anc: [], inb: [] })), t = now();
  for (const v of V.values()) {
    if (v.la == null) continue;
    let inP = -1;
    for (let k = 0; k < PORTS.length; k++) {
      const p = PORTS[k], dy = (v.la - p.lat) * 111;
      if (dy > 2 * p.r || dy < -2 * p.r) continue;
      const dx = (v.lo - p.lon) * 111 * Math.cos(p.lat * Math.PI / 180), d = Math.sqrt(dx * dx + dy * dy);
      const slow = v.s == null || v.s < 1;
      if (d < p.r && slow) { (v.ns === 1 ? res[k].anc : res[k].moor).push(v); inP = k; break; }
      if (d < 2 * p.r && v.ns === 1) { res[k].anc.push(v); inP = k; break; }
    }
    if (inP >= 0) { v.lp = PORTS[inP].code; v.lpt = t; }
    else if (v.dp && PIDX[v.dp] != null && (v.s == null || v.s >= 0.5)) res[PIDX[v.dp]].inb.push(v);
  }
  PS = res;
}
setInterval(portStats, 30000);
setTimeout(portStats, 5000);

/* ---------- HTTP ---------- */
const gc = (a, b) => { const r = Math.PI / 180, x = Math.sin((b[1] - a[1]) * r / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin((b[0] - a[0]) * r / 2) ** 2; return 2 * 3440.065 * Math.asin(Math.sqrt(x)); };
const age = v => Math.round((now() - (v.ts || v.st || v.c0)) / 1000);
const r1 = x => x == null ? null : Math.round(x * 10) / 10;
const row = v => [v.m, +v.lo.toFixed(4), +v.la.toFixed(4), r1(v.s), r1(v.c), v.h ?? null, v.t ?? null, v.ns ?? null, v.n || '', age(v), v.dp || ''];
const prow = (v, p) => [v.m, v.n || '', v.t ?? null, v.s ?? null, Math.round(gc([v.lo, v.la], [p.lon, p.lat])), v.e || null, v.ns ?? null];

function send(req, res, body, type = 'application/json; charset=utf-8', cache = 'no-store') {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const h = { 'Content-Type': type, 'Cache-Control': cache };
  if (buf.length > 1024 && /gzip/.test(req.headers['accept-encoding'] || '')) { buf = gzipSync(buf); h['Content-Encoding'] = 'gzip'; }
  h['Content-Length'] = buf.length;
  res.writeHead(200, h); res.end(buf);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  try {
    if (p === '/api/vessels') {
      const b = (u.searchParams.get('bbox') || '-180,-90,180,90').split(',').map(Number);
      const max = Math.min(10000, +u.searchParams.get('max') || 5000);
      const out = [];
      for (const v of V.values()) if (v.la != null && v.lo >= b[0] && v.la >= b[1] && v.lo <= b[2] && v.la <= b[3]) out.push(v);
      const total = out.length, K = Math.ceil(total / max);
      const list = K > 1 ? out.filter(v => (Math.imul(v.m | 0, 2654435761) >>> 0) % K === 0) : out;
      return send(req, res, { total, v: list.map(row) });
    }
    if (p.startsWith('/api/vessel/')) {
      const v = V.get(+p.slice(12));
      if (!v) return send(req, res, { gone: true });
      return send(req, res, { m: v.m, n: v.n, i: v.i, cs: v.cs, t: v.t, L: v.L, B: v.B, dr: v.dr, d: v.d, dp: v.dp, e: v.e, la: v.la, lo: v.lo, s: v.s, c: v.c, h: v.h, ns: v.ns, cls: v.cls, age: age(v), tr: v.tr, lp: v.lp, lpt: v.lpt });
    }
    if (p === '/api/ports') return send(req, res, PORTS.map((q, i) => ({ code: q.code, name: q.name, cc: q.cc, lon: q.lon, lat: q.lat, size: q.size, moor: PS[i].moor.length, anc: PS[i].anc.length, inb: PS[i].inb.length })));
    if (p.startsWith('/api/port/')) {
      const i = PIDX[p.slice(10).toUpperCase()];
      if (i == null) return send(req, res, { error: 'onbekend' });
      const q = PORTS[i], s = PS[i];
      const byD = (a, b) => a[4] - b[4];
      return send(req, res, { moor: s.moor.map(v => prow(v, q)).slice(0, 60), anc: s.anc.map(v => prow(v, q)).slice(0, 60), inb: s.inb.map(v => prow(v, q)).sort(byD).slice(0, 60), n: { moor: s.moor.length, anc: s.anc.length, inb: s.inb.length } });
    }
    if (p === '/api/search') {
      const q = (u.searchParams.get('q') || '').trim().toUpperCase(), out = [];
      if (q.length >= 2) for (const v of V.values()) {
        if (v.la == null) continue;
        if ((v.n && v.n.includes(q)) || String(v.m).startsWith(q) || (v.i && String(v.i).startsWith(q))) { out.push([v.m, v.n || '', v.t ?? null, v.dp || '']); if (out.length >= 12) break; }
      }
      return send(req, res, out);
    }
    if (p === '/api/status') {
      let pos = 0; for (const v of V.values()) if (v.la != null) pos++;
      return send(req, res, { connected: ST.connected, vessels: pos, rate: ST.rate || Math.round(ST.msgs / Math.max(1, (now() - ST.started) / 60000)), uptime: Math.round((now() - ST.started) / 1000), last: ST.lastMsg ? Math.round((now() - ST.lastMsg) / 1000) : null, error: ST.error, source: SOURCE, area: SRC.area, view: SRC.view, attr: SRC.attr });
    }
    const f = p === '/' ? 'index.html' : p.slice(1);
    if (!FILES.has(f)) { res.writeHead(404); return res.end('Niet gevonden'); }
    const data = await readFile(join(PUB, f));
    return send(req, res, data, MIME[extname(f)] || 'application/octet-stream', f.endsWith('.json') ? 'public, max-age=86400' : 'no-cache');
  } catch (e) {
    res.writeHead(404); res.end('Niet gevonden');
  }
}).listen(PORT, () => console.log(`Zeezicht draait op poort ${PORT}`));

if (process.env.MOCK) { ST.connected = true; import(process.env.MOCK).then(m => m.start(handle, { dtMeta, dtPos })); }
else if (SOURCE === 'aisstream') { if (KEY) aisstream(); else { ST.error = 'AISSTREAM_API_KEY ontbreekt'; console.error(ST.error); } }
else digitraffic();
