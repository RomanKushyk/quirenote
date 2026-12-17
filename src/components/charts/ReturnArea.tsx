import { useId } from 'react';
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from 'recharts';

import { CHART } from '@quirenote/core/colors';
import { daysBetween } from '@quirenote/core/dates';
import type { ReturnPoint } from '@quirenote/core/view/overview';
import { CHART_MOTION } from './anatomy';

// The /overview hero's chart (overview-hero.md § Signed): the net return over the income after
// tax, from the eve. Axis-less, no grid and no tooltip: its figures stand above it, and its legend
// under it names the two hues.
/** The two layers' own range, always holding 0, so a fall reads against the 0 line. */
const withZero = ([min, max]: readonly [number, number]): [number, number] => {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  return lo === hi ? [lo, hi + 1] : [lo, hi];
};

/** A layer's line, or its fill alone: drawn apart, so both fills sit under both lines. */
function layer(key: 'netReturn' | 'income', hue: string, fillId: string, part: 'fill' | 'line') {
  return (
    <Area
      key={`${key}-${part}`}
      type="linear"
      dataKey={key}
      stroke={part === 'line' ? hue : 'none'}
      strokeWidth={2}
      strokeLinejoin="round"
      strokeLinecap="round"
      fill={part === 'fill' ? `url(#${fillId})` : 'none'}
      // 1, because recharts defaults it to 0.6 and it multiplies with the stops.
      fillOpacity={1}
      dot={false}
      activeDot={false}
      {...CHART_MOTION}
    />
  );
}

export function ReturnArea({ data }: { data: ReturnPoint[] | null }) {
  const returnFill = useId();
  const incomeFill = useId();
  // One point draws no chart; the box keeps its height so the card does not jump.
  if (data === null || data.length < 2) return null;
  // Points sit by date, so a week's gap is a week wide.
  const first = data[0].date;
  const rows = data.map((p) => ({ ...p, x: daysBetween(first, p.date) }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      {/* No keyboard layer: with no tooltip it would be an unnamed stop that says nothing. */}
      <AreaChart
        data={rows}
        margin={{ top: 2, right: 0, left: 0, bottom: 0 }}
        accessibilityLayer={false}
      >
        <defs>
          {[
            [returnFill, CHART.accent],
            [incomeFill, CHART.income],
          ].map(([id, hue]) => (
            <linearGradient key={id} id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={hue} stopOpacity={0.32} />
              <stop offset="1" stopColor={hue} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>
        <XAxis hide dataKey="x" type="number" domain={['dataMin', 'dataMax']} />
        <YAxis hide domain={withZero} />
        <ReferenceLine y={0} stroke={CHART.fieldBorder} strokeWidth={1} />
        {layer('netReturn', CHART.accent, returnFill, 'fill')}
        {layer('income', CHART.income, incomeFill, 'fill')}
        {layer('income', CHART.income, incomeFill, 'line')}
        {layer('netReturn', CHART.accent, returnFill, 'line')}
      </AreaChart>
    </ResponsiveContainer>
  );
}
