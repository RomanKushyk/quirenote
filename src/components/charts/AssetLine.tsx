import { Line, LineChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from 'recharts';

import { CHART, SERIES } from '@quirenote/core/colors';
import { daysBetween } from '@quirenote/core/dates';
import type { PeriodWindow } from '@quirenote/core/period';
import type { ColorKey } from '@quirenote/core/types';
import type { AssetLineData } from '../../hooks/slices';
import { CHART_MOTION } from './anatomy';

// An /overview asset row's line (overview-row-lines.md § Signed): a word-sized picture of the asset's
// return over the period, axis-less, in the asset's hue with no fill, over a line at its 0. A day with
// no value is a null point, so the line breaks there instead of dropping to 0.
/** The line's own range, always holding its 0; a flat one runs across the middle. */
const rangeWith =
  (zero: number) =>
  ([min, max]: readonly [number, number]): [number, number] => {
    const [lo, hi] = [Math.min(zero, min), Math.max(zero, max)];
    return lo === hi ? [lo - 1, hi + 1] : [lo, hi];
  };

export function AssetLine({
  line,
  window,
  colorKey,
}: {
  line: AssetLineData | null;
  window: PeriodWindow | undefined;
  colorKey: ColorKey;
}) {
  // No line keeps its row's box, with no 0 line in it.
  if (line === null || window === undefined) return null;
  // Points sit by date on the period's axis, which every row shares, from its eve at -1.
  const rows = line.points.map((p) => ({ ...p, x: daysBetween(window.from, p.date) }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      {/* No keyboard layer: with no tooltip it would be an unnamed stop that says nothing. The
        1 px margin keeps the 1.6 stroke inside the box at the range's ends. */}
      <LineChart
        data={rows}
        margin={{ top: 1, right: 1, bottom: 1, left: 1 }}
        accessibilityLayer={false}
      >
        <XAxis hide dataKey="x" type="number" domain={[-1, daysBetween(window.from, window.to)]} />
        <YAxis hide domain={rangeWith(line.zero)} />
        <ReferenceLine y={line.zero} stroke={CHART.fieldBorder} strokeWidth={1} />
        <Line
          type="linear"
          dataKey="value"
          stroke={SERIES[colorKey].main}
          strokeWidth={1.6}
          strokeLinejoin="round"
          strokeLinecap="round"
          dot={false}
          activeDot={false}
          {...CHART_MOTION}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
