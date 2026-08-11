import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, PanResponder } from 'react-native';
import { Theme } from '../constants/colors';

export interface HistoricalDate {
  year: number;
  month: number; // 1–12
  day: number;   // 1–31
  hour?: number | null; // 0–23 HST; null/undefined = whole-day average
}

interface Props {
  date: HistoricalDate;
  minYear: number;
  maxYear: number;
  onDateChange: (date: HistoricalDate) => void;
  theme: Theme;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
type SpinField = 'mm' | 'dd' | 'yyyy' | 'hh';

function DialColumn({ children, onSpin }: { children: React.ReactNode; onSpin: (delta: 1 | -1) => void }) {
  const onSpinRef = useRef(onSpin);
  onSpinRef.current = onSpin;
  const lastStep = useRef(0);

  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (_event, gesture) =>
      Math.abs(gesture.dy) >= 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { lastStep.current = 0; },
    onPanResponderMove: (_event, gesture) => {
      const step = Math.trunc(-gesture.dy / 18);
      while (lastStep.current < step) {
        onSpinRef.current(1);
        lastStep.current += 1;
      }
      while (lastStep.current > step) {
        onSpinRef.current(-1);
        lastStep.current -= 1;
      }
    },
    onPanResponderRelease: (_event, gesture) => {
      if (lastStep.current === 0 && Math.abs(gesture.dy) >= 8) {
        onSpinRef.current(gesture.dy < 0 ? 1 : -1);
      }
      lastStep.current = 0;
    },
  })).current;

  return (
    <View style={styles.col} {...responder.panHandlers}>
      {children}
    </View>
  );
}

export default function HistoricalDateEntry({ date, minYear, maxYear, onDateChange, theme }: Props) {
  const [mm, setMm] = useState(pad2(date.month));
  const [dd, setDd] = useState(pad2(date.day));
  const [yyyy, setYyyy] = useState(String(date.year));
  const [hh, setHh] = useState(date.hour != null ? pad2(date.hour) : '');

  useEffect(() => {
    setMm(pad2(date.month));
    setDd(pad2(date.day));
    setYyyy(String(date.year));
    setHh(date.hour != null ? pad2(date.hour) : '');
  }, [date.year, date.month, date.day, date.hour]);

  // Normalize whatever is currently typed into a valid date + optional hour
  const parseCurrent = (): Required<Omit<HistoricalDate, 'hour'>> & { hour: number | null } => {
    const year = Math.min(maxYear, Math.max(minYear, parseInt(yyyy, 10) || maxYear));
    const month = Math.min(12, Math.max(1, parseInt(mm, 10) || 1));
    const daysInMonth = new Date(year, month, 0).getDate();
    const day = Math.min(daysInMonth, Math.max(1, parseInt(dd, 10) || 1));
    const hour = hh === '' ? null : Math.min(23, Math.max(0, parseInt(hh, 10) || 0));
    return { year, month, day, hour };
  };

  const apply = (year: number, month: number, day: number, hour: number | null, submit = false) => {
    setYyyy(String(year));
    setMm(pad2(month));
    setDd(pad2(day));
    setHh(hour != null ? pad2(hour) : '');
    if (submit) onDateChange({ year, month, day, hour });
  };

  // Wheel path — each arrow tap spins one field and commits immediately.
  // Month/day/hour wrap; year clamps at the archive range. The hour wheel has
  // an extra '--' position below 0 meaning "whole-day average".
  const spin = (field: SpinField, delta: number) => {
    let { year, month, day, hour } = parseCurrent();
    switch (field) {
      case 'mm':
        month = ((month - 1 + delta) % 12 + 12) % 12 + 1;
        break;
      case 'dd': {
        const dim = new Date(year, month, 0).getDate();
        day = ((day - 1 + delta) % dim + dim) % dim + 1;
        break;
      }
      case 'yyyy':
        year = Math.min(maxYear, Math.max(minYear, year + delta));
        break;
      case 'hh': {
        // 25-position wheel: -- (null), 0 … 23
        const cur = hour == null ? -1 : hour;
        let next = cur + delta;
        if (next < -1) next = 23;
        if (next > 23) next = -1;
        hour = next === -1 ? null : next;
        break;
      }
    }
    // Re-clamp day when month/year change shortens the month
    const dim = new Date(year, month, 0).getDate();
    if (day > dim) day = dim;
    apply(year, month, day, hour);
    onDateChange({ year, month, day, hour });
  };

  const wheelLabel = (field: SpinField, offset: number): string => {
    const { year, month, day, hour } = parseCurrent();
    if (field === 'mm') return pad2(((month - 1 + offset) % 12 + 12) % 12 + 1);
    if (field === 'dd') {
      const dim = new Date(year, month, 0).getDate();
      return pad2(((day - 1 + offset) % dim + dim) % dim + 1);
    }
    if (field === 'yyyy') return String(Math.min(maxYear, Math.max(minYear, year + offset)));
    const index = hour == null ? 0 : hour + 1;
    const wrapped = (index + offset + 25) % 25;
    return wrapped === 0 ? '--' : pad2(wrapped - 1);
  };

  const column = (field: SpinField, wide = false) => {
    const values = [-2, -1, 0, 1, 2].map(offset => wheelLabel(field, offset));
    return (
      <DialColumn onSpin={delta => spin(field, delta)}>
        <Text style={[styles.wheelFar, wide && styles.wheelYear, { color: theme.muted }]}>{values[0]}</Text>
        <Text style={[styles.wheelSide, wide && styles.wheelYear, { color: theme.muted }]}>{values[1]}</Text>
        <View style={[styles.wheelCenter, wide && styles.wheelYear, { borderColor: theme.accentDim }]}>
          <Text style={[styles.wheelValue, { color: theme.textPrimary }]}>{values[2]}</Text>
        </View>
        <Text style={[styles.wheelSide, wide && styles.wheelYear, { color: theme.muted }]}>{values[3]}</Text>
        <Text style={[styles.wheelFar, wide && styles.wheelYear, { color: theme.muted }]}>{values[4]}</Text>
      </DialColumn>
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        {column('mm')}
        <Text style={[styles.sep, { color: theme.muted }]}>/</Text>
        {column('dd')}
        <Text style={[styles.sep, { color: theme.muted }]}>/</Text>
        {column('yyyy', true)}
        <Text style={[styles.sep, { color: theme.muted }]}>·</Text>
        {column('hh')}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 4,
    alignItems: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  col: {
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 124,
    paddingVertical: 0,
    overflow: 'hidden',
  },
  wheelSide: {
    fontFamily: 'System',
    fontWeight: '400',
    fontSize: 16,
    lineHeight: 23,
    minWidth: 45,
    textAlign: 'center',
    opacity: 0.55,
  },
  wheelFar: {
    fontFamily: 'System',
    fontWeight: '400',
    fontSize: 14,
    lineHeight: 19,
    minWidth: 45,
    textAlign: 'center',
    opacity: 0.2,
  },
  wheelCenter: {
    minWidth: 45,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 7,
    backgroundColor: 'rgba(128,128,128,0.14)',
  },
  wheelYear: {
    minWidth: 70,
  },
  wheelValue: {
    fontFamily: 'System',
    fontWeight: '500',
    fontSize: 20,
  },
  sep: {
    fontFamily: 'Courier',
    fontWeight: '700',
    fontSize: 15,
  },
});
