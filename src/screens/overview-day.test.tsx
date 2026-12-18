// @vitest-environment jsdom
// The «За день» card beside /overview's hero (overview-hero.md § Signed, the card beside the hero;
// § Implementation checks): the served day change and its % in `pos` / `neg`, the net return's
// last 14 changes as bars, and a foot carrying the capital, the other currency and NBU's rate.
// The hero and the card share a row from md where the content holds 600, and stack under it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor, within } from '@testing-library/react';
import { cloneElement, type ReactElement } from 'react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { dayBefore } from '@quirenote/core/dates';
import { makeFormat } from '@quirenote/core/money';
import type { PeriodOption } from '@quirenote/core/period';
import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { viewBody } from '@quirenote/core/view/serve';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { en, uk } from '../i18n/messages';

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const TODAY = '2026-07-28';
const RATE = 40;
const f = makeFormat('uk');
const fEn = makeFormat('en');
type Rows = { assets: Asset[]; transactions: Transaction[]; prices: typeof SEED.prices };
const seedRows = (): Rows => ({
  assets: SEED.assets as Asset[],
  transactions: SEED.transactions as Transaction[],
  prices: SEED.prices,
});
const overviewOf = (rows: Rows, period: PeriodOption) =>
  viewBody({
    assets: rows.assets,
    transactions: rows.transactions,
    userPrices: rows.prices,
    archiveRows: [],
    paymentDates: [],
    today: TODAY,
    fx: undefined,
  }).view.periods[period].overview;

/** The seed with its last quote day, the 27th, priced 10 % under what the 25th left: the one fall. */
const falling = (): Rows => {
  const seed = seedRows();
  return {
    ...seed,
    prices: seed.prices.map((p) => (p.asOf === '2026-07-27' ? { ...p, price: p.price * 0.9 } : p)),
  };
};
/** The seed up to the 25th: its last two quote days, the 24th and the 25th, are consecutive days. */
const consecutive = (): Rows => ({
  ...seedRows(),
  prices: seedRows().prices.filter((p) => p.asOf <= '2026-07-25'),
});
/** Held since February, first valued in June: a 3-month window opens against nothing valued. */
const late = (): Rows => ({
  ...seedRows(),
  prices: SEED.prices.filter((p) => p.asOf >= '2026-06-01'),
});
/** The portfolio's first day alone, held and quoted: the window's one quote day. */
const oneQuoteDay = (): Rows => {
  const seed = seedRows();
  const day = '2026-02-03';
  return {
    assets: seed.assets.filter((a) => a.firstPurchase === day),
    transactions: seed.transactions.filter((t) => t.date === day),
    prices: seed.prices.filter((p) => p.asOf === day),
  };
};
/** Two quote days, the first under a hryvnia, the day a change is measured from: its % has no basis. */
const tiny = (): Rows => {
  const asset = { ...seedRows().assets[1], id: 'tiny-asset', firstPurchase: '2026-07-01' };
  return {
    assets: [asset],
    transactions: [
      { id: 'tiny-d', date: '2026-07-01', type: 'deposit', assetId: '', amount: 0.5 },
      {
        id: 'tiny-b',
        date: '2026-07-01',
        type: 'buy',
        assetId: asset.id,
        amount: 0.5,
        quantity: 1,
      },
    ] as Transaction[],
    prices: [
      { assetId: asset.id, asOf: '2026-07-01', price: 0.55 },
      { assetId: asset.id, asOf: '2026-07-02', price: 0.6 },
    ],
  };
};

let api: FakeApi;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init));
vi.mock('../components/charts/YieldLines', () => ({ YieldLines: () => null }));
vi.mock('../components/charts/ReturnArea', () => ({ ReturnArea: () => null }));
vi.mock('../components/charts/AssetLine', () => ({ AssetLine: () => null }));
// jsdom lays nothing out, so the container hands the bars a fixed size: 400 × 64, the band's.
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width?: number; height?: number }>;
  }) => cloneElement(children, { width: 400, height: 64 }),
}));

// Set before the route graph loads: the persisted stores read `localStorage` as they load.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
// Reduced motion is answered yes, so a figure and the bars render at their values, not mid-tween.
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

const NB = String.fromCharCode(0xa0);
const NBU_PAGE = 'https://bank.gov.ua/ua/open-data';

async function open(
  rows: Rows,
  currency: 'UAH' | 'USD' = 'UAH',
  rated = true,
  period: PeriodOption = '1m',
  language: 'uk' | 'en' = 'uk',
) {
  api = fakeApi(rows, { today: TODAY });
  api.fx = rated ? { rate: RATE, date: TODAY } : undefined;
  // The period and the language are the account's: the view's answer overwrites the device's copy.
  api.settings = JSON.stringify({ period, language });
  useSettings.setState({ currency, period, language });
  const client = new QueryClient();
  const router = createMemoryRouter(routes, { initialEntries: ['/overview'] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(document.querySelector('main [data-hero] [elementtiming="figures"]')).not.toBeNull(),
  );
}

/** The card's parts. The loading state draws a card of its own, which holds no link. */
function day() {
  const root = [...document.querySelectorAll<HTMLElement>('main [data-day-card]')].find((c) =>
    c.querySelector('a'),
  );
  if (root === undefined) throw new Error('the «За день» card is not drawn');
  const band = root.querySelector<HTMLElement>('[data-day-bars]')!;
  const foot = root.querySelector<HTMLElement>('[data-day-foot]')!;
  const [label, figure] = [...root.children] as HTMLElement[];
  // The % line sits between the figure and the bars, and is absent with no day change.
  const between = figure.nextElementSibling as HTMLElement | null;
  const pct = between === band ? null : between;
  return { root, label, figure, pct, band, foot };
}

/** The paint of a figure, by its class: its sign's, or `muted`, and no other. */
function expectPaint(el: HTMLElement, tone: 'pos' | 'neg' | 'muted', what: string) {
  expect(el.className, what).toContain(`text-${tone}`);
  for (const other of (['pos', 'neg', 'muted'] as const).filter((t) => t !== tone))
    expect(el.className, what).not.toContain(`text-${other}`);
}

/** Every bar the chart drew in the band: one path each. */
const barsIn = (band: HTMLElement) => [
  ...band.querySelectorAll<SVGPathElement>('.recharts-bar-rectangle path.recharts-rectangle'),
];
/** The vertical extent of a bar's path, from the end points of its M, L and A commands. */
function spanOf(path: Element) {
  const ys = [...path.getAttribute('d')!.matchAll(/[MLA]([^MLAZ]+)/g)].map((m) =>
    m[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .at(-1)!,
  );
  return { top: Math.min(...ys), bottom: Math.max(...ys) };
}
const zeroOf = (band: HTMLElement) =>
  Number(band.querySelector('.recharts-reference-line-line')!.getAttribute('y1'));

describe('the words the card is made of', () => {
  it('are «За день», «За день, з DD.MM» and «Капітал», and the same three in English', () => {
    const ov = uk.analytics.overview;
    expect(ov.dayChange).toBe('За день');
    expect(ov.dayChangeSince('25.07')).toBe('За день, з 25.07');
    expect(ov.capital).toBe('Капітал');
    const enOv = en.analytics.overview;
    expect(enOv.dayChange).toBe('Day change');
    expect(enOv.dayChangeSince('25 Jul')).toBe('Day change, since 25 Jul');
    expect(enOv.capital).toBe('Capital');
  });
});

describe('the card beside the hero', () => {
  it('is the hero’s sibling after it, in one grid that goes two-up from md only where the content holds 600', async () => {
    await open(seedRows());
    const { root } = day();
    const hero = document.querySelector<HTMLElement>('main [data-hero]')!;
    const grid = hero.parentElement!;
    expect(hero.nextElementSibling).toBe(root);
    expect(root.parentElement).toBe(grid);
    const classes = grid.className.split(/\s+/);
    expect(classes).toContain('md:@min-[600px]:grid-cols-[1.6fr_1fr]');
    expect(classes).toContain('gap-3.5');
    // No other column count from a plain md, or a hero beside its card would stand at 408 wide.
    expect(classes.filter((c) => /grid-cols/.test(c) && !/(^|:)grid-cols-1$/.test(c))).toEqual([
      'md:@min-[600px]:grid-cols-[1.6fr_1fr]',
    ]);
    // The container the content width is asked of is the grid's parent, which is neither of them.
    expect(grid.parentElement!.classList.contains('@container')).toBe(true);
  });

  it('stands before «Показники»', async () => {
    await open(seedRows());
    const { root } = day();
    const figures = within(document.querySelector('main')!).getByRole('heading', {
      name: uk.analytics.overview.figures,
    });
    expect(root.compareDocumentPosition(figures) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is one glass card holding the label, the figure, the %, the bars and the foot, in that order', async () => {
    await open(seedRows());
    const { root, label, figure, pct, band, foot } = day();
    expect(root.classList.contains('glass')).toBe(true);
    expect(pct, 'the day has a change, so a % line').not.toBeNull();
    const parts = [...root.children];
    expect(parts).toHaveLength(5);
    [label, figure, pct, band, foot].forEach((part, i) => expect(parts[i], `part ${i}`).toBe(part));
    expect(band.getAttribute('aria-hidden')).toBe('true');
    expect(band.className.split(/\s+/)).toContain('h-16');
    expect(foot.className).toContain('text-small');
    expect(foot.className).toContain('text-muted');
  });
});

describe('its label', () => {
  it('reads «За день» where the quote day before the last is the calendar day before it', async () => {
    const o = overviewOf(consecutive(), '1m');
    // Not vacuous: the last two quote days really are consecutive.
    expect(o.dailyChanges.length).toBeGreaterThan(1);
    expect(dayBefore(o.dailyChanges.at(-1)!.date)).toBe(o.dayChange!.from);
    await open(consecutive());
    expect(day().label.textContent).toBe(uk.analytics.overview.dayChange);
  });

  it('reads «За день, з DD.MM» where the day before the last quote day held no quotes', async () => {
    const o = overviewOf(seedRows(), '1m');
    // Not vacuous: the day before the last quote day was not quoted, so the change starts earlier.
    expect(dayBefore(o.dailyChanges.at(-1)!.date)).not.toBe(o.dayChange!.from);
    await open(seedRows());
    const label = day().label.textContent;
    expect(label).toBe(uk.analytics.overview.dayChangeSince(f.dateShort(o.dayChange!.from)));
    expect(label).toMatch(/^За день, з \d{2}\.\d{2}$/);
  });

  it('dates itself the same way at «Від початку»', async () => {
    const o = overviewOf(seedRows(), 'all');
    expect(dayBefore(o.dailyChanges.at(-1)!.date)).not.toBe(o.dayChange!.from);
    await open(seedRows(), 'UAH', true, 'all');
    expect(day().label.textContent).toBe(
      uk.analytics.overview.dayChangeSince(f.dateShort(o.dayChange!.from)),
    );
  });

  it('reads «Day change» and «Day change, since {date}» in English', async () => {
    await open(consecutive(), 'UAH', true, '1m', 'en');
    expect(day().label.textContent).toBe(en.analytics.overview.dayChange);
    cleanup();

    const o = overviewOf(seedRows(), '1m');
    await open(seedRows(), 'UAH', true, '1m', 'en');
    const label = day().label.textContent;
    expect(label).toBe(en.analytics.overview.dayChangeSince(fEn.dateShort(o.dayChange!.from)));
    expect(label!.startsWith('Day change, since ')).toBe(true);
  });
});

describe('its figure and its %', () => {
  it('read the served day change and its % in pos where the day rose', async () => {
    const o = overviewOf(seedRows(), '1m');
    expect(o.dayChange!.uah).toBeGreaterThan(0);
    expect(o.dayChange!.pct).toBeGreaterThan(0);
    await open(seedRows());
    const { figure, pct } = day();
    expect(figure.textContent).toBe(f.signedMoney(o.dayChange!.uah));
    expect(figure.querySelectorAll('.text-unit')).toHaveLength(1);
    expect(figure.className).toContain('font-display');
    expect(figure.className).toMatch(/(?:^|\s)text-display-tile(?:\s|$)/);
    expect(figure.className).toContain('max-md:text-kpi');
    expectPaint(figure, 'pos', 'the figure');
    expect(pct!.textContent).toBe(f.pct(o.dayChange!.pct!));
    expect(pct!.className).toContain('text-small');
    expect(pct!.className).toContain('font-semibold');
    expectPaint(pct!, 'pos', 'the %');
  });

  it('paint both in neg where the day fell', async () => {
    const o = overviewOf(falling(), '1m');
    expect(o.dayChange!.uah).toBeLessThan(0);
    expect(o.dayChange!.pct).toBeLessThan(0);
    await open(falling());
    const { figure, pct } = day();
    expect(figure.textContent).toBe(f.signedMoney(o.dayChange!.uah));
    expectPaint(figure, 'neg', 'the figure');
    expect(pct!.textContent).toBe(f.pct(o.dayChange!.pct!));
    expectPaint(pct!, 'neg', 'the %');
  });

  it('follow the day change at «Від початку» as they do at «1 місяць»', async () => {
    const o = overviewOf(seedRows(), 'all');
    await open(seedRows(), 'UAH', true, 'all');
    expect(day().figure.textContent).toBe(f.signedMoney(o.dayChange!.uah));
    expect(day().pct!.textContent).toBe(f.pct(o.dayChange!.pct!));
  });

  it('convert the figure at the served rate under $, and leave the % as it is', async () => {
    const o = overviewOf(seedRows(), '1m');
    await open(seedRows(), 'USD');
    const { figure, pct } = day();
    expect(figure.textContent).toBe(f.signedMoney(o.dayChange!.uah / RATE, 'USD'));
    expectPaint(figure, 'pos', 'the figure');
    expect(pct!.textContent).toBe(f.pct(o.dayChange!.pct!));
  });

  it('read «—» in muted under $ with no rate, and keep the % in its sign’s paint', async () => {
    const o = overviewOf(falling(), '1m');
    await open(falling(), 'USD', false);
    const { figure, pct } = day();
    expect(figure.textContent).toBe('—');
    expectPaint(figure, 'muted', 'the figure');
    expect(pct!.textContent).toBe(f.pct(o.dayChange!.pct!));
    expectPaint(pct!, 'neg', 'the %');
  });

  it('read the figure, and «—» in muted for a % with no basis', async () => {
    const o = overviewOf(tiny(), 'all');
    // Not vacuous: the change is served, and its % is not.
    expect(o.dayChange!.uah).toBeGreaterThan(0);
    expect(o.dayChange!.pct).toBeNull();
    await open(tiny(), 'UAH', true, 'all');
    const { figure, pct } = day();
    expect(figure.textContent).toBe(f.signedMoney(o.dayChange!.uah));
    expectPaint(figure, 'pos', 'the figure');
    expect(pct!.textContent).toBe('—');
    expectPaint(pct!, 'muted', 'the %');
  });
});

describe('its bars', () => {
  it('draw the 14 served changes, in a band of 64 px that holds nothing else', async () => {
    const o = overviewOf(seedRows(), '1m');
    // Not vacuous: the window holds more days than the card keeps, and each change is a bar.
    expect(o.dailyChanges).toHaveLength(14);
    expect(o.dailyChanges.every((c) => c.change !== 0)).toBe(true);
    await open(seedRows());
    const { band } = day();
    expect(barsIn(band)).toHaveLength(14);
    expect(band.querySelectorAll('.recharts-bar')).toHaveLength(1);
    expect(band.getAttribute('aria-hidden')).toBe('true');
  });

  it('draw a fall under the 0 line, and a rise on it, in the order of the days', async () => {
    const o = overviewOf(falling(), '1m');
    // Not vacuous: the last day fell, and the days before it rose.
    expect(o.dailyChanges.at(-1)!.change).toBeLessThan(0);
    expect(o.dailyChanges.some((c) => c.change > 0)).toBe(true);
    await open(falling());
    const { band } = day();
    const zero = zeroOf(band);
    const drawn = barsIn(band).map(spanOf);
    expect(drawn).toHaveLength(o.dailyChanges.length);
    drawn.forEach((span, i) => {
      const { date, change } = o.dailyChanges[i];
      if (change > 0) expect(span.bottom, `${date} rises from the line`).toBeCloseTo(zero, 1);
      else expect(span.top, `${date} hangs from the line`).toBeCloseTo(zero, 1);
    });
    const last = drawn.at(-1)!;
    expect(last.bottom, 'the fall is under the 0 line').toBeGreaterThan(zero + 1);
  });

  it('draw none where the window holds one quote day, and the band is still there, empty', async () => {
    const o = overviewOf(oneQuoteDay(), 'all');
    // Not vacuous: one change is served, and it is the day change the figure reads.
    expect(o.dailyChanges).toHaveLength(1);
    expect(o.dayChange).not.toBeNull();
    await open(oneQuoteDay(), 'UAH', true, 'all');
    const { band, figure } = day();
    expect(band.getAttribute('aria-hidden')).toBe('true');
    expect(band.className.split(/\s+/)).toContain('h-16');
    expect(band.children).toHaveLength(0);
    expect(figure.textContent).toBe(f.signedMoney(o.dayChange!.uah));
  });

  it('draw both where the window holds two quote days: two is enough', async () => {
    const o = overviewOf(tiny(), 'all');
    expect(o.dailyChanges).toHaveLength(2);
    expect(o.dailyChanges.every((c) => c.change > 0)).toBe(true);
    await open(tiny(), 'UAH', true, 'all');
    expect(barsIn(day().band)).toHaveLength(2);
  });
});

describe('a window with no baseline', () => {
  it('reads «За день» over «—» in muted, with no % and no bars, the band still there', async () => {
    const o = overviewOf(late(), '3m');
    // Not vacuous: the window has no baseline, so nothing is served for the day.
    expect(o.totalReturn.uah).toBeNull();
    expect(o.dayChange).toBeNull();
    expect(o.dailyChanges).toEqual([]);
    await open(late(), 'UAH', true, '3m');
    const { root, label, figure, pct, band } = day();
    expect(label.textContent).toBe(uk.analytics.overview.dayChange);
    expect(figure.textContent).toBe('—');
    expectPaint(figure, 'muted', 'the figure');
    expect(figure.textContent).not.toContain('0,00');
    expect(pct, 'a day with no change has no % line').toBeNull();
    expect(root.textContent).not.toContain('%');
    expect(band.getAttribute('aria-hidden')).toBe('true');
    expect(band.className.split(/\s+/)).toContain('h-16');
    expect(band.children).toHaveLength(0);
  });

  it('reads its foot as in any window: the capital does not depend on a baseline', async () => {
    const o = overviewOf(late(), '3m');
    expect(o.dayChange).toBeNull();
    await open(late(), 'UAH', true, '3m');
    expect(day().foot.textContent).toBe(
      `${uk.analytics.overview.capital} ${f.money(o.total)} · ${f.money(o.total / RATE, 'USD')} · НБУ${NB}${RATE} на${NB}28.07.2026`,
    );
  });
});

describe('its foot', () => {
  const rateLine = `НБУ${NB}${RATE} на${NB}28.07.2026`;

  it('reads «Капітал {₴} · {$} · НБУ {rate} на {date}», the capital in its own element in ink and semibold', async () => {
    const o = overviewOf(seedRows(), '1m');
    expect(o.total).toBeGreaterThan(0);
    await open(seedRows());
    const { foot } = day();
    expect(foot.textContent).toBe(
      `${uk.analytics.overview.capital} ${f.money(o.total)} · ${f.money(o.total / RATE, 'USD')} · ${rateLine}`,
    );
    const capital = [...foot.querySelectorAll<HTMLElement>('*')].find(
      (el) => el.textContent === f.money(o.total),
    );
    expect(capital, 'the capital has no element of its own').toBeDefined();
    expect(capital!.className).toContain('text-ink');
    expect(capital!.className).toContain('font-semibold');
  });

  it('reads the capital in $ and the ₴ after it under $: the two swap', async () => {
    const o = overviewOf(seedRows(), '1m');
    await open(seedRows(), 'USD');
    const { foot } = day();
    expect(foot.textContent).toBe(
      `${uk.analytics.overview.capital} ${f.money(o.total / RATE, 'USD')} · ${f.money(o.total)} · ${rateLine}`,
    );
    const capital = [...foot.querySelectorAll<HTMLElement>('*')].find(
      (el) => el.textContent === f.money(o.total / RATE, 'USD'),
    );
    expect(capital, 'the capital has no element of its own').toBeDefined();
    expect(capital!.className).toContain('text-ink');
    expect(capital!.className).toContain('font-semibold');
  });

  it('reads «—» for the converted figure and says the rate is unavailable, in ₴ and in $', async () => {
    const o = overviewOf(seedRows(), '1m');
    await open(seedRows(), 'UAH', false);
    expect(day().foot.textContent).toBe(
      `${uk.analytics.overview.capital} ${f.money(o.total)} · — · НБУ — курс недоступний`,
    );
    cleanup();

    await open(seedRows(), 'USD', false);
    expect(day().foot.textContent).toBe(
      `${uk.analytics.overview.capital} — · ${f.money(o.total)} · НБУ — курс недоступний`,
    );
  });

  it('links «НБУ» to NBU’s open data, as the rate line has', async () => {
    await open(seedRows());
    const link = within(day().foot).getByRole('link', { name: 'НБУ, відкриті дані' });
    expect(link.textContent).toBe('НБУ');
    expect(link.getAttribute('href')).toBe(NBU_PAGE);
    expect(within(day().root).getAllByRole('link')).toHaveLength(1);
  });

  it('reads «Capital» in English, with the NBU rate line after it', async () => {
    const o = overviewOf(seedRows(), '1m');
    await open(seedRows(), 'UAH', true, '1m', 'en');
    const { foot } = day();
    expect(
      foot.textContent!.startsWith(`${en.analytics.overview.capital} ${fEn.money(o.total)} · `),
    ).toBe(true);
    expect(foot.textContent).toContain(` · ${fEn.money(o.total / RATE, 'USD')} · NBU`);
  });

  it('wraps rather than overflows: it holds no nowrap, no truncation and no scroller of its own', async () => {
    await open(seedRows());
    const { foot, root } = day();
    for (const el of [foot, root]) {
      expect(el.className).not.toMatch(
        /whitespace-nowrap|truncate|overflow-x|overflow-auto|overflow-scroll/,
      );
    }
  });
});
