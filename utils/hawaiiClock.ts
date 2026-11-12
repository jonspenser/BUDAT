// Hawaii time (UTC-10, no DST) formatting shared by the swell pages and buoy readings.
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const hst = (ms: number) => new Date(ms - 10 * 3600e3);

export function clock(ms: number): string {
  const d = hst(ms);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, '0')}${h >= 12 ? 'P' : 'A'}`;
}

/** "TODAY 3:20P", "TMRW 4:10A", "YDAY 9:00P", or "THU 4:10A". */
export function dayClock(ms: number, nowMs: number): string {
  const a = hst(ms), b = hst(nowMs);
  const dayDiff = Math.round((Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())
    - Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate())) / 86400e3);
  const day = dayDiff === 0 ? 'TODAY' : dayDiff === 1 ? 'TMRW' : dayDiff === -1 ? 'YDAY' : DAYS[a.getUTCDay()];
  return `${day} ${clock(ms)}`;
}

export function date(ms: number): string {
  const d = hst(ms);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

export function inHours(ms: number, nowMs: number): string {
  const h = (ms - nowMs) / 3600e3;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))}M` : h < 48 ? `${Math.round(h)}H` : `${Math.round(h / 24)}D`;
}
