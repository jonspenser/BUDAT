import { useState, useEffect } from 'react';
import { getCoverageEnd, startOfTodayHstUtc } from './useWaveForecast';

// PacIOOS WaveWatch III Hawaii, split into swell and wind waves.
export interface SwellSplitPoint {
  time: Date;
  waveHeightM: number;
  wavePeriod: number;
  waveDirection: number;
  swellHeightM: number;
  swellPeriod: number;
  swellDirection: number;
  windWaveHeightM: number;
  windWavePeriod: number;
  windWaveDirection: number;
}

const BASE = 'https://pae-paha.pacioos.hawaii.edu/erddap/griddap/ww3_hawaii_lon180.json';
const VARS = ['Thgt', 'Tper', 'Tdir', 'shgt', 'sper', 'sdir', 'whgt', 'wper', 'wdir'] as const;
const GRID = 0.05;
const MAX_DAYS = 7;

function isoZ(d: Date): string {
  return d.toISOString().slice(0, 19) + 'Z';
}

export function useSwellSplitForecast(lat: number, lon: number) {
  const [forecast, setForecast] = useState<SwellSplitPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const gLat = (Math.round(lat / GRID) * GRID).toFixed(2);
        const gLon = (Math.round(lon / GRID) * GRID).toFixed(2);
        const now = new Date();
        const start = startOfTodayHstUtc(now);
        const end = new Date(Math.min(
          (await getCoverageEnd()).getTime(),
          now.getTime() + MAX_DAYS * 24 * 3600_000,
        ));
        if (end <= start) throw new Error('WW3 forecast unavailable');

        const dims = `[(${isoZ(start)}):(${isoZ(end)})][0][(${gLat})][(${gLon})]`;
        const query = VARS.map(v => v + dims).join(',');
        const res = await fetch(`${BASE}?${encodeURIComponent(query)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json.error) throw new Error(json.error.message ?? 'ERDDAP error');

        const { columnNames, rows } = json.table as { columnNames: string[]; rows: any[][] };
        const col = (name: string) => columnNames.indexOf(name);
        const num = (r: any[], name: string) => {
          const v = parseFloat(r[col(name)]);
          return isNaN(v) ? 0 : v;
        };

        const pts: SwellSplitPoint[] = rows
          .filter(r => !isNaN(parseFloat(r[col('Thgt')])))
          .map(r => ({
            time:              new Date(r[col('time')]),
            waveHeightM:       num(r, 'Thgt'),
            wavePeriod:        num(r, 'Tper'),
            waveDirection:     num(r, 'Tdir'),
            swellHeightM:      num(r, 'shgt'),
            swellPeriod:       num(r, 'sper'),
            swellDirection:    num(r, 'sdir'),
            windWaveHeightM:   num(r, 'whgt'),
            windWavePeriod:    num(r, 'wper'),
            windWaveDirection: num(r, 'wdir'),
          }))
          .sort((a, b) => a.time.getTime() - b.time.getTime());

        if (!cancelled) setForecast(pts);
      } catch (e: any) {
        if (!cancelled) setError(e.message ?? 'Forecast error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => { cancelled = true; };
  }, [lat, lon]);

  return { forecast, loading, error };
}
