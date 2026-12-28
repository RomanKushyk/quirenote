// @vitest-environment jsdom
// A SHELL ROUTE SIGNED OUT SENDS THE VISITOR TO `/sign-in`, the entry replaced and the place carried,
// and a sign-in from there lands back on it (*Two shells, one breakpoint*). The real routes, session
// and relay against the fake API; the bot check and the sign-in calls are stubbed, as in
// `SignIn.test.tsx`, and the calls sign in through the real session.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RouteObject } from 'react-router';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';

import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, ME_EMAIL, ME_USER_ID, type FakeApi } from '../__fixtures__/fake-api';
import type { SignInDeps, SignInOutcome } from '../auth/sign-in';
import { uk } from '../i18n/messages';
import type { BotCheckProps } from '../screens/sign-in/BotCheck';

const hold = vi.hoisted(() => ({
  props: undefined as BotCheckProps | undefined,
  password: { offerPasskey: false },
}));
vi.mock('../screens/sign-in/BotCheck', () => ({
  BotCheck: (props: BotCheckProps) => {
    hold.props = props;
    return <div data-testid="bot-check" />;
  },
}));
vi.mock('../auth/sign-in', () => ({
  signInWithAddress: async (email: string): Promise<SignInOutcome> => ({ kind: 'password', email }),
  signInWithPassword: async (
    _email: string,
    _password: string,
    _token: string,
    deps: SignInDeps,
  ): Promise<SignInOutcome> => {
    await deps.session.respond({});
    return { kind: 'signedIn', offerPasskey: hold.password.offerPasskey };
  },
  setNewPassword: vi.fn(),
}));
vi.mock('../screens/sign-in/useSelfXssWarning', () => ({ useSelfXssWarning: () => {} }));

let api: FakeApi;
/** The relay unreachable: every check is lost on the network. */
let unreachable = false;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (unreachable && url.includes('/auth/')) return Promise.reject(new TypeError('offline'));
  return api.fetch(input, init);
});
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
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
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ENDED = 'Сеанс завершився. Увійдіть знову.';
const DISCARDED = 'Сеанс завершився, незбережені зміни відхилено. Увійдіть знову.';

/** A page load: every module afresh, so the session is unknown until the relay answers. */
async function load(host = 'http://localhost:3300/') {
  vi.resetModules();
  vi.stubGlobal('location', new URL(host));
  const { routes } = await import('../routes');
  const { session } = await import('../auth/app');
  const { Layout } = await import('./Layout');
  return { routes, session, Layout };
}

/** Every route `<Layout />` holds, as a path to open: the index as `/`, `*` as an unknown path. */
function shellPaths(routes: RouteObject[], Layout: unknown): string[] {
  const holding = (list: RouteObject[]): RouteObject | undefined => {
    for (const route of list) {
      if ((route.element as { type?: unknown } | undefined)?.type === Layout) return route;
      const found = route.children && holding(route.children);
      if (found) return found;
    }
    return undefined;
  };
  const leaves = (list: RouteObject[]): string[] =>
    list.flatMap((route) =>
      route.children
        ? leaves(route.children)
        : [route.index ? '/' : route.path === '*' ? '/no-such-page' : `/${route.path}`],
    );
  const layout = holding(routes);
  if (!layout?.children) throw new Error('no route holds the shell');
  return leaves(layout.children);
}

let observer: MutationObserver | undefined;
/** Whether the shell's sidebar was ever in the document, from before the first render. */
let sidebarSeen = false;

/** Opens `path` after `/privacy`, a page outside the shell, so Back has somewhere to go. */
function open(routes: RouteObject[], path: string, client = new QueryClient()) {
  sidebarSeen = false;
  observer = new MutationObserver(() => {
    if (document.getElementById('app-sidebar')) sidebarSeen = true;
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const router = createMemoryRouter(routes, {
    initialEntries: ['/privacy', path],
    initialIndex: 1,
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const here = (router: ReturnType<typeof createMemoryRouter>) => {
  const { pathname, search, hash } = router.state.location;
  return `${pathname}${search}${hash}`;
};
// The note writes its line once its live region has settled, a tenth of a second in.
const settled = () => act(() => new Promise((settle) => setTimeout(settle, 200)));

beforeEach(() => {
  api = fakeApi({}, { today: '2026-07-28' });
  unreachable = false;
  hold.props = undefined;
  hold.password.offerPasskey = false;
  kept.clear();
  sessionStorage.clear();
});
afterEach(() => {
  observer?.disconnect();
  cleanup();
});

describe('a shell route opened signed out', { timeout: 60_000 }, () => {
  it('covers every route the shell holds', async () => {
    const { routes, Layout } = await load();
    expect(shellPaths(routes, Layout)).toEqual(
      expect.arrayContaining(['/', '/yield', '/settings', '/profile', '/no-such-page']),
    );
  });

  it('ends on /sign-in from each, the entry replaced and no shell painted on the way', async () => {
    const loaded = await load();
    let { routes } = loaded;
    const paths = [...shellPaths(routes, loaded.Layout), '/yield?period=1y#chart'];
    for (const path of paths) {
      ({ routes } = await load());
      api.signedIn = false;
      const router = open(routes, path);
      await waitFor(() => expect(router.state.location.pathname, path).toBe('/sign-in'));
      expect(router.state.historyAction, path).toBe('REPLACE');
      expect(sidebarSeen, `${path} painted the shell`).toBe(false);
      // Back leaves for the page before, not the shell route.
      await act(async () => void (await router.navigate(-1)));
      expect(router.state.location.pathname, path).toBe('/privacy');
      observer?.disconnect();
      cleanup();
    }
  });

  it('says nothing on /sign-in for a load that never had a session', async () => {
    const { routes } = await load();
    api.signedIn = false;
    const router = open(routes, '/yield');
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(screen.queryByText(uk.auth.signedOut)).toBeNull();
  });

  it('paints nothing of the shell before the relay answers, then the shell signed in', async () => {
    const { routes } = await load();
    let answer: () => void = () => {};
    const held = new Promise<void>((land) => (answer = land));
    const reach = api.fetch;
    api.fetch = async (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes('/auth/session'))
        await held;
      return reach(input, init);
    };
    open(routes, '/settings');
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(document.getElementById('app-sidebar')).toBeNull();
    await act(async () => answer());
    await waitFor(() => expect(document.getElementById('app-sidebar')).not.toBeNull());
  });
});

// ONE CHECK SAYS WHO IS SIGNED IN, and nothing asks again while the API takes the session.
describe('a load', { timeout: 60_000 }, () => {
  it('with a live session opens signed in after one check, the routes after it asking none', async () => {
    const { routes, session } = await load();
    const router = open(routes, '/yield');
    await waitFor(() => expect(document.getElementById('app-sidebar')).not.toBeNull());
    await waitFor(() => expect(api.seen.some((r) => r.path === '/view')).toBe(true));
    await act(async () => void (await router.navigate('/overview')));
    await settled();
    expect(session.status()).toBe('signedIn');
    expect(api.sessionChecks).toBe(1);
  });

  it('with none opens /sign-in after one check, and sends no data request', async () => {
    const { routes } = await load();
    api.signedIn = false;
    const router = open(routes, '/yield');
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
    expect(api.sessionChecks).toBe(1);
    expect(api.seen).toEqual([]);
  });

  // The reads' own retries come first, each asking again.
  it('whose check cannot be answered shows the failed screen, the shell kept', async () => {
    const { routes } = await load();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    unreachable = true;
    const router = open(routes, '/balances');
    await waitFor(() =>
      expect(document.querySelector('main')?.textContent).toContain(uk.boundary.failed.title),
    );
    random.mockRestore();
    expect(document.getElementById('app-sidebar')).not.toBeNull();
    expect(router.state.location.pathname).toBe('/balances');
    expect(api.seen).toEqual([]);
  });
});

describe('a session that ends while the tab is open', { timeout: 60_000 }, () => {
  it('moves the tab to /sign-in on its next call, the portfolio gone from its memory', async () => {
    const { routes, session } = await load();
    const { queryClient } = await import('../lib/api');
    const { viewKey } = await import('../hooks/queries');
    const router = open(routes, '/balances', queryClient);
    await waitFor(() => expect(queryClient.getQueryData(viewKey)).toBeDefined());
    await settled();
    // Ended on the server, by another device's sign-out everywhere: the API refuses the session,
    // and so does the relay.
    api.signedIn = false;
    const reach = api.fetch;
    api.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.includes('/auth/')
        ? reach(input, init)
        : new Response(JSON.stringify({ error: 'not_authorized' }), { status: 401 });
    };
    await act(async () => void (await queryClient.invalidateQueries({ queryKey: viewKey })));
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    expect(session.ended()).toBe(true);
    const held = queryClient.getQueryCache().getAll();
    expect(held.filter((q) => q.state.data !== undefined)).toEqual([]);
    await settled();
    expect(screen.queryByText(ENDED)).not.toBeNull();
  });

  it('moves the tab to /sign-in, saying the session ended, the place carried', async () => {
    const { routes, session } = await load();
    const router = open(routes, '/yield?period=1y#chart');
    await waitFor(() => expect(document.getElementById('app-sidebar')).not.toBeNull());
    // Nobody is signed in any more: the cookie gone, as a sign-out in another tab leaves it.
    api.signedIn = false;
    await act(async () => void (await session.check()));
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    expect(router.state.historyAction).toBe('REPLACE');
    await settled();
    expect(screen.queryByText(ENDED)).not.toBeNull();
  });
});

// UNSAVED WORK GOES WITH THE ACCOUNT, AND THE LINE SAYS SO: the reset unmounts the screen and its
// guard, so this runs under the app's own client, which the account forget reaches.
describe('a session that ends under unsaved work', { timeout: 60_000 }, () => {
  const SEED = buildSeedBackup('2026-07-28T12:00:00');
  const asset = SEED.assets[0];

  async function endUnder(path: string, edit: () => void | Promise<void>) {
    const { routes, session } = await load();
    const { queryClient } = await import('../lib/api');
    api.rows = structuredClone({
      assets: SEED.assets as Asset[],
      transactions: SEED.transactions as Transaction[],
      prices: SEED.prices,
    });
    const router = open(routes, path, queryClient);
    fireEvent.click(await screen.findByRole('button', { name: uk.edit.edit }));
    await edit();
    // Nobody is signed in any more: the cookie gone, as a sign-out in another tab leaves it.
    api.signedIn = false;
    await act(async () => void (await session.check()));
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
    return router;
  }

  it('says on /sign-in that the changes were discarded when a target was changed', async () => {
    const router = await endUnder('/allocation', () => {
      const field = screen.getByRole('textbox', { name: uk.targets.fieldAria(asset.name) });
      fireEvent.change(field, { target: { value: '12' } });
    });
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(router.state.location.state).toMatchObject({ from: '/allocation' });
  });

  it('says the changes were discarded when a target cannot be read', async () => {
    await endUnder('/allocation', () => {
      const field = screen.getByRole('textbox', { name: uk.targets.fieldAria(asset.name) });
      fireEvent.change(field, { target: { value: 'abc' } });
    });
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
  });

  // A save in flight may already have landed: its work is not said to be discarded.
  it('keeps the ended line while a save of the changed target is in flight', async () => {
    let land: () => void = () => {};
    const held = new Promise<void>((resolve) => (land = resolve));
    let posted = false;
    await endUnder('/allocation', async () => {
      const field = screen.getByRole('textbox', { name: uk.targets.fieldAria(asset.name) });
      fireEvent.change(field, { target: { value: '12' } });
      const reach = api.fetch;
      api.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (method.toUpperCase() === 'POST' && url.endsWith('/mutations')) {
          posted = true;
          await held;
        }
        return reach(input, init);
      };
      fireEvent.click(screen.getByRole('button', { name: uk.edit.save }));
      // The save is out and the screen shows it: Cancel is locked while it is in flight.
      await waitFor(() => expect(posted).toBe(true));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: uk.edit.cancel })).toHaveProperty(
          'disabled',
          true,
        ),
      );
    });
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
    land();
  });

  it('keeps the ended line when a changed target was changed back', async () => {
    await endUnder('/allocation', () => {
      const field = screen.getByRole('textbox', { name: uk.targets.fieldAria(asset.name) });
      const was = (field as HTMLInputElement).value;
      fireEvent.change(field, { target: { value: '12' } });
      fireEvent.change(field, { target: { value: was } });
    });
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });

  it.each([
    ['/allocation', 'with nothing changed'],
    ['/portfolio', 'where every change commits through its own dialog'],
  ])('keeps the ended line on %s in edit mode %s', async (path) => {
    await endUnder(path, () => {});
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });
});

// THE QUOTE DRAFT OUTLIVES `/`, SO ITS LOSS IS SAID ON ANY ROUTE: unsaved is a draft that differs
// from what the day records. The fake's day is the seed's last recorded one, so `/` opens prefilled.
describe('a session that ends with unsaved quotes', { timeout: 60_000 }, () => {
  const SEED = buildSeedBackup('2026-07-28T12:00:00');
  const asset = SEED.assets[0];
  const field = () =>
    screen.getByRole<HTMLInputElement>('textbox', { name: `${asset.name} quote` });

  async function openQuotes() {
    api = fakeApi({}, { today: '2026-07-25' });
    const { routes, session } = await load();
    const { queryClient } = await import('../lib/api');
    const { useDraft } = await import('../state/draft');
    api.rows = structuredClone({
      assets: SEED.assets as Asset[],
      transactions: SEED.transactions as Transaction[],
      prices: SEED.prices,
    });
    const router = open(routes, '/', queryClient);
    // Prefilled from the recorded day.
    await waitFor(() => expect(field().value).not.toBe(''));
    return { router, session, useDraft };
  }

  async function end(
    router: ReturnType<typeof createMemoryRouter>,
    session: { check(): Promise<unknown> },
  ) {
    // Nobody is signed in any more: the cookie gone, as a sign-out in another tab leaves it.
    api.signedIn = false;
    await act(async () => void (await session.check()));
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
  }

  it('says on /sign-in that the changes were discarded when a quote was typed', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    await end(router, session);
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  // The fetch writes the draft and nothing else, through the machine's path.
  it('says so for a fetched quote that was not saved', async () => {
    const { router, session, useDraft } = await openQuotes();
    act(() =>
      useDraft
        .getState()
        .fillQuote(asset.id, '1', { source: 'fetch', at: '2026-07-25T09:00:00.000Z' }),
    );
    await waitFor(() => expect(field().value).toBe('1'));
    await end(router, session);
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
  });

  it('says so when the tab has left / with the draft kept', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    await act(async () => void (await router.navigate('/overview')));
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: `${asset.name} quote` })).toBeNull(),
    );
    await end(router, session);
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
  });

  it('keeps the ended line for quotes as prefilled', async () => {
    const { router, session } = await openQuotes();
    await end(router, session);
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });

  it('keeps the ended line for a quote typed back to the recorded one', async () => {
    const { router, session } = await openQuotes();
    const was = field().value;
    fireEvent.change(field(), { target: { value: '1' } });
    fireEvent.change(field(), { target: { value: was } });
    await end(router, session);
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });

  it('keeps the ended line for quotes just saved', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    let posted = false;
    const reach = api.fetch;
    api.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method.toUpperCase() === 'POST' && url.endsWith('/mutations')) posted = true;
      return reach(input, init);
    };
    const save = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: uk.dailyQuotes.saveSnapshot });
    fireEvent.click(save());
    await waitFor(() => expect(posted).toBe(true));
    // Settled once the view the save changed has been read again.
    await waitFor(() => expect(save().disabled).toBe(false));
    await end(router, session);
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });

  // Off `/` nothing compares the draft again, so the failure restores the verdict of the press.
  /** Presses Save with its POST held until `release`, which answers it as `answer` says. */
  async function heldSave(answer: 'fail' | 'land') {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const state = { posted: false, answered: false };
    const reach = api.fetch;
    api.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method.toUpperCase() === 'POST' && url.endsWith('/mutations')) {
        state.posted = true;
        await held;
        state.answered = true;
        if (answer === 'fail')
          return new Response(JSON.stringify({ error: 'internal' }), { status: 500 });
      }
      return reach(input, init);
    };
    fireEvent.click(screen.getByRole('button', { name: uk.dailyQuotes.saveSnapshot }));
    await waitFor(() => expect(state.posted).toBe(true));
    return {
      async release() {
        await act(async () => release());
        await waitFor(() => expect(state.answered).toBe(true));
        await settled();
      },
    };
  }

  async function leaveQuotes(router: ReturnType<typeof createMemoryRouter>) {
    await act(async () => void (await router.navigate('/overview')));
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: `${asset.name} quote` })).toBeNull(),
    );
  }

  it('says so when a save pressed before leaving / fails once the tab is away', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    const save = await heldSave('fail');
    // Typed while the save is out: the save does not carry it.
    fireEvent.change(screen.getByRole('textbox', { name: `${SEED.assets[1].name} quote` }), {
      target: { value: '2' },
    });
    await leaveQuotes(router);
    await save.release();
    await end(router, session);
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
  });

  it('keeps the ended line when a save pressed before leaving / lands once the tab is away', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    const save = await heldSave('land');
    await leaveQuotes(router);
    await save.release();
    await end(router, session);
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });

  // A new `/` is a new observer, idle: what knows the save is out is the mutation cache.
  it('keeps the ended line while a save is in flight and / was opened again', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    await heldSave('land');
    await leaveQuotes(router);
    await act(async () => void (await router.navigate('/')));
    await waitFor(() => expect(field().value).not.toBe(''));
    await settled();
    await end(router, session);
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });

  // A fetch answers whenever it answers: its fill lands in the draft with `/` gone.
  it('says so for a fetched quote that landed once the tab was away', async () => {
    const { router, session, useDraft } = await openQuotes();
    await leaveQuotes(router);
    act(() =>
      useDraft
        .getState()
        .fillQuote(asset.id, '1', { source: 'fetch', at: '2026-07-25T09:00:00.000Z' }),
    );
    await end(router, session);
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
  });

  // Until another day's read lands, the baseline kept for it stands: an empty day is no baseline.
  it('keeps the ended line for another day’s prefilled draft while that day is read', async () => {
    // `/` on the 25th, prefilled and left as it was: the draft is kept in the browser's storage.
    await openQuotes();
    observer?.disconnect();
    cleanup();
    // The next load is a later day, so the kept draft's day is read, and that read is held.
    api = fakeApi({}, { today: '2026-07-28' });
    api.rows = structuredClone({
      assets: SEED.assets as Asset[],
      transactions: SEED.transactions as Transaction[],
      prices: SEED.prices,
    });
    const asked = { day: false };
    const reach = api.fetch;
    api.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/view/day')) {
        asked.day = true;
        return new Promise<Response>(() => {});
      }
      return reach(input, init);
    };
    const { routes, session } = await load();
    const { queryClient } = await import('../lib/api');
    const router = open(routes, '/', queryClient);
    await waitFor(() => expect(asked.day).toBe(true));
    await settled();
    await end(router, session);
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });

  // A save in flight may already have landed: its quotes are not said to be discarded.
  it('keeps the ended line while a save of the typed quote is in flight', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    let land: () => void = () => {};
    const held = new Promise<void>((resolve) => (land = resolve));
    let posted = false;
    const reach = api.fetch;
    api.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method.toUpperCase() === 'POST' && url.endsWith('/mutations')) {
        posted = true;
        await held;
      }
      return reach(input, init);
    };
    fireEvent.click(screen.getByRole('button', { name: uk.dailyQuotes.saveSnapshot }));
    await waitFor(() => expect(posted).toBe(true));
    await end(router, session);
    expect(screen.queryByText(ENDED)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
    land();
  });

  it('says so for a quote typed after a save in flight was sent', async () => {
    const { router, session } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    await heldSave('land');
    fireEvent.change(screen.getByRole('textbox', { name: `${SEED.assets[1].name} quote` }), {
      target: { value: '2' },
    });
    await end(router, session);
    expect(screen.queryByText(DISCARDED)).not.toBeNull();
  });

  it('keeps the sign-out its own line', async () => {
    const { router } = await openQuotes();
    fireEvent.change(field(), { target: { value: '1' } });
    await screen.findByRole('button', { name: uk.auth.signOut });
    await settled();
    await act(async () => void screen.getByRole('button', { name: uk.auth.signOut }).click());
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
    expect(screen.queryByText(uk.auth.signedOut)).not.toBeNull();
    expect(screen.queryByText(DISCARDED)).toBeNull();
  });
});

// A SESSION THE API FOUND OVER WHILE THE RELAY SAYS IT IS LIVE: another tab's re-authentication replaced
// it as the call went out. One check and one resend, never an empty `main`.
describe('a 401 from the API while the relay honours the session', { timeout: 60_000 }, () => {
  /** The API refuses every data call until the check after the load's own. From then it serves
   *  them, or the relay says nobody is signed in once `relayEnds`; `GET /me` is refused for good
   *  under `meRefusesAll`. */
  function refuseUntilChecked({ relayEnds = false, meRefusesAll = false } = {}) {
    const reach = api.fetch;
    let checks = 0;
    api.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
      if (url.pathname.startsWith('/relay/auth/')) {
        if (url.pathname === '/relay/auth/session') checks += 1;
        if (relayEnds && checks > 1) api.signedIn = false;
        return reach(input, init);
      }
      if (checks < 2 || (meRefusesAll && url.pathname === '/relay/me')) {
        return new Response(JSON.stringify({ error: 'not_authorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return reach(input, init);
    };
  }
  const main = () => document.querySelector('main');

  it('shows the screen once the check has settled it and the call is sent again', async () => {
    const { routes } = await load();
    refuseUntilChecked();
    // A screen behind the view, which a read taken as signed out leaves empty.
    open(routes, '/balances');
    await waitFor(() => expect(main()?.textContent).toContain(uk.screen.balances.subtitle));
    expect(document.getElementById('app-sidebar')).not.toBeNull();
  });

  it('moves the tab to /sign-in, saying the session ended, when the relay says it is over', async () => {
    const { routes, session } = await load();
    refuseUntilChecked({ relayEnds: true });
    const router = open(routes, '/yield?period=1y#chart');
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(session.ended()).toBe(true);
    // The line waits for its region to settle, which counts from the screen's mount, not the move.
    expect(await screen.findByText(ENDED)).not.toBeNull();
    expect(router.state.location.state).toMatchObject({ from: '/yield?period=1y#chart' });
  });

  it('shows the failed screen with the shell kept when the call is refused again', async () => {
    const { routes } = await load();
    refuseUntilChecked({ meRefusesAll: true });
    const router = open(routes, '/balances');
    await waitFor(() => expect(main()?.textContent).toContain(uk.boundary.failed.title));
    expect(document.getElementById('app-sidebar')).not.toBeNull();
    expect(router.state.location.pathname).toBe('/balances');
  });
});

describe('a sign-in from that /sign-in', { timeout: 60_000 }, () => {
  const continueTo = new RegExp(uk.auth.signIn.continue);
  const submit = new RegExp(`^${uk.auth.password.submit}$`);

  async function signIn(router: ReturnType<typeof createMemoryRouter>) {
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    api.signedIn = false;
    fireEvent.change(await screen.findByLabelText(uk.auth.email), {
      target: { value: ME_EMAIL },
    });
    await act(async () => hold.props?.onToken('address-token'));
    await act(async () => void screen.getByRole('button', { name: continueTo }).click());
    fireEvent.change(await screen.findByLabelText(uk.auth.password.label), {
      target: { value: 'secret' },
    });
    await act(async () => hold.props?.onToken('password-token'));
    await act(async () => void screen.getByRole('button', { name: submit }).click());
  }

  it('lands on the carried path, search and hash by the password step, the entry replaced', async () => {
    const { routes } = await load();
    api.signedIn = false;
    const router = open(routes, '/yield?period=1y#chart');
    await signIn(router);
    await waitFor(() => expect(here(router)).toBe('/yield?period=1y#chart'));
    expect(router.state.historyAction).toBe('REPLACE');
    await act(async () => void (await router.navigate(-1)));
    expect(router.state.location.pathname).toBe('/privacy');
  });

  it('lands there past the passkey offer too', async () => {
    const { routes } = await load();
    api.signedIn = false;
    hold.password.offerPasskey = true;
    const router = open(routes, '/profile');
    await signIn(router);
    const later = await screen.findByRole('button', { name: uk.auth.addPasskey.later });
    await act(async () => void later.click());
    await waitFor(() => expect(here(router)).toBe('/profile'));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  // The answer is the browser's: «Не зараз» writes the account's id to the browser's storage and
  // nothing to the account, which the shell's own reads and the settings copy leave unwritten too.
  // The sign-in rule is stubbed above, so what the record then does to the next sign-in is pinned
  // in `sign-in.test.ts`, not here.
  it('records the answered offer in the browser, and writes the account nothing', async () => {
    const { routes } = await load();
    api.signedIn = false;
    hold.password.offerPasskey = true;
    const router = open(routes, '/profile');
    await signIn(router);
    await act(
      async () =>
        void (await screen.findByRole('button', { name: uk.auth.addPasskey.later })).click(),
    );
    await waitFor(() => expect(here(router)).toBe('/profile'));
    await waitFor(() => expect(document.getElementById('app-sidebar')).not.toBeNull());
    await settled();

    expect(JSON.parse(kept.get('quirenote-passkey-offered') ?? 'null')).toEqual([ME_USER_ID]);
    expect(api.seen.filter((r) => r.method === 'PATCH')).toEqual([]);
    expect(api.settings).toBeNull();
  });

  // A sign-out forgets the portfolio and the draft, never the browser's record of an answered offer.
  it('keeps that record through a sign-out', async () => {
    const { routes } = await load();
    api.signedIn = false;
    hold.password.offerPasskey = true;
    const router = open(routes, '/yield');
    await signIn(router);
    await act(
      async () =>
        void (await screen.findByRole('button', { name: uk.auth.addPasskey.later })).click(),
    );
    await waitFor(() => expect(here(router)).toBe('/yield'));
    await screen.findByRole('button', { name: uk.auth.signOut });
    await settled();
    await act(async () => void screen.getByRole('button', { name: uk.auth.signOut }).click());
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();

    expect(JSON.parse(kept.get('quirenote-passkey-offered') ?? 'null')).toEqual([ME_USER_ID]);
  });
});

describe('no redirect', { timeout: 60_000 }, () => {
  // The shell asks once per load and once per route. A read asks as well, and again on each of its
  // retries, so the reads are held here and what is counted at `restore` is the shell's alone.
  it('while the relay is unreachable: the shell stays, asked once until the next route', async () => {
    const { routes, session } = await load();
    const { repo } = await import('../lib/api');
    for (const read of ['readView', 'readMe'] as const) {
      vi.spyOn(repo, read).mockReturnValue(new Promise<never>(() => {}));
    }
    const asks = vi.spyOn(session, 'restore');
    unreachable = true;
    const router = open(routes, '/yield');
    await waitFor(() => expect(document.getElementById('app-sidebar')).not.toBeNull());
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(router.state.location.pathname).toBe('/yield');
    expect(asks, 'the load asked more than once').toHaveBeenCalledTimes(1);
    await act(async () => void (await router.navigate('/overview')));
    expect(asks, 'the next route did not ask once').toHaveBeenCalledTimes(2);
  });

  it('on a host with no auth environment, which has nothing to sign in to', async () => {
    const { routes } = await load('https://preview.example.com/');
    const router = open(routes, '/yield');
    await waitFor(() => expect(document.getElementById('app-sidebar')).not.toBeNull());
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(router.state.location.pathname).toBe('/yield');
  });
});

describe('a sign-out', { timeout: 60_000 }, () => {
  // The rows fade in after the relay answers and render again as the reads land: the press finds
  // the button on screen then.
  async function signOut() {
    await screen.findByRole('button', { name: uk.auth.signOut });
    await settled();
    await act(async () => void screen.getByRole('button', { name: uk.auth.signOut }).click());
  }

  it('lands with its own line, not the session-ended one', async () => {
    const { routes } = await load();
    const router = open(routes, '/yield');
    await signOut();
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
    expect(screen.queryByText(uk.auth.signedOut)).not.toBeNull();
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  // A ROUTE CHANGE WHILE THE RELAY ANSWERS moves no landing: the sign-out still lands it, once.
  it('lands with its own line when the route changes while it runs', async () => {
    const { routes } = await load();
    const router = open(routes, '/yield');
    let release: () => void = () => {};
    const held = new Promise<void>((land) => (release = land));
    const reach = api.fetch;
    api.fetch = async (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes('/auth/sign-out'))
        await held;
      return reach(input, init);
    };
    await signOut();
    await act(async () => void (await router.navigate('/balances')));
    expect(router.state.location.pathname).toBe('/balances');
    const moves: string[] = [];
    router.subscribe(({ historyAction, location }) =>
      moves.push(`${historyAction} ${location.pathname} ${JSON.stringify(location.state)}`),
    );
    await act(async () => release());
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
    expect(screen.queryByText(uk.auth.signedOut)).not.toBeNull();
    // The sign-out's landing alone: no redirect of the gate's, which would carry the route.
    expect(moves.filter((move) => move.includes('"from"'))).toEqual([]);
  });

  it('opened again by Back lands on /sign-in, saying nothing', async () => {
    const { routes } = await load();
    const router = open(routes, '/yield');
    await signOut();
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await act(async () => void (await router.navigate(-1)));
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    await settled();
    expect(screen.queryByText(ENDED)).toBeNull();
  });
});
