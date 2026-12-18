import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { G, Polygon, Circle, Path, Rect, Text as SvgText } from 'react-native-svg';
import { MAP_BOUNDS, NearshoreStation } from '../constants/buoys';
import { LatLon } from '../utils/swells';
import { islandRing, pointInRing } from '../utils/snapToCoast';
import { ISLAND_COAST } from '../constants/islandCoast';
import { HawaiiStation } from '../constants/hawaiiStations';
import { ISLAND_PATHS, ISLAND_REF_W } from '../constants/islandPaths';
import { BuoyReading } from '../hooks/useBuoyData';
import { formatHeight, formatPeriod, formatHawaiiTime, isOffline } from '../constants/formatters';
import { Theme } from '../constants/colors';
import { IslandId, islandById, DEFAULT_ISLAND } from '../constants/islands';
import { islandLagFromWaimeaH, nwToWaimeaH } from '../utils/swellUpdate';
import { Box, LabelGroup, Nudge, outsideArea, overlapArea, resolveOverlaps, segmentBoxes, textBox } from '../utils/labelLayout';

// Reference image natural dimensions (island paths are traced in this space)
const IMG_W = 1500;
const IMG_H = 2100;

const MAX_ZOOM = 5;
// The tide picker zooms further so a single island fills the map.
const PICK_MAX_ZOOM = 12;

// Tide-pick labels: [dx, dy] from the dot to the label anchor, plus text anchor.
// Hand-placed so crowded Maui stations fan out into open water.
// Islands offered in the tide picker, with their extent (lon/lat).
const PICK_ISLANDS: { name: string; label: string; labelLeft?: boolean; lonMin: number; lonMax: number; latMin: number; latMax: number }[] = [
  { name: 'KAUAI',  label: 'KAUAI',      lonMin: -159.80, lonMax: -159.29, latMin: 21.87, latMax: 22.24 },
  { name: 'OAHU',   label: 'OAHU',       lonMin: -158.29, lonMax: -157.64, latMin: 21.25, latMax: 21.72 },
  { name: 'LANAI',  label: 'LANAI', labelLeft: true,     lonMin: -157.07, lonMax: -156.80, latMin: 20.72, latMax: 20.93 },
  { name: 'MAUI',   label: 'MAUI',       lonMin: -156.70, lonMax: -155.98, latMin: 20.57, latMax: 21.04 },
  { name: 'HAWAII', label: 'BIG ISLAND', lonMin: -156.07, lonMax: -154.80, latMin: 18.90, latMax: 20.28 },
];

interface Props {
  width: number;
  height: number;
  nearshoreStations: NearshoreStation[];
  nearshoreData: Record<string, BuoyReading | null>;
  theme: Theme;
  displayOptions?: BuoyDisplayOptions;
  /** One dashed line per swell in the water, at its estimated leading edge. */
  swellFronts?: { id: string; label: string; ends: [LatLon, LatLon] }[];
  onBuoyPress?: (id: string) => void;
  onBuoyLongPress?: (id: string) => void;
  onBuoyTripleTap?: (id: string) => void;
  onSwipeUp?: () => void;
  onSwipeDown?: () => void;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  isHistorical?: boolean;
  historicalLoading?: boolean;
  editBuoyId?: string | null;
  buoyLabelOffsets?: Record<string, Partial<Record<MovableBuoyItem, { x: number; y: number }>>>;
  onLabelDrag?: (id: string, offsets: Partial<Record<MovableBuoyItem, { x: number; y: number }>>) => void;
  nearshoreHistory?: Record<string, BuoyReading[]>;
  homeIsland?: IslandId;
  /** Short peak label per buoy id, e.g. "PEAK ~4 PM" or "PEAKED 5 AM". */
  peakTimes?: Record<string, { text: string; t: number | null }>;
  tidePick?: { stations: HawaiiStation[]; selectedId: string | null; onSelect: (id: string) => void; onGPS: () => void; onClose: () => void; gpsMode: boolean; locationName?: string | null; island?: string | null } | null;
}

type MovableBuoyItem = 'title' | 'time' | 'swell' | 'degrees' | 'arrows';

export interface BuoyDisplayOptions {
  title: boolean;
  time: boolean;
  swell: boolean;
  degrees: boolean;
  arrows: boolean;
  dataSource: 'swell' | 'significant';
}

interface ViewTransform {
  zoom: number;
  tx: number;
  ty: number;
}

// ── Waimea extras: arrival time at the user's island + swell trends ──────────
// Arrival uses measured buoy-to-buoy peak lags from Jon's swell database
// (utils/swellUpdate.ts). Islands downstream of Waimea: Waimea reading + lag.
// Oahu and Kauai: NW buoy (51001) reading + NW→Waimea lag for the sector + lag.
// Only for north-quadrant swell (WNW through NNE), which the lags were measured on.
const HOUR_MS = 3600_000;
function isNorthSwell(dir: number | null | undefined): dir is number {
  if (dir == null) return false;
  const d = ((dir % 360) + 360) % 360;
  return d >= 280 || d <= 30;
}
function islandArrival(
  island: IslandId, waimea: BuoyReading | null | undefined, nw: BuoyReading | null | undefined,
): { ms: number; viaNW: boolean } | null {
  const lag = islandLagFromWaimeaH(island);
  if (lag > 0) {
    if (!waimea || isOffline(waimea.timestamp) || !isNorthSwell(waimea.SwD ?? waimea.MWD)) return null;
    return { ms: waimea.timestamp.getTime() + lag * HOUR_MS, viaNW: false };
  }
  if (!nw || isOffline(nw.timestamp)) return null;
  const dir = nw.SwD ?? nw.MWD;
  if (!isNorthSwell(dir)) return null;
  return { ms: nw.timestamp.getTime() + (nwToWaimeaH(dir) + lag) * HOUR_MS, viaNW: true };
}

// One simple trend: least-squares slope of height over the last 6 h, so set-to-set
// wobble doesn't flip it. Rising/dropping needs ≥0.15 m (~0.5 ft) and ≥8% change across 6 h.
type Trend = 'up' | 'down' | 'flat';
const TREND_COLORS = { up: '#22c55e', down: '#ef4444' };
const TREND_WORD: Record<Trend, string> = { up: 'RISING', down: 'DROPPING', flat: 'HOLDING' };
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
function swellTrend(rows: BuoyReading[] | undefined): Trend | null {
  const all = (rows ?? [])
    .map(r => ({ t: r.timestamp.getTime(), h: r.SwH ?? r.WVHT }))
    .filter((p): p is { t: number; h: number } => p.h != null && !isNaN(p.t));
  if (all.length < 4) return null;
  const latest = Math.max(...all.map(p => p.t));
  const pts = all.filter(p => p.t > latest - 6 * HOUR_MS);
  if (pts.length < 4) return null;
  const xs = pts.map(p => (p.t - latest) / HOUR_MS), ys = pts.map(p => p.h);
  const mx = avg(xs), my = avg(ys);
  let num = 0, den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  if (den === 0 || my <= 0) return null;
  const change6 = (num / den) * 6;
  return Math.abs(change6) >= 0.15 && Math.abs(change6) / my >= 0.08 ? (change6 > 0 ? 'up' : 'down') : 'flat';
}
type ExtraLine = { kind: 'trend' | 'peak'; text: string; color: string | null; trend: Trend | null };

function arrowPoints(cx: number, cy: number, len: number, wid: number, travelDeg: number): string {
  const r = len / 2;
  const headW = wid * 0.5;
  const headH = len * 0.38;
  const shaftW = wid * 0.18;
  const pts: [number, number][] = [
    [0, -r],
    [headW, -r + headH],
    [shaftW, -r + headH],
    [shaftW, r],
    [-shaftW, r],
    [-shaftW, -r + headH],
    [-headW, -r + headH],
  ];
  const rad = (travelDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return pts.map(([px, py]) => `${cx + px * cos - py * sin},${cy + px * sin + py * cos}`).join(' ');
}

function HawaiiMap({ width, height, nearshoreStations, nearshoreData, theme, swellFronts = [], displayOptions = { title: true, time: true, swell: true, degrees: true, arrows: true, dataSource: 'swell' }, onBuoyPress, onBuoyLongPress, onBuoyTripleTap, onSwipeUp, onSwipeDown, onSwipeLeft, onSwipeRight, isHistorical, historicalLoading, editBuoyId = null, buoyLabelOffsets = {}, onLabelDrag, tidePick = null, nearshoreHistory, homeIsland = DEFAULT_ISLAND, peakTimes }: Props) {
  const { lonMin, lonMax, latMin, latMax } = MAP_BOUNDS;

  // Zoom/pan happens inside the SVG (vector re-render) so everything stays
  // crisp at any zoom, unlike ScrollView zoom which magnifies the raster.
  const [view, setView] = useState<ViewTransform>({ zoom: 1, tx: 0, ty: 0 });
  const viewRef = useRef(view);
  // Tide picker: the view its layout was made for. Everything it draws is laid
  // out once at this view and then scaled with pinch, like one image.
  const [pickRef, setPickRef] = useState<ViewTransform | null>(null);
  viewRef.current = view;
  const gestureStart = useRef({ zoom: 1, tx: 0, ty: 0, fx: 0, fy: 0 });
  const closeSwipeStartY = useRef<number | null>(null);
  const lastNudges = useRef<Record<string, Nudge>>({});
  const closeSwipeTriggered = useRef(false);
  const longPressedBuoyId = useRef<string | null>(null);
  const dragStartOffset = useRef<Partial<Record<MovableBuoyItem, { x: number; y: number }>>>({});
  const tapState = useRef<{ id: string | null; count: number; timer: ReturnType<typeof setTimeout> | null }>({ id: null, count: 0, timer: null });

  const pad = 4;
  const w = width - pad * 2;
  const h = height - pad * 2;

  // Scale map so NW buoy text is ~edgePad from left and SE buoy is ~edgePad from right
  const fNW = (-162.194 - lonMin) / (lonMax - lonMin);
  const fSE = (-152.227 - lonMin) / (lonMax - lonMin);
  const edgePad = 30;
  const mapW = (w - 2 * edgePad) / (fSE - fNW);
  const mapH = mapW * (IMG_H / IMG_W);
  const offX = edgePad - fNW * mapW;
  const offY = pad + (h - mapH) / 2 + 10;

  const { zoom, tx, ty } = view;

  // Base (zoom=1) projection in view points
  const projectBase = (lon: number, lat: number): [number, number] => [
    offX + ((lon - lonMin) / (lonMax - lonMin)) * mapW,
    offY + ((latMax - lat) / (latMax - latMin)) * mapH,
  ];

  const clampView = (z: number, x: number, y: number): ViewTransform => {
    if (tidePick && pickRef) {
      // Picker: zoom from half to five times its opening view, pan freely.
      return { zoom: Math.min(pickRef.zoom * 5, Math.max(pickRef.zoom * 0.5, z)), tx: x, ty: y };
    }
    const zc = Math.min(MAX_ZOOM, Math.max(1, z));
    return {
      zoom: zc,
      tx: Math.min(0, Math.max(width * (1 - zc), x)),
      ty: Math.min(0, Math.max(height * (1 - zc), y)),
    };
  };

  const picking = !!tidePick;
  // An island's box in base (zoom 1) map coordinates, from its drawn coastline,
  // so labels and zoom follow the art rather than lon/lat.
  const islandBase = (name: string) => {
    const ring = islandRing(name);
    if (ring.length) {
      const xs = ring.map(p => offX + (p[0] / IMG_W) * mapW), ys = ring.map(p => offY + (p[1] / IMG_H) * mapH);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
    const isl = PICK_ISLANDS.find(i => i.name === name)!;
    const [x0, y0] = projectBase(isl.lonMin, isl.latMax);
    const [x1, y1] = projectBase(isl.lonMax, isl.latMin);
    return { x0, y0, x1, y1 };
  };
  // Tide picker: first the whole chain (tap an island), then that island
  // zoomed in with its stations named.
  const [pickIsland, setPickIsland] = useState<string | null>(null);
  // The picker opens straight onto the island you're on (or last chose).
  useEffect(() => {
    if (!picking) { setPickIsland(null); return; }
    const want = tidePick?.island && PICK_ISLANDS.some(i => i.name === tidePick.island) ? tidePick.island : 'MAUI';
    setPickIsland(want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking]);
  // Zoomed island view: real coastlines (lon/lat). The base map squeezes
  // north-south a little to match its art; here the island gets its true
  // shape, stretched about its own middle latitude.
  const coastLat = (() => {
    const r = pickIsland ? ISLAND_COAST[pickIsland] : null;
    if (!r?.length) return 20.8;
    let a = Infinity, b = -Infinity;
    for (const p of r) { a = Math.min(a, p[1]); b = Math.max(b, p[1]); }
    return (a + b) / 2;
  })();
  // True north-south vs east-west scale, over what the base projection gives.
  const latStretch = ((mapH / (latMax - latMin)) > 0)
    ? (mapW / (lonMax - lonMin)) / Math.cos((coastLat * Math.PI) / 180) / (mapH / (latMax - latMin))
    : 1;
  const projectCoast = (lon: number, lat: number): [number, number] => {
    const [bx, by] = projectBase(lon, lat);
    const cy = projectBase(lon, coastLat)[1];
    return [bx, cy + (by - cy) * latStretch];
  };
  // Water level now at each station on the chosen island: measured at real
  // gauges, NOAA's prediction (between its highs and lows) elsewhere.
  const [gaugeNow, setGaugeNow] = useState<Record<string, { ft: number; time: string } | null>>({});
  useEffect(() => {
    if (!tidePick || !pickIsland) return;
    let cancelled = false;
    const api = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';
    const ymd = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const set = (id: string, v: { ft: number; time: string } | null) => { if (!cancelled) setGaugeNow(prev => ({ ...prev, [id]: v })); };
    tidePick.stations.filter(st => st.island === pickIsland).forEach(st => {
      if (st.predicted) {
        const now = new Date();
        const a = new Date(now.getTime() - 86_400_000), b = new Date(now.getTime() + 86_400_000);
        fetch(`${api}?product=predictions&begin_date=${ymd(a)}&end_date=${ymd(b)}&station=${st.tideStationId}&datum=MLLW&units=english&time_zone=lst_ldt&interval=hilo&format=json&application=budat`)
          .then(r => r.json())
          .then(j => {
            const ev = (j?.predictions ?? []).map((p: any) => ({ t: new Date(String(p.t).replace(' ', 'T')).getTime(), v: parseFloat(p.v) }))
              .filter((p: any) => isFinite(p.t) && isFinite(p.v));
            const t = now.getTime();
            const i = ev.findIndex((p: any) => p.t > t);
            if (i <= 0) { set(st.id, null); return; }
            // Tides between a high and a low follow a half cosine.
            const p0 = ev[i - 1], p1 = ev[i];
            const u = (t - p0.t) / (p1.t - p0.t);
            const ft = p0.v + (p1.v - p0.v) * (1 - Math.cos(Math.PI * u)) / 2;
            set(st.id, { ft, time: `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}` });
          })
          .catch(() => set(st.id, null));
        return;
      }
      fetch(`${api}?product=water_level&date=latest&station=${st.tideStationId}&datum=MLLW&units=english&time_zone=lst_ldt&format=json&application=budat`)
        .then(r => r.json())
        .then(j => {
          const row = j?.data?.[0];
          const ft = row ? parseFloat(row.v) : NaN;
          set(st.id, isNaN(ft) ? null : { ft, time: String(row.t).split(' ')[1] ?? '' });
        })
        .catch(() => set(st.id, null));
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickIsland]);
  useEffect(() => {
    if (!picking) { setView({ zoom: 1, tx: 0, ty: 0 }); setPickRef(null); return; }
    // One island, or the whole chain on the first page.
    let x0: number, y0: number, x1: number, y1: number;
    if (pickIsland && ISLAND_COAST[pickIsland]) {
      const pts = ISLAND_COAST[pickIsland].map(([lo, la]) => projectCoast(lo, la));
      x0 = Math.min(...pts.map(p => p[0])); x1 = Math.max(...pts.map(p => p[0]));
      y0 = Math.min(...pts.map(p => p[1])); y1 = Math.max(...pts.map(p => p[1]));
    } else if (pickIsland) ({ x0, y0, x1, y1 } = islandBase(pickIsland));
    else {
      [x0, y0] = projectBase(-160.25, 22.24);
      [x1, y1] = projectBase(-154.80, 18.90);
    }
    // Leave room for the buttons at the top and labels around the coast.
    const fill = pickIsland ? 0.55 : 0.7;
    const z = Math.min(PICK_MAX_ZOOM, fill * Math.min(width / (x1 - x0), (height - 90) / (y1 - y0)));
    const v = { zoom: z, tx: width / 2 - ((x0 + x1) / 2) * z, ty: 50 + (height - 50) / 2 - ((y0 + y1) / 2) * z };
    setView(v);
    setPickRef(v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking, pickIsland]);

  // Two-finger gesture handles both zoom (scale) and pan (focal-point drag),
  // leaving one-finger swipes free for page changes and taps for buoys.
  const pinch = Gesture.Pinch()
    .runOnJS(true)
    .onStart(e => {
      const v = viewRef.current;
      gestureStart.current = { zoom: v.zoom, tx: v.tx, ty: v.ty, fx: e.focalX, fy: e.focalY };
    })
    .onUpdate(e => {
      const s = gestureStart.current;
      const z = clampView(s.zoom * e.scale, 0, 0).zoom;
      const k = z / s.zoom;
      setView(clampView(z, e.focalX - (s.fx - s.tx) * k, e.focalY - (s.fy - s.ty) * k));
    })
    .onEnd(() => {
      if (!tidePick && viewRef.current.zoom < 1.02) setView({ zoom: 1, tx: 0, ty: 0 });
    });

  const doubleTap = Gesture.Tap()
    .runOnJS(true)
    .numberOfTaps(2)
    .onEnd(e => {
      if (tidePick) { if (pickRef) setView(pickRef); return; }
      const islands = [
        [-159.50, 22.05], // Kauai
        [-157.96, 21.48], // Oahu
        [-157.02, 21.14], // Molokai
        [-156.93, 20.83], // Lanai
        [-156.33, 20.80], // Maui
        [-155.50, 19.60], // Hawaii
      ] as const;
      const nearest = islands
        .map(([lon, lat]) => {
          const [bx, by] = projectBase(lon, lat);
          const sx = bx * viewRef.current.zoom + viewRef.current.tx;
          const sy = by * viewRef.current.zoom + viewRef.current.ty;
          return { bx, by, distance: Math.hypot(e.x - sx, e.y - sy) };
        })
        .sort((a, b) => a.distance - b.distance)[0];
      if (!nearest || nearest.distance > 62) {
        setView({ zoom: 1, tx: 0, ty: 0 });
        return;
      }
      const z = Math.min(MAX_ZOOM, Math.max(2.5, viewRef.current.zoom * 1.5));
      setView(clampView(z, width / 2 - nearest.bx * z, height / 2 - nearest.by * z));
    });

  const mapPan = Gesture.Pan()
    .runOnJS(true)
    .minPointers(1)
    .maxPointers(1)
    .enabled(zoom > 1)
    .onStart(() => {
      const v = viewRef.current;
      gestureStart.current = { ...gestureStart.current, tx: v.tx, ty: v.ty };
    })
    .onUpdate(e => {
      if (viewRef.current.zoom <= 1) return;
      const s = gestureStart.current;
      setView(clampView(viewRef.current.zoom, s.tx + e.translationX, s.ty + e.translationY));
    });

  const labelDrag = Gesture.Pan()
    .runOnJS(true)
    .minPointers(1)
    .maxPointers(1)
    .enabled(!!editBuoyId && zoom <= 1)
    .onStart(() => {
      if (!editBuoyId) return;
      dragStartOffset.current = { ...(buoyLabelOffsets[editBuoyId] ?? {}) };
    })
    .onUpdate(e => {
      if (!editBuoyId) return;
      const next = { ...dragStartOffset.current };
      (['title', 'time', 'swell', 'degrees', 'arrows'] as MovableBuoyItem[]).forEach(key => {
        if (!displayOptions[key]) return;
        const start = dragStartOffset.current[key] ?? { x: 0, y: 0 };
        next[key] = { x: start.x + e.translationX, y: start.y + e.translationY };
      });
      onLabelDrag?.(editBuoyId, next);
    });

  const verticalSwipe = Gesture.Pan()
    .runOnJS(true)
    .enabled(zoom === 1 && !editBuoyId)
    .activeOffsetY([-25, 25])
    .onEnd(e => {
      if (e.translationY < 0) onSwipeUp?.();
      else onSwipeDown?.();
    });

  // One-finger sideways swipe pages between past swells, the map and future swells.
  const horizontalSwipe = Gesture.Pan()
    .runOnJS(true)
    .enabled(zoom === 1 && !editBuoyId && !tidePick && !!(onSwipeLeft || onSwipeRight))
    .activeOffsetX([-30, 30])
    .failOffsetY([-20, 20])
    .onEnd(e => {
      if (Math.abs(e.translationX) < 50) return;
      if (e.translationX < 0) onSwipeLeft?.();
      else onSwipeRight?.();
    });

  const gesture = Gesture.Race(pinch, doubleTap, mapPan, labelDrag, verticalSwipe, horizontalSwipe);

  const layoutStation = (station: (typeof nearshoreStations)[number]) => {
    const [bx, by] = projectBase(station.lon, station.lat);
    // Laid out at zoom 1; the whole buoy layer is scaled with the map, so
    // dots, arrows and labels keep the same spacing at every zoom.
    const x = bx + (station.dotOffsetX ?? 0);
    const y = by + (station.dotOffsetY ?? 0);
    const d = nearshoreData[station.id];
    const offline = isHistorical ? !d : (!d?.projected && isOffline(d?.timestamp));
    const sourceHeight = displayOptions.dataSource === 'significant' ? d?.WVHT : (d?.SwH ?? d?.WVHT);
    const sourcePeriod = displayOptions.dataSource === 'significant' ? d?.DPD : (d?.SwP ?? d?.DPD);
    const sourceDirection = displayOptions.dataSource === 'significant' ? d?.MWD : (d?.SwD ?? d?.MWD);
    const hStr = offline
      ? (isHistorical ? (historicalLoading ? '···' : 'NO DATA') : 'OFFLINE')
      : formatHeight(sourceHeight ?? null);
    const pStr = offline ? '' : formatPeriod(sourcePeriod ?? null);
    const ts   = offline || isHistorical ? '' : `${d!.projected ? 'EST ' : ''}${formatHawaiiTime(d!.timestamp)}`;
    const extras: ExtraLine[] = [];
    const tr = ts ? swellTrend(nearshoreHistory?.[station.id]) : null;
    if (tr) extras.push({ kind: 'trend', text: '', color: tr === 'flat' ? null : TREND_COLORS[tr], trend: tr });
    // The buoy's own readings win: if it's still rising, its peak can't be behind it.
    const pk = !isHistorical ? peakTimes?.[station.id] : undefined;
    let peak = pk?.text;
    if (pk && tr === 'up' && (pk.text.startsWith('PEAKED') || (pk.t != null && pk.t <= Date.now() + 30 * 60_000))) peak = 'PEAK SOON';
    if (peak) extras.push({ kind: 'peak', text: d?.projected && peak.startsWith('PEAK ') && !peak.includes('~') && peak !== 'PEAK SOON' ? peak.replace('PEAK ', 'PEAK ~') : peak, color: null, trend: null });
    const dir = offline ? null : (sourceDirection ?? null);
    const travelDeg = dir !== null ? (dir + 180) % 360 : null;
    const dirLabel = dir !== null ? `${Math.round(dir)}°` : '';

    const swH = sourceHeight ?? null;
    const swP = sourcePeriod ?? null;
    const swellFeet = swH !== null ? swH * 3.28084 : null;
    // Scale arrow length through 25 ft while preserving the map-safe 48 pt ceiling.
    const zs2     = 1;
    const arrowLen = (swellFeet !== null ? Math.max(3, Math.min(48, swellFeet * (48 / 25))) : 8) * zs2;
    const arrowWid = (swP !== null ? Math.max(3, Math.min(18, swP * 0.65)) : 6) * zs2;

    const zs    = 1;
    const fName = 11 * zs;
    const fData = 10 * zs;
    const fTs   = 9 * zs;
    const fDeg  = 9.5 * zs;
    const sp    = (station.labelSpacing ?? 14) * zs;

    const isBottom = station.labelBelow || (by - offY) > mapH * 0.75;
    const arrowCY = (isBottom ? y + arrowLen / 2 + 7 * zs : y - arrowLen / 2 - 7 * zs) + (station.arrowOffsetY ?? 0) * zs;
    const arrowTextGap = 8 * zs;
    const degStackGap = 5 * zs;
    const sideLabelGap = 9 * zs;
    const textLift = (!station.labelSide && isBottom) ? (station.labelOffsetY ?? 0) * zs : 0;
    const degY = (isBottom
      ? arrowCY + arrowLen / 2 + arrowTextGap + fDeg + textLift
      : arrowCY - arrowLen / 2 - arrowTextGap) + (station.degOffsetY ?? 0) * zs;

    let nameY: number, dataY: number, tsY: number, labelX: number, labelAnchor: 'start' | 'middle' | 'end';
    if (station.labelSide === 'left') {
      const ly = (station.labelOffsetY ?? 0) * zs;
      nameY = arrowCY - sp + ly; dataY = arrowCY + ly;
      tsY = station.timeBottom ? degY + sp : arrowCY + sp + ly;
      labelX = x + (station.arrowOffsetX ?? 0) * zs - sideLabelGap + (station.labelOffsetX ?? 0) * zs;
      labelAnchor = 'end';
    } else if (station.labelSide === 'right') {
      const ly = (station.labelOffsetY ?? 0) * zs;
      if (station.timeTop) {
        tsY = arrowCY - sp + ly; nameY = arrowCY + ly; dataY = arrowCY + sp + ly;
      } else {
        nameY = arrowCY - sp + ly; dataY = arrowCY + ly; tsY = arrowCY + sp + ly;
      }
      labelX = x + (station.arrowOffsetX ?? 0) * zs + sideLabelGap + (station.labelOffsetX ?? 0) * zs;
      labelAnchor = station.centerLabels ? 'middle' : 'start';
    } else if (isBottom) {
      nameY = degY + sp; dataY = nameY + sp; tsY = dataY + sp;
      labelX = x + (station.labelOffsetX ?? 0) * zs;
      labelAnchor = 'middle';
    } else if (station.timeTop) {
      dataY = degY - sp; nameY = dataY - sp; tsY = nameY - sp;
      labelX = x + (station.labelOffsetX ?? 0) * zs;
      labelAnchor = 'middle';
    } else {
      tsY = degY - fDeg - degStackGap; dataY = tsY - sp; nameY = dataY - sp;
      labelX = x + (station.labelOffsetX ?? 0) * zs;
      labelAnchor = 'middle';
    }

    // Trend arrow and peak line. Time-on-top labels (Waimea etc.): peak on top,
    // trend arrow, then the time. Bottom/side labels: trend arrow sits just left of
    // the time on the same row, and the peak goes under the time.
    const extraGap = 11 * zs;
    const stackYs = [nameY, dataY, tsY];
    const stackedAbove = !station.labelSide && !isBottom;
    let nextAbove = Math.min(...stackYs);
    let nextBelow = Math.max(...stackYs);
    const extraYs: number[] = [];
    const extraInline: boolean[] = [];
    for (const e of extras) {
      if (e.kind === 'trend' && (!stackedAbove || station.peakBelowDot) && ts) { extraYs.push(tsY); extraInline.push(true); continue; }
      if (e.kind === 'peak' && station.peakBelowDot) {
        // No room above (NW buoy at the top edge): put the peak just under the dot.
        extraYs.push(Math.max(y, arrowCY + arrowLen / 2) + 12 * zs);
      } else if (stackedAbove) { nextAbove -= extraGap; extraYs.push(nextAbove); }
      else { nextBelow += extraGap; extraYs.push(nextBelow); }
      extraInline.push(false);
    }
    const allYs = [nameY, dataY, tsY, degY, arrowCY - arrowLen / 2, arrowCY + arrowLen / 2, y, ...extraYs];
    const minY = Math.min(...allYs) - 4;
    const maxY = Math.max(...allYs) + 4;
    const labelW = Math.max(station.name.length * fName, `${hStr} ${pStr}`.length * fData) * 0.6 + 8;
    const labelMinX = labelAnchor === 'end' ? labelX - labelW : labelAnchor === 'start' ? labelX : labelX - labelW / 2;
    const hitX = Math.min(labelMinX, x - 12);
    const hitW = Math.max(labelMinX + labelW, x + 12) - hitX;

    const itemOffset = (key: MovableBuoyItem) => buoyLabelOffsets[station.id]?.[key] ?? { x: 0, y: 0 };
    const off = (b: Box, key: MovableBuoyItem): Box => {
      const o = itemOffset(key);
      return { x0: b.x0 + o.x, y0: b.y0 + o.y, x1: b.x1 + o.x, y1: b.y1 + o.y };
    };
    const arrowX = x + (station.arrowOffsetX ?? 0) * zs;
    const degX = (station.centerDegree ? arrowX : station.labelSide ? labelX : arrowX) + (station.degOffsetX ?? 0) * zs;
    const degAnchor = station.centerDegree || !station.labelSide ? 'middle' : labelAnchor;
    const timeX = (station.centerTime ? x : labelX) + (station.timeOffsetX ?? 0);
    const timeAnchor = station.centerTime ? 'middle' : labelAnchor;
    const titleText = station.name + (d?.projected ? ' ★' : '');
    const swellText = `${hStr} ${pStr}`;
    const showArrow = displayOptions.arrows && travelDeg !== null;
    const arrowPts = showArrow ? arrowPoints(arrowX, arrowCY, arrowLen, arrowWid, travelDeg!) : '';

    // Boxes for overlap avoidance: the dot and arrow stay put, the text moves.
    const fixed: Box[] = [{ x0: x - 3, y0: y - 3, x1: x + 3, y1: y + 3 }];
    if (showArrow) {
      // Sample along the arrow's axis (tail to tip), as wide as its head.
      const o = itemOffset('arrows');
      const rad = (travelDeg! * Math.PI) / 180;
      const hx = (Math.sin(rad) * arrowLen) / 2;
      const hy = (-Math.cos(rad) * arrowLen) / 2;
      fixed.push(...segmentBoxes(arrowX - hx + o.x, arrowCY - hy + o.y, arrowX + hx + o.x, arrowCY + hy + o.y, Math.max(arrowWid * 0.6, 4)));
    }
    // The degree label moves on its own, so it can step clear of its own text.
    // Bottom labels keep the degree in their stack (arrow → degrees → name), so it
    // moves with the text instead of jumping around it.
    const degWithGroup = isBottom && !station.labelSide;
    const degBox: Box[] = displayOptions.degrees && dirLabel ? [off(textBox(degX, degY, dirLabel, fDeg, degAnchor), 'degrees')] : [];
    const degree: Box[] = degWithGroup ? [] : degBox;
    const movable: Box[] = [];
    if (displayOptions.title) movable.push(off(textBox(labelX, nameY, titleText, fName, labelAnchor), 'title'));
    if (displayOptions.swell) movable.push(off(textBox(labelX, dataY, swellText, fData, labelAnchor), 'swell'));
    if (displayOptions.time && ts) movable.push(off(textBox(timeX, tsY, ts, fTs, timeAnchor), 'time'));
    if (degWithGroup) movable.push(...degBox);
    const tsW = ts.length * fTs * 0.6;
    const tsLeft = timeAnchor === 'middle' ? timeX - tsW / 2 : timeAnchor === 'end' ? timeX - tsW : timeX;
    extras.forEach((e, i) => {
      if (extraInline[i]) movable.push(off({ x0: tsLeft - 14, y0: tsY - 9, x1: tsLeft - 2, y1: tsY + 1 }, 'time'));
      else movable.push(off(textBox(timeX, extraYs[i], e.kind === 'peak' ? e.text : '  ', fTs, timeAnchor), 'time'));
    });

    return {
      station, x, y, d, dirLabel, ts, fName, fData, fTs, fDeg, degY, nameY, dataY, tsY, labelX, labelAnchor,
      minY, maxY, labelMinX, hitX, hitW, degX, degAnchor, timeX, timeAnchor, titleText, swellText,
      showArrow, arrowPts, itemOffset, fixed, movable, degree, extras, extraYs, extraInline, tsLeft, degWithGroup,
    };
  };
  type StationLayout = ReturnType<typeof layoutStation>;

  const renderStation = (L: StationLayout, nudge: Nudge, degNudge: Nudge) => {
    const {
      station, x, y, dirLabel, ts, fName, fData, fTs, fDeg, degY, nameY, dataY, tsY, labelX, labelAnchor,
      minY, maxY, labelMinX, hitX, hitW, degX, degAnchor, timeX, timeAnchor, titleText, swellText,
      showArrow, arrowPts, itemOffset, extras, extraYs, extraInline, tsLeft, degWithGroup,
    } = L;
    const isEditing = editBuoyId === station.id;
    const at = (key: MovableBuoyItem) => `translate(${itemOffset(key).x + nudge.dx},${itemOffset(key).y + nudge.dy})`;
    const dn = degWithGroup ? nudge : degNudge;
    const atDeg = `translate(${itemOffset('degrees').x + dn.dx},${itemOffset('degrees').y + dn.dy})`;

    return (
      <G
        key={station.id}
        onPress={() => {
          if (longPressedBuoyId.current === station.id) {
            longPressedBuoyId.current = null;
            return;
          }
          const taps = tapState.current;
          if (taps.timer && taps.id !== station.id) clearTimeout(taps.timer);
          taps.id = station.id;
          taps.count += 1;
          if (taps.timer) clearTimeout(taps.timer);
          if (taps.count >= 3) {
            taps.count = 0; taps.id = null; taps.timer = null;
            onBuoyTripleTap?.(station.id);
          } else {
            taps.timer = setTimeout(() => {
              if (tapState.current.count === 1) onBuoyPress?.(station.id);
              tapState.current = { id: null, count: 0, timer: null };
            }, 330);
          }
        }}
        onLongPress={() => {
          longPressedBuoyId.current = station.id;
          onBuoyLongPress?.(station.id);
        }}
        delayLongPress={450}
      >
        <Rect x={hitX} y={minY} width={hitW} height={maxY - minY} fill="transparent" />
        {/* Each visible item moves independently; hidden items keep their saved positions. */}
        <G>
          {displayOptions.degrees && dirLabel ? (
            <SvgText transform={atDeg} x={degX} y={degY} fontSize={fDeg} fontFamily="Courier" fill={theme.accent} textAnchor={degAnchor}>
              {dirLabel}
            </SvgText>
          ) : null}
          {showArrow && (
            <Polygon transform={`translate(${itemOffset('arrows').x},${itemOffset('arrows').y})`} points={arrowPts} fill={theme.accent} />
          )}
          {displayOptions.title ? <SvgText transform={at('title')} x={labelX} y={nameY} fontSize={fName} fontFamily="Courier" fontWeight="bold" fill={theme.accent} textAnchor={labelAnchor}>{titleText}</SvgText> : null}
          {displayOptions.swell ? <SvgText transform={at('swell')} x={labelX} y={dataY} fontSize={fData} fontFamily="Courier" fill={theme.accent} textAnchor={labelAnchor}>{swellText}</SvgText> : null}
          {displayOptions.time ? <SvgText transform={at('time')} x={timeX} y={tsY} fontSize={fTs} fontFamily="Courier" fill={theme.muted} textAnchor={timeAnchor}>{ts}</SvgText> : null}
          {extras.map((e, i) => {
            const ty = extraYs[i];
            if (e.kind === 'peak') {
              return <SvgText key={`peak-${i}`} transform={at('time')} x={timeX} y={ty} fontSize={fTs} fontFamily="Courier" fill={theme.muted} textAnchor={timeAnchor}>{e.text}</SvgText>;
            }
            // Trend: a colored arrow only (green up, red down, muted sideways for holding).
            const color = e.color ?? theme.muted;
            const r = 5;
            const cx = extraInline[i] ? tsLeft - 8 : timeAnchor === 'middle' ? timeX : timeAnchor === 'end' ? timeX - r : timeX + r;
            const cy = ty - 3.5;
            const tri = e.trend === 'up' ? `${cx},${cy - r} ${cx + r},${cy + r * 0.8} ${cx - r},${cy + r * 0.8}`
              : e.trend === 'down' ? `${cx},${cy + r} ${cx + r},${cy - r * 0.8} ${cx - r},${cy - r * 0.8}`
              : `${cx + r},${cy} ${cx - r * 0.8},${cy - r} ${cx - r * 0.8},${cy + r}`;
            return <Polygon key={`trend-${i}`} transform={at('time')} points={tri} fill={color} />;
          })}
          {isEditing && (
            <Rect
              x={labelMinX - 3}
              y={minY}
              width={hitW + 6}
              height={maxY - minY}
              stroke={theme.accent}
              strokeWidth={1}
              strokeDasharray="4 3"
              fill="none"
              rx={3}
            />
          )}
        </G>
        {/* Dot stays pinned to geographic coordinates */}
        <Circle cx={x} cy={y} r={isEditing ? 4 : 2.55} fill={theme.accent} opacity={isEditing ? 0.5 : 1} />
      </G>
    );
  };

  // Buoy layouts in zoom-1 map space, then nudge any text that would sit on
  // another buoy's dot, arrow or text. Skipped while a buoy is being edited
  // so dragged labels go exactly where they're put.
  const stationLayouts = tidePick ? [] : nearshoreStations.map(layoutStation);
  // Names and readings are placed first; degree labels then fit around them.
  const groups: LabelGroup[] = [
    ...stationLayouts.map(L => ({ id: L.station.id, fixed: L.fixed, movable: L.movable })),
    ...stationLayouts.map(L => ({ id: `${L.station.id}:deg`, fixed: [], movable: L.degree })),
  ];
  const nudges: Record<string, Nudge> = editBuoyId
    ? {}
    : resolveOverlaps(groups, {
        bounds: { x0: 2, y0: 2, x1: width - 2, y1: height - 2 },
        previous: lastNudges.current,
      });
  lastNudges.current = nudges;

  // Picker layers: laid out at the picker's opening view, then scaled to the
  // current pinch/pan so they move as one image.
  const R = pickRef ?? view;
  const pk = zoom / R.zoom;
  const pickT = `translate(${tx - R.tx * pk}, ${ty - R.ty * pk}) scale(${pk})`;

  // The island view's dots and labels: laid out once per island and reading,
  // not on every pinch frame.
  const pickIslandLayer = useMemo(() => {
            if (!tidePick || !pickIsland) return null;

            const toScreen = (lon: number, lat: number): [number, number] => {
              const [bx, by] = projectCoast(lon, lat);
              return [bx * R.zoom + R.tx, by * R.zoom + R.ty];
            };
            const rings = Object.values(ISLAND_COAST).map(r => r.map(([lo, la]) => toScreen(lo, la)));
            const ownRing = (ISLAND_COAST[pickIsland] ?? []).map(([lo, la]) => toScreen(lo, la));
            const boxes = rings.map(r => {
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
              return { x0, y0, x1, y1 };
            });
            const onLand = (x: number, y: number) => rings.some((r, i) => {
              const B = boxes[i];
              return x >= B.x0 && x <= B.x1 && y >= B.y0 && y <= B.y1 && pointInRing(r, x, y);
            });
            // Gauges placed first so they get the best spots.
            const sts = tidePick.stations.filter(st => st.island === pickIsland)
              .sort((p, q) => Number(!!p.predicted) - Number(!!q.predicted));
            const reading = (st: HawaiiStation) => {
              const g = gaugeNow[st.id];
              const kind = st.predicted ? 'PREDICTED' : 'GAUGE';
              if (g === undefined) return `${kind} …`;
              if (g === null) return `${kind} --`;
              // A prediction is for right now; a gauge shows when it last measured.
              if (st.predicted) return `${kind} ${g.ft.toFixed(1)}FT`;
              const [hh, mm] = g.time.split(':').map(Number);
              const t = isNaN(hh) ? '' : ` ${hh % 12 || 12}:${String(mm).padStart(2, '0')}${hh >= 12 ? 'P' : 'A'}`;
              return `${kind} ${g.ft.toFixed(1)}FT${t}`;
            };
            const bounds: Box = { x0: 4, y0: 80, x1: width - 4, y1: height - 4 };
            const dots = sts.map(st => {
              // NOAA's position, put on the nearest point of the coastline.
              const [px, py] = toScreen(st.lon, st.lat);
              let x = px, y = py, bd = Infinity;
              for (let k = 0; k < ownRing.length; k++) {
                const [ax, ay] = ownRing[k];
                const [cx, cy] = ownRing[(k + 1) % ownRing.length];
                const vx = cx - ax, vy = cy - ay;
                const l2 = vx * vx + vy * vy;
                const u = l2 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
                const qx = ax + u * vx, qy = ay + u * vy;
                const dd = (qx - px) ** 2 + (qy - py) ** 2;
                if (dd < bd) { bd = dd; x = qx; y = qy; }
              }
              return { st, x, y };
            });
            const placed: Box[] = dots.map(d => ({ x0: d.x - 9, y0: d.y - 9, x1: d.x + 9, y1: d.y + 9 }));
            // Each label tries spots all around its dot and takes the one that
            // stays in open water, clear of other labels and dots.
            const layouts = dots.map((d, idx) => {
              let best: { cost: number; anchor: 'start' | 'middle' | 'end'; lx: number; ly: number; lines: Box[] } | null = null;
              for (const dist of [14, 26, 42, 62, 90]) {
                for (let k = 0; k < 16; k++) {
                  const ang = (k / 16) * 2 * Math.PI;
                  const ux = Math.cos(ang), uy = Math.sin(ang);
                  const anchor: 'start' | 'middle' | 'end' = ux > 0.35 ? 'start' : ux < -0.35 ? 'end' : 'middle';
                  const lx = d.x + ux * dist;
                  // Name baseline; the reading sits 15px below it.
                  const ly = uy < -0.35 ? d.y + uy * dist - 17 : uy > 0.35 ? d.y + uy * dist + 11 : d.y + uy * dist - 2;
                  const lines = [textBox(lx, ly, d.st.name, 13, anchor), textBox(lx, ly + 15, reading(d.st), 11, anchor)];
                  // Keep the text a little off the coastline, not just off land.
                  let land = 0;
                  for (const L of lines) {
                    const x0 = L.x0 - 6, x1 = L.x1 + 6, y0 = L.y0 - 5, y1 = L.y1 + 5;
                    for (let gx = 0; gx <= 10; gx++) for (let gy = 0; gy <= 3; gy++) {
                      if (onLand(x0 + ((x1 - x0) * gx) / 10, y0 + ((y1 - y0) * gy) / 3)) land++;
                    }
                  }
                  // The leader line from the dot shouldn't cross land either.
                  const all = lines.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));
                  const ex = Math.max(all.x0, Math.min(d.x, all.x1)), ey = Math.max(all.y0, Math.min(d.y, all.y1));
                  const segs = Math.max(1, Math.round(Math.hypot(ex - d.x, ey - d.y) / 6));
                  for (let k = 2; k <= segs; k++) {
                    if (onLand(d.x + ((ex - d.x) * k) / segs, d.y + ((ey - d.y) * k) / segs)) land += 2;
                  }
                  let over = 0;
                  placed.forEach((P, pi) => { if (pi !== idx) for (const L of lines) over += overlapArea(L, P, 4); });
                  let out = 0;
                  for (const L of lines) out += outsideArea(L, bounds);
                  const cost = land * 2000 + over * 30 + out * 300 + dist * 3;
                  if (!best || cost < best.cost) best = { cost, anchor, lx, ly, lines };
                }
              }
              best!.lines.forEach(L => placed.push(L));
              return { ...d, ...best! };
            });
            return layouts.map(L => {
              const sel = !tidePick.gpsMode && L.st.id === tidePick.selectedId;
              const box = L.lines.reduce((a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }));
              const pred = !!L.st.predicted;
              const far = Math.hypot((box.x0 + box.x1) / 2 - L.x, (box.y0 + box.y1) / 2 - L.y) > 50;
              const ex = Math.max(box.x0, Math.min(L.x, box.x1)), ey = Math.max(box.y0, Math.min(L.y, box.y1));
              return (
                <G key={L.st.id} onPress={() => tidePick.onSelect(L.st.id)}>
                  {far ? <Path d={`M ${L.x} ${L.y} L ${ex} ${ey}`} stroke={theme.accent} strokeWidth={0.9} opacity={0.6} /> : null}
                  <Circle cx={L.x} cy={L.y} r={20} fill="transparent" />
                  <Rect x={box.x0 - 8} y={box.y0 - 8} width={box.x1 - box.x0 + 16} height={box.y1 - box.y0 + 16} fill="transparent" />
                  {pred ? (
                    <Circle cx={L.x} cy={L.y} r={sel ? 7 : 5.5} fill={theme.background} stroke={theme.accent} strokeWidth={2} strokeDasharray={sel ? undefined : '2.5 2'} />
                  ) : (
                    <Circle cx={L.x} cy={L.y} r={sel ? 7.5 : 6} fill={theme.accent} />
                  )}
                  {sel ? <Circle cx={L.x} cy={L.y} r={2.5} fill={pred ? theme.accent : theme.background} /> : null}
                  <SvgText x={L.lx} y={L.ly} fontSize={13} fontFamily="Courier" fontWeight="bold" fill={theme.accent} textAnchor={L.anchor}>{L.st.name}</SvgText>
                  <SvgText x={L.lx} y={L.ly + 15} fontSize={11} fontFamily="Courier" fontStyle={pred ? 'italic' : 'normal'} fill={pred ? theme.muted : theme.accent} textAnchor={L.anchor}>{reading(L.st)}</SvgText>
                </G>
              );
            });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickIsland, pickRef, gaugeNow, tidePick?.selectedId, tidePick?.gpsMode, theme, width, height]);
  // Coastlines for the island view, built once per island.
  const pickCoast = useMemo(() => {
    if (!tidePick || !pickIsland) return null;
    return Object.entries(ISLAND_COAST).map(([name, ring]) => {
      const d = ring.map(([lo, la], k) => {
        const [bx, by] = projectCoast(lo, la);
        return `${k ? 'L' : 'M'} ${(bx * R.zoom + R.tx).toFixed(1)} ${(by * R.zoom + R.ty).toFixed(1)}`;
      }).join(' ');
      const own = name === pickIsland;
      return <Path key={`coast${name}`} d={d + ' Z'} stroke={theme.accent} strokeWidth={own ? 2.5 : 1.5} opacity={own ? 1 : 0.35} strokeLinejoin="round" fill="none" />;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickIsland, pickRef, theme]);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={{ width, height, backgroundColor: theme.background, overflow: 'hidden' }}
        onTouchStart={e => {
          if (!isHistorical || e.nativeEvent.touches.length !== 1) {
            closeSwipeStartY.current = null;
            return;
          }
          closeSwipeStartY.current = e.nativeEvent.touches[0].pageY;
          closeSwipeTriggered.current = false;
        }}
        onTouchMove={e => {
          if (!isHistorical || closeSwipeTriggered.current || closeSwipeStartY.current === null) return;
          if (e.nativeEvent.touches.length !== 1) return;
          const dy = e.nativeEvent.touches[0].pageY - closeSwipeStartY.current;
          if (dy >= 28) {
            closeSwipeTriggered.current = true;
            onSwipeDown?.();
          }
        }}
        onTouchEnd={() => {
          closeSwipeStartY.current = null;
          closeSwipeTriggered.current = false;
        }}
      >
        <Svg width={width} height={height}>
          {/* Island outlines: vector paths traced from the reference art, scaled
              live with zoom so they never pixelate */}
          {tidePick && pickIsland ? (
            // Zoomed on one island: its real coastline, neighbours faint.
            <G transform={pickT}>{pickCoast}</G>
          ) : (
            <G transform={`translate(${tx + offX * zoom}, ${ty + offY * zoom}) scale(${(zoom * mapW) / ISLAND_REF_W})`}>
              {ISLAND_PATHS.map((d, i) => (
                <Path key={i} d={d} fill={theme.accent} fillRule="evenodd" />
              ))}
            </G>
          )}
          {!tidePick && swellFronts.map(front => {
            const [a, b] = front.ends.map(pt => {
              const [bx, by] = projectBase(pt.lon, pt.lat);
              return [bx * zoom + tx, by * zoom + ty];
            });
            // Label where the line passes closest to the middle of the map.
            const vx = b[0] - a[0], vy = b[1] - a[1];
            const len2 = vx * vx + vy * vy || 1;
            const u = Math.max(0, Math.min(1, ((width / 2 - a[0]) * vx + (height / 2 - a[1]) * vy) / len2));
            const lx = a[0] + u * vx, ly = a[1] + u * vy;
            const onMap = lx > 24 && lx < width - 24 && ly > 12 && ly < height - 6;
            return (
              <G key={front.id}>
                <Path
                  d={`M ${a[0].toFixed(1)} ${a[1].toFixed(1)} L ${b[0].toFixed(1)} ${b[1].toFixed(1)}`}
                  stroke={theme.accent}
                  strokeWidth={2}
                  strokeDasharray="9 6"
                  strokeLinecap="round"
                  opacity={0.75}
                />
                {onMap ? (
                  <>
                    <SvgText x={lx} y={ly - 5} fontSize={10} fontFamily="Courier" fontWeight="bold" textAnchor="middle"
                      stroke={theme.background} strokeWidth={3} fill={theme.background}>{front.label}</SvgText>
                    <SvgText x={lx} y={ly - 5} fontSize={10} fontFamily="Courier" fontWeight="bold" textAnchor="middle"
                      fill={theme.accent}>{front.label}</SvgText>
                  </>
                ) : null}
              </G>
            );
          })}
          <G transform={`translate(${tx}, ${ty}) scale(${zoom})`}>
            {tidePick ? null : stationLayouts.map(L => renderStation(L, nudges[L.station.id] ?? { dx: 0, dy: 0 }, nudges[`${L.station.id}:deg`] ?? { dx: 0, dy: 0 }))}
          </G>
          <G transform={pickT}>
          {tidePick && !pickIsland && (() => {
            const isls = PICK_ISLANDS.filter(isl => tidePick.stations.some(st => st.island === isl.name)).map(isl => {
              const B = islandBase(isl.name);
              const bx0 = B.x0, by0 = B.y0, bx1 = B.x1, by1 = B.y1;
              const x0 = bx0 * R.zoom + R.tx, y0 = by0 * R.zoom + R.ty, x1 = bx1 * R.zoom + R.tx, y1 = by1 * R.zoom + R.ty;
              // Lanai's label goes beside it: above would sit on Molokai.
              return isl.labelLeft
                ? { isl, x0, y0, x1, y1, lx: x0 - 8, ly: (y0 + y1) / 2 + 5, anchor: 'end' as const }
                : { isl, x0, y0, x1, y1, lx: (x0 + x1) / 2, ly: y0 - 6, anchor: 'middle' as const };
            });
            const nudges = resolveOverlaps(
              isls.map(I => ({ id: I.isl.name, fixed: [], movable: [textBox(I.lx, I.ly, I.isl.label, 14, I.anchor, 2)] })),
              { bounds: { x0: 4, y0: 40, x1: width - 4, y1: height - 4 }, gap: 6 },
            );
            return isls.map(I => {
              const n = nudges[I.isl.name] ?? { dx: 0, dy: 0 };
              return (
                <G key={I.isl.name} onPress={() => setPickIsland(I.isl.name)}>
                  <Rect x={I.x0 - 8} y={I.y0 - 8} width={I.x1 - I.x0 + 16} height={I.y1 - I.y0 + 16} fill="transparent" />
                  <SvgText x={I.lx + n.dx} y={I.ly + n.dy} fontSize={14} letterSpacing={2} fontFamily="Courier" fontWeight="bold" fill={theme.accent} textAnchor={I.anchor}>{I.isl.label}</SvgText>
                </G>
              );
            });
          })()}
          </G>
          <G transform={pickT}>
          {pickIslandLayer}
          </G>
        </Svg>
        {tidePick ? (
          <View style={{ position: 'absolute', top: 6, left: 12, right: 12, flexDirection: 'row', justifyContent: 'space-between' }}>
            <Pressable onPress={tidePick.onGPS} style={{ borderWidth: 1, borderColor: theme.accent, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: tidePick.gpsMode ? theme.accentDim : theme.background }}>
              <Text style={{ color: theme.accent, fontFamily: 'Courier', fontWeight: '900', fontSize: 11, letterSpacing: 1 }}>{tidePick.locationName ? `◉ ${tidePick.locationName}` : 'CHOOSE LOCATION'}</Text>
            </Pressable>
            <Pressable onPress={tidePick.onClose} style={{ borderWidth: 1, borderColor: theme.accent, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: theme.background }}>
              <Text style={{ color: theme.accent, fontFamily: 'Courier', fontWeight: '900', fontSize: 11, letterSpacing: 1 }}>CLOSE</Text>
            </Pressable>
          </View>
        ) : null}
        {tidePick ? (
          // Switch islands here; the selected one is filled in.
          <View style={{ position: 'absolute', top: 42, left: 8, right: 8, flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: 6 }}>
            {PICK_ISLANDS.map(isl => {
              const on = isl.name === pickIsland;
              return (
                <Pressable key={isl.name} onPress={() => setPickIsland(isl.name)} hitSlop={6}
                  style={{ paddingHorizontal: 7, paddingVertical: 4, borderWidth: 1, borderColor: on ? theme.accent : theme.accentDim, backgroundColor: on ? theme.accent : theme.background }}>
                  <Text style={{ color: on ? theme.background : theme.accent, fontFamily: 'Courier', fontWeight: '900', fontSize: 10, letterSpacing: 1 }}>{isl.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

export default React.memo(HawaiiMap);
