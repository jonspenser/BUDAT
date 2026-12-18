/**
 * Small overlap-avoidance helper shared by the map and the tide chart.
 *
 * Each group has fixed boxes (things that can't move, like a buoy's dot and
 * arrow) and movable boxes (its text). Groups are placed in order; each
 * group's text is shifted by the smallest nudge that keeps it clear of every
 * fixed box and of the text already placed. If no nudge is clear, the one
 * with the least overlap wins.
 */

export interface Box { x0: number; y0: number; x1: number; y1: number }
export interface Nudge { dx: number; dy: number }

export interface LabelGroup {
  id: string;
  fixed: Box[];
  movable: Box[];
}

export interface ResolveOptions {
  /** Candidate horizontal shifts, in px (0 is always tried first). */
  dxSteps?: number[];
  /** Candidate vertical shifts, in px. */
  dySteps?: number[];
  /** Area text must stay inside, unless it already started outside it. */
  bounds?: Box;
  /** Last result, so a label doesn't flip between equal choices. */
  previous?: Record<string, Nudge>;
  /** Space kept between boxes, in px. */
  gap?: number;
}

const CHAR_W = 0.6; // Courier advance width, in em

/** Box around an SVG text element. */
export function textBox(
  x: number, baseline: number, text: string, fontSize: number,
  anchor: 'start' | 'middle' | 'end' = 'start', letterSpacing = 0,
): Box {
  const w = text.length * (fontSize * CHAR_W + letterSpacing);
  const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
  return { x0, y0: baseline - fontSize * 0.75, x1: x0 + w, y1: baseline + fontSize * 0.2 };
}

export function shift(b: Box, n: Nudge): Box {
  return { x0: b.x0 + n.dx, y0: b.y0 + n.dy, x1: b.x1 + n.dx, y1: b.y1 + n.dy };
}

export function overlapArea(a: Box, b: Box, gap: number): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + gap;
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + gap;
  return w > 0 && h > 0 ? w * h : 0;
}

/** Area of `b` that falls outside `bounds`. */
export function outsideArea(b: Box, bounds: Box): number {
  const area = (b.x1 - b.x0) * (b.y1 - b.y0);
  const w = Math.max(0, Math.min(b.x1, bounds.x1) - Math.max(b.x0, bounds.x0));
  const h = Math.max(0, Math.min(b.y1, bounds.y1) - Math.max(b.y0, bounds.y0));
  return area - w * h;
}

/**
 * Boxes along a line segment (such as an arrow), so a diagonal arrow doesn't
 * block the whole square around it.
 */
export function segmentBoxes(x0: number, y0: number, x1: number, y1: number, width: number): Box[] {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.ceil(len / Math.max(width, 4)));
  const r = width / 2;
  const out: Box[] = [];
  for (let i = 0; i <= n; i++) {
    const cx = x0 + ((x1 - x0) * i) / n;
    const cy = y0 + ((y1 - y0) * i) / n;
    out.push({ x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r });
  }
  return out;
}

const DEFAULT_DX = [0, -6, 6, -12, 12, -18, 18, -24, 24];
const DEFAULT_DY = [0, -4, 4, -8, 8, -12, 12, -16, 16, -20, 20, -24, 24, -30, 30, -36, 36, -44, 44, -52, 52, -60, 60];

export function resolveOverlaps(groups: LabelGroup[], opts: ResolveOptions = {}): Record<string, Nudge> {
  const dxSteps = opts.dxSteps ?? DEFAULT_DX;
  const dySteps = opts.dySteps ?? DEFAULT_DY;
  const gap = opts.gap ?? 1;
  const obstacles: Box[] = groups.flatMap(g => g.fixed);
  const result: Record<string, Nudge> = {};

  const candidates: Nudge[] = [];
  for (const dy of dySteps) for (const dx of dxSteps) candidates.push({ dx, dy });
  // Smallest move first; vertical moves read better than sideways ones.
  candidates.sort((a, b) => (Math.abs(a.dx) * 1.5 + Math.abs(a.dy)) - (Math.abs(b.dx) * 1.5 + Math.abs(b.dy)));

  for (const g of groups) {
    if (g.movable.length === 0) { result[g.id] = { dx: 0, dy: 0 }; continue; }
    const cost = (n: Nudge): number => {
      let total = 0;
      for (const m of g.movable) {
        const s = shift(m, n);
        // Text off the edge counts as heavily as text on top of something.
        if (opts.bounds) total += 4 * outsideArea(s, opts.bounds);
        for (const o of obstacles) total += overlapArea(s, o, gap);
      }
      return total;
    };
    const prev = opts.previous?.[g.id];
    let best: Nudge = { dx: 0, dy: 0 };
    let bestCost = Infinity;
    const tryOrder = prev ? [prev, ...candidates] : candidates;
    for (const n of tryOrder) {
      const c = cost(n);
      if (c === 0) { best = n; bestCost = 0; break; }
      if (c < bestCost) { best = n; bestCost = c; }
    }
    // Keep the original spot unless moving actually helps.
    if (bestCost > 0 && cost({ dx: 0, dy: 0 }) <= bestCost) best = { dx: 0, dy: 0 };
    result[g.id] = best;
    for (const m of g.movable) obstacles.push(shift(m, best));
  }
  return result;
}
