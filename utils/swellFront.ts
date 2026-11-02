import { BuoyReading } from '../hooks/useBuoyData';

export interface LatLon { lat: number; lon: number }

export interface SwellFront {
  onset: Date;
  periodS: number;
  fromDeg: number;
  headingDeg: number;
  speedKt: number;
  travelKm: number;
  center: LatLon;
  ends: [LatLon, LatLon];
}

const G = 9.81;
const LONG_PERIOD_S = 16;           // periods at/above this count as a long-period swell
const MAX_GAP_MS = 2 * 3600 * 1000; // dropouts shorter than this don't end a swell run
const LEAD_WINDOW_MS = 3 * 3600 * 1000;
const RECENT_MS = 6 * 3600 * 1000;  // hide the front once the swell has gone quiet
const LINE_HALF_LENGTH_KM = 1500;
const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON_EQ = 111.32;
const rad = (deg: number) => (deg * Math.PI) / 180;

// Local flat-earth step, using the mid latitude for the east-west scale.
function step(from: LatLon, bearingDeg: number, km: number): LatLon {
  const north = km * Math.cos(rad(bearingDeg));
  const east = km * Math.sin(rad(bearingDeg));
  const lat = from.lat + north / KM_PER_DEG_LAT;
  const midLat = (from.lat + lat) / 2;
  return { lat, lon: from.lon + east / (KM_PER_DEG_LON_EQ * Math.cos(rad(midLat))) };
}

/**
 * Estimates where the leading edge of the current long-period swell is, from the
 * moment it first showed up at a buoy. Deep-water swell energy travels at the
 * group velocity cg = g*T/(4π), along the swell heading (opposite its "from"
 * direction), so the front is a line perpendicular to the heading, cg*elapsed
 * downwind of the buoy. `history` is newest-first. Returns null when there is no
 * recent long-period swell, or it began before the available history.
 */
export function computeSwellFront(history: BuoyReading[], origin: LatLon, nowMs: number): SwellFront | null {
  const period = (r: BuoyReading) => r.SwP ?? r.DPD ?? 0;
  const long = history.filter(r => period(r) >= LONG_PERIOD_S);
  if (long.length === 0) return null;
  if (nowMs - long[0].timestamp.getTime() > RECENT_MS) return null;

  // The latest run of long-period readings, bridging short dropouts.
  const run = [long[0]];
  for (let i = 1; i < long.length; i++) {
    if (run[run.length - 1].timestamp.getTime() - long[i].timestamp.getTime() > MAX_GAP_MS) break;
    run.push(long[i]);
  }
  const onset = run[run.length - 1].timestamp;
  const oldest = history[history.length - 1].timestamp;
  if (onset.getTime() - oldest.getTime() < 3600 * 1000) return null;

  // The leading edge carries the longest periods, so take speed and direction
  // from the first few hours of the run.
  const lead = run.filter(r => r.timestamp.getTime() - onset.getTime() <= LEAD_WINDOW_MS);
  const periodS = Math.max(...lead.map(period));
  const dirs = lead.map(r => r.SwD ?? r.MWD).filter((d): d is number => d != null);
  if (dirs.length === 0) return null;
  const fromDeg = (Math.atan2(
    dirs.reduce((s, d) => s + Math.sin(rad(d)), 0),
    dirs.reduce((s, d) => s + Math.cos(rad(d)), 0),
  ) * 180 / Math.PI + 360) % 360;

  const headingDeg = (fromDeg + 180) % 360;
  const cg = (G * periodS) / (4 * Math.PI); // m/s
  const travelKm = (cg * 3.6 * (nowMs - onset.getTime())) / 3600000;
  const center = step(origin, headingDeg, travelKm);

  return {
    onset,
    periodS,
    fromDeg,
    headingDeg,
    speedKt: cg * 1.944,
    travelKm,
    center,
    ends: [step(center, headingDeg - 90, LINE_HALF_LENGTH_KM), step(center, headingDeg + 90, LINE_HALF_LENGTH_KM)],
  };
}
