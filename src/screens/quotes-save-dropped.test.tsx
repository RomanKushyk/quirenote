// @vitest-environment jsdom
// A save the server answers by dropping a quote (an asset held none of that day, so the quote has no
// per-unit price) says so, instead of «Зріз збережено»: the error toast when every quote sent was
// dropped, the info toast naming the dropped asset when the rest was stored. The typed value stays in
// its row, and the draft's record of the day (what a sign-out compares against) holds what the server
// kept. Rendered through the real router over a fake of the user API, as a reader opens `/`.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ledgerUnits } from '@quirenote/core/derive';
import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { RouterProvider } from '../__fixtures__/router';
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
vi.mock('../components/charts/YieldLines', () => ({ YieldLines: () => null }));
vi.mock('../components/charts/BalancesArea', () => ({ BalancesArea: () => null }));
vi.mock('../components/charts/PayoutsBars', () => ({ PayoutsBars: () => null }));

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const DAY = '2026-02-10';
// The seed's first asset is held on DAY and its fourth is bought months later: the fake API drops a
// quote for the fourth and stores one for the first.
const [HELD, , , DROPPED] = SEED.assets.map((a) => a.id);
const nameOf = (id: string) => SEED.assets.find((a) => a.id === id)!.name;

// DAY's own prices are left out, so no row is prefilled and the quotes a case types are all a save sends.
// The app-open reminder is an info toast of its own, so it is off: only the save's are counted.
const freshApi = () =>
  Object.assign(
    fakeApi(
      {
        assets: SEED.assets as Asset[],
        transactions: SEED.transactions as Transaction[],
        prices: SEED.prices.filter((p) => p.asOf !== DAY),
      },
      { today: '2026-07-28' },
    ),
    { settings: JSON.stringify({ remindersEnabled: false }) },
  );
let api: FakeApi = freshApi();
// Reads held from the write's answer on, for the case that looks at the draft before the view lands.
let held: Promise<void> | undefined;
let heldReads = 0;
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const reply = await api.fetch(input, init);
  const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
  if (held !== undefined && method === 'GET' && api.version > 0) {
    heldReads += 1;
    await held;
  }
  return reply;
});

const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
// The wide shell: every `min-width` query matches.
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

const { routes } = await import('../routes');
const { useDraft } = await import('../state/draft');
const { toast } = await import('sonner');

beforeEach(() => {
  api = freshApi();
  held = undefined;
  heldReads = 0;
  for (const fn of [toast.error, toast.success, toast.info]) vi.mocked(fn).mockClear();
});
afterEach(cleanup);

const save = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: uk.dailyQuotes.saveSnapshot });
const told = (fn: unknown) =>
  vi.mocked(fn as typeof toast.error).mock.calls.map(([message]) => message);
/** The save has come to an answer, whichever toast says it. */
const settled = () =>
  waitFor(() =>
    expect(
      told(toast.error).length + told(toast.success).length + told(toast.info).length,
    ).toBeGreaterThan(0),
  );

/** `/` on DAY with `quotes` typed, once the day it would write over has landed. */
async function open(quotes: Record<string, string>) {
  useDraft.setState({ date: DAY, quotes, origins: {}, baseline: { recorded: {}, ids: [] } });
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(
    () => {
      expect(document.getElementById(`quote-${DROPPED}`)).not.toBeNull();
      expect(save().disabled).toBe(false);
    },
    { timeout: 3_000 },
  );
}

const ONLY_DROPPED = { [DROPPED]: '500' };
const BESIDE_KEPT = { [DROPPED]: '500', [HELD]: '65000' };
const CASES = [
  ['alone', ONLY_DROPPED],
  ['beside a quote that is kept', BESIDE_KEPT],
] as const;

describe('on /, a save that the server drops a quote from', () => {
  it('rests on a day that holds the one asset and none of the other', () => {
    const { units } = ledgerUnits(SEED.transactions as Transaction[], DAY);
    expect(units[HELD]).toBeGreaterThan(0);
    expect(units[DROPPED] ?? 0).toBe(0);
  });

  it('says it did not save, and not that it did, when its only quote is the dropped one', async () => {
    await open(ONLY_DROPPED);

    fireEvent.click(save());
    await settled();

    expect(toast.success).not.toHaveBeenCalled();
    expect(told(toast.error)).toEqual([uk.dailyQuotes.notSavedNoUnits(nameOf(DROPPED))]);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('names the dropped asset and says the rest was saved, when another quote is kept', async () => {
    await open(BESIDE_KEPT);

    fireEvent.click(save());
    await settled();

    expect(toast.success).not.toHaveBeenCalled();
    expect(told(toast.info)).toEqual([uk.dailyQuotes.savedWithoutNoUnits(nameOf(DROPPED))]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(api.rows.prices.filter((p) => p.asOf === DAY).map((p) => p.assetId)).toEqual([HELD]);
  });

  it.each(CASES)('leaves the typed value in its row, %s', async (_, quotes) => {
    await open(quotes);

    fireEvent.click(save());
    await settled();

    expect((document.getElementById(`quote-${DROPPED}`) as HTMLInputElement).value).toBe('500');
    expect(useDraft.getState().quotes[DROPPED]).toBe('500');
  });

  // The record is read before the view lands again, which would rewrite it from the day's own rows.
  it.each(CASES)('records only what the server kept, %s', async (_, quotes) => {
    await open(quotes);
    let release!: () => void;
    held = new Promise<void>((resolve) => (release = resolve));

    fireEvent.click(save());
    await waitFor(() => expect(heldReads).toBeGreaterThan(0));

    expect(useDraft.getState().baseline.recorded).toEqual(HELD in quotes ? { [HELD]: 65000 } : {});
    release();
    await settled();
  });

  it('still says «Зріз збережено» when nothing was dropped', async () => {
    await open({ [HELD]: '65000' });

    fireEvent.click(save());
    await settled();

    expect(told(toast.success)).toEqual([uk.dailyQuotes.snapshotSavedToast]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(api.rows.prices.filter((p) => p.asOf === DAY).map((p) => p.assetId)).toEqual([HELD]);
  });
});
