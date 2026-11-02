import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getStation, listDevices, recordRun, removeDevice, saveDevice, saveStation } from '../lib/store.js';
import { refreshStation } from '../lib/noaa.js';
import { evaluate } from '../lib/evaluate.js';
import { sendPush } from '../lib/apns.js';
import { STATION_NAMES } from '../lib/types.js';
import type { Reading } from '../lib/types.js';

// Runs every minute. NDBC publishes new files in batches on 10-minute
// boundaries, so polling each minute with If-Modified-Since means a new reading
// is acted on within about a minute of appearing.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).end();
  }
  const devices = await listDevices();
  const stationIds = [...new Set(devices.flatMap(d => d.alerts.map(a => a.stationId)))];

  const rowsByStation: Record<string, Reading[]> = {};
  const updated: string[] = [];
  await Promise.all(stationIds.map(async id => {
    try {
      const { cache, changed } = await refreshStation(id, await getStation(id));
      rowsByStation[id] = cache.rows;
      if (changed) { updated.push(id); await saveStation(id, cache); }
    } catch (error) {
      console.error('[cron] station refresh failed', { id, error });
    }
  }));

  let sent = 0;
  await Promise.all(devices.map(async device => {
    let dirty = false;
    for (const alert of device.alerts) {
      const rows = rowsByStation[alert.stationId];
      if (!rows?.length) continue;
      const { triggered, reasons } = evaluate(alert, rows);
      const was = !!device.triggered[alert.stationId];
      if (triggered === was) continue;
      device.triggered[alert.stationId] = triggered;
      dirty = true;
      if (!triggered) continue;
      const { result, env } = await sendPush(device.token, {
        title: `${STATION_NAMES[alert.stationId] ?? alert.stationId} BUOY ALERT`,
        body: alert.textEnabled ? reasons : undefined,
        sound: alert.soundEnabled,
        badge: alert.badgeEnabled,
      }, device.apnsEnv);
      if (result.ok) { sent++; if (env && env !== device.apnsEnv) device.apnsEnv = env; }
      else if (result.reason === 'Unregistered' || result.reason === 'BadDeviceToken' || result.status === 410) {
        await removeDevice(device.token);
        return;
      } else console.error('[cron] push failed', { station: alert.stationId, result });
    }
    if (dirty) await saveDevice(device);
  }));

  const summary = { devices: devices.length, stations: stationIds.length, updated, sent };
  await recordRun(summary).catch(() => {});
  res.json(summary);
}
