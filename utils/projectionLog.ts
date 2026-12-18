// Keeps score on peak projections so BUDAT can show when one was wrong and learn from it.
//
// • When the map projects a buoy's peak (from the NW buoy's peak + measured lag),
//   the first projection for that swell is saved, before any correction.
// • When that buoy's own readings later show a clear peak, the actual time is saved.
// • The average miss over the last few swells (per buoy) shifts future projections.
// • If a buoy is still rising past its projected time, revisedPeak() re-estimates the
//   peak from how its own rise is flattening out.

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BuoyReading } from '../hooks/useBuoyData';

export const PROJECTION_LOG_KEY = '@budat/peak_projections/v1';
const HOUR = 3600_000;
const MAX_RECORDS = 60;
const MATCH_WINDOW_MS = 48 * HOUR;   // an actual peak must land within 2 days of the projection
const CORRECTION_SAMPLES = 5;
const MAX_CORRECTION_H = 6;

export interface ProjectionRecord {
  buoyId: string;
  swellKey: number;          // the NW buoy peak time this projection came from (ms, hour-rounded)
  sector?: string;           // swell direction sector at the NW buoy (e.g. 'NW', 'NNW')
  projectedT: number;        // uncorrected projected peak time (ms)
  actualT: number | null;    // when the buoy's own readings peaked (ms), once known
  createdAt: number;
}

export interface PeakInfo { kind: string; t: number | null }

export async function loadProjectionLog(): Promise<ProjectionRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(PROJECTION_LOG_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export async function saveProjectionLog(log: ProjectionRecord[]): Promise<void> {
  await AsyncStorage.setItem(PROJECTION_LOG_KEY, JSON.stringify(log.slice(-MAX_RECORDS))).catch(() => {});
}

/**
 * Add new projections and fill in actual peaks. `raw` must be the uncorrected peaks
 * (kind 'at' = projected, 'past' = seen in the buoy's own data).
 */
export function updateProjectionLog(
  log: ProjectionRecord[],
  raw: Record<string, PeakInfo>,
  swellKey: number | null,
  now: number = Date.now(),
  sector?: string,
): { log: ProjectionRecord[]; changed: boolean } {
  let changed = false;
  const next = log.map(r => ({ ...r }));
  for (const [buoyId, p] of Object.entries(raw)) {
    if (p.t == null) continue;
    if (p.kind === 'at' && swellKey != null && p.t > now) {
      if (!next.some(r => r.buoyId === buoyId && r.swellKey === swellKey)) {
        next.push({ buoyId, swellKey, sector, projectedT: p.t, actualT: null, createdAt: now });
        changed = true;
      }
    } else if (p.kind === 'past') {
      const open = next
        .filter(r => r.buoyId === buoyId && r.actualT == null && Math.abs(p.t! - r.projectedT) <= MATCH_WINDOW_MS)
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (open) { open.actualT = p.t; changed = true; }
    }
  }
  return { log: next.slice(-MAX_RECORDS), changed };
}

const MAX_SAMPLE_H = 8; // one odd swell counts as at most an 8 h miss

function avgMiss(recs: ProjectionRecord[]): number | null {
  const errs = recs.slice(-CORRECTION_SAMPLES)
    .map(r => Math.max(-MAX_SAMPLE_H, Math.min(MAX_SAMPLE_H, (r.actualT! - r.projectedT) / HOUR)));
  if (!errs.length) return null;
  const avg = errs.reduce((a, b) => a + b, 0) / errs.length;
  return Math.max(-MAX_CORRECTION_H, Math.min(MAX_CORRECTION_H, avg));
}

/**
 * Learned shift in hours (actual − projected) for a buoy: its average miss over the
 * last few swells from the same direction sector when there are at least 2 of those,
 * otherwise over its last few swells from any direction. Each miss is capped at 8 h
 * and the shift at 6 h, so one odd swell can't wreck it.
 */
export function correctionFor(log: ProjectionRecord[], buoyId: string, sector?: string): { hours: number; samples: number; bySector: boolean } | null {
  const done = log.filter(r => r.buoyId === buoyId && r.actualT != null).sort((a, b) => a.actualT! - b.actualT!);
  const same = sector ? done.filter(r => r.sector === sector) : [];
  if (same.length >= 2) return { hours: avgMiss(same)!, samples: Math.min(same.length, CORRECTION_SAMPLES), bySector: true };
  if (done.length) return { hours: avgMiss(done)!, samples: Math.min(done.length, CORRECTION_SAMPLES), bySector: false };
  return null;
}

/** Finished projections, newest first. */
export function finishedProjections(log: ProjectionRecord[]): ProjectionRecord[] {
  return log.filter(r => r.actualT != null).sort((a, b) => b.actualT! - a.actualT!);
}

/**
 * Re-estimate a peak from the buoy's own last 6 h: fit a curve to the heights and,
 * if the rise is flattening, take where it tops out (only if within the next 12 h).
 */
export function revisedPeak(rows: BuoyReading[] | undefined, now: number = Date.now()): number | null {
  const pts = (rows ?? [])
    .map(r => ({ t: r.timestamp.getTime(), h: r.SwH ?? r.WVHT }))
    .filter((p): p is { t: number; h: number } => p.h != null && !isNaN(p.t));
  if (pts.length < 6) return null;
  const latest = Math.max(...pts.map(p => p.t));
  const w = pts.filter(p => p.t > latest - 6 * HOUR);
  if (w.length < 6) return null;
  // Least-squares quadratic h = a x² + b x + c, x in hours from latest.
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (const p of w) {
    const x = (p.t - latest) / HOUR, x2 = x * x;
    s0 += 1; s1 += x; s2 += x2; s3 += x2 * x; s4 += x2 * x2;
    t0 += p.h; t1 += x * p.h; t2 += x2 * p.h;
  }
  const det = (m: number[][]) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const M = [[s4, s3, s2], [s3, s2, s1], [s2, s1, s0]];
  const D = det(M);
  if (Math.abs(D) < 1e-9) return null;
  const a = det([[t2, s3, s2], [t1, s2, s1], [t0, s1, s0]]) / D;
  const b = det([[s4, t2, s2], [s3, t1, s1], [s2, t0, s0]]) / D;
  if (!(a < 0) || !(b > 0)) return null; // not a flattening rise
  const vertexH = -b / (2 * a);           // hours after the latest reading
  const t = latest + vertexH * HOUR;
  return t > now && t <= now + 12 * HOUR ? t : null;
}
