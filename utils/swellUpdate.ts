// Builds the spoken/written swell update from live NDBC buoy rows.
// Pure logic: no React Native imports, so it can be tested with plain Node.
//
// Timing and size offsets come from Jon's swell database (~/SwellData/swells.db),
// auto-detected north swells Jan 2024 – Dec 2026:
//   NW buoy (51001) peak → Waimea (51201) peak, by sector:
//     N 4.0 h (n=6), NNW 7.9 h (n=12), NW 9.1 h (n=38), WNW 11.5 h (n=4)
//     Waimea peak height ≈ 0.75–0.80 × NW buoy peak
//   Hanalei (51208) vs Waimea, same swells (n=20): peaks ~2 h earlier, ~1.15× height
//   Pauwela (51205) vs Waimea, same swells (n=19): peaks ~4.4 h later, ~1.0× height
//   Hilo (51206) vs Waimea: lead from 51001 ~18 h vs 9 h → ~9 h later, ~0.85× height
//   Molokai has no north-shore buoy: timing interpolated between Waimea and Pauwela (~3 h later)
//   Lanai has no north-shore buoy either: estimated ~3.5 h after Waimea (distance along a NW swell)

import type { BuoyReading } from '../hooks/useBuoyData';
import type { Island, IslandId } from '../constants/islands';

export const NW_BUOY = '51001';
export const NW_BUOY_BACKUP = '51101';
export const WAIMEA = '51201';

const M_TO_FT = 3.28084;
const HOUR = 3600_000;
const STALE_MS = 3 * HOUR;

/** Island buoy relative to Waimea: hours later (negative = earlier) and height ratio. */
const FROM_WAIMEA: Record<IslandId, { lagH: number; ratio: number | null }> = {
  kauai:     { lagH: -2,  ratio: 1.15 },
  oahu:      { lagH: 0,   ratio: 1 },
  molokai:   { lagH: 3,   ratio: null },
  lanai:     { lagH: 3.5, ratio: null }, // estimate: no north-shore buoy; between Molokai and Pauwela along a NW swell, partly shadowed by Molokai
  maui:      { lagH: 4.4, ratio: 1.02 },
  bigisland: { lagH: 9,   ratio: 0.85 },
};

const NW_TO_WAIMEA_H: Record<string, number> = { N: 4, NNW: 8, NW: 9, WNW: 11.5 };

// Swell groups travel at about 0.78 × period m/s in deep water, so travel time between
// buoys scales with 1/period. The lags above are averages for swells peaking around
// 15 s (Jon's database: NW-sector Waimea lead 10.8 h at 13 s, 8.3 h at 15 s, 7.0 h at 18 s).
// Scale them by the source buoy's current period, so a swell fading to 12 s late in its
// life is timed as the slower swell it has become.
const REF_PERIOD_S = 15;
function periodScale(periodS: number | null | undefined): number {
  if (periodS == null || !(periodS > 0)) return 1;
  return Math.max(0.6, Math.min(1.8, REF_PERIOD_S / periodS));
}
function latestPeriod(pts: Point[]): number | null {
  for (let i = pts.length - 1; i >= 0 && i >= pts.length - 4; i--) if (pts[i].period != null) return pts[i].period;
  return null;
}

// ── Readings helpers ─────────────────────────────────────────────────────────

interface Point { t: number; ft: number; period: number | null; dir: number | null }

function toPoints(rows: BuoyReading[] | undefined): Point[] {
  if (!rows) return [];
  return rows
    .map(r => {
      const m = r.SwH ?? r.WVHT;
      return m == null ? null : {
        t: r.timestamp.getTime(),
        ft: m * M_TO_FT,
        period: r.SwP ?? r.DPD,
        dir: r.MWD ?? r.SwD,
      };
    })
    .filter((p): p is Point => p !== null)
    .sort((a, b) => a.t - b.t); // oldest first
}

function isFresh(pts: Point[], now: number): boolean {
  return pts.length > 0 && now - pts[pts.length - 1].t <= STALE_MS;
}

function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Reading at (or just before) time t, averaged over ±45 min to smooth noise. */
function readingAt(pts: Point[], t: number): Point | null {
  const near = pts.filter(p => Math.abs(p.t - t) <= 0.75 * HOUR);
  if (!near.length) return null;
  const ft = mean(near.map(p => p.ft))!;
  const periods = near.map(p => p.period).filter((x): x is number => x != null);
  const dirs = near.map(p => p.dir).filter((x): x is number => x != null);
  return { t, ft, period: periods.length ? mean(periods) : null, dir: dirs.length ? dirs[dirs.length - 1] : null };
}

export type Trend = 'building' | 'holding' | 'dropping';

function trendOf(pts: Point[], now: number): Trend | null {
  const last = pts.length ? pts[pts.length - 1].t : now;
  const recent = mean(pts.filter(p => p.t > last - 3 * HOUR).map(p => p.ft));
  const prior = mean(pts.filter(p => p.t <= last - 3 * HOUR && p.t > last - 6 * HOUR).map(p => p.ft));
  if (recent == null || prior == null || prior <= 0) return null;
  const change = (recent - prior) / prior;
  if (change > 0.07) return 'building';
  if (change < -0.07) return 'dropping';
  return 'holding';
}

/** Hourly-smoothed peak in the last 30 h, only if the buoy is clearly past it. */
function pastPeak(pts: Point[]): { t: number; ft: number } | null {
  if (pts.length < 6) return null;
  const last = pts[pts.length - 1].t;
  const smooth: { t: number; ft: number }[] = [];
  for (let t = last - 30 * HOUR; t <= last; t += HOUR) {
    const w = pts.filter(p => Math.abs(p.t - t) <= 1.5 * HOUR).map(p => p.ft);
    if (w.length) smooth.push({ t, ft: mean(w)! });
  }
  if (smooth.length < 6) return null;
  let max = smooth[0];
  for (const s of smooth) if (s.ft > max.ft) max = s;
  const nowFt = smooth[smooth.length - 1].ft;
  const atStartEdge = max.t <= smooth[0].t + 2 * HOUR;
  if (atStartEdge) return null;
  if (last - max.t >= 2 * HOUR && nowFt <= max.ft * 0.9) return max;
  return null;
}

function sector16(deg: number | null): string {
  if (deg == null) return 'NW';
  const names = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  return names[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

const SECTOR_WORDS: Record<string, string> = {
  N: 'north', NNE: 'north-northeast', NE: 'northeast', ENE: 'east-northeast', E: 'east',
  ESE: 'east-southeast', SE: 'southeast', SSE: 'south-southeast', S: 'south',
  SSW: 'south-southwest', SW: 'southwest', WSW: 'west-southwest', W: 'west',
  WNW: 'west-northwest', NW: 'northwest', NNW: 'north-northwest',
};

// ── Time words (Hawaii time, UTC−10, no DST) ─────────────────────────────────

function hst(t: number): Date { return new Date(t - 10 * HOUR); } // read with getUTC*

function clock(t: number): string {
  const d = hst(t + 30 * 60_000); // round to nearest hour
  const h = d.getUTCHours();
  if (h === 0) return 'midnight';
  if (h === 12) return 'noon';
  return `${h % 12} ${h < 12 ? 'AM' : 'PM'}`;
}

function clockExact(t: number): string {
  const d = hst(t);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function when(t: number, now: number): string {
  const day = (x: number) => Math.floor((x - 10 * HOUR) / (24 * HOUR));
  const diff = day(t + 30 * 60_000) - day(now);
  const h = hst(t + 30 * 60_000).getUTCHours();
  const c = clock(t);
  if (c === 'midnight') return diff <= 0 ? 'around midnight tonight' : diff === 1 ? 'around midnight tomorrow night' : 'around midnight';
  if (diff === 0) return h >= 18 ? `around ${c} tonight` : h < 12 ? `around ${c} this morning` : `around ${c} this afternoon`;
  if (diff === 1) return h >= 18 ? `around ${c} tomorrow night` : h < 12 ? `around ${c} tomorrow morning` : `around ${c} tomorrow afternoon`;
  if (diff === -1) return `around ${c} yesterday`;
  const wd = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][hst(t).getUTCDay()];
  return `around ${c} ${wd}`;
}

// ── Building the update ──────────────────────────────────────────────────────

const ft1 = (x: number) => `${x.toFixed(1)} feet`;
const sec = (x: number | null) => (x == null ? '' : ` at ${Math.round(x)} seconds`);
const from = (d: number | null) => (d == null ? '' : ` from the ${SECTOR_WORDS[sector16(d)]}`);

function readingLine(name: string, p: Point, trend: Trend | null): string {
  const tr = trend ? `, and ${trend}` : '';
  return `${name} buoy is ${ft1(p.ft)}${sec(p.period)}${from(p.dir)}${tr}.`;
}

type PeakGuess =
  | { kind: 'past'; t: number }            // already peaked at that time
  | { kind: 'at'; t: number }              // expected peak time
  | { kind: 'notBefore'; t: number }       // still building upstream; no earlier than
  | { kind: 'building' }                   // building, no timing yet
  | { kind: 'none' };

function peakPhrase(where: string, g: PeakGuess, now: number): string | null {
  switch (g.kind) {
    case 'past': return `${where} peaked ${when(g.t, now)} and is coming down.`;
    case 'at':
      if (g.t < now - HOUR) return `${where} should have peaked ${when(g.t, now)} and be starting to drop.`;
      if (g.t <= now + HOUR) return `${where} should be peaking right about now.`;
      return `${where} should peak ${when(g.t, now)}.`;
    case 'notBefore': return `${where} won't peak before ${when(g.t, now).replace('around ', 'about ')}.`;
    case 'building': return `${where} is still building, so the peak is still ahead.`;
    default: return null;
  }
}

function shift(g: PeakGuess, hours: number): PeakGuess {
  if (g.kind === 'past' || g.kind === 'at') return { kind: 'at', t: g.t + hours * HOUR };
  if (g.kind === 'notBefore') return { kind: 'notBefore', t: g.t + hours * HOUR };
  return g;
}

export interface SwellUpdate {
  island: IslandId;
  generatedAt: Date;
  title: string;
  text: string;        // the full update, also what gets read aloud
  estimated: boolean;  // true when an offline buoy was estimated from Waimea
}

export function buildSwellUpdate(
  island: Island,
  rowsByStation: Record<string, BuoyReading[] | undefined>,
  nowDate: Date = new Date(),
): SwellUpdate {
  const now = nowDate.getTime();
  let nwId = NW_BUOY;
  let nw = toPoints(rowsByStation[NW_BUOY]);
  if (!isFresh(nw, now)) { nwId = NW_BUOY_BACKUP; nw = toPoints(rowsByStation[NW_BUOY_BACKUP]); }
  const wm = toPoints(rowsByStation[WAIMEA]);
  const nwOk = isFresh(nw, now);
  const wmOk = isFresh(wm, now);

  const lines: string[] = [];
  const title = `${island.name} swell update, ${clockExact(now)}`;
  lines.push(`${title}.`);

  // Current readings
  const nwNow = nwOk ? readingAt(nw, nw[nw.length - 1].t) : null;
  const wmNow = wmOk ? readingAt(wm, wm[wm.length - 1].t) : null;
  if (nwNow) lines.push(readingLine('The northwest', nwNow, trendOf(nw, now)));
  else lines.push('The northwest buoy is offline right now.');
  if (wmNow) lines.push(readingLine('The Waimea', wmNow, trendOf(wm, now)));
  else lines.push('The Waimea buoy is offline right now.');

  // Island's own buoy (Oahu's is Waimea, already covered)
  let estimated = false;
  const rel = FROM_WAIMEA[island.id];
  if (island.buoyId && island.buoyId !== WAIMEA) {
    const own = toPoints(rowsByStation[island.buoyId]);
    if (isFresh(own, now)) {
      lines.push(readingLine(`The ${island.buoyName}`, readingAt(own, own[own.length - 1].t)!, trendOf(own, now)));
    } else if (island.id === 'kauai' && (wmOk || nwOk)) {
      // Hanalei sits between the two: it sees the NW buoy's swell ~7 h later at
      // ~0.85×, and runs ~2 h ahead of Waimea at ~1.15×. Blend whatever is up.
      const fromNw = nwOk ? readingAt(nw, now - 7 * HOUR) : null;
      const fromWm = wmNow;
      const ests = [fromNw && fromNw.ft * 0.85, fromWm && fromWm.ft * 1.15].filter((x): x is number => x != null);
      const period = fromNw?.period ?? fromWm?.period ?? null;
      const basis = fromNw && fromWm ? 'the northwest and Waimea buoys' : fromNw ? 'the northwest buoy' : 'the Waimea buoy';
      estimated = true;
      lines.push(
        `The Hanalei buoy is offline, but based on ${basis}, ` +
        `we estimate it's reading about ${ft1(mean(ests)!)}${sec(period)} right now.`,
      );
    } else if (wmOk && rel.ratio != null) {
      // Work backwards from Waimea: the island sees what Waimea saw lagH hours ago.
      const lagMs = Math.max(0, rel.lagH) * periodScale(latestPeriod(wm)) * HOUR;
      const src = readingAt(wm, now - lagMs) ?? wmNow!;
      estimated = true;
      lines.push(
        `The ${island.buoyName} buoy is offline, but based on the Waimea buoy, ` +
        `we estimate it's reading about ${ft1(src.ft * rel.ratio)}${sec(src.period)} right now.`,
      );
    } else {
      lines.push(`The ${island.buoyName} buoy is offline right now.`);
    }
  } else if (!island.buoyId) {
    lines.push(`There's no buoy off ${island.name}'s north shore, so its timing is estimated from Waimea.`);
  }

  // Quiet check
  const biggest = Math.max(nwNow?.ft ?? 0, wmNow?.ft ?? 0);
  if (nwNow || wmNow) {
    if (biggest < 4) {
      lines.push("There's no real north swell in the water right now.");
      return { island: island.id, generatedAt: nowDate, title, text: lines.join(' '), estimated };
    }
  }

  // Peak timing at Waimea
  const nwDir = nwNow?.dir ?? wmNow?.dir ?? null;
  const leadH = (NW_TO_WAIMEA_H[sector16(nwDir)] ?? 9) * periodScale(latestPeriod(nw));
  let waimea: PeakGuess = { kind: 'none' };
  const wmPeak = wmOk ? pastPeak(wm) : null;
  const nwPeak = nwOk ? pastPeak(nw) : null;
  const nwTrend = nwOk ? trendOf(nw, now) : null;
  const wmTrend = wmOk ? trendOf(wm, now) : null;
  if (wmPeak) waimea = { kind: 'past', t: wmPeak.t };
  else if (nwPeak) waimea = { kind: 'at', t: nwPeak.t + leadH * HOUR };
  else if (nwTrend === 'building') waimea = { kind: 'notBefore', t: now + leadH * HOUR };
  else if (wmTrend === 'building') waimea = { kind: 'building' };

  if (nwPeak && !wmPeak) {
    lines.push(`The northwest buoy peaked ${when(nwPeak.t, now)}, and swells from the ${SECTOR_WORDS[sector16(nwDir)]} usually take about ${Math.round(leadH)} hours to reach Waimea.`);
  } else if (waimea.kind === 'notBefore') {
    lines.push(`The northwest buoy is still climbing, and it runs about ${Math.round(leadH)} hours ahead of Waimea.`);
  }

  const out: string[] = [];
  const wmPhrase = peakPhrase('Waimea', waimea, now);
  if (wmPhrase) out.push(wmPhrase);

  if (island.id !== 'oahu') {
    let isl: PeakGuess;
    const own = island.buoyId ? toPoints(rowsByStation[island.buoyId]) : [];
    const ownPeak = isFresh(own, now) ? pastPeak(own) : null;
    if (ownPeak) isl = { kind: 'past', t: ownPeak.t };
    else isl = shift(waimea, rel.lagH * periodScale(latestPeriod(wm)));
    const where = island.id === 'kauai' ? 'Hanalei' : island.id === 'bigisland' ? 'The Hilo side of the Big Island' : `${island.name}'s north shore`;
    const p = peakPhrase(where, isl, now);
    if (p) out.push(p);
  }

  if (out.length) lines.push(...out);
  else lines.push("The swell is steady, with no clear peak showing on the buoys yet.");

  return { island: island.id, generatedAt: nowDate, title, text: lines.join(' '), estimated };
}

/** Stations the update needs for a given island. */
export function stationsFor(island: Island): string[] {
  const ids = [NW_BUOY, NW_BUOY_BACKUP, WAIMEA];
  if (island.buoyId && !ids.includes(island.buoyId)) ids.push(island.buoyId);
  return ids;
}

// ── Arrival-time helpers for the map (added for the map's island arrival line) ──

/** Measured hours from Waimea's peak to the island's (negative = island sees it first). */
export function islandLagFromWaimeaH(id: IslandId, periodS?: number | null): number {
  return FROM_WAIMEA[id].lagH * periodScale(periodS);
}

/** Measured hours from the NW buoy (51001) to Waimea, by swell direction sector. */
export function nwToWaimeaH(dirDeg: number | null, periodS?: number | null): number {
  return (NW_TO_WAIMEA_H[sector16(dirDeg)] ?? 9) * periodScale(periodS);
}

/** Respell words the iPhone voice says wrong ("buoy" → BOO-ee, "BUDAT" → boo-dat). Spoken text only. */
export function forSpeech(text: string): string {
  return text
    .replace(/\bbuoys\b/gi, 'boo-ees')
    .replace(/\bbuoy\b/gi, 'boo-ee')
    .replace(/\bBUDAT\b/gi, 'boo-dat');
}

// ── Projected readings for offline island buoys (map setting) ────────────────

/** NW buoy → Waimea height ratio (database: Waimea peak ≈ 0.75–0.80 × NW buoy peak). */
const NW_TO_WAIMEA_RATIO = 0.78;

/**
 * Estimated current reading for an island buoy (Hanalei, Pauwela, Hilo) from Waimea,
 * or from the NW buoy for Kauai (which sees swell before Waimea), using the measured
 * lags and height ratios above. Returns null when the source buoy has no fresh data
 * or the island has no ratio. Marked projected: true.
 */
export function projectIslandBuoy(
  buoyId: string,
  rows: Record<string, BuoyReading[] | undefined>,
  islands: Island[],
  now: number = Date.now(),
): BuoyReading | null {
  const island = islands.find(i => i.buoyId === buoyId);
  if (!island || buoyId === WAIMEA) return null;
  const rel = FROM_WAIMEA[island.id];
  if (rel.ratio == null) return null;

  let src: Point | null = null;
  let ratio = rel.ratio;
  if (rel.lagH > 0) {
    const wm = toPoints(rows[WAIMEA]);
    if (!isFresh(wm, now)) return null;
    src = readingAt(wm, now - rel.lagH * periodScale(latestPeriod(wm)) * HOUR) ?? null;
  } else {
    const nw = toPoints(rows[NW_BUOY]);
    if (!isFresh(nw, now)) return null;
    const dir = nw[nw.length - 1].dir;
    const sc = periodScale(latestPeriod(nw));
    const leadH = nwToWaimeaH(dir) * sc + rel.lagH * sc; // hours from NW buoy to this island
    if (leadH <= 0) return null;
    src = readingAt(nw, now - leadH * HOUR) ?? null;
    ratio = NW_TO_WAIMEA_RATIO * rel.ratio;
  }
  if (!src) return null;
  const m = (src.ft * ratio) / M_TO_FT;
  return {
    stationId: buoyId, timestamp: new Date(now),
    WVHT: m, SwH: m, SwP: src.period, SwD: src.dir, MWD: src.dir, DPD: src.period,
    WWH: null, WWD: null, WDIR: null, WSPD: null, GST: null, ATMP: null, WTMP: null, PRES: null,
    projected: true,
  };
}

/**
 * The projected history for an offline island buoy: its source buoy's readings
 * (Waimea, or the NW buoy for Kauai) shifted later by the measured lag and scaled
 * by the height ratio, up to now. Used for the projected reading's trend.
 */
export function projectIslandHistory(
  buoyId: string,
  rows: Record<string, BuoyReading[] | undefined>,
  islands: Island[],
  now: number = Date.now(),
): BuoyReading[] {
  const island = islands.find(i => i.buoyId === buoyId);
  if (!island || buoyId === WAIMEA) return [];
  const rel = FROM_WAIMEA[island.id];
  if (rel.ratio == null) return [];
  let srcRows: BuoyReading[] | undefined;
  let leadH: number;
  let ratio = rel.ratio;
  if (rel.lagH > 0) {
    srcRows = rows[WAIMEA];
    leadH = rel.lagH * periodScale(latestPeriod(toPoints(srcRows)));
  } else {
    srcRows = rows[NW_BUOY];
    const pts = toPoints(srcRows);
    if (!pts.length) return [];
    leadH = (nwToWaimeaH(pts[pts.length - 1].dir) + rel.lagH) * periodScale(latestPeriod(pts));
    ratio = NW_TO_WAIMEA_RATIO * rel.ratio;
  }
  if (!srcRows || leadH <= 0) return [];
  const out: BuoyReading[] = [];
  for (const r of srcRows) {
    const t = r.timestamp.getTime() + leadH * HOUR;
    if (t > now) continue;
    const scale = (v: number | null) => (v == null ? null : v * ratio);
    out.push({ ...r, stationId: buoyId, timestamp: new Date(t), WVHT: scale(r.WVHT), SwH: scale(r.SwH), projected: true });
  }
  return out;
}

// ── Peak time per buoy (map labels) ──────────────────────────────────────────

function shortClock(t: number, now: number): string {
  const day = (x: number) => Math.floor((x - 10 * HOUR) / (24 * HOUR));
  const diff = day(t + 30 * 60_000) - day(now);
  const c = clock(t).replace('midnight', '12 AM').replace('noon', '12 PM');
  return diff === 0 ? c : diff === 1 ? `TMRW ${c}` : diff === -1 ? `YDAY ${c}` : c;
}

/**
 * Short peak label for each buoy, using the same peak logic as the update:
 * a buoy's own clear past peak if it has one; otherwise Waimea's expected peak
 * (from the NW buoy's peak + sector lag) shifted by the island lag.
 * "PEAKED 5 AM" = seen in its own data; "PEAK ~4 PM" = projected.
 * Island buoys whose own data is missing use the projection (estimated).
 */
export function peakLabels(
  rowsByStation: Record<string, BuoyReading[] | undefined>,
  islands: Island[],
  now: number = Date.now(),
  /** Learned shift in hours per buoy (from utils/projectionLog), applied to projections. */
  shiftH: Record<string, number> = {},
): Record<string, { text: string; t: number | null; kind: string }> {
  const out: Record<string, { text: string; t: number | null; kind: string }> = {};
  const label = (g: PeakGuess): string | null => {
    switch (g.kind) {
      case 'past': return `PEAKED ${shortClock(g.t, now)}`;
      case 'at': return g.t < now - HOUR ? `PEAKED ~${shortClock(g.t, now)}` : `PEAK ~${shortClock(g.t, now)}`;
      case 'notBefore': return `PEAK >${shortClock(g.t, now)}`;
      default: return null;
    }
  };
  const nw = toPoints(rowsByStation[NW_BUOY]);
  const wm = toPoints(rowsByStation[WAIMEA]);
  const nwOk = isFresh(nw, now), wmOk = isFresh(wm, now);
  const nwPeak = nwOk ? pastPeak(nw) : null;
  const wmPeak = wmOk ? pastPeak(wm) : null;
  const nwTrend = nwOk ? trendOf(nw, now) : null;
  const leadH = (NW_TO_WAIMEA_H[sector16(nw[nw.length - 1]?.dir ?? wm[wm.length - 1]?.dir ?? null)] ?? 9) * periodScale(latestPeriod(nw));
  const wmScale = periodScale(latestPeriod(wm));

  let waimea: PeakGuess = { kind: 'none' };
  if (wmPeak) waimea = { kind: 'past', t: wmPeak.t };
  else if (nwPeak) waimea = { kind: 'at', t: nwPeak.t + leadH * HOUR };
  else if (nwTrend === 'building') waimea = { kind: 'notBefore', t: now + leadH * HOUR };

  const set = (id: string, g0: PeakGuess) => {
    const g = g0.kind === 'at' || g0.kind === 'notBefore' ? shift(g0, shiftH[id] ?? 0) : g0;
    const l = label(g);
    if (l) out[id] = { text: l, t: 't' in g ? g.t : null, kind: g0.kind };
  };
  if (nwPeak) set(NW_BUOY, { kind: 'past', t: nwPeak.t });
  set(WAIMEA, waimea);
  for (const isl of islands) {
    if (!isl.buoyId || isl.buoyId === WAIMEA) continue;
    const own = toPoints(rowsByStation[isl.buoyId]);
    const ownPeak = isFresh(own, now) ? pastPeak(own) : null;
    set(isl.buoyId, ownPeak ? { kind: 'past', t: ownPeak.t } : shift(waimea, FROM_WAIMEA[isl.id].lagH * wmScale));
  }
  // Any other buoy: only its own clear past peak.
  for (const [id, rows] of Object.entries(rowsByStation)) {
    if (id in out || id === NW_BUOY || id === WAIMEA || islands.some(i => i.buoyId === id)) continue;
    const pts = toPoints(rows);
    const p = isFresh(pts, now) ? pastPeak(pts) : null;
    if (p) set(id, { kind: 'past', t: p.t });
  }
  return out;
}

/** The NW buoy's clear past peak (hour-rounded) and swell sector: identifies the swell being projected. */
export function nwSwellKey(
  rowsByStation: Record<string, BuoyReading[] | undefined>,
  now: number = Date.now(),
): { key: number; sector: string } | null {
  const nw = toPoints(rowsByStation[NW_BUOY]);
  if (!isFresh(nw, now)) return null;
  const p = pastPeak(nw);
  if (!p) return null;
  return { key: Math.round(p.t / HOUR) * HOUR, sector: sector16(nw[nw.length - 1].dir) };
}

/** Short Hawaii clock for peak labels ("4 PM", "TMRW 2 AM"). */
export function peakClock(t: number, now: number = Date.now()): string {
  return shortClock(t, now);
}
