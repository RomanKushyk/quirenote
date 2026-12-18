// @vitest-environment jsdom
// The «За день» card's bars (overview-hero.md § Signed, the card beside the hero): the net return's
// change on each of the window's last 14 quote days, in `accent` at 85 % with r2 corners, bars up to
// 24 wide, from a 1 px 0 line, on a range that always holds 0 so a fall is a bar under the line, and
// no stop of its own for a keyboard.
import { cleanup, render } from '@testing-library/react';
import { cloneElement, type ReactElement } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { CHART } from '@quirenote/core/colors';
import type { DailyChange } from '@quirenote/core/view/overview';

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

// jsdom lays nothing out, so the container hands its chart a fixed size: 400 × 64, the band's.
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width?: number; height?: number }>;
  }) => cloneElement(children, { width: 400, height: 64 }),
}));

const { DayBars } = await import('./DayBars');

afterEach(cleanup);

const changes = (values: number[]): DailyChange[] =>
  values.map((change, i) => ({ date: `2026-07-${String(10 + i).padStart(2, '0')}`, change }));
// 14 days of both signs, each a different size.
const MIXED = changes([40, -25, 10, 60, -80, 15, 35, -5, 90, -45, 20, 55, -30, 70]);
// Every bar tall enough (at least 4 px) for its r2 corners to be drawn whole.
const CHUNKY = changes([60, -70, 80, -100, 50, 90, -60, 75, -85, 55, 65, -95, 70, 100]);

/** What the chart drew as bars: one path per change, in order. */
const bars = (container: HTMLElement) => [
  ...container.querySelectorAll<SVGPathElement>('.recharts-bar-rectangle path.recharts-rectangle'),
];
/** The box a bar's path covers, from the end points of its M, L and A commands. */
function boxOf(path: Element) {
  const ends = [...path.getAttribute('d')!.matchAll(/[MLA]([^MLAZ]+)/g)].map((m) => {
    const n = m[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    return { x: n.at(-2)!, y: n.at(-1)! };
  });
  const xs = ends.map((e) => e.x);
  const ys = ends.map((e) => e.y);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}
const zeroLine = (container: HTMLElement) =>
  container.querySelector('.recharts-reference-line-line') as SVGLineElement | null;
const zeroY = (container: HTMLElement) => Number(zeroLine(container)!.getAttribute('y1'));

describe('the «За день» card’s bars', () => {
  it('draws one bar for each of 14 changes, left to right, each as tall as its change is large', () => {
    // Not vacuous: every change is a bar, and the signs and sizes differ.
    expect(MIXED).toHaveLength(14);
    expect(MIXED.every((c) => c.change !== 0)).toBe(true);
    const { container } = render(<DayBars data={MIXED} />);
    const drawn = bars(container);
    expect(drawn).toHaveLength(14);
    expect(container.querySelectorAll('.recharts-bar')).toHaveLength(1);

    const boxes = drawn.map(boxOf);
    boxes
      .slice(1)
      .forEach((box, i) => expect(box.left, `bar ${i + 1}`).toBeGreaterThan(boxes[i].left));
    // One scale for all: a bar's height is its change's size times the same factor.
    const per = (boxes[0].bottom - boxes[0].top) / Math.abs(MIXED[0].change);
    boxes.forEach((box, i) =>
      expect((box.bottom - box.top) / Math.abs(MIXED[i].change), MIXED[i].date).toBeCloseTo(per, 2),
    );
  });

  it('draws a fall under the 0 line and a rise on it', () => {
    expect(MIXED.some((c) => c.change < 0) && MIXED.some((c) => c.change > 0)).toBe(true);
    const { container } = render(<DayBars data={MIXED} />);
    const zero = zeroY(container);
    bars(container).forEach((path, i) => {
      const box = boxOf(path);
      if (MIXED[i].change > 0) {
        expect(box.bottom, `${MIXED[i].date} rises from the line`).toBeCloseTo(zero, 1);
        expect(box.top, `${MIXED[i].date} stands above it`).toBeLessThan(zero - 1);
      } else {
        expect(box.top, `${MIXED[i].date} hangs from the line`).toBeCloseTo(zero, 1);
        expect(box.bottom, `${MIXED[i].date} falls under it`).toBeGreaterThan(zero + 1);
      }
    });
  });

  it('draws the 0 line 1 px in field-border', () => {
    const { container } = render(<DayBars data={MIXED} />);
    const zero = zeroLine(container);
    expect(zero).not.toBeNull();
    expect(zero!.getAttribute('stroke')).toBe(CHART.fieldBorder);
    expect(zero!.getAttribute('stroke-width')).toBe('1');
  });

  it('always holds 0 in its range: a window that only rose keeps the line under every bar', () => {
    const { container } = render(<DayBars data={changes([20, 35, 50, 80, 30, 45])} />);
    expect(zeroLine(container), 'the 0 line fell outside the range').not.toBeNull();
    const drawn = bars(container).map(boxOf);
    expect(drawn).toHaveLength(6);
    expect(zeroY(container)).toBeGreaterThanOrEqual(Math.max(...drawn.map((b) => b.bottom)) - 0.01);
    expect(zeroY(container)).toBeLessThanOrEqual(64);
  });

  it('always holds 0 in its range: a window that only fell keeps the line over every bar', () => {
    const { container } = render(<DayBars data={changes([-20, -35, -50, -80, -30, -45])} />);
    expect(zeroLine(container), 'the 0 line fell outside the range').not.toBeNull();
    const drawn = bars(container).map(boxOf);
    expect(drawn).toHaveLength(6);
    expect(zeroY(container)).toBeLessThanOrEqual(Math.min(...drawn.map((b) => b.top)) + 0.01);
    expect(zeroY(container)).toBeGreaterThanOrEqual(0);
    // Every bar hangs under the line, so each has a size to read.
    for (const b of drawn) expect(b.bottom - b.top).toBeGreaterThan(1);
  });

  it('draws days with no change without a degenerate range', () => {
    const { container } = render(<DayBars data={changes([0, 0, 0, 0])} />);
    expect(zeroLine(container), 'the 0 line is gone').not.toBeNull();
    expect(Number.isFinite(zeroY(container))).toBe(true);
    for (const el of container.querySelectorAll('path, line'))
      for (const attr of ['d', 'x1', 'y1', 'x2', 'y2'])
        expect(el.getAttribute(attr) ?? '', `${el.getAttribute('class')} ${attr}`).not.toContain(
          'NaN',
        );
  });

  it('rounds every corner of a bar at r2, a fall’s baseline end too', () => {
    expect(CHUNKY.some((c) => c.change < 0) && CHUNKY.some((c) => c.change > 0)).toBe(true);
    const { container } = render(<DayBars data={CHUNKY} />);
    const drawn = bars(container);
    expect(drawn).toHaveLength(14);
    drawn.forEach((path, i) => {
      const box = boxOf(path);
      expect(box.bottom - box.top, `${CHUNKY[i].date} is tall enough for r2`).toBeGreaterThan(4);
      expect([...path.getAttribute('d')!.matchAll(/A\s*2,2,/g)], CHUNKY[i].date).toHaveLength(4);
    });
  });

  it('paints every bar in chart-accent at 85 %', () => {
    const { container } = render(<DayBars data={CHUNKY} />);
    const drawn = bars(container);
    expect(drawn).toHaveLength(14);
    for (const path of drawn) {
      expect(path.getAttribute('fill')).toBe(CHART.accent);
      expect(path.getAttribute('fill-opacity')).toBe('0.85');
    }
    expect(CHART.accent).toBe('var(--color-chart-accent)');
  });

  it('draws no bar wider than 24: two bars in 400 px stand at 24, and 14 stay clear of each other', () => {
    const two = render(<DayBars data={changes([30, -40])} />);
    const wide = bars(two.container).map(boxOf);
    expect(wide).toHaveLength(2);
    for (const b of wide) expect(b.right - b.left).toBeCloseTo(24, 1);
    cleanup();

    const many = bars(render(<DayBars data={CHUNKY} />).container).map(boxOf);
    expect(many).toHaveLength(14);
    for (const b of many) expect(b.right - b.left).toBeLessThanOrEqual(24.01);
    many
      .slice(1)
      .forEach((b, i) => expect(b.left, `bar ${i + 1}`).toBeGreaterThanOrEqual(many[i].right));
  });

  it('draws nothing for fewer than two changes', () => {
    expect(render(<DayBars data={[]} />).container.innerHTML).toBe('');
    cleanup();
    expect(render(<DayBars data={changes([40])} />).container.innerHTML).toBe('');
    cleanup();
    const two = render(<DayBars data={changes([40, -10])} />).container;
    expect(two.querySelector('svg')).not.toBeNull();
    expect(bars(two)).toHaveLength(2);
  });

  it('prints no axis and no tooltip: its figure is printed above it', () => {
    const { container } = render(<DayBars data={MIXED} />);
    expect(container.querySelector('svg.recharts-surface')).not.toBeNull();
    expect(container.querySelectorAll('text')).toHaveLength(0);
    expect(container.querySelector('.recharts-cartesian-axis-tick')).toBeNull();
    expect(container.querySelector('.recharts-tooltip-wrapper')).toBeNull();
  });

  it('is no stop for a keyboard, and nothing for a screen reader to land on', () => {
    const { container } = render(<DayBars data={MIXED} />);
    const svg = container.querySelector('svg.recharts-surface')!;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute('tabindex')).toBeNull();
    expect(svg.getAttribute('role')).not.toBe('application');
  });
});
