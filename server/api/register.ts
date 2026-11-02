import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getDevice, removeDevice, saveDevice } from '../lib/store.js';
import { fingerprint } from '../lib/evaluate.js';
import type { BuoyAlertConfig, DeviceRecord } from '../lib/types.js';

// POST { token, alerts }. Replaces the device's alert configuration. An empty
// or fully disabled list removes the device.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).end();
  if (process.env.REGISTER_SECRET && req.headers['x-budat-key'] !== process.env.REGISTER_SECRET) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const { token, alerts } = req.body ?? {};
  if (typeof token !== 'string' || !/^[0-9a-fA-F]{32,200}$/.test(token) || !Array.isArray(alerts)) {
    return res.status(400).json({ error: 'bad request' });
  }
  const clean: BuoyAlertConfig[] = alerts
    .filter((a: any) => a && typeof a.stationId === 'string' && /^\d{5}$/.test(a.stationId) && a.enabled)
    .slice(0, 12)
    .map((a: any) => ({
      stationId: a.stationId,
      enabled: true,
      heightEnabled: !!a.heightEnabled, heightFt: Number(a.heightFt) || 0,
      periodEnabled: !!a.periodEnabled, periodSec: Number(a.periodSec) || 0,
      growthEnabled: !!a.growthEnabled, growthReadings: Math.min(10, Math.max(2, Number(a.growthReadings) || 3)),
      soundEnabled: !!a.soundEnabled, badgeEnabled: !!a.badgeEnabled, textEnabled: !!a.textEnabled,
    }));
  if (!clean.length) {
    await removeDevice(token);
    return res.json({ ok: true, alerts: 0 });
  }
  const prev = await getDevice(token);
  const triggered: Record<string, boolean> = {};
  const fingerprints: Record<string, string> = {};
  for (const a of clean) {
    const fp = fingerprint(a);
    fingerprints[a.stationId] = fp;
    // Unchanged config keeps its edge state; anything new or edited starts fresh.
    triggered[a.stationId] = prev?.fingerprints[a.stationId] === fp ? !!prev.triggered[a.stationId] : false;
  }
  const rec: DeviceRecord = { token, alerts: clean, triggered, fingerprints, apnsEnv: prev?.apnsEnv, updatedAt: Date.now() };
  await saveDevice(rec);
  res.json({ ok: true, alerts: clean.length });
}
