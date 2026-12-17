// @vitest-environment jsdom
// A sale can have tax withheld from it, so the transaction form offers the withholding on a Sell
// as it does on the two payouts, and on no other type (#813). Driven through the real route and
// client over a fake of the user API, so what is asserted is what the page sends.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeFormat } from '@quirenote/core/money';
import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction, TxType } from '@quirenote/core/types';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { uk } from '../i18n/messages';

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const TODAY = '2026-07-28';

let api: FakeApi;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init));
vi.mock('../components/charts/YieldLines', () => ({ YieldLines: () => null }));

// Set before the route graph loads: the persisted stores read `localStorage` as they load.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
vi.stubGlobal('scrollTo', () => {});
// jsdom lays nothing out and answers no media query.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('min-width'),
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

// Loaded while the file is collected, so the import counts against no test's timeout.
const { routes } = await import('../routes');
const { useDraft } = await import('../state/draft');

beforeEach(() => {
  api = fakeApi(
    {
      assets: SEED.assets as Asset[],
      transactions: SEED.transactions as Transaction[],
      prices: SEED.prices,
    },
    { today: TODAY },
  );
});
afterEach(() => {
  cleanup();
  useDraft.setState(useDraft.getInitialState(), true);
});

async function open(path: string) {
  const client = new QueryClient();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  // The sidebar's capital is «—» until the view answers with the tag a write is sent under.
  await waitFor(() =>
    expect(
      within(document.querySelector('aside')!).getByText(new RegExp(`^${uk.sidebar.totalCapital}`))
        .nextSibling!.textContent,
    ).not.toBe('—'),
  );
}

const panel = () => screen.getByRole('button', { name: uk.transaction.submit }).closest('form')!;
const withholding = () => within(panel()).queryByLabelText(uk.transaction.withholding);

/** A Radix Select reports a pick through its hidden native `<select>`; the trigger then reads it. */
async function pick(value: string, label: string) {
  const native = Array.from(panel().querySelectorAll('select')).find((s) =>
    s.querySelector(`option[value="${value}"]`),
  );
  if (native === undefined) throw new Error(`no native select offers ${value}`);
  fireEvent.change(native, { target: { value } });
  // A pick that did not take fails here and not at the field under test.
  await waitFor(() =>
    expect(
      Array.from(panel().querySelectorAll('button[role="combobox"]')).map((b) => b.textContent),
    ).toContain(label),
  );
}

const pickType = (type: TxType) => pick(type, uk.transaction.types[type]);
// The default asset is not held under jsdom, and a sell needs one.
const pickAsset = () => pick(SEED.assets[0].id, SEED.assets[0].name);

function fill(id: string, value: string) {
  const input = panel().querySelector<HTMLInputElement>(`#${id}`);
  if (input === null) throw new Error(`no input #${id}`);
  fireEvent.change(input, { target: { value } });
}

// The leaving field stays mounted for its exit, so a shown or hidden field is waited for.
const shown = () => waitFor(() => expect(withholding()).not.toBeNull());
const gone = () => waitFor(() => expect(withholding()).toBeNull());

const writes = () =>
  api.seen.filter((r) => r.method === 'POST' && r.path.split('?')[0].endsWith('/mutations'));

async function refusal() {
  await waitFor(() => expect(document.getElementById('tx-withholding-error')).not.toBeNull());
  return document.getElementById('tx-withholding-error')!.textContent;
}

describe('which types offer the withholding', () => {
  it('Sell shows it', async () => {
    await open('/transactions');

    await pickType('sell');

    await shown();
  });

  it.each(['buy', 'reinvest', 'redemption'] as const)('%s hides it', async (type) => {
    await open('/transactions');
    await pickType('sell');
    await shown();

    await pickType(type);

    await gone();
  });

  it('a payout still shows it', async () => {
    await open('/transactions');

    await pickType('dividend_accrual');

    await shown();
  });

  it('a value typed on Sell is gone when Sell comes back', async () => {
    await open('/transactions');
    await pickType('sell');
    await shown();
    fill('tx-withholding', '20');
    expect((withholding() as HTMLInputElement).value).toBe('20');

    await pickType('buy');
    await gone();
    await pickType('sell');
    await shown();

    expect((withholding() as HTMLInputElement).value).toBe('');
  });
});

describe('a sell recorded with a withholding', () => {
  it('sends it in its one write', async () => {
    await open('/transactions');
    await pickType('sell');
    await pickAsset();
    await shown();
    fill('tx-quantity', '10');
    fill('tx-amount', '1100');
    fill('tx-withholding', '20');

    fireEvent.click(screen.getByRole('button', { name: uk.transaction.submit }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    const { ops } = JSON.parse(writes()[0].body) as {
      ops: { op: string; transaction?: Record<string, unknown> }[];
    };
    const added = ops.filter((o) => o.op === 'transaction.add');
    expect(added).toHaveLength(1);
    expect(added[0].transaction).toMatchObject({
      type: 'sell',
      quantity: 10,
      amount: 1100,
      taxWithheld: 20,
    });
  });
});

describe('a withholding at or above the amount', () => {
  it.each([
    ['equal to it', '1100'],
    ['above it', '1200'],
  ])('%s writes nothing and says so', async (_, tax) => {
    await open('/transactions');
    await pickType('sell');
    await pickAsset();
    await shown();
    fill('tx-quantity', '10');
    fill('tx-amount', '1100');
    fill('tx-withholding', tax);

    fireEvent.click(screen.getByRole('button', { name: uk.transaction.submit }));

    expect(await refusal()).toBe(uk.transaction.withholdingAboveAmount);
    expect(writes()).toHaveLength(0);
  });

  // The field reads «За одиницю, ₴» but the bound is on the total, so the refusal names the total.
  it('in per-unit mode names the total, not the price on screen', async () => {
    await open('/transactions');
    await pickType('sell');
    await pickAsset();
    await shown();
    fill('tx-quantity', '10');
    fireEvent.click(
      within(panel()).getByRole('radio', { name: new RegExp(uk.transaction.priceUnit) }),
    );
    fill('tx-amount', '110');
    fill('tx-withholding', '1200');

    fireEvent.click(screen.getByRole('button', { name: uk.transaction.submit }));

    expect(await refusal()).toBe(
      uk.transaction.withholdingAboveTotal(makeFormat('uk').money(1100)),
    );
    expect(writes()).toHaveLength(0);
  });

  // The figure follows the fields, so the refusal has to follow them too: a total raised past the
  // withholding must not leave a sentence that names a total the withholding is already below.
  it.each([
    ['the price', 'tx-amount', '130'],
    ['the count', 'tx-quantity', '12'],
  ])('clears when %s lifts the total past it', async (_, id, value) => {
    await open('/transactions');
    await pickType('sell');
    await pickAsset();
    await shown();
    fill('tx-quantity', '10');
    fireEvent.click(
      within(panel()).getByRole('radio', { name: new RegExp(uk.transaction.priceUnit) }),
    );
    fill('tx-amount', '110');
    fill('tx-withholding', '1200');
    fireEvent.click(screen.getByRole('button', { name: uk.transaction.submit }));
    await refusal();

    fill(id, value);

    await waitFor(() => expect(document.getElementById('tx-withholding-error')).toBeNull());
    expect(withholding()!.getAttribute('aria-invalid')).toBeNull();
  });
});
