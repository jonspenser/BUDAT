import '../utils/webProxy';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Notifications from 'expo-notifications';
import { SwellLogProvider } from '../contexts/SwellLogContext';
import { useTheme } from '../hooks/useTheme';
import '../tasks/swellAlertTask';
import { registerSwellAlertTask } from '../tasks/swellAlertTask';

Notifications.setNotificationHandler({
  handleNotification: async notification => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: notification.request.content.sound != null,
    shouldSetBadge: notification.request.content.badge != null,
  }),
});

export default function RootLayout() {
  const { mode, theme } = useTheme();
  useEffect(() => {
    const clearBadge = () => Notifications.setBadgeCountAsync(0).catch(() => {});
    clearBadge();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') clearBadge(); });
    // Register the background task at every launch so iOS sees consistent usage
    // and schedules it more reliably, even before the user enables a specific alert.
    registerSwellAlertTask().catch(() => {});
    return () => sub.remove();
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SwellLogProvider>
        <StatusBar style={mode === 'night' || (mode === 'auto' && theme.background === '#0a0000') ? 'light' : 'dark'} backgroundColor={theme.background} />
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="update" options={{ gestureEnabled: true, gestureDirection: 'horizontal' }} />
        </Stack>
      </SwellLogProvider>
    </GestureHandlerRootView>
  );
}
