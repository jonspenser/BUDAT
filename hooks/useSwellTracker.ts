import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { OFFSHORE_STATIONS } from '../constants/buoys';
import {
  Swell, TrackerState, LatLon,
  buoyObservations, trackSwells, groupSwells, emptyTracker,
  arrivalAt, isGroundswell,
} from '../utils/swells';

const STORAGE_KEY = '@budat/swell_tracker/v1';
const NDBC = 'https://www.ndbc.noaa.gov/data/realtime2/';
const REFRESH_MS = 30 * 60e3;
// The spectral files are ~1.4 MB (45 days) and newest-first, so only the top is
// downloaded: ~4 days on a first run, ~1.5 days after that.
const FIRST_BYTES = 140_000;
const NEXT_BYTES = 50_000;

/** Where arrival times are worked out for. */
export const ISLANDS: { name: string; at: LatLon }[] = [
  { name: 'KAUAI', at: { lat: 22.07, lon: -159.52 } },
  { name: 'OAHU', at: { lat: 21.47, lon: -157.98 } },
  { name: 'MAUI', at: { lat: 20.80, lon: -156.33 } },
  { name: 'BIG ISLAND', at: { lat: 19.60, lon: -155.50 } },
];

export const SOURCE_COORDS: Record<string, LatLon> = Object.fromEntries(
  OFFSHORE_STATIONS.map(s => [s.id, { lat: s.lat, lon: s.lon }]),
);
export const SOURCE_NAMES: Record<string, string> = Object.fromEntries(OFFSHORE_STATIONS.map(s => [s.id, s.name]));

export interface IslandEta { island: string; at: number }
export interface IncomingSwell { swell: Swell; etas: IslandEta[] }

async function fetchHead(url: string, bytes: number): Promise<string> {
  const res = await fetch(url, { headers: { Range: `bytes=0-${bytes - 1}` }, cache: 'no-store' });
  if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function loadBuoyObs(state: TrackerState) {
  const results = await Promise.all(OFFSHORE_STATIONS.map(async st => {
    const after = state.lastT[st.id] ?? 0;
    const bytes = after ? NEXT_BYTES : FIRST_BYTES;
    try {
      const [spec, dir] = await Promise.all([
        fetchHead(`${NDBC}${st.id}.data_spec`, bytes),
        fetchHead(`${NDBC}${st.id}.swdir`, bytes),
      ]);
      return buoyObservations(st.id, spec, dir, after);
    } catch {
      return []; // one buoy offline shouldn't stop the rest
    }
  }));
  return results.flat();
}

/** When a buoy-seen swell's leading edge reaches Maui (may already be past). */
export function mauiArrival(s: Swell): number | null {
  const origin = SOURCE_COORDS[s.originId];
  const onset = s.arrivals[s.originId];
  const maui = ISLANDS.find(i => i.name === 'MAUI');
  if (!origin || onset == null || !maui) return null;
  return arrivalAt(origin, onset, s.tpMax, s.dir, maui.at);
}

/** Island arrival times still ahead for a buoy-seen swell. */
export function upcomingEtas(s: Swell, nowMs: number): IslandEta[] {
  const origin = SOURCE_COORDS[s.originId];
  const onset = s.arrivals[s.originId];
  if (!origin || onset == null) return [];
  return ISLANDS
    .map(i => ({ island: i.name, at: arrivalAt(origin, onset, s.tpMax, s.dir, i.at) }))
    .filter((e): e is IslandEta => e.at != null && e.at > nowMs)
    .sort((a, b) => a.at - b.at);
}

/**
 * Finds every swell in the water from the offshore buoys' full spectra, keeps
 * the list (and its history) on the phone.
 */
export function useSwellTracker() {
  const [state, setState] = useState<TrackerState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const stateRef = useRef<TrackerState | null>(null);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      let base = stateRef.current;
      if (!base) {
        const saved = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
        try { base = saved ? JSON.parse(saved) : null; } catch { base = null; }
        if (!base?.tracks) base = emptyTracker();
      }
      const obs = await loadBuoyObs(base);
      const next = trackSwells(base, obs, Date.now());
      stateRef.current = next;
      setState(next);
      setError(obs.length === 0 && !next.tracks.length ? 'No buoy spectra available' : null);
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
    } catch (e: any) {
      setError(e?.message ?? 'Swell tracking error');
    } finally {
      setNow(Date.now());
      setLoading(false);
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    const tick = setInterval(() => setNow(Date.now()), 60e3);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') refresh(); });
    return () => { clearInterval(timer); clearInterval(tick); sub.remove(); };
  }, [refresh]);

  const swells = state ? groupSwells(state.tracks) : [];
  const active = swells.filter(s => s.status === 'active');
  const past = swells.filter(s => s.status === 'faded');
  const incoming: IncomingSwell[] = active
    .filter(isGroundswell)
    .map(swell => ({ swell, etas: upcomingEtas(swell, now) }))
    .filter(x => x.etas.length > 0)
    .sort((a, b) => a.etas[0].at - b.etas[0].at);
  return { active, past, incoming, now, loading, error, refresh };
}
