import { ISLAND_PATHS, ISLAND_REF_W, ISLAND_REF_H } from '../constants/islandPaths';
import { MAP_BOUNDS } from '../constants/buoys';

type Pt = [number, number];

// Approximate island centres (lon, lat), matching the map's double-tap targets.
const ISLAND_CENTERS: Record<string, [number, number]> = {
  KAUAI: [-159.50, 22.05], OAHU: [-157.96, 21.48], MOLOKAI: [-157.02, 21.14],
  LANAI: [-156.93, 20.83], MAUI: [-156.33, 20.80], HAWAII: [-155.50, 19.60],
  KAHOOLAWE: [-156.61, 20.55], NIIHAU: [-160.15, 21.89],
};

export function toRef(lon: number, lat: number): Pt {
  const { lonMin, lonMax, latMin, latMax } = MAP_BOUNDS;
  return [
    ((lon - lonMin) / (lonMax - lonMin)) * ISLAND_REF_W,
    ((latMax - lat) / (latMax - latMin)) * ISLAND_REF_H,
  ];
}

let islandPoints: Record<string, Pt[]> | null = null;
let islandRings: Record<string, Pt[]> = {};

function ringArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a / 2);
}

// The biggest traced path closest to each island centre, as outline vertices.
function outlines(): Record<string, Pt[]> {
  if (islandPoints) return islandPoints;
  const paths = ISLAND_PATHS.map(d => {
    const pts: Pt[] = [];
    for (const m of d.matchAll(/[ML](-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)) pts.push([+m[1], +m[2]]);
    const cx = pts.reduce((s, p) => s + p[0], 0) / (pts.length || 1);
    const cy = pts.reduce((s, p) => s + p[1], 0) / (pts.length || 1);
    // Outer edge of the traced stroke: the subpath enclosing the most area.
    const rings = d.split('M').slice(1).map(sub => {
      const r: Pt[] = [];
      for (const m of ('M' + sub).matchAll(/[ML](-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)/g)) r.push([+m[1], +m[2]]);
      return r;
    });
    // A few traces join the outer and inner edge into one loop that returns
    // to its start halfway round: split those back into two rings.
    for (const r of rings.splice(0)) {
      let cut = -1;
      for (let j = Math.floor(r.length * 0.2); j < r.length * 0.8; j++) {
        if (Math.hypot(r[j][0] - r[0][0], r[j][1] - r[0][1]) <= 4) { cut = j; break; }
      }
      if (cut > 0) rings.push(r.slice(0, cut), r.slice(cut)); else rings.push(r);
    }
    const outer = rings.reduce((a, b) => (ringArea(b) > ringArea(a) ? b : a), rings[0] ?? []);
    return { pts, cx, cy, outer };
  }).filter(p => p.pts.length > 0);
  const out: Record<string, Pt[]> = {};
  for (const [name, [lon, lat]] of Object.entries(ISLAND_CENTERS)) {
    const [rx, ry] = toRef(lon, lat);
    let best: { pts: Pt[]; outer: Pt[]; score: number } | null = null;
    for (const p of paths) {
      const dist = Math.hypot(p.cx - rx, p.cy - ry);
      if (dist > 130) continue;
      // The island's own outline is the sizeable path nearest its centre; a
      // bigger neighbour (Maui next to Lanai) must not win on size alone.
      if (p.pts.length < 20) continue;
      const score = -dist;
      if (!best || score > best.score) best = { pts: p.pts, outer: p.outer, score };
    }
    // Every third vertex: smooths the 1px stair-steps of the trace, and is the
    // same line the zoomed tide picker draws and snaps stations onto.
    if (best) { out[name] = best.pts; islandRings[name] = best.outer.filter((_, k) => k % 3 === 0); }
  }
  islandPoints = out;
  return out;
}

// Real extent of each island (lon/lat), so a station can be placed by where it
// sits within its island rather than by the whole map's projection, which the
// hand-drawn art doesn't follow closely island by island.
const ISLAND_EXTENT: Record<string, { lonMin: number; lonMax: number; latMin: number; latMax: number }> = {
  KAUAI:  { lonMin: -159.79, lonMax: -159.29, latMin: 21.87, latMax: 22.23 },
  OAHU:   { lonMin: -158.28, lonMax: -157.65, latMin: 21.25, latMax: 21.71 },
  LANAI:  { lonMin: -157.06, lonMax: -156.81, latMin: 20.73, latMax: 20.93 },
  MAUI:   { lonMin: -156.69, lonMax: -155.98, latMin: 20.58, latMax: 21.03 },
  HAWAII: { lonMin: -156.06, lonMax: -154.81, latMin: 18.91, latMax: 20.27 },
};

// Reference-image position of a coastal station, moved onto its island's traced
// shoreline.
export function snapToCoast(island: string, lon: number, lat: number): Pt {
  const name = island.toUpperCase();
  outlines();
  const ring = islandRings[name];
  const ext = ISLAND_EXTENT[name];
  let [x, y] = toRef(lon, lat);
  if (ring?.length && ext) {
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys);
    x = bx0 + ((lon - ext.lonMin) / (ext.lonMax - ext.lonMin)) * (bx1 - bx0);
    y = by0 + ((ext.latMax - lat) / (ext.latMax - ext.latMin)) * (by1 - by0);
  }
  const pts = ring?.length ? ring : outlines()[name];
  if (!pts) return [x, y];
  // Nearest point on the coastline itself, not just its nearest vertex: the
  // trace is coarse, with long straight stretches.
  let best: Pt = [x, y];
  let bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const vx = bx - ax, vy = by - ay;
    const len2 = vx * vx + vy * vy;
    const u = len2 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / len2)) : 0;
    const px = ax + u * vx, py = ay + u * vy;
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < bd) { bd = d; best = [px, py]; }
  }
  return best;
}

/** The island's coastline (outer edge of the traced outline), reference pixels. */
export function islandRing(island: string): Pt[] {
  outlines();
  return islandRings[island.toUpperCase()] ?? [];
}

/** Whether a point (reference pixels) is on land: inside any island's coastline. */
export function pointInRing(ring: Pt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Every island's coastline, reference pixels. */
export function landRings(): Pt[][] {
  outlines();
  return Object.values(islandRings).filter(r => r.length > 2);
}
