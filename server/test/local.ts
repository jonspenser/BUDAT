import { refreshStation } from '../lib/noaa.js';
import { evaluate } from '../lib/evaluate.js';

const first = await refreshStation('51001', null);
console.log('rows', first.cache.rows.length, first.cache.rows[0]);
const again = await refreshStation('51001', first.cache);
console.log('second poll changed (expect false):', again.changed);
const cfg = { stationId: '51001', enabled: true, heightEnabled: true, heightFt: 5, periodEnabled: true, periodSec: 15,
  growthEnabled: false, growthReadings: 3, soundEnabled: true, badgeEnabled: true, textEnabled: true };
console.log('eval', evaluate(cfg, first.cache.rows));
console.log('eval high threshold', evaluate({ ...cfg, heightFt: 50, periodSec: 40 }, first.cache.rows));
const w = await refreshStation('51201', null);
console.log('waimea', w.cache.rows[0]);
