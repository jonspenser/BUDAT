import { useState, useEffect } from 'react';
import * as Location from 'expo-location';
import { HawaiiStation, HAWAII_STATIONS } from '../constants/hawaiiStations';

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

// Approximate lat/lon for each HAWAII_STATION (used for nearest-station lookup)
const STATION_COORDS: Record<string, { lat: number; lon: number }> = {
  kahului:    { lat: 20.895, lon: -156.475 },
  hana:       { lat: 20.758, lon: -155.990 },
  lahaina:    { lat: 20.874, lon: -156.681 },
  kihei:      { lat: 20.745, lon: -156.448 },
  honolulu:   { lat: 21.307, lon: -157.867 },
  waianae:    { lat: 21.447, lon: -158.186 },
  nawiliwili: { lat: 21.954, lon: -159.356 },
  hilo:       { lat: 19.730, lon: -155.060 },
  kawaihae:   { lat: 20.036, lon: -155.831 },
  kona:       { lat: 19.642, lon: -155.998 },
  lanai:      { lat: 20.744, lon: -156.882 },
};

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

        let nearest: HawaiiStation = HAWAII_STATIONS[0];
        let minDist = Infinity;
        for (const s of HAWAII_STATIONS) {
          const coords = STATION_COORDS[s.id];
          if (!coords) continue;
          const d = haversineMiles(latitude, longitude, coords.lat, coords.lon);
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
