// @vitest-environment jsdom
// An /overview asset row's word-sized line (overview-row-lines.md § Signed): the asset's return as one
// 1.6 stroke in its hue with no fill, over a 1 px field-border line at 0 that runs the full width of
// the box. Axis-less; points sit by date on the period's axis, joined by straight segments, and a day
// with no value is a gap.
import { cleanup, render } from '@testing-library/react';
import { cloneElement, type ReactElement } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { CHART, SERIES } from '@quirenote/core/colors';
import type { PeriodWindow } from '@quirenote/core/period';
import type { AssetLineData } from '../../hooks/slices';

vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('prefers-reduced-motion'),
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent: () => false,
  onchange: null,
}));
afterAll(() => vi.unstubAllGlobals());

// jsdom lays nothing out, so the container hands its chart the signed md size: 96 × 22.
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width?: number; height?: number }>;
  }) => cloneElement(children, { width: 96, height: 22 }),
}));

const { AssetLine } = await import('./AssetLine');

afterEach(cleanup);

// The axis runs from the day before the window opens, 27.06, to its last day, 27.07: 30 days.
const WINDOW: PeriodWindow = { from: '2026-06-28', to: '2026-07-27', clamped: false };
const EVE = '2026-06-27';
const BOX = { width: 96, height: 22 };

const lineOf = (zero: number, points: [date: string, value: number | null][]): AssetLineData => ({
  zero,
  points: points.map(([date, value]) => ({ date, value })),
});
// The eve, three days a week apart, and the last day.
const RISING = lineOf(100, [
  [EVE, 100],
  ['2026-07-02', 120],
  ['2026-07-12', 110],
  ['2026-07-27', 130],
]);
const draw = (line: AssetLineData | null, colorKey: 'c1' | 'c2' = 'c1') =>
  render(<AssetLine line={line} window={WINDOW} colorKey={colorKey} />).container;

const curve = (container: HTMLElement) =>
  container.querySelector('.recharts-line-curve') as SVGPathElement;
/** Every point the path names, in the 96 × 22 box. */
const points = (path: Element) =>
  [...path.getAttribute('d')!.matchAll(/(-?[\d.]+(?:e-?\d+)?),(-?[\d.]+(?:e-?\d+)?)/g)].map(
    (m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
    }),
  );
const zeroLine = (container: HTMLElement) =>
  container.querySelector('.recharts-reference-line-line') as SVGLineElement | null;
const zeroY = (container: HTMLElement) => Number(zeroLine(container)!.getAttribute('y1'));
const ys = (container: HTMLElement) => points(curve(container)).map((p) => p.y);

describe('an asset row’s line', () => {
  it('is stroked in the asset’s hue at 1.6, with no fill', () => {
    const container = draw(RISING, 'c2');
    const path = curve(container);
    expect(path.getAttribute('stroke')).toBe(SERIES.c2.main);
    expect(path.getAttribute('stroke-width')).toBe('1.6');
    expect(path.getAttribute('fill')).toBe('none');
    expect(container.querySelector('.recharts-area')).toBeNull();
  });

  it('joins its points with straight segments', () => {
    expect(curve(draw(RISING)).getAttribute('d')).not.toMatch(/[CcSsQqTtAa]/);
  });

  it('places each point by its date on the period’s axis, from the eve to the last day', () => {
    const container = draw(RISING);
    const x = points(curve(container)).map((p) => p.x);
    expect(x).toHaveLength(4);
    // The 0 line spans the plot, so its ends are the axis's ends.
    const [left, right] = [
      Number(zeroLine(container)!.getAttribute('x1')),
      Number(zeroLine(container)!.getAttribute('x2')),
    ];
    // 27.06, 02.07, 12.07, 27.07: day 0, 5, 15 and 30 of 30.
    [0, 5 / 30, 15 / 30, 1].forEach((share, i) =>
      expect((x[i] - left) / (right - left), `point ${i}`).toBeCloseTo(share, 2),
    );
  });

  it('starts a line that was bought inside the period where its own day falls, not at the edge', () => {
    // Bought on 13.07: its 0 is on 12.07, half way along the axis; the 0 line still runs the box.
    const container = draw(
      lineOf(0, [
        ['2026-07-12', 0],
        ['2026-07-13', 0],
        ['2026-07-20', 40],
        ['2026-07-27', 25],
      ]),
    );
    const [first, ...rest] = points(curve(container));
    const [left, right] = [
      Number(zeroLine(container)!.getAttribute('x1')),
      Number(zeroLine(container)!.getAttribute('x2')),
    ];
    expect((first.x - left) / (right - left)).toBeCloseTo(15 / 30, 2);
    expect(rest.at(-1)!.x).toBeCloseTo(right, 0);
  });

  it('runs its 0 line the full width of the box, whatever the line’s own span', () => {
    for (const line of [
      RISING,
      lineOf(0, [
        ['2026-07-20', 0],
        ['2026-07-21', 5],
        ['2026-07-27', 9],
      ]),
    ]) {
      const zero = zeroLine(draw(line));
      expect(zero).not.toBeNull();
      // Inside the box by its 1 px margin at most.
      expect(Number(zero!.getAttribute('x1'))).toBeLessThanOrEqual(1.5);
      expect(Number(zero!.getAttribute('x2'))).toBeGreaterThanOrEqual(BOX.width - 1.5);
      cleanup();
    }
  });

  it('draws the 0 line 1 px in field-border, under the stroke', () => {
    const container = draw(RISING);
    const zero = zeroLine(container)!;
    expect(container.querySelectorAll('.recharts-reference-line-line')).toHaveLength(1);
    expect(zero.getAttribute('stroke')).toBe(CHART.fieldBorder);
    expect(zero.getAttribute('stroke-width')).toBe('1');
    expect(
      zero.compareDocumentPosition(curve(container)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('puts the 0 line at the line’s zero, in the line’s own scale', () => {
    // 100 on the eve, a rise to 130: the 0 line is the eve's height, the floor of 100 to 130.
    const container = draw(RISING);
    const [eve] = points(curve(container));
    expect(eve.y).toBeCloseTo(zeroY(container), 1);
    const [low, high] = [Math.max(...ys(container)), Math.min(...ys(container))];
    // 120 is two thirds up from the floor and 110 a third, over a floor of 100 and a top of 130.
    const at = (value: number) => low - ((value - 100) / 30) * (low - high);
    const [, second, third] = points(curve(container));
    expect(second.y).toBeCloseTo(at(120), 1);
    expect(third.y).toBeCloseTo(at(110), 1);
  });

  it('always holds 0 in its range: a line that only rose keeps the 0 line at the floor', () => {
    const container = draw(RISING);
    expect(zeroLine(container), 'the 0 line fell outside the range').not.toBeNull();
    expect(zeroY(container)).toBeGreaterThan(Math.max(...ys(container)) - 0.5);
    expect(zeroY(container)).toBeCloseTo(21, 0);
    expect(Math.min(...ys(container))).toBeCloseTo(1, 0);
  });

  it('always holds 0 in its range: a line that only fell keeps the 0 line at the top', () => {
    const container = draw(
      lineOf(15_000, [
        [EVE, 15_000],
        ['2026-07-02', 14_900],
        ['2026-07-12', 14_750],
        ['2026-07-27', 14_820],
      ]),
    );
    expect(zeroLine(container), 'the 0 line fell outside the range').not.toBeNull();
    expect(zeroY(container)).toBeLessThan(Math.min(...ys(container)) + 0.5);
    expect(zeroY(container)).toBeCloseTo(1, 0);
    expect(Math.max(...ys(container))).toBeCloseTo(21, 0);
  });

  it('keeps 0 between the highest and the lowest where the line crossed it', () => {
    const container = draw(
      lineOf(0, [
        [EVE, 0],
        ['2026-07-02', 40],
        ['2026-07-12', -20],
        ['2026-07-27', 10],
      ]),
    );
    expect(zeroY(container)).toBeGreaterThan(Math.min(...ys(container)));
    expect(zeroY(container)).toBeLessThan(Math.max(...ys(container)));
  });

  it('draws a line at 0 throughout across the middle, 0 line and stroke together', () => {
    const container = draw(
      lineOf(2_400, [
        [EVE, 2_400],
        ['2026-07-02', 2_400],
        ['2026-07-12', 2_400],
        ['2026-07-27', 2_400],
      ]),
    );
    for (const y of ys(container)) expect(y).toBeCloseTo(11, 0);
    expect(zeroY(container)).toBeCloseTo(11, 0);
    expect(container.innerHTML).not.toContain('NaN');
  });

  it('breaks on a day without a value instead of dropping to 0', () => {
    const container = draw(
      lineOf(100, [
        [EVE, 100],
        ['2026-07-02', 110],
        ['2026-07-07', 120],
        ['2026-07-12', null],
        ['2026-07-17', 130],
        ['2026-07-27', 140],
      ]),
    );
    expect(curve(container).getAttribute('d')!.match(/M/g)).toHaveLength(2);
    // The 0 line is whole, gap or none.
    expect(container.querySelectorAll('.recharts-reference-line-line')).toHaveLength(1);
  });

  it('draws nothing where the box stays empty', () => {
    const container = draw(null);
    expect(container.querySelector('svg')).toBeNull();
    expect(zeroLine(container)).toBeNull();
  });

  it('prints no axis: the figures beside it are printed', () => {
    const container = draw(RISING);
    expect(container.querySelector('svg.recharts-surface')).not.toBeNull();
    expect(container.querySelectorAll('text')).toHaveLength(0);
    expect(container.querySelector('.recharts-cartesian-axis-tick')).toBeNull();
  });

  it('is no stop for a keyboard: the row’s figures are printed beside it', () => {
    const svg = draw(RISING).querySelector('svg.recharts-surface')!;
    expect(svg.getAttribute('tabindex')).toBeNull();
    expect(svg.getAttribute('role')).not.toBe('application');
  });
});
