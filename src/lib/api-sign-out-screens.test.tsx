// @vitest-environment jsdom
// A session that ends reaches the screens that are mounted, not only the cache (*Auth model*): the
// app's own client, session and fake of the API, with the screens that read through them. A figure
// held on screen goes with the account's, and a read refused because the session is over does not leave
// its placeholder up for ever.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';

import { fakeApi } from '../__fixtures__/fake-api';

// The screens end on the legal line, which reads the breakpoint: the desktop shell, panel open.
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

// Set before the stores and the session load: they read `localStorage` and `location` as they do.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
const SEED = buildSeedBackup('2026-07-28T12:00:00');
const rowsOf = () => ({
  assets: SEED.assets as Asset[],
  transactions: SEED.transactions as Transaction[],
  prices: SEED.prices,
});
const api = fakeApi(rowsOf(), { today: '2026-07-28' });
// The browser's session, which another tab replaces: the API takes no call that names another account
// than its own, and none at all once it is over.
const A = { sub: 'account-a', email: 'a@example.com', authAge: 0 };
const B = { sub: 'account-b', email: 'b@example.com', authAge: 0 };
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
  const names = new Headers(init?.headers).get('account-id');
  if (!pathname.includes('/auth/') && (!api.signedIn || names !== api.account.sub)) {
    return new Response(JSON.stringify({ error: 'not_authorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
  return api.fetch(input, init);
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const { queryClient, repo } = await import('./api');
const { session } = await import('../auth/app');
const { Loadable, ViewClock } = await import('../components/loading/Loadable');
const { LoadingStatus } = await import('../components/loading/LoadingStatus');
const { PLACEHOLDER_AFTER_MS, PLACEHOLDER_HOLD_MS } = await import('../hooks/loading');
const { useView, viewKey } = await import('../hooks/queries');
const { selectCapital } = await import('../hooks/slices');
const { useDraft } = await import('../state/draft');

beforeEach(async () => {
  kept.clear();
  useDraft.setState(useDraft.getInitialState(), true);
  api.rows = structuredClone(rowsOf());
  api.version = 0;
  api.signedIn = true;
  api.seen.length = 0;
  api.account = A;
  queryClient.clear();
  repo.forget();
  await session.respond({});
});
afterEach(cleanup);

/** The shell's capital figure beside a screen behind the view, as the app mounts them. */
function Capital() {
  return <span data-testid="capital">{useView(selectCapital).total}</span>;
}
function Screens() {
  return (
    <QueryClientProvider client={queryClient}>
      <LoadingStatus />
      <Capital />
      <ViewClock>
        <Loadable placeholder={<div data-placeholder="" aria-busy="true" />}>
          <div data-testid="content" />
        </Loadable>
      </ViewClock>
    </QueryClientProvider>
  );
}

const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const status = () => screen.getByRole('status');

describe('a session that ends under a screen', () => {
  it('leaves no placeholder up when the read finds the session over', async () => {
    api.signedIn = false;
    const { container } = render(<Screens />);

    await waitFor(() => expect(session.status()).toBe('signedOut'));
    await wait(PLACEHOLDER_AFTER_MS + PLACEHOLDER_HOLD_MS + 100);

    expect(container.querySelector('[data-placeholder]')).toBeNull();
    expect(container.querySelector('[aria-busy]')).toBeNull();
    expect(screen.queryByTestId('content')).toBeNull();
    expect(status().textContent).toBe('');
    expect(api.seen.filter((r) => r.path === '/view')).toHaveLength(0);
  });

  it('takes the figures off the screens that show them when the relay has answered a sign-out', async () => {
    render(<Screens />);
    await screen.findByTestId('content');
    const held = Number(screen.getByTestId('capital').textContent);
    expect(held).toBeGreaterThan(0);

    expect(await session.signOut()).not.toBe(false);

    await waitFor(() => expect(screen.queryByTestId('content')).toBeNull());
    expect(Number(screen.getByTestId('capital').textContent)).toBe(0);
    expect(status().textContent).toBe('');
    // The screens asked for nothing more: a caller nobody has signed in sends no data request.
    expect(api.seen.filter((r) => r.path === '/view')).toHaveLength(1);
  });

  it('shows the next account’s figures when another tab’s sign-in replaced the cookie', async () => {
    render(<Screens />);
    await screen.findByTestId('content');
    const held = Number(screen.getByTestId('capital').textContent);

    // Another tab signs in as someone else, whose dataset is another: this tab's next read names the
    // account it shows, is refused, and one check says whose the browser is now.
    api.account = B;
    api.rows = { ...rowsOf(), transactions: rowsOf().transactions.slice(0, 1) };
    api.version = 7;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: viewKey });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('content')).not.toBeNull();
      const shown = Number(screen.getByTestId('capital').textContent);
      expect(shown).toBeGreaterThan(0);
      expect(shown).not.toBe(held);
    });
    expect(session.accountChanges()).toBe(1);
  });

  // THE WRITE NAMES THE ACCOUNT ITS TAB SHOWS, so the other's dataset takes nothing from it.
  it('writes nothing to the account another tab signed in as, and holds nothing of the first', async () => {
    render(<Screens />);
    await screen.findByTestId('content');
    useDraft.getState().setDate('2026-07-27');
    useDraft.getState().setQuote(SEED.assets[0].id, '68702,1');

    api.account = B;
    api.rows = { assets: [], transactions: [], prices: [] };
    api.version = 7;
    await act(async () => {
      await expect(repo.clearAll()).rejects.toMatchObject({ signedOut: true });
    });

    expect(api.version).toBe(7);
    expect(api.seen.filter((r) => r.method === 'POST')).toEqual([]);
    expect(session.account()).toBe(B.sub);
    expect(session.address()).toBe(B.email);
    expect(useDraft.getState()).toMatchObject({ date: '', quotes: {} });
    await waitFor(() => expect(Number(screen.getByTestId('capital').textContent)).toBe(0));
  });
});
