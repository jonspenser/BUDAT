import { useState, useEffect, useCallback } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DAY_THEME, NIGHT_THEME, Theme, getTheme } from '../constants/colors';

export type ThemeMode = 'day' | 'night' | 'auto';

const THEME_MODE_KEY = '@budat/theme_mode/v1';
const modeListeners = new Set<(mode: ThemeMode) => void>();

function themeForMode(mode: ThemeMode): Theme {
  if (mode === 'day') return DAY_THEME;
  if (mode === 'night') return NIGHT_THEME;
  return getTheme();
}

/**
 * Returns the active theme based on Hawaii local time.
 * Re-evaluates every minute so the switch happens automatically
 * at sunrise (~06:00 HST) and sunset (~18:30 HST).
 */
export function useTheme(): { theme: Theme; mode: ThemeMode; setMode: (mode: ThemeMode) => void } {
  const [mode, setModeState] = useState<ThemeMode>('auto');
  const [theme, setTheme] = useState<Theme>(getTheme);

  useEffect(() => {
    const listener = (nextMode: ThemeMode) => {
      setModeState(nextMode);
      setTheme(themeForMode(nextMode));
    };
    modeListeners.add(listener);
    return () => { modeListeners.delete(listener); };
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(THEME_MODE_KEY).then(saved => {
      if (saved === 'day' || saved === 'night' || saved === 'auto') {
        setModeState(saved);
        setTheme(themeForMode(saved));
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    setTheme(themeForMode(mode));
    if (mode !== 'auto') return;
    const id = setInterval(() => setTheme(getTheme()), 60_000);
    return () => clearInterval(id);
  }, [mode]);

  const setMode = useCallback((nextMode: ThemeMode) => {
    modeListeners.forEach(listener => listener(nextMode));
    AsyncStorage.setItem(THEME_MODE_KEY, nextMode).catch(() => {});
  }, []);

  return { theme, mode, setMode };
}
