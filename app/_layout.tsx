import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SwellLogProvider } from '../contexts/SwellLogContext';
import { useTheme } from '../hooks/useTheme';
import '../tasks/swellAlertTask';

export default function RootLayout() {
  const { mode, theme } = useTheme();
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SwellLogProvider>
        <StatusBar style={mode === 'night' || (mode === 'auto' && theme.background === '#0a0000') ? 'light' : 'dark'} backgroundColor={theme.background} />
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="index" />
        </Stack>
      </SwellLogProvider>
    </GestureHandlerRootView>
  );
}
