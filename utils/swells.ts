/**
 * Multi-swell detection and tracking.
 *
 * NDBC's .spec summary collapses the sea into one "swell" per reading, so two
 * swells in the water at once blur together. Here we read the full spectrum
 * (.data_spec energy per frequency + .swdir mean direction per frequency),
 * split it into separate swell trains, then follow each train through time and
 * across buoys by its period and direction. The same tracker runs on forecast
 * swells (Open-Meteo primary/secondary/tertiary swell + wind wave), whose
 * "primary/secondary" slots shuffle from hour to hour.
 *
 * Self-contained (no runtime imports) so it can be tested outside the app.
 */

export interface LatLon { lat: number; lon: number }

/** One swell component seen at one place and time. */
export interface SwellObs {
  t: number;          // epoch ms
  sourceId: string;   // buoy id, or forecast point id
  hsFt: number;       // significant height of this component (ft)
  tp: number;         // peak period (s)
  dir: number;        // direction it comes FROM (deg true)
}

export type SwellStatus = 'candidate' | 'active' | 'faded';

// ── Tuning ───────────────────────────────────────────────────────────────────
export const GROUNDSWELL_S = 10;     // periods at/above this are groundswell
const MIN_FT = 1;                    // ignore components smaller than this
const MIN_PERIOD_S = 5;              // below this it's local chop, not swell
const VALLEY_RATIO = 0.6;            // a valley must dip below 60% of the smaller peak
const TRACK_DIR = 25;                // deg — same track at one buoy if direction within this
const TRACK_TP = 2.5;                // s — and period within this
const TRACK_GAP = 3 * 3600e3;        // a track can skip readings for up to 3 h
const CONFIRM_COUNT = 4;             // readings at one buoy before it counts
const CANDIDATE_TTL = 4 * 3600e3;    // drop unconfirmed blips after this
const FADE_AFTER = 6 * 3600e3;       // active → faded when unseen this long
const GROUP_DIR = 30;                // deg — tracks at different buoys are one swell
const GROUP_TP = 2.5;                // s — if their leading-edge periods are this close
const GROUP_GAP = 24 * 3600e3;       // and they overlap or are within a day of each other
const MAX_TRACKS = 600;              // cap stored history

const rad = (d: number) => (d * Math.PI) / 180;
export const angDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const circMean = (ds: number[], ws: number[]) => {
  let s = 0, c = 0;
  ds.forEach((d, i) => { s += ws[i] * Math.sin(rad(d)); c += ws[i] * Math.cos(rad(d)); });
  return ((Math.atan2(s, c) * 180) / Math.PI + 360) % 360;
};

// ── NDBC spectral files ──────────────────────────────────────────────────────
export interface SpecRow { t: number; vals: number[]; freqs: number[] }

/** Parses .data_spec / .swdir text (newest first). Skips a cut-off last line. */
export function parseSpectral(txt: string): SpecRow[] {
  const rows: SpecRow[] = [];
  const lines = txt.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (!line || line.startsWith('#')) continue;
    // A ranged download ends mid-line; only trust lines followed by a newline.
    if (li === lines.length - 1) break;
    const head = line.trim().split(/\s+/, 5).map(Number);
    if (head.length < 5 || head.some(isNaN)) continue;
    const t = Date.UTC(head[0], head[1] - 1, head[2], head[3], head[4]);
    const vals: number[] = [];
    const freqs: number[] = [];
    const re = /(-?[\d.]+)\s+\(([\d.]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) { vals.push(Number(m[1])); freqs.push(Number(m[2])); }
    if (vals.length > 5) rows.push({ t, vals, freqs });
  }
  return rows;
}

/** Splits one spectrum into swell components at energy valleys and direction jumps. */
export function partitionSpectrum(energy: number[], dirs: number[], freqs: number[]): Omit<SwellObs, 't' | 'sourceId'>[] {
  const n = Math.min(energy.length, dirs.length, freqs.length);
  if (n < 5) return [];
  const f = freqs.slice(0, n);
  const E = energy.slice(0, n).map(v => (v > 0 && v < 999 ? v : 0));
  const D = dirs.slice(0, n);
  const ok = (i: number) => D[i] >= 0 && D[i] < 999;
  const df = f.map((x, i) => (i === 0 ? f[1] - f[0] : i === n - 1 ? f[i] - f[i - 1] : (f[i + 1] - f[i - 1]) / 2));
  const Es = E.map((_, i) => (E[Math.max(0, i - 1)] + 2 * E[i] + E[Math.min(n - 1, i + 1)]) / 4);

  // Peaks of the smoothed spectrum; neighbouring peaks only stay separate when
  // the valley between them is clearly lower than the smaller peak, or the
  // direction swings between them. Otherwise noise splits one swell in two.
  const peaks: number[] = [];
  for (let i = 0; i < n; i++) {
    const l = i === 0 ? -1 : Es[i - 1];
    const r = i === n - 1 ? -1 : Es[i + 1];
    if (Es[i] > 0 && Es[i] > l && Es[i] >= r) peaks.push(i);
  }
  const cuts = [0];
  let keep = peaks[0];
  for (let k = 1; k < peaks.length; k++) {
    const a = keep, b = peaks[k];
    let v = a;
    for (let i = a; i <= b; i++) if (Es[i] < Es[v]) v = i;
    const deep = Es[v] < VALLEY_RATIO * Math.min(Es[a], Es[b]);
    const swing = ok(a) && ok(b) && angDiff(D[a], D[b]) > 45;
    if (deep || swing) { cuts.push(v + (Es[v + 1] < Es[v] ? 1 : 0)); keep = b; }
    else if (Es[b] > Es[a]) keep = b;
  }
  cuts.push(n);

  const parts: { hsFt: number; tp: number; dir: number }[] = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const idx: number[] = [];
    for (let i = cuts[k]; i < cuts[k + 1]; i++) if (ok(i) && E[i] > 0) idx.push(i);
    if (!idx.length) continue;
    const m0 = idx.reduce((s, i) => s + E[i] * df[i], 0);
    const ip = idx.reduce((a, i) => (E[i] > E[a] ? i : a), idx[0]);
    parts.push({
      hsFt: 4 * Math.sqrt(m0) * 3.28084,
      tp: 1 / f[ip],
      dir: circMean(idx.map(i => D[i]), idx.map(i => E[i] * df[i])),
    });
  }

  // Neighbouring pieces with close period and direction are one swell.
  const merged: typeof parts = [];
  for (const p of parts.sort((a, b) => b.tp - a.tp)) {
    const q = merged.find(x => Math.abs(x.tp - p.tp) < 2 && angDiff(x.dir, p.dir) < 25);
    if (q) {
      if (p.hsFt > q.hsFt) { q.tp = p.tp; q.dir = p.dir; }
      q.hsFt = Math.hypot(q.hsFt, p.hsFt);
    } else merged.push({ ...p });
  }
  return merged.filter(p => p.hsFt >= MIN_FT && p.tp >= MIN_PERIOD_S);
}

/** Joins a buoy's .data_spec and .swdir downloads into swell observations. */
export function buoyObservations(sourceId: string, specTxt: string, dirTxt: string, afterT = 0): SwellObs[] {
  const dirByT = new Map(parseSpectral(dirTxt).map(r => [r.t, r]));
  const out: SwellObs[] = [];
  for (const row of parseSpectral(specTxt)) {
    if (row.t <= afterT) continue;
    const d = dirByT.get(row.t);
    if (!d) continue;
    // .data_spec's first value is the separation frequency, not a bin.
    const energy = row.vals.slice(row.vals.length - d.vals.length);
    for (const p of partitionSpectrum(energy, d.vals, d.freqs)) out.push({ t: row.t, sourceId, ...p });
  }
  return out;
}

// ── Open-Meteo marine forecast ───────────────────────────────────────────────
export const OPEN_METEO_SWELL_VARS = ['swell_wave', 'secondary_swell_wave', 'tertiary_swell_wave', 'wind_wave'] as const;

/** Turns an Open-Meteo marine `hourly` block into swell observations. */
export function forecastObservations(sourceId: string, hourly: Record<string, (number | string | null)[]>): SwellObs[] {
  const times = (hourly.time ?? []) as string[];
  const out: SwellObs[] = [];
  times.forEach((iso, i) => {
    const t = Date.parse(iso.endsWith('Z') ? iso : iso + 'Z');
    for (const v of OPEN_METEO_SWELL_VARS) {
      const h = hourly[v + '_height']?.[i] as number | null;
      const tp = hourly[v + '_period']?.[i] as number | null;
      const dir = hourly[v + '_direction']?.[i] as number | null;
      if (h == null || tp == null || dir == null) continue;
      const hsFt = h * 3.28084;
      if (hsFt >= MIN_FT && tp >= MIN_PERIOD_S) out.push({ t, sourceId, hsFt, tp, dir });
    }
  });
  return out;
}

// ── Tracking ─────────────────────────────────────────────────────────────────
// Each buoy is tracked on its own (the south buoys sit in the islands' shadow
// and see a bent, smaller version of a north swell), then tracks from
// different buoys that agree on direction and leading-edge period are grouped
// into one swell.

/** One swell followed through time at a single source. */
export interface Track {
  id: string;
  sourceId: string;
  status: SwellStatus;
  firstSeen: number;
  lastSeen: number;
  dir: number;
  tp: number;
  tpMax: number;
  hsFt: number;
  peakFt: number;
  peakAt: number;
  obsCount: number;
}

export interface TrackerState {
  tracks: Track[];
  lastT: Record<string, number>;    // newest reading processed per source
}

export const emptyTracker = (): TrackerState => ({ tracks: [], lastT: {} });

function trackCost(k: Track, o: SwellObs): number | null {
  if (k.status === 'faded' || k.sourceId !== o.sourceId) return null;
  if (Math.abs(o.t - k.lastSeen) > TRACK_GAP) return null;
  const dd = angDiff(k.dir, o.dir);
  const dt = Math.abs(k.tp - o.tp);
  if (dd > TRACK_DIR || dt > TRACK_TP) return null;
  return dd / TRACK_DIR + dt / TRACK_TP;
}

/** Feeds observations (any order) into the tracker. Returns a new state. */
export function trackSwells(prev: TrackerState, obs: SwellObs[], nowMs: number): TrackerState {
  const tracks = prev.tracks.map(k => ({ ...k }));
  const lastT = { ...prev.lastT };

  // Group by reading (source + time), oldest first.
  const groups = new Map<string, SwellObs[]>();
  for (const o of [...obs].sort((a, b) => a.t - b.t)) {
    if (o.t <= (prev.lastT[o.sourceId] ?? 0)) continue;
    const key = o.sourceId + '@' + o.t;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(o);
  }

  for (const group of groups.values()) {
    const { t, sourceId } = group[0];
    ageOut(tracks, t, sourceId);
    // Greedy one-to-one matching, cheapest pairs first.
    const pairs: { k: Track; o: SwellObs; c: number }[] = [];
    for (const o of group) for (const k of tracks) {
      const c = trackCost(k, o);
      if (c != null) pairs.push({ k, o, c });
    }
    pairs.sort((a, b) => a.c - b.c);
    const usedK = new Set<Track>();
    const usedO = new Set<SwellObs>();
    for (const { k, o } of pairs) {
      if (usedK.has(k) || usedO.has(o)) continue;
      usedK.add(k); usedO.add(o);
      absorb(k, o);
    }
    for (const o of group) {
      if (usedO.has(o)) continue;
      tracks.push({
        id: `${o.sourceId}-${o.t}-${Math.round(o.tp)}-${Math.round(o.dir)}`,
        sourceId: o.sourceId,
        status: 'candidate',
        firstSeen: o.t, lastSeen: o.t,
        dir: o.dir, tp: o.tp, tpMax: o.tp, hsFt: o.hsFt,
        peakFt: o.hsFt, peakAt: o.t,
        obsCount: 1,
      });
    }
    lastT[sourceId] = Math.max(lastT[sourceId] ?? 0, t);
  }
  // Fade by each source's own clock, so a buoy that stops reporting doesn't
  // freeze its swells as "active" (nor fade them just because data lags).
  for (const src of new Set(tracks.map(k => k.sourceId))) ageOut(tracks, Math.max(lastT[src] ?? 0, nowMs - FADE_AFTER), src);

  const kept = tracks.filter(k => k.status !== 'candidate' || (lastT[k.sourceId] ?? nowMs) - k.lastSeen <= CANDIDATE_TTL);
  kept.sort((a, b) => b.firstSeen - a.firstSeen);
  while (kept.length > MAX_TRACKS) {
    const i = kept.map(k => k.status).lastIndexOf('faded');
    kept.splice(i >= 0 ? i : kept.length - 1, 1);
  }
  return { tracks: kept, lastT };
}

function absorb(k: Track, o: SwellObs) {
  // Smooth direction toward the new reading, weighted by its height.
  const w = Math.min(0.5, o.hsFt / (o.hsFt + k.hsFt));
  k.dir = circMean([k.dir, o.dir], [1 - w, w]);
  k.tp = o.tp;
  k.tpMax = Math.max(k.tpMax, o.tp);
  k.hsFt = o.hsFt;
  if (o.hsFt > k.peakFt) { k.peakFt = o.hsFt; k.peakAt = o.t; }
  k.lastSeen = Math.max(k.lastSeen, o.t);
  k.obsCount++;
  if (k.status === 'candidate' && k.obsCount >= CONFIRM_COUNT) k.status = 'active';
}

function ageOut(tracks: Track[], t: number, sourceId: string) {
  for (const k of tracks) if (k.sourceId === sourceId && k.status === 'active' && t - k.lastSeen > FADE_AFTER) k.status = 'faded';
}

/** A swell as the app shows it: one or more buoy tracks that agree. */
export interface Swell {
  id: string;                       // id of its earliest track (stable)
  status: 'active' | 'faded';
  firstSeen: number;
  lastSeen: number;
  originId: string;                 // source that saw it first
  arrivals: Record<string, number>; // first time seen at each source
  dir: number;                      // height-weighted direction (from)
  tpMax: number;                    // leading-edge period
  tp: number;                       // latest period
  hsFt: number;                     // biggest current height across sources
  peakFt: number;
  peakAt: number;
  peakSourceId: string;
  trackIds: string[];
}

function overlapsOrNear(a: { firstSeen: number; lastSeen: number }, b: { firstSeen: number; lastSeen: number }) {
  return b.firstSeen - a.lastSeen <= GROUP_GAP && a.firstSeen - b.lastSeen <= GROUP_GAP;
}

/** Groups confirmed tracks from all sources into swells, newest first. */
export function groupSwells(tracks: Track[]): Swell[] {
  type G = { members: Track[]; dir: number; tpMax: number; w: number; firstSeen: number; lastSeen: number };
  const groups: G[] = [];
  const confirmed = tracks.filter(k => k.status !== 'candidate').sort((a, b) => a.firstSeen - b.firstSeen);
  for (const k of confirmed) {
    let best: G | null = null, bestC = Infinity;
    for (const g of groups) {
      if (!overlapsOrNear(g, k)) continue;
      const dd = angDiff(g.dir, k.dir), dt = Math.abs(g.tpMax - k.tpMax);
      if (dd > GROUP_DIR || dt > GROUP_TP) continue;
      // Never merge two tracks of the same source that ran at the same time.
      if (g.members.some(m => m.sourceId === k.sourceId && m.firstSeen <= k.lastSeen && k.firstSeen <= m.lastSeen)) continue;
      const c = dd / GROUP_DIR + dt / GROUP_TP;
      if (c < bestC) { bestC = c; best = g; }
    }
    const w = k.peakFt * k.peakFt;
    if (best) {
      best.dir = circMean([best.dir, k.dir], [best.w, w]);
      best.tpMax = (best.tpMax * best.w + k.tpMax * w) / (best.w + w);
      best.w += w;
      best.members.push(k);
      best.firstSeen = Math.min(best.firstSeen, k.firstSeen);
      best.lastSeen = Math.max(best.lastSeen, k.lastSeen);
    } else {
      groups.push({ members: [k], dir: k.dir, tpMax: k.tpMax, w, firstSeen: k.firstSeen, lastSeen: k.lastSeen });
    }
  }

  return groups.map(g => {
    const first = g.members.reduce((a, b) => (b.firstSeen < a.firstSeen ? b : a));
    const peak = g.members.reduce((a, b) => (b.peakFt > a.peakFt ? b : a));
    const live = g.members.filter(m => m.status === 'active');
    const latest = g.members.reduce((a, b) => (b.lastSeen > a.lastSeen ? b : a));
    const arrivals: Record<string, number> = {};
    for (const m of g.members) arrivals[m.sourceId] = Math.min(arrivals[m.sourceId] ?? Infinity, m.firstSeen);
    return {
      id: first.id,
      status: live.length ? 'active' as const : 'faded' as const,
      firstSeen: g.firstSeen,
      lastSeen: g.lastSeen,
      originId: first.sourceId,
      arrivals,
      dir: g.dir,
      tpMax: Math.max(...g.members.map(m => m.tpMax)),
      tp: latest.tp,
      hsFt: live.length ? Math.max(...live.map(m => m.hsFt)) : latest.hsFt,
      peakFt: peak.peakFt,
      peakAt: peak.peakAt,
      peakSourceId: peak.sourceId,
      trackIds: g.members.map(m => m.id),
    };
  }).sort((a, b) => b.firstSeen - a.firstSeen);
}

// ── Travel ───────────────────────────────────────────────────────────────────
const G = 9.81;
const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON_EQ = 111.32;

/** Deep-water group speed, km/h. */
export const groupSpeedKmh = (periodS: number) => ((G * periodS) / (4 * Math.PI)) * 3.6;

export function step(from: LatLon, bearingDeg: number, km: number): LatLon {
  const north = km * Math.cos(rad(bearingDeg));
  const east = km * Math.sin(rad(bearingDeg));
  const lat = from.lat + north / KM_PER_DEG_LAT;
  const midLat = (from.lat + lat) / 2;
  return { lat, lon: from.lon + east / (KM_PER_DEG_LON_EQ * Math.cos(rad(midLat))) };
}

/** Distance (km) from `from` to `to`, measured along `bearingDeg`. Negative = behind. */
export function alongTrackKm(from: LatLon, to: LatLon, bearingDeg: number): number {
  const midLat = (from.lat + to.lat) / 2;
  const north = (to.lat - from.lat) * KM_PER_DEG_LAT;
  const east = (to.lon - from.lon) * KM_PER_DEG_LON_EQ * Math.cos(rad(midLat));
  return north * Math.cos(rad(bearingDeg)) + east * Math.sin(rad(bearingDeg));
}

const LINE_HALF_LENGTH_KM = 1500;

/** Where a swell's leading edge is now, as a line across its heading. */
export function swellFrontLine(origin: LatLon, onsetMs: number, periodS: number, fromDeg: number, nowMs: number) {
  const headingDeg = (fromDeg + 180) % 360;
  const travelKm = (groupSpeedKmh(periodS) * (nowMs - onsetMs)) / 3600e3;
  const center = step(origin, headingDeg, travelKm);
  return {
    center,
    travelKm,
    ends: [step(center, headingDeg - 90, LINE_HALF_LENGTH_KM), step(center, headingDeg + 90, LINE_HALF_LENGTH_KM)] as [LatLon, LatLon],
  };
}

/** When a swell's leading edge reaches `target`, from where/when it was first seen. */
export function arrivalAt(origin: LatLon, onsetMs: number, periodS: number, fromDeg: number, target: LatLon): number | null {
  const km = alongTrackKm(origin, target, (fromDeg + 180) % 360);
  if (km <= 0) return null; // target is up-swell of the buoy
  return onsetMs + (km / groupSpeedKmh(periodS)) * 3600e3;
}

/**
 * When one buoy reading's swell reaches `target`. Uses the swell's own direction
 * when the buoy reported one; otherwise assumes it is heading straight for the target.
 */
export function readingArrival(origin: LatLon, readingMs: number, periodS: number, fromDeg: number | null, target: LatLon): number | null {
  if (!(periodS > 0)) return null;
  if (fromDeg != null) return arrivalAt(origin, readingMs, periodS, fromDeg, target);
  const north = (target.lat - origin.lat) * KM_PER_DEG_LAT;
  const east = (target.lon - origin.lon) * KM_PER_DEG_LON_EQ * Math.cos(rad((origin.lat + target.lat) / 2));
  return readingMs + (Math.hypot(north, east) / groupSpeedKmh(periodS)) * 3600e3;
}

// ── Labels ───────────────────────────────────────────────────────────────────
const CARDINALS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const cardinal = (deg: number) => CARDINALS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
export const swellName = (s: { dir: number; tpMax: number }) => `${cardinal(s.dir)} ${Math.round(s.tpMax)}s`;
export const isGroundswell = (s: { tpMax: number }) => s.tpMax >= GROUNDSWELL_S;
