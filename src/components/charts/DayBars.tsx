import { Bar, BarChart, ReferenceLine, ResponsiveContainer, YAxis } from 'recharts';

import { CHART } from '@quirenote/core/colors';
import type { DailyChange } from '@quirenote/core/view/overview';
import { CHART_MOTION, withZero } from './anatomy';

// The «За день» card's bars (overview-hero.md § Signed): the net return's change on each of the
// last quote days, in one hue from a 0 line, so a fall is a bar under it. Axis-less, no grid and no
// tooltip: the last day's figure stands above it.
export function DayBars({ data }: { data: DailyChange[] }) {
  // One day compares with nothing; the box keeps its height so the card does not jump.
  if (data.length < 2) return null;
  return (
    <ResponsiveContainer width="100%" height="100%">
      {/* No keyboard layer: with no tooltip it would be an unnamed stop that says nothing. */}
      <BarChart
        data={data}
        margin={{ top: 2, right: 0, left: 0, bottom: 2 }}
        barCategoryGap="28%"
        accessibilityLayer={false}
      >
        <YAxis hide domain={withZero} />
        <ReferenceLine y={0} stroke={CHART.fieldBorder} strokeWidth={1} />
        <Bar
          dataKey="change"
          fill={CHART.accent}
          fillOpacity={0.85}
          radius={2}
          maxBarSize={24}
          {...CHART_MOTION}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
