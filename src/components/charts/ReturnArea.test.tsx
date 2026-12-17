// @vitest-environment jsdom
// The /overview hero's chart (overview-hero.md § Signed): the net return over the income after tax,
// each a 2 px line over a gradient from 32 % to 0, both on one scale that always holds 0, placed by
// date, and no stop of its own for a keyboard.
import { cleanup, render } from '@testing-library/react';
import { cloneElement, type ReactElement } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { CHART } from '@quirenote/core/colors';
import { daysBetween } from '@quirenote/core/dates';
import type { ReturnPoint } from '@quirenote/core/view/overview';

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

// jsdom lays nothing out, so the container hands its chart a fixed size: 400 × 110.
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width?: number; height?: number }>;
  }) => cloneElement(children, { width: 400, height: 110 }),
}));

const { ReturnArea } = await import('./ReturnArea');

afterEach(cleanup);

// The eve, then days a week and a fortnight apart: an index axis would space them evenly.
const DATES = ['2026-06-26', '2026-06-27', '2026-07-03', '2026-07-10', '2026-07-25'];
const series = (netReturn: number[], income: number[]): ReturnPoint[] =>
  DATES.map((date, i) => ({ date, netReturn: netReturn[i], income: income[i] }));
const RISING = series([0, 60, 150, 220, 300], [0, 0, 10, 10, 30]);

/** The layer's line: the stroked path in its hue, however the chart draws it. */
const line = (container: HTMLElement, hue: string) =>
  [...container.querySelectorAll('path.recharts-area-curve, path.recharts-line-curve')].find(
    (p) => p.getAttribute('stroke') === hue,
  ) as SVGPathElement | undefined;
/** The gradient a filled path names. */
const gradientOf = (container: HTMLElement, el: Element) => {
  const id = /^url\(#(.+)\)$/.exec(el.getAttribute('fill') ?? '')?.[1];
  return id ? container.querySelector(`[id="${id}"]`) : null;
};
/** The layer's fill: the area path whose gradient is drawn in its hue. */
const fill = (container: HTMLElement, hue: string) =>
  [...container.querySelectorAll('path.recharts-area-area')].find(
    (p) => gradientOf(container, p)?.querySelector('stop')?.getAttribute('stop-color') === hue,
  ) as SVGPathElement | undefined;
/** Every point the path names, in the 400 × 110 box. */
const points = (path: Element) =>
  [...path.getAttribute('d')!.matchAll(/(-?[\d.]+(?:e-?\d+)?),(-?[\d.]+(?:e-?\d+)?)/g)].map(
    (m) => ({ x: Number(m[1]), y: Number(m[2]) }),
  );
const zeroLine = (container: HTMLElement) =>
  container.querySelector('.recharts-reference-line-line') as SVGLineElement | null;
const zeroY = (container: HTMLElement) => Number(zeroLine(container)!.getAttribute('y1'));
/** Every y the two lines name. */
const lineYs = (container: HTMLElement) =>
  [CHART.accent, CHART.income].flatMap((hue) => points(line(container, hue)!).map((p) => p.y));

describe('the hero’s chart', () => {
  it('has a hue of its own for the income, in the chart set', () => {
    expect(CHART.income).toBe('var(--color-chart-income)');
    expect(CHART.income).not.toBe(CHART.accent);
  });

  it('draws the return in chart-accent and the income in chart-income, each a 2 px line', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    for (const hue of [CHART.accent, CHART.income]) {
      const path = line(container, hue);
      expect(path, hue).toBeDefined();
      expect(path!.getAttribute('stroke-width'), hue).toBe('2');
    }
  });

  it('lays a gradient under each line, 32 % at the top to nothing at the foot, over its own hue', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    for (const hue of [CHART.accent, CHART.income]) {
      const area = fill(container, hue);
      expect(area, hue).toBeDefined();
      // recharts' default 0.6 would multiply with the stops.
      expect(area!.getAttribute('fill-opacity'), hue).toBe('1');
      const gradient = gradientOf(container, area!)!;
      const stops = [...gradient.querySelectorAll('stop')];
      expect(
        stops.map((s) => s.getAttribute('stop-opacity')),
        hue,
      ).toEqual(['0.32', '0']);
      expect(
        stops.map((s) => s.getAttribute('stop-color')),
        hue,
      ).toEqual([hue, hue]);
      // From the top of the layer's box down, not across it.
      expect(Number(gradient.getAttribute('x1'))).toBe(Number(gradient.getAttribute('x2')));
      expect(Number(gradient.getAttribute('y1'))).toBeLessThan(Number(gradient.getAttribute('y2')));
    }
  });

  it('paints the return’s fill, the income’s fill, the income’s line, then the return’s line on top', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    const order = [
      fill(container, CHART.accent),
      fill(container, CHART.income),
      line(container, CHART.income),
      line(container, CHART.accent),
    ];
    expect(order.every((el) => el !== undefined)).toBe(true);
    order.slice(1).forEach((el, i) => {
      expect(
        order[i]!.compareDocumentPosition(el!) & Node.DOCUMENT_POSITION_FOLLOWING,
        `step ${i + 1} of the paint order`,
      ).toBeTruthy();
    });
  });

  it('joins its points with straight segments', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    for (const hue of [CHART.accent, CHART.income])
      expect(line(container, hue)!.getAttribute('d'), hue).not.toMatch(/[CcSsQqTtAa]/);
  });

  it('places each point by its date: a week’s gap is a week wide, not one step', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    const xs = points(line(container, CHART.accent)!).map((p) => p.x);
    expect(xs).toHaveLength(DATES.length);
    const span = daysBetween(DATES[0], DATES.at(-1)!);
    DATES.forEach((date, i) =>
      expect((xs[i] - xs[0]) / (xs.at(-1)! - xs[0]), date).toBeCloseTo(
        daysBetween(DATES[0], date) / span,
        2,
      ),
    );
  });

  it('draws both layers on one scale, the eve on the 0 line', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    const [eve, , , , last] = points(line(container, CHART.accent)!);
    const income = points(line(container, CHART.income)!);
    expect(eve.y).toBeCloseTo(zeroY(container), 1);
    expect(income[0].y).toBeCloseTo(zeroY(container), 1);
    // 30 over 300: a tenth of the return's rise, on the same axis.
    expect((zeroY(container) - income.at(-1)!.y) / (zeroY(container) - last.y)).toBeCloseTo(0.1, 2);
  });

  it('draws the 0 line 1 px in field-border', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    const zero = zeroLine(container);
    expect(zero).not.toBeNull();
    expect(zero!.getAttribute('stroke')).toBe(CHART.fieldBorder);
    expect(zero!.getAttribute('stroke-width')).toBe('1');
  });

  it('always holds 0 in its range: a window that only rose keeps the line below every point', () => {
    const { container } = render(
      <ReturnArea data={series([120, 150, 180, 240, 300], [10, 10, 20, 20, 30])} />,
    );
    expect(zeroLine(container), 'the 0 line fell outside the range').not.toBeNull();
    expect(zeroY(container)).toBeGreaterThan(Math.max(...lineYs(container)));
    expect(zeroY(container)).toBeLessThanOrEqual(110);
  });

  it('always holds 0 in its range: a window that only fell keeps the line above every point', () => {
    const { container } = render(
      <ReturnArea data={series([-100, -300, -200, -50, -250], [-10, -10, -20, -20, -30])} />,
    );
    expect(zeroLine(container), 'the 0 line fell outside the range').not.toBeNull();
    expect(zeroY(container)).toBeLessThan(Math.min(...lineYs(container)));
    expect(zeroY(container)).toBeGreaterThanOrEqual(0);
  });

  it('keeps 0 between the layers where the return fell under it', () => {
    const { container } = render(
      <ReturnArea data={series([0, 80, -40, -120, 60], [0, 5, 10, 20, 30])} />,
    );
    const ys = lineYs(container);
    expect(zeroY(container)).toBeGreaterThan(Math.min(...ys));
    expect(zeroY(container)).toBeLessThan(Math.max(...ys));
  });

  it('draws a window that never left 0 without a degenerate range', () => {
    const { container } = render(<ReturnArea data={series([0, 0, 0, 0, 0], [0, 0, 0, 0, 0])} />);
    expect(zeroLine(container), 'the 0 line is gone').not.toBeNull();
    expect(Number.isFinite(zeroY(container))).toBe(true);
    for (const el of container.querySelectorAll('path, line'))
      for (const attr of ['d', 'x1', 'y1', 'x2', 'y2'])
        expect(el.getAttribute(attr) ?? '', `${el.getAttribute('class')} ${attr}`).not.toContain(
          'NaN',
        );
    expect(lineYs(container).every(Number.isFinite)).toBe(true);
  });

  it('draws nothing for no series, or for fewer than two points', () => {
    expect(render(<ReturnArea data={null} />).container.innerHTML).toBe('');
    cleanup();
    expect(render(<ReturnArea data={[]} />).container.innerHTML).toBe('');
    cleanup();
    expect(render(<ReturnArea data={RISING.slice(0, 1)} />).container.innerHTML).toBe('');
    cleanup();
    expect(
      render(<ReturnArea data={RISING.slice(0, 2)} />).container.querySelector('svg'),
    ).not.toBeNull();
  });

  it('prints no axis: its figures are above it', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    expect(container.querySelector('svg.recharts-surface')).not.toBeNull();
    expect(container.querySelectorAll('text')).toHaveLength(0);
    expect(container.querySelector('.recharts-cartesian-axis-tick')).toBeNull();
  });

  it('is no stop for a keyboard, and nothing for a screen reader: its figures are printed above it', () => {
    const { container } = render(<ReturnArea data={RISING} />);
    const svg = container.querySelector('svg.recharts-surface')!;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute('tabindex')).toBeNull();
    expect(svg.getAttribute('role')).not.toBe('application');
  });
});
