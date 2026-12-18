import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import * as Speech from 'expo-speech';
import { useTheme } from '../hooks/useTheme';
import { useHomeIsland } from '../hooks/useHomeIsland';
import { ISLANDS, getIsland } from '../constants/islands';
import { fetchBuoyRows, BuoyReading } from '../hooks/useBuoyData';
import { buildSwellUpdate, stationsFor, SwellUpdate, forSpeech, peakClock, nwSwellKey } from '../utils/swellUpdate';
import { NEARSHORE_STATIONS } from '../constants/buoys';
import { ProjectionRecord, loadProjectionLog, finishedProjections, correctionFor, revisedPeak } from '../utils/projectionLog';

const buoyName = (id: string) => (NEARSHORE_STATIONS.find(s => s.id === id)?.name ?? id).replace(' BUOY', '');
const fmtH = (h: number) => `${Math.abs(h) < 1 ? Math.round(Math.abs(h) * 60) + ' min' : Math.abs(h).toFixed(1).replace(/\.0$/, '') + ' h'}`;

const HOUR = 3600_000;

async function loadRows(ids: string[]): Promise<Record<string, BuoyReading[] | undefined>> {
  const entries = await Promise.all(
    ids.map(async id => {
      try { return [id, await fetchBuoyRows(id)] as const; }
      catch { return [id, undefined] as const; } // offline buoy → handled in the text
    }),
  );
  return Object.fromEntries(entries);
}

export default function SwellUpdateScreen() {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const { island: islandId, selectIsland } = useHomeIsland();
  const island = getIsland(islandId);
  const [update, setUpdate] = useState<SwellUpdate | null>(null);
  const [loading, setLoading] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const rowsRef = useRef<Record<string, BuoyReading[] | undefined>>({});
  const [projLog, setProjLog] = useState<ProjectionRecord[]>([]);

  const refresh = useCallback(async () => {
    setLoading(true);
    rowsRef.current = await loadRows(stationsFor(island));
    setUpdate(buildSwellUpdate(island, rowsRef.current));
    setProjLog(await loadProjectionLog());
    setLoading(false);
  }, [island]);

  // Build on open and when the island changes, then again at the top of every hour.
  useEffect(() => {
    Speech.stop();
    setSpeaking(false);
    refresh();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const msToHour = HOUR - (Date.now() % HOUR) + 60_000; // a minute past, so new buoy rows are in
      timer = setTimeout(() => { refresh(); schedule(); }, msToHour);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [refresh]);

  useEffect(() => () => { Speech.stop(); }, []);

  const toggleListen = useCallback(() => {
    if (!update) return;
    if (speaking) { Speech.stop(); setSpeaking(false); return; }
    setSpeaking(true);
    Speech.speak(forSpeech(update.text), {
      language: 'en-US',
      rate: 0.95,
      onDone: () => setSpeaking(false),
      onStopped: () => setSpeaking(false),
      onError: () => setSpeaking(false),
    });
  }, [update, speaking]);

  // Show each sentence on its own line, title separately.
  const body = update ? update.text.slice(update.title.length + 1).trim() : '';
  const sentences = body.match(/[^.]+(\.\d+[^.]*)*\./g)?.map(s => s.trim()) ?? [body];

  return (
    <View style={[styles.container, { backgroundColor: theme.background, paddingTop: insets.top + 8 }]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
          <Text style={[styles.back, { color: theme.accent }]}>‹ BACK</Text>
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: theme.accent }]}>SWELL UPDATE</Text>
        <View style={{ width: 60 }} />
      </View>
      <View style={[styles.divider, { backgroundColor: theme.accent }]} />

      <View style={styles.islandRow}>
        {ISLANDS.map(isl => {
          const on = isl.id === island.id;
          return (
            <TouchableOpacity
              key={isl.id}
              onPress={() => selectIsland(isl.id)}
              style={[styles.islandChip, { borderColor: theme.accent }, on && { backgroundColor: theme.accent }]}
            >
              <Text style={[styles.islandChipText, { color: on ? theme.background : theme.accent }]} numberOfLines={1}>
                {isl.name.toUpperCase()}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: insets.bottom + 120 }}>
        {loading && !update ? (
          <ActivityIndicator color={theme.accent} style={{ marginTop: 40 }} />
        ) : update ? (
          <>
            <Text style={[styles.title, { color: theme.accent }]}>{update.title.toUpperCase()}</Text>
            {sentences.map((s, i) => (
              <Text key={i} style={[styles.sentence, { color: theme.textPrimary }]}>{s}</Text>
            ))}
            <Text style={[styles.foot, { color: theme.muted }]}>
              Built on your phone from NOAA buoy data and refreshed every hour.
              {update.estimated ? ' Readings marked as estimates come from nearby buoys, because that buoy is offline.' : ''}
              {' '}Peak times are based on past swells and can be off by a few hours.
            </Text>
            {(() => {
              // Peak check: how past projections did, what BUDAT has learned, and revised peaks.
              const now = Date.now();
              const sector = nwSwellKey(rowsRef.current)?.sector;
              const done = finishedProjections(projLog).slice(0, 4);
              const learned = Array.from(new Set(projLog.filter(r => r.actualT != null).map(r => r.buoyId)))
                .map(id => ({ id, c: correctionFor(projLog, id, sector) }))
                .filter(x => x.c && Math.abs(x.c.hours) >= 0.25);
              const revised = stationsFor(island).filter(id => id !== '51001' && id !== '51101')
                .map(id => ({ id, t: revisedPeak(rowsRef.current[id], now) }))
                .filter((x): x is { id: string; t: number } => x.t != null);
              const lines: string[] = [];
              for (const r of revised) lines.push(`${buoyName(r.id)} is still climbing. From how its rise is leveling off, the revised peak is around ${peakClock(r.t, now)}.`);
              for (const r of done) {
                const miss = (r.actualT! - r.projectedT) / 3600_000;
                lines.push(`${buoyName(r.buoyId)}: projected ${peakClock(r.projectedT, now)}, actual ${peakClock(r.actualT!, now)}${Math.abs(miss) < 0.5 ? ', on time.' : ` (${fmtH(miss)} ${miss > 0 ? 'late' : 'early'}).`}`);
              }
              for (const { id, c } of learned) lines.push(`Learned: ${buoyName(id)} projections now shift ${c!.hours > 0 ? 'later' : 'earlier'} by ${fmtH(c!.hours)} (average of the last ${c!.samples} swell${c!.samples > 1 ? 's' : ''}${c!.bySector ? ` from the ${sector}` : ''}).`);
              if (!lines.length) lines.push('No peak projections have been checked yet. Each time a buoy actually peaks, BUDAT compares it with what it projected and adjusts future projections for that buoy.');
              return (
                <View style={{ marginTop: 22 }}>
                  <Text style={[styles.title, { color: theme.accent, marginBottom: 8 }]}>PEAK CHECK</Text>
                  {lines.map((l, i) => <Text key={i} style={[styles.foot, { color: theme.muted, marginTop: 4 }]}>{l}</Text>)}
                </View>
              );
            })()}
          </>
        ) : null}
      </ScrollView>

      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 14, backgroundColor: theme.background }]}>
        <TouchableOpacity
          onPress={toggleListen}
          disabled={!update}
          style={[styles.listenBtn, { borderColor: theme.accent }, speaking && { backgroundColor: theme.accent }]}
          accessibilityLabel={speaking ? 'Stop reading the update' : 'Listen to the update'}
        >
          <Text style={[styles.listenText, { color: speaking ? theme.background : theme.accent }]}>
            {speaking ? '■  STOP' : '▶  LISTEN'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={refresh} disabled={loading} style={styles.refreshBtn}>
          <Text style={[styles.refreshText, { color: theme.muted }]}>{loading ? 'UPDATING…' : 'REFRESH'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 8 },
  back: { fontSize: 14, fontWeight: '700', letterSpacing: 1, width: 60 },
  headerTitle: { fontSize: 16, fontWeight: '800', letterSpacing: 2 },
  divider: { height: 1, opacity: 0.6 },
  islandRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 14, paddingTop: 12 },
  islandChip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  islandChipText: { fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  title: { fontSize: 14, fontWeight: '800', letterSpacing: 1.5, marginBottom: 12 },
  sentence: { fontSize: 17, lineHeight: 25, marginBottom: 10 },
  foot: { fontSize: 12, lineHeight: 17, marginTop: 14 },
  bottomBar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 12, alignItems: 'center' },
  listenBtn: { borderWidth: 2, borderRadius: 28, paddingVertical: 14, paddingHorizontal: 44 },
  listenText: { fontSize: 18, fontWeight: '800', letterSpacing: 2 },
  refreshBtn: { marginTop: 10 },
  refreshText: { fontSize: 11, fontWeight: '700', letterSpacing: 1.5 },
});
