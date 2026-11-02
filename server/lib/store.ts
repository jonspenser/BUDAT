import { Redis } from '@upstash/redis';
import type { DeviceRecord } from './types.js';
import type { StationCache } from './noaa.js';

const redis = new Redis({
  url: (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL)!,
  token: (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN)!,
});

export async function listDevices(): Promise<DeviceRecord[]> {
  const tokens = await redis.smembers('devices');
  if (!tokens.length) return [];
  const recs = await redis.mget<(DeviceRecord | null)[]>(...tokens.map(t => `device:${t}`));
  return recs.filter((r): r is DeviceRecord => !!r);
}

export async function getDevice(token: string): Promise<DeviceRecord | null> {
  return redis.get<DeviceRecord>(`device:${token}`);
}

export async function saveDevice(rec: DeviceRecord): Promise<void> {
  await redis.set(`device:${rec.token}`, rec);
  await redis.sadd('devices', rec.token);
}

export async function removeDevice(token: string): Promise<void> {
  await redis.del(`device:${token}`);
  await redis.srem('devices', token);
}

export async function getStation(id: string): Promise<StationCache | null> {
  return redis.get<StationCache>(`station:${id}`);
}

export async function saveStation(id: string, cache: StationCache): Promise<void> {
  await redis.set(`station:${id}`, cache);
}

export async function recordRun(info: Record<string, unknown>): Promise<void> {
  await redis.incr('stats:runs');
  await redis.set('stats:last', { at: Date.now(), ...info });
}

export async function readRun(): Promise<{ runs: number | null; last: unknown }> {
  const [runs, last] = await Promise.all([redis.get<number>('stats:runs'), redis.get('stats:last')]);
  return { runs, last };
}
