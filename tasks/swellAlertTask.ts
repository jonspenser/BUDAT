import * as TaskManager from 'expo-task-manager';
import * as BackgroundFetch from 'expo-background-fetch';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { checkAndNotify } from '../hooks/useSwellAlerts';
import { SwellRecord } from '../hooks/useSwellLog';
import { evaluateAllBuoyAlerts, loadBuoyAlerts } from '../hooks/useBuoyAlerts';

const TASK_NAME = 'SWELL_ALERT_CHECK';

TaskManager.defineTask(TASK_NAME, async () => {
  try {
    const raw = await AsyncStorage.getItem('@budat/swell_log');
    const records: SwellRecord[] = raw ? JSON.parse(raw) : [];
    const enabled = records.filter(r => r.alertEnabled && r.offshoreFingerprint?.length);
    if (enabled.length) await checkAndNotify(enabled);
    const buoyAlerts = await loadBuoyAlerts();
    if (buoyAlerts.some(alert => alert.enabled)) await evaluateAllBuoyAlerts(buoyAlerts);
    return enabled.length || buoyAlerts.some(alert => alert.enabled)
      ? BackgroundFetch.BackgroundFetchResult.NewData
      : BackgroundFetch.BackgroundFetchResult.NoData;
  } catch {
    return BackgroundFetch.BackgroundFetchResult.Failed;
  }
});

export async function registerSwellAlertTask(): Promise<void> {
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(TASK_NAME);
    if (!isRegistered) {
      await BackgroundFetch.registerTaskAsync(TASK_NAME, {
        minimumInterval: 60 * 30,
        stopOnTerminate: false,
        startOnBoot: false,
      });
    }
  } catch {}
}
