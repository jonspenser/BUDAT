import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';

export const TIDE_ALERT_KEY = '@budat/tide_alert/v1';

export interface TideAlertConfig {
  enabled: boolean;
  stationId: string;
  stationName: string;
  tideSwitchEnabled: boolean;
  maxEnabled: boolean;
  minEnabled: boolean;
  maxFt: number;
  minFt: number;
  lastEventKey?: string;
}

export const defaultTideAlert: TideAlertConfig = {
  enabled: false,
  stationId: '1615395',
  stationName: 'KAHULUI',
  tideSwitchEnabled: true,
  maxEnabled: true,
  minEnabled: true,
  maxFt: 3,
  minFt: 0,
};

export async function loadTideAlert(): Promise<TideAlertConfig> {
  try {
    const raw = await AsyncStorage.getItem(TIDE_ALERT_KEY);
    if (!raw) return defaultTideAlert;
    const stored = JSON.parse(raw);
    return {
      ...defaultTideAlert,
      ...stored,
      tideSwitchEnabled: stored.tideSwitchEnabled ?? ((stored.highEnabled ?? true) || (stored.lowEnabled ?? true)),
    };
  } catch {
    return defaultTideAlert;
  }
}

export async function saveTideAlert(config: TideAlertConfig): Promise<void> {
  await AsyncStorage.setItem(TIDE_ALERT_KEY, JSON.stringify(config));
}

export async function sendTestTideAlert(stationName: string): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${stationName} TEST TIDE ALERT`,
      body: 'BUDAT tide notifications are working.',
      sound: 'default',
      badge: 1,
    },
    trigger: null,
  });
}

function dateString(date: Date): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
}

export async function evaluateTideAlert(config?: TideAlertConfig): Promise<TideAlertConfig> {
  const current = config ?? await loadTideAlert();
  if (!current.enabled) return current;
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter` +
    `?product=predictions&application=budat&begin_date=${dateString(today)}` +
    `&end_date=${dateString(tomorrow)}&datum=MLLW&station=${current.stationId}` +
    `&time_zone=lst_ldt&interval=hilo&units=english&format=json`;
  const response = await fetch(url, { cache: 'no-store' });
  const json = await response.json();
  if (json.error) throw new Error(json.error.message ?? 'Tide API error');
  const now = Date.now();
  const upcoming = (json.predictions ?? [])
    .map((p: any) => ({ ...p, height: Number(p.v), timeMs: new Date(String(p.t).replace(' ', 'T')).getTime() }))
    .filter((p: any) => Number.isFinite(p.height) && p.timeMs >= now - 30 * 60_000)
    .sort((a: any, b: any) => a.timeMs - b.timeMs)[0];
  if (!upcoming) return current;
  const isSwitch = current.tideSwitchEnabled && (upcoming.type === 'H' || upcoming.type === 'L');
  const isMax = current.maxEnabled && upcoming.type === 'H' && upcoming.height >= current.maxFt;
  const isMin = current.minEnabled && upcoming.type === 'L' && upcoming.height <= current.minFt;
  if (!isSwitch && !isMax && !isMin) return current.lastEventKey ? { ...current, lastEventKey: undefined } : current;
  const eventKey = `${upcoming.t}/${upcoming.type}/${upcoming.v}`;
  if (eventKey === current.lastEventKey) return current;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${current.stationName} TIDE ALERT`,
      body: `${upcoming.type === 'H' ? 'High' : 'Low'} tide ${upcoming.height.toFixed(1)}ft at ${String(upcoming.t).split(' ')[1]}`,
      sound: 'default',
      badge: 1,
    },
    trigger: null,
  });
  const next = { ...current, lastEventKey: eventKey };
  await saveTideAlert(next);
  return next;
}
