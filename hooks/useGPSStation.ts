import AsyncStorage from '@react-native-async-storage/async-storage';
import { useState, useEffect } from 'react';
import * as Location from 'expo-location';
import { HawaiiStation, TIDE_GAUGES } from '../constants/hawaiiStations';
import { Beach, BEACHES } from '../constants/beaches';

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Last known position, so the app shows your spot right away on the next
// launch while it checks where you are now.
const LAST_LOCATION_KEY = '@budat/last_location/v1';

export type GPSStatus = 'idle' | 'requesting' | 'denied' | 'resolved' | 'error';

export function useGPSStation(enabled: boolean) {
  const [station, setStation] = useState<HawaiiStation | null>(null);
  const [status, setStatus] = useState<GPSStatus>('idle');
  const [distanceMiles, setDistanceMiles] = useState<number | null>(null);
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(null);
  // Nearest well-known beach to the position: its name is shown, and its
  // shoreline is where the precise tide is worked out.
  const [beach, setBeach] = useState<Beach | null>(null);

  useEffect(() => {
    if (!enabled) {
      setStation(null);
      setCoords(null);
      setBeach(null);
      setStatus('idle');
      return;
    }

    let cancelled = false;

    function nearestBeach(latitude: number, longitude: number): Beach {
      let best = BEACHES[0];
      let bd = Infinity;
      for (const b of BEACHES) {
        const d = haversineMiles(latitude, longitude, b.lat, b.lon);
        if (d < bd) { bd = d; best = b; }
      }
      return best;
    }

    function nearestTo(latitude: number, longitude: number) {
      let nearest: HawaiiStation = TIDE_GAUGES[0];
      let minDist = Infinity;
      for (const s of TIDE_GAUGES) {
        const d = haversineMiles(latitude, longitude, s.lat, s.lon);
        if (d < minDist) { minDist = d; nearest = s; }
      }
      return { nearest, minDist };
    }

    async function resolve() {
      setStatus('requesting');
      let hadLast = false;
      try {
        const raw = await AsyncStorage.getItem(LAST_LOCATION_KEY);
        const last = raw ? JSON.parse(raw) : null;
        if (!cancelled && last && typeof last.lat === 'number' && typeof last.lon === 'number') {
          const { nearest, minDist } = nearestTo(last.lat, last.lon);
          setStation(nearest);
          setCoords({ lat: last.lat, lon: last.lon });
          setDistanceMiles(minDist);
          setBeach(nearestBeach(last.lat, last.lon));
          setStatus('resolved');
          hadLast = true;
        }
      } catch {}
      try {
        const { status: perm } = await Location.requestForegroundPermissionsAsync();
        if (perm !== 'granted') {
          if (!cancelled) setStatus('denied');
          return;
        }
        const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (cancelled) return;
        const { latitude, longitude } = loc.coords;

        const { nearest, minDist } = nearestTo(latitude, longitude);

        setStation(nearest);
        setCoords({ lat: latitude, lon: longitude });
        setDistanceMiles(minDist);
        setStatus('resolved');
        setBeach(nearestBeach(latitude, longitude));
        AsyncStorage.setItem(LAST_LOCATION_KEY, JSON.stringify({ lat: latitude, lon: longitude })).catch(() => {});
      } catch {
        // Keep the last known spot if there is one; it was where you last were.
        if (!cancelled && !hadLast) setStatus('error');
      }
    }

    resolve();
    return () => { cancelled = true; };
  }, [enabled]);

  return { station, status, distanceMiles, coords, beach };
}
