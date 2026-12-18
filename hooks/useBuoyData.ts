import { useState, useEffect, useCallback } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

// All fields recovered from Hermes bytecode disassembly of original app
export interface BuoyReading {
  stationId: string;
  timestamp: Date;
  // Wave fields
  WVHT: number | null;  // Significant wave height (m)
  SwH:  number | null;  // Swell height (m) — from .spec
  SwP:  number | null;  // Swell period (s) — from .spec
  SwD:  number | null;  // Swell direction (deg) — from .spec
  WWH:  number | null;  // Wind wave height (m)
  WWD:  number | null;  // Wind wave direction (deg)
  MWD:  number | null;  // Mean wave direction (deg)
  DPD:  number | null;  // Dominant period (s)
  // Wind fields
  WDIR: number | null;  // Wind direction (deg)
  WSPD: number | null;  // Wind speed (m/s)
  GST:  number | null;  // Wind gust (m/s)
  // Atmosphere/ocean
  ATMP: number | null;  // Air temp (°C)
  WTMP: number | null;  // Water temp (°C)
  PRES: number | null;  // Pressure (hPa)
  projected?: boolean;  // true = estimated from upstream buoys, not measured
}

// Serialized form for AsyncStorage (Date stored as ISO string)
interface BuoyReadingCached extends Omit<BuoyReading, 'timestamp'> {
  timestamp: string;
}

function deserializeRows(raw: BuoyReadingCached[]): BuoyReading[] {
  return raw.map(r => ({ ...r, timestamp: new Date(r.timestamp) }));
}

// NDBC missing markers are per-field: realtime2 files use "MM" (→ NaN), but
// numeric sentinels differ by column — a 99° direction or 999 hPa pressure
// are real values, so only null out the sentinel that matches the field.
const MISSING_MARKERS: Record<string, number> = {
  WVHT: 99, SwH: 99, SwP: 99, WWH: 99, DPD: 99, APD: 99,
  WSPD: 99, GST: 99,
  WDIR: 999, MWD: 999, WWD: 999, SwD: 999,
  ATMP: 999, WTMP: 999,
  PRES: 9999,
};

function parseMissing(val: number, field: string): number | null {
  if (isNaN(val)) return null;
  if (val === (MISSING_MARKERS[field] ?? 999)) return null;
  return val;
}

// .spec files report SwD/WWD as compass letters ("NNW"), not degrees
const COMPASS_TO_DEG: Record<string, number> = {
  N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
  S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5,
};

function rowKey(YY: string, MM: string, DD: string, hh: string, mm: string): string {
  return `${YY}-${MM}-${DD}-${hh}-${mm}`;
}

// Parse standard met .txt file — returns rows newest-first (up to 150)
function parseNOAAStandardData(text: string, stationId: string): BuoyReading[] {
  const lines = text.trim().split('\n');
  if (lines.length < 3) return [];

  const headers = lines[0].replace('#', '').trim().split(/\s+/);
  const results: BuoyReading[] = [];
  const limit = Math.min(lines.length, 150);

  for (let i = 2; i < limit; i++) {
    const fields = lines[i].trim().split(/\s+/);
    if (fields.length < 5) continue;

    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => { obj[h] = fields[idx]; });

    if (!obj['YY'] || !obj['MM'] || !obj['DD'] || !obj['hh'] || !obj['mm']) continue;

    let year = parseInt(obj['YY'], 10);
    if (year <= 1000) year += 2000;

    const timestamp = new Date(Date.UTC(
      year,
      parseInt(obj['MM'], 10) - 1,
      parseInt(obj['DD'], 10),
      parseInt(obj['hh'], 10),
      parseInt(obj['mm'], 10),
    ));

    const get = (key: string): number | null => {
      const v = obj[key];
      if (!v) return null;
      return parseMissing(parseFloat(v), key);
    };

    results.push({
      stationId,
      timestamp,
      WVHT: get('WVHT'),
      SwH:  null,  // filled from .spec below
      SwP:  null,
      SwD:  null,
      WWH:  null,
      WWD:  get('WWD'),
      MWD:  get('MWD'),
      DPD:  get('DPD'),
      WDIR: get('WDIR'),
      WSPD: get('WSPD'),
      GST:  get('GST'),
      ATMP: get('ATMP'),
      WTMP: get('WTMP'),
      PRES: get('PRES'),
    });
  }

  return results;
}

interface SpecRow {
  ts: Date;
  SwH: number | null;
  SwP: number | null;
  SwD: number | null;
  WWH: number | null;
  MWD: number | null;
}

// Parse spectral summary .spec file — returns time-sorted rows (newest first)
function parseNOAASpecData(text: string): SpecRow[] {
  const lines = text.trim().split('\n');
  if (lines.length < 3) return [];

  const headers = lines[0].replace('#', '').trim().split(/\s+/);
  const rows: SpecRow[] = [];
  const limit = Math.min(lines.length, 150);

  for (let i = 2; i < limit; i++) {
    const fields = lines[i].trim().split(/\s+/);
    if (fields.length < 5) continue;

    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => { obj[h] = fields[idx]; });

    if (!obj['YY'] || !obj['MM'] || !obj['DD'] || !obj['hh'] || !obj['mm']) continue;

    const ts = new Date(
      `${obj['YY']}-${obj['MM'].padStart(2,'0')}-${obj['DD'].padStart(2,'0')}` +
      `T${obj['hh'].padStart(2,'0')}:${obj['mm'].padStart(2,'0')}:00Z`
    );
    if (isNaN(ts.getTime())) continue;

    const get = (k: string): number | null => {
      const v = obj[k];
      if (!v) return null;
      const n = parseFloat(v);
      return parseMissing(n, k);
    };

    rows.push({ ts, SwH: get('SwH'), SwP: get('SwP'), SwD: COMPASS_TO_DEG[obj['SwD']] ?? null, WWH: get('WWH'), MWD: get('MWD') });
  }

  return rows;
}

// Find the closest spec row within a 30-minute window
const SPEC_TOLERANCE_MS = 30 * 60 * 1000;
function closestSpecRow(rows: SpecRow[], target: Date): SpecRow | null {
  let best: SpecRow | null = null;
  let bestDiff = SPEC_TOLERANCE_MS + 1;
  for (const row of rows) {
    const diff = Math.abs(row.ts.getTime() - target.getTime());
    if (diff < bestDiff) { best = row; bestDiff = diff; }
  }
  return bestDiff <= SPEC_TOLERANCE_MS ? best : null;
}

// .swdir gives the mean direction (degT, waves coming FROM) at every
// frequency bin: "YY MM DD hh mm dir (freq) dir (freq) ...". It is the only
// realtime source of swell direction in whole degrees.
export interface SwdirRow { ts: number; bins: [number, number][] } // [freqHz, dirDeg]

export function parseNOAASwdir(text: string): SwdirRow[] {
  const rows: SwdirRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const c = line.trim().split(/\s+/);
    if (c.length < 7) continue;
    const ts = Date.UTC(+c[0], +c[1] - 1, +c[2], +c[3], +c[4]);
    if (isNaN(ts)) continue;
    const bins: [number, number][] = [];
    for (let i = 5; i + 1 < c.length; i += 2) {
      const dir = parseFloat(c[i]);
      const freq = parseFloat(c[i + 1].replace(/[()]/g, ''));
      if (!isNaN(dir) && !isNaN(freq)) bins.push([freq, dir]);
    }
    rows.push({ ts, bins });
  }
  return rows;
}

// .swdir and .spec rows for one reading can be stamped up to ~30 min apart.
const SWDIR_TOLERANCE_MS = 35 * 60 * 1000;

// Direction at the swell's peak period, or null if the buoy didn't report it.
export function exactSwellDir(rows: SwdirRow[], ts: Date, periodS: number): number | null {
  let best: SwdirRow | null = null;
  let bestDiff = SWDIR_TOLERANCE_MS + 1;
  for (const r of rows) {
    const d = Math.abs(r.ts - ts.getTime());
    if (d < bestDiff) { best = r; bestDiff = d; }
  }
  if (!best || bestDiff > SWDIR_TOLERANCE_MS || best.bins.length === 0) return null;
  const f = 1 / periodS;
  const bin = best.bins.reduce((a, b) => (Math.abs(b[0] - f) < Math.abs(a[0] - f) ? b : a));
  return bin[1] >= 0 && bin[1] < 360 ? Math.round(bin[1]) : null;
}

// Dominant period and swell period count as the same waves when their
// frequencies are within about one .swdir bin (e.g. 13 s vs 13.3 s).
const DOMINANT_TOL_HZ = 0.006;

const NDBC_BASE = 'https://www.ndbc.noaa.gov/data/realtime2/';
const REFRESH_MS = 5 * 60 * 1000;
const cacheKey = (id: string) => `@budat/buoy_cache/v3/${id}`;

function hasWaveData(row: BuoyReading): boolean {
  return row.SwH !== null || row.WVHT !== null || row.SwP !== null || row.DPD !== null || row.MWD !== null;
}

function latestWaveReading(rows: BuoyReading[]): BuoyReading | null {
  return rows.find(hasWaveData) ?? rows[0] ?? null;
}

function displayWaveRows(rows: BuoyReading[]): BuoyReading[] {
  const waveRows = rows.filter(hasWaveData);
  return waveRows.length > 0 ? waveRows : rows;
}

export async function fetchBuoyRows(stationId: string): Promise<BuoyReading[]> {
  const [txtRes, specRes, swdirRes] = await Promise.all([
    fetch(`${NDBC_BASE}${stationId}.txt`, { cache: 'no-store' }),
    fetch(`${NDBC_BASE}${stationId}.spec`, { cache: 'no-store' }).catch(() => null),
    // The full file is ~1.4 MB (45 days); the newest ~150 readings fit in 128 KB
    fetch(`${NDBC_BASE}${stationId}.swdir`, {
      cache: 'no-store',
      headers: { Range: 'bytes=0-131071' },
    }).catch(() => null),
  ]);

  if (!txtRes.ok) throw new Error(`HTTP ${txtRes.status}`);
  const txtText = await txtRes.text();
  const rows = parseNOAAStandardData(txtText, stationId);
  if (rows.length === 0) throw new Error('Parse error');

  // Merge spec data if available — use closest-match within 30 min
  if (specRes?.ok) {
    const specText = await specRes.text();
    const specRows = parseNOAASpecData(specText);
    let swdirRows: SwdirRow[] = [];
    if (swdirRes?.ok) {
      try { swdirRows = parseNOAASwdir(await swdirRes.text()); } catch {}
    }
    for (const row of rows) {
      const spec = closestSpecRow(specRows, row.timestamp);
      if (spec) {
        row.SwH  = spec.SwH;
        row.SwP  = spec.SwP;
        // .spec only has a 16-point compass word for swell direction. NOAA's MWD
        // is the direction at the dominant period (1° steps, every reading), so
        // when the swell is the dominant wave it is the most precise value.
        // When wind waves dominate, MWD describes them instead, so take the
        // swell's direction from .swdir (hourly, 4° steps).
        const swellDominant = spec.SwP !== null && spec.MWD !== null && row.DPD !== null
          && Math.abs(1 / row.DPD - 1 / spec.SwP) <= DOMINANT_TOL_HZ;
        row.SwD = swellDominant
          ? spec.MWD
          : (spec.SwP !== null ? exactSwellDir(swdirRows, spec.ts, spec.SwP) : null) ?? spec.SwD;
        row.WWH  = spec.WWH;
        if (spec.MWD !== null) row.MWD = spec.MWD;
      }
    }
  }

  return rows;
}

async function loadCachedRows(stationId: string): Promise<BuoyReading[] | null> {
  try {
    const raw = await AsyncStorage.getItem(cacheKey(stationId));
    if (!raw) return null;
    const parsed: BuoyReadingCached[] = JSON.parse(raw);
    return deserializeRows(parsed);
  } catch {
    return null;
  }
}

async function saveCachedRows(stationId: string, rows: BuoyReading[]): Promise<void> {
  try {
    const serialized: BuoyReadingCached[] = rows.map(r => ({
      ...r,
      timestamp: r.timestamp.toISOString(),
    }));
    await AsyncStorage.setItem(cacheKey(stationId), JSON.stringify(serialized));
  } catch {}
}

export function useBuoyData(stationId: string) {
  const [data, setData]           = useState<BuoyReading | null>(null);
  const [history, setHistory]     = useState<BuoyReading[]>([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchBuoyRows(stationId);
      const displayRows = displayWaveRows(rows);
      setData(latestWaveReading(displayRows));
      setHistory(displayRows);
      setFromCache(false);
      await saveCachedRows(stationId, displayRows);
    } catch (e: any) {
      // Network failure — try to serve from cache
      const cached = await loadCachedRows(stationId);
      if (cached && cached.length > 0) {
        const displayRows = displayWaveRows(cached);
        setData(latestWaveReading(displayRows));
        setHistory(displayRows);
        setFromCache(true);
        setError(null);
      } else {
        setError(e.message ?? 'Fetch error');
        setFromCache(false);
      }
    } finally {
      setLoading(false);
    }
  }, [stationId]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    async function run() {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      try {
        const rows = await fetchBuoyRows(stationId);
        const displayRows = displayWaveRows(rows);
        if (!cancelled) {
          setData(latestWaveReading(displayRows));
          setHistory(displayRows);
          setFromCache(false);
          await saveCachedRows(stationId, displayRows);
        }
      } catch (e: any) {
        if (!cancelled) {
          // Network failure — try cache
          const cached = await loadCachedRows(stationId);
          if (cached && cached.length > 0) {
            const displayRows = displayWaveRows(cached);
            setData(latestWaveReading(displayRows));
            setHistory(displayRows);
            setFromCache(true);
            setError(null);
          } else {
            setError(e.message ?? 'Fetch error');
            setFromCache(false);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
      if (!cancelled) timer = setTimeout(run, REFRESH_MS);
    }

    run();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [stationId]);

  return { data, history, loading, error, fromCache, refetch: fetchData };
}
