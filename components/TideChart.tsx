import React, { useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Path, Circle, Line, Text as SvgText } from 'react-native-svg';
import { TidePrediction } from '../hooks/useTideData';
import { Theme } from '../constants/colors';

interface Props {
  predictions: TidePrediction[];
  width: number;
  height: number;
  theme: Theme;
  dayOffset?: number;
  historicalDate?: { year: number; month: number; day: number } | null;
  playheadHour?: number | null;
}

const PAD_LEFT = 8;
const PAD_RIGHT = 8;
const PAD_TOP = 36;
const PAD_BOT = 36;

function hourToLabel(h: number): string {
  const h24 = h % 24;
  if (h24 === 0) return '12a';
  if (h24 === 12) return '12p';
  if (h24 < 12) return `${h24}a`;
  return `${h24 - 12}p`;
}

function dayOffsetLabel(offset: number): string {
  if (offset === 0) return 'TODAY';
  if (offset === 1) return 'TOMORROW';
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const days = ['SUN','MON','TUE','WED','THU','FRI','SAT'];
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  return `${days[d.getDay()]}  ${months[d.getMonth()]} ${d.getDate()}`;
}

export default function TideChart({ predictions, width, height, theme, dayOffset = 0, historicalDate, playheadHour }: Props) {
  const CHART_HEIGHT = Math.max(height, PAD_TOP + PAD_BOT + 40);
  const chartW = Math.max(width - PAD_LEFT - PAD_RIGHT, 1);
  const chartH = CHART_HEIGHT - PAD_TOP - PAD_BOT;

  // Live view spans today + tomorrow; a historical date stays a single day.
  const spanHours = historicalDate ? 24 : 48;

  type HiloMarker = { x: number; y: number; type: 'H' | 'L'; timeLabel: string; htLabel: string };
  const { path, xTicks, hiloMarkers, now, nowY, nowHeight, nowLabel } = useMemo(() => {
    const empty = { path: '', xTicks: [], hiloMarkers: [] as HiloMarker[], now: null, nowY: null, nowHeight: null, nowLabel: '' };
    if (predictions.length < 2) return empty;

    // Target date based on dayOffset (local time)
    const targetD = historicalDate
      ? new Date(historicalDate.year, historicalDate.month - 1, historicalDate.day)
      : new Date();
    if (!historicalDate) targetD.setDate(targetD.getDate() + dayOffset);
    const targetDate = `${targetD.getFullYear()}-${String(targetD.getMonth()+1).padStart(2,'0')}-${String(targetD.getDate()).padStart(2,'0')}`;

    // Map any prediction time → hours relative to target day midnight.
    // Yesterday's predictions → negative hours, tomorrow's → 24+.
    const toHours = (timeStr: string): number => {
      const [date, time] = timeStr.split(' ');
      if (!time) return 0;
      const [h, m] = time.split(':').map(Number);
      const baseH = h + m / 60;
      if (date === targetDate) return baseH;
      const predMs = new Date(date).getTime();
      const tgtMs  = new Date(targetDate).getTime();
      const diffDays = Math.round((predMs - tgtMs) / 86400000);
      return baseH + diffDays * 24;
    };

    const allHours = predictions.map(p => toHours(p.time));
    const allHeights = predictions.map(p => p.height);

    // Fixed window: target day midnight → 24h (single day) or 48h (two days)
    const WIN_START = 0;
    const WIN_END = spanHours;

    const minH = Math.min(...allHeights) - 0.3;
    const maxH = Math.max(...allHeights) + 0.3;

    const xScale = (hour: number) => ((hour - WIN_START) / (WIN_END - WIN_START)) * chartW;
    const yScale = (ht: number) => chartH - ((ht - minH) / (maxH - minH)) * chartH;

    // Cosine interpolation between each adjacent hilo pair
    const STEPS = 20;
    const interpPts: { x: number; y: number }[] = [];
    for (let i = 0; i < allHours.length - 1; i++) {
      const h0 = allHours[i], h1 = allHours[i + 1];
      const ht0 = allHeights[i], ht1 = allHeights[i + 1];
      for (let s = 0; s < STEPS; s++) {
        const t = s / STEPS;
        const cosT = (1 - Math.cos(t * Math.PI)) / 2;
        const hour = h0 + (h1 - h0) * t;
        if (hour < WIN_START || hour > WIN_END) continue;
        interpPts.push({
          x: xScale(hour),
          y: yScale(ht0 + (ht1 - ht0) * cosT),
        });
      }
    }
    // Include final point if within window
    const lastH = allHours[allHours.length - 1];
    if (lastH <= WIN_END) {
      interpPts.push({
        x: xScale(lastH),
        y: yScale(allHeights[allHeights.length - 1]),
      });
    }

    if (interpPts.length < 2) return empty;

    let pathStr = `M ${interpPts[0].x},${interpPts[0].y}`;
    for (let i = 1; i < interpPts.length; i++) {
      pathStr += ` L ${interpPts[i].x},${interpPts[i].y}`;
    }

    // X-axis ticks: every 3 hours for one day, every 6 for two
    const xTickArr: { x: number; label: string }[] = [];
    const tickStep = spanHours > 24 ? 6 : 3;
    for (let h = WIN_START; h <= WIN_END; h += tickStep) {
      xTickArr.push({ x: xScale(h), label: hourToLabel(h) });
    }

    // Current time (Hawaii = UTC-10)
    const nowD = new Date(Date.now() - 10 * 60 * 60 * 1000);
    const nowHour = playheadHour ?? (nowD.getUTCHours() + nowD.getUTCMinutes() / 60);
    const nowHr24 = Math.floor(nowHour);
    const nowMin = playheadHour != null ? Math.round((nowHour % 1) * 60) : nowD.getUTCMinutes();
    const isPm = nowHr24 >= 12;
    const hr12 = nowHr24 % 12 || 12;
    const nowLabel = `${hr12}:${String(nowMin).padStart(2, '0')}${isPm ? 'p' : 'a'}`;
    const nowX = xScale(nowHour);

    let nowHt: number | null = null;
    for (let i = 0; i < allHours.length - 1; i++) {
      if (nowHour >= allHours[i] && nowHour <= allHours[i + 1]) {
        const t = (nowHour - allHours[i]) / (allHours[i + 1] - allHours[i]);
        const cosT = (1 - Math.cos(t * Math.PI)) / 2;
        nowHt = allHeights[i] + (allHeights[i + 1] - allHeights[i]) * cosT;
        break;
      }
    }
    const nowYVal = nowHt !== null ? yScale(nowHt) : null;

    // Hilo markers — only those within the window
    const hiloArr: HiloMarker[] = [];
    predictions.forEach((p, i) => {
      const hr = allHours[i];
      const ht = allHeights[i];
      if (hr < WIN_START || hr > WIN_END) return;
      const [, timePart] = p.time.split(' ');
      const [hStr, mStr] = (timePart ?? '').split(':');
      const h24 = parseInt(hStr, 10);
      const mn  = parseInt(mStr, 10);
      const isPm = h24 >= 12;
      const h12  = h24 % 12 || 12;
      const tLabel = `${h12}:${String(mn).padStart(2,'0')}${isPm ? 'p' : 'a'}`;
      hiloArr.push({
        x: xScale(hr),
        y: yScale(ht),
        type: p.type,
        timeLabel: tLabel,
        htLabel: `${ht.toFixed(1)}ft`,
      });
    });

    return { path: pathStr, xTicks: xTickArr, hiloMarkers: hiloArr, now: nowX, nowY: nowYVal, nowHeight: nowHt, nowLabel };
  }, [predictions, chartW, chartH, spanHours, dayOffset, historicalDate?.year, historicalDate?.month, historicalDate?.day, playheadHour]);

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      {historicalDate ? (
        <Text style={[styles.dayLabel, { color: theme.accent }]}>
          {`${historicalDate.year}-${String(historicalDate.month).padStart(2, '0')}-${String(historicalDate.day).padStart(2, '0')}`}
        </Text>
      ) : null}
      <Svg width={width} height={CHART_HEIGHT}>

        {/* Two-day view: day labels and a dotted midnight divider */}
        {!historicalDate ? (
          <>
            <Line
              x1={PAD_LEFT + chartW / 2} x2={PAD_LEFT + chartW / 2}
              y1={PAD_TOP - 8} y2={CHART_HEIGHT - PAD_BOT + 6}
              stroke={theme.muted} strokeWidth={1} strokeDasharray="2 4" opacity={0.6}
            />
            <SvgText x={PAD_LEFT + 4} y={12} fontSize={9} fontFamily="Courier" fontWeight="700" letterSpacing={1}
              fill={dayOffset === 0 ? theme.accent : theme.muted}>
              {dayOffsetLabel(dayOffset)}
            </SvgText>
            <SvgText x={PAD_LEFT + chartW / 2 + 6} y={12} fontSize={9} fontFamily="Courier" fontWeight="700" letterSpacing={1}
              fill={theme.muted}>
              {dayOffsetLabel(dayOffset + 1)}
            </SvgText>
          </>
        ) : null}

        {/* X-axis labels */}
        {xTicks.map((tick, i) => (
          <SvgText
            key={i}
            x={PAD_LEFT + tick.x}
            y={CHART_HEIGHT - 4}
            fontSize={9}
            fontFamily="Courier"
            fill={theme.muted}
            textAnchor="middle"
          >
            {tick.label}
          </SvgText>
        ))}

        {/* Hilo markers: dotted vertical line + time + height labels */}
        {hiloMarkers.map((m, i) => {
          // Labels sit inside the curve: under a high tide's peak, above a low
          // tide's trough.
          // Keep the label's text inside the chart at either end.
          const halfW = Math.max(m.htLabel.length * 9, m.timeLabel.length * 8) * 0.3 + 1;
          const cx = Math.min(Math.max(PAD_LEFT + m.x, halfW), width - halfW);
          const cy = PAD_TOP + m.y;
          const up = m.type !== 'H';
          // Stagger a label that would collide with the previous same-side label.
          const prev = hiloMarkers.slice(0, i).reverse().find(p => p.type === m.type);
          const bump = prev && m.x - prev.x < 36 ? 22 : 0;
          // Never let a label reach the TODAY / TOMORROW row at the top
          // (baseline y=12) or the hour labels at the bottom.
          const TOP_MIN = 26;
          const BOTTOM_MAX = CHART_HEIGHT - 16;
          const htLabelY = up
            ? Math.max(cy - 20 - bump, TOP_MIN)
            : Math.min(cy + 28 + bump, BOTTOM_MAX);
          const labelY = htLabelY + (up ? 10 : -10);
          return (
            <React.Fragment key={i}>
<SvgText x={cx} y={htLabelY} fontSize={9} fontFamily="Courier" fill={theme.accent} textAnchor="middle" fontWeight="700">
                {m.htLabel}
              </SvgText>
              <SvgText x={cx} y={labelY} fontSize={8} fontFamily="Courier" fill={theme.muted} textAnchor="middle">
                {m.timeLabel}
              </SvgText>
            </React.Fragment>
          );
        })}

        {/* Tide curve */}
        {path ? (
          <Path
            d={path}
            stroke={theme.accent}
            strokeWidth={2}
            fill="none"
            transform={`translate(${PAD_LEFT}, ${PAD_TOP})`}
          />
        ) : null}

        {/* Current time dot — today only */}
        {(historicalDate || dayOffset === 0) && now !== null && nowY !== null && nowHeight !== null &&
          now >= 0 && now <= chartW && (
          <Circle
            cx={PAD_LEFT + now}
            cy={PAD_TOP + nowY}
            r={5}
            fill={theme.accent}
          />
        )}

      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  dayLabel: {
    position: 'absolute',
    top: 4,
    right: PAD_RIGHT + 4,
    fontFamily: 'Courier',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1,
  },
});
