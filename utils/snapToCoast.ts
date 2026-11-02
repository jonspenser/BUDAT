import { ISLAND_PATHS, ISLAND_REF_W, ISLAND_REF_H } from '../constants/islandPaths';
import { MAP_BOUNDS } from '../constants/buoys';

type Pt = [number, number];

// Approximate island centres (lon, lat), matching the map's double-tap targets.
const ISLAND_CENTERS: Record<string, [number, number]> = {
  KAUAI: [-159.50, 22.05], OAHU: [-157.96, 21.48], MOLOKAI: [-157.02, 21.14],
  LANAI: [-156.93, 20.83], MAUI: [-156.33, 20.80], HAWAII: [-155.50, 19.60],
};

export function toRef(lon: number, lat: number): Pt {
  const { lonMin, lonMax, latMin, latMax } = MAP_BOUNDS;
  return [
    ((lon - lonMin) / (lonMax - lonMin)) * ISLAND_REF_W,
    ((latMax - lat) / (latMax - latMin)) * ISLAND_REF_H,
  ];
}

let islandPoints: Record<string, Pt[]> | null = null;

// The biggest traced path closest to each island centre, as outline vertices.
function outlines(): Record<string, Pt[]> {
  if (islandPoints) return islandPoints;
  const paths = ISLAND_PATHS.map(d => {
    const pts: Pt[] = [];
    for (const m of d.matchAll(/[ML](-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)) pts.push([+m[1], +m[2]]);
    const cx = pts.reduce((s, p) => s + p[0], 0) / (pts.length || 1);
    const cy = pts.reduce((s, p) => s + p[1], 0) / (pts.length || 1);
    return { pts, cx, cy };
  }).filter(p => p.pts.length > 0);
  const out: Record<string, Pt[]> = {};
  for (const [name, [lon, lat]] of Object.entries(ISLAND_CENTERS)) {
    const [rx, ry] = toRef(lon, lat);
    let best: { pts: Pt[]; score: number } | null = null;
    for (const p of paths) {
      const dist = Math.hypot(p.cx - rx, p.cy - ry);
      if (dist > 130) continue;
      const score = p.pts.length / (1 + dist / 60);
      if (!best || score > best.score) best = { pts: p.pts, score };
    }
    if (best) out[name] = best.pts;
  }
  islandPoints = out;
  return out;
}

// Reference-image position of a coastal station, moved onto its island's traced
// shoreline (the traced art is hand-drawn, so raw lon/lat can land offshore).
export function snapToCoast(island: string, lon: number, lat: number): Pt {
  const [x, y] = toRef(lon, lat);
  const pts = outlines()[island.toUpperCase()];
  if (!pts) return [x, y];
  let best: Pt = [x, y];
  let bd = Infinity;
  for (const p of pts) {
    const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
