import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { G, Polygon, Circle, Path, Rect, Text as SvgText } from 'react-native-svg';
import { MAP_BOUNDS, NearshoreStation } from '../constants/buoys';
import { LatLon } from '../utils/swells';
import { snapToCoast } from '../utils/snapToCoast';
import { HawaiiStation } from '../constants/hawaiiStations';
import { ISLAND_PATHS, ISLAND_REF_W } from '../constants/islandPaths';
import { BuoyReading } from '../hooks/useBuoyData';
import { formatHeight, formatPeriod, formatHawaiiTime, isOffline } from '../constants/formatters';
import { Theme } from '../constants/colors';
import { Box, LabelGroup, Nudge, resolveOverlaps, segmentBoxes, textBox } from '../utils/labelLayout';

// Reference image natural dimensions (island paths are traced in this space)
const IMG_W = 1500;
const IMG_H = 2100;

const MAX_ZOOM = 5;

// Tide-pick labels: [dx, dy] from the dot to the label anchor, plus text anchor.
// Hand-placed so crowded Maui stations fan out into open water.
const PICK_LABEL: Record<string, [number, number, 'start' | 'middle' | 'end']> = {
  nawiliwili: [4, 22, 'middle'], waianae: [-14, -16, 'end'], honolulu: [0, 24, 'middle'],
  lahaina: [-18, -20, 'end'], lanai: [-18, 16, 'end'], kahului: [-8, -36, 'middle'],
  hana: [14, 4, 'start'], kihei: [6, 30, 'middle'],
  kawaihae: [14, -6, 'start'], kona: [-14, 6, 'end'], hilo: [14, 5, 'start'],
};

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
  tidePick?: { stations: HawaiiStation[]; selectedId: string | null; onSelect: (id: string) => void; onGPS: () => void; onClose: () => void; gpsMode: boolean } | null;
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

function HawaiiMap({ width, height, nearshoreStations, nearshoreData, theme, swellFronts = [], displayOptions = { title: true, time: true, swell: true, degrees: true, arrows: true, dataSource: 'swell' }, onBuoyPress, onBuoyLongPress, onBuoyTripleTap, onSwipeUp, onSwipeDown, onSwipeLeft, onSwipeRight, isHistorical, historicalLoading, editBuoyId = null, buoyLabelOffsets = {}, onLabelDrag, tidePick = null }: Props) {
  const { lonMin, lonMax, latMin, latMax } = MAP_BOUNDS;

  // Zoom/pan happens inside the SVG (vector re-render) so everything stays
  // crisp at any zoom, unlike ScrollView zoom which magnifies the raster.
  const [view, setView] = useState<ViewTransform>({ zoom: 1, tx: 0, ty: 0 });
  const viewRef = useRef(view);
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
    const zc = Math.min(MAX_ZOOM, Math.max(1, z));
    return {
      zoom: zc,
      tx: Math.min(0, Math.max(width * (1 - zc), x)),
      ty: Math.min(0, Math.max(height * (1 - zc), y)),
    };
  };

  const picking = !!tidePick;
  const [previewId, setPreviewId] = useState<string | null>(null);
  useEffect(() => { if (!picking) setPreviewId(null); }, [picking]);
  useEffect(() => {
    if (!picking) { setView({ zoom: 1, tx: 0, ty: 0 }); return; }
    const z = 1.9;
    const [cx, cy] = projectBase(-157.35, 20.6);
    setView(clampView(z, width / 2 - cx * z, height / 2 - cy * z));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking]);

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
      const z = Math.min(MAX_ZOOM, Math.max(1, s.zoom * e.scale));
      const k = z / s.zoom;
      setView(clampView(z, e.focalX - (s.fx - s.tx) * k, e.focalY - (s.fy - s.ty) * k));
    })
    .onEnd(() => {
      if (viewRef.current.zoom < 1.02) setView({ zoom: 1, tx: 0, ty: 0 });
    });

  const doubleTap = Gesture.Tap()
    .runOnJS(true)
    .numberOfTaps(2)
    .onEnd(e => {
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
    const ts   = offline || isHistorical ? '' : formatHawaiiTime(d!.timestamp);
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

    const allYs = [nameY, dataY, tsY, degY, arrowCY - arrowLen / 2, arrowCY + arrowLen / 2, y];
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
    const degree: Box[] = displayOptions.degrees && dirLabel ? [off(textBox(degX, degY, dirLabel, fDeg, degAnchor), 'degrees')] : [];
    const movable: Box[] = [];
    if (displayOptions.title) movable.push(off(textBox(labelX, nameY, titleText, fName, labelAnchor), 'title'));
    if (displayOptions.swell) movable.push(off(textBox(labelX, dataY, swellText, fData, labelAnchor), 'swell'));
    if (displayOptions.time && ts) movable.push(off(textBox(timeX, tsY, ts, fTs, timeAnchor), 'time'));

    return {
      station, x, y, d, dirLabel, ts, fName, fData, fTs, fDeg, degY, nameY, dataY, tsY, labelX, labelAnchor,
      minY, maxY, labelMinX, hitX, hitW, degX, degAnchor, timeX, timeAnchor, titleText, swellText,
      showArrow, arrowPts, itemOffset, fixed, movable, degree,
    };
  };
  type StationLayout = ReturnType<typeof layoutStation>;

  const renderStation = (L: StationLayout, nudge: Nudge, degNudge: Nudge) => {
    const {
      station, x, y, dirLabel, ts, fName, fData, fTs, fDeg, degY, nameY, dataY, tsY, labelX, labelAnchor,
      minY, maxY, labelMinX, hitX, hitW, degX, degAnchor, timeX, timeAnchor, titleText, swellText,
      showArrow, arrowPts, itemOffset,
    } = L;
    const isEditing = editBuoyId === station.id;
    const at = (key: MovableBuoyItem) => `translate(${itemOffset(key).x + nudge.dx},${itemOffset(key).y + nudge.dy})`;
    const atDeg = `translate(${itemOffset('degrees').x + degNudge.dx},${itemOffset('degrees').y + degNudge.dy})`;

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

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={{ width, height, backgroundColor: theme.background }}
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
          <G transform={`translate(${tx + offX * zoom}, ${ty + offY * zoom}) scale(${(zoom * mapW) / ISLAND_REF_W})`}>
            {ISLAND_PATHS.map((d, i) => (
              <Path key={i} d={d} fill={theme.accent} fillRule="evenodd" />
            ))}
          </G>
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
          {tidePick && tidePick.stations.map(st => {
            const [rx, ry] = snapToCoast(st.island, st.lon, st.lat);
            const bx = offX + (rx / IMG_W) * mapW;
            const by = offY + (ry / IMG_H) * mapH;
            const x = bx * zoom + tx;
            const y = by * zoom + ty;
            const sel = (!tidePick.gpsMode && st.id === tidePick.selectedId) || st.id === previewId;
            const [dx, dy, anchor] = PICK_LABEL[st.id] ?? [14, 4, 'start'];
            const far = previewId === st.id && Math.hypot(dx, dy) > 20;
            const lx = x + dx + (anchor === 'start' ? 2 : anchor === 'end' ? -2 : 0);
            const ly = y + dy + 4;
            const text = { x: lx, y: ly, fontSize: 11, fontFamily: 'Courier', fontWeight: 'bold' as const, textAnchor: anchor };
            return (
              <G key={st.id} onPress={() => (previewId === st.id ? tidePick.onSelect(st.id) : setPreviewId(st.id))}>
                {far ? <Path d={`M ${x} ${y} L ${x + dx * 0.85} ${y + dy * 0.85 - (dy > 0 ? 0 : -3)}`} stroke={theme.accent} strokeWidth={0.9} opacity={0.7} /> : null}
                <Circle cx={x} cy={y} r={22} fill="transparent" />
                <Circle cx={x} cy={y} r={sel ? 6 : 4} fill={theme.accent} />
                {sel ? <Circle cx={x} cy={y} r={2} fill="#fff" /> : null}
                {previewId === st.id ? <SvgText {...text} fill={theme.background} stroke={theme.background} strokeWidth={4} strokeLinejoin="round">{st.name}</SvgText> : null}
                {previewId === st.id ? <SvgText {...text} fill={theme.accent}>{st.name}</SvgText> : null}
              </G>
            );
          })}
        </Svg>
        {tidePick ? (
          <View style={{ position: 'absolute', top: 6, left: 12, right: 12, flexDirection: 'row', justifyContent: 'space-between' }}>
            <Pressable onPress={tidePick.onGPS} style={{ borderWidth: 1, borderColor: theme.accent, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: tidePick.gpsMode ? theme.accentDim : 'transparent' }}>
              <Text style={{ color: theme.accent, fontFamily: 'Courier', fontWeight: '900', fontSize: 11, letterSpacing: 1 }}>MY LOCATION</Text>
            </Pressable>
            <Pressable onPress={tidePick.onClose} style={{ borderWidth: 1, borderColor: theme.accent, paddingHorizontal: 10, paddingVertical: 5 }}>
              <Text style={{ color: theme.accent, fontFamily: 'Courier', fontWeight: '900', fontSize: 11, letterSpacing: 1 }}>CLOSE</Text>
            </Pressable>
          </View>
        ) : null}
        {tidePick ? (
          <Text pointerEvents="none" style={{ position: 'absolute', top: 44, left: 0, right: 0, textAlign: 'center', color: theme.muted, fontFamily: 'Courier', fontSize: 10, letterSpacing: 1 }}>
            {previewId ? 'TAP AGAIN TO SELECT' : 'TAP A DOT TO SEE ITS NAME'}
          </Text>
        ) : null}
      </View>
    </GestureDetector>
  );
}

export default React.memo(HawaiiMap);
