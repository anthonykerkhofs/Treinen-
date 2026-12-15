// Storingen en werken van andere netbeheerders, elk met een eigen (gratis) API-sleutel:
//  - Nederland:   NS API (NS_API_KEY)            — Nederlandstalig, met stations en coördinaten per traject
//  - Frankrijk:   SNCF API / Navitia (SNCF_API_KEY) — Franstalig
//  - Zwitserland: opentransportdata.swiss SIRI-SX (CH_API_KEY) — Duits/Frans/Italiaans/Engels
// Zonder sleutel wordt dat land gewoon overgeslagen.
export const OS = { nl: [], fr: [], ch: [], err: {}, t: {}, busy: {} };
let UA = 'Treinzicht/1.0';
export const setupStoringen = ua => { UA = ua; };
const KEY = { nl: process.env.NS_API_KEY, fr: process.env.SNCF_API_KEY, ch: process.env.CH_API_KEY || process.env.CH_UNPLANNED_KEY, chp: process.env.CH_API_KEY, chu: process.env.CH_UNPLANNED_KEY };
export const keys = () => ({ nl: !!KEY.nl, fr: !!KEY.fr, ch: !!KEY.ch });
const strip = s => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
const arr = x => x == null ? [] : Array.isArray(x) ? x : [x];
const r5 = x => Math.round(x * 1e5) / 1e5;
const DAY = 864e5;


/* ---------- NS SpoorKaart (echte spoorvorm) ---------- */
const SK = 'https://gateway.apiportal.ns.nl/Spoorkaart-API/api/v1';
const ll = p => Array.isArray(p) ? [r5(+p[0]), r5(+p[1])] : p && p.longitude != null ? [r5(+p.longitude), r5(+p.latitude)] : null;
function parts(g) {
  if (!g) return [];
  if (g.type === 'LineString') return [g.coordinates || []];
  if (g.type === 'MultiLineString') return g.coordinates || [];
  if (g.type === 'GeometryCollection') return (g.geometries || []).flatMap(parts);
  return [];
}
function simp(pts, tol = 0.0004) { if (pts.length < 3) return pts; const o = [pts[0]]; for (let i = 1; i < pts.length - 1; i++) { const p = o[o.length - 1]; if (Math.abs(pts[i][0] - p[0]) + Math.abs(pts[i][1] - p[1]) > tol) o.push(pts[i]); } o.push(pts[pts.length - 1]); return o; }
const flatLines = (g, tol) => parts(g).map(c => simp(c.map(ll).filter(Boolean), tol)).filter(c => c.length > 1).map(c => c.flat());
const feats = j => (j && (j.features || (j.payload && j.payload.features))) || [];
const NSH = () => ({ 'Ocp-Apim-Subscription-Key': KEY.nl, 'User-Agent': UA, Accept: 'application/json' });
export const NSNET = { lines: null, t: 0, err: null };
async function geoNL() {
  const r = await fetch(SK + '/storingen.json?actual=true', { headers: NSH(), signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw Error('SpoorKaart HTTP ' + r.status);
  const m = new Map();
  for (const f of feats(await r.json())) {
    const p = f.properties || {}, id = String(f.id ?? p.id ?? p.disruptionId ?? p.situationId ?? '');
    const L = flatLines(f.geometry, 0.0002);
    if (id && L.length) m.set(id, (m.get(id) || []).concat(L));
  }
  return m;
}
export async function loadNSNet() {
  if (!KEY.nl || NSNET.busy || Date.now() - NSNET.t < 24 * 36e5) return;
  NSNET.busy = true;
  try {
    const r = await fetch(SK + '/spoorkaart', { headers: NSH(), signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw Error('HTTP ' + r.status);
    const out = [];
    for (const f of feats(await r.json())) for (const c of flatLines(f.geometry)) out.push(['', c]);
    if (out.length) { NSNET.lines = out; NSNET.err = null; }
  } catch (e) { NSNET.err = e.message; }
  NSNET.busy = false; NSNET.t = Date.now();
}

/* ---------- Nederland: NS ---------- */
async function loadNL() {
  const r = await fetch('https://gateway.apiportal.ns.nl/disruptions/v3', { headers: { 'Ocp-Apim-Subscription-Key': KEY.nl, 'User-Agent': UA, 'Accept': 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw Error('HTTP ' + r.status + (r.status === 401 ? ' (sleutel ongeldig?)' : ''));
  const j = await r.json(), t0 = Date.now(), out = [];
  const geo = await geoNL().catch(e => { OS.err.nlgeo = e.message; return new Map(); });
  if (geo.size) delete OS.err.nlgeo;
  for (const d of arr(j.payload || j)) {
    const st = Date.parse(d.start || ''), en = Date.parse(d.end || '');
    if (en && en < t0) continue;
    if (st && st > t0 + 14 * DAY) continue;
    const lines = [], names = new Set();
    for (const ps of arr(d.publicationSections)) {
      const s = (ps.section && ps.section.stations) || [];
      const pts = s.filter(x => x.coordinate && x.coordinate.lat != null).map(x => { names.add(x.name); return [r5(x.coordinate.lng), r5(x.coordinate.lat)]; });
      if (pts.length > 1) lines.push(pts.flat());
    }
    const real = geo.get(String(d.id));
    if (real) lines.splice(0, lines.length, ...real);
    const ts = arr(d.timespans)[0] || {};
    const desc = [d.description, ts.situation && ts.situation.label, ts.cause && 'Oorzaak: ' + ts.cause.label, ts.additionalTravelTime && ts.additionalTravelTime.label, d.expectedDuration && d.expectedDuration.description, ...arr(ts.advices).map(a => typeof a === 'string' ? a : a && a.label)].filter(Boolean).map(strip).join('\n');
    const now = d.isActive !== false && (!st || st <= t0);
    let point = null;
    if (!lines.length) { const s = arr(d.publicationSections).flatMap(p => (p.section && p.section.stations) || []).find(x => x.coordinate); if (s) point = [r5(s.coordinate.lng), r5(s.coordinate.lat)]; }
    out.push({ id: 'ns' + d.id, src: 'ns', cc: 'NL', type: d.type === 'MAINTENANCE' ? (now ? 'planned' : 'planned') : 'disturbance', title: strip(d.title) || 'Verstoring', desc, link: d.url || null, start: st ? new Date(st).toISOString() : null, end: en ? new Date(en).toISOString() : null, ts: st || null, stations: [...names].slice(0, 12), lines: lines.length ? lines : null, point, active: now });
  }
  return out;
}

/* ---------- Frankrijk: SNCF (Navitia) ---------- */
const EFFECT = { NO_SERVICE: 'Geen treinverkeer', REDUCED_SERVICE: 'Beperkte dienst', SIGNIFICANT_DELAYS: 'Grote vertragingen', DETOUR: 'Omleiding', MODIFIED_SERVICE: 'Gewijzigde dienst', STOP_MOVED: 'Halte verplaatst', OTHER_EFFECT: 'Melding', UNKNOWN_EFFECT: 'Melding' };
const nav = d => { const p = n => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}00`; };
const coord = o => o && o.coord && o.coord.lat != null ? [r5(+o.coord.lon), r5(+o.coord.lat)] : null;
async function loadFR() {
  const t0 = Date.now(), auth = 'Basic ' + Buffer.from(KEY.fr + ':').toString('base64'), out = [];
  for (let page = 0; page < 3; page++) {
    const r = await fetch(`https://api.sncf.com/v1/coverage/sncf/disruptions?count=200&start_page=${page}&depth=1&since=${nav(new Date(t0))}&until=${nav(new Date(t0 + 7 * DAY))}`, { headers: { Authorization: auth, 'User-Agent': UA }, signal: AbortSignal.timeout(40000) });
    if (!r.ok) throw Error('HTTP ' + r.status + (r.status === 401 ? ' (sleutel ongeldig?)' : ''));
    const j = await r.json(), list = j.disruptions || [];
    for (const d of list) {
      const eff = d.severity && d.severity.effect;
      if (eff === 'ADDITIONAL_SERVICE' || eff === 'NO_EFFECT') continue;
      const io = arr(d.impacted_objects);
      // Alleen meldingen over een lijn, een baanvak of een station, niet over één enkele trein
      const rel = io.filter(o => o.impacted_section || (o.pt_object && ['line', 'stop_area', 'network'].includes(o.pt_object.embedded_type)));
      if (!rel.length) continue;
      const lines = [], names = [];
      let point = null;
      for (const o of rel) {
        const s = o.impacted_section;
        if (s) { const a = coord(s.from && (s.from.stop_area || s.from.stop_point)), b = coord(s.to && (s.to.stop_area || s.to.stop_point)); if (a && b) { lines.push([...a, ...b]); names.push(s.from.name, s.to.name); } }
        else if (o.pt_object.embedded_type === 'stop_area') { const c = coord(o.pt_object.stop_area); if (c && !point) point = c; names.push(o.pt_object.name); }
        else names.push(o.pt_object.name);
      }
      const per = arr(d.application_periods)[0] || {};
      const st = per.begin ? Date.parse(per.begin.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6')) : null;
      const en = per.end ? Date.parse(per.end.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6')) : null;
      const msg = arr(d.messages).sort((a, b) => (b.text || '').length - (a.text || '').length)[0];
      const now = !st || st <= t0;
      const uniq = [...new Set(names.filter(Boolean))];
      out.push({ id: 'fr' + d.id, src: 'sncf', cc: 'FR', type: now && /NO_SERVICE|SIGNIFICANT|REDUCED|DETOUR/.test(eff || '') && !/travaux/i.test(d.cause || '') ? 'disturbance' : 'planned', title: (EFFECT[eff] || 'Melding') + (uniq.length ? ': ' + uniq.slice(0, 2).join(' – ') : ''), desc: msg ? strip(msg.text).slice(0, 1500) : strip(d.cause), lang: 'fr', start: st ? new Date(st).toISOString() : null, end: en ? new Date(en).toISOString() : null, ts: st || null, stations: uniq.slice(0, 10), lines: lines.length ? lines : null, point: lines.length ? null : point });
    }
    if (list.length < 200) break;
  }
  return out.slice(0, 250);
}

/* ---------- Zwitserland: SIRI-SX ---------- */
const GEO = new Map(); // plaatsnaam -> [lon, lat] (opgezocht via Transitous, bewaard)
async function geocode(name) {
  if (GEO.has(name)) return GEO.get(name);
  let p = null;
  try {
    const r = await fetch(`https://api.transitous.org/api/v1/geocode?text=${encodeURIComponent(name)}&type=STOP&place=46.8,8.2&placeBias=5`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (r.ok) { const j = await r.json(); const h = arr(j).find(x => x.lat > 45.7 && x.lat < 47.9 && x.lon > 5.8 && x.lon < 10.6); if (h) p = [r5(h.lon), r5(h.lat)]; }
  } catch { }
  GEO.set(name, p);
  return p;
}
const txt = (node, langs = ['de', 'en', 'fr', 'it']) => {
  const list = arr(node).map(x => typeof x === 'object' ? { l: x['@_xml:lang'] || x['@_lang'] || '', t: x['#text'] ?? '' } : { l: '', t: x });
  for (const l of langs) { const h = list.find(x => String(x.l).toLowerCase().startsWith(l) && x.t); if (h) return { t: String(h.t), l }; }
  return list[0] ? { t: String(list[0].t), l: list[0].l } : { t: '', l: '' };
};
function find(o, key, out = []) { if (!o || typeof o !== 'object') return out; for (const k in o) { if (k === key) out.push(...arr(o[k])); find(o[k], key, out); } return out; }
// Leest het SIRI-SX-antwoord stuk voor stuk: het volledige bestand kan tientallen MB groot zijn,
// te veel om in één keer te verwerken op een kleine server.
async function* situations(r) {
  const { XMLParser } = await import('fast-xml-parser');
  const P = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true });
  const dec = new TextDecoder(), rd = r.body.getReader();
  const OPEN = /<(?:\w+:)?PtSituationElement[\s>]/, CLOSE = /<\/(?:\w+:)?PtSituationElement>/;
  let buf = '', total = 0;
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (value) { buf += dec.decode(value, { stream: true }); total += value.length; }
      for (;;) {
        const a = buf.search(OPEN); if (a < 0) { if (buf.length > 4096) buf = buf.slice(-4096); break; }
        const rest = buf.slice(a), m = CLOSE.exec(rest); if (!m) { buf = rest; if (buf.length > 2e6) buf = ''; break; }
        const chunk = rest.slice(0, m.index + m[0].length); buf = rest.slice(m.index + m[0].length);
        if (chunk.length > 3e5 || !/rail|zug|bahn|gleis|strecke|train|treno|ferrovi/i.test(chunk)) continue;
        try { const o = P.parse(chunk); if (o.PtSituationElement) yield o.PtSituationElement; } catch { }
      }
      if (done || total > 120e6) break;
    }
  } finally { try { await rd.cancel(); } catch { } }
}
async function loadSX(url, key, kind) {
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + key, 'User-Agent': UA, 'Accept-Encoding': 'gzip' }, signal: AbortSignal.timeout(90000) });
  if (!r.ok) throw Error('HTTP ' + r.status + (r.status === 401 || r.status === 403 ? ' (sleutel ongeldig?)' : ''));
  const t0 = Date.now(), out = [];
  for await (const s of situations(r)) {
    const vp = arr(s.ValidityPeriod)[0] || {}, st = Date.parse(vp.StartTime || ''), en = Date.parse(vp.EndTime || '');
    if (en && en < t0) continue;
    if (st && st > t0 + 14 * DAY) continue;
    const modes = find(s, 'VehicleMode').concat(find(s, 'Mode')).map(String).join(' ');
    const sum = txt(s.Summary || find(s, 'SummaryText')), det = txt(s.Description || find(s, 'DescriptionText') || find(s, 'ReasonText'));
    const all = sum.t + ' ' + det.t;
    if (modes && !/rail/i.test(modes)) continue;
    // Liften, roltrappen, automaten en dergelijke zijn geen hinder op het spoor
    if (/lift|aufzug|rolltreppe|ascenseur|escalator|ascensore|scala mobile|billettautomat|automate|distributeur|toilette|wc\b/i.test(sum.t)) continue;
    if (!modes && !/zug|bahn|gleis|strecke|train|treno|ferroviari|rail/i.test(all)) continue;
    const places = [...new Set(find(s, 'StopPlaceName').concat(find(s, 'PlaceName')).map(p => txt(p).t).filter(Boolean))].slice(0, 4);
    const pts = []; for (const n of places) { const p = await geocode(n); if (p) pts.push(p); }
    const now = !st || st <= t0;
    out.push({ id: 'ch' + (s.SituationNumber || kind + out.length), src: 'ch', cc: 'CH', type: kind === 'u' && now ? 'disturbance' : 'planned', title: (strip(sum.t) || places.join(' – ') || 'Melding').slice(0, 140), desc: strip(det.t).slice(0, 1500), lang: sum.l || det.l, start: st ? new Date(st).toISOString() : null, end: en ? new Date(en).toISOString() : null, ts: st || null, stations: places, lines: pts.length > 1 ? [pts.flat()] : null, point: pts.length === 1 ? pts[0] : null });
    if (out.length >= 80) break;
  }
  return out;
}
// Zwitserland: twee aparte diensten met elk een eigen sleutel.
// Onvoorzien (CH_UNPLANNED_KEY): max 2 per minuut, 3000 per dag -> elke 5 min.
// Gepland (CH_API_KEY): max 48 per dag -> elk uur.
const CHS = { u: [], p: [], tp: 0 };
async function loadCH() {
  const t = Date.now(), errs = [];
  if (KEY.chu) await loadSX('https://api.opentransportdata.swiss/la/siri-sx-unplanned', KEY.chu, 'u').then(v => CHS.u = v).catch(e => errs.push('onvoorzien ' + e.message));
  // Gepland: max 48 per dag. Elk uur, en bij 'te veel opvragingen' (429) 3 uur wachten.
  if (KEY.chp && t - CHS.tp > 60 * 60000) { CHS.tp = t; await loadSX('https://api.opentransportdata.swiss/la/siri-sx', KEY.chp, 'p').then(v => CHS.p = v).catch(e => { if (/429/.test(e.message)) CHS.tp = t + 2 * 60 * 60000; else errs.push('gepland ' + e.message); }); }
  const seen = new Set(CHS.u.map(x => x.id));
  const all = [...CHS.u, ...CHS.p.filter(x => !seen.has(x.id))];
  if (errs.length && !all.length) throw Error(errs.join(', '));
  if (errs.length) OS.err.ch = errs.join(', '); 
  return all;
}

/* ---------- Verversen ---------- */
const LOAD = { nl: [loadNL, 5], fr: [loadFR, 10], ch: [loadCH, 5] };
export function refreshStoringen() {
  for (const cc in LOAD) {
    if (!KEY[cc] || OS.busy[cc] || Date.now() - (OS.t[cc] || 0) < LOAD[cc][1] * 60000) continue;
    OS.busy[cc] = true;
    (delete OS.err[cc], LOAD[cc][0]()).then(v => { OS[cc] = v; }).catch(e => { OS.err[cc] = e.message; }).finally(() => { OS.busy[cc] = false; OS.t[cc] = Date.now(); });
  }
}
export const storingen = () => [...OS.nl, ...OS.fr, ...OS.ch];
