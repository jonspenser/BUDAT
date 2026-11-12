import type { BuoyReading } from '../hooks/useBuoyData';

// Estimated Pauwela (51205) readings from upstream buoys, fitted on NDBC history
// 2019–2022 and validated on 2023–2025 (held-out): Waimea→Pauwela RMSE 0.43 m
// (≈1.4 ft), r = 0.87, no bias. NW (51001)→Pauwela is the fallback: RMSE 0.56 m.
//   estimated height = GAIN × source height, taken from `LAG_FACTOR × distance / Cg(period)` hours ago
// Cg = 0.78·T m/s (deep-water group speed). Period and direction pass through.
const WAIMEA = { id: '51201', km: 190, lagFactor: 0.8, gain: 1.05 };
const NW     = { id: '51001', km: 696, lagFactor: 1.1, gain: 0.82 };
const TOL_MS = 45 * 60e3;

const cgKmh = (t: number) => 0.78 * t * 3.6;

function nearest(hist: BuoyReading[], ms: number): BuoyReading | null {
  let best: BuoyReading | null = null, bd = Infinity;
  for (const r of hist) {
    const d = Math.abs(r.timestamp.getTime() - ms);
    if (d < bd) { bd = d; best = r; }
  }
  return best && bd <= TOL_MS ? best : null;
}

function project(src: typeof WAIMEA, hist: BuoyReading[], tMs: number): BuoyReading | null {
  let period = 14;
  let r: BuoyReading | null = null;
  for (let i = 0; i < 3; i++) {
    const lagMs = Math.round(src.lagFactor * src.km / cgKmh(period) * 3600e3);
    r = nearest(hist, tMs - lagMs);
    if (!r) return null;
    period = r.DPD ?? r.SwP ?? period;
  }
  if (!r || r.WVHT == null) return null;
  // WNW (270–305°) swells run ~10% high at Pauwela (Molokai/Oahu shadowing), per held-out tests.
  const dir = r.MWD ?? r.SwD;
  const wnw = dir != null && dir >= 270 && dir < 305 ? 0.9 : 1;
  const h = +(r.WVHT * src.gain * wnw).toFixed(2);
  return {
    stationId: '51205', timestamp: new Date(tMs),
    WVHT: h, SwH: h, SwP: r.DPD ?? r.SwP, SwD: r.MWD ?? r.SwD,
    WWH: null, WWD: null, MWD: r.MWD ?? r.SwD, DPD: r.DPD ?? r.SwP,
    WDIR: null, WSPD: null, GST: null, ATMP: null, WTMP: null, PRES: null,
    projected: true,
  };
}

export function projectPauwelaAt(tMs: number, waimea: BuoyReading[], nw: BuoyReading[]): BuoyReading | null {
  return project(WAIMEA, waimea, tMs) ?? project(NW, nw, tMs);
}

/** Projected Pauwela history, newest first, every 30 min back `hours` hours. */
export function projectPauwelaHistory(nowMs: number, waimea: BuoyReading[], nw: BuoyReading[], hours = 24): BuoyReading[] {
  const out: BuoyReading[] = [];
  const step = 30 * 60e3;
  const start = Math.floor(nowMs / step) * step;
  for (let t = start; t > nowMs - hours * 3600e3; t -= step) {
    const r = projectPauwelaAt(t, waimea, nw);
    if (r) out.push(r);
  }
  return out;
}
