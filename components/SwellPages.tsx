import React from 'react';
import { View, Text, ScrollView, StyleSheet, TouchableOpacity, RefreshControl } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { Theme } from '../constants/colors';
import { Swell, swellName, isGroundswell, cardinal } from '../utils/swells';
import { IncomingSwell, SOURCE_NAMES, mauiArrival } from '../hooks/useSwellTracker';

import { clock, dayClock, date, inHours } from '../utils/hawaiiClock';

const ft = (v: number) => `${v.toFixed(1)}FT`;
const kind = (s: Swell) => (isGroundswell(s) ? 'GROUNDSWELL' : 'WIND SWELL');
const sources = (s: Swell) => Object.keys(s.arrivals).map(id => SOURCE_NAMES[id] ?? id).join(' · ');

// One plain sentence per swell, e.g. "Long-period NW swell (6.2ft at 17s), projected to hit Maui around THU 4:10A."
const periodWord = (tp: number) => (tp >= 15 ? 'Long-period' : tp >= 12 ? 'Medium-period' : 'Short-period');
function swellBrief(s: Swell, now: number, forecast = false): string {
  const what = `${periodWord(Math.round(s.tpMax))} ${cardinal(s.dir)} swell`;
  if (forecast) {
    const shores = s.originId === 'fcS' ? 'south shores' : 'north shores';
    return `${what} forecast to reach the ${shores} around ${dayClock(s.firstSeen, now)}, ${date(s.firstSeen)}, peaking near ${s.peakFt.toFixed(1)}ft.`;
  }
  if (s.status === 'faded') return `${what} that peaked at ${s.peakFt.toFixed(1)}ft around ${date(s.peakAt)}, now faded.`;
  const size = `${s.hsFt.toFixed(1)}ft at ${Math.round(s.tp)}s`;
  const at = mauiArrival(s);
  if (at == null) return `${what} (${size}) in the water, not aimed at Maui.`;
  const when = `${dayClock(at, now)}, ${date(at)}`;
  return at > now
    ? `${what} (${size}) projected to hit Maui around ${when}.`
    : `${what} (${size}) reached Maui around ${when} and is still running.`;
}

// ── Shared pieces ────────────────────────────────────────────────────────────
function PageHeader({ title, sub, backLabel, backSide, onBack, theme }: {
  title: string; sub: string; backLabel: string; backSide: 'left' | 'right'; onBack: () => void; theme: Theme;
}) {
  const back = (
    <TouchableOpacity onPress={onBack} hitSlop={12} accessibilityLabel={`Back to ${backLabel.toLowerCase()}`}>
      <Text style={[styles.back, { color: theme.accent }]}>{backSide === 'left' ? `‹ ${backLabel}` : `${backLabel} ›`}</Text>
    </TouchableOpacity>
  );
  return (
    <View style={[styles.header, { borderBottomColor: theme.accentDim }]}>
      <View style={styles.headerRow}>
        {backSide === 'left' ? back : <View />}
        {backSide === 'right' ? back : <View />}
      </View>
      <Text style={[styles.title, { color: theme.accent }]}>{title}</Text>
      <Text style={[styles.sub, { color: theme.muted }]}>{sub}</Text>
    </View>
  );
}

function Section({ label, theme }: { label: string; theme: Theme }) {
  return <Text style={[styles.section, { color: theme.muted, borderBottomColor: theme.accentDim }]}>{label}</Text>;
}

function Empty({ text, theme }: { text: string; theme: Theme }) {
  return <Text style={[styles.empty, { color: theme.muted }]}>{text}</Text>;
}

function Card({ s, theme, brief, children }: { s: Swell; theme: Theme; brief?: string; children: React.ReactNode }) {
  return (
    <View style={[styles.card, { borderColor: theme.accentDim }]}>
      <View style={styles.cardTop}>
        <Text style={[styles.name, { color: theme.accent }]}>{swellName(s)}</Text>
        <Text style={[styles.kind, { color: theme.muted }]}>{kind(s)} · {Math.round(s.dir)}°</Text>
      </View>
      {brief ? <Text style={[styles.brief, { color: theme.textPrimary }]}>{brief}</Text> : null}
      {children}
    </View>
  );
}

function Line({ k, v, theme }: { k: string; v: string; theme: Theme }) {
  return (
    <View style={styles.line}>
      <Text style={[styles.k, { color: theme.muted }]}>{k}</Text>
      <Text style={[styles.v, { color: theme.textPrimary }]}>{v}</Text>
    </View>
  );
}

/** Swipe toward the map (left on the past page, right on the future page). */
function usePageSwipe(direction: 'left' | 'right', onBack: () => void) {
  return Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-30, 30])
    .failOffsetY([-20, 20])
    .onEnd(e => {
      if (direction === 'left' ? e.translationX < -50 : e.translationX > 50) onBack();
    });
}

interface PageProps {
  width: number;
  height: number;
  theme: Theme;
  now: number;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onBack: () => void;
}

// ── PAST ─────────────────────────────────────────────────────────────────────
export function PastSwellsPage({ past, active, width, height, theme, now, loading, error, onRefresh, onBack }: PageProps & { past: Swell[]; active: Swell[] }) {
  const swipe = usePageSwipe('left', onBack);
  return (
    <GestureDetector gesture={swipe}>
      <View style={{ width, height, backgroundColor: theme.background }}>
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={theme.accent} colors={[theme.accent]} />}
        >
          <PageHeader title="PAST SWELLS" sub="EVERY SWELL BUDAT HAS PICKED UP AT THE OFFSHORE BUOYS" backLabel="MAP" backSide="right" onBack={onBack} theme={theme} />

          <Section label={`IN THE WATER NOW · ${active.length}`} theme={theme} />
          {active.length === 0 ? <Empty text={loading ? 'READING BUOY SPECTRA…' : error ?? 'NO SWELLS DETECTED YET'} theme={theme} /> : null}
          {active.map(s => (
            <Card key={s.id} s={s} theme={theme} brief={swellBrief(s, now)}>
              <Line k="NOW" v={`${ft(s.hsFt)} ${Math.round(s.tp)}S`} theme={theme} />
              <Line k="PEAK" v={`${ft(s.peakFt)} · ${dayClock(s.peakAt, now)} · ${SOURCE_NAMES[s.peakSourceId] ?? s.peakSourceId}`} theme={theme} />
              <Line k="FIRST SEEN" v={`${dayClock(s.firstSeen, now)} · ${SOURCE_NAMES[s.originId] ?? s.originId}`} theme={theme} />
              <Line k="BUOYS" v={sources(s)} theme={theme} />
            </Card>
          ))}

          <Section label={`FADED · ${past.length}`} theme={theme} />
          {past.length === 0 ? <Empty text="FADED SWELLS COLLECT HERE" theme={theme} /> : null}
          {past.map(s => (
            <Card key={s.id} s={s} theme={theme} brief={swellBrief(s, now)}>
              <Line k="DATES" v={`${date(s.firstSeen)} – ${date(s.lastSeen)}`} theme={theme} />
              <Line k="PEAK" v={`${ft(s.peakFt)} · ${date(s.peakAt)} ${clock(s.peakAt)} · ${SOURCE_NAMES[s.peakSourceId] ?? s.peakSourceId}`} theme={theme} />
              <Line k="BUOYS" v={sources(s)} theme={theme} />
            </Card>
          ))}
        </ScrollView>
      </View>
    </GestureDetector>
  );
}

// ── FUTURE ───────────────────────────────────────────────────────────────────
export function FutureSwellsPage({ incoming, forecast, width, height, theme, now, loading, error, onRefresh, onBack }: PageProps & { incoming: IncomingSwell[]; forecast: Swell[] }) {
  const swipe = usePageSwipe('right', onBack);
  return (
    <GestureDetector gesture={swipe}>
      <View style={{ width, height, backgroundColor: theme.background }}>
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={theme.accent} colors={[theme.accent]} />}
        >
          <PageHeader title="FUTURE SWELLS" sub="ON THE WAY FROM THE BUOYS, THEN FORECAST" backLabel="MAP" backSide="left" onBack={onBack} theme={theme} />

          <Section label={`ON THE WAY · ${incoming.length}`} theme={theme} />
          {incoming.length === 0 ? <Empty text={loading ? 'READING BUOY SPECTRA…' : error ?? 'NOTHING BETWEEN THE BUOYS AND THE ISLANDS'} theme={theme} /> : null}
          {incoming.map(({ swell: s, etas }) => (
            <Card key={s.id} s={s} theme={theme} brief={swellBrief(s, now)}>
              <Line k="SEEN" v={`${dayClock(s.arrivals[s.originId], now)} · ${SOURCE_NAMES[s.originId] ?? s.originId} · ${ft(s.hsFt)}`} theme={theme} />
              {etas.map(e => (
                <Line key={e.island} k={e.island} v={`${dayClock(e.at, now)} · IN ${inHours(e.at, now)}`} theme={theme} />
              ))}
            </Card>
          ))}

          <Section label={`FORECAST · ${forecast.length}`} theme={theme} />
          {forecast.length === 0 ? <Empty text={loading ? 'LOADING FORECAST…' : 'NO NEW SWELLS IN THE 7-DAY FORECAST'} theme={theme} /> : null}
          {forecast.map(s => (
            <Card key={s.id} s={s} theme={theme} brief={swellBrief(s, now, true)}>
              <Line k="ARRIVES" v={`${dayClock(s.firstSeen, now)} · IN ${inHours(s.firstSeen, now)}`} theme={theme} />
              <Line k="PEAK" v={`${ft(s.peakFt)} · ${dayClock(s.peakAt, now)}`} theme={theme} />
              <Line k="WHERE" v={sources(s)} theme={theme} />
            </Card>
          ))}
          <Text style={[styles.note, { color: theme.muted }]}>ARRIVAL TIMES ARE THE LEADING EDGE, FROM DEEP-WATER SWELL SPEED. FORECAST: OPEN-METEO MARINE.</Text>
        </ScrollView>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingBottom: 40 },
  header: { paddingTop: 10, paddingBottom: 12, borderBottomWidth: 1, marginBottom: 6 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  back: { fontFamily: 'Courier', fontWeight: '900', fontSize: 12, letterSpacing: 2 },
  title: { fontFamily: 'Courier', fontWeight: '900', fontSize: 22, letterSpacing: 3 },
  sub: { fontFamily: 'Courier', fontSize: 10, letterSpacing: 1, marginTop: 4 },
  section: { fontFamily: 'Courier', fontWeight: '900', fontSize: 10, letterSpacing: 2.5, marginTop: 18, marginBottom: 8, paddingBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  empty: { fontFamily: 'Courier', fontSize: 11, letterSpacing: 1, paddingVertical: 8 },
  card: { borderWidth: 1, borderRadius: 4, padding: 10, marginBottom: 8 },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6, gap: 8 },
  name: { fontFamily: 'Courier', fontWeight: '900', fontSize: 16, letterSpacing: 1.5 },
  kind: { fontFamily: 'Courier', fontSize: 10, letterSpacing: 1, flexShrink: 1, textAlign: 'right' },
  brief: { fontFamily: 'Courier', fontSize: 12, lineHeight: 17, marginBottom: 8 },
  line: { flexDirection: 'row', gap: 10, paddingVertical: 2 },
  k: { fontFamily: 'Courier', fontSize: 10, letterSpacing: 1, width: 82 },
  v: { fontFamily: 'Courier', fontSize: 11, flex: 1 },
  note: { fontFamily: 'Courier', fontSize: 9, letterSpacing: 0.5, lineHeight: 14, marginTop: 14 },
});
