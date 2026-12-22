// @vitest-environment jsdom
// /overview's top (overview-hero.md § Signed; shell.md § Page): one hero card — the period's net
// return, its % and the portfolio's XIRR on its row, the chart of the return over the income and
// its legend, and no capital or rate line, which the «За день» card beside it carries — then four
// tiles under «Показники»: the capital gain and the income after tax, which add up to the hero's
// figure, then the deposits and the free cash with its cash-short chip.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor, within } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { incomeReceived, transactionsFromWindow } from '@quirenote/core/derive';
import { makeFormat } from '@quirenote/core/money';
import type { PeriodOption } from '@quirenote/core/period';
import { dayBefore } from '@quirenote/core/dates';
import type { ReturnPoint } from '@quirenote/core/view/overview';
import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { viewBody } from '@quirenote/core/view/serve';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { en, uk } from '../i18n/messages';

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const TODAY = '2026-07-28';
const f = makeFormat('uk');
type Rows = { assets: Asset[]; transactions: Transaction[]; prices: typeof SEED.prices };
const seedRows = (): Rows => ({
  assets: SEED.assets as Asset[],
  transactions: SEED.transactions as Transaction[],
  prices: SEED.prices,
});
const viewOf = (rows: Rows) =>
  viewBody({
    assets: rows.assets,
    transactions: rows.transactions,
    userPrices: rows.prices,
    archiveRows: [],
    paymentDates: [],
    today: TODAY,
    fx: undefined,
  }).view;
const overviewOf = (rows: Rows, period: PeriodOption = 'all') =>
  viewOf(rows).periods[period].overview;
/** The window's payouts before tax, off the ledger: what the income tile must not show. */
const grossOf = (rows: Rows, period: PeriodOption = 'all') =>
  incomeReceived(transactionsFromWindow(rows.transactions, overviewOf(rows, period).window));

let api: FakeApi;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init));
vi.mock('../components/charts/YieldLines', () => ({ YieldLines: () => null }));
// What the hero hands its chart, read off the chart's one prop: jsdom draws no chart to read.
const areaData: (ReturnPoint[] | null)[] = [];
vi.mock('../components/charts/ReturnArea', () => ({
  ReturnArea: ({ data }: { data: ReturnPoint[] | null }) => {
    areaData.push(data);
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
  useSettings.setState(useSettings.getInitialState(), true);
});

async function open(
  rows: Rows,
  currency: 'UAH' | 'USD' = 'UAH',
  rated = true,
  period: PeriodOption = 'all',
) {
  api = fakeApi(rows, { today: TODAY });
  api.fx = rated ? { rate: 40, date: TODAY } : undefined;
  // The period is the account's: the view's answer overwrites the device's copy.
  api.settings = JSON.stringify({ period });
  useSettings.setState({ currency, period });
  const client = new QueryClient();
  const router = createMemoryRouter(routes, { initialEntries: ['/overview'] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('main [data-hero]')).not.toBeNull());
}

/** The hero's parts: the figure, the change beside it, and the row that holds the two. */
function hero() {
  const root = document.querySelector<HTMLElement>('main [data-hero]')!;
  const figure = root.querySelector<HTMLElement>('[elementtiming="figures"]')!;
  const change = figure.nextElementSibling as HTMLElement;
  const row = figure.parentElement as HTMLElement;
  return { root, figure, change, row };
}

/** The tiles under «Показники», in mount order, each read as label, value and sub-line. */
function tiles() {
  const heading = within(document.querySelector('main')!).getByRole('heading', {
    name: uk.analytics.overview.figures,
  });
  const grid = heading.nextElementSibling!;
  return [...grid.children].map((tile) => {
    const [label, value, sub] = [...tile.children] as HTMLElement[];
    return { tile, label: label.textContent, value, sub };
  });
}

/** The «Отриманий дохід» tile, found by its label so that its place is not what is read. */
function incomeTile() {
  const tile = tiles().find((t) => t.label === uk.analytics.overview.incomeReceived);
  expect(tile, 'no «Отриманий дохід» tile under «Показники»').toBeDefined();
  return tile!;
}

/** A printed figure in kopecks, its digits signed by a leading minus: sums of what is drawn. */
const kopecks = (printed: string) =>
  (printed.startsWith('−') ? -1 : 1) * Number(printed.replace(/\D/g, ''));

/** The income tile's sub as the tile prints it, from the net dividends and coupons. */
const splitOf = (n: { dividends: number; coupons: number }) =>
  uk.analytics.prose.dividendsCouponsSplit(f.money(n.dividends), f.money(n.coupons));

/** A deposit a year before the history opens, so that the full history spans over 365 days. */
const spanningAYear = () => ({
  ...seedRows(),
  transactions: [
    { id: 'e1', date: '2025-05-01', type: 'deposit', assetId: '', amount: 1000 } as Transaction,
    ...seedRows().transactions,
  ],
});

describe('the hero', () => {
  it('stands first, before «Показники», and is labelled with the net return', async () => {
    await open(seedRows());
    const { root } = hero();
    const figures = within(document.querySelector('main')!).getByRole('heading', {
      name: uk.analytics.overview.figures,
    });
    expect(root.compareDocumentPosition(figures) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(root.firstElementChild!.firstElementChild!.textContent).toBe(
      uk.analytics.overview.totalReturnNet,
    );
  });

  it('draws the net return at the display role, signed, its ₴ apart, in pos', async () => {
    const o = overviewOf(seedRows());
    expect(o.totalReturn.uah).toBeGreaterThan(0);
    await open(seedRows());
    const { figure } = hero();
    expect(figure.textContent).toBe(f.signedMoney(o.totalReturn.uah!));
    expect(figure.querySelectorAll('.text-unit')).toHaveLength(1);
    expect(figure.className).toMatch(/(?:^|\s)text-display-capital(?:\s|$)/);
    expect(figure.className).toContain('max-md:text-display-capital-sm');
    expect(figure.className).toContain('text-pos');
    expect(figure.className).not.toContain('text-neg');
  });

  it('reads its % beside it, bold in pos, then «· XIRR портфеля {rate} (річн.)», muted, on a window under a year', async () => {
    const o = overviewOf(seedRows());
    // Not vacuous: the seed's history is under a year, so its rate is extrapolated.
    expect(o.xirrExtrapolated).toBe(true);
    const xirr = uk.period.portfolioXirrAnn(f.pct(o.portfolioXirr!));
    expect(xirr).toContain('(річн.)');
    await open(seedRows());
    const { change } = hero();
    expect(change.textContent).toBe(`${f.pct(o.totalReturn.roi!)} · ${xirr}`);
    const [roi, rate] = [...change.children] as HTMLElement[];
    expect(roi.textContent).toBe(f.pct(o.totalReturn.roi!));
    expect(roi.className).toContain('font-bold');
    expect(roi.className).toContain('text-pos');
    expect(rate.textContent).toContain(xirr);
    expect(rate.className).toContain('text-muted');
  });

  it('drops the «(річн.)» mark where the window spans a year', async () => {
    const rows = spanningAYear();
    const o = overviewOf(rows);
    expect(o.xirrExtrapolated).toBe(false);
    const xirr = uk.period.portfolioXirr(f.pct(o.portfolioXirr!));
    await open(rows);
    expect(hero().change.textContent).toBe(`${f.pct(o.totalReturn.roi!)} · ${xirr}`);
    expect(hero().change.textContent).not.toContain('річн.');
  });

  it('carries no «від» and no date: the period’s dates stand under the period select', async () => {
    await open(seedRows());
    expect(hero().change.textContent).not.toMatch(/від|\d{2}\.\d{2}\.\d{4}/);
  });

  it('paints a loss in neg, the figure and the %', async () => {
    // Halving the July prices takes the capital below what went in over the history.
    const seed = seedRows();
    const rows = {
      ...seed,
      prices: seed.prices.map((p) => (p.asOf >= '2026-07-01' ? { ...p, price: p.price / 2 } : p)),
    };
    const o = overviewOf(rows);
    expect(o.totalReturn.uah).toBeLessThan(0);
    await open(rows);
    const { figure, change } = hero();
    expect(figure.textContent).toBe(f.signedMoney(o.totalReturn.uah!));
    expect(figure.className).toContain('text-neg');
    expect(figure.className).not.toContain('text-pos');
    const [roi] = [...change.children] as HTMLElement[];
    expect(roi.textContent).toBe(f.pct(o.totalReturn.roi!));
    expect(roi.className).toContain('text-neg');
    expect(roi.className).not.toContain('text-pos');
  });

  it('converts the net return under $, and leaves the % and the XIRR as they are', async () => {
    const o = overviewOf(seedRows());
    await open(seedRows(), 'USD');
    const { figure, change } = hero();
    expect(figure.textContent).toBe(f.signedMoney(o.totalReturn.uah! / 40, 'USD'));
    expect(change.textContent).toBe(
      `${f.pct(o.totalReturn.roi!)} · ${uk.period.portfolioXirrAnn(f.pct(o.portfolioXirr!))}`,
    );
  });

  it('reads the figure «—» in muted under $ with no rate, and keeps the % in its sign’s paint', async () => {
    const o = overviewOf(seedRows());
    await open(seedRows(), 'USD', false);
    const { figure, change } = hero();
    expect(figure.textContent).toBe('—');
    expect(figure.className).toContain('text-muted');
    expect(figure.className).not.toContain('text-pos');
    const [roi] = [...change.children] as HTMLElement[];
    expect(roi.textContent).toBe(f.pct(o.totalReturn.roi!));
    expect(roi.className).toContain('text-pos');
  });

  it('carries no rate line, no link and no capital: the «За день» card beside it has them', async () => {
    const o = overviewOf(seedRows());
    await open(seedRows());
    const { root, row } = hero();
    // Not vacuous: the page does show the dollar capital and the rate, only not here.
    const main = document.querySelector('main')!.textContent!;
    expect(main).toContain(f.money(o.total / 40, 'USD'));
    expect(main).toContain('НБУ');
    expect(root.querySelector('a')).toBeNull();
    const text = root.textContent!;
    for (const part of [
      'НБУ',
      f.money(o.total),
      f.money(o.total / 40, 'USD'),
      uk.analytics.overview.capital,
    ]) {
      expect(text, part).not.toContain(part);
    }
    // The text block is the label and the row, and nothing under the row.
    expect([...row.parentElement!.children]).toHaveLength(2);
    expect(row.nextElementSibling).toBeNull();
  });

  it('draws its chart, 110 tall, under the text', async () => {
    await open(seedRows());
    const { root, row } = hero();
    const area = root.querySelector<HTMLElement>('[data-hero-area]')!;
    expect(area).not.toBeNull();
    expect(area.className).toContain('h-[110px]');
    expect(row.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('hands its chart the served series for the window, from the eve, at «1 місяць»', async () => {
    const body = viewOf(seedRows());
    const w = body.periods['1m'].window!;
    const served = body.periods['1m'].overview.returnSeries!;
    // Not vacuous: the full history opens on another eve, and the series reaches past two points.
    expect(served.length).toBeGreaterThan(2);
    expect(served).not.toEqual(body.periods.all.overview.returnSeries);
    expect(served[0]).toEqual({ date: dayBefore(w.from), netReturn: 0, income: 0 });
    areaData.length = 0;
    await open(seedRows(), 'UAH', true, '1m');
    await waitFor(() => expect(areaData.at(-1)).toEqual(served));
    // Its last point is the printed figure.
    expect(hero().figure.textContent).toBe(
      f.signedMoney(body.periods['1m'].overview.totalReturn.uah!),
    );
    expect(areaData.at(-1)!.at(-1)!.netReturn).toBeCloseTo(
      body.periods['1m'].overview.totalReturn.uah!,
      2,
    );
  });

  it('hands its chart the full history’s series at «Від початку»', async () => {
    areaData.length = 0;
    await open(seedRows());
    expect(areaData.at(-1)).toEqual(overviewOf(seedRows()).returnSeries);
  });

  it('keeps its chart from the keyboard and the screen reader: the figures are printed above it', async () => {
    await open(seedRows());
    const area = hero().root.querySelector('[data-hero-area]')!;
    expect(area.getAttribute('aria-hidden')).toBe('true');
  });

  describe('its legend', () => {
    /** The nearest element that holds both labels. */
    const legendOf = (a: HTMLElement, b: HTMLElement) => {
      let el = a;
      while (!el.contains(b)) el = el.parentElement!;
      return el;
    };
    /** Elements that paint themselves in a hue, by an inline colour or a class naming it. */
    const keys = (within: HTMLElement, hue: RegExp) =>
      [...within.querySelectorAll<HTMLElement>('*')].filter((el) =>
        hue.test(`${el.getAttribute('style')} ${el.getAttribute('class')}`),
      );
    const ACCENT = /chart-accent|bg-accent/;
    const INCOME = /chart-income|bg-income/;
    const FOLLOWS = (a: Node, b: Node) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    /** The two labels, their words read from the dictionary first. */
    const labels = (root: HTMLElement) => {
      const ov = uk.analytics.overview;
      expect([ov.legendReturn, ov.legendIncome], 'the legend’s words are not in uk').toEqual([
        'Дохідність',
        'Дохід',
      ]);
      return {
        ret: within(root).getByText(ov.legendReturn),
        inc: within(root).getByText(ov.legendIncome),
      };
    };

    it('reads «Дохідність» and «Дохід» after the chart, inside the card, as text in the small role and muted', async () => {
      await open(seedRows());
      const { root } = hero();
      const area = root.querySelector<HTMLElement>('[data-hero-area]')!;
      const { ret, inc } = labels(root);
      expect(FOLLOWS(ret, inc)).toBeTruthy();
      for (const label of [ret, inc]) {
        expect(FOLLOWS(area, label), label.textContent!).toBeTruthy();
        expect(area.contains(label), label.textContent!).toBe(false);
        expect(label.closest('[aria-hidden="true"]'), label.textContent!).toBeNull();
      }
      const legend = legendOf(ret, inc);
      expect(root.contains(legend) && legend !== root).toBe(true);
      expect(legend.closest('.text-small')).not.toBeNull();
      expect(legend.closest('.text-muted')).not.toBeNull();
    });

    it('gives each layer a key in its hue, so identity is never colour alone', async () => {
      await open(seedRows());
      const { root } = hero();
      const { ret, inc } = labels(root);
      const legend = legendOf(ret, inc);
      const [accent] = keys(legend, ACCENT);
      const [income] = keys(legend, INCOME);
      expect(accent, 'no key in chart-accent').toBeDefined();
      expect(income, 'no key in chart-income').toBeDefined();
      expect(accent).not.toBe(income);
      // Each key sits with its own label, whichever side of it: the return's before the income's
      // label, the income's after the return's.
      expect(FOLLOWS(accent, inc)).toBeTruthy();
      expect(FOLLOWS(ret, income)).toBeTruthy();
    });

    it('is the same two words in English: «Return» and «Income»', async () => {
      expect(en.analytics.overview.legendReturn).toBe('Return');
      expect(en.analytics.overview.legendIncome).toBe('Income');
      await open(seedRows());
      act(() => useSettings.setState({ language: 'en' }));
      const { root } = hero();
      await waitFor(() =>
        expect(within(root).getByText(en.analytics.overview.legendReturn)).toBeTruthy(),
      );
      expect(within(root).getByText(en.analytics.overview.legendIncome)).toBeTruthy();
      expect(root.firstElementChild!.firstElementChild!.textContent).toBe(
        en.analytics.overview.totalReturnNet,
      );
    });
  });

  it('carries the XIRR on its row, and no cash-short chip', async () => {
    await open(seedRows());
    const text = hero().root.textContent!;
    expect(text).toMatch(/XIRR/);
    expect(text).not.toContain(uk.analytics.cashShort);
  });
});

describe('a window with no baseline (loading-and-compositions.md § Перенесено)', () => {
  // Held since February, first valued in June: a 3-month window opens against nothing valued.
  const late = () => ({ ...seedRows(), prices: SEED.prices.filter((p) => p.asOf >= '2026-06-01') });

  it('reads «—» in muted on «Приріст капіталу», over «немає з чим порівняти в цьому періоді»', async () => {
    await open(late(), 'UAH', true, '3m');
    const [gain] = tiles();
    expect(gain.label).toBe(uk.analytics.overview.capitalGain);
    expect(gain.value.textContent).toBe('—');
    expect(gain.value.className).toContain('text-muted');
    expect(gain.sub.textContent!.startsWith(uk.period.noComparison)).toBe(true);
    expect(gain.sub.className).toContain('text-muted');
    expect(gain.value.textContent! + gain.sub.textContent!).not.toContain('0,00');
  });

  it('still counts the window’s payouts in «Отриманий дохід», beside a hero and a gain that read «—»', async () => {
    const o = overviewOf(late(), '3m');
    // Not vacuous: the window has no baseline and paid something, after tax.
    expect(o.totalReturn.uah).toBeNull();
    expect(o.incomeNet.total).toBeGreaterThan(0);
    await open(late(), 'UAH', true, '3m');
    const [gain] = tiles();
    expect(gain.value.textContent).toBe('—');
    expect(gain.sub.textContent!.startsWith(uk.period.noComparison)).toBe(true);
    expect(hero().figure.textContent).toBe('—');
    expect(hero().change.textContent).toBe(uk.period.noComparison);
    const income = incomeTile();
    expect(income.value.textContent).toBe(f.money(o.incomeNet.total!));
    expect(income.value.className).not.toMatch(/text-(muted|pos|neg)/);
    expect(income.sub.textContent).toBe(splitOf(o.incomeNet));
  });

  it('reads «—» in muted as the hero’s figure, then the same words, with no % and no XIRR, and draws no chart', async () => {
    areaData.length = 0;
    await open(late(), 'UAH', true, '3m');
    const { root, figure, change } = hero();
    expect(figure.textContent).toBe('—');
    expect(figure.className).toContain('text-muted');
    expect(figure.className).not.toMatch(/text-pos|text-neg/);
    expect(change.textContent).toBe(uk.period.noComparison);
    // The words are muted, on the row or on the one span that holds them.
    const words = [change, ...change.querySelectorAll('*')].find(
      (el) => el.textContent === uk.period.noComparison && el.className.includes('text-muted'),
    );
    expect(words, 'the words are not muted').toBeDefined();
    expect(figure.textContent! + change.textContent).not.toContain('0,00');
    expect(change.textContent).not.toContain('%');
    expect(root.textContent).not.toContain('XIRR');
    // Not rendered, or handed nothing: either draws no chart.
    expect(areaData.at(-1) ?? null).toBeNull();
  });

  it('keeps a signed figure at the full history, where nothing was held before it opens', async () => {
    await open(late(), 'UAH', true, 'all');
    const [gain] = tiles();
    expect(gain.value.textContent).toMatch(/^[+−]/);
    expect(hero().figure.textContent).toMatch(/^[+−]/);
  });
});

describe('the four tiles under «Показники»', () => {
  it('read the capital gain, the income, the deposits and the cash, in that order, each value its ₴ apart', async () => {
    await open(seedRows());
    const ov = uk.analytics.overview;
    const got = tiles();
    expect(got.map((t) => t.label)).toEqual([
      ov.capitalGain,
      ov.incomeReceived,
      ov.depositedReinvested,
      ov.freeCash,
    ]);
    for (const t of got) {
      expect(t.value.querySelectorAll('.text-unit'), t.label!).toHaveLength(1);
      expect(t.value.className, t.label!).toMatch(/(?:^|\s)text-display-tile(?:\s|$)/);
      expect(t.value.className, t.label!).toContain('max-md:text-kpi');
    }
  });

  it('carry no XIRR line and no net return: the hero alone prints both', async () => {
    const o = overviewOf(seedRows());
    expect(o.portfolioXirr).not.toBeNull();
    await open(seedRows());
    const ov = uk.analytics.overview;
    for (const t of tiles()) expect(t.tile.textContent, t.label!).not.toMatch(/XIRR/);
    expect(hero().root.textContent).toMatch(/XIRR/);
    // The label stands once on the page, in the hero.
    expect(document.querySelector('main')!.textContent!.split(ov.totalReturnNet)).toHaveLength(2);
    expect(hero().root.textContent).toContain(ov.totalReturnNet);
  });

  describe('«Отриманий дохід»', () => {
    it('shows the income after tax: unsigned, in no sign colour, at the tile role', async () => {
      const o = overviewOf(seedRows());
      // Not vacuous: tax was withheld, so the net total is not the gross one.
      expect(o.incomeNet.taxes).toBeGreaterThan(0);
      expect(o.incomeNet.total).toBeLessThan(grossOf(seedRows()).total);
      await open(seedRows());
      const { value } = incomeTile();
      expect(value.textContent).toBe(f.money(o.incomeNet.total!));
      expect(value.textContent).not.toMatch(/^[+−]/);
      expect(value.className).not.toMatch(/text-(muted|pos|neg)/);
      expect(value.className).toMatch(/(?:^|\s)text-display-tile(?:\s|$)/);
      expect(value.className).toContain('max-md:text-kpi');
      expect(value.className).not.toContain('text-display-income');
    });

    it('splits it after tax in muted, alone: «дивіденди {d} · купони {c}»', async () => {
      const o = overviewOf(seedRows());
      expect(o.incomeNet.dividends).toBeLessThan(grossOf(seedRows()).dividends);
      await open(seedRows());
      const { sub } = incomeTile();
      expect(sub.textContent).toBe(splitOf(o.incomeNet));
      expect(sub.className).toContain('text-muted');
    });

    // Both windows hold p7's withholding, so the gross figures could not stand in for the net.
    it.each(['all', '3m'] as const)(
      'adds up to the kopeck in %s: its dividends and coupons make the tile, and the gain with it makes the hero',
      async (period) => {
        const o = overviewOf(seedRows(), period);
        expect(o.incomeNet.taxes).toBeGreaterThan(0);
        expect(o.incomeNet.total).not.toBeCloseTo(grossOf(seedRows(), period).total, 2);
        await open(seedRows(), 'UAH', true, period);
        const [gain] = tiles();
        const income = incomeTile();
        const split = [...income.sub.textContent!.matchAll(/\d[\d\s]*,\d{2}/g)].map((m) =>
          kopecks(m[0]),
        );
        expect(split).toHaveLength(2);
        expect(split[0] + split[1]).toBe(kopecks(income.value.textContent!));
        expect(kopecks(gain.value.textContent!) + kopecks(income.value.textContent!)).toBe(
          kopecks(hero().figure.textContent!),
        );
      },
    );

    it('is named once on the page, among the tiles', async () => {
      await open(seedRows());
      const label = uk.analytics.overview.incomeReceived;
      expect(document.querySelector('main')!.textContent!.split(label)).toHaveLength(2);
      expect(tiles().map((t) => t.label)).toContain(label);
    });
  });

  describe('with a figure wider than its tile (wave 31)', () => {
    // jsdom lays nothing out: the grid's width, its gap, the tiles' padding and each ruler
    // figure's width are answered here, the ruler's by the role it is drawn at.
    const realStyle = window.getComputedStyle.bind(window);
    let gridWidth = 0;
    function lay(
      width: number,
      widths: Record<string, number>,
      /** One figure, read off its text, that is wider than the rest. */
      wider?: { text: string; widths: Record<string, number> },
    ) {
      gridWidth = width;
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        const role = (this as HTMLElement).dataset?.role;
        const width = role
          ? (wider?.text === this.textContent ? wider.widths : widths)[role]
          : this.classList.contains('xl:grid-cols-4')
            ? gridWidth
            : 0;
        return {
          width,
          height: 0,
          top: 0,
          left: 0,
          right: width,
          bottom: 0,
          x: 0,
          y: 0,
        } as DOMRect;
      });
      const isGrid = (el: Element | null) => !!el?.classList.contains('xl:grid-cols-4');
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
        isGrid(el)
          ? ({ columnGap: '14px' } as CSSStyleDeclaration)
          : isGrid(el.parentElement)
            ? ({ paddingLeft: '17px', paddingRight: '17px' } as CSSStyleDeclaration)
            : realStyle(el, pseudo),
      );
    }
    afterEach(() => vi.restoreAllMocks());

    it('steps the four values down to kpi together where seven digits overflow 30 (1280)', async () => {
      lay(920, { 'display-tile': 217.8, kpi: 159.71, h3: 123.42 });
      await open(seedRows());
      await waitFor(() => expect(tiles()[0].value.className).toMatch(/(?:^|\s)text-kpi(?:\s|$)/));
      for (const t of tiles()) {
        expect(t.value.className, t.label!).toMatch(/(?:^|\s)text-kpi(?:\s|$)/);
        expect(t.value.className, t.label!).not.toContain('text-display-tile');
      }
      expect((tiles()[0].tile.parentElement as HTMLElement).style.gridTemplateColumns).toBe('');
    });

    it('measures the income’s figure among the four: where it alone overflows 30 they step down', async () => {
      const o = overviewOf(seedRows());
      lay(
        920,
        { 'display-tile': 100, kpi: 80, h3: 60 },
        {
          text: f.money(o.incomeNet.total!),
          widths: { 'display-tile': 217.8, kpi: 159.71, h3: 123.42 },
        },
      );
      await open(seedRows());
      await waitFor(() => expect(tiles()[0].value.className).toMatch(/(?:^|\s)text-kpi(?:\s|$)/));
      for (const t of tiles()) {
        expect(t.value.className, t.label!).toMatch(/(?:^|\s)text-kpi(?:\s|$)/);
      }
    });

    it('drops to one column past h3, the size decided again from the top', async () => {
      // Two columns hold 419 each, too few for h3; one holds 886, enough for kpi.
      lay(920, { 'display-tile': 900, kpi: 880, h3: 600 });
      await open(seedRows());
      const grid = () => tiles()[0].tile.parentElement as HTMLElement;
      await waitFor(() =>
        expect(grid().style.gridTemplateColumns).toBe('repeat(1, minmax(0, 1fr))'),
      );
      for (const t of tiles())
        expect(t.value.className, t.label!).toMatch(/(?:^|\s)text-kpi(?:\s|$)/);
    });

    it('decides again when the grid widens: the rail collapsing at 1280 brings back 30', async () => {
      const observed: ResizeObserverCallback[] = [];
      const before = globalThis.ResizeObserver;
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: ResizeObserverCallback) {
            observed.push(callback);
          }
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      try {
        lay(920, { 'display-tile': 217.8, kpi: 159.71, h3: 123.42 });
        await open(seedRows());
        await waitFor(() => expect(tiles()[0].value.className).toMatch(/(?:^|\s)text-kpi(?:\s|$)/));
        gridWidth = 1124;
        act(() => observed.forEach((callback) => callback([], {} as ResizeObserver)));
        await waitFor(() =>
          expect(tiles()[0].value.className).toMatch(/(?:^|\s)text-display-tile(?:\s|$)/),
        );
      } finally {
        vi.stubGlobal('ResizeObserver', before);
      }
    });
  });

  it('keep the cash-short chip under «Вільні кошти» when the cash is short, and nowhere when it is not', async () => {
    const seed = seedRows();
    await open(seed);
    expect(tiles()[3].sub.textContent).not.toContain(uk.analytics.cashShort);
    cleanup();

    const short = {
      ...seed,
      transactions: [
        ...seed.transactions,
        { id: 'w9', date: TODAY, type: 'withdrawal', assetId: '', amount: 100 } as Transaction,
      ],
    };
    expect(overviewOf(short).cashShort).toBe(true);
    await open(short);
    const got = tiles();
    expect(got[3].sub.textContent).toContain(uk.analytics.cashShort);
    for (const t of got.slice(0, 3))
      expect(t.sub.textContent).not.toContain(uk.analytics.cashShort);
  });
});

describe('«Виплати»', () => {
  it('holds «Найближчі виплати» and «Підказка ребалансу», and no income card', async () => {
    await open(seedRows());
    const ov = uk.analytics.overview;
    const heading = within(document.querySelector('main')!).getByRole('heading', {
      name: ov.payouts,
    });
    const cards = [...heading.nextElementSibling!.children];
    expect(cards.map((c) => c.firstElementChild!.textContent)).toEqual([
      ov.nextPayouts,
      ov.rebalanceHint,
    ]);
  });
});
