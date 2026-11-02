import type { VercelRequest, VercelResponse } from '@vercel/node';
import { readRun } from '../lib/store.js';

// Shows when the cron last ran and how many times, so the external scheduler can be checked.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).end();
  }
  const { runs, last } = await readRun();
  res.json({ runs, last, now: Date.now() });
}
