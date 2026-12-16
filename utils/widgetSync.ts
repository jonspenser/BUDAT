import { Platform } from 'react-native';
import { ExtensionStorage } from '@bacons/apple-targets';

const APP_GROUP = 'group.com.budat.app';

// Tells the home and lock screen widgets which tide station the app is showing.
export function syncWidgetTideStation(tideStationId: string, stationName: string): void {
  if (Platform.OS !== 'ios') return;
  try {
    const storage = new ExtensionStorage(APP_GROUP);
    storage.set('tideStationId', tideStationId);
    storage.set('tideStationName', stationName);
    ExtensionStorage.reloadWidget('BUDATTide');
  } catch {
    // Widgets are optional; never let a sync problem affect the app.
  }
}
