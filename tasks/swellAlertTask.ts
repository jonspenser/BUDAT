import * as TaskManager from 'expo-task-manager';
import * as BackgroundFetch from 'expo-background-fetch';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { checkAndNotify } from '../hooks/useSwellAlerts';
import { SwellRecord } from '../hooks/useSwellLog';
import { evaluateAllBuoyAlerts, loadBuoyAlerts } from '../hooks/useBuoyAlerts';
import { evaluateTideAlert, loadTideAlert } from '../hooks/useTideAlerts';
import { isPushSynced } from '../hooks/usePushSync';

const TASK_NAME = 'SWELL_ALERT_CHECK';

TaskManager.defineTask(TASK_NAME, async () => {
  try {
    const raw = await AsyncStorage.getItem('@budat/swell_log');
    const records: SwellRecord[] = raw ? JSON.parse(raw) : [];
    const enabled = records.filter(r => r.alertEnabled && r.offshoreFingerprint?.length);
    if (enabled.length) await checkAndNotify(enabled);
    const buoyAlerts = await loadBuoyAlerts();
    if (buoyAlerts.some(alert => alert.enabled) && !(await isPushSynced())) await evaluateAllBuoyAlerts(buoyAlerts);
    const tideAlert = await loadTideAlert();
    if (tideAlert.enabled) await evaluateTideAlert(tideAlert);
    return enabled.length || buoyAlerts.some(alert => alert.enabled) || tideAlert.enabled
      ? BackgroundFetch.BackgroundFetchResult.NewData
      : BackgroundFetch.BackgroundFetchResult.NoData;
  } catch (error) {
    console.error('[alert-task] Background alert execution failed', {
      taskName: TASK_NAME,
      error,
    });
    return BackgroundFetch.BackgroundFetchResult.Failed;
  }
});

export async function registerSwellAlertTask(): Promise<void> {
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(TASK_NAME);
    if (!isRegistered) {
      await BackgroundFetch.registerTaskAsync(TASK_NAME, {
        minimumInterval: 60 * 15,
        stopOnTerminate: false,
        startOnBoot: true,
      });
    }
  } catch (error) {
    console.error('[alert-task] Background alert registration failed', {
      taskName: TASK_NAME,
      error,
    });
    throw error;
  }
}
