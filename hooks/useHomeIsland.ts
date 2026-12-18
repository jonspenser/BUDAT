import { useState, useEffect, useCallback } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { IslandId, HOME_ISLAND_KEY, DEFAULT_ISLAND, islandById } from '../constants/islands';

export function useHomeIsland() {
  const [island, setIsland] = useState<IslandId>(DEFAULT_ISLAND);
  // True once storage has been read and no island was ever saved (fresh install).
  const [needsChoice, setNeedsChoice] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(HOME_ISLAND_KEY)
      .then(val => {
        const found = islandById(val);
        if (found) setIsland(found.id); else setNeedsChoice(true);
      })
      .catch(() => {});
  }, []);

  const selectIsland = useCallback((id: IslandId) => {
    setIsland(id);
    setNeedsChoice(false);
    AsyncStorage.setItem(HOME_ISLAND_KEY, id).catch(() => {});
  }, []);

  return { island, selectIsland, needsChoice };
}
