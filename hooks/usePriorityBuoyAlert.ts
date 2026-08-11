import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { BuoyReading, fetchBuoyRows } from './useBuoyData';
import { NEARSHORE_STATIONS } from '../constants/buoys';

export const PRIORITY_ALERT_KEY = '@budat/priority_buoy_alert/v1';

export interface PriorityBuoyAlertConfig {
  enabled: boolean;
  stationId: string;
  heightEnabled: boolean;
  heightFt: number;
  periodEnabled: boolean;
  periodSec: number;
  growthEnabled: boolean;
  growthReadings: number;
  wasTriggered?: boolean;
}

export const DEFAULT_PRIORITY_ALERT: PriorityBuoyAlertConfig = {
  enabled: false,
  stationId: '51205',
  heightEnabled: true,
  heightFt: 6,
  periodEnabled: false,
  periodSec: 15,
  growthEnabled: false,
  growthReadings: 3,
};

export async function savePriorityAlert(config: PriorityBuoyAlertConfig): Promise<void> {
  await AsyncStorage.setItem(PRIORITY_ALERT_KEY, JSON.stringify(config));
}

export async function loadPriorityAlert(): Promise<PriorityBuoyAlertConfig> {
  try {
    const raw = await AsyncStorage.getItem(PRIORITY_ALERT_KEY);
    return raw ? { ...DEFAULT_PRIORITY_ALERT, ...JSON.parse(raw) } : DEFAULT_PRIORITY_ALERT;
  } catch {
    return DEFAULT_PRIORITY_ALERT;
  }
}

export async function evaluatePriorityAlert(
  config: PriorityBuoyAlertConfig,
  suppliedRows?: BuoyReading[],
): Promise<boolean> {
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
      ((row.SwH ?? row.WVHT) as number) > ((growthRows[index + 1].SwH ?? growthRows[index + 1].WVHT) as number),
    );
  const triggered = heightHit || periodHit || growthHit;

  if (triggered && !config.wasTriggered) {
    const station = NEARSHORE_STATIONS.find(item => item.id === config.stationId);
    const reasons = [
      heightHit ? `${heightFt.toFixed(1)}ft` : null,
      periodHit && period != null ? `${Math.round(period)}s interval` : null,
      growthHit ? `bigger for ${config.growthReadings} readings` : null,
    ].filter(Boolean).join(' · ');
    await Notifications.scheduleNotificationAsync({
      content: { title: `${station?.name ?? config.stationId} BUOY ALERT`, body: reasons },
      trigger: null,
    });
  }

  if (config.wasTriggered !== triggered) {
    await savePriorityAlert({ ...config, wasTriggered: triggered });
  }
  return triggered;
}

