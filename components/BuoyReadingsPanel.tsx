import React from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Linking } from 'react-native';
import { Theme } from '../constants/colors';
import { NEARSHORE_STATIONS } from '../constants/buoys';
import { BuoyReading } from '../hooks/useBuoyData';
import { ISLANDS } from '../hooks/useSwellTracker';
import { readingArrival, cardinal } from '../utils/swells';
import { clock, dayClock } from '../utils/hawaiiClock';

const MAUI = ISLANDS.find(i => i.name === 'MAUI')!.at;
const MAX_ROWS = 24;

interface Props {
  buoyId: string;
  history: BuoyReading[];   // newest first
  theme: Theme;
  onClose: () => void;
}

/** Recent readings for one buoy, each with when that swell should reach Maui. */
export default function BuoyReadingsPanel({ buoyId, history, theme, onClose }: Props) {
  const station = NEARSHORE_STATIONS.find(s => s.id === buoyId);
  const now = Date.now();
  const rows = history.slice(0, MAX_ROWS);

  return (
    <View style={[styles.wrap, { backgroundColor: theme.background }]}>
      <View style={styles.top}>
        <Text style={[styles.title, { color: theme.accent }]}>{station?.name ?? buoyId} · RECENT</Text>
        <View style={styles.buttons}>
          <TouchableOpacity onPress={() => Linking.openURL(`https://www.ndbc.noaa.gov/station_page.php?station=${encodeURIComponent(buoyId)}`).catch(() => {})} hitSlop={8}>
            <Text style={[styles.btn, { color: theme.accent, borderColor: theme.accent }]}>NDBC ›</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onClose} hitSlop={8}>
            <Text style={[styles.btn, { color: theme.accent, borderColor: theme.accent }]}>CLOSE</Text>
          </TouchableOpacity>
        </View>
      </View>
      <View style={[styles.head, { borderBottomColor: theme.accentDim }]}>
        <Text style={[styles.h, styles.cTime, { color: theme.muted }]}>TIME</Text>
        <Text style={[styles.h, styles.cSwell, { color: theme.muted }]}>SWELL</Text>
        <Text style={[styles.h, styles.cDir, { color: theme.muted }]}>FROM</Text>
        <Text style={[styles.h, styles.cEta, { color: theme.muted }]}>HITS MAUI</Text>
      </View>
      <ScrollView showsVerticalScrollIndicator={false}>
        {rows.length === 0 ? <Text style={[styles.empty, { color: theme.muted }]}>NO READINGS</Text> : null}
        {rows.map((r, i) => {
          const h = r.SwH ?? r.WVHT;
          const p = r.SwP ?? r.DPD;
          const dir = r.SwD ?? r.MWD;
          const eta = station && h != null && p != null
            ? readingArrival({ lat: station.lat, lon: station.lon }, r.timestamp.getTime(), p, dir, MAUI)
            : null;
          return (
            <View key={r.timestamp.getTime()} style={styles.row}>
              <Text style={[styles.v, styles.cTime, { color: theme.muted }]}>{clock(r.timestamp.getTime())}</Text>
              <Text style={[styles.v, styles.cSwell, { color: i === 0 ? theme.accent : theme.textPrimary, fontWeight: i === 0 ? '900' : '400' }]}>
                {h != null ? `${(h * 3.28084).toFixed(1)}ft` : '--'} {p != null ? `${p.toFixed(0)}s` : ''}
              </Text>
              <Text style={[styles.v, styles.cDir, { color: theme.textPrimary }]}>{dir != null ? `${cardinal(dir)} ${Math.round(dir)}°` : '--'}</Text>
              <Text style={[styles.v, styles.cEta, { color: eta != null && eta > now ? theme.accent : theme.muted }]}>
                {eta == null ? '--' : dayClock(eta, now)}
              </Text>
            </View>
          );
        })}
        <Text style={[styles.note, { color: theme.muted }]}>ARRIVAL = WHEN A READING'S SWELL REACHES MAUI AT DEEP-WATER SPEED FOR ITS PERIOD.</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, paddingHorizontal: 16, paddingTop: 10 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  title: { fontFamily: 'Courier', fontWeight: '900', fontSize: 14, letterSpacing: 2 },
  buttons: { flexDirection: 'row', gap: 8 },
  btn: { fontFamily: 'Courier', fontWeight: '900', fontSize: 10, letterSpacing: 1, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 4 },
  head: { flexDirection: 'row', paddingBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  h: { fontFamily: 'Courier', fontSize: 9, letterSpacing: 1.5, fontWeight: '800' },
  row: { flexDirection: 'row', paddingVertical: 4 },
  v: { fontFamily: 'Courier', fontSize: 11 },
  cTime: { width: 62 },
  cSwell: { width: 92 },
  cDir: { width: 72 },
  cEta: { flex: 1 },
  empty: { fontFamily: 'Courier', fontSize: 11, paddingVertical: 12 },
  note: { fontFamily: 'Courier', fontSize: 8.5, lineHeight: 13, marginTop: 10, marginBottom: 24 },
});
