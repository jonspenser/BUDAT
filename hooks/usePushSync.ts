import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { BuoyAlertConfig } from './useBuoyAlerts';

const SERVER_URL = process.env.EXPO_PUBLIC_ALERT_SERVER_URL;
const SERVER_KEY = process.env.EXPO_PUBLIC_ALERT_SERVER_KEY;
export const PUSH_SYNCED_KEY = '@budat/push_synced/v1';

export const pushConfigured = Boolean(SERVER_URL);

// True once the server holds this device's alert config, so the server is the
// one watching buoys and on-device checks would only produce duplicates.
export async function isPushSynced(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(PUSH_SYNCED_KEY)) === '1';
  } catch {
    return false;
  }
}

// Uploads the buoy alerts so the alert server can push the moment NOAA
// publishes a new reading. Returns whether the server accepted them.
export async function syncPushAlerts(alerts: BuoyAlertConfig[]): Promise<boolean> {
  if (!SERVER_URL || Platform.OS !== 'ios') return false;
  try {
    const enabled = alerts.filter(alert => alert.enabled);
    if (enabled.length) {
      const perm = await Notifications.getPermissionsAsync();
      if (!perm.granted) return false;
    }
    const { data: token } = await Notifications.getDevicePushTokenAsync();
    const response = await fetch(`${SERVER_URL}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(SERVER_KEY ? { 'x-budat-key': SERVER_KEY } : {}) },
      body: JSON.stringify({ token, alerts: enabled }),
    });
    const ok = response.ok;
    await AsyncStorage.setItem(PUSH_SYNCED_KEY, ok && enabled.length ? '1' : '0');
    return ok;
  } catch (error) {
    console.warn('[push-sync] Failed to sync alerts with server', { error });
    await AsyncStorage.setItem(PUSH_SYNCED_KEY, '0').catch(() => {});
    return false;
  }
}
