import createTidePredictor from '@neaps/tide-predictor';
import { HARMONIC_STATIONS, HarmonicStation } from '../constants/harmonicStations';
import { SUBORDINATE_STATIONS } from '../constants/subordinateStations';
import { TidePrediction } from '../hooks/useTideData';

export interface TideBlend {
  offset: number;
  constituents: { name: string; amplitude: number; phase: number; speed: number }[];
  sources: { name: string; km: number; share: number }[];
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// A subordinate station behaves like its reference delayed by dtMin, with highs
// and lows reshaped by its published offsets. Model that as an affine map of the
// reference height (k * h + c) pinned to the reference's typical high and low, and
// shift each constituent's phase by speed * delay.
const VIRTUAL_STATIONS: HarmonicStation[] = SUBORDINATE_STATIONS.flatMap(sub => {
  const ref = HARMONIC_STATIONS.find(s => s.id === sub.ref);
  if (!ref) return [];
  const hours = sub.dtMin / 60;
  const targetHigh = ref.high * sub.hMul + sub.hAdd;
  const targetLow = ref.low * sub.lMul + sub.lAdd;
  const k = (targetHigh - targetLow) / (ref.high - ref.low);
  const c = targetLow - k * ref.low;
  return [{
    id: sub.id,
    name: sub.name,
    lat: sub.lat,
    lon: sub.lon,
    high: targetHigh,
    low: targetLow,
    offset: ref.offset * k + c,
    constituents: ref.constituents.map(([n, a, ph, sp]) => [n, a * k, (ph + sp * hours) % 360, sp] as [string, number, number, number]),
  }];
});
const ALL_STATIONS = [...HARMONIC_STATIONS, ...VIRTUAL_STATIONS];

const MAX_STATIONS = 3;
const MAX_KM = 150;
// Closer than this and the station itself is the answer.
const SNAP_KM = 1.5;

// Interpolate the harmonic constants themselves (as complex amplitudes) between
// the nearest reference stations, weighted by 1/distance². Blending constants
// rather than finished curves keeps the timing smooth instead of flattening two
// out-of-step peaks into one.
export function blendAt(lat: number, lon: number): TideBlend | null {
  const near = ALL_STATIONS
    .map(s => ({ s, km: haversineKm(lat, lon, s.lat, s.lon) }))
    .filter(x => x.km <= MAX_KM)
    .sort((a, b) => a.km - b.km)
    .slice(0, MAX_STATIONS);
  if (near.length === 0) return null;

  const picked = near[0].km <= SNAP_KM ? [near[0]] : near;
  const raw = picked.map(p => 1 / Math.max(p.km, 0.5) ** 2);
  const total = raw.reduce((a, b) => a + b, 0);
  const weights = raw.map(w => w / total);

  const offset = picked.reduce((sum, p, i) => sum + p.s.offset * weights[i], 0);
  const names = picked[0].s.constituents
    .map(c => c[0])
    .filter(n => picked.every(p => p.s.constituents.some(c => c[0] === n)));

  const rad = Math.PI / 180;
  const constituents = names.map(name => {
    let re = 0, im = 0, speed = 0;
    picked.forEach((p, i) => {
      const c = p.s.constituents.find(x => x[0] === name)!;
      re += weights[i] * c[1] * Math.cos(c[2] * rad);
      im += weights[i] * c[1] * Math.sin(c[2] * rad);
      speed = c[3];
    });
    const phase = ((Math.atan2(im, re) / rad) + 360) % 360;
    return { name, amplitude: Math.hypot(re, im), phase, speed };
  });

  return {
    offset,
    constituents,
    sources: picked.map((p, i) => ({ name: p.s.name, km: p.km, share: weights[i] })),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
const HST_MS = -10 * 3600 * 1000;

function hstString(ms: number): string {
  const d = new Date(ms + HST_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

// Hawaii calendar day for "now", independent of the phone's time zone.
export function hawaiiToday(now = Date.now()): { year: number; month: number; day: number } {
  const d = new Date(now + HST_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Highs and lows over the same window useTideData fetches from NOAA: the day
// before the target day through two days after it, in Hawaii time.
export function predictHiLo(blend: TideBlend, target: { year: number; month: number; day: number }): TidePrediction[] {
  const { year: y, month: m, day: d } = target;
  const start = Date.UTC(y, m - 1, d - 1, 10, 0);
  const end = Date.UTC(y, m - 1, d + 2, 33, 59);
  const predictor = createTidePredictor(blend.constituents, { offset: blend.offset });
  return predictor
    .getExtremesPrediction({ start: new Date(start), end: new Date(end) })
    .map(e => ({ time: hstString(e.time.getTime()), height: Math.round(e.level * 100) / 100, type: e.high ? 'H' : 'L' }));
}
