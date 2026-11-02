import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { BuoyReading, fetchBuoyRows } from './useBuoyData';
import { NEARSHORE_STATIONS } from '../constants/buoys';

export const BUOY_ALERTS_KEY = '@budat/buoy_alerts/v2';

export interface BuoyAlertConfig {
  stationId: string;
  enabled: boolean;
  heightEnabled: boolean;
  heightFt: number;
  periodEnabled: boolean;
  periodSec: number;
  growthEnabled: boolean;
  growthReadings: number;
  soundEnabled: boolean;
  badgeEnabled: boolean;
  textEnabled: boolean;
  graph12hVisible: boolean;
  wasTriggered?: boolean;
}

export function defaultBuoyAlert(stationId: string): BuoyAlertConfig {
  return {
    stationId, enabled: false,
    heightEnabled: true, heightFt: 6,
    periodEnabled: false, periodSec: 15,
    growthEnabled: false, growthReadings: 3,
    soundEnabled: true, badgeEnabled: true, textEnabled: true,
    graph12hVisible: false,
  };
}

export async function loadBuoyAlerts(): Promise<BuoyAlertConfig[]> {
  try {
    const raw = await AsyncStorage.getItem(BUOY_ALERTS_KEY);
    if (raw) return (JSON.parse(raw) as BuoyAlertConfig[]).map(a => ({ ...defaultBuoyAlert(a.stationId), ...a }));
    // Preserve an existing single-buoy alert during migration.
    const legacy = await AsyncStorage.getItem('@budat/priority_buoy_alert/v1');
    if (!legacy) return [];
    const old = JSON.parse(legacy);
    return [{ ...defaultBuoyAlert(old.stationId ?? '51205'), ...old }];
  } catch (error) {
    console.error('[buoy-alert] Failed to load stored alert configuration', {
      storageKey: BUOY_ALERTS_KEY,
      legacyStorageKey: '@budat/priority_buoy_alert/v1',
      error,
    });
    return [];
  }
}

export async function saveBuoyAlerts(alerts: BuoyAlertConfig[]): Promise<void> {
  await AsyncStorage.setItem(BUOY_ALERTS_KEY, JSON.stringify(alerts));
}

export async function sendTestBuoyAlert(config: BuoyAlertConfig): Promise<void> {
  const station = NEARSHORE_STATIONS.find(item => item.id === config.stationId);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${station?.name ?? config.stationId} TEST ALERT`,
      body: config.textEnabled ? 'BUDAT buoy notifications are working.' : undefined,
      sound: config.soundEnabled ? 'default' : undefined,
      badge: config.badgeEnabled ? 1 : undefined,
    },
    trigger: null,
  });
}

export async function evaluateBuoyAlert(config: BuoyAlertConfig, suppliedRows?: BuoyReading[]): Promise<boolean> {
  if (!config.enabled) return false;
  const rows = suppliedRows?.length ? suppliedRows : await fetchBuoyRows(config.stationId);
  const waveRows = rows.filter(row => (row.SwH ?? row.WVHT) != null);
  const latest = waveRows[0];
  if (!latest) return false;
  const heightFt = ((latest.SwH ?? latest.WVHT) as number) * 3.28084;
  const period = latest.SwP ?? latest.DPD;
  const heightHit = config.heightEnabled && heightFt >= config.heightFt;
  const periodHit = config.periodEnabled && period != null && period >= config.periodSec;
  const growthRows = waveRows.slice(0, Math.max(2, config.growthReadings));
  const growthHit = config.growthEnabled && growthRows.length >= config.growthReadings &&
    growthRows.slice(0, config.growthReadings - 1).every((row, index) =>
      ((row.SwH ?? row.WVHT) as number) > ((growthRows[index + 1].SwH ?? growthRows[index + 1].WVHT) as number));
  const triggered = heightHit || periodHit || growthHit;
  if (triggered && !config.wasTriggered) {
    const station = NEARSHORE_STATIONS.find(item => item.id === config.stationId);
    const reasons = [
      heightHit ? `${heightFt.toFixed(1)}ft` : null,
      periodHit && period != null ? `${Math.round(period)}s interval` : null,
      growthHit ? `bigger for ${config.growthReadings} readings` : null,
    ].filter(Boolean).join(' · ');
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `${station?.name ?? config.stationId} BUOY ALERT`,
        body: config.textEnabled ? reasons : undefined,
        sound: config.soundEnabled ? 'default' : undefined,
        badge: config.badgeEnabled ? 1 : undefined,
      },
      trigger: null,
    });
  }
  return triggered;
}

export async function evaluateAllBuoyAlerts(alerts?: BuoyAlertConfig[]): Promise<BuoyAlertConfig[]> {
  const current = alerts ?? await loadBuoyAlerts();
  const next = await Promise.all(current.map(async alert => ({
    ...alert,
    wasTriggered: await evaluateBuoyAlert(alert),
  })));
  if (next.some((alert, i) => alert.wasTriggered !== current[i].wasTriggered)) await saveBuoyAlerts(next);
  return next;
}
