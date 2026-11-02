import type { BuoyAlertConfig, Reading } from './types.js';

export function fingerprint(c: BuoyAlertConfig): string {
  return JSON.stringify([c.heightEnabled && c.heightFt, c.periodEnabled && c.periodSec, c.growthEnabled && c.growthReadings]);
}

// Same rules as evaluateBuoyAlert in hooks/useBuoyAlerts.ts. Rows are newest-first.
export function evaluate(config: BuoyAlertConfig, rows: Reading[]) {
  const waveRows = rows.filter(r => (r.SwH ?? r.WVHT) != null);
  const latest = waveRows[0];
  if (!latest) return { triggered: false, reasons: '' };
  const heightFt = ((latest.SwH ?? latest.WVHT) as number) * 3.28084;
  const period = latest.SwP ?? latest.DPD;
  const heightHit = config.heightEnabled && heightFt >= config.heightFt;
  const periodHit = config.periodEnabled && period != null && period >= config.periodSec;
  const n = Math.max(2, config.growthReadings);
  const growthRows = waveRows.slice(0, n);
  const growthHit = config.growthEnabled && growthRows.length >= config.growthReadings &&
    growthRows.slice(0, config.growthReadings - 1).every((row, i) =>
      ((row.SwH ?? row.WVHT) as number) > ((growthRows[i + 1].SwH ?? growthRows[i + 1].WVHT) as number));
  const reasons = [
    heightHit ? `${heightFt.toFixed(1)}ft` : null,
    periodHit && period != null ? `${Math.round(period)}s interval` : null,
    growthHit ? `bigger for ${config.growthReadings} readings` : null,
  ].filter(Boolean).join(' · ');
  return { triggered: heightHit || periodHit || growthHit, reasons };
}
