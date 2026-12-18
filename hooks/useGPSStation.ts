import { useState, useEffect } from 'react';
import * as Location from 'expo-location';
import { HawaiiStation, TIDE_GAUGES } from '../constants/hawaiiStations';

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

export type GPSStatus = 'idle' | 'requesting' | 'denied' | 'resolved' | 'error';

export function useGPSStation(enabled: boolean) {
  const [station, setStation] = useState<HawaiiStation | null>(null);
  const [status, setStatus] = useState<GPSStatus>('idle');
  const [distanceMiles, setDistanceMiles] = useState<number | null>(null);
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(null);

  useEffect(() => {
    if (!enabled) {
      setStation(null);
      setCoords(null);
      setStatus('idle');
      return;
    }

    let cancelled = false;

    async function resolve() {
      setStatus('requesting');
      try {
        const { status: perm } = await Location.requestForegroundPermissionsAsync();
        if (perm !== 'granted') {
          if (!cancelled) setStatus('denied');
          return;
        }
        const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (cancelled) return;
        const { latitude, longitude } = loc.coords;

        let nearest: HawaiiStation = TIDE_GAUGES[0];
        let minDist = Infinity;
        for (const s of TIDE_GAUGES) {
          const d = haversineMiles(latitude, longitude, s.lat, s.lon);
          if (d < minDist) { minDist = d; nearest = s; }
        }

        setStation(nearest);
        setCoords({ lat: latitude, lon: longitude });
        setDistanceMiles(minDist);
        setStatus('resolved');
      } catch {
        if (!cancelled) setStatus('error');
      }
    }

    resolve();
    return () => { cancelled = true; };
  }, [enabled]);

  return { station, status, distanceMiles, coords };
}
