// @vitest-environment jsdom
// Wave 50's one way to support the project (donate.md), through the real router and shells: a link
// to the owner's jar in the user's shell, right after Settings in the open panel, the collapsed rail
// and, below md, the «Ще» sheet (§ Wave 53). Never at a screen's end, for the super-admin or on a
// signed-out page, and it raises nothing: no dialog, toast or banner.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { en, uk } from '../i18n/messages';
import { JAR_URL } from './jar';
import { NAV_TRIGGER_ID } from './nav-ids';

// Every address the app asked `fetch` for, so a request for the jar is seen wherever it goes.
let api: FakeApi;
const fetched: string[] = [];
// Holds `GET /me` back, so the role stays unknown, or fails it.
let meHeld = false;
let meFails = false;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  fetched.push(url);
  if (meFails && url.endsWith('/me')) return Promise.resolve(new Response('{}', { status: 500 }));
  return meHeld && url.endsWith('/me') ? new Promise(() => {}) : api.fetch(input, init);
});
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
// jsdom lays nothing out; the page scrolls itself to its top on arrival.
vi.stubGlobal('scrollTo', () => {});
const breakpoint = { desktop: true };
vi.stubGlobal('matchMedia', (query: string) => ({
  get matches() {
    return query.includes('min-width') && breakpoint.desktop;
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

const { routes } = await import('../routes');
const { SessionGate } = await import('./SessionGate');
const { session, showAnswer } = await import('../auth/app');
const { useSettings } = await import('../state/settings');
const { queryClient } = await import('../lib/api');

/** Every path the route table opens, and whether it sits behind the session's gate. */
function paths(list: RouteObject[], base = '', gated = false): { path: string; gated: boolean }[] {
  return list.flatMap((route) => {
    const behind = gated || (route.element as { type?: unknown } | undefined)?.type === SessionGate;
    const here = route.path === '*' ? '/nope' : route.path ? `${base}/${route.path}` : base;
    const own =
      route.index || (route.path && !route.children) ? [{ path: here || '/', gated: behind }] : [];
    return [...own, ...paths(route.children ?? [], here, behind)];
  });
}
const IN_SHELL = paths(routes)
  .filter((p) => p.gated)
  .map((p) => p.path);
const ADMIN = IN_SHELL.filter((p) => p.startsWith('/admin/'));
const USER = IN_SHELL.filter((p) => !p.startsWith('/admin/'));

const LANGUAGES = [
  ['uk', uk],
  ['en', en],
] as const;
const PLACES = [
  ['the open panel', 'panel'],
  ['the collapsed rail', 'rail'],
  ['the «Ще» sheet below md', 'below'],
] as const;
type Place = (typeof PLACES)[number][1];

const SEED = buildSeedBackup('2026-07-28T12:00:00');

beforeEach(async () => {
  api = fakeApi(
    {
      assets: SEED.assets as Asset[],
      transactions: SEED.transactions as Transaction[],
      prices: SEED.prices,
    },
    { today: '2026-07-28' },
  );
  fetched.length = 0;
  meHeld = false;
  meFails = false;
  await session.respond({});
});
afterEach(() => {
  cleanup();
  breakpoint.desktop = true;
  useSettings.setState(useSettings.getInitialState(), true);
  showAnswer(undefined);
  queryClient.clear();
  vi.restoreAllMocks();
});

/** The rail collapsed on the device and on the account, whose answer on load would undo the first. */
function collapse() {
  useSettings.setState({ sidebarCollapsed: true });
  api.settings = JSON.stringify({ sidebarCollapsed: true });
}

/** The shell as `place` draws it: the panel open, the rail collapsed, or below md. */
function arrange(place: Place) {
  breakpoint.desktop = place !== 'below';
  if (place === 'rail') collapse();
}

async function open(path: string, client: QueryClient = new QueryClient()) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(
    () => {
      expect(client.isFetching()).toBe(0);
      expect(document.querySelector('[aria-busy="true"]')).toBeNull();
      expect(document.querySelector('h1, [data-legal-line]')).not.toBeNull();
    },
    { timeout: 3_000 },
  );
  return router;
}

const main = () => document.querySelector('main')!;
const sidebar = () => document.getElementById('app-sidebar');
const lines = (root: ParentNode = document) => [...root.querySelectorAll('[data-legal-line]')];

/** The line at a screen's end, once the screen has drawn it. */
const lineIn = (root: ParentNode) =>
  waitFor(() => {
    const found = lines(root);
    expect(found).toHaveLength(1);
    return found[0]!;
  });

/** The controls to the jar, but for the contents a collapse leaves behind, inert, for its fade. */
const donates = (root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLAnchorElement>(`a[href="${JAR_URL}"]`)].filter(
    (a) => !a.closest('[inert]'),
  );

const HIDING = new Set([
  'hidden',
  'invisible',
  'sr-only',
  'max-md:hidden',
  'md:hidden',
  'opacity-0',
]);
/** Whether nothing around `el` takes it out of sight, of the keyboard or of a screen reader. */
function shown(el: Element) {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (node.hasAttribute('inert') || node.hasAttribute('hidden')) return false;
    if (node.getAttribute('aria-hidden') === 'true') return false;
    if ([...node.classList].some((name) => HIDING.has(name))) return false;
  }
  return true;
}

/** `root`'s tab stops in document order. */
const stops = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')]
    .filter((el) => !el.closest('[inert]') && !el.matches(':disabled'))
    .filter((el) => el.getAttribute('tabindex') !== '-1');

/** The «Ще» sheet, opened from the dock. */
async function openSheet() {
  await act(async () => void fireEvent.click(document.getElementById(NAV_TRIGGER_ID)!));
  return waitFor(() => {
    const found = document.querySelector('[role="dialog"]');
    expect(found).not.toBeNull();
    return found!;
  });
}

/** What holds the shell's foot at `place`: the panel or the rail, or the sheet once it is opened. */
const foot = async (place: Place) => (place === 'below' ? openSheet() : sidebar()!);

/** Settings is the one such link in `root`, and `link` is the stop after it. */
function expectRightAfterSettings(link: Element, root: ParentNode = sidebar()!) {
  const order = stops(root);
  const settings = order.filter((el) => el.getAttribute('href') === '/settings');
  expect(settings, 'the shell has one link to /settings').toHaveLength(1);
  expect(order[order.indexOf(settings[0]!) + 1]).toBe(link);
}

/** Opening a screen raises no dialog, alert or toast, and no other text or name speaks the label:
 *  the control stands alone. */
function expectQuiet() {
  expect([
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [role="alert"], [data-sonner-toast]',
    ),
  ]).toEqual([]);
  const label = uk.nav.donate;
  const elsewhere: string[] = [];
  const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = text.nextNode(); node; node = text.nextNode()) {
    if (node.textContent?.includes(label) && !node.parentElement?.closest(`a[href="${JAR_URL}"]`)) {
      elsewhere.push(node.textContent);
    }
  }
  for (const el of document.querySelectorAll('[aria-label], [title]')) {
    const named = `${el.getAttribute('aria-label')} ${el.getAttribute('title')}`;
    if (named.includes(label) && el.getAttribute('href') !== JAR_URL) elsewhere.push(named);
  }
  expect(elsewhere).toEqual([]);
}

// What the walks below lean on, read from the links and the line the shell draws today, so a walk
// that finds none has found nothing, not a harness that cannot see.
describe('the harness reads the shell it checks', () => {
  it.each(PLACES)('finds Settings once among the stops of %s, and sees it', async (_, place) => {
    arrange(place);
    await open('/settings');
    if (place === 'below') {
      const line = await lineIn(main());
      expect(shown(line)).toBe(true);
      expect(sidebar()).toBeNull();
      expect(lines()).toHaveLength(1);
    } else {
      const settings = stops(sidebar()!).filter((el) => el.getAttribute('href') === '/settings');
      expect(settings).toHaveLength(1);
      expect(shown(settings[0]!)).toBe(true);
    }
  });

  it('opens the rail’s tooltip on keyboard focus, as it does for Settings', async () => {
    collapse();
    await open('/settings');
    const settings = sidebar()!.querySelector<HTMLElement>('a[href="/settings"]')!;
    act(() => settings.focus());
    const tip = await waitFor(() => {
      const found = document.body.querySelector('[role="tooltip"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(tip.textContent).toBe(uk.nav.settings);
  });
});

describe('the open panel', () => {
  it.each(USER)('%s carries it once, right after Settings, and nothing else', async (path) => {
    arrange('panel');
    await open(path);
    const found = donates();
    expect(found).toHaveLength(1);
    expect(sidebar()!.contains(found[0]!)).toBe(true);
    expect(shown(found[0]!)).toBe(true);
    expect(donates(main())).toEqual([]);
    expectRightAfterSettings(found[0]!);
    expectQuiet();
  });
});

describe('the collapsed rail', () => {
  it.each(USER)(
    '%s carries it once, right after Settings, while the screen’s own end carries the line',
    async (path) => {
      arrange('rail');
      await open(path);
      await lineIn(main());
      const found = donates();
      expect(found).toHaveLength(1);
      expect(sidebar()!.contains(found[0]!)).toBe(true);
      expect(shown(found[0]!)).toBe(true);
      // The line stands in `main`, so none there is a fact, not a screen that drew nothing.
      expect(donates(main())).toEqual([]);
      expectRightAfterSettings(found[0]!);
      expectQuiet();
    },
  );

  it('names itself in the tooltip with its label alone', async () => {
    arrange('rail');
    await open('/settings');
    const link = donates()[0];
    expect(link, 'no control to the jar').toBeDefined();
    act(() => link!.focus());
    const tip = await waitFor(() => {
      const found = document.body.querySelector('[role="tooltip"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(tip.textContent).toBe(uk.nav.donate);
  });
});

describe('below md', () => {
  it.each(USER)('%s carries none, and its legal line stands alone', async (path) => {
    arrange('below');
    await open(path);
    const line = await lineIn(main());
    expect(donates()).toEqual([]);
    expect([...line.parentElement!.children]).toEqual([line]);
    expect(sidebar()).toBeNull();
    expectQuiet();
  });

  it.each(['/overview', '/settings'])(
    '%s: «Ще» holds it once, right after Settings, on the panel’s row',
    async (path) => {
      arrange('panel');
      await open(path);
      const row = donates()[0]!.outerHTML;
      cleanup();

      arrange('below');
      await open(path);
      const sheet = await openSheet();
      const found = donates();
      expect(found).toHaveLength(1);
      expect(sheet.contains(found[0]!)).toBe(true);
      expect(shown(found[0]!)).toBe(true);
      expectRightAfterSettings(found[0]!, sheet);
      expect(found[0]!.outerHTML).toBe(row);
    },
  );
});

// Each place's control, as the one link it is: its name, where it goes and how it opens.
describe.each(PLACES)('the control in %s', (_, place) => {
  it('goes to the jar, in a new tab, with the opener and the referrer kept back', async () => {
    arrange(place);
    await open('/settings');
    const [link] = donates(await foot(place));
    expect(link?.tagName).toBe('A');
    expect(link?.getAttribute('href')).toBe(JAR_URL);
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')?.split(/\s+/).sort()).toEqual(['noopener', 'noreferrer']);
  });

  it.each(LANGUAGES)(
    'is named in %s as its label and the note of the new tab',
    async (language, t) => {
      arrange(place);
      useSettings.setState({ language });
      // On the account too, whose answer on load would undo the device's.
      api.settings = JSON.stringify({ language, sidebarCollapsed: place === 'rail' });
      await open('/settings');
      const [link] = donates(await foot(place));
      expect(link, 'no control to the jar').toBeDefined();
      const name = `${t.nav.donate} ${t.privacy.newTab}`;
      // What the name is made of: the link's own label, or else its words with the sr-only note.
      expect(link!.getAttribute('aria-label') ?? link!.textContent).toBe(name);
      // And that a screen reader's tree reads it: jsdom's naming drops the space before the note.
      const squash = (text: string) => text.replace(/\s+/g, '');
      const named = screen.queryAllByRole('link', {
        name: (text) => squash(text) === squash(name),
      });
      expect(named, 'no link is named as the label and the note').toContain(link);
    },
  );

  it('is followed by the browser alone: the app asks for nothing', async () => {
    arrange(place);
    const router = await open('/settings');
    const [link] = donates(await foot(place));
    expect(link).toBeDefined();
    expect(fetched.filter((url) => url.includes('monobank'))).toEqual([]);
    expect(document.querySelectorAll('[src*="monobank"], link[href*="monobank"]')).toHaveLength(0);

    const seen = [...api.seen];
    const asked = [...fetched];
    const opened = vi.spyOn(window, 'open');
    // What the page's own handlers did to the press by the time it reaches the document, which
    // then stops jsdom from following the link.
    let taken: boolean | undefined;
    document.addEventListener(
      'click',
      (event) => {
        taken = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    await act(async () => void fireEvent.click(link!));
    expect(taken, 'the app took the press itself').toBe(false);
    expect(opened).not.toHaveBeenCalled();
    expect(api.seen).toEqual(seen);
    expect(fetched).toEqual(asked);
    expect(router.state.location.pathname).toBe('/settings');
    // The page has not changed, so the sheet it was pressed in stays.
    if (place === 'below') expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
});

// Its place is held out of sight and off the keyboard until the role is known, so neither role sees
// it arrive or leave.
describe('while the role is unknown', () => {
  it.each(PLACES)('%s shows none, and the rest of the shell stands', async (_, place) => {
    meHeld = true;
    arrange(place);
    const router = createMemoryRouter(routes, { initialEntries: ['/overview'] });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(fetched.some((url) => url.endsWith('/me'))).toBe(true));
    await waitFor(() => expect(document.querySelector('main')).not.toBeNull());
    const root = await foot(place);
    expect(root.querySelector('a[href="/settings"]')).not.toBeNull();
    // Held: it is there, unseen.
    expect(donates(root)).toHaveLength(1);
    expect(donates().filter(shown)).toEqual([]);
  });

  // A reader of the role mounted on the screen that reports the failed read would ask again: the
  // shell would come back round a screen that still says it failed. Counted before the sheet opens.
  it.each(PLACES)(
    '%s shows none after a failed read, and the screen asks for it no more',
    async (_, place) => {
      meFails = true;
      arrange(place);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const router = createMemoryRouter(routes, { initialEntries: ['/overview'] });
      render(
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
      await screen.findByText(uk.boundary.failed.lead);
      await act(async () => void (await new Promise((done) => setTimeout(done, 50))));
      expect(fetched.filter((url) => url.endsWith('/me'))).toHaveLength(1);
      await foot(place);
      expect(donates().filter(shown)).toEqual([]);
    },
  );

  it.each(PLACES)('%s shows none once signed out under the shell', async (_, place) => {
    arrange(place);
    // The app's own client: the sign-out forgets the account there.
    await open('/settings', queryClient as QueryClient);
    await foot(place);
    expect(donates().filter(shown)).toHaveLength(1);
    await act(async () => void (await session.signOut()));
    await waitFor(() => expect(donates().filter(shown)).toEqual([]));
    expect(document.querySelector('main h1')).not.toBeNull();
  });
});

describe('the super-admin’s shell', () => {
  describe.each(PLACES)('%s', (_, place) => {
    it.each([...ADMIN, '/settings', '/profile'])('%s carries none', async (path) => {
      api.role = 'super_admin';
      arrange(place);
      await open(path);
      if (place === 'below') {
        await lineIn(main());
        expect((await openSheet()).querySelector('a[href="/settings"]')).not.toBeNull();
      } else {
        await waitFor(() =>
          expect(sidebar()!.querySelector('a[href="/admin/users"]')).not.toBeNull(),
        );
        expect(sidebar()!.querySelector('a[href="/settings"]')).not.toBeNull();
      }
      expect(donates()).toEqual([]);
    });
  });
});

describe('a page with no shell of the user’s', () => {
  describe.each([
    ['at md and up', true],
    ['below md', false],
  ])('%s', (_, desktop) => {
    it.each(['/sign-in', '/apply', '/privacy', '/terms'])(
      '%s, signed out, carries none, and its line stands alone',
      async (path) => {
        breakpoint.desktop = desktop;
        await session.signOut();
        await open(path);
        expect(lines()).toHaveLength(1);
        expect(donates()).toEqual([]);
      },
    );

    it.each([
      ['signed in', true],
      ['signed out', false],
    ])('/about, %s, carries the section’s link and no other', async (_state, signedIn) => {
      breakpoint.desktop = desktop;
      if (!signedIn) await session.signOut();
      await open('/about');
      expect(sidebar()).toBeNull();
      expect(lines()).toHaveLength(1);
      const found = donates();
      expect(found).toHaveLength(1);
      expect(found[0]!.closest('#support')).not.toBeNull();
    });

    it.each(['/privacy', '/terms'])('%s, signed in, carries none', async (path) => {
      breakpoint.desktop = desktop;
      await open(path);
      expect(sidebar()).toBeNull();
      expect(lines()).toHaveLength(1);
      expect(donates()).toEqual([]);
    });
  });
});
