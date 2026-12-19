// @vitest-environment jsdom
// A gift on the screens that print its figures: the income tile names it, and a gift no quote values
// leaves the cost, and every capital gain made of it, «—» while the total return stands.
// Rendered through the real router over a fake of the user API, as a reader opens them.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor, within } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { makeFormat } from '@quirenote/core/money';
import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { viewBody } from '@quirenote/core/view/serve';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { RouterProvider } from '../__fixtures__/router';
import { uk } from '../i18n/messages';

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const TODAY = '2026-07-28';
const f = makeFormat('uk');

const rowsWith = (gift: Transaction, extra: Asset[] = []) => ({
  assets: [...(SEED.assets as Asset[]), ...extra],
  transactions: [...(SEED.transactions as Transaction[]), gift],
  prices: SEED.prices,
});
const gift = (assetId: string): Transaction => ({
  id: 'g1',
  date: '2026-07-10',
  type: 'gift',
  assetId,
  quantity: 2,
});
const held = SEED.assets[0] as Asset;
const unquoted: Asset = { ...held, id: 'unquoted', name: 'Unquoted fund', code: 'UQ' };
const VALUED = rowsWith(gift(held.id));
// No quote of the asset on or before the gift's day, so nothing says what it was worth.
const UNVALUED = rowsWith(gift(unquoted.id), [unquoted]);

const bodyOf = (rows: typeof VALUED) =>
  viewBody({
    assets: rows.assets,
    transactions: rows.transactions,
    userPrices: rows.prices,
    archiveRows: [],
    paymentDates: [],
    today: TODAY,
    fx: undefined,
  });
const viewOf = (rows: typeof VALUED) => bodyOf(rows).view;

let api: FakeApi;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init));
vi.mock('../components/charts/YieldLines', () => ({ YieldLines: () => null }));
vi.mock('../components/charts/ReturnArea', () => ({ ReturnArea: () => null }));
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
const breakpoint = { desktop: true };
vi.stubGlobal('matchMedia', (query: string) => ({
  // A getter: the app holds one MediaQueryList and reads it on every render. Motion is reduced, so a
  // figure stands at once instead of counting up to itself.
  get matches() {
    return query.includes('reduce') || (query.includes('min-width') && breakpoint.desktop);
  },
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
afterEach(() => {
  cleanup();
  breakpoint.desktop = true;
});

const { routes } = await import('../routes');
const { useSettings } = await import('../state/settings');

async function open(path: string, rows: typeof VALUED, ready: string): Promise<void> {
  api = fakeApi(rows, { today: TODAY });
  api.settings = JSON.stringify({ period: 'all' });
  useSettings.setState({ currency: 'UAH', period: 'all' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector(ready)).not.toBeNull());
}

/** A tile of «Показники» by its label, read as its value and its sub-line. */
function tile(label: string) {
  const heading = within(document.querySelector('main')!).getByRole('heading', {
    name: uk.analytics.overview.figures,
  });
  const found = [...heading.nextElementSibling!.children].find(
    (el) => el.children[0].textContent === label,
  )!;
  return { value: found.children[1] as HTMLElement, sub: found.children[2] as HTMLElement };
}

describe('/overview', () => {
  it('counts the gift in «Отриманий дохід» and names it after the coupons', async () => {
    const income = viewOf(VALUED).periods.all.overview.incomeNet;
    expect(income.gifts).toBeGreaterThan(0);
    await open('/overview', VALUED, 'main [data-hero]');
    const { value, sub } = tile(uk.analytics.overview.incomeReceived);
    expect(value.textContent).toBe(f.money(income.total!));
    expect(sub.textContent).toBe(
      `дивіденди ${f.money(income.dividends)} · купони ${f.money(income.coupons)} · подарунки ${f.money(income.gifts!)}`,
    );
  });

  it('reads an unvalued gift as «—» in both gain and income, and keeps the return over them', async () => {
    const o = viewOf(UNVALUED).periods.all.overview;
    await open('/overview', UNVALUED, 'main [data-hero]');
    const income = tile(uk.analytics.overview.incomeReceived);
    expect(income.value.textContent).toBe('—');
    expect(income.sub.textContent).toBe(
      `дивіденди ${f.money(o.incomeNet.dividends)} · купони ${f.money(o.incomeNet.coupons)} · подарунки —`,
    );
    const gain = tile(uk.analytics.overview.capitalGain);
    expect(gain.value.textContent).toBe('—');
    // The period has a left end to compare with: the cost is what is missing.
    expect(gain.sub.textContent).not.toContain(uk.period.noComparison);
    expect(document.querySelector('main [data-hero] [elementtiming="figures"]')!.textContent).toBe(
      f.signedMoney(o.totalReturn.uah!),
    );
  });
});

describe('the portfolio-wide capital gain of a gift no quote values', () => {
  it('reads «—», muted, in the Total of /portfolio, its cost beside it', async () => {
    await open('/portfolio', UNVALUED, 'main [data-total] td');
    const cells = [...document.querySelectorAll<HTMLElement>('main [data-total] td')];
    const dashes = cells.filter((c) => c.textContent === '—');
    expect(dashes).toHaveLength(3);
    expect(dashes.filter((c) => /text-muted/.test(c.className))).toHaveLength(2);
    expect(document.querySelector('main')!.textContent).not.toMatch(/NaN|undefined/);
  });

  it('reads «—» beside the capital in the sidebar, which stays', async () => {
    await open('/portfolio', UNVALUED, 'main [data-total] td');
    const total = f.moneyWhole(viewOf(UNVALUED).capital.total);
    const line = [...document.querySelectorAll<HTMLElement>('.sr-only')]
      .filter((el) => el.textContent === `${uk.sidebar.totalCapital}: `)
      .map((el) => el.parentElement!)
      .find((el) => el.textContent!.includes(' · '))!;
    // The view's figure, once it has answered.
    await waitFor(() => expect(line.textContent).toBe(`${uk.sidebar.totalCapital}: ${total} · —`));
    expect((line.lastElementChild as HTMLElement).className).not.toMatch(/text-(pos|neg)/);
  });

  it('reads «—» on the phone cards too', async () => {
    breakpoint.desktop = false;
    await open('/portfolio', UNVALUED, 'main dl');
    expect(document.querySelector('main')!.textContent).toContain(`${uk.analytics.invested}—`);
    expect(document.querySelector('main')!.textContent).not.toMatch(/NaN|undefined/);
  });
});

describe('/, the quotes form', () => {
  // With no stated coupon, the bond's accrual is estimated from what was paid for it.
  it('still offers a bond its accrual once a gift of it is in the ledger', async () => {
    const bond = {
      ...(SEED.assets[2] as Asset),
      couponAmount: undefined,
      couponRatePct: undefined,
    };
    const rows = rowsWith(gift(bond.id));
    await open(
      '/',
      { ...rows, assets: rows.assets.map((a) => (a.id === bond.id ? bond : a)) },
      `main input#quote-${bond.id}`,
    );
    const words = uk.dailyQuotes.useSuggested('').replace(/\s*\?$/, '');
    const row = document
      .querySelector(`main input#quote-${bond.id}`)!
      .closest('[class~="py-3.5"]')!;
    await waitFor(() => expect(row.textContent).toContain(words));
  });
});

describe('/transactions', () => {
  it('names the row «Подарунок», its units told and its value where an amount stands', async () => {
    await open('/transactions', VALUED, '[data-delete-row="g1"]');
    const row = document.querySelector('[data-delete-row="g1"]')!.closest('tbody')!.textContent!;
    expect(row).toContain('Подарунок');
    expect(row).toContain(f.num(bodyOf(VALUED).giftValues.g1));
    expect(row).not.toMatch(/—|NaN|undefined/);
  });

  it('reads «—» for a gift with no price', async () => {
    await open('/transactions', UNVALUED, '[data-delete-row="g1"]');
    const row = document.querySelector('[data-delete-row="g1"]')!.closest('tbody')!.textContent!;
    expect(row).toContain('—');
    expect(row).not.toMatch(/NaN|undefined/);
  });
});
