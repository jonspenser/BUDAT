import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  SafeAreaView,
  ActivityIndicator,
  ScrollView,
  RefreshControl,
  Modal,
  TouchableOpacity,
  TouchableWithoutFeedback,
  Platform,
  Linking,
  Animated,
  Easing,
} from 'react-native';
import Svg, { Polygon, Circle, Path } from 'react-native-svg';
import { NEARSHORE_STATIONS } from '../constants/buoys';
import { isOffline, getCardinalDirection } from '../constants/formatters';
import { HAWAII_STATIONS } from '../constants/hawaiiStations';
import { useBuoyData, BuoyReading } from '../hooks/useBuoyData';
import { useTideData } from '../hooks/useTideData';
import { useWindData } from '../hooks/useWindData';
import { requestNotificationPermission } from '../hooks/useSwellAlerts';
import { registerSwellAlertTask } from '../tasks/swellAlertTask';
import {
  DEFAULT_PRIORITY_ALERT,
  evaluatePriorityAlert,
  loadPriorityAlert,
  PriorityBuoyAlertConfig,
  savePriorityAlert,
} from '../hooks/usePriorityBuoyAlert';
import { prefetchHistoricalHours, useHistoricalData } from '../hooks/useHistoricalData';
import { useTheme } from '../hooks/useTheme';
import { Theme } from '../constants/colors';
import { useSelectedStation } from '../hooks/useSelectedStation';
import { useGPSStation } from '../hooks/useGPSStation';
import HawaiiMap from '../components/HawaiiMap';
import HistoricalDateEntry, { HistoricalDate } from '../components/HistoricalDateEntry';
import TideChart from '../components/TideChart';
import { ExtensionStorage } from '@bacons/apple-targets';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
const widgetStorage = Platform.OS === 'ios' ? new ExtensionStorage('group.com.budat.app') : null;
// Give the map's southern buoy labels a little more vertical room. This moves
// the map/tide boundary down toward the KAHULUI heading without moving labels.
const TIDE_H = Math.floor(SCREEN_H * 0.38) - 24;
const WIND_INFO_H = 180;
const WIND_ARROW = 40;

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
const MAX_HISTORICAL_YEAR = new Date().getFullYear() - 1; // NDBC only publishes completed years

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

function PrioritySparkline({ readings, color, muted, svgWidth = 78, svgHeight = 35 }: { readings: BuoyReading[]; color: string; muted: string; svgWidth?: number; svgHeight?: number }) {
  const points = readings
    .filter(reading => (reading.SwH ?? reading.WVHT) != null)
    .slice(0, 100);
  if (points.length === 0) {
    return <Text style={[styles.sparklineEmpty, { color: muted }]}>24H{`\n`}--</Text>;
  }
  const newest = points[0].timestamp.getTime();
  const day = points
    .filter(reading => newest - reading.timestamp.getTime() <= 12 * 3600_000)
    .reverse();
  const values = day.map(reading => (reading.SwH ?? reading.WVHT) as number);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(0.1, max - min);
  const path = values.map((value, index) => {
    const x = values.length === 1 ? svgWidth / 2 : (index / (values.length - 1)) * svgWidth;
    const y = svgHeight - 2 - ((value - min) / range) * (svgHeight - 4);
    return `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
  return (
    <View style={[styles.sparklineWrap, { width: svgWidth + 8, height: svgHeight + 14 }]}>
      <Svg width={svgWidth} height={svgHeight}>
        <Path d={path} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />
      </Svg>
      <Text style={[styles.sparklineLabel, { color: muted }]}>12H</Text>
    </View>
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

  return (
    <View style={[windTideStyles.container, { backgroundColor: theme.background }]}>
      {/* Station name centered above */}
      <TouchableOpacity onPress={onStationPress} activeOpacity={0.6}>
        <Text style={[windTideStyles.title, { color: theme.accent }]}>
          {gpsMode ? `📍 ${tideStation}` : tideStation} ›
        </Text>
      </TouchableOpacity>
      {/* RISE | WIND | MOON | TIDE | SET */}
      <View style={windTideStyles.row}>
        <View style={windTideStyles.col}>
          <Text style={[windTideStyles.label, { color: '#2d6099' }]}>RISE</Text>
          <SunHorizonIcon size={WIND_ARROW} color={theme.accent} rising={true} />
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
          <MoonDisc phase={phase} size={WIND_ARROW} color={theme.accent} dimColor={theme.accentDim} />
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
          <SunHorizonIcon size={WIND_ARROW} color={theme.accent} rising={false} />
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
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={pickerStyles.backdrop} />
      </TouchableWithoutFeedback>
      <View style={[pickerStyles.sheet, { backgroundColor: theme.background }]}>
        <View style={[pickerStyles.handle, { backgroundColor: theme.accentDim }]} />
        <Text style={[pickerStyles.heading, { color: theme.accent }]}>SELECT STATION</Text>
        <View style={[pickerStyles.divider, { backgroundColor: theme.accentDim }]} />
        {/* GPS / My Location option */}
        <TouchableOpacity
          style={[pickerStyles.row, gpsMode && { backgroundColor: theme.accentDim + '44' }]}
          onPress={() => { onSelectGPS(); onClose(); }}
          activeOpacity={0.7}
        >
          <View>
            <Text style={[pickerStyles.stationName, { color: gpsMode ? theme.accent : theme.textPrimary }]}>
              📍 MY LOCATION
            </Text>
            <Text style={[pickerStyles.stationIsland, { color: theme.muted }]}>NEAREST TIDE STATION</Text>
          </View>
          {gpsMode && <Text style={[pickerStyles.check, { color: theme.accent }]}>✓</Text>}
        </TouchableOpacity>
        <View style={[pickerStyles.divider, { backgroundColor: theme.accentDim }]} />
        {HAWAII_STATIONS.map(s => (
          <TouchableOpacity
            key={s.id}
            style={[pickerStyles.row, !gpsMode && s.id === current && { backgroundColor: theme.accentDim + '44' }]}
            onPress={() => { onSelect(s.id); onClose(); }}
            activeOpacity={0.7}
          >
            <View>
              <Text style={[pickerStyles.stationName, { color: !gpsMode && s.id === current ? theme.accent : theme.textPrimary }]}>
                {s.name}
              </Text>
              <Text style={[pickerStyles.stationIsland, { color: theme.muted }]}>{s.island}</Text>
            </View>
            {!gpsMode && s.id === current && (
              <Text style={[pickerStyles.check, { color: theme.accent }]}>✓</Text>
            )}
          </TouchableOpacity>
        ))}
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
  stationName: { fontFamily: 'Courier', fontWeight: '700', fontSize: 15, letterSpacing: 2 },
  stationIsland: { fontFamily: 'Courier', fontSize: 12, letterSpacing: 1, marginTop: 2 },
  check: { fontFamily: 'Courier', fontSize: 16 },
});

const windTideStyles = StyleSheet.create({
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
  title: {
    fontFamily: 'Courier',
    fontWeight: 'bold',
    fontSize: 13,
    letterSpacing: 3,
    marginBottom: 4,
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
  theme: Theme;
  onBuoyPress: (id: string) => void;
  priorityStationId?: string;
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
}

const BuoyGrid = React.memo(function BuoyGrid({
  nearshoreData,
  theme,
  onBuoyPress,
  priorityStationId,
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
}: BuoyGridProps) {
  const [mapH, setMapH] = useState(300);
  const guardedSwipeUp = useCallback(() => { onSwipeUp?.(); }, [onSwipeUp]);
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
          onBuoyPress={onBuoyPress}
          onSwipeUp={guardedSwipeUp}
          onSwipeDown={guardedSwipeDown}
          isHistorical={historicalMode}
          historicalLoading={historicalLoading}
          priorityStationId={priorityStationId}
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
  const { theme, mode: themeMode, setMode: setThemeMode } = useTheme();

  const handleBuoyPress = useCallback((id: string) => {
    Linking.openURL(`https://www.ndbc.noaa.gov/station_page.php?station=${encodeURIComponent(id)}`)
      .catch(() => {});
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
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [howToVisible, setHowToVisible] = useState(false);
  const [priorityBuoyId, setPriorityBuoyId] = useState('51205');
  const [priorityAlert, setPriorityAlert] = useState<PriorityBuoyAlertConfig>(DEFAULT_PRIORITY_ALERT);
  const [priorityAlertLoaded, setPriorityAlertLoaded] = useState(false);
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
  const displayedNearshoreData = historicalMode && historicalQueryDate ? historicalData : nearshoreData;
  const priorityStation = NEARSHORE_STATIONS.find(station => station.id === priorityBuoyId);
  // Header priority data is always live, even while the map is in historical mode.
  const priorityReading = nearshoreData[priorityBuoyId];
  const priorityHistory = nearshoreHistory[priorityBuoyId] ?? [];
  const priorityHeight = priorityReading?.SwH ?? priorityReading?.WVHT ?? null;
  const priorityPeriod = priorityReading?.SwP ?? priorityReading?.DPD ?? null;
  const priorityDirection = priorityReading?.SwD ?? priorityReading?.MWD ?? null;

  useEffect(() => {
    if (!widgetStorage) return;
    widgetStorage.set('priorityStationId', priorityBuoyId);
    widgetStorage.set('priorityStationName', priorityStation?.name ?? priorityBuoyId);
    if (priorityHeight != null) widgetStorage.set('priorityHeightFt', priorityHeight * 3.28084);
    if (priorityPeriod != null) widgetStorage.set('priorityPeriod', priorityPeriod);
    if (priorityDirection != null) widgetStorage.set('priorityDirection', priorityDirection);
    ExtensionStorage.reloadWidget('BUDATPriorityBuoy');
  }, [priorityBuoyId, priorityDirection, priorityHeight, priorityPeriod, priorityStation?.name]);

  useEffect(() => {
    loadPriorityAlert().then(config => {
      setPriorityAlert(config);
      setPriorityBuoyId(config.stationId);
      setPriorityAlertLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (!priorityAlertLoaded) return;
    const next = { ...priorityAlert, stationId: priorityBuoyId };
    savePriorityAlert(next).catch(() => {});
    if (next.enabled) registerSwellAlertTask().catch(() => {});
  }, [priorityAlert, priorityAlertLoaded, priorityBuoyId]);

  useEffect(() => {
    if (!priorityAlertLoaded || !priorityAlert.enabled || priorityHistory.length === 0) return;
    evaluatePriorityAlert({ ...priorityAlert, stationId: priorityBuoyId }, priorityHistory)
      .then(triggered => {
        setPriorityAlert(current => current.wasTriggered === triggered
          ? current
          : { ...current, wasTriggered: triggered });
      })
      .catch(() => {});
  }, [priorityAlert, priorityAlertLoaded, priorityBuoyId, priorityHistory]);


  // ── Station selection ──
  const { station: selectedStation, selectStation } = useSelectedStation();
  const [stationPickerVisible, setStationPickerVisible] = useState(false);
  const [gpsMode, setGPSMode] = useState(false);
  const { station: gpsStation, status: gpsStatus } = useGPSStation(gpsMode);
  const activeStation = gpsMode && gpsStation ? gpsStation : selectedStation;

  // ── Tide data ──
  const [tideOffset, setTideOffset] = useState(0);
  const { predictions, loading: tidesLoading, refetch: refetchTides } = useTideData(activeStation.tideStationId, tideOffset);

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
    const nowHour = nowD.getUTCHours() + nowD.getUTCMinutes() / 60;
    const hr24 = nowD.getUTCHours();
    const min = nowD.getUTCMinutes();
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
  }, [predictions]);

  // ── Wind data ──
  const { data: windData, refetch: refetchWind } = useWindData(activeStation.windStationId);

  // ── Offline / cached data detection ──
  const anyFromCache = nwBuoy.fromCache || neBuoy.fromCache || pauwela.fromCache ||
    waimeaBay.fromCache || hanalei.fromCache || barberspt.fromCache ||
    hilo.fromCache || lanai.fromCache || swBuoy.fromCache || seBuoy.fromCache;

  // ── Pager state ──
  const [pagerHeight, setPagerHeight] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);


  // ── Tide swipe (left = next day, right = prev day) ──
  const tideSwipeX = useRef<number | null>(null);
  const handleTideSwipeStart = useCallback((e: any) => {
    tideSwipeX.current = e.nativeEvent.pageX;
  }, []);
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
        theme={theme}
        onBuoyPress={handleBuoyPress}
        priorityStationId={priorityBuoyId}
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
        <View style={{ height: WIND_INFO_H, justifyContent: 'center', alignItems: 'center', paddingBottom: 30, paddingTop: 80 }}>
          <WindTideBar
            windData={windData}
            tideStation={gpsMode && gpsStatus === 'requesting' ? 'LOCATING…' : activeStation.name}
            nowTideHeight={nowTideHeight}
            nowTideLabel={nowTideLabel}
            onStationPress={() => setStationPickerVisible(true)}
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
            />
          </View>
        )}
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
          </View>
          {historicalMode ? (
            <View style={styles.headerTransport}>
              <TouchableOpacity
                style={[styles.transportButton, { borderColor: theme.accent }]}
                onPress={() => handleHistoricalSpeed(-1)}
              >
                <Text style={[styles.transportText, { color: theme.accent }]}>
                  {historicalPlaying && historicalPlaybackRate < 0 ? `◀${Math.abs(historicalPlaybackRate)}×` : '◀◀'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.transportButton, { borderColor: theme.accent }]}
                onPress={handleToggleHistoricalPlay}
                disabled={historicalPreloading}
              >
                <Text style={[styles.transportText, { color: theme.accent }]}>
                  {historicalPreloading ? '•••' : historicalPlaying ? 'Ⅱ' : '▶'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.transportButton, { borderColor: theme.accent }]}
                onPress={() => handleHistoricalSpeed(1)}
              >
                <Text style={[styles.transportText, { color: theme.accent }]}>
                  {historicalPlaying && historicalPlaybackRate > 1 ? `▶${historicalPlaybackRate}×` : '▶▶'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.liveButton, { borderColor: theme.accent }]}
                onPress={handleExitHistorical}
              >
                <Text style={[styles.liveButtonText, { color: theme.accent }]}>LIVE</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.priorityCluster}>
              <View style={[styles.priorityHeader, { marginRight: 4 }]}>
                <Text style={[styles.priorityName, { color: theme.accent, fontSize: 12, lineHeight: 14 }]} numberOfLines={1}>
                  {priorityStation?.name ?? priorityBuoyId}
                </Text>
                <Text style={[styles.priorityValue, { color: theme.accent, fontSize: 13, lineHeight: 15 }]}>
                  {priorityHeight != null ? `${(priorityHeight * 3.28084).toFixed(1)}ft` : '--'}
                  {priorityPeriod != null ? ` ${Math.round(priorityPeriod)}s` : ''}
                </Text>
                <View style={[styles.priorityDirectionRow, { height: 16 }]}>
                  {priorityDirection != null && (
                    <Svg width={14} height={14}>
                      <Polygon points={arrowPoints(7, 7, 13, (priorityDirection + 180) % 360)} fill={theme.accent} />
                    </Svg>
                  )}
                  <Text style={[styles.priorityDirectionText, { color: theme.accent, fontSize: 13, lineHeight: 15 }]}>
                    {priorityDirection != null ? `${Math.round(priorityDirection)}°` : '--°'}
                  </Text>
                </View>
              </View>
              <PrioritySparkline readings={priorityHistory} color={theme.accent} muted={theme.muted} svgWidth={52} svgHeight={24} />
            </View>
          )}
          <TouchableOpacity
            style={styles.gearButton}
            onPress={() => setSettingsVisible(true)}
            accessibilityLabel="Settings"
          >
            <GearIcon size={20} color={theme.accent} />
          </TouchableOpacity>
        </View>
      </View>
      <View style={[styles.divider, { backgroundColor: theme.accent }]} />


      {/* ── Offline / cached-data banner ── */}
      {anyFromCache && (
        <View style={[styles.offlineBanner, { backgroundColor: theme.accentDim + '44' }]}>
          <Text style={[styles.offlineText, { color: theme.muted }]}>
            CACHED DATA  ·  NO NETWORK
          </Text>
        </View>
      )}

      {/* The map is the sole root screen. */}
      <View
        style={{ flex: 1 }}
        onLayout={e => setPagerHeight(e.nativeEvent.layout.height)}
      >
        {pagerHeight > 0 && renderMapTidePage()}
      </View>

      <Modal visible={settingsVisible} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setSettingsVisible(false)}>
        <SafeAreaView style={[styles.settingsScreen, { backgroundColor: theme.background }]}>
          <View style={[styles.settingsHeader, { borderBottomColor: theme.accent }]}>
            <Text style={[styles.settingsTitle, { color: theme.accent }]}>SETTINGS</Text>
            <TouchableOpacity onPress={() => setSettingsVisible(false)} style={[styles.settingsDone, { borderColor: theme.accent }]}>
              <Text style={[styles.settingsDoneText, { color: theme.accent }]}>DONE</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.settingsBody} contentContainerStyle={{ paddingBottom: 30 }}>
            <TouchableOpacity
              style={[styles.howToButton, { borderColor: theme.accent, marginTop: 0, marginBottom: 30 }]}
              onPress={() => setHowToVisible(true)}
            >
              <Text style={[styles.howToButtonText, { color: theme.accent }]}>HOW TO USE BUDAT</Text>
            </TouchableOpacity>
            <Text style={[styles.settingsLabel, { color: theme.accent }]}>APPEARANCE</Text>
            <View style={styles.dayOptions}>
              {(['day', 'night', 'auto'] as const).map(option => (
                <TouchableOpacity
                  key={option}
                  style={[
                    styles.dayOption,
                    { borderColor: theme.accent },
                    option === themeMode && { backgroundColor: theme.accent },
                  ]}
                  onPress={() => setThemeMode(option)}
                >
                  <Text style={[styles.dayOptionText, { color: option === themeMode ? theme.background : theme.accent }]}>
                    {option.toUpperCase()}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={[styles.settingsLabel, { color: theme.accent }]}>PRIORITY BUOY</Text>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>This buoy’s wave height and period appear in the header.</Text>
            <View style={styles.priorityOptions}>
              {NEARSHORE_STATIONS.map(station => (
                <TouchableOpacity
                  key={station.id}
                  style={[
                    styles.priorityOption,
                    { borderColor: theme.accent },
                    station.id === priorityBuoyId && { backgroundColor: theme.accent },
                  ]}
                  onPress={() => setPriorityBuoyId(station.id)}
                >
                  <Text
                    style={[styles.priorityOptionText, { color: station.id === priorityBuoyId ? theme.background : theme.accent }]}
                    numberOfLines={1}
                  >
                    {station.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.alertTitleRow}>
              <Text style={[styles.settingsLabel, { color: theme.accent }]}>PRIORITY BUOY ALERT</Text>
              <TouchableOpacity
                style={[
                  styles.alertMaster,
                  { borderColor: theme.accent },
                  priorityAlert.enabled && { backgroundColor: theme.accent },
                ]}
                onPress={async () => {
                  if (priorityAlert.enabled) {
                    setPriorityAlert(current => ({ ...current, enabled: false, wasTriggered: false }));
                    return;
                  }
                  if (await requestNotificationPermission()) {
                    setPriorityAlert(current => ({ ...current, enabled: true, wasTriggered: false }));
                  }
                }}
              >
                <Text style={[styles.alertMasterText, { color: priorityAlert.enabled ? theme.background : theme.accent }]}>
                  {priorityAlert.enabled ? 'ON' : 'OFF'}
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.settingsHelp, { color: theme.muted }]}>Notify when any enabled condition is met. Alerts reset after conditions drop below their trigger.</Text>

            {[
              {
                key: 'heightEnabled' as const,
                label: 'HEIGHT REACHES',
                value: `${priorityAlert.heightFt.toFixed(1)}ft`,
                down: () => setPriorityAlert(current => ({ ...current, heightFt: Math.max(0.5, current.heightFt - 0.5), wasTriggered: false })),
                up: () => setPriorityAlert(current => ({ ...current, heightFt: Math.min(50, current.heightFt + 0.5), wasTriggered: false })),
              },
              {
                key: 'periodEnabled' as const,
                label: 'INTERVAL REACHES',
                value: `${priorityAlert.periodSec}s`,
                down: () => setPriorityAlert(current => ({ ...current, periodSec: Math.max(2, current.periodSec - 1), wasTriggered: false })),
                up: () => setPriorityAlert(current => ({ ...current, periodSec: Math.min(30, current.periodSec + 1), wasTriggered: false })),
              },
              {
                key: 'growthEnabled' as const,
                label: 'GETS BIGGER FOR',
                value: `${priorityAlert.growthReadings} READINGS`,
                down: () => setPriorityAlert(current => ({ ...current, growthReadings: Math.max(2, current.growthReadings - 1), wasTriggered: false })),
                up: () => setPriorityAlert(current => ({ ...current, growthReadings: Math.min(8, current.growthReadings + 1), wasTriggered: false })),
              },
            ].map(condition => (
              <View key={condition.key} style={[styles.alertCondition, { borderColor: theme.accentDim }]}>
                <TouchableOpacity
                  style={styles.alertConditionLabel}
                  onPress={() => setPriorityAlert(current => ({ ...current, [condition.key]: !current[condition.key], wasTriggered: false }))}
                >
                  <View style={[styles.alertCheck, { borderColor: theme.accent }, priorityAlert[condition.key] && { backgroundColor: theme.accent }]} />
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
                title: 'PRIORITY BUOY',
                body: 'The header always shows your chosen priority buoy: current height, interval, direction, and a 12-hour sparkline of wave height. Change which buoy is displayed in Settings → Priority Buoy.',
              },
              {
                title: 'SWELL ALERTS',
                body: 'BUDAT can notify you when your priority buoy reaches a target height or interval, or when the swell has been consistently growing. Enable the alert in Settings, check the conditions you care about, and set the thresholds with the +/− buttons. Alerts reset automatically once conditions drop back below the trigger.',
              },
              {
                title: 'LOCK SCREEN WIDGETS',
                body: 'Add a BUDAT widget to your iPhone lock screen or watch face for a live buoy reading without opening the app. Long-press your lock screen, tap Customize, and add the BUDAT widget. You can choose which buoy each widget tracks.',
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
          setGPSMode(false);
          const s = HAWAII_STATIONS.find(st => st.id === id);
          if (s) selectStation(s);
        }}
        onSelectGPS={() => setGPSMode(true)}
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
  priorityCluster: {
    flexDirection: 'row',
    alignItems: 'center',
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
  priorityHeader: {
    width: 118,
    alignItems: 'center',
    justifyContent: 'center',
  },
  priorityName: {
    maxWidth: 118,
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 18,
    lineHeight: 20,
    letterSpacing: 0.2,
  },
  priorityValue: {
    fontFamily: 'Courier',
    fontWeight: '900',
    fontSize: 20,
    lineHeight: 22,
    letterSpacing: -0.8,
  },
  priorityDirectionRow: {
    height: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  priorityDirectionText: {
    fontFamily: 'Courier',
    fontWeight: '800',
    fontSize: 20,
    lineHeight: 22,
    letterSpacing: -0.8,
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
  settingsBody: { padding: 20 },
  settingsLabel: { fontFamily: 'Courier', fontWeight: '900', fontSize: 14, letterSpacing: 1.5 },
  settingsHelp: { fontFamily: 'Courier', fontSize: 11, lineHeight: 17, marginTop: 8 },
  dayOptions: { marginTop: 22, gap: 10 },
  dayOption: {
    height: 48,
    borderWidth: 1,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayOptionText: { fontFamily: 'Courier', fontWeight: '900', fontSize: 13, letterSpacing: 1.5 },
  settingsSelection: { fontFamily: 'Courier', fontSize: 10, letterSpacing: 1, marginTop: 18, textAlign: 'center' },
  priorityOptions: { marginTop: 18, flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  priorityOption: {
    width: '48%',
    height: 42,
    borderWidth: 1,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  priorityOptionText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 11, letterSpacing: 0.5 },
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
    marginTop: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 10,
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
    paddingVertical: 12,
    borderWidth: 1,
    borderRadius: 4,
    alignItems: 'center',
  },
  howToButtonText: { fontFamily: 'Courier', fontWeight: '800', fontSize: 12, letterSpacing: 1.5 },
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
  offlineBanner: {
    paddingVertical: 5,
    alignItems: 'center',
  },
  offlineText: {
    fontFamily: 'Courier',
    fontSize: 11,
    letterSpacing: 2,
  },
});
