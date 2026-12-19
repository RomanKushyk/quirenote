// @vitest-environment jsdom
// /overview's «Активи» rows each carry a word-sized line of the asset's own return
// (overview-row-lines.md § Signed): the served series cut at the period's start for it, in its hue,
// a gap where the series holds no value, and beside it the total return /yield prints.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { makeFormat } from '@quirenote/core/money';
import type { PeriodOption, PeriodWindow } from '@quirenote/core/period';
import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, ColorKey, Transaction } from '@quirenote/core/types';
import { viewBody } from '@quirenote/core/view/serve';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import type { AssetLineData } from '../hooks/slices';
import { uk } from '../i18n/messages';

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const TODAY = '2026-07-28';
const f = makeFormat('uk');
type Rows = { assets: Asset[]; transactions: Transaction[]; prices: typeof SEED.prices };
const seedRows = (): Rows => ({
  assets: SEED.assets as Asset[],
  transactions: SEED.transactions as Transaction[],
  prices: SEED.prices,
});
const served = (rows: Rows) =>
  viewBody({
    assets: rows.assets,
    transactions: rows.transactions,
    userPrices: rows.prices,
    archiveRows: [],
    paymentDates: [],
    today: TODAY,
    fx: undefined,
  }).view;
/** The line a period draws for an asset: its start's point, then every later row of the served
 *  series, a gap where the row has no value. Null where the box stays empty. */
const cutOf = (
  { series, starts }: ReturnType<typeof served>['assetLines'],
  period: PeriodOption,
  id: string,
): AssetLineData | null => {
  if (!Object.hasOwn(starts[period], id)) return null;
  const { from, zero } = starts[period][id];
  return {
    zero,
    points: [
      { date: from, value: zero },
      ...series
        .filter((row) => row.date > from)
        .map((row) => ({
          date: row.date,
          value: Object.hasOwn(row, id) ? (row[id] as number) : null,
        })),
    ],
  };
};

let api: FakeApi;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init));
vi.mock('../components/charts/YieldLines', () => ({ YieldLines: () => null }));
vi.mock('../components/charts/ReturnArea', () => ({ ReturnArea: () => null }));
// What each row hands its line, read off the chart's props: jsdom draws no chart to read. The seed's
// colour keys are one to an asset, so they name the row.
const lines = new Map<ColorKey, { line: AssetLineData | null; window: PeriodWindow | undefined }>();
vi.mock('../components/charts/AssetLine', () => ({
  AssetLine: ({
    line,
    window,
    colorKey,
  }: {
    line: AssetLineData | null;
    window: PeriodWindow | undefined;
    colorKey: ColorKey;
  }) => {
    lines.set(colorKey, { line, window });
    return null;
  },
}));

// Set before the route graph loads: the persisted stores read `localStorage` as they load.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
// Reduced motion is answered yes, so a figure renders at its value and not mid-tween.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('min-width') || query.includes('prefers-reduced-motion: reduce'),
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent: () => false,
  onchange: null,
}));
vi.stubGlobal(
  'ResizeObserver',
  globalThis.ResizeObserver ??
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
);
afterAll(() => vi.unstubAllGlobals());

const { routes } = await import('../routes');
const { useSettings } = await import('../state/settings');

afterEach(() => {
  cleanup();
  lines.clear();
  useSettings.setState(useSettings.getInitialState(), true);
});

async function open(rows: Rows, period: PeriodOption = 'all') {
  api = fakeApi(rows, { today: TODAY });
  api.settings = JSON.stringify({ period });
  useSettings.setState({ period });
  const client = new QueryClient();
  const router = createMemoryRouter(routes, { initialEntries: ['/overview'] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('main [data-asset-line]')).not.toBeNull());
}

/** Each «Активи» row's line box, keyed by the asset its line draws. */
function boxes(rows: Rows) {
  const all = [...document.querySelectorAll<HTMLElement>('main [data-asset-line]')];
  return new Map(rows.assets.map((a) => [a.id, all.find((b) => b.dataset.assetLine === a.id)]));
}

describe('the asset rows’ lines', () => {
  it.each([
    // The seed's windows and each line's first day, as literals: «Від початку» opens on the eve of the
    // first purchase and a line bought inside it starts the day before its first valued day; under
    // «1 місяць» every position is held on the eve, 26.06.
    [
      'all',
      { from: '2026-02-03', to: '2026-07-27', clamped: false },
      ['2026-02-02', '2026-02-02', '2026-02-04', '2026-06-01'],
    ],
    [
      '1m',
      { from: '2026-06-27', to: '2026-07-27', clamped: false },
      ['2026-06-26', '2026-06-26', '2026-06-26', '2026-06-26'],
    ],
  ] as const)(
    'each row draws its asset’s line for %s, from its start, in its hue',
    async (period, window, firstDays) => {
      const rows = seedRows();
      const view = served(rows);
      await open(rows, period);
      const box = boxes(rows);
      for (const a of rows.assets) {
        expect(box.get(a.id), a.name).toBeDefined();
        const drawn = lines.get(a.colorKey)!;
        expect(drawn.line).toEqual(cutOf(view.assetLines, period, a.id));
        expect(drawn.line!.points.length).toBeGreaterThan(1);
        // The line's 0 is the first point, and the chart draws its 0 line there.
        expect(drawn.line!.points[0].value).toBe(drawn.line!.zero);
        // The last day is valued by the close, so it always has a point.
        expect(drawn.line!.points.at(-1)!.date).toBe(window.to);
        expect(drawn.line!.points.at(-1)!.value).not.toBeNull();
        // The axis is the period's own, the one the hero reads.
        expect(drawn.window).toEqual(window);
      }
      expect(rows.assets.map((a) => lines.get(a.colorKey)!.line!.points[0].date)).toEqual(
        firstDays,
      );
    },
  );

  it('changes the line with the period: «1 місяць» keeps only the rows after its eve', async () => {
    const rows = seedRows();
    await open(rows, '1m');
    for (const a of rows.assets) {
      const { points } = lines.get(a.colorKey)!.line!;
      expect(
        points.slice(1).every((p) => p.date >= '2026-06-27'),
        a.name,
      ).toBe(true);
    }
  });

  // From md the line shows only where the card holds the rows beside it; below md it always
  // ends the name's line. jsdom runs no container query, so the contract is the classes.
  it('shows the line from md only where the card is wide enough to hold it', async () => {
    const rows = seedRows();
    await open(rows);
    for (const box of boxes(rows).values()) {
      const classes = box!.className.split(/\s+/);
      for (const c of ['hidden', 'max-md:block', '@min-[600px]:block'])
        expect(classes).toContain(c);
      expect(box!.closest('.\\@container')).not.toBeNull();
    }
  });

  it('an asset with no point yet draws no line, and its row keeps its place', async () => {
    const seed = seedRows();
    const [unpriced] = seed.assets.slice(-1);
    const rows = { ...seed, prices: seed.prices.filter((p) => p.assetId !== unpriced.id) };
    await open(rows);
    const box = boxes(rows);
    expect(box.get(unpriced.id)).toBeDefined();
    expect(box.get(unpriced.id)!.parentElement!.textContent).toContain(unpriced.name);
    expect(lines.get(unpriced.colorKey)!.line).toBeNull();
    expect(document.querySelectorAll('main [data-asset-line]')).toHaveLength(rows.assets.length);
  });

  it('a day with no value is a gap in the line, not a 0', async () => {
    // A price carries forward, so a served day goes without a value only where the position
    // cannot be counted: here from a buy stored without its units, on 01.04.
    const seed = seedRows();
    const buy = seed.transactions.find((t) => t.type === 'buy')!;
    const rows = {
      ...seed,
      transactions: [
        ...seed.transactions,
        { ...buy, id: 'unitless', date: '2026-04-01', amount: 1000, quantity: undefined },
      ],
    };
    await open(rows);
    const held = rows.assets.find((a) => a.id === buy.assetId)!;
    const { points } = lines.get(held.colorKey)!.line!;
    expect(points[0].value).not.toBeNull();
    const pending = points.filter((p) => p.date >= '2026-04-01');
    expect(pending.length).toBeGreaterThan(1);
    // Every day the position cannot be valued is a null, which the chart breaks the line at; the last
    // day is the close's, and holds the figure.
    for (const p of pending.slice(0, -1)) expect(p.value).toBeNull();
    expect(pending.at(-1)!.value).not.toBeNull();
  });

  it.each(['all', '1m'] as const)(
    'the row’s text is the name, the share, the value and the total return, under %s',
    async (period) => {
      const rows = seedRows();
      const { overview } = served(rows).periods[period];
      await open(rows, period);
      const box = boxes(rows);
      for (const r of overview.rows) {
        const line = box.get(r.asset.id)!;
        expect(line.getAttribute('aria-hidden')).toBe('true');
        expect(line.textContent).toBe('');
        expect(line.parentElement!.textContent).toBe(
          `${r.asset.name}${uk.asset.yieldShort[r.asset.yieldType]} · ${f.pctPlain(r.share!)}` +
            `${f.money(r.value!)}${f.pct(r.totalReturn!)}`,
        );
      }
    },
  );

  it('prints «—» in muted where /yield does: an asset sold out before the period', async () => {
    // The bond is sold out on 01.06, before «1 місяць» opens on 27.06, with no payout since.
    const seed = seedRows();
    const bond = seed.assets[2];
    const sale: Transaction = {
      id: 'sold-bond',
      date: '2026-06-01',
      type: 'sell',
      assetId: bond.id,
      amount: 15_800,
      quantity: 15,
    };
    const rows = { ...seed, transactions: [...seed.transactions, sale] };
    const view = served(rows);
    await open(rows, '1m');
    const box = boxes(rows);
    const figure = (id: string) => box.get(id)!.parentElement!.lastElementChild as HTMLElement;

    const sold = view.periods['1m'].overview.rows.find((r) => r.asset.id === bond.id)!;
    expect(sold.totalReturn).toBeNull();
    expect(figure(bond.id).textContent).toBe('—');
    expect(figure(bond.id).className.split(/\s+/)).toContain('text-muted');

    // Its line is a level one over its 0 line: nothing was earned in the period.
    const { line } = lines.get(bond.colorKey)!;
    expect(line).toEqual(cutOf(view.assetLines, '1m', bond.id));
    expect(line!.points.length).toBeGreaterThan(2);
    for (const p of line!.points) expect(p.value).toBeCloseTo(line!.zero, 2);

    // The others print the figure /yield does, in the colour of its sign.
    for (const r of view.periods['1m'].overview.rows.filter((x) => x.asset.id !== bond.id)) {
      expect(typeof r.totalReturn).toBe('number');
      expect(figure(r.asset.id).textContent).toBe(f.pct(r.totalReturn!));
      expect(figure(r.asset.id).className.split(/\s+/)).toContain(
        r.totalReturn! < 0 ? 'text-neg' : 'text-pos',
      );
    }
  });
});
