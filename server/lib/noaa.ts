import type { Reading } from './types.js';

const BASE = 'https://www.ndbc.noaa.gov/data/realtime2/';
const KEEP_ROWS = 12;
const SPEC_TOLERANCE_MS = 30 * 60 * 1000;

export interface StationCache {
  txtLastModified?: string;
  specLastModified?: string;
  txt?: string;
  spec?: string;
  rows: Reading[];
}

const MISSING: Record<string, number> = { WVHT: 99, SwH: 99, SwP: 99, DPD: 99 };

function num(field: string, raw: string | undefined): number | null {
  if (!raw) return null;
  const v = parseFloat(raw);
  if (Number.isNaN(v) || v === (MISSING[field] ?? 999)) return null;
  return v;
}

function table(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = text.trim().split('\n');
  if (lines.length < 3) return { headers: [], rows: [] };
  const headers = lines[0].replace('#', '').trim().split(/\s+/);
  const rows: Record<string, string>[] = [];
  for (let i = 2; i < Math.min(lines.length, 2 + KEEP_ROWS * 4); i++) {
    const f = lines[i].trim().split(/\s+/);
    if (f.length < 5) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => { obj[h] = f[idx]; });
    if (!obj.YY || !obj.MM || !obj.DD || !obj.hh || !obj.mm) continue;
    rows.push(obj);
  }
  return { headers, rows };
}

function stamp(o: Record<string, string>): number {
  let year = parseInt(o.YY, 10);
  if (year <= 1000) year += 2000;
  return Date.UTC(year, parseInt(o.MM, 10) - 1, parseInt(o.DD, 10), parseInt(o.hh, 10), parseInt(o.mm, 10));
}

export function buildRows(txt: string, spec: string | undefined): Reading[] {
  const specRows = spec ? table(spec).rows.map(o => ({
    ts: stamp(o), SwH: num('SwH', o.SwH), SwP: num('SwP', o.SwP),
  })) : [];
  const out: Reading[] = [];
  for (const o of table(txt).rows) {
    const ts = stamp(o);
    let best: (typeof specRows)[number] | null = null;
    let bestDiff = SPEC_TOLERANCE_MS + 1;
    for (const s of specRows) {
      const d = Math.abs(s.ts - ts);
      if (d < bestDiff) { best = s; bestDiff = d; }
    }
    const row: Reading = {
      t: new Date(ts).toISOString(),
      WVHT: num('WVHT', o.WVHT),
      DPD: num('DPD', o.DPD),
      SwH: best ? best.SwH : null,
      SwP: best ? best.SwP : null,
    };
    // Mirror the app: rows without any wave data are not alert candidates.
    if (row.SwH !== null || row.WVHT !== null || row.SwP !== null || row.DPD !== null) out.push(row);
    if (out.length >= KEEP_ROWS) break;
  }
  return out;
}

async function conditional(url: string, lastModified?: string) {
  const res = await fetch(url, {
    headers: lastModified ? { 'If-Modified-Since': lastModified } : {},
    cache: 'no-store',
  });
  if (res.status === 304) return { changed: false as const };
  if (!res.ok) return { changed: false as const, failed: true };
  return {
    changed: true as const,
    text: await res.text(),
    lastModified: res.headers.get('last-modified') ?? undefined,
  };
}

// Polls one station with conditional requests. A 304 costs almost nothing, so
// this can run every minute; when NDBC publishes a new file it is picked up on
// the next tick.
export async function refreshStation(stationId: string, cache: StationCache | null) {
  const prev: StationCache = cache ?? { rows: [] };
  const [txt, spec] = await Promise.all([
    conditional(`${BASE}${stationId}.txt`, prev.txtLastModified),
    conditional(`${BASE}${stationId}.spec`, prev.specLastModified).catch(() => ({ changed: false as const, failed: true })),
  ]);
  if (!txt.changed && !spec.changed) return { cache: prev, changed: false };
  const next: StationCache = {
    ...prev,
    txt: txt.changed ? txt.text : prev.txt,
    txtLastModified: txt.changed ? txt.lastModified : prev.txtLastModified,
    spec: spec.changed ? spec.text : prev.spec,
    specLastModified: spec.changed ? spec.lastModified : prev.specLastModified,
  };
  if (next.txt) next.rows = buildRows(next.txt, next.spec);
  // Keep only what's needed to recompute; raw files are re-fetched on change.
  return { cache: next, changed: true };
}
