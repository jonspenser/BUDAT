import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import {
  Switch,
  View,
  Text,
  StyleSheet,
  useWindowDimensions,
  SafeAreaView,
  ActivityIndicator,
  ScrollView,
  RefreshControl,
  Modal,
  TouchableOpacity,
  TouchableWithoutFeedback,
  Platform,
  Linking,
  Alert,
  Animated,
  Easing,
} from 'react-native';
import Svg, { Polygon, Circle, Path } from 'react-native-svg';
import { NEARSHORE_STATIONS } from '../constants/buoys';
import { isOffline, getCardinalDirection, formatHawaiiTime } from '../constants/formatters';
import { HAWAII_STATIONS } from '../constants/hawaiiStations';
import { useBuoyData, BuoyReading } from '../hooks/useBuoyData';
import { useTideData } from '../hooks/useTideData';
import { useWindData } from '../hooks/useWindData';
import { requestNotificationPermission } from '../hooks/useSwellAlerts';
import { registerSwellAlertTask } from '../tasks/swellAlertTask';
import { isPushSynced, syncPushAlerts } from '../hooks/usePushSync';
import {
  BuoyAlertConfig,
  defaultBuoyAlert,
  evaluateBuoyAlert,
  loadBuoyAlerts,
  saveBuoyAlerts,
  sendTestBuoyAlert,
} from '../hooks/useBuoyAlerts';
import { TideAlertConfig, defaultTideAlert, loadTideAlert, saveTideAlert, sendTestTideAlert } from '../hooks/useTideAlerts';
import { prefetchHistoricalHours, useHistoricalData } from '../hooks/useHistoricalData';
import { useTheme } from '../hooks/useTheme';
import { Theme } from '../constants/colors';
import { useSelectedStation } from '../hooks/useSelectedStation';
import { useGPSStation } from '../hooks/useGPSStation';
import { blendAt, predictHiLo, hawaiiToday } from '../utils/preciseTide';
import HawaiiMap, { BuoyDisplayOptions, swellTrend } from '../components/HawaiiMap';
import { router } from 'expo-router';
import { ISLANDS, IslandId } from '../constants/islands';
import { useHomeIsland } from '../hooks/useHomeIsland';
import { projectIslandBuoy, projectIslandHistory, peakLabels, nwSwellKey, peakClock, islandLagFromWaimeaH, nwToWaimeaH } from '../utils/swellUpdate';
import { revisedPeak } from '../utils/projectionLog';
import { ProjectionRecord, loadProjectionLog, saveProjectionLog, updateProjectionLog, correctionFor } from '../utils/projectionLog';
import BuoyReadingsPanel from '../components/BuoyReadingsPanel';
import { syncWidgetTideStation } from '../utils/widgetSync';
import HistoricalDateEntry, { HistoricalDate } from '../components/HistoricalDateEntry';
import TideChart from '../components/TideChart';

// Live window size, so layout follows resizing (e.g. full screen on Mac/iPad).
function useScreen() {
  const { width: SCREEN_W, height: SCREEN_H } = useWindowDimensions();
  // Give the map's southern buoy labels a little more vertical room. This moves
  // the map/tide boundary down toward the KAHULUI heading without moving labels.
  const TIDE_H = Math.floor(SCREEN_H * 0.38) - 24;
  return { SCREEN_W, SCREEN_H, TIDE_H };
}
const WIND_INFO_H = 180;
const WIND_ARROW = 40;
const MAP_DISPLAY_KEY = '@budat/map_display/v1';
const GPS_MODE_KEY = '@budat/gps_mode/v1';
const PRECISE_TIDE_KEY = '@budat/precise_tide/v1';
const PROJECT_OFFLINE_KEY = '@budat/project_offline/v1';
const DEFAULT_MAP_DISPLAY: BuoyDisplayOptions = { title: true, time: true, swell: true, degrees: true, arrows: true, dataSource: 'swell' };

function arrowPoints(cx: number, cy: number, size: number, travelDeg: number): string {
  const r = size * 0.42;
  const headW = size * 0.34;
  const headH = size * 0.40;
  const shaftW = size * 0.13;
  const pts: [number, number][] = [
    [0, -r],
    [headW / 2, -r + headH],
    [shaftW / 2, -r + headH],
    [shaftW / 2, r],
    [-shaftW / 2, r],
    [-shaftW / 2, -r + headH],
    [-headW / 2, -r + headH],
  ];
  const rad = (travelDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return pts.map(([px, py]) => `${cx + px * cos - py * sin},${cy + px * sin + py * cos}`).join(' ');
}

// ── FlipSwitch — console-panel toggle ────────────────────────────────────────
function FlipSwitch({ value, onToggle, label, theme }: { value: boolean; onToggle: () => void; label: string; theme: Theme }) {
  return (
    <TouchableOpacity onPress={onToggle} style={flipStyles.wrap} activeOpacity={0.75}>
      <View style={[flipStyles.body, { borderColor: value ? theme.accent : theme.accentDim, backgroundColor: theme.background }]}>
        <View style={[flipStyles.led, { backgroundColor: value ? theme.accent : 'transparent', borderColor: value ? theme.accent : theme.accentDim }]} />
        <View style={[flipStyles.track]}>
          <View style={[flipStyles.handle, { marginTop: value ? 0 : 'auto' as any, backgroundColor: value ? theme.accent : theme.accentDim }]} />
        </View>
        <View style={[flipStyles.groove, { backgroundColor: theme.accentDim, opacity: 0.3 }]} />
      </View>
      <Text style={[flipStyles.label, { color: value ? theme.accent : theme.muted }]} numberOfLines={2}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}
const flipStyles = StyleSheet.create({
  wrap: { alignItems: 'center', width: 58 },
  body: { width: 26, height: 52, borderWidth: 1.5, borderRadius: 5, padding: 4, alignItems: 'center', gap: 4 },
  led: { width: 7, height: 7, borderRadius: 3.5, borderWidth: 1 },
  track: { flex: 1, width: '100%', alignItems: 'center' },
  handle: { width: 14, height: 14, borderRadius: 2 },
  groove: { width: 2, height: 8, borderRadius: 1, marginBottom: 2 },
  label: { marginTop: 5, fontSize: 7, fontFamily: 'Courier', fontWeight: '800', letterSpacing: 0.3, textAlign: 'center' },
});

// ── SparklineDivider — header line that morphs into a sparkline ───────────────
// The full-width line is always visible (y=0, container=1px). When a buoy is
// selected the container expands downward and only the center GRAPH_W segment
// curves down into the sparkline while the side sections stay flat.
const SPARKLINE_DIVIDER_H = 54;
const SPARKLINE_BASE_W = 135;   // width the graph was centered on; left edge stays here
const SPARKLINE_GRAPH_W = 162;  // 135 * 1.2, extended to the right

function SparklineDivider({ buoyId, history, theme }: { buoyId: string | null; history: Record<string, { timestamp: Date; SwH?: number | null; WVHT?: number | null; SwP?: number | null; DPD?: number | null}[]>; theme: Theme }) {
  const { SCREEN_W } = useScreen();
  const [progress, setProgress] = React.useState(0);
  const [hours, setHours] = React.useState<12 | 24>(12);
  // Keeps the last buoy's data on screen while the graph slides back down.
  const [shownId, setShownId] = React.useState<string | null>(buoyId);
  const progressRef = React.useRef(0);
  const frameRef = React.useRef<ReturnType<typeof requestAnimationFrame> | null>(null);

  React.useEffect(() => {
    if (buoyId) setShownId(buoyId);
    const target = buoyId ? 1 : 0;
    const startP = progressRef.current;
    const startT = Date.now();
    const duration = 480;
    const tick = () => {
      const t = Math.min(1, (Date.now() - startT) / duration);
      const ease = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
      const p = startP + (target - startP) * ease;
      progressRef.current = p;
      setProgress(p);
      if (t < 1) frameRef.current = requestAnimationFrame(tick);
      else if (!buoyId) setShownId(null);
    };
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(tick);
    return () => { if (frameRef.current) cancelAnimationFrame(frameRef.current); };
  }, [buoyId]);

  const H = SPARKLINE_DIVIDER_H;

  // history is newest-first with ~10 min spacing, so select by time (not row
  // count) and place points by timestamp across the full 12h/24h window.
  const rows = shownId ? history[shownId] ?? [] : [];
  const windowMs = hours * 3600 * 1000;
  const endT = rows.length > 0 ? rows[0].timestamp.getTime() : 0;
  const startT = endT - windowMs;
  const readings = rows.filter(r => r.timestamp.getTime() >= startT).reverse();
  const timeX = (r: { timestamp: Date }) => (r.timestamp.getTime() - startT) / windowMs;
  const heights = readings
    .map(r => ({ x: timeX(r), v: ((r.SwH ?? r.WVHT) ?? 0) * 3.28084 }))
    .filter(pt => pt.v > 0);
  const maxV = heights.length > 0 ? Math.max(...heights.map(pt => pt.v)) : 1;

  const leftX = (SCREEN_W - SPARKLINE_BASE_W) / 2;
  const rightX = leftX + SPARKLINE_GRAPH_W;

  // The header line is the graph's baseline at y=H (bottom of the svg). The
  // center segment rises above it by progress, so a zero reading sits on the line.
  let pathD: string;
  if (heights.length > 1) {
    const dataParts = heights.map(pt => {
      const px = leftX + pt.x * SPARKLINE_GRAPH_W;
      const py = H - (pt.v / maxV) * (H - 8) * progress;
      return `L ${px.toFixed(1)} ${py.toFixed(1)}`;
    });
    pathD = `M 0 ${H} L ${leftX.toFixed(1)} ${H} ${dataParts.join(' ')} L ${rightX.toFixed(1)} ${H} L ${SCREEN_W} ${H}`;
  } else {
    pathD = `M 0 ${H} L ${SCREEN_W} ${H}`;
  }

  // Dotted line: swell period over the same time axis, scaled to its own max
  // and rising from the same baseline.
  const periods = readings
    .map(r => ({ x: timeX(r), p: (r.SwP ?? r.DPD) ?? 0 }))
    .filter(pt => pt.p > 0);
  const maxP = periods.length > 0 ? Math.max(...periods.map(pt => pt.p)) : 1;
  const periodD = periods.length > 1
    ? periods.map((pt, n) => {
        const px = leftX + pt.x * SPARKLINE_GRAPH_W;
        const py = H - (pt.p / maxP) * (H - 8) * progress;
        return `${n === 0 ? 'M' : 'L'} ${px.toFixed(1)} ${py.toFixed(1)}`;
      }).join(' ')
    : '';

  return (
    // Overlaps the header by H so the graph rises above the line without
    // adding layout height (net 1px, same as the collapsed line).
    <View pointerEvents="box-none" style={{ height: H + 1, marginTop: -H }}>
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, width: SCREEN_W, height: H + 1 }}>
        <Svg width={SCREEN_W} height={H + 1}>
          <Path
            d={pathD}
            fill="none"
            stroke={theme.accent}
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            opacity={0.55 + progress * 0.45}
          />
          {periodD ? (
            <Path
              d={periodD}
              fill="none"
              stroke={theme.accent}
              strokeWidth={1.5}
              strokeDasharray="1 3.5"
              strokeLinecap="round"
              opacity={progress}
            />
          ) : null}
        </Svg>
      </View>
      {shownId ? (
        <TouchableWithoutFeedback onLongPress={() => setHours(h => (h === 12 ? 24 : 12))} delayLongPress={450}>
          <View style={{ position: 'absolute', top: 0, left: leftX - 20, width: SPARKLINE_GRAPH_W + 40, height: H + 1 }}>
            <Text style={{ position: 'absolute', left: 0, right: 0, top: H - 14.7, textAlign: 'center', fontFamily: 'Courier', fontSize: 10.7, lineHeight: 14.7, color: theme.accent, opacity: progress }}>
              {hours}HR
            </Text>
          </View>
        </TouchableWithoutFeedback>
      ) : null}
    </View>
  );
}

// ── VintageTapeControls — below-map historical playback panel ─────────────────
function VintageTapeControls({
  playing, preloading, prepared, hour, hours, rate,
  onPlay, onRewind, onFastForward, onExit, onScrub, theme,
}: {
  playing: boolean; preloading: boolean; prepared: boolean; hour: number; hours: number; rate: number;
  onPlay: () => void; onRewind: () => void; onFastForward: () => void; onExit: () => void;
  onScrub: (h: number) => void; theme: Theme;
}) {
  const [barW, setBarW] = React.useState(0);
  const spinAnim = React.useRef(new Animated.Value(0)).current;
  const spinLoop = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    if (playing) {
      spinLoop.current = Animated.loop(Animated.timing(spinAnim, { toValue: 1, duration: 2200 / Math.max(1, Math.abs(rate)), easing: Easing.linear, useNativeDriver: true }));
      spinLoop.current.start();
    } else {
      spinLoop.current?.stop();
    }
    return () => spinLoop.current?.stop();
  }, [playing, rate, spinAnim]);

  const spin = spinAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const hh = String(Math.floor(hour)).padStart(2, '0');
  const mm = String(Math.round((hour % 1) * 60)).padStart(2, '0');

  if (!prepared) return null;

  return (
    <View style={[tapeStyles.panel, { backgroundColor: theme.background, borderColor: theme.accentDim }]}>
      {/* Left reel */}
      <View style={tapeStyles.reelSide}>
        <Animated.View style={[tapeStyles.reel, { borderColor: theme.accent, transform: [{ rotate: spin }] }]}>
          <View style={[tapeStyles.reelHub, { backgroundColor: theme.accent }]} />
          <View style={[tapeStyles.reelSpoke, { backgroundColor: theme.accent }]} />
          <View style={[tapeStyles.reelSpoke, { backgroundColor: theme.accent, transform: [{ rotate: '60deg' }] }]} />
          <View style={[tapeStyles.reelSpoke, { backgroundColor: theme.accent, transform: [{ rotate: '120deg' }] }]} />
        </Animated.View>
      </View>

      {/* Center: counter + transport + scrubber */}
      <View style={tapeStyles.center}>
        <View style={[tapeStyles.counter, { borderColor: theme.accentDim }]}>
          <Text style={[tapeStyles.counterText, { color: theme.accent }]}>{hh}:{mm}</Text>
          <Text style={[tapeStyles.counterLabel, { color: theme.muted }]}>
            {rate !== 1 ? `${rate < 0 ? '◀' : '▶'}${Math.abs(rate)}×` : preloading ? '···' : 'HIST'}
          </Text>
        </View>
        <View style={tapeStyles.transport}>
          <TouchableOpacity onPress={onRewind} style={[tapeStyles.tapeBtn, { borderColor: theme.accent }]}>
            <Text style={[tapeStyles.tapeBtnText, { color: theme.accent }]}>{'◀◀'}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onPlay} disabled={preloading} style={[tapeStyles.tapeBtnLarge, { borderColor: theme.accent, backgroundColor: playing ? theme.accent : 'transparent' }]}>
            <Text style={[tapeStyles.tapeBtnLargeText, { color: playing ? theme.background : theme.accent }]}>
              {preloading ? '···' : playing ? 'Ⅱ' : '▶'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onFastForward} style={[tapeStyles.tapeBtn, { borderColor: theme.accent }]}>
            <Text style={[tapeStyles.tapeBtnText, { color: theme.accent }]}>{'▶▶'}</Text>
          </TouchableOpacity>
        </View>
        {/* Scrubber / tape counter strip */}
        <View
          style={[tapeStyles.scrubTrack, { backgroundColor: theme.accentDim }]}
          onLayout={e => setBarW(e.nativeEvent.layout.width)}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={e => barW > 0 && onScrub(Math.round((e.nativeEvent.locationX / barW) * hours))}
          onResponderMove={e => barW > 0 && onScrub(Math.round((e.nativeEvent.locationX / barW) * hours))}
        >
          <View style={[tapeStyles.scrubFill, { width: `${Math.min(hour / Math.max(1, hours) * 100, 100)}%` as any, backgroundColor: theme.accent }]} />
          <View style={[tapeStyles.scrubHead, { left: `${Math.min(hour / Math.max(1, hours) * 100, 100)}%` as any, backgroundColor: theme.accent }]} />
        </View>
      </View>

      {/* Right reel + LIVE */}
      <View style={tapeStyles.reelSide}>
        <Animated.View style={[tapeStyles.reel, { borderColor: theme.accent, transform: [{ rotate: spin }] }]}>
          <View style={[tapeStyles.reelHub, { backgroundColor: theme.accent }]} />
          <View style={[tapeStyles.reelSpoke, { backgroundColor: theme.accent }]} />
          <View style={[tapeStyles.reelSpoke, { backgroundColor: theme.accent, transform: [{ rotate: '60deg' }] }]} />
          <View style={[tapeStyles.reelSpoke, { backgroundColor: theme.accent, transform: [{ rotate: '120deg' }] }]} />
        </Animated.View>
        <TouchableOpacity onPress={onExit} style={[tapeStyles.liveChip, { borderColor: theme.accent }]}>
          <Text style={[tapeStyles.liveChipText, { color: theme.accent }]}>LIVE</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}
const tapeStyles = StyleSheet.create({
  panel: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    gap: 6,
  },
  reelSide: { alignItems: 'center', gap: 6 },
  reel: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  reelHub: { width: 10, height: 10, borderRadius: 5, position: 'absolute' },
  reelSpoke: { position: 'absolute', width: 1.5, height: 20, borderRadius: 1 },
  center: { flex: 1, alignItems: 'center', gap: 6 },
  counter: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 10, paddingVertical: 3, alignItems: 'center' },
  counterText: { fontFamily: 'Courier', fontWeight: '900', fontSize: 18, letterSpacing: 2, lineHeight: 22 },
  counterLabel: { fontFamily: 'Courier', fontSize: 8, letterSpacing: 2 },
  transport: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tapeBtn: { width: 36, height: 36, borderWidth: 1.5, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  tapeBtnText: { fontFamily: 'System', fontWeight: '700', fontSize: 11 },
  tapeBtnLarge: { width: 50, height: 50, borderWidth: 2, borderRadius: 25, alignItems: 'center', justifyContent: 'center' },
  tapeBtnLargeText: { fontFamily: 'System', fontWeight: '900', fontSize: 18 },
  scrubTrack: { height: 6, width: '100%', borderRadius: 3, overflow: 'visible' },
  scrubFill: { height: '100%', borderRadius: 3 },
  scrubHead: { position: 'absolute', top: -3, width: 3, height: 12, borderRadius: 2, marginLeft: -1.5 },
  liveChip: { borderWidth: 1, borderRadius: 3, paddingHorizontal: 6, paddingVertical: 4 },
  liveChipText: { fontFamily: 'Courier', fontWeight: '900', fontSize: 9, letterSpacing: 1.5 },
});

// ── Sunrise / Sunset ─────────────────────────────────────────────────────────

/** Returns { riseMins, setMins } in minutes since midnight UTC for a given lat/lon/date.
 *  Uses NOAA solar algorithm (accurate to ~1 min). Returns null if no sunrise/set (polar). */
function sunriseSunsetUTC(lat: number, lon: number, date: Date): { riseMins: number; setMins: number } | null {
  const rad = Math.PI / 180;
  const JD = date.getTime() / 86400000 + 2440587.5;
  const n  = JD - 2451545.0;
  const L  = (280.46 + 0.9856474 * n) % 360;
  const g  = (357.528 + 0.9856003 * n) % 360;
  const lam = L + 1.915 * Math.sin(g * rad) + 0.020 * Math.sin(2 * g * rad);
  const eps = 23.439 - 0.0000004 * n;
  const sinDec = Math.sin(eps * rad) * Math.sin(lam * rad);
  const dec    = Math.asin(sinDec) / rad;
  const cosH   = (Math.cos(90.833 * rad) - sinDec * Math.sin(lat * rad))
               / (Math.cos(dec * rad) * Math.cos(lat * rad));
  if (cosH < -1 || cosH > 1) return null;          // midnight sun or polar night
  const H = Math.acos(cosH) / rad;
  const EqT = (L - lam) * 4;                       // approx equation of time (min)
  const noon = 720 - 4 * (lon) - EqT;              // solar noon in minutes UTC
  return {
    riseMins: noon - H * 4,
    setMins:  noon + H * 4,
  };
}

/** Format UTC-minutes-since-midnight to Hawaii (UTC-10) 12-hour time string */
function utcMinsToHawaii(utcMins: number): string {
  const hiMins = ((Math.round(utcMins) - 600) % 1440 + 1440) % 1440;
  const h24 = Math.floor(hiMins / 60);
  const mn  = hiMins % 60;
  const isPm = h24 >= 12;
  const h12  = h24 % 12 || 12;
  return `${h12}:${String(mn).padStart(2,'0')}${isPm ? 'p' : 'a'}`;
}

// Hawaii approximate center lat/lon (Oahu)
const HI_LAT = 20.9;
const HI_LON = -157.7;

// ── Historical mode ────────────────────────────────────────────────────────────
const MIN_HISTORICAL_YEAR = 2004;
const MAX_HISTORICAL_YEAR = new Date().getFullYear();

function formatHistoricalWatermark(d: HistoricalDate): string {
  const base = `${d.month}/${d.day}/${d.year}`;
  if (d.hour == null) return base;
  const isPm = d.hour >= 12;
  const h12 = d.hour % 12 || 12;
  return `${base} ${h12}${isPm ? 'p' : 'a'}`;
}

// ── Moon phase & rise ─────────────────────────────────────────────────────────

/** Returns phase 0–1 where 0=new, 0.5=full, using known new moon anchor. */
function moonPhase(date: Date): number {
  const knownNew = new Date('2000-01-06T18:14:00Z').getTime();
  const synodicMs = 29.53058867 * 24 * 3600 * 1000;
  return ((date.getTime() - knownNew) % synodicMs + synodicMs) % synodicMs / synodicMs;
}

/** Moon RA (deg) and Dec (deg) at a Julian Day — Meeus Ch. 47 simplified. */
function moonEquatorial(jde: number): { ra: number; dec: number } {
  const r = Math.PI / 180;
  const T = (jde - 2451545.0) / 36525;
  const L0 =  218.3164477 + 481267.88123421 * T;
  const M  =  134.9633964 + 477198.8675055  * T;
  const Ms =  357.5291092 +  35999.0502909  * T;
  const F  =   93.2720950 + 483202.0175233  * T;
  const D  =  297.8501921 + 445267.1114034  * T;
  const dL = (6288774 * Math.sin(M*r)
    + 1274027 * Math.sin((2*D - M)*r)
    +  658314 * Math.sin(2*D*r)
    +  213618 * Math.sin(2*M*r)
    -  185116 * Math.sin(Ms*r)
    -  114332 * Math.sin(2*F*r)) / 1e6;
  const dB = (5128122 * Math.sin(F*r)
    +  280602 * Math.sin((M+F)*r)
    +  277693 * Math.sin((M-F)*r)
    +  173237 * Math.sin((2*D-F)*r)) / 1e6;
  const lam  = (L0 + dL) * r;
  const beta = dB * r;
  const eps  = (23.4392911 - 0.013004167 * T) * r;
  const ra  = Math.atan2(Math.sin(lam)*Math.cos(eps) - Math.tan(beta)*Math.sin(eps), Math.cos(lam)) / r;
  const dec = Math.asin(Math.sin(beta)*Math.cos(eps) + Math.cos(beta)*Math.sin(eps)*Math.sin(lam)) / r;
  return { ra: (ra + 360) % 360, dec };
}

/** Moon altitude (deg) at a JDE for a lat/lon observer. */
function moonAltitude(jde: number, lat: number, lon: number): number {
  const r = Math.PI / 180;
  const { ra, dec } = moonEquatorial(jde);
  const T = (jde - 2451545.0) / 36525;
  const gst = ((280.46061837 + 360.98564736629 * (jde - 2451545.0) + 0.000387933 * T * T) % 360 + 360) % 360;
  const lst = (gst + lon + 360) % 360;
  const ha  = lst - ra;
  return Math.asin(
    Math.sin(lat*r)*Math.sin(dec*r) + Math.cos(lat*r)*Math.cos(dec*r)*Math.cos(ha*r)
  ) / r;
}

function moonAzimuth(jde: number, lat: number, lon: number): number {
  const r = Math.PI / 180;
  const { ra, dec } = moonEquatorial(jde);
  const T = (jde - 2451545.0) / 36525;
  const gst = ((280.46061837 + 360.98564736629 * (jde - 2451545.0) + 0.000387933 * T * T) % 360 + 360) % 360;
  const ha = ((gst + lon - ra + 540) % 360) - 180;
  const az = Math.atan2(Math.sin(ha * r), Math.cos(ha * r) * Math.sin(lat * r) - Math.tan(dec * r) * Math.cos(lat * r)) / r + 180;
  return (az + 360) % 360;
}

function sunRiseSetAzimuth(lat: number, date: Date): { rise: number; set: number } {
  const r = Math.PI / 180;
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const g = (357.528 + 0.9856003 * n) * r;
  const lam = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * r;
  const dec = Math.asin(Math.sin((23.439 - 0.0000004 * n) * r) * Math.sin(lam));
  const h = -0.833 * r;
  const az = Math.acos(Math.max(-1, Math.min(1, (Math.sin(dec) - Math.sin(lat * r) * Math.sin(h)) / (Math.cos(lat * r) * Math.cos(h))))) / r;
  return { rise: az, set: 360 - az };
}

/** Returns moonrise time in UTC minutes-since-midnight, or null if no rise today. */
function moonriseUTC(lat: number, lon: number, date: Date): number | null {
  const JD0 = Math.floor(date.getTime() / 86400000) * 86400000;
  const jd0 = JD0 / 86400000 + 2440587.5;
  const STEP = 0.5 / 24; // 30-min steps
  const HORIZON = -0.833;
  let prev = moonAltitude(jd0, lat, lon);
  for (let h = STEP; h <= 1; h += STEP) {
    const cur = moonAltitude(jd0 + h, lat, lon);
    if (prev < HORIZON && cur >= HORIZON) {
      const frac = (HORIZON - prev) / (cur - prev);
      return (h - STEP + frac * STEP) * 24 * 60; // UTC minutes
    }
    prev = cur;
  }
  return null;
}


/**
 * SVG moon disc: dark circle with an illuminated portion drawn via a path.
 * Phase 0=new (dark), 0.25=first quarter (right half lit), 0.5=full (all lit),
 * 0.75=last quarter (left half lit).
 */
function MoonDisc({ phase, size, color, dimColor }: { phase: number; size: number; color: string; dimColor: string }) {
  const r = size / 2;
  const cx = r;
  const cy = r;

  // Illumination fraction → terminator x-offset
  // angle of illumination: 0=new, π=full
  const angle = phase * 2 * Math.PI; // 0→2π
  // For waxing (0–0.5) right side lit, waning (0.5–1) left side lit
  const waxing = phase <= 0.5;
  const illum = waxing ? phase * 2 : (1 - phase) * 2; // 0→1 over each half

  // terminator is an ellipse with x-radius = r * |cos(illumination angle)|
  // when illum=0: terminator at center (half circle), illum=1: terminator at edge (full/new)
  const termR = r * Math.abs(1 - illum * 2); // 0 at quarter, r at new/full
  const termConcave = illum < 0.5; // crescent vs gibbous shape

  // Build the illuminated region path (always sweeps the lit half)
  // Top of circle: (cx, cy-r), bottom: (cx, cy+r)
  // Right semicircle arc: large-arc=0 sweep=1 (clockwise)
  // Left semicircle arc: large-arc=0 sweep=0 (counter-clockwise)

  let path: string;
  if (phase < 0.02 || phase > 0.98) {
    // New moon — no illumination
    path = '';
  } else if (phase > 0.48 && phase < 0.52) {
    // Full moon — full circle
    path = `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx} ${cy + r} A ${r} ${r} 0 1 1 ${cx} ${cy - r} Z`;
  } else {
    // Terminator ellipse x-radius
    const ex = r * Math.abs(Math.cos(angle));
    // Determine sweep direction for terminator arc (ellipse, vertical axis = r)
    // Waxing: lit side is right, terminator curves left for crescent, right for gibbous
    const termSweep = waxing ? (illum < 0.5 ? 0 : 1) : (illum < 0.5 ? 1 : 0);
    const litSweep  = waxing ? 1 : 0; // lit half arc direction

    path = [
      `M ${cx} ${cy - r}`,
      // Outer lit-half arc (semicircle on the lit side)
      `A ${r} ${r} 0 0 ${litSweep} ${cx} ${cy + r}`,
      // Terminator arc (ellipse) back to top
      `A ${ex} ${r} 0 0 ${termSweep} ${cx} ${cy - r}`,
      'Z',
    ].join(' ');
  }

  return (
    <Svg width={size} height={size}>
      {/* Dark disc */}
      <Circle cx={cx} cy={cy} r={r - 0.5} fill={dimColor} />
      {/* Illuminated portion */}
      {path ? <Path d={path} fill={color} /> : null}
      {/* Outer ring */}
      <Circle cx={cx} cy={cy} r={r - 0.5} fill="none" stroke={color} strokeWidth={0.8} strokeOpacity={0.4} />
    </Svg>
  );
}

// ── Sun icon ──────────────────────────────────────────────────────────────────

/** Half-sun on horizon with the shared arrow style pointing up (rise) or down (set) */
function SunHorizonIcon({ size, color, rising }: { size: number; color: string; rising: boolean }) {
  const cx    = size / 2;
  const hy    = size * 0.70;  // horizon y
  const r     = size * 0.26;  // sun radius
  const aSize = size * 0.28;  // arrow size
  const aCY   = size * 0.22;  // arrow center y — above sun, not touching

  const halfSun = `M ${cx - r},${hy} A ${r},${r} 0 0 1 ${cx + r},${hy}`;
  // 0° = points up, 180° = points down
  const arrowPts = arrowPoints(cx, aCY, aSize, rising ? 0 : 180);

  return (
    <Svg width={size} height={size}>
      <Path d={`M 2,${hy} L ${size - 2},${hy}`} stroke={color} strokeWidth={1.2} strokeOpacity={0.5} />
      <Path d={halfSun} stroke={color} strokeWidth={1.5} fill="none" />
      <Polygon points={arrowPts} fill={color} />
    </Svg>
  );
}

function GearIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.09a2 2 0 0 1 1 1.74v.5a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={12} r={3} fill="none" stroke={color} strokeWidth={2} />
    </Svg>
  );
}

function LocationPinIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 10.25A3.25 3.25 0 1 1 12 5.75a3.25 3.25 0 0 1 0 6.5Z"
        fill={color}
        fillRule="evenodd"
      />
    </Svg>
  );
}

interface WindTideBarProps {
  windData: ReturnType<typeof useWindData>['data'];
  tideStation: string;
  nowTideHeight: number | null;
  nowTideLabel: string;
  onStationPress: () => void;
  theme: Theme;
  dayOffset?: number;
  predictions?: import('../hooks/useTideData').TidePrediction[];
  gpsMode?: boolean;
}

function WindTideBar({ windData, tideStation, nowTideHeight, nowTideLabel, onStationPress, theme, dayOffset = 0, predictions = [], gpsMode = false }: WindTideBarProps) {
  const [azimuthDetail, setAzimuthDetail] = useState<'rise' | 'moon' | 'set' | null>(null);
  const dir = windData?.dir ?? null;
  const speed = windData?.speed ?? null;

  // Live countdown to next high/low tide
  const [countdown, setCountdown] = useState<string>('');
  const [nextTideLabel, setNextTideLabel] = useState<string>('');
  useEffect(() => {
    function tideStrToMs(t: string): number {
      const [datePart, timePart] = t.split(' ');
      const [y, mo, d] = datePart.split('-').map(Number);
      const [h, m] = (timePart ?? '00:00').split(':').map(Number);
      // Tide API returns HST (UTC-10), no DST
      return Date.UTC(y, mo - 1, d, h + 10, m);
    }
    function compute() {
      const now = Date.now();
      const future = predictions.filter(p => tideStrToMs(p.time) > now);
      if (future.length === 0) { setCountdown(''); setNextTideLabel(''); return; }
      const next = future[0];
      const diff = tideStrToMs(next.time) - now;
      const totalSec = Math.floor(diff / 1000);
      const h = Math.floor(totalSec / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const s = totalSec % 60;
      const label = next.type === 'H' ? 'HIGH' : 'LOW';
      const [, tp] = next.time.split(' ');
      const [th, tm] = tp.split(':').map(Number);
      const ampm = th >= 12 ? 'p' : 'a';
      const h12 = th % 12 || 12;
      const timeStr = `${h12}:${String(tm).padStart(2, '0')}${ampm}`;
      setNextTideLabel(`NEXT ${label} ${timeStr}`);
      if (totalSec <= 0) { setCountdown('NOW'); return; }
      if (h > 0) setCountdown(`${h}h ${m}m ${String(s).padStart(2, '0')}s`);
      else setCountdown(`${m}m ${String(s).padStart(2, '0')}s`);
    }
    compute();
    const id = setInterval(compute, 1000);
    return () => clearInterval(id);
  }, [predictions]);
  const travelDeg = dir !== null ? (dir + 180) % 360 : null;
  const kts = speed !== null ? `${Math.round(speed)}kt` : '--';

  const moonDate = new Date(Date.now() + dayOffset * 24 * 3600_000);
  const phase = moonPhase(moonDate);
  const moonRiseMins = moonriseUTC(HI_LAT, HI_LON, moonDate);
  const moonRiseLabel = moonRiseMins != null ? utcMinsToHawaii(moonRiseMins) : '--';

  const sun = sunriseSunsetUTC(HI_LAT, HI_LON, moonDate);
  const riseLabel = sun ? utcMinsToHawaii(sun.riseMins) : '--';
  const setLabel  = sun ? utcMinsToHawaii(sun.setMins)  : '--';
  const sunAzimuth = sunRiseSetAzimuth(HI_LAT, moonDate);
  const moonAzimuthLabel = moonRiseMins == null ? '--' : `${Math.round(moonAzimuth(Math.floor(moonDate.getTime() / 86400000) + 2440587.5 + moonRiseMins / 1440, HI_LAT, HI_LON))}°`;

  return (
    <View style={[windTideStyles.container, { backgroundColor: theme.background }]}>
      {/* Station name centered above */}
      <TouchableOpacity onPress={onStationPress} activeOpacity={0.6}>
        <View style={windTideStyles.titleRow}>
          {gpsMode && <LocationPinIcon size={15} color={theme.accent} />}
          <Text style={[windTideStyles.title, { color: theme.accent }]}>
            {tideStation} ›
          </Text>
        </View>
      </TouchableOpacity>
      {/* RISE | WIND | MOON | TIDE | SET */}
      <View style={windTideStyles.row}>
        <View style={windTideStyles.col}>
          <Text style={[windTideStyles.label, { color: '#2d6099' }]}>RISE</Text>
          <TouchableOpacity onPress={() => setAzimuthDetail(value => value === 'rise' ? null : 'rise')}><SunHorizonIcon size={WIND_ARROW} color={theme.accent} rising={true} /></TouchableOpacity>
          {azimuthDetail === 'rise' && <Text style={[windTideStyles.azimuth, { color: theme.accent }]}>{Math.round(sunAzimuth.rise)}°</Text>}
          <Text style={[windTideStyles.time, { color: '#2d6099' }]}>{riseLabel}</Text>
        </View>
        <View style={windTideStyles.col}>
          <Text style={[windTideStyles.label, { color: '#2d6099' }]}>WIND</Text>
          <Svg width={WIND_ARROW} height={WIND_ARROW}>
            {travelDeg !== null ? (
              <Polygon points={arrowPoints(WIND_ARROW / 2, WIND_ARROW / 2, WIND_ARROW, travelDeg)} fill={theme.accent} />
            ) : (
              <Circle cx={WIND_ARROW / 2} cy={WIND_ARROW / 2} r={6} fill={theme.muted} />
            )}
          </Svg>
          <Text style={[windTideStyles.time, { color: '#2d6099' }]}>{kts}</Text>
        </View>
        <View style={windTideStyles.col}>
          <Text style={[windTideStyles.label, { color: '#2d6099' }]}>MOON</Text>
          <TouchableOpacity onPress={() => setAzimuthDetail(value => value === 'moon' ? null : 'moon')}><MoonDisc phase={phase} size={WIND_ARROW} color={theme.accent} dimColor={theme.accentDim} /></TouchableOpacity>
          {azimuthDetail === 'moon' && <Text style={[windTideStyles.azimuth, { color: theme.accent }]}>{moonAzimuthLabel}</Text>}
          <Text style={[windTideStyles.time, { color: '#2d6099' }]}>{moonRiseLabel}</Text>
        </View>
        <View style={windTideStyles.col}>
          <Text style={[windTideStyles.label, { color: '#2d6099' }]}>TIDE</Text>
          <View style={{ height: WIND_ARROW, alignItems: 'center', justifyContent: 'center' }}>
            {nowTideHeight !== null
              ? <Text style={[windTideStyles.bigVal, { color: theme.accent }]} numberOfLines={1}>{nowTideHeight.toFixed(1)}ft</Text>
              : <Text style={[windTideStyles.bigVal, { color: theme.muted }]}>--</Text>
            }
          </View>
          {nowTideLabel ? <Text style={[windTideStyles.time, { color: '#2d6099' }]}>{nowTideLabel}</Text> : null}
        </View>
        <View style={windTideStyles.col}>
          <Text style={[windTideStyles.label, { color: '#2d6099' }]}>SET</Text>
          <TouchableOpacity onPress={() => setAzimuthDetail(value => value === 'set' ? null : 'set')}><SunHorizonIcon size={WIND_ARROW} color={theme.accent} rising={false} /></TouchableOpacity>
          {azimuthDetail === 'set' && <Text style={[windTideStyles.azimuth, { color: theme.accent }]}>{Math.round(sunAzimuth.set)}°</Text>}
          <Text style={[windTideStyles.time, { color: '#2d6099' }]}>{setLabel}</Text>
        </View>
      </View>
      {nextTideLabel && countdown ? (
        <View style={windTideStyles.countdownRow}>
          <Text style={[windTideStyles.countdownLabel, { color: theme.muted }]}>{nextTideLabel}</Text>
          <Text style={[windTideStyles.countdownTimer, { color: theme.accent }]}>{countdown}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── Station picker modal ───────────────────────────────────────────────────────

interface StationPickerProps {
  visible: boolean;
  current: string;
  gpsMode: boolean;
  onSelect: (id: string) => void;
  onSelectGPS: () => void;
  onClose: () => void;
  theme: Theme;
}

function StationPicker({ visible, current, gpsMode, onSelect, onSelectGPS, onClose, theme }: StationPickerProps) {
  const [island, setIsland] = useState<string | null>(null);
  useEffect(() => { if (!visible) setIsland(null); }, [visible]);
  const islands = ['KAUAI', 'OAHU', 'MAUI', 'LANAI', 'HAWAII'];
  const positions: Record<string, { left: `${number}%`; top: `${number}%` }> = {
    KAUAI: { left: '7%', top: '7%' }, OAHU: { left: '28%', top: '23%' },
    LANAI: { left: '46%', top: '52%' }, MAUI: { left: '57%', top: '43%' },
    HAWAII: { left: '73%', top: '68%' },
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={pickerStyles.backdrop} />
      </TouchableWithoutFeedback>
      <View style={[pickerStyles.sheet, { backgroundColor: theme.background }]}>
        <View style={[pickerStyles.handle, { backgroundColor: theme.accentDim }]} />
        <Text style={[pickerStyles.heading, { color: theme.accent }]}>{island ? `${island} STATIONS` : 'SELECT ISLAND'}</Text>
        <View style={[pickerStyles.divider, { backgroundColor: theme.accentDim }]} />
        {/* GPS / My Location option */}
        <TouchableOpacity
          style={[pickerStyles.row, gpsMode && { backgroundColor: theme.accentDim + '44' }]}
          onPress={() => { onSelectGPS(); onClose(); }}
          activeOpacity={0.7}
        >
          <View>
            <View style={pickerStyles.gpsNameRow}>
              <LocationPinIcon size={15} color={gpsMode ? theme.accent : theme.textPrimary} />
              <Text style={[pickerStyles.stationName, { color: gpsMode ? theme.accent : theme.textPrimary }]}>
                MY LOCATION
              </Text>
            </View>
            <Text style={[pickerStyles.stationIsland, { color: theme.muted }]}>NEAREST TIDE STATION</Text>
          </View>
          {gpsMode && <Text style={[pickerStyles.check, { color: theme.accent }]}>✓</Text>}
        </TouchableOpacity>
        <View style={[pickerStyles.divider, { backgroundColor: theme.accentDim }]} />
        {!island ? (
          <View style={[pickerStyles.islandMap, { borderColor: theme.accentDim }]}>
            {islands.map(name => (
              <TouchableOpacity key={name} style={[pickerStyles.islandButton, positions[name], { borderColor: theme.accent }]} onPress={() => setIsland(name)}>
                <Text style={[pickerStyles.islandButtonText, { color: theme.accent }]}>{name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : <>
          <TouchableOpacity style={pickerStyles.backRow} onPress={() => setIsland(null)}>
            <Text style={[pickerStyles.stationName, { color: theme.accent }]}>‹ ALL ISLANDS</Text>
          </TouchableOpacity>
        {HAWAII_STATIONS.filter(s => s.island.toUpperCase() === island).map(s => (
          <TouchableOpacity
            key={s.id}
            style={[pickerStyles.row, !gpsMode && s.id === current && { borderWidth: 3, borderColor: theme.accent }]}
            onPress={() => { onSelect(s.id); onClose(); }}
            activeOpacity={0.7}
          >
            <View>
              <Text style={[pickerStyles.stationName, { color: !gpsMode && s.id === current ? theme.accent : theme.textPrimary }]}>
                {s.name}
              </Text>
              <Text style={[pickerStyles.stationIsland, { color: theme.muted }]}>{s.island}{s.predicted ? ' · PREDICTED' : ' · GAUGE'}</Text>
            </View>
            {!gpsMode && s.id === current && (
              <Text style={[pickerStyles.check, { color: theme.accent }]}>✓</Text>
            )}
          </TouchableOpacity>
        ))}</>}
      </View>
    </Modal>
  );
}

const pickerStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    paddingHorizontal: 20,
    paddingBottom: 40,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
  },
  handle: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginTop: 10, marginBottom: 14 },
  heading: { fontFamily: 'Courier', fontWeight: '900', fontSize: 13, letterSpacing: 3, marginBottom: 10 },
  divider: { height: 1, opacity: 0.4, marginBottom: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 4 },
  islandMap: { height: 245, marginTop: 8, borderWidth: 1, borderRadius: 8, position: 'relative' },
  islandButton: { position: 'absolute', borderWidth: 1.5, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 7 },
  islandButtonText: { fontFamily: 'Courier', fontWeight: '900', fontSize: 10, letterSpacing: 1 },
  backRow: { paddingVertical: 12 },
  gpsNameRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  stationName: { fontFamily: 'Courier', fontWeight: '700', fontSize: 15, letterSpacing: 2 },
  stationIsland: { fontFamily: 'Courier', fontSize: 12, letterSpacing: 1, marginTop: 2 },
  check: { fontFamily: 'Courier', fontSize: 16 },
});

const windTideStyles = StyleSheet.create({
  azimuth: { position: 'absolute', top: 33, fontFamily: 'Courier', fontSize: 8, fontWeight: '900' },
  container: {
    alignItems: 'center',
    width: '100%',
    paddingTop: 10,
    paddingBottom: 8,
  },
  line: {
    height: 1,
    alignSelf: 'stretch',
    marginHorizontal: 50,
    opacity: 0.55,
    marginBottom: 20,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    marginBottom: 4,
  },
  title: {
    fontFamily: 'Courier',
    fontWeight: 'bold',
    fontSize: 13,
    letterSpacing: 3,
  },
  label: {
    fontFamily: 'Courier',
    fontWeight: 'bold',
    fontSize: 12,
    letterSpacing: 2,
    opacity: 1,
  },
  bigVal: {
    fontFamily: 'Courier',
    fontWeight: 'bold',
    fontSize: 17,
    letterSpacing: 1,
    marginTop: 2,
  },
  time: {
    fontFamily: 'Courier',
    fontWeight: '600',
    fontSize: 14,
    letterSpacing: 1,
    marginTop: 2,
  },
  tideInfo: {
    alignItems: 'center',
  },
  row: {
    flexDirection: 'row',
    marginTop: 10,
    gap: 18,
  },
  col: {
    alignItems: 'center',
  },
  countdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 6,
    marginBottom: 2,
  },
  countdownLabel: {
    fontFamily: 'Courier',
    fontSize: 11,
    letterSpacing: 1.5,
    fontWeight: '600',
  },
  countdownTimer: {
    fontFamily: 'Courier',
    fontSize: 13,
    letterSpacing: 1,
    fontWeight: '800',
  },
});

interface BuoyGridProps {
  nearshoreData: Record<string, BuoyReading | null>;
  nearshoreHistory: Record<string, BuoyReading[]>;
  graphBuoyIds: string[];
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  displayOptions: BuoyDisplayOptions;
  theme: Theme;
  onBuoyPress: (id: string) => void;
  onBuoyLongPress: (id: string) => void;
  onBuoyTripleTap: (id: string) => void;
  historicalMode?: boolean;
  controlsOpen?: boolean;
  historicalDate?: HistoricalDate;
  historicalLoading?: boolean;
  onHistoricalDateChange?: (date: HistoricalDate) => void;
  onSwipeUp?: () => void;
  onSwipeDown?: () => void;
  historicalPlaying?: boolean;
  historicalPreloading?: boolean;
  historicalPlaybackHour?: number;
  historicalPlaybackHours?: number;
  historicalPreloadProgress?: number;
  historicalPlaybackRate?: number;
  historicalPlaybackPrepared?: boolean;
  onToggleHistoricalPlay?: () => void;
  onHistoricalScrub?: (hour: number) => void;
  onHistoricalSpeedBack?: () => void;
  onHistoricalSpeedForward?: () => void;
  onExitHistorical?: () => void;
  editBuoyId?: string | null;
  buoyLabelOffsets?: Record<string, Partial<Record<'title' | 'time' | 'swell' | 'degrees' | 'arrows', { x: number; y: number }>>>;
  onLabelDrag?: (id: string, offsets: Partial<Record<'title' | 'time' | 'swell' | 'degrees' | 'arrows', { x: number; y: number }>>) => void;
  tidePick?: React.ComponentProps<typeof HawaiiMap>['tidePick'];
  homeIsland?: IslandId;
  peakTimes?: Record<string, { text: string; t: number | null }>;
}

const BuoyGrid = React.memo(function BuoyGrid({
  nearshoreData,
  nearshoreHistory,
  graphBuoyIds,
  onSwipeLeft,
  onSwipeRight,
  displayOptions,
  theme,
  onBuoyPress,
  onBuoyLongPress,
  onBuoyTripleTap,
  historicalMode,
  controlsOpen,
  historicalDate,
  historicalLoading,
  onHistoricalDateChange,
  onSwipeUp,
  onSwipeDown,
  historicalPlaying,
  historicalPreloading,
  historicalPlaybackHour = 0,
  historicalPlaybackHours = 48,
  historicalPreloadProgress = 0,
  historicalPlaybackRate = 1,
  historicalPlaybackPrepared = false,
  onToggleHistoricalPlay,
  onHistoricalScrub,
  onHistoricalSpeedBack,
  onHistoricalSpeedForward,
  onExitHistorical,
  editBuoyId,
  buoyLabelOffsets,
  onLabelDrag,
  tidePick,
  homeIsland,
  peakTimes,
}: BuoyGridProps) {
  const { SCREEN_W } = useScreen();
  const [mapH, setMapH] = useState(300);
  const guardedSwipeUp = useCallback(() => { if (!graphBuoyIds[0]) onSwipeUp?.(); }, [onSwipeUp, graphBuoyIds]);
  const guardedSwipeDown = useCallback(() => { onSwipeDown?.(); }, [onSwipeDown]);
  const mapLift = useRef(new Animated.Value(controlsOpen ? 1 : 0)).current;
  useEffect(() => {
    Animated.spring(mapLift, {
      toValue: controlsOpen ? 1 : 0,
      tension: 48,
      friction: 11,
      useNativeDriver: true,
    }).start();
  }, [controlsOpen, mapLift]);
  // The surrounding ScrollView can claim a vertical gesture before the map's
  // gesture handler reaches onEnd. Watch the bubbled touch stream as a fallback
  // and reveal the controls as soon as a clear one-finger upward swipe occurs.
  const swipeStartY = useRef<number | null>(null);
  const swipeTriggered = useRef(false);
  const [playheadWidth, setPlayheadWidth] = useState(0);
  const scrubPlayhead = useCallback((locationX: number) => {
    if (!historicalPlaybackPrepared || playheadWidth <= 0) return;
    const fraction = Math.max(0, Math.min(1, locationX / playheadWidth));
    onHistoricalScrub?.(Math.round(fraction * historicalPlaybackHours));
  }, [historicalPlaybackHours, historicalPlaybackPrepared, onHistoricalScrub, playheadWidth]);
  return (
    <View
      style={{ flex: 1, overflow: 'visible', backgroundColor: theme.background, zIndex: historicalMode ? 5 : 0 }}
      onLayout={e => setMapH(e.nativeEvent.layout.height)}
      onTouchStart={e => {
        if (e.nativeEvent.touches.length !== 1) {
          swipeStartY.current = null;
          return;
        }
        swipeStartY.current = e.nativeEvent.touches[0].pageY;
        swipeTriggered.current = false;
      }}
      onTouchMove={e => {
        if (swipeTriggered.current || swipeStartY.current === null) return;
        if (e.nativeEvent.touches.length !== 1) return;
        const dy = e.nativeEvent.touches[0].pageY - swipeStartY.current;
        if (!controlsOpen && dy <= -36) {
          swipeTriggered.current = true;
          guardedSwipeUp();
        }
      }}
      onTouchEnd={() => {
        swipeStartY.current = null;
        swipeTriggered.current = false;
      }}
    >
      <View
        style={[historicalStyles.clockwork, { backgroundColor: theme.background }]}
        pointerEvents={controlsOpen ? 'auto' : 'none'}
      >
        <HistoricalDateEntry
          date={historicalDate ?? { year: MAX_HISTORICAL_YEAR, month: 1, day: 1 }}
          minYear={MIN_HISTORICAL_YEAR}
          maxYear={MAX_HISTORICAL_YEAR}
          onDateChange={onHistoricalDateChange ?? (() => {})}
          theme={theme}
        />
      </View>
      <Animated.View
        style={[
          historicalStyles.mapPanel,
          {
            backgroundColor: theme.background,
            borderBottomColor: theme.accentDim,
            transform: [{
              translateY: mapLift.interpolate({ inputRange: [0, 1], outputRange: [0, -142] }),
            }],
          },
          controlsOpen && historicalStyles.openShadow,
        ]}
      >
        <HawaiiMap
          width={SCREEN_W}
          height={mapH}
          nearshoreStations={NEARSHORE_STATIONS}
          nearshoreData={nearshoreData}
          theme={theme}
          onSwipeLeft={onSwipeLeft}
          onSwipeRight={onSwipeRight}
          displayOptions={displayOptions}
          onBuoyPress={onBuoyPress}
          onBuoyLongPress={onBuoyLongPress}
          onBuoyTripleTap={onBuoyTripleTap}
          onSwipeUp={guardedSwipeUp}
          onSwipeDown={guardedSwipeDown}
          isHistorical={historicalMode}
          historicalLoading={historicalLoading}
          editBuoyId={editBuoyId}
          buoyLabelOffsets={buoyLabelOffsets}
          onLabelDrag={onLabelDrag}
          tidePick={tidePick}
          nearshoreHistory={nearshoreHistory}
          homeIsland={homeIsland}
          peakTimes={peakTimes}
        />
        {controlsOpen && (
          <View style={historicalStyles.watermarkWrap} pointerEvents="none">
            <Text style={[historicalStyles.watermark, { color: theme.accent }]}>
              {historicalDate ? formatHistoricalWatermark(historicalDate) : ''}
            </Text>
          </View>
        )}
      </Animated.View>
      {historicalMode && (
        <>
          {historicalPreloading || historicalLoading ? (
            <View style={[historicalStyles.loadingWrap, { bottom: controlsOpen ? 102 : -40 }]} pointerEvents="none">
              <Text style={[historicalStyles.loadingText, { color: theme.accent }]}>LOADING BUOYS</Text>
              <View style={[historicalStyles.loadingFrame, { borderColor: theme.accent }]}>
                {Array.from({ length: 12 }, (_, index) => (
                  <View
                    key={index}
                    style={[
                      historicalStyles.loadingBlock,
                      {
                        backgroundColor: index < Math.ceil(historicalPreloadProgress * 12)
                          ? theme.accent
                          : theme.accentDim,
                      },
                    ]}
                  />
                ))}
              </View>
            </View>
          ) : null}
          {historicalPlaybackPrepared && !historicalPreloading && (
            <View
              style={[historicalStyles.playheadStrip, { bottom: 8 }]}
              onLayout={event => setPlayheadWidth(event.nativeEvent.layout.width)}
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderGrant={event => scrubPlayhead(event.nativeEvent.locationX)}
              onResponderMove={event => scrubPlayhead(event.nativeEvent.locationX)}
            >
              <View style={[historicalStyles.playheadTrack, { backgroundColor: theme.accentDim }]} />
              <View
                style={[
                  historicalStyles.playheadLine,
                  { left: `${Math.min(historicalPlaybackHours, historicalPlaybackHour) / historicalPlaybackHours * 100}%`, backgroundColor: theme.accent },
                ]}
              />
            </View>
          )}
        </>
      )}
    </View>
  );
});

const historicalStyles = StyleSheet.create({
  clockwork: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 142,
    justifyContent: 'center',
    zIndex: 0,
  },
  mapPanel: {
    width: '100%',
    height: '100%',
    borderBottomWidth: 1,
    zIndex: 2,
  },
  openShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  loadingWrap: {
    position: 'absolute',
    left: 64,
    right: 64,
    height: 34,
    zIndex: 19,
    alignItems: 'center',
  },
  loadingText: {
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 9,
    letterSpacing: 2,
    marginBottom: 4,
  },
  loadingFrame: {
    width: '100%',
    height: 14,
    borderWidth: 2,
    padding: 2,
    flexDirection: 'row',
    gap: 2,
  },
  loadingBlock: { flex: 1, height: 6 },
  playheadStrip: {
    position: 'absolute',
    left: 12,
    right: 12,
    height: 24,
    zIndex: 19,
  },
  playheadTrack: {
    position: 'absolute',
    top: 11,
    left: 0,
    right: 0,
    height: 2,
    borderRadius: 1,
  },
  playheadLine: {
    position: 'absolute',
    top: 5,
    width: 2,
    height: 10,
    marginLeft: -1,
    borderRadius: 1,
  },
  transportRow: {
    position: 'absolute',
    bottom: 12,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    zIndex: 20,
  },
  watermarkWrap: {
    position: 'absolute',
    top: 6,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  watermark: {
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 34,
    letterSpacing: 4,
    opacity: 0.14,
  },
});


export default function HomeScreen() {
  const { SCREEN_W, TIDE_H } = useScreen();
  const { theme, mode: themeMode, setMode: setThemeMode } = useTheme();
  const [heldGraphBuoyId, setHeldGraphBuoyId] = useState<string | null>(null);

  // Tapping a buoy swaps the tide/conditions area for its recent readings.
  const [readingsBuoyId, setReadingsBuoyId] = useState<string | null>(null);
  const handleBuoyPress = useCallback((id: string) => {
    setReadingsBuoyId(current => (current === id ? null : id));
  }, []);

  const handleBuoyLongPress = useCallback((id: string) => {
    setHeldGraphBuoyId(current => current === id ? null : id);
  }, []);

  const handleBuoyTripleTap = useCallback((id: string) => {
    setEditBuoyId(current => current === id ? null : id);
  }, []);

  const handleLabelDrag = useCallback((id: string, offsets: Partial<Record<'title' | 'time' | 'swell' | 'degrees' | 'arrows', { x: number; y: number }>>) => {
    setBuoyLabelOffsets(prev => ({ ...prev, [id]: offsets }));
  }, []);

  // ── Wave data ──
  const nwBuoy    = useBuoyData('51001');
  const neBuoy    = useBuoyData('51000');
  const hanalei   = useBuoyData('51208');
  const waimeaBay = useBuoyData('51201');
  const pauwela   = useBuoyData('51205');
  const barberspt = useBuoyData('51212');
  const hilo      = useBuoyData('51206');
  const lanai     = useBuoyData('51213');
  const swBuoy    = useBuoyData('51002');
  const seBuoy    = useBuoyData('51004');

  // Memoized so the map/grid only re-render when a buoy's data actually
  // changes, not on every unrelated state update (theme tick, modal open, ...).
  const nearshoreData: Record<string, BuoyReading | null> = useMemo(() => ({
    '51001': nwBuoy.data,
    '51000': neBuoy.data,
    '51208': hanalei.data,
    '51201': waimeaBay.data,
    '51205': pauwela.data,
    '51212': barberspt.data,
    '51206': hilo.data,
    '51213': lanai.data,
    '51002': swBuoy.data,
    '51004': seBuoy.data,
  }), [nwBuoy.data, neBuoy.data, hanalei.data, waimeaBay.data, pauwela.data, barberspt.data, hilo.data, lanai.data, swBuoy.data, seBuoy.data]);
  const nearshoreHistory: Record<string, BuoyReading[]> = useMemo(() => ({
    '51001': nwBuoy.history,
    '51000': neBuoy.history,
    '51208': hanalei.history,
    '51201': waimeaBay.history,
    '51205': pauwela.history,
    '51212': barberspt.history,
    '51206': hilo.history,
    '51213': lanai.history,
    '51002': swBuoy.history,
    '51004': seBuoy.history,
  }), [nwBuoy.history, neBuoy.history, hanalei.history, waimeaBay.history, pauwela.history, barberspt.history, hilo.history, lanai.history, swBuoy.history, seBuoy.history]);


  // ── Historical mode ──
  const [historicalMode, setHistoricalMode] = useState(false);
  const [historicalControlsOpen, setHistoricalControlsOpen] = useState(false);
  const [historicalPlaying, setHistoricalPlaying] = useState(false);
  const [historicalPreloading, setHistoricalPreloading] = useState(false);
  const [historicalPreloadProgress, setHistoricalPreloadProgress] = useState(0);
  const [historicalPlaybackHour, setHistoricalPlaybackHour] = useState(0);
  const [historicalPlaybackRate, setHistoricalPlaybackRate] = useState(2);
  const [historicalPlaybackPrepared, setHistoricalPlaybackPrepared] = useState(false);
  const [historicalDays, setHistoricalDays] = useState(2);
  const [historicalTideMode, setHistoricalTideMode] = useState<'with-swell' | 'separate'>('with-swell');
  const [settingsVisible, setSettingsVisible] = useState(false);
  const { island: homeIsland, selectIsland, needsChoice: needsIslandChoice } = useHomeIsland();
  const [howToVisible, setHowToVisible] = useState(false);
  const [buoyAlerts, setBuoyAlerts] = useState<BuoyAlertConfig[]>([]);
  const [selectedAlertBuoyId, setSelectedAlertBuoyId] = useState(NEARSHORE_STATIONS[0].id);
  const [buoyAlertsLoaded, setBuoyAlertsLoaded] = useState(false);
  const [tideAlert, setTideAlert] = useState<TideAlertConfig>(defaultTideAlert);
  const [tideAlertLoaded, setTideAlertLoaded] = useState(false);
  const [mapDisplay, setMapDisplay] = useState<BuoyDisplayOptions>(DEFAULT_MAP_DISPLAY);
  const [buoyLabelOffsets, setBuoyLabelOffsets] = useState<Record<string, Partial<Record<'title' | 'time' | 'swell' | 'degrees' | 'arrows', { x: number; y: number }>>>>({});
  const [editBuoyId, setEditBuoyId] = useState<string | null>(null);
  const [mapDisplayLoaded, setMapDisplayLoaded] = useState(false);
  const historicalPlaybackHours = historicalDays * 24;
  const historicalPlaybackStartRef = useRef<HistoricalDate | null>(null);
  const historicalOpenDateRef = useRef<HistoricalDate | null>(null);
  const [historicalDate, setHistoricalDate] = useState<HistoricalDate>(() => {
    // Default: today's month/day in the most recent archived year
    const hiNow = new Date(Date.now() - 10 * 3600000);
    return { year: MAX_HISTORICAL_YEAR, month: hiNow.getUTCMonth() + 1, day: hiNow.getUTCDate() };
  });
  const [historicalQueryDate, setHistoricalQueryDate] = useState<HistoricalDate | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(MAP_DISPLAY_KEY)
      .then(raw => raw && setMapDisplay({ ...DEFAULT_MAP_DISPLAY, ...JSON.parse(raw) }))
      .catch(() => {})
      .finally(() => setMapDisplayLoaded(true));
  }, []);

  useEffect(() => {
    if (!mapDisplayLoaded) return;
    AsyncStorage.setItem(MAP_DISPLAY_KEY, JSON.stringify(mapDisplay)).catch(() => {});
  }, [mapDisplay, mapDisplayLoaded]);

  useEffect(() => {
    if (!historicalPlaying) return;
    const timer = setInterval(() => {
      setHistoricalPlaybackHour(current => {
        const direction = historicalPlaybackRate < 0 ? -1 : 1;
        const nextHour = Math.max(0, Math.min(historicalPlaybackHours, current + direction));
        if (nextHour === current) {
          setHistoricalPlaying(false);
          return current;
        }
        const start = historicalPlaybackStartRef.current;
        if (!start) return current;
        const nextDate = new Date(Date.UTC(
          start.year, start.month - 1, start.day, (start.hour ?? 0) + nextHour,
        ));
        const next: HistoricalDate = {
          year: nextDate.getUTCFullYear(),
          month: nextDate.getUTCMonth() + 1,
          day: nextDate.getUTCDate(),
          hour: nextDate.getUTCHours(),
        };
        if (next.year > MAX_HISTORICAL_YEAR) {
          setHistoricalPlaying(false);
          return current;
        }
        setHistoricalQueryDate(next);
        setHistoricalDate(next);
        if (nextHour === 0 || nextHour === historicalPlaybackHours) setHistoricalPlaying(false);
        return nextHour;
      });
    }, 500 / Math.abs(historicalPlaybackRate));
    return () => clearInterval(timer);
  }, [historicalPlaying, historicalPlaybackHours, historicalPlaybackRate]);
  const nearshoreIds = useMemo(() => NEARSHORE_STATIONS.map(s => s.id), []);
  const { data: historicalData, loading: historicalLoading, progress: historicalLoadProgress } =
    useHistoricalData(nearshoreIds, historicalMode ? historicalQueryDate : null);
  // Optional: offline island buoys (Hanalei, Pauwela, Hilo) show a projected
  // reading estimated from Waimea / the NW buoy (see projectIslandBuoy).
  const [projectOffline, setProjectOffline] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(PROJECT_OFFLINE_KEY).then(v => setProjectOffline(v === '1')).catch(() => {});
  }, []);
  const toggleProjectOffline = useCallback(() => {
    setProjectOffline(cur => {
      AsyncStorage.setItem(PROJECT_OFFLINE_KEY, cur ? '0' : '1').catch(() => {});
      return !cur;
    });
  }, []);
  const liveNearshoreData = useMemo(() => {
    if (!projectOffline) return nearshoreData;
    const out = { ...nearshoreData };
    for (const id of ['51208', '51205', '51206']) {
      const r = out[id];
      if (r && !isOffline(r.timestamp)) continue;
      const est = projectIslandBuoy(id, nearshoreHistory, ISLANDS);
      if (est) out[id] = est;
    }
    return out;
  }, [projectOffline, nearshoreData, nearshoreHistory]);
  const liveNearshoreHistory = useMemo(() => {
    if (!projectOffline) return nearshoreHistory;
    const out = { ...nearshoreHistory };
    for (const id of ['51208', '51205', '51206']) {
      if (liveNearshoreData[id]?.projected) out[id] = projectIslandHistory(id, nearshoreHistory, ISLANDS);
    }
    return out;
  }, [projectOffline, nearshoreHistory, liveNearshoreData]);
  // Projected peak time for each buoy (same logic as the ▶ UPDATE screen), shifted by
  // what BUDAT has learned from past misses (utils/projectionLog.ts).
  const [projLog, setProjLog] = useState<ProjectionRecord[] | null>(null);
  useEffect(() => { loadProjectionLog().then(setProjLog); }, []);
  const swellKey = useMemo(() => nwSwellKey(nearshoreHistory), [nearshoreHistory]);
  useEffect(() => {
    if (!projLog) return;
    const raw = peakLabels(nearshoreHistory, ISLANDS);
    const { log, changed } = updateProjectionLog(projLog, raw, swellKey?.key ?? null, Date.now(), swellKey?.sector);
    if (changed) { setProjLog(log); saveProjectionLog(log); }
  }, [nearshoreHistory, swellKey, projLog]);
  const peakTimes = useMemo(() => {
    const shiftH: Record<string, number> = {};
    if (projLog) for (const st of NEARSHORE_STATIONS) {
      const c = correctionFor(projLog, st.id, swellKey?.sector);
      if (c) shiftH[st.id] = c.hours;
    }
    const now = Date.now();
    const labels = peakLabels(nearshoreHistory, ISLANDS, now, shiftH);
    // Swell reaches the buoys in order: NW → Hanalei → Waimea → Pauwela → Hilo.
    // Only the first buoy that's still rising says PEAK NOW; each buoy after it
    // gets a time no earlier than the one before it plus the measured lag.
    const nwRows = nearshoreHistory['51001'];
    const last = (rows?: BuoyReading[]) => (rows?.length ? rows[rows.length - 1] : null);
    const nwLast = last(nwRows), wmLast = last(nearshoreHistory['51201']);
    const nwDir = nwLast ? (nwLast.SwD ?? nwLast.MWD) : null;
    // Lags scale with each source buoy's current period (slower, shorter-period swell late in a swell).
    const nwPer = nwLast ? (nwLast.SwP ?? nwLast.DPD) : null;
    const wmPer = wmLast ? (wmLast.SwP ?? wmLast.DPD) : null;
    const chain: [string, number][] = [
      ['51001', -nwToWaimeaH(nwDir, nwPer)],
      ['51208', islandLagFromWaimeaH('kauai', wmPer)],
      ['51201', 0],
      ['51205', islandLagFromWaimeaH('maui', wmPer)],
      ['51206', islandLagFromWaimeaH('bigisland', wmPer)],
    ];
    let prev = null as { t: number; lag: number } | null;
    let soonUsed = false;
    for (const [id, lag] of chain) {
      const L = labels[id];
      const rising = swellTrend(liveNearshoreHistory[id]) === 'up';
      const floor: number | null = prev ? prev.t + (lag - prev.lag) * 3600_000 : null;
      if (rising && L && (L.text.startsWith('PEAKED') || (L.t != null && L.t <= now + 30 * 60_000))) {
        if (!soonUsed) {
          // First buoy still rising past its projection: re-estimate from how its own
          // rise is leveling off. PEAK NOW only when that's within the next hour.
          soonUsed = true;
          const rev = revisedPeak(liveNearshoreHistory[id], now);
          const text = rev == null ? 'BUILDING' : rev <= now + 3600_000 ? 'PEAK NOW' : `PEAK ~${peakClock(rev, now)}`;
          labels[id] = { ...L, text, t: rev };
          prev = { t: rev ?? now + 2 * 3600_000, lag };
          continue;
        }
        const t = Math.max(floor ?? now + 3600_000, now + 3600_000);
        labels[id] = { ...L, text: `PEAK ~${peakClock(t, now)}`, t };
        prev = { t, lag };
        continue;
      }
      if (L && L.t != null) {
        if (floor != null && L.t < floor && L.kind !== 'past') {
          labels[id] = { ...L, text: `PEAK ~${peakClock(floor, now)}`, t: floor };
          prev = { t: floor, lag };
        } else prev = { t: L.t, lag };
      } else if (floor != null && soonUsed && !L) {
        prev = { t: floor, lag };
      }
    }
    // Map labels only say PEAK NOW (peak within about an hour) or PEAKED (seen in the
    // buoy's own readings, or a projected peak that has passed while it isn't rising). Projected times live on the ▶ UPDATE screen's PEAK CHECK.
    for (const [id, L] of Object.entries(labels)) {
      if (L.text === 'PEAK NOW') continue;
      if (L.kind === 'past' && !L.text.includes('~')) continue;
      const trendNow = swellTrend(liveNearshoreHistory[id]);
      if (L.t != null && Math.abs(L.t - now) <= 3600_000 && trendNow !== 'down') { labels[id] = { ...L, text: 'PEAK NOW' }; continue; }
      // A projected peak that's already behind us, and the buoy isn't rising: it peaked.
      if (L.t != null && L.t < now && trendNow !== 'up') { labels[id] = { ...L, text: 'PEAKED' }; continue; }
      delete labels[id];
    }
    delete labels['51001']; // NW label sits at the top edge; no room for a peak line
    // Offline island buoys only get a (projected) peak when projected readings are on.
    for (const id of ['51208', '51205', '51206']) {
      const r = liveNearshoreData[id];
      if (!r || (!r.projected && isOffline(r.timestamp))) delete labels[id];
    }
    return labels;
  }, [nearshoreHistory, liveNearshoreData, liveNearshoreHistory, projLog, swellKey]);
  const displayedNearshoreData = historicalMode && historicalQueryDate ? historicalData : liveNearshoreData;
  const selectedBuoyAlert = buoyAlerts.find(alert => alert.stationId === selectedAlertBuoyId)
    ?? defaultBuoyAlert(selectedAlertBuoyId);
  const updateSelectedBuoyAlert = useCallback((update: Partial<BuoyAlertConfig>) => {
    setBuoyAlerts(current => {
      const existing = current.find(alert => alert.stationId === selectedAlertBuoyId)
        ?? defaultBuoyAlert(selectedAlertBuoyId);
      return [...current.filter(alert => alert.stationId !== selectedAlertBuoyId), { ...existing, ...update, wasTriggered: false }];
    });
  }, [selectedAlertBuoyId]);

  useEffect(() => {
    loadBuoyAlerts()
      .then(alerts => setBuoyAlerts(alerts))
      .catch(error => {
        console.error('[buoy-alert] Failed to initialize alert configuration', { error });
      })
      .finally(() => setBuoyAlertsLoaded(true));
  }, []);

  useEffect(() => {
    if (!buoyAlertsLoaded) return;
    saveBuoyAlerts(buoyAlerts).catch(error => {
      console.error('[buoy-alert] Failed to save alert configuration', {
        stationIds: buoyAlerts.map(alert => alert.stationId),
        error,
      });
    });
    syncPushAlerts(buoyAlerts).catch(() => {});
    if (buoyAlerts.some(alert => alert.enabled)) {
      registerSwellAlertTask().catch(error => {
        console.error('[buoy-alert] Failed to register background alert task', {
          enabledStationIds: buoyAlerts.filter(alert => alert.enabled).map(alert => alert.stationId),
          error,
        });
      });
    }
  }, [buoyAlerts, buoyAlertsLoaded]);

  useEffect(() => {
    if (!buoyAlertsLoaded) return;
    isPushSynced().then(synced => {
      if (synced) return;
      buoyAlerts.filter(alert => alert.enabled).forEach(alert => {
      const rows = nearshoreHistory[alert.stationId] ?? [];
      if (!rows.length) return;
      evaluateBuoyAlert(alert, rows).then(triggered => {
        if (triggered === alert.wasTriggered) return;
        setBuoyAlerts(current => current.map(item => item.stationId === alert.stationId
          ? { ...item, wasTriggered: triggered }
          : item));
      }).catch(error => {
        console.warn('[buoy-alert] Failed to evaluate foreground alert', {
          stationId: alert.stationId,
          alert: {
            heightEnabled: alert.heightEnabled,
            periodEnabled: alert.periodEnabled,
            growthEnabled: alert.growthEnabled,
          },
          error,
        });
      });
      });
    }).catch(() => {});
  }, [buoyAlertsLoaded, nearshoreHistory]);


  // ── Station selection ──
  const { station: selectedStation, selectStation } = useSelectedStation();
  const [stationPickerVisible, setStationPickerVisible] = useState(false);
  const [tidePickMode, setTidePickMode] = useState(false);
  // My Location: only asks for permission when tapped. Reopens in it if the
  // user chose it before and permission is already granted.
  const [gpsMode, setGPSMode] = useState(false);
  const gpsTapped = useRef(false);
  useEffect(() => {
    AsyncStorage.getItem(GPS_MODE_KEY).then(async raw => {
      if (raw === '0') return;
      const { status } = await Location.getForegroundPermissionsAsync();
      if (status === 'granted') setGPSMode(true);
    }).catch(() => {});
  }, []);
  const chooseGPS = useCallback(() => {
    gpsTapped.current = true;
    setGPSMode(true);
    AsyncStorage.setItem(GPS_MODE_KEY, '1').catch(() => {});
  }, []);
  const chooseStationManually = useCallback(() => {
    setGPSMode(false);
    AsyncStorage.setItem(GPS_MODE_KEY, '0').catch(() => {});
  }, []);
  const { station: gpsStation, status: gpsStatus, coords: gpsCoords, beach: gpsBeach } = useGPSStation(gpsMode);
  const gpsPlaceName = gpsBeach?.name ?? null;
  const [preciseTide, setPreciseTide] = useState(false);
  const [preciseTideLoaded, setPreciseTideLoaded] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(PRECISE_TIDE_KEY)
      .then(raw => raw && setPreciseTide(raw === '1'))
      .catch(() => {})
      .finally(() => setPreciseTideLoaded(true));
  }, []);
  useEffect(() => {
    if (preciseTideLoaded) AsyncStorage.setItem(PRECISE_TIDE_KEY, preciseTide ? '1' : '0').catch(() => {});
  }, [preciseTide, preciseTideLoaded]);
  const activeStation = gpsMode && gpsStation ? gpsStation : selectedStation;
  useEffect(() => {
    if (gpsStatus !== 'denied' && gpsStatus !== 'error') return;
    setGPSMode(false);
    if (gpsTapped.current) {
      gpsTapped.current = false;
      if (gpsStatus === 'denied') {
        Alert.alert(
          'Location is off',
          'To use the tide gauge nearest you, allow BUDAT to use your location in Settings.',
          [{ text: 'Not now', style: 'cancel' }, { text: 'Open Settings', onPress: () => Linking.openSettings() }],
        );
      } else {
        Alert.alert('Location unavailable', "BUDAT couldn't find your location. Try again in a moment.");
      }
    }
  }, [gpsStatus]);

  useEffect(() => {
    loadTideAlert().then(setTideAlert).finally(() => setTideAlertLoaded(true));
  }, []);

  useEffect(() => {
    if (!tideAlertLoaded) return;
    saveTideAlert(tideAlert);
    if (tideAlert.enabled) registerSwellAlertTask().catch(() => {});
  }, [tideAlert, tideAlertLoaded]);

  useEffect(() => {
    if (!tideAlertLoaded || !tideAlert.enabled) return;
    setTideAlert(current => ({
      ...current,
      stationId: activeStation.tideStationId,
      stationName: activeStation.name,
      lastEventKey: current.stationId === activeStation.tideStationId ? current.lastEventKey : undefined,
    }));
  }, [activeStation.name, activeStation.tideStationId, tideAlert.enabled, tideAlertLoaded]);

  useEffect(() => {
    syncWidgetTideStation(activeStation.tideStationId, activeStation.name);
  }, [activeStation.tideStationId, activeStation.name]);

  // ── Tide data ──
  const [tideOffset, setTideOffset] = useState(0);
  const historicalTideDate = historicalMode && historicalTideMode === 'with-swell' ? historicalQueryDate : null;
  const { predictions: noaaPredictions, loading: noaaLoading, refetch: refetchTides } = useTideData(activeStation.tideStationId, tideOffset, historicalTideDate);

  // Precise mode: harmonic constants blended from the nearest stations to the
  // phone's GPS fix, instead of one station's published predictions.
  const preciseBlend = useMemo(
    // Tide at the nearest beach's shoreline, not inland where the phone is.
    () => (preciseTide && gpsMode && gpsCoords ? blendAt(gpsBeach?.lat ?? gpsCoords.lat, gpsBeach?.lon ?? gpsCoords.lon) : null),
    [preciseTide, gpsMode, gpsCoords, gpsBeach],
  );
  const precisePredictions = useMemo(() => {
    if (!preciseBlend) return null;
    let target = historicalTideDate ?? hawaiiToday();
    if (!historicalTideDate && tideOffset) {
      const d = new Date(Date.UTC(target.year, target.month - 1, target.day + tideOffset));
      target = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    }
    return predictHiLo(preciseBlend, target);
  }, [preciseBlend, tideOffset, historicalTideDate]);
  const predictions = precisePredictions ?? noaaPredictions;
  const tidesLoading = precisePredictions ? false : noaaLoading;

  const { nowTideHeight, nowTideLabel, nowTideState } = useMemo(() => {
    if (predictions.length < 2) return { nowTideHeight: null as number | null, nowTideLabel: '', nowTideState: '' };
    const todayDate = predictions[0].time.split(' ')[0];
    const toHours = (t: string) => {
      const [d, tm] = t.split(' ');
      if (!tm) return 0;
      const [h, m] = tm.split(':').map(Number);
      return h + m / 60 + (d !== todayDate ? 24 : 0);
    };
    const allHours = predictions.map(p => toHours(p.time));
    const allHeights = predictions.map(p => p.height);
    const nowD = new Date(Date.now() - 10 * 60 * 60 * 1000);
    const nowHour = historicalTideDate ? (historicalQueryDate?.hour ?? 0) : nowD.getUTCHours() + nowD.getUTCMinutes() / 60;
    const hr24 = Math.floor(nowHour);
    const min = historicalTideDate ? Math.round((nowHour % 1) * 60) : nowD.getUTCMinutes();
    const isPm = hr24 >= 12;
    const hr12 = hr24 % 12 || 12;
    const nowLabel = `${hr12}:${String(min).padStart(2, '0')}${isPm ? 'p' : 'a'}`;
    let nowHt: number | null = null;
    let nowTideState = '';
    for (let i = 0; i < allHours.length - 1; i++) {
      if (nowHour >= allHours[i] && nowHour <= allHours[i + 1]) {
        const t = (nowHour - allHours[i]) / (allHours[i + 1] - allHours[i]);
        const cosT = (1 - Math.cos(t * Math.PI)) / 2;
        nowHt = allHeights[i] + (allHeights[i + 1] - allHeights[i]) * cosT;
        // Determine tide state from the types of bounding predictions
        const typeA = predictions[i].type;
        const typeB = predictions[i + 1].type;
        if (typeA === 'L' && typeB === 'H') nowTideState = 'RISING';
        else if (typeA === 'H' && typeB === 'L') nowTideState = 'FALLING';
        else nowTideState = typeA === 'H' ? 'HIGH' : 'LOW';
        break;
      }
    }
    return { nowTideHeight: nowHt, nowTideLabel: nowLabel, nowTideState };
  }, [historicalQueryDate?.hour, historicalTideDate, predictions]);

  // ── Wind data ──
  const { data: windData, refetch: refetchWind } = useWindData(activeStation.windStationId);

  // ── Pager state ──
  const [pagerHeight, setPagerHeight] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);


  // ── Tide swipe (left = next day, right = prev day) ──
  const tideSwipeX = useRef<number | null>(null);
  const handleTideSwipeStart = useCallback((e: any) => {
    if (historicalTideDate) return;
    tideSwipeX.current = e.nativeEvent.pageX;
  }, [historicalTideDate]);
  const handleTideSwipeEnd = useCallback((e: any) => {
    if (tideSwipeX.current === null) return;
    const dx = e.nativeEvent.pageX - tideSwipeX.current;
    tideSwipeX.current = null;
    if (Math.abs(dx) < 40) return;
    if (dx < 0) setTideOffset(o => Math.min(o + 1, 6));
    else         setTideOffset(o => Math.max(o - 1, 0));
  }, []);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await Promise.all([
      nwBuoy.refetch(),
      neBuoy.refetch(),
      hanalei.refetch(),
      waimeaBay.refetch(),
      pauwela.refetch(),
      barberspt.refetch(),
      hilo.refetch(),
      lanai.refetch(),
      swBuoy.refetch(),
      seBuoy.refetch(),
      refetchTides(),
      refetchWind(),
    ]);
    setIsRefreshing(false);
  }, [nwBuoy, neBuoy, hanalei, waimeaBay, pauwela, barberspt, hilo, lanai, swBuoy, seBuoy, refetchTides, refetchWind]);

  const handleHistoricalDateChange = useCallback((date: HistoricalDate) => {
    setHistoricalPlaybackPrepared(false);
    setHistoricalDate(date);
  }, []);

  const handleSwipeUpToHistorical = useCallback(() => {
    setHistoricalPlaying(false);
    setHistoricalPlaybackPrepared(false);
    setHistoricalQueryDate(null);
    setHistoricalMode(true);
    setHistoricalControlsOpen(true);
    historicalOpenDateRef.current = historicalDate;
  }, [historicalDate]);

  const handleSwipeDownFromHistorical = useCallback(() => {
    if (!historicalControlsOpen) return;
    const opened = historicalOpenDateRef.current;
    const unchanged = opened &&
      opened.year === historicalDate.year &&
      opened.month === historicalDate.month &&
      opened.day === historicalDate.day &&
      opened.hour === historicalDate.hour;
    if (unchanged) {
      setHistoricalPlaying(false);
      setHistoricalControlsOpen(false);
      setHistoricalQueryDate(null);
      setHistoricalMode(false);
      return;
    }
    setHistoricalControlsOpen(false);
    historicalPlaybackStartRef.current = { ...historicalDate, hour: historicalDate.hour ?? 0 };
    setHistoricalQueryDate(historicalDate);
  }, [historicalControlsOpen, historicalDate]);

  const handleHistoricalSpeed = useCallback((direction: -1 | 1) => {
    if (historicalPreloading || historicalPlaybackStartRef.current == null) return;
    setHistoricalPlaybackRate(current => {
      if (Math.sign(current) === direction && Math.abs(current) === 2) return direction * 4;
      return direction * 2;
    });
    setHistoricalPlaying(true);
  }, [historicalPreloading]);

  const handleToggleHistoricalPlay = useCallback(async () => {
    if (historicalPreloading) return;
    if (historicalPlaying) {
      setHistoricalPlaying(false);
      return;
    }
    if (historicalPlaybackPrepared) {
      setHistoricalPlaying(true);
      return;
    }
    setHistoricalPlaybackRate(2);
    setHistoricalControlsOpen(false);
    historicalPlaybackStartRef.current = { ...historicalDate, hour: historicalDate.hour ?? 0 };
    setHistoricalQueryDate(historicalDate);
    setHistoricalPlaybackHour(0);
    setHistoricalPreloadProgress(0);
    setHistoricalPreloading(true);
    try {
      await prefetchHistoricalHours(nearshoreIds, historicalDate, historicalPlaybackHours, (completed, total) => {
        setHistoricalPreloadProgress(total === 0 ? 1 : completed / total);
      });
      setHistoricalPlaybackPrepared(true);
      setHistoricalPlaying(true);
    } finally {
      setHistoricalPreloading(false);
    }
  }, [historicalDate, historicalPlaybackHours, historicalPlaybackPrepared, historicalPlaying, historicalPreloading, nearshoreIds]);

  const handleHistoricalScrub = useCallback((hour: number) => {
    const start = historicalPlaybackStartRef.current;
    if (!start) return;
    const nextHour = Math.max(0, Math.min(historicalPlaybackHours, Math.round(hour)));
    const nextDate = new Date(Date.UTC(
      start.year, start.month - 1, start.day, (start.hour ?? 0) + nextHour,
    ));
    const next: HistoricalDate = {
      year: nextDate.getUTCFullYear(),
      month: nextDate.getUTCMonth() + 1,
      day: nextDate.getUTCDate(),
      hour: nextDate.getUTCHours(),
    };
    if (next.year > MAX_HISTORICAL_YEAR) return;
    setHistoricalPlaying(false);
    setHistoricalPlaybackHour(nextHour);
    setHistoricalQueryDate(next);
    setHistoricalDate(next);
  }, [historicalPlaybackHours]);

  const handleExitHistorical = useCallback(() => {
    setHistoricalPlaying(false);
    setHistoricalPlaybackPrepared(false);
    setHistoricalControlsOpen(false);
    setHistoricalQueryDate(null);
    setHistoricalMode(false);
  }, []);

  // MAP page renders twice (real + ghost), so extract to avoid duplicating JSX
  const renderMapTidePage = () => (
    <ScrollView
      style={{ width: SCREEN_W, height: pagerHeight }}
      contentContainerStyle={{ flex: 1 }}
      scrollEnabled={!historicalControlsOpen}
      bounces={!historicalControlsOpen}
      refreshControl={
        historicalControlsOpen ? undefined : (
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            tintColor={theme.accent}
            colors={[theme.accent]}
          />
        )
      }
    >
      <BuoyGrid
        nearshoreData={displayedNearshoreData}
        nearshoreHistory={liveNearshoreHistory}
        graphBuoyIds={heldGraphBuoyId ? [heldGraphBuoyId] : []}
        displayOptions={mapDisplay}
        theme={theme}
        onBuoyPress={handleBuoyPress}
        onBuoyLongPress={handleBuoyLongPress}
        onBuoyTripleTap={handleBuoyTripleTap}
        historicalMode={historicalMode}
        controlsOpen={historicalControlsOpen}
        historicalDate={historicalDate}
        historicalLoading={historicalLoading}
        historicalPlaying={historicalPlaying}
        historicalPreloading={historicalPreloading}
        historicalPlaybackHour={historicalPlaybackHour}
        historicalPlaybackHours={historicalPlaybackHours}
        historicalPreloadProgress={historicalPreloading ? historicalPreloadProgress : historicalLoadProgress}
        historicalPlaybackRate={historicalPlaybackRate}
        historicalPlaybackPrepared={historicalPlaybackPrepared}
        onHistoricalDateChange={handleHistoricalDateChange}
        onSwipeUp={handleSwipeUpToHistorical}
        onSwipeDown={handleSwipeDownFromHistorical}
        onToggleHistoricalPlay={handleToggleHistoricalPlay}
        onHistoricalScrub={handleHistoricalScrub}
        onHistoricalSpeedBack={() => handleHistoricalSpeed(-1)}
        onHistoricalSpeedForward={() => handleHistoricalSpeed(1)}
        onExitHistorical={handleExitHistorical}
        editBuoyId={editBuoyId}
        buoyLabelOffsets={buoyLabelOffsets}
        onLabelDrag={handleLabelDrag}
        homeIsland={homeIsland}
        peakTimes={peakTimes}
        tidePick={tidePickMode ? {
          stations: HAWAII_STATIONS,
          selectedId: selectedStation.id,
          gpsMode,
          locationName: gpsMode ? gpsPlaceName : null,
          island: gpsMode && gpsBeach ? gpsBeach.island : selectedStation.island,
          onSelect: id => {
            chooseStationManually();
            const st = HAWAII_STATIONS.find(x => x.id === id);
            if (st) selectStation(st);
            setTidePickMode(false);
          },
          // Predicted tide at the user's own spot, from the nearest stations' constants.
          onGPS: () => { chooseGPS(); setPreciseTide(true); setTidePickMode(false); },
          onClose: () => setTidePickMode(false),
        } : null}
      />
      <View
        style={{
          height: TIDE_H,
          marginTop: -2,
          zIndex: 4,
        }}
      >
        <View
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: theme.background,
            ...(historicalControlsOpen ? {
              elevation: 12,
              shadowColor: '#000',
              shadowOffset: { width: 0, height: -4 },
              shadowOpacity: 0.28,
              shadowRadius: 7,
            } : {}),
          }}
        />
        {readingsBuoyId ? (
          <View style={{ height: TIDE_H }}>
            <BuoyReadingsPanel
              buoyId={readingsBuoyId}
              history={nearshoreHistory[readingsBuoyId] ?? []}
              theme={theme}
              onClose={() => setReadingsBuoyId(null)}
            />
          </View>
        ) : (<>
        <View style={{ height: WIND_INFO_H, justifyContent: 'center', alignItems: 'center', paddingBottom: 30, paddingTop: 80 }}>
          <WindTideBar
            windData={windData}
            tideStation={gpsMode && gpsStatus === 'requesting' ? 'LOCATING…' : precisePredictions ? (gpsPlaceName ?? 'MY LOCATION') : activeStation.name}
            nowTideHeight={nowTideHeight}
            nowTideLabel={nowTideLabel}
            onStationPress={() => setTidePickMode(v => !v)}
            theme={theme}
            dayOffset={tideOffset}
            predictions={predictions}
            gpsMode={gpsMode}
          />
        </View>
        {tidesLoading && predictions.length === 0 ? (
          <View style={styles.tideLoading}>
            <ActivityIndicator color={theme.accent} />
          </View>
        ) : (
          <View
            onTouchStart={handleTideSwipeStart}
            onTouchEnd={handleTideSwipeEnd}
          >
            <TideChart
              predictions={predictions}
              width={SCREEN_W}
              height={TIDE_H - WIND_INFO_H}
              theme={theme}
              dayOffset={tideOffset}
              historicalDate={historicalTideDate}
              playheadHour={historicalTideDate ? historicalQueryDate?.hour ?? 0 : null}
            />
          </View>
        )}
        </>)}
      </View>
    </ScrollView>
  );

  return (
    <SafeAreaView
      style={[styles.safeArea, { backgroundColor: theme.background }]}
    >
      {/* ── Shared header ── */}
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <View style={{ flexShrink: 1 }}>
            <Text style={[styles.headerTitle, historicalMode && styles.headerTitleCompact, { color: theme.accent }]}>BUDAT</Text>
            {!historicalMode && <Text style={[styles.headerSubtitle, { color: theme.muted }]}>NOAA Buoy Data</Text>}
            {historicalMode && <Text style={[styles.headerSubtitle, { color: theme.muted }]}>HISTORICAL</Text>}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <TouchableOpacity
              style={{ alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2 }}
              onPress={() => router.push('/update')}
              accessibilityLabel="Swell update"
              hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
            >
              <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '800', lineHeight: 16 }}>▶</Text>
              <Text style={{ color: theme.accent, fontSize: 8, fontWeight: '800', letterSpacing: 0.5 }}>UPDATE</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.gearButton}
              onPress={() => setSettingsVisible(true)}
              accessibilityLabel="Settings"
            >
              <GearIcon size={20} color={theme.accent} />
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Header divider — morphs into sparkline on buoy long-press */}
      <SparklineDivider buoyId={heldGraphBuoyId} history={nearshoreHistory} theme={theme} />

      {/* The map is the sole root screen. */}
      <View
        style={{ flex: 1 }}
        onLayout={e => setPagerHeight(e.nativeEvent.layout.height)}
      >
        {pagerHeight > 0 && (
          <View style={{ width: SCREEN_W, height: pagerHeight }}>
            {renderMapTidePage()}
          </View>
        )}
        {/* Vintage tape machine — floats above the tide chart during historical playback */}
        {historicalMode && (
          <VintageTapeControls
            playing={historicalPlaying}
            preloading={historicalPreloading}
            prepared={historicalPlaybackPrepared}
            hour={historicalPlaybackHour}
            hours={historicalPlaybackHours ?? 48}
            rate={historicalPlaybackRate}
            onPlay={handleToggleHistoricalPlay}
            onRewind={() => handleHistoricalSpeed(-1)}
            onFastForward={() => handleHistoricalSpeed(1)}
            onExit={handleExitHistorical}
            onScrub={handleHistoricalScrub}
            theme={theme}
          />
        )}
      </View>

      {/* First-launch island picker */}
      <Modal visible={needsIslandChoice} transparent animationType="fade" onRequestClose={() => selectIsland(homeIsland)}>
        <View style={styles.islandPickBackdrop}>
          <View style={[styles.islandPickCard, { backgroundColor: theme.background, borderColor: theme.accent }]}>
            <Text style={[styles.settingsLabel, { color: theme.accent, textAlign: 'center' }]}>CHOOSE ISLAND</Text>
            <Text style={[styles.settingsHelp, { color: theme.muted, textAlign: 'center' }]}>
              BUDAT will project when buoy readings will reach your island. You can change this later in Settings.
            </Text>
            {ISLANDS.map(isl => (
              <TouchableOpacity
                key={isl.id}
                style={[styles.islandPickOption, { borderColor: theme.accent }]}
                onPress={() => selectIsland(isl.id)}
              >
                <Text style={[styles.islandPickText, { color: theme.accent }]}>{isl.name.toUpperCase()}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Modal>

      <Modal visible={settingsVisible} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setSettingsVisible(false)}>
        <SafeAreaView style={[styles.settingsScreen, { backgroundColor: theme.background }]}>
          <View style={[styles.settingsHeader, { borderBottomColor: theme.accent }]}>
            <Text style={[styles.settingsTitle, { color: theme.accent }]}>SETTINGS</Text>
            <TouchableOpacity onPress={() => setSettingsVisible(false)} style={[styles.settingsDone, { borderColor: theme.accent }]}>
              <Text style={[styles.settingsDoneText, { color: theme.accent }]}>DONE</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.settingsBody} contentContainerStyle={{ paddingBottom: 40 }}>
            <TouchableOpacity
              style={[styles.howToButton, { borderColor: theme.accent, marginTop: 0, marginBottom: 20 }]}
              onPress={() => {
                setSettingsVisible(false);
                setTimeout(() => setHowToVisible(true), 350);
              }}
            >
              <Text style={[styles.howToButtonText, { color: theme.accent }]}>HOW TO USE BUDAT</Text>
            </TouchableOpacity>

            <Text style={[styles.settingsLabel, { color: theme.accent }]}>MY ISLAND</Text>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>BUDAT will project when buoy readings will reach this island. The ▶ UPDATE screen uses it.</Text>
            <View style={styles.islandRow}>
              {ISLANDS.map(isl => (
                <TouchableOpacity
                  key={isl.id}
                  style={[styles.islandChip, { borderColor: theme.accent }, isl.id === homeIsland && { backgroundColor: theme.accent }]}
                  onPress={() => selectIsland(isl.id)}
                >
                  <Text style={[styles.islandChipText, { color: isl.id === homeIsland ? theme.background : theme.accent }]} numberOfLines={1}>
                    {isl.name.toUpperCase()}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.settingsLabel, { color: theme.accent, marginTop: 24 }]}>PROJECTED READINGS</Text>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>When Hanalei, Pauwela or Hilo is offline, show an estimate from Waimea (or the NW buoy for Hanalei), marked ★ and EST on the map.</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 }}>
              <Text style={[styles.islandChipText, { color: theme.accent, fontSize: 16 }]}>
                {projectOffline ? 'ON' : 'OFF'}
              </Text>
              <Switch
                value={projectOffline}
                onValueChange={toggleProjectOffline}
                trackColor={{ false: theme.accentDim, true: theme.accent }}
                thumbColor="#ffffff"
                ios_backgroundColor={theme.accentDim}
                accessibilityLabel="Show projected readings for offline buoys"
              />
            </View>
            <View style={{ height: 24 }} />

            {/* ── MAP DISPLAY — flip-switch row ── */}
            <View style={[styles.consolePanel, { borderColor: theme.accentDim }]}>
              <View style={[styles.consolePanelHead, { borderBottomColor: theme.accentDim }]}>
                <View style={[styles.consoleScrewLeft, { backgroundColor: theme.accentDim }]} />
                <Text style={[styles.consolePanelLabel, { color: theme.muted }]}>MAP DISPLAY</Text>
                <View style={[styles.consoleScrewRight, { backgroundColor: theme.accentDim }]} />
              </View>
              <View style={styles.switchRow}>
                {([
                  ['title', 'TITLE'],
                  ['time', 'TIME'],
                  ['swell', 'SWELL'],
                  ['degrees', 'DEG'],
                  ['arrows', 'ARROWS'],
                ] as const).map(([key, label]) => (
                  <FlipSwitch
                    key={key}
                    value={mapDisplay[key] as boolean}
                    onToggle={() => setMapDisplay(current => ({ ...current, [key]: !current[key] }))}
                    label={label}
                    theme={theme}
                  />
                ))}
              </View>
            </View>

            {/* ── PRECISE TIDE ── */}
            <View style={[styles.consolePanel, { borderColor: theme.accentDim }]}>
              <View style={[styles.consolePanelHead, { borderBottomColor: theme.accentDim }]}>
                <View style={[styles.consoleScrewLeft, { backgroundColor: theme.accentDim }]} />
                <Text style={[styles.consolePanelLabel, { color: theme.muted }]}>PRECISE TIDE</Text>
                <View style={[styles.consoleScrewRight, { backgroundColor: theme.accentDim }]} />
              </View>
              <Text style={[styles.settingsHelp, { color: theme.muted, marginHorizontal: 14, marginTop: 10 }]}>
                Estimates the tide at your exact GPS spot by blending the harmonic tide constants of the nearest stations. Needs MY LOCATION on. It is an estimate, not an official prediction.
              </Text>
              {preciseTide && preciseBlend ? (
                <Text style={[styles.settingsHelp, { color: theme.accent, marginHorizontal: 14, marginTop: 6 }]}>
                  {'BLENDING: ' + preciseBlend.sources.map(src => `${src.name} ${Math.round(src.share * 100)}% (${Math.round(src.km * 0.621)}mi)`).join(' · ')}
                </Text>
              ) : preciseTide ? (
                <Text style={[styles.settingsHelp, { color: theme.muted, marginHorizontal: 14, marginTop: 6 }]}>
                  {gpsMode ? 'Waiting for GPS, or you are too far from a Hawaii tide station.' : 'Turn on MY LOCATION to use this.'}
                </Text>
              ) : null}
              <View style={styles.switchRow}>
                <FlipSwitch value={preciseTide} onToggle={() => setPreciseTide(v => !v)} label="PRECISE" theme={theme} />
              </View>
            </View>

            {/* ── APPEARANCE — selector buttons ── */}
            <View style={[styles.consolePanel, { borderColor: theme.accentDim }]}>
              <View style={[styles.consolePanelHead, { borderBottomColor: theme.accentDim }]}>
                <View style={[styles.consoleScrewLeft, { backgroundColor: theme.accentDim }]} />
                <Text style={[styles.consolePanelLabel, { color: theme.muted }]}>APPEARANCE</Text>
                <View style={[styles.consoleScrewRight, { backgroundColor: theme.accentDim }]} />
              </View>
              <View style={styles.consoleRowGroup}>
                {(['day', 'night', 'auto'] as const).map(option => (
                  <TouchableOpacity
                    key={option}
                    style={[styles.consoleSelectorBtn, { borderColor: option === themeMode ? theme.accent : theme.accentDim }, option === themeMode && { backgroundColor: theme.accent }]}
                    onPress={() => setThemeMode(option)}
                  >
                    <View style={[styles.consoleBtnLed, { backgroundColor: option === themeMode ? theme.background : 'transparent', borderColor: option === themeMode ? theme.background : theme.accentDim }]} />
                    <Text style={[styles.consoleBtnLabel, { color: option === themeMode ? theme.background : theme.muted }]}>{option.toUpperCase()}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* ── BUOY DATA — selector ── */}
            <View style={[styles.consolePanel, { borderColor: theme.accentDim }]}>
              <View style={[styles.consolePanelHead, { borderBottomColor: theme.accentDim }]}>
                <View style={[styles.consoleScrewLeft, { backgroundColor: theme.accentDim }]} />
                <Text style={[styles.consolePanelLabel, { color: theme.muted }]}>DATA SOURCE</Text>
                <View style={[styles.consoleScrewRight, { backgroundColor: theme.accentDim }]} />
              </View>
              <Text style={[styles.settingsHelp, { color: theme.muted, marginHorizontal: 14, marginTop: 10 }]}>NOAA data group for buoys, arrows, and history.</Text>
              <View style={[styles.consoleRowGroup, { marginTop: 10 }]}>
                {([['swell', 'SWELL'], ['significant', 'SIG HT']] as const).map(([value, label]) => (
                  <TouchableOpacity key={value} style={[styles.consoleSelectorBtn, { borderColor: mapDisplay.dataSource === value ? theme.accent : theme.accentDim }, mapDisplay.dataSource === value && { backgroundColor: theme.accent }]} onPress={() => setMapDisplay(current => ({ ...current, dataSource: value }))}>
                    <View style={[styles.consoleBtnLed, { backgroundColor: mapDisplay.dataSource === value ? theme.background : 'transparent', borderColor: mapDisplay.dataSource === value ? theme.background : theme.accentDim }]} />
                    <Text style={[styles.consoleBtnLabel, { color: mapDisplay.dataSource === value ? theme.background : theme.muted }]}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
            <Text style={[styles.settingsLabel, { color: theme.accent }]}>BUOY ALERTS</Text>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>Select any buoy, then create and customize its alert.</Text>
            <View style={styles.buoyOptions}>
              {NEARSHORE_STATIONS.map(station => (
                <TouchableOpacity
                  key={station.id}
                  style={[
                    styles.buoyOption,
                    { borderColor: theme.accent },
                    station.id === selectedAlertBuoyId && styles.selectedOption,
                  ]}
                  onPress={() => setSelectedAlertBuoyId(station.id)}
                >
                  <Text
                    style={[styles.buoyOptionText, { color: theme.accent }, station.id === selectedAlertBuoyId && styles.selectedOptionText]}
                    numberOfLines={1}
                  >
                    {station.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.alertTitleRow}>
              <Text style={[styles.settingsLabel, { color: theme.accent }]}>ALERT FOR {NEARSHORE_STATIONS.find(s => s.id === selectedAlertBuoyId)?.name}</Text>
              <TouchableOpacity
                style={[
                  styles.alertMaster,
                  { borderColor: theme.accent },
                  selectedBuoyAlert.enabled && { backgroundColor: theme.accent },
                ]}
                onPress={async () => {
                  if (selectedBuoyAlert.enabled) {
                    updateSelectedBuoyAlert({ enabled: false });
                    return;
                  }
                  if (await requestNotificationPermission()) {
                    updateSelectedBuoyAlert({ enabled: true });
                  }
                }}
              >
                <Text style={[styles.alertMasterText, { color: selectedBuoyAlert.enabled ? theme.background : theme.accent }]}>
                  {selectedBuoyAlert.enabled ? 'ON' : 'OFF'}
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>Notify when any enabled condition is met. Alerts reset after conditions drop below their trigger.</Text>

            {[
              {
                key: 'heightEnabled' as const,
                label: 'HEIGHT REACHES',
                value: `${selectedBuoyAlert.heightFt.toFixed(1)}ft`,
                down: () => updateSelectedBuoyAlert({ heightFt: Math.max(0.5, selectedBuoyAlert.heightFt - 0.5) }),
                up: () => updateSelectedBuoyAlert({ heightFt: Math.min(50, selectedBuoyAlert.heightFt + 0.5) }),
              },
              {
                key: 'periodEnabled' as const,
                label: 'INTERVAL REACHES',
                value: `${selectedBuoyAlert.periodSec}s`,
                down: () => updateSelectedBuoyAlert({ periodSec: Math.max(2, selectedBuoyAlert.periodSec - 1) }),
                up: () => updateSelectedBuoyAlert({ periodSec: Math.min(30, selectedBuoyAlert.periodSec + 1) }),
              },
              {
                key: 'growthEnabled' as const,
                label: 'GETS BIGGER FOR',
                value: `${selectedBuoyAlert.growthReadings} READINGS`,
                down: () => updateSelectedBuoyAlert({ growthReadings: Math.max(2, selectedBuoyAlert.growthReadings - 1) }),
                up: () => updateSelectedBuoyAlert({ growthReadings: Math.min(8, selectedBuoyAlert.growthReadings + 1) }),
              },
            ].map(condition => (
              <View key={condition.key} style={[styles.alertCondition, { borderColor: theme.accentDim }]}>
                <TouchableOpacity
                  style={styles.alertConditionLabel}
                  onPress={() => updateSelectedBuoyAlert({ [condition.key]: !selectedBuoyAlert[condition.key] })}
                >
                  <View style={[styles.alertCheck, { borderColor: theme.accent }, selectedBuoyAlert[condition.key] && { backgroundColor: theme.accent }]} />
                  <Text style={[styles.alertConditionText, { color: theme.accent }]}>{condition.label}</Text>
                </TouchableOpacity>
                <View style={styles.alertStepper}>
                  <TouchableOpacity onPress={condition.down} style={[styles.alertStepButton, { borderColor: theme.accent }]}>
                    <Text style={[styles.alertStepText, { color: theme.accent }]}>−</Text>
                  </TouchableOpacity>
                  <Text style={[styles.alertValue, { color: theme.accent }]}>{condition.value}</Text>
                  <TouchableOpacity onPress={condition.up} style={[styles.alertStepButton, { borderColor: theme.accent }]}>
                    <Text style={[styles.alertStepText, { color: theme.accent }]}>+</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
            <Text style={[styles.settingsLabel, { color: theme.accent, marginTop: 24 }]}>NOTIFICATION OPTIONS</Text>
            <View style={styles.dayOptions}>
              {([
                ['soundEnabled', 'SOUND'],
                ['badgeEnabled', 'BADGE'],
                ['textEnabled', 'TEXT'],
              ] as const).map(([key, label]) => (
                <TouchableOpacity
                  key={key}
                  style={[styles.dayOption, { borderColor: theme.accent }, selectedBuoyAlert[key] && { backgroundColor: theme.accent }]}
                  onPress={() => updateSelectedBuoyAlert({ [key]: !selectedBuoyAlert[key] })}
                >
                  <Text style={[styles.dayOptionText, { color: selectedBuoyAlert[key] ? theme.background : theme.accent }]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity
              style={[styles.howToButton, { borderColor: theme.accent, marginTop: 16 }]}
              onPress={async () => {
                if (await requestNotificationPermission()) await sendTestBuoyAlert(selectedBuoyAlert);
              }}
            >
              <Text style={[styles.howToButtonText, { color: theme.accent }]}>SEND TEST ALERT</Text>
            </TouchableOpacity>
            <View style={styles.alertTitleRow}>
              <Text style={[styles.settingsLabel, { color: theme.accent }]}>TIDE ALERTS</Text>
              <TouchableOpacity
                style={[styles.alertMaster, { borderColor: theme.accent }, tideAlert.enabled && { backgroundColor: theme.accent }]}
                onPress={async () => {
                  if (tideAlert.enabled) {
                    setTideAlert(current => ({ ...current, enabled: false, lastEventKey: undefined }));
                  } else if (await requestNotificationPermission()) {
                    setTideAlert(current => ({
                      ...current,
                      enabled: true,
                      stationId: activeStation.tideStationId,
                      stationName: activeStation.name,
                      lastEventKey: undefined,
                    }));
                  }
                }}
              >
                <Text style={[styles.alertMasterText, { color: tideAlert.enabled ? theme.background : theme.accent }]}>
                  {tideAlert.enabled ? 'ON' : 'OFF'}
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>Alerts use the selected tide station: {activeStation.name}.</Text>
            <View style={styles.dayOptions}>
              <TouchableOpacity
                style={[styles.dayOption, { borderColor: theme.accent }, tideAlert.tideSwitchEnabled && { backgroundColor: theme.accent }]}
                onPress={() => setTideAlert(current => ({ ...current, tideSwitchEnabled: !current.tideSwitchEnabled, lastEventKey: undefined }))}
              >
                <Text style={[styles.dayOptionText, { color: tideAlert.tideSwitchEnabled ? theme.background : theme.accent }]}>TIDE SWITCH</Text>
              </TouchableOpacity>
            </View>
            {[
              {
                key: 'maxEnabled' as const, label: 'MAXIMUM TIDE', value: `${tideAlert.maxFt.toFixed(1)}ft`,
                down: () => setTideAlert(current => ({ ...current, maxFt: Math.max(current.minFt + 0.1, current.maxFt - 0.1), lastEventKey: undefined })),
                up: () => setTideAlert(current => ({ ...current, maxFt: Math.min(10, current.maxFt + 0.1), lastEventKey: undefined })),
              },
              {
                key: 'minEnabled' as const, label: 'MINIMUM TIDE', value: `${tideAlert.minFt.toFixed(1)}ft`,
                down: () => setTideAlert(current => ({ ...current, minFt: Math.max(-5, current.minFt - 0.1), lastEventKey: undefined })),
                up: () => setTideAlert(current => ({ ...current, minFt: Math.min(current.maxFt - 0.1, current.minFt + 0.1), lastEventKey: undefined })),
              },
            ].map(condition => (
              <View key={condition.label} style={[styles.alertCondition, { borderColor: theme.accentDim }]}>
                <TouchableOpacity
                  style={styles.alertConditionLabel}
                  onPress={() => setTideAlert(current => ({ ...current, [condition.key]: !current[condition.key], lastEventKey: undefined }))}
                >
                  <View style={[styles.alertCheck, { borderColor: theme.accent }, tideAlert[condition.key] && { backgroundColor: theme.accent }]} />
                  <Text style={[styles.alertConditionText, { color: theme.accent }]}>{condition.label}</Text>
                </TouchableOpacity>
                <View style={styles.alertStepper}>
                  <TouchableOpacity onPress={condition.down} style={[styles.alertStepButton, { borderColor: theme.accent }]}>
                    <Text style={[styles.alertStepText, { color: theme.accent }]}>−</Text>
                  </TouchableOpacity>
                  <Text style={[styles.alertValue, { color: theme.accent }]}>{condition.value}</Text>
                  <TouchableOpacity onPress={condition.up} style={[styles.alertStepButton, { borderColor: theme.accent }]}>
                    <Text style={[styles.alertStepText, { color: theme.accent }]}>+</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
            <TouchableOpacity
              style={[styles.howToButton, { borderColor: theme.accent, marginTop: 16 }]}
              onPress={async () => {
                if (await requestNotificationPermission()) {
                  await sendTestTideAlert(activeStation.name);
                }
              }}
            >
              <Text style={[styles.howToButtonText, { color: theme.accent }]}>SEND TEST TIDE ALERT</Text>
            </TouchableOpacity>
            <Text style={[styles.settingsLabel, { color: theme.accent, marginTop: 34 }]}>HISTORICAL DATA RANGE</Text>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>Choose how many days BUDAT downloads before historical playback.</Text>
            <View style={styles.dayOptions}>
              {[1, 2, 3, 5, 7].map(days => (
                <TouchableOpacity
                  key={days}
                  style={[
                    styles.dayOption,
                    { borderColor: theme.accent },
                    days === historicalDays && { backgroundColor: theme.accent },
                  ]}
                  onPress={() => {
                    setHistoricalPlaying(false);
                    setHistoricalPlaybackHour(0);
                    setHistoricalDays(days);
                  }}
                >
                  <Text style={[styles.dayOptionText, { color: days === historicalDays ? theme.background : theme.accent }]}>
                    {days} {days === 1 ? 'DAY' : 'DAYS'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={[styles.settingsSelection, { color: theme.muted }]}>CURRENT: {historicalDays * 24} HOURS</Text>
            <Text style={[styles.settingsLabel, { color: theme.accent, marginTop: 28 }]}>HISTORICAL TIDE</Text>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>Run the tide playhead with historical swell, or keep the tide chart separate on live forecast days.</Text>
            <View style={styles.dayOptions}>
              {([
                ['with-swell', 'WITH SWELL'],
                ['separate', 'SEPARATE'],
              ] as const).map(([value, label]) => (
                <TouchableOpacity
                  key={value}
                  style={[styles.dayOption, { borderColor: theme.accent }, historicalTideMode === value && { backgroundColor: theme.accent }]}
                  onPress={() => setHistoricalTideMode(value)}
                >
                  <Text style={[styles.dayOptionText, { color: historicalTideMode === value ? theme.background : theme.accent }]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal visible={howToVisible} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setHowToVisible(false)}>
        <SafeAreaView style={[styles.settingsScreen, { backgroundColor: theme.background }]}>
          <View style={[styles.settingsHeader, { borderBottomColor: theme.accent }]}>
            <Text style={[styles.settingsTitle, { color: theme.accent }]}>HOW TO USE</Text>
            <TouchableOpacity onPress={() => setHowToVisible(false)} style={[styles.settingsDone, { borderColor: theme.accent }]}>
              <Text style={[styles.settingsDoneText, { color: theme.accent }]}>DONE</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.settingsBody} contentContainerStyle={{ paddingBottom: 40 }}>
            {[
              {
                title: 'LIVE DATA',
                body: 'The map shows current NOAA buoy readings, updated every 30 minutes. Each buoy label shows swell height (ft), interval (s), and direction. The degree number shows where the swell comes from, while the arrow points where it is traveling. Tap any buoy to see a detail card with all available readings.',
              },
              {
                title: 'BUOY HISTORY GRAPH',
                body: 'Tap and hold a buoy to show its swell graph and latest 20 readings, including Hawaii time, height in feet, and interval in seconds. Tap and hold the same buoy again to hide them. Tap and hold the graph to switch between 12HR and 24HR views.',
              },
              {
                title: 'READING THE ARROWS',
                body: 'Arrow length represents swell height. Arrow width represents the interval between waves. For example, a 3 ft swell at 8 seconds has a short, narrow arrow. A 6 ft swell at 15 seconds has a longer, wider arrow.',
              },
              {
                title: 'MAP NAVIGATION',
                body: 'Pinch with two fingers to zoom in on any part of the map. Double-tap to reset back to the full view.',
              },
              {
                title: 'TIDE CHART',
                body: 'Swipe left across the tide chart to move forward one day. Swipe right to move back one day.',
              },
              {
                title: 'HISTORICAL PLAYBACK',
                body: 'Swipe up on the map to enter historical mode. A date and time picker appears — set the window you want to explore, then close it. Use ◀◀ and ▶▶ to rewind or fast-forward through stored readings. Press ▶ to play, Ⅱ to pause, and ▶ again to resume. Drag the playhead at the bottom of the map to scrub manually through time. Press LIVE or swipe down to return to live data. If you close the picker without changing the date or time, BUDAT skips the reload and goes straight back to live.',
              },
              {
                title: 'BUOY ALERTS',
                body: 'Choose any buoy in Settings → Buoy Alerts. Each buoy can have its own height, interval, or growing-swell triggers. You can also choose whether that alert uses sound, an app badge, and descriptive text. Alerts reset after conditions drop below their trigger.',
              },
              {
                title: 'LOCK SCREEN WIDGETS',
                body: 'Add BUDAT widgets to your iPhone lock screen or home screen. BUDAT Buoy shows the height, interval, and direction of one buoy. BUDAT Buoys shows four buoys at once (medium and large home screen sizes). BUDAT Tide shows the next high and low tide for the tide station selected in the app. Long-press your lock screen or home screen, tap Customize or the + button, and add a BUDAT widget. Touch and hold a buoy widget, then tap Edit Widget to choose its buoys.',
              },
            ].map(item => (
              <View key={item.title} style={[styles.howToItem, { borderTopColor: theme.accentDim }]}>
                <Text style={[styles.howToTitle, { color: theme.accent }]}>{item.title}</Text>
                <Text style={[styles.howToBody, { color: theme.muted }]}>{item.body}</Text>
              </View>
            ))}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <StationPicker
        visible={stationPickerVisible}
        current={selectedStation.id}
        gpsMode={gpsMode}
        onSelect={id => {
          chooseStationManually();
          const s = HAWAII_STATIONS.find(st => st.id === id);
          if (s) selectStation(s);
        }}
        onSelectGPS={chooseGPS}
        onClose={() => setStationPickerVisible(false)}
        theme={theme}
      />

    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 6,
  },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: {
    fontSize: 32,
    fontFamily: 'Courier',
    fontWeight: '900',
    letterSpacing: 4,
    lineHeight: 36,
  },
  headerTitleCompact: { fontSize: 24, lineHeight: 28, letterSpacing: 2 },
  headerSubtitle: {
    fontSize: 11,
    fontFamily: 'Courier',
    letterSpacing: 1,
    marginTop: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerTransport: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    marginTop: 8,
    marginBottom: 4,
  },
  gearButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sparklineWrap: {
    width: 86,
    height: 52,
    marginTop: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sparklineBox: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 3,
    paddingVertical: 2,
  },
  sparklineLabel: {
    fontFamily: 'Courier',
    fontWeight: '800',
    fontSize: 8,
    lineHeight: 10,
    letterSpacing: 1,
  },
  sparklineEmpty: {
    width: 86,
    marginTop: 10,
    textAlign: 'center',
    fontFamily: 'Courier',
    fontWeight: '800',
    fontSize: 9,
    lineHeight: 14,
  },
  transportButton: {
    width: 32,
    height: 32,
    borderWidth: 1,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transportText: {
    fontFamily: 'System',
    fontWeight: '700',
    fontSize: 10,
  },
  liveButton: {
    height: 32,
    paddingHorizontal: 12,
    marginLeft: 6,
    borderWidth: 1,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveButtonText: {
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 11,
    letterSpacing: 1.5,
  },
  settingsScreen: { flex: 1 },
  settingsHeader: {
    height: 62,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  settingsTitle: {
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 24,
    letterSpacing: 3,
  },
  settingsDone: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  settingsDoneText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 11 },
  settingsBody: { paddingHorizontal: 16, paddingVertical: 12 },
  settingsLabel: { fontFamily: 'Courier', fontWeight: '900', fontSize: 14, letterSpacing: 1.5 },
  islandRow: { marginTop: 14, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  islandChip: { borderWidth: 1.5, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8 },
  islandChipText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 11, letterSpacing: 0.5 },
  islandPickBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 28 },
  islandPickCard: { borderWidth: 2, borderRadius: 10, padding: 22, gap: 10 },
  islandPickOption: { borderWidth: 2, borderRadius: 6, paddingVertical: 12, marginTop: 4 },
  islandPickText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 15, letterSpacing: 0.5, textAlign: 'center' },
  settingsHelp: { fontFamily: 'Courier', fontSize: 11, lineHeight: 17, marginTop: 8 },
  dayOptions: { marginTop: 11, gap: 5 },
  dayOption: {
    height: 26,
    borderWidth: 1,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayOptionText: { fontFamily: 'Courier', fontWeight: '900', fontSize: 13, letterSpacing: 1.5 },
  settingsSelection: { fontFamily: 'Courier', fontSize: 10, letterSpacing: 1, marginTop: 18, textAlign: 'center' },
  buoyOptions: { marginTop: 9, flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  buoyOption: {
    width: '48%',
    height: 24,
    borderWidth: 1,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  buoyOptionText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 11, letterSpacing: 0.5 },
  alertTitleRow: {
    marginTop: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  alertMaster: {
    width: 48,
    height: 28,
    borderWidth: 1,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  alertMasterText: { fontFamily: 'Courier', fontWeight: '900', fontSize: 10 },
  alertCondition: {
    marginTop: 6,
    paddingVertical: 6,
    borderBottomWidth: 1,
    gap: 5,
  },
  alertConditionLabel: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  alertCheck: { width: 14, height: 14, borderWidth: 1, borderRadius: 2 },
  alertConditionText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 11, letterSpacing: 1 },
  alertStepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10 },
  alertStepButton: {
    width: 30,
    height: 30,
    borderWidth: 1,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  alertStepText: { fontFamily: 'Courier', fontWeight: '900', fontSize: 18, lineHeight: 20 },
  alertValue: { width: 105, textAlign: 'center', fontFamily: 'Courier', fontWeight: '900', fontSize: 13 },
  howToButton: {
    marginTop: 36,
    paddingVertical: 6,
    borderWidth: 1,
    borderRadius: 4,
    alignItems: 'center',
  },
  howToButtonText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 12, letterSpacing: 1.5 },
  selectedOption: { borderWidth: 3 },
  selectedOptionText: { fontWeight: '900' },
  howToItem: { paddingTop: 20, paddingBottom: 6, borderTopWidth: StyleSheet.hairlineWidth },
  howToTitle: { fontFamily: 'Courier', fontWeight: '900', fontSize: 12, letterSpacing: 1.5, marginBottom: 8 },
  howToBody: { fontFamily: 'Courier', fontSize: 12, lineHeight: 19 },
  modeToggle: {
    flexDirection: 'row',
    borderWidth: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  modeBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  modeBtnText: {
    fontFamily: 'Courier',
    fontWeight: '700',
    fontSize: 10,
    letterSpacing: 1.5,
  },
  dots: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  dotActive: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  divider: {
    height: 1,
    opacity: 0.55,
  },
  tideLoading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  consolePanel: {
    borderWidth: 1,
    borderRadius: 6,
    marginBottom: 16,
    overflow: 'hidden',
  },
  consolePanelHead: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  consolePanelLabel: {
    flex: 1,
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 9,
    letterSpacing: 2.5,
    textAlign: 'center',
  },
  consoleScrewLeft: {
    width: 6,
    height: 6,
    borderRadius: 3,
    opacity: 0.4,
  },
  consoleScrewRight: {
    width: 6,
    height: 6,
    borderRadius: 3,
    opacity: 0.4,
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 14,
    paddingHorizontal: 8,
  },
  consoleRowGroup: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 14,
    paddingHorizontal: 16,
    gap: 10,
  },
  consoleSelectorBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderWidth: 1,
    borderRadius: 4,
    gap: 6,
  },
  consoleBtnLed: {
    width: 7,
    height: 7,
    borderRadius: 4,
    borderWidth: 1,
  },
  consoleBtnLabel: {
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 10,
    letterSpacing: 1.5,
  },
});
