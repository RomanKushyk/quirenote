// @vitest-environment jsdom
// The profile, rendered through the real router, shell, client and relay over a fake of the user API
// and the relay's passkey list, start, completion and delete, and its password change.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { WebAuthnAbortService } from '@simplewebauthn/browser';
import { createMemoryRouter } from 'react-router';
import { toast } from 'sonner';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, ME_EMAIL, ME_USER_ID, type FakeApi } from '../__fixtures__/fake-api';
import { recordExits } from '../__fixtures__/exits';
import { carryReauthentication, reauthenticationFor } from '../auth/google';
import type { SignInDeps } from '../auth/sign-in';
import { uk } from '../i18n/messages';
import type { BotCheckProps } from './sign-in/BotCheck';

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const TODAY = '2026-07-28';
const rowsOfSeed = () => ({
  assets: SEED.assets as Asset[],
  transactions: SEED.transactions as Transaction[],
  prices: SEED.prices,
});

// The API a page is served by, behind the one `fetch` the page was given; `hold` keeps a route's
// answer back until the test lets it go, `fail` answers it 500, and `unreachable` has it throw as a
// network that does not answer does.
let api: FakeApi;
const held = new Map<string, Promise<void>>();
const failing = new Set<string>();
const unreachable = new Set<string>();
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/relay/, '');
  await held.get(path);
  if (unreachable.has(path)) throw new TypeError('Failed to fetch');
  if (failing.has(path)) {
    return new Response('{"error":"internal"}', {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }
  return api.fetch(input, init);
});
function hold(path: string): () => void {
  let release!: () => void;
  held.set(path, new Promise<void>((r) => (release = r)));
  return () => {
    held.delete(path);
    release();
  };
}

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
afterAll(() => vi.unstubAllGlobals());

// Whether Google sign-in is on, as a check would have said: the first check settles it for the
// page's life, so a test sets it here. `leaving` lends jsdom's host a listed site, which Cognito's
// logout returns to, and records where the page left for: Cognito's logout, or Google.
const google = vi.hoisted(() => ({ on: false }));
const leaving = vi.hoisted(() => ({
  site: undefined as string | undefined,
  to: [] as string[],
  google: [] as string[],
  causes: [] as unknown[],
}));
vi.mock('../auth/app', async (original) => {
  const { throughLogout } = await import('../auth/signed-out');
  return {
    ...(await original<typeof import('../auth/app')>()),
    useGoogle: () => google.on,
    leaveThroughLogout: (logout: string | undefined, to: string, cause?: unknown) => {
      const out = throughLogout(logout, leaving.site, leaving.site ?? '', to);
      if (out === undefined) return false;
      leaving.to.push(out.url);
      leaving.causes.push(cause);
      return true;
    },
    leaveFor: (url: string) => void leaving.google.push(url),
  };
});

// THE OS DIALOG is the one thing faked of the passkey: `passkeyDeps` and the relay behind it are the
// app's own. What it resolves with is what Complete is sent.
const webauthn = vi.hoisted(() => ({ startRegistration: vi.fn() }));
vi.mock('@simplewebauthn/browser', async (original) => ({
  ...(await original<typeof import('@simplewebauthn/browser')>()),
  startRegistration: webauthn.startRegistration,
}));
const CREDENTIAL = { id: 'cred', rawId: 'cred', response: { attestationObject: 'a' } };

// THE PROOF IS SIGN-IN'S, tested there: here each call answers as a case needs, and the widget's
// events are driven by hand, as SignIn.test does.
const signIn = vi.hoisted(() => ({ address: vi.fn(), password: vi.fn() }));
vi.mock('../auth/sign-in', async (original) => ({
  ...(await original<typeof import('../auth/sign-in')>()),
  signInWithAddress: signIn.address,
  signInWithPassword: signIn.password,
}));
const check = vi.hoisted(() => ({ props: undefined as BotCheckProps | undefined }));
vi.mock('./sign-in/BotCheck', () => ({
  BotCheck: (props: BotCheckProps) => {
    check.props = props;
    return <div data-bot-check />;
  },
}));

const writeText = vi.fn<(text: string) => Promise<void>>();
Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

const { routes } = await import('../routes');
const { session, showAnswer } = await import('../auth/app');

beforeEach(async () => {
  api = fakeApi(rowsOfSeed(), { today: TODAY });
  google.on = false;
  leaving.site = undefined;
  leaving.to = [];
  leaving.google = [];
  leaving.causes = [];
  sessionStorage.clear();
  check.props = undefined;
  signIn.address.mockReset();
  signIn.password.mockReset();
  webauthn.startRegistration.mockReset().mockResolvedValue(CREDENTIAL);
  writeText.mockReset().mockResolvedValue(undefined);
  await session.respond({});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  held.clear();
  failing.clear();
  unreachable.clear();
  // The held answer is the module's: one a failing case left behind would stand over every next one.
  showAnswer(undefined);
});

function mount(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, client, main: () => view.container.querySelector('main')! };
}

/** The profile once the account and the passkey list are on it: a slow read keeps their
 *  placeholders up for a while after it answers. */
async function open(path = '/profile') {
  const page = mount(path);
  await waitFor(() => {
    expect(page.main()?.textContent).toContain(ME_EMAIL);
    expect(page.main()?.querySelector('[data-placeholder="passkey"]')).toBeNull();
  });
  return page;
}

const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = (el: Element) => el.textContent ?? '';
/** A passkey card's own words, its name and its day, without the label of its button. */
const cardWords = (card: Element) => {
  const copy = card.cloneNode(true) as Element;
  copy.querySelectorAll('button').forEach((b) => b.remove());
  return text(copy);
};
const p = uk.profile;

describe('the page', () => {
  it('shows the account, the data, the sessions and the sign-in, in that order', async () => {
    const { main } = await open();
    const page = text(main());
    const at = [p.sections.account, p.sections.data, 'Сеанси', p.sections.signIn].map((l) =>
      page.indexOf(l),
    );
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(page).toContain(ME_EMAIL);
    expect(page).toContain(ME_USER_ID);
    expect(page).toContain('28.07.2026');
    expect(page).toContain(String(SEED.assets.length));
    expect(page).toContain(String(SEED.transactions.length));
  });

  // The owner's ruling: a role is shown where it names a privilege.
  it('has no role row for a plain user', async () => {
    const page = text((await open()).main());
    expect(page).not.toContain(p.role);
  });

  it('names the super-admin’s role', async () => {
    api.role = 'super_admin';
    const page = text((await open()).main());
    expect(page).toContain(p.role);
    expect(page).toContain(p.superAdmin);
  });

  it('shows the Google row only while Google sign-in is on', async () => {
    expect(text((await open()).main())).not.toContain(p.google);
    cleanup();
    // The unmount's exit runs a microtask later (`route-exit.ts`), before the next page mounts.
    await act(async () => {});
    google.on = true;
    api.googleLinked = true;
    const page = text((await open()).main());
    expect(page).toContain(p.google);
    expect(page).toContain(p.linked);
  });

  it('reads an empty dataset as 0, 0 and «—»', async () => {
    api.rows = { assets: [], transactions: [], prices: [] };
    const { main } = await open();
    const values = [...main().querySelectorAll('[data-fact]')].map((f) => [
      f.getAttribute('data-fact'),
      text(f.querySelector('dd')!),
    ]);
    expect(values).toEqual(
      expect.arrayContaining([
        ['assets', '0'],
        ['transactions', '0'],
        ['firstActivity', '—'],
      ]),
    );
  });

  it('leads to Settings by a link', async () => {
    const { main } = await open();
    const link = [...main().querySelectorAll('a')].find((a) => text(a) === p.copyData.open);
    expect(link?.getAttribute('href')).toBe('/settings');
  });
});

describe('the passkeys', () => {
  it('shows one card each, an empty name as «Ключ доступу», and the day it was made', async () => {
    api.passkeys = [
      { id: 'cm9hbQ', name: 'Roaming passkey', createdAt: '2026-10-22' },
      { id: 'dW5uYW1lZA', name: '', createdAt: '2026-10-23' },
    ];
    const { main } = await open();
    const cards = [...main().querySelectorAll('[data-passkey]')].map(cardWords);
    expect(cards).toEqual([
      `Roaming passkey${p.passkeys.created('22.10.2026')}`,
      `${p.passkeys.unnamed}${p.passkeys.created('23.10.2026')}`,
    ]);
  });

  // Wave 26: transparent on a solid `hairline`, its radius round(58 × .26). The edge's 1 px comes out
  // of the padding, so a card stays as tall as its `h-[58px]` placeholder and the list does not shift.
  it('draws each card on a solid `hairline` edge with no fill, its padding giving the edge room', async () => {
    api.passkeys = [{ id: 'cm9hbQ', name: 'Roaming passkey', createdAt: '2026-10-22' }];
    const { main } = await open();
    const cards = [...main().querySelectorAll('[data-passkey]')];
    expect(cards).toHaveLength(1);
    for (const card of cards) {
      const list = card.className.split(/\s+/);
      expect(list).toEqual(
        expect.arrayContaining(['rounded-[15px]', 'border', 'border-hairline', 'py-[11px]']),
      );
      for (const gone of ['bg-panel', 'border-dashed', 'py-3'])
        expect(list, gone).not.toContain(gone);
    }
  });

  it.each([
    ['a Google session', 'google' as const, p.passkeys.google],
    ['a failed read', 'failed' as const, p.passkeys.failed],
  ])('says so for %s, in a line that is announced', async (_, answer, note) => {
    api.passkeys = answer;
    const { main } = await open();
    const line = [...main().querySelectorAll('[role="status"]')].find((s) => text(s) === note);
    expect(line, `no status line reads ${note}`).toBeDefined();
    expect(main().querySelectorAll('[data-passkey]')).toHaveLength(0);
  });

  it('holds three rows while the list is out, and announces what lands', async () => {
    const release = hold('/auth/passkey/list');
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/profile'] })} />
      </QueryClientProvider>,
    );
    const main = () => view.container.querySelector('main')!;
    await waitFor(() => expect(text(main())).toContain(ME_EMAIL));
    // Laid out unseen at first, as a read that answers soon shows nothing, then shown.
    const blocks = () => [...main().querySelectorAll('[data-placeholder="passkey"]')];
    expect(blocks()).toHaveLength(3);
    for (const b of blocks())
      expect(b.className.split(/\s+/)).toEqual(
        expect.arrayContaining(['h-[58px]', 'rounded-[15px]']),
      );
    expect(blocks().every((b) => b.closest('.invisible') !== null)).toBe(true);
    await wait(1100);
    expect(blocks().every((b) => b.closest('.invisible') === null)).toBe(true);
    const status = main().querySelector('[data-passkeys-note]');
    expect(status?.getAttribute('role')).toBe('status');
    release();
    await waitFor(() =>
      expect(main().querySelectorAll('[data-placeholder="passkey"]')).toHaveLength(0),
    );
    // With no passkey the block is its header and its button: no line says there are none.
    expect(text(main())).not.toContain('Ключів доступу ще немає.');
  });

  // The account first: a list shown under an account still on its way moves the page as it lands.
  it('stays held until the account lands, whatever the list answered', async () => {
    api.passkeys = [{ id: 'cm9hbQ', name: 'Roaming passkey', createdAt: '2026-10-22' }];
    const release = hold('/me/account');
    const client = new QueryClient();
    const router = createMemoryRouter(routes, { initialEntries: ['/profile'] });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(api.passkeyLists).toBe(1));
    await wait(1100);
    const main = view.container.querySelector('main')!;
    expect(main.querySelectorAll('[data-placeholder="passkey"]')).toHaveLength(3);
    expect(main.querySelectorAll('[data-passkey]')).toHaveLength(0);
    release();
    await waitFor(() => expect(main.querySelectorAll('[data-passkey]')).toHaveLength(1));
  });

  // The list changes only from another device's sign-in, which this tab cannot learn of.
  it('is read again on every visit', async () => {
    const { router } = await open();
    expect(api.passkeyLists).toBe(1);
    await act(() => router.navigate('/settings'));
    await act(() => router.navigate('/profile'));
    await waitFor(() => expect(api.passkeyLists).toBe(2));
    // Once, not again a moment later.
    await wait(50);
    expect(api.passkeyLists).toBe(2);
  });
});

// «Створити ключ доступу» on the «Вхід» card (Wave 40): the OS sheet at once behind a sign-in under
// five minutes old, the re-authentication step before it otherwise, which stops on its confirmed
// state so that the press which opens the sheet is the step's own.
describe('creating a passkey', () => {
  const C = {
    helper: 'Вхід відбитком, обличчям або блокуванням екрана замість пароля.',
    create: 'Створити ключ доступу',
    title: 'Підтвердьте, що це ви',
    lead: 'Перш ніж створити ключ доступу, підтвердьте вхід.',
    confirmedTitle: 'Ви підтвердили, що це ви',
    confirmedLead: 'Тепер можна створити ключ доступу.',
    busy: 'Створюємо…',
  };
  const HELD_SIZE = ['h-10', 'rounded-[10px]', 'max-md:h-11', 'max-md:rounded-[11px]'];
  /** What WebAuthn rejects with when the dialog is closed, times out or has nowhere to store one. */
  const NOT_ALLOWED = Object.assign(new Error('not allowed'), { name: 'NotAllowedError' });

  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
  const buttonIn = (root: ParentNode | null | undefined, name: string) =>
    [...(root?.querySelectorAll('button') ?? [])].find((b) => text(b) === name);
  const press = async (el: HTMLElement | undefined) => {
    expect(el, 'nothing to press').toBeDefined();
    el!.focus();
    await act(async () => void fireEvent.click(el!));
  };
  const pass = (token = 'token') => act(() => check.props!.onToken(token));
  const alerts = () => [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])].map(text);
  const statuses = () => [...(dialog()?.querySelectorAll('[role="status"]') ?? [])].map(text);
  /** The «Вхід» card, the first element that opens with its label. */
  const card = (main: Element) =>
    [...main.querySelectorAll<HTMLElement>('div')].find((d) =>
      text(d).startsWith(p.sections.signIn),
    );
  /** The element that holds exactly this text and no element. */
  const leaf = (root: Element | undefined, label: string) =>
    [...(root?.querySelectorAll('*') ?? [])].find(
      (el) => el.children.length === 0 && text(el) === label,
    );
  const create = (main: Element) => buttonIn(card(main), C.create);
  // The passkeys' own block, by its width: the password's held block stands in the card too.
  const heldBlocks = (main: Element) => [
    ...(card(main)?.querySelectorAll('[data-placeholder="link"][class~="w-[226px]"]') ?? []),
  ];
  const cardAlerts = (main: Element) => [...main.querySelectorAll('[role="alert"]')].map(text);
  const following = (before: Node, after: Node) =>
    Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);

  /** Signed in `seconds` ago, as the relay's session check says it. */
  const signedAgo = async (seconds: number) => {
    api.account = { ...api.account, authAge: seconds };
    await session.respond({});
  };
  /** A proof the relay took: the sign-in is new, as its next answer says. */
  const proved = async () => {
    await signedAgo(0);
    return { kind: 'signedIn', offerPasskey: false };
  };
  /** Past the window, a password proof, and the step stopped on its confirmed state. */
  async function toTheConfirmed() {
    signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL });
    signIn.password.mockImplementation(proved);
    await signedAgo(400);
    const view = await open();
    await press(create(view.main()));
    pass();
    await press(buttonIn(dialog(), uk.reauth.continue));
    await waitFor(() => expect(text(dialog()!)).toContain(uk.auth.password.title));
    fireEvent.change(dialog()!.querySelector('input[type="password"]')!, {
      target: { value: 'secret' },
    });
    pass();
    await press(buttonIn(dialog(), uk.reauth.continue));
    await waitFor(() => expect(text(dialog()!)).toContain(C.confirmedTitle));
    // The proof stops here: nothing was started, and no sheet was opened.
    expect(api.passkeyStarts).toEqual([]);
    expect(webauthn.startRegistration).not.toHaveBeenCalled();
    return view;
  }

  it('stands in the «Ключі доступу» block under its helper, an outline button with a mark', async () => {
    const { main } = await open();
    const button = create(main());
    expect(button, 'no «Створити ключ доступу» on the card').toBeDefined();
    expect(button!.querySelector('svg')).not.toBeNull();
    const title = leaf(card(main()), p.passkeys.title);
    const helper = leaf(card(main()), C.helper);
    expect(title, 'no «Ключі доступу» title').toBeDefined();
    expect(helper, 'no helper under it').toBeDefined();
    expect(following(title!, helper!)).toBe(true);
    expect(following(helper!, button!)).toBe(true);
  });

  it('draws no line that says there are none, whether the list is empty or not', async () => {
    const empty = await open();
    expect(create(empty.main())).toBeDefined();
    expect(text(document.body)).not.toContain('Ключів доступу ще немає.');
    cleanup();
    await act(async () => {});
    api.passkeys = [{ id: 'cm9hbQ', name: 'Roaming passkey', createdAt: '2026-10-22' }];
    const one = await open();
    expect(create(one.main())).toBeDefined();
    expect(text(document.body)).not.toContain('Ключів доступу ще немає.');
  });

  // The window is the relay's five minutes, and a sign-in under them skips the step.
  describe.each([
    ['a user', 'user'],
    ['the super-admin', 'super_admin'],
  ] as const)('inside the window, for %s', (_, role) => {
    beforeEach(() => {
      api.role = role;
    });

    it('opens the OS sheet at once with no step, and the new passkey lands in the list', async () => {
      const { main } = await open();
      await press(create(main()));
      await waitFor(() => expect(main().querySelectorAll('[data-passkey]')).toHaveLength(1));
      expect(api.passkeyStarts).toEqual([{ sub: ME_USER_ID }]);
      expect(webauthn.startRegistration).toHaveBeenCalledExactlyOnceWith({
        optionsJSON: expect.objectContaining({ challenge: 'c' }),
      });
      expect(api.passkeyCompletes).toEqual([{ sub: ME_USER_ID, credential: CREDENTIAL }]);
      expect([...main().querySelectorAll('[data-passkey]')].map(cardWords)).toEqual([
        `Windows Hello${p.passkeys.created('28.07.2026')}`,
      ]);
      expect(dialog()).toBeNull();
      expect(cardAlerts(main())).toEqual([]);
    });

    // `disabled` would drop focus to the page: the button is busy by `aria-disabled` alone.
    it('is busy while the sheet is open by `aria-disabled`, label and focus kept, and a second press sends nothing', async () => {
      let finish!: (credential: unknown) => void;
      webauthn.startRegistration.mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve)),
      );
      const { main } = await open();
      await press(create(main()));
      await waitFor(() => expect(webauthn.startRegistration).toHaveBeenCalledOnce());
      const busy = create(main())!;
      expect(busy.getAttribute('aria-disabled')).toBe('true');
      expect(busy.disabled).toBe(false);
      expect(text(busy)).toBe(C.create);
      expect(document.activeElement).toBe(busy);

      await press(busy);
      expect(api.passkeyStarts).toHaveLength(1);
      expect(webauthn.startRegistration).toHaveBeenCalledOnce();

      await act(async () => finish(CREDENTIAL));
      await waitFor(() => expect(main().querySelectorAll('[data-passkey]')).toHaveLength(1));
      expect(create(main())!.getAttribute('aria-disabled')).toBeNull();
    });
  });

  describe('past the window', () => {
    it('opens the re-authentication step at once, sending no start and asking for no confirmation first', async () => {
      await signedAgo(400);
      const { main } = await open();
      await press(create(main()));
      const panel = dialog()!;
      expect(text(panel)).toContain(C.title);
      expect(text(panel)).toContain(C.lead);
      expect(text(panel)).toContain(ME_EMAIL);
      expect(panel.querySelector('[data-bot-check]')).not.toBeNull();
      expect(buttonIn(panel, uk.reauth.continue)).toBeDefined();
      expect(buttonIn(panel, 'Продовжити')).toBeUndefined();
      expect(api.passkeyStarts).toEqual([]);
      expect(webauthn.startRegistration).not.toHaveBeenCalled();
    });

    // Safari before 17.4 keeps a press's gesture across one fetch, which Start spends: so the proof
    // never opens the sheet, and the press on the confirmed state does.
    it.each([
      [
        'a password',
        () => {
          signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL });
          signIn.password.mockImplementation(proved);
        },
        async () => {
          await waitFor(() => expect(text(dialog()!)).toContain(uk.auth.password.title));
          fireEvent.change(dialog()!.querySelector('input[type="password"]')!, {
            target: { value: 'secret' },
          });
          pass();
          await press(buttonIn(dialog(), uk.reauth.continue));
        },
      ],
      [
        'a passkey',
        () =>
          signIn.address.mockImplementation(
            async (
              _: string,
              __: string,
              ___: SignInDeps,
              onPasskey: (email: string) => unknown,
            ) => {
              onPasskey(ME_EMAIL);
              return proved();
            },
          ),
        async () => {},
      ],
    ])(
      'stops %s proof on the confirmed state, and creates the passkey on that press',
      async (_, prove, then) => {
        prove();
        await signedAgo(400);
        const { main } = await open();
        await press(create(main()));
        pass();
        await press(buttonIn(dialog(), uk.reauth.continue));
        await then();
        await waitFor(() => expect(text(dialog()!)).toContain(C.confirmedTitle));
        expect(text(dialog()!)).toContain(C.confirmedLead);
        expect(api.passkeyStarts).toEqual([]);
        expect(webauthn.startRegistration).not.toHaveBeenCalled();

        const release = hold('/auth/passkey/start');
        await press(buttonIn(dialog(), C.create));
        const busy = buttonIn(dialog(), C.busy);
        expect(busy, '«Створити ключ доступу» does not read «Створюємо…»').toBeDefined();
        expect(busy!.getAttribute('aria-disabled')).toBe('true');
        release();
        await waitFor(() => expect(dialog()).toBeNull());
        await waitFor(() => expect(main().querySelectorAll('[data-passkey]')).toHaveLength(1));
        expect(api.passkeyStarts).toEqual([{ sub: ME_USER_ID }]);
        expect(api.passkeyCompletes).toEqual([{ sub: ME_USER_ID, credential: CREDENTIAL }]);
      },
    );

    // The window the app counted from its own clock ran out by the relay's: the first state says
    // nothing is created yet, and the card says nothing.
    it('opens the first state when the relay refuses a press the app took as inside the window', async () => {
      api.passkeyStart = 'tooOld';
      const { main } = await open();
      await press(create(main()));
      await waitFor(() => expect(dialog()).not.toBeNull());
      expect(text(dialog()!)).toContain(C.title);
      expect(text(dialog()!)).toContain(C.lead);
      expect(dialog()!.querySelector('[data-bot-check]')).not.toBeNull();
      expect(api.passkeyStarts).toHaveLength(1);
      expect(webauthn.startRegistration).not.toHaveBeenCalled();
      expect(cardAlerts(main())).toEqual([]);
    });

    it('returns from the confirmed state to the first when the relay says the sign-in is too old', async () => {
      await toTheConfirmed();
      api.passkeyStart = 'tooOld';
      await press(buttonIn(dialog(), C.create));
      await waitFor(() => expect(statuses()).toContain(uk.reauth.expired));
      expect(text(dialog()!)).toContain(C.title);
      expect(text(dialog()!)).toContain(C.lead);
      expect(text(dialog()!)).not.toContain(C.confirmedTitle);
      expect(webauthn.startRegistration).not.toHaveBeenCalled();
    });
  });

  // THE OFFER'S SENTENCES, where the offer's own button fails: under the block from the card, and
  // under the row inside the step, whose confirmed state stays for another press.
  describe.each([
    [
      'a dialog that did not finish',
      () => void webauthn.startRegistration.mockRejectedValue(NOT_ALLOWED),
      uk.auth.addPasskey.notCreated,
    ],
    [
      'a device that already holds the account’s passkey',
      () =>
        void webauthn.startRegistration.mockRejectedValue(
          Object.assign(new Error('registered'), { name: 'InvalidStateError' }),
        ),
      'Цей пристрій уже має ключ доступу до вашого облікового запису.',
    ],
    ['a start that fails', () => void (api.passkeyStart = 'failed'), uk.auth.addPasskey.failed],
    [
      'a network that does not answer',
      () => void unreachable.add('/auth/passkey/start'),
      uk.auth.offline,
    ],
  ])('after %s', (_, fail, sentence) => {
    it('says so from the card, as the one alert of the «Вхід» card, under the block', async () => {
      fail();
      api.passkeys = [{ id: 'cm9hbQ', name: 'Roaming passkey', createdAt: '2026-10-22' }];
      const { main } = await open();
      await press(create(main()));
      await waitFor(() => expect(cardAlerts(main())).toEqual([sentence]));
      const alert = main().querySelector('[role="alert"]')!;
      expect(card(main())!.contains(alert)).toBe(true);
      expect(following(create(main())!, alert)).toBe(true);
      expect(following(main().querySelector('[data-passkey]')!, alert)).toBe(true);
      expect(create(main())!.getAttribute('aria-disabled')).toBeNull();
      expect(dialog()).toBeNull();
    });

    it('says so inside the step, which stays on its confirmed state', async () => {
      fail();
      const { main } = await toTheConfirmed();
      await press(buttonIn(dialog(), C.create));
      await waitFor(() => expect(alerts()).toEqual([sentence]));
      expect(text(dialog()!)).toContain(C.confirmedTitle);
      expect(buttonIn(dialog(), C.create)!.getAttribute('aria-disabled')).toBeNull();
      expect(cardAlerts(main())).toEqual([]);
    });
  });

  it('clears the card’s sentence at the next press', async () => {
    webauthn.startRegistration.mockRejectedValueOnce(NOT_ALLOWED);
    const { main } = await open();
    await press(create(main()));
    await waitFor(() => expect(cardAlerts(main())).toEqual([uk.auth.addPasskey.notCreated]));

    const release = hold('/auth/passkey/start');
    await press(create(main()));
    expect(cardAlerts(main())).toEqual([]);
    release();
    await waitFor(() => expect(main().querySelectorAll('[data-passkey]')).toHaveLength(1));
    expect(cardAlerts(main())).toEqual([]);
  });

  // A Google session cannot create one (its token lacks the scope), and cannot list them either.
  it('draws no button for a Google session, and its note stays', async () => {
    api.passkeys = 'google';
    const { main } = await open();
    expect(create(main())).toBeUndefined();
    expect(buttonIn(card(main()), C.create)).toBeUndefined();
    expect(text(main().querySelector('[data-passkeys-note]')!)).toBe(p.passkeys.google);
  });

  // Creating needs no list, so a list that cannot be read takes the button from no one.
  it('keeps the button for a failed list, beside its note', async () => {
    api.passkeys = 'failed';
    const { main } = await open();
    expect(create(main())).toBeDefined();
    expect(text(main().querySelector('[data-passkeys-note]')!)).toBe(p.passkeys.failed);
  });

  // The failed list named no Google session, so the press is the first to hear of it: trying again
  // could not help, and the note's sentence says why.
  it('says the Google session when a press behind a failed list meets one', async () => {
    api.passkeys = 'failed';
    api.passkeyStart = 'google';
    const { main } = await open();
    await press(create(main()));
    await waitFor(() => expect(cardAlerts(main())).toEqual([p.passkeys.google]));
    expect(webauthn.startRegistration).not.toHaveBeenCalled();
  });

  // The step opens on its first state, whose heading takes focus: the opener is recorded first.
  it('opens the step on its heading and gives focus back to the button, cancelled or created', async () => {
    await signedAgo(400);
    const { main } = await open();
    await press(create(main()));
    await waitFor(() => expect(text(document.activeElement!)).toBe(C.title));
    await press(buttonIn(dialog(), 'Скасувати'));
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(create(main())));
    cleanup();
    await act(async () => {});

    const again = await toTheConfirmed();
    await press(buttonIn(dialog(), C.create));
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(create(again.main())));
  });

  // The page's dialogs are siblings, each keyed by its own count of openings: two at one count
  // must not share a key, or the second cannot be closed.
  it.each([
    ['the passkey step', () => C.create],
    ['the deletion', () => p.deleteAccount.open],
  ])('closes «Вийти всюди…» opened after %s', async (_, first) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await signedAgo(400);
    const { main } = await open();
    for (const name of [first(), p.signOutEverywhere.open]) {
      await press(buttonIn(main(), name));
      expect(dialog(), name).not.toBeNull();
      await press(buttonIn(dialog(), 'Скасувати'));
      await waitFor(() => expect(dialog(), name).toBeNull());
    }
    expect(errors.mock.calls.filter(([m]) => String(m).includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  it('keeps the button while that failed list is read again, and its press still sends a start', async () => {
    api.passkeys = 'failed';
    webauthn.startRegistration.mockRejectedValue(NOT_ALLOWED);
    const { main, client } = await open();
    const release = hold('/auth/passkey/list');
    await act(async () => void client.invalidateQueries({ queryKey: ['passkeys'] }));
    expect(client.isFetching({ queryKey: ['passkeys'] })).toBe(1);
    // The read's start reaches the page a tick later.
    await wait(50);
    expect(create(main()), 'the button went while the list was read again').toBeDefined();
    expect(heldBlocks(main())).toHaveLength(0);

    await press(create(main()));
    await waitFor(() => expect(cardAlerts(main())).toEqual([uk.auth.addPasskey.notCreated]));
    // An outcome that follows a failed list stands under its note.
    expect(
      following(
        main().querySelector('[data-passkeys-note]')!,
        main().querySelector('[role="alert"]')!,
      ),
    ).toBe(true);
    expect(api.passkeyStarts).toHaveLength(1);
    release();
    await wait(50);
    expect(create(main())).toBeDefined();
  });

  // GOOGLE CANNOT PROVE FOR THIS ACTION: its sign-in would end in a session whose token lacks the
  // scope, so no way here offers it, whatever else the account holds.
  it('never offers «Продовжити з Google», an account with no password and Google on included', async () => {
    google.on = true;
    api.googleLinked = true;
    api.passwordSet = false;
    api.passkeys = [{ id: 'dW5uYW1lZA', name: '', createdAt: '2026-07-01' }];
    signIn.address.mockImplementation(
      (_: string, __: string, ___: SignInDeps, onPasskey: (email: string) => unknown) => {
        onPasskey(ME_EMAIL);
        return new Promise(() => {});
      },
    );
    await signedAgo(400);
    const { main } = await open();
    await press(create(main()));
    expect(text(dialog()!)).toContain(C.title);
    expect(dialog()!.querySelector('[data-bot-check]')).not.toBeNull();
    expect(buttonIn(dialog(), uk.auth.google.continue)).toBeUndefined();

    pass();
    await press(buttonIn(dialog(), uk.reauth.continue));
    await waitFor(() => expect(text(dialog()!)).toContain(uk.auth.passkey.title));
    expect(buttonIn(dialog(), uk.auth.google.continue)).toBeUndefined();
    expect(buttonIn(dialog(), uk.reauth.passkey.usePassword)).toBeUndefined();
  });

  // NOTHING MOVES: the held block is the button's own size, so a landing list moves nothing above it.
  describe('while it is held', () => {
    it('is one held block of the button’s size while /me/account is out, and no button', async () => {
      const release = hold('/me/account');
      const { main } = mount('/profile');
      await waitFor(() => expect(api.seen.some((r) => r.path === '/me')).toBe(true));
      await wait(1100);
      expect(card(main()), 'no «Вхід» card is held').toBeDefined();
      const [block, ...rest] = heldBlocks(main());
      expect(rest).toEqual([]);
      expect(block, 'no held block in the passkeys block').toBeDefined();
      expect(block.className.split(/\s+/)).toEqual(expect.arrayContaining(HELD_SIZE));
      expect(following(leaf(card(main()), p.passkeys.title)!, block)).toBe(true);
      expect(create(main())).toBeUndefined();
      release();
      await waitFor(() => expect(create(main())).toBeDefined());
      expect(heldBlocks(main())).toHaveLength(0);
    });

    it('is the same block while the first list is out, and a Google answer then draws no button', async () => {
      api.passkeys = 'google';
      const release = hold('/auth/passkey/list');
      const { main } = mount('/profile');
      await waitFor(() => expect(text(main())).toContain(ME_EMAIL));
      const [block, ...rest] = heldBlocks(main());
      expect(rest).toEqual([]);
      expect(block, 'no held block while the list is out').toBeDefined();
      expect(block.className.split(/\s+/)).toEqual(expect.arrayContaining(HELD_SIZE));
      expect(create(main())).toBeUndefined();
      release();
      await waitFor(() => expect(text(main())).toContain(p.passkeys.google));
      expect(heldBlocks(main())).toHaveLength(0);
      expect(create(main())).toBeUndefined();
    });
  });

  // A start answered after the page was left must not open a sheet over whatever is there now.
  it('opens no OS sheet for a start that answers after the page was left', async () => {
    const { main } = await open();
    const release = hold('/auth/passkey/start');
    await press(create(main()));
    cleanup();
    await act(async () => {});
    release();
    await wait(50);
    expect(api.passkeyStarts).toHaveLength(1);
    expect(webauthn.startRegistration).not.toHaveBeenCalled();
    expect(api.passkeyCompletes).toEqual([]);
  });

  it('cancels the OS sheet when the page is left while it is open', async () => {
    const cancel = vi.spyOn(WebAuthnAbortService, 'cancelCeremony');
    try {
      webauthn.startRegistration.mockImplementation(() => new Promise(() => {}));
      const { main } = await open();
      await press(create(main()));
      await waitFor(() => expect(webauthn.startRegistration).toHaveBeenCalledOnce());
      const before = cancel.mock.calls.length;
      cleanup();
      await act(async () => {});
      expect(cancel.mock.calls.length).toBeGreaterThan(before);
    } finally {
      cancel.mockRestore();
    }
  });
});

// «Видалити…» on each passkey of the «Вхід» card (Wave 52): a confirmation that names the passkey,
// then the delete at once behind a sign-in under five minutes old, or the re-authentication step
// first, whose proof deletes with no second press.
describe('deleting a passkey', () => {
  const X = {
    remove: 'Видалити ключ доступу',
    open: 'Видалити…',
    title: 'Видалити ключ доступу?',
    gone: 'Ви більше не зможете ввійти цим ключем.',
    manager: 'Він може лишитися в менеджері паролів: видаліть його й там.',
    last: 'Це останній ключ. Далі ви входитимете з паролем.',
    cancel: 'Скасувати',
    confirm: 'Видалити',
    busy: 'Видаляємо…',
    failed: 'Не вдалося видалити ключ доступу. Спробуйте ще раз.',
    toast: 'Ключ доступу видалено',
    lead: 'Перш ніж видалити ключ доступу, підтвердьте вхід.',
    confirmedLead: 'Тепер можна видалити ключ доступу.',
    create: 'Створити ключ доступу',
  };
  // The relying party of the dev pool, which the browser is told a passkey is gone under.
  const RP = 'dev.quirenote.com';

  type Key = { id: string; name: string; createdAt: string };
  // The IDs are Cognito's, which the page sends back.
  const HELLO: Key = { id: 'aGVsbG8', name: 'Windows Hello', createdAt: '2026-10-24' };
  const ROAM: Key = { id: 'cm9hbQ', name: 'Roaming passkey', createdAt: '2026-10-22' };
  const PHONE: Key = { id: 'cGhvbmU', name: 'Phone', createdAt: '2026-10-20' };
  const UNNAMED: Key = { id: 'dW5uYW1lZA', name: '', createdAt: '2026-10-23' };
  const keys = (...list: Key[]) => list.map((k) => ({ ...k }));
  const day = (k: Key) => p.passkeys.created(k.createdAt.split('-').reverse().join('.'));
  const named = (k: Key) => (k.name === '' ? X.remove : `${X.remove} ${k.name}`);
  const wordsOf = (k: Key) => `${k.name === '' ? p.passkeys.unnamed : k.name}${day(k)}`;
  const sent = (k: Key) => ({ sub: ME_USER_ID, id: k.id });

  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
  const buttonIn = (root: ParentNode | null | undefined, name: string) =>
    [...(root?.querySelectorAll('button') ?? [])].find((b) => text(b) === name);
  const press = async (el: HTMLElement | undefined) => {
    expect(el, 'nothing to press').toBeDefined();
    el!.focus();
    await act(async () => void fireEvent.click(el!));
  };
  const pass = (token = 'token') => act(() => check.props!.onToken(token));
  const alerts = () => [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])].map(text);
  const statuses = () => [...(dialog()?.querySelectorAll('[role="status"]') ?? [])].map(text);
  const following = (before: Node, after: Node) =>
    Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);
  /** The text with the no-break space the spec keeps in «з паролем» read as a space. */
  const norm = (s: string) => s.replace(/\u00A0/g, ' ');
  const cards = (main: Element) => [...main.querySelectorAll<HTMLElement>('[data-passkey]')];
  /** The delete buttons by accessible name, which a leaving card may still hold beside its twin. */
  const buttonsOf = (main: Element, key: Key) =>
    within(main as HTMLElement).queryAllByRole('button', { name: named(key), hidden: true });
  const removeOf = (main: Element, key: Key) => {
    const [button, ...others] = buttonsOf(main, key);
    expect(others, `more than one button is named ${named(key)}`).toEqual([]);
    return button;
  };
  const titleText = () =>
    document.getElementById(dialog()?.getAttribute('aria-labelledby') ?? '')?.textContent;
  const describedText = () =>
    (dialog()?.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
  const confirm = () => press(buttonIn(dialog(), X.confirm));
  const readAgain = (client: QueryClient) =>
    act(async () => void (await client.invalidateQueries({ queryKey: ['passkeys'] })));

  /** The confirmation of `key`, the list holding `list` where one is named. */
  async function toTheConfirmation(key: Key, list?: Key[]) {
    if (list) api.passkeys = keys(...list);
    const view = await open();
    await press(removeOf(view.main(), key));
    expect(dialog(), 'no confirmation opened').not.toBeNull();
    return view;
  }

  /** Signed in `seconds` ago, as the relay's session check says it. */
  const signedAgo = async (seconds: number) => {
    api.account = { ...api.account, authAge: seconds };
    await session.respond({});
  };
  /** A proof the relay took: the sign-in is new, as its next answer says. */
  const proved = async () => {
    await signedAgo(0);
    return { kind: 'signedIn', offerPasskey: false };
  };
  /** From the first state to the one press that sends the password. */
  async function byPassword() {
    pass();
    await press(buttonIn(dialog(), uk.reauth.continue));
    await waitFor(() => expect(text(dialog()!)).toContain(uk.auth.password.title));
    fireEvent.change(dialog()!.querySelector('input[type="password"]')!, {
      target: { value: 'secret' },
    });
    pass();
    await press(buttonIn(dialog(), uk.reauth.continue));
  }

  // THE BROWSER'S CALL is the one thing faked of the passkey store; `toast.success` is spied on the
  // real module for these cases alone, and put back after each.
  const signal = vi.fn<(options: { rpId: string; credentialId: string }) => Promise<void>>();
  const browser = (publicKeyCredential: unknown) =>
    Reflect.defineProperty(globalThis, 'PublicKeyCredential', {
      value: publicKeyCredential,
      configurable: true,
      writable: true,
    });
  function spyOnToast() {
    return vi.spyOn(toast, 'success').mockImplementation(() => 0);
  }
  let success: ReturnType<typeof spyOnToast>;
  beforeEach(() => {
    api.passkeys = keys(HELLO, ROAM, PHONE);
    success = spyOnToast();
    signal.mockReset().mockResolvedValue(undefined);
    browser({ signalUnknownCredential: signal });
  });
  afterEach(() => {
    success.mockRestore();
    Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });

  it('stands on every card as «Видалити…», named for the passkey it deletes', async () => {
    api.passkeys = keys(HELLO, UNNAMED);
    const { main } = await open();
    const list = cards(main());
    expect(list).toHaveLength(2);
    [HELLO, UNNAMED].forEach((key, i) => {
      const buttons = [...list[i]!.querySelectorAll('button')];
      expect(buttons.map(text)).toEqual([X.open]);
      expect(removeOf(main(), key), `no button is named ${named(key)}`).toBe(buttons[0]);
    });
    expect(dialog()).toBeNull();
  });

  describe('the confirmation', () => {
    it.each([HELLO, ROAM, PHONE])(
      'names $name and its day, with the two paragraphs, and sends nothing',
      async (key) => {
        const { main } = await toTheConfirmation(key);
        const panel = dialog()!;
        expect(titleText()).toBe(X.title);
        const words = norm(text(panel));
        const at = [X.title, key.name, day(key), X.gone, X.manager].map((s) => words.indexOf(s));
        expect(
          at.every((i) => i >= 0),
          `a line is missing: ${at}`,
        ).toBe(true);
        expect(at, 'the lines are out of order').toEqual([...at].sort((a, b) => a - b));
        expect(words).not.toContain(X.last);
        expect([...panel.querySelectorAll('button')].map(text)).toEqual([X.cancel, X.confirm]);
        expect(panel.querySelector('[data-bot-check]')).toBeNull();
        await wait(50);
        expect(api.passkeyDeletes).toEqual([]);
        expect(api.passkeyStarts).toEqual([]);
        expect(cards(main())).toHaveLength(3);
      },
    );

    it('shows a passkey with no name as «Ключ доступу», its button named without one', async () => {
      await toTheConfirmation(UNNAMED, [HELLO, UNNAMED]);
      const words = norm(text(dialog()!));
      const at = [p.passkeys.unnamed, day(UNNAMED)].map((s) => words.indexOf(s));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect(at[0]).toBeLessThan(at[1]!);
      expect(api.passkeyDeletes).toEqual([]);
    });

    // The accessible description is what a screen reader reads on opening: all the dialog's text.
    it.each([
      ['one of several', [HELLO, ROAM], false],
      ['the last', [ROAM], true],
    ] as const)(
      'is described by the card, both paragraphs and the warning for %s',
      async (_, list, last) => {
        await toTheConfirmation(ROAM, [...list]);
        const described = norm(describedText());
        for (const line of [ROAM.name, day(ROAM), X.gone, X.manager]) {
          expect(described).toContain(line);
        }
        expect(described.includes(X.last)).toBe(last);
      },
    );

    it.each([
      ['«Скасувати»', (panel: HTMLElement) => press(buttonIn(panel, X.cancel))],
      [
        'Escape',
        (panel: HTMLElement) => act(async () => void fireEvent.keyDown(panel, { key: 'Escape' })),
      ],
    ])('closes on %s, sends nothing and gives focus back to the button', async (_, close) => {
      const { main } = await open();
      const opener = removeOf(main(), ROAM)!;
      await press(opener);
      await close(dialog()!);
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener));
      expect(api.passkeyDeletes).toEqual([]);
      expect(cards(main())).toHaveLength(3);
      expect(success).not.toHaveBeenCalled();
    });

    it('sends the ID of the passkey whose button was pressed when two share a name', async () => {
      const first: Key = { id: 'd29yay1h', name: 'Work laptop', createdAt: '2026-10-22' };
      const second: Key = { id: 'd29yay1i', name: 'Work laptop', createdAt: '2026-10-23' };
      api.passkeys = keys(first, second);
      const { main } = await open();
      const both = buttonsOf(main(), first);
      expect(both).toHaveLength(2);
      await press(both[1]);
      expect(norm(text(dialog()!))).toContain(day(second));
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(1));
      expect(api.passkeyDeletes).toEqual([sent(second)]);
      expect(cards(main()).map(cardWords)).toEqual([wordsOf(first)]);
    });

    // THE LIST IS READ AGAIN AT EVERY FOCUS: the passkey the dialog names, and whether it is the last,
    // are held as it opens, so neither changes under the person reading it.
    it.each([
      ['one of two stays so when the other goes elsewhere', [HELLO, ROAM], [HELLO], false],
      ['the last stays so when another is made elsewhere', [HELLO], [HELLO, ROAM], true],
    ] as const)('says as it opened whether it is the last: %s', async (_, before, after, last) => {
      const { main, client } = await toTheConfirmation(HELLO, [...before]);
      expect(norm(text(dialog()!)).includes(X.last)).toBe(last);
      api.passkeys = keys(...after);
      await readAgain(client);
      await waitFor(() => expect(cards(main())).toHaveLength(after.length));
      expect(norm(text(dialog()!)).includes(X.last)).toBe(last);
      expect(text(dialog()!)).toContain(HELLO.name);
    });

    it('still names the passkey it opened for, and deletes that one, when the list lost it meanwhile', async () => {
      const { main, client } = await toTheConfirmation(HELLO, [HELLO, ROAM]);
      api.passkeys = keys(ROAM);
      await readAgain(client);
      await waitFor(() => expect(cards(main())).toHaveLength(1));
      expect(text(dialog()!)).toContain(HELLO.name);
      expect(text(dialog()!)).toContain(day(HELLO));
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      expect(api.passkeyDeletes).toEqual([sent(HELLO)]);
    });
  });

  describe('the last passkey', () => {
    it('says the password is the way in from then on, under the paragraphs and above the buttons', async () => {
      await toTheConfirmation(ROAM, [ROAM]);
      const words = norm(text(dialog()!));
      const at = [X.gone, X.manager, X.last, X.cancel].map((s) => words.indexOf(s));
      expect(
        at.every((i) => i >= 0),
        `a line is missing: ${at}`,
      ).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(norm(describedText())).toContain(X.last);
    });

    it.each([
      ['two', [ROAM, PHONE]],
      ['three', [HELLO, ROAM, PHONE]],
    ])('says nothing of it while %s are listed', async (_, list) => {
      await toTheConfirmation(ROAM, list);
      expect(norm(text(dialog()!))).not.toContain(X.last);
      expect(norm(describedText())).not.toContain(X.last);
    });
  });

  describe('inside the five minutes', () => {
    it('sends one delete for that passkey, drops its card, keeps the others, and says so once', async () => {
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(2));
      expect(api.passkeyDeletes).toEqual([sent(ROAM)]);
      expect(cards(main()).map(cardWords)).toEqual([wordsOf(HELLO), wordsOf(PHONE)]);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      await wait(100);
      expect(success).toHaveBeenCalledExactlyOnceWith(X.toast);
      // No sign-in step stood in the way, and nothing was started.
      expect(api.passkeyStarts).toEqual([]);
      expect(document.querySelector('[data-bot-check]')).toBeNull();
      expect([...document.querySelectorAll('[role="alert"]')]).toEqual([]);
    });

    it.each([
      ['the first one', HELLO, ROAM],
      ['the middle one', ROAM, PHONE],
      ['the last one', PHONE, ROAM],
    ])(
      'puts focus on a neighbour’s button when %s goes: the next, else the previous',
      async (_, gone, to) => {
        const { main } = await toTheConfirmation(gone);
        await confirm();
        await waitFor(() => expect(dialog()).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(removeOf(main(), to)));
      },
    );

    // A block that leaves folds its height, `inert` while it goes (*Interaction rules*).
    it('folds the card away, inert, before it is gone', async () => {
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await waitFor(() =>
        expect(cards(main()).filter((c) => c.closest('[inert]'))).toHaveLength(1),
      );
      const leaving = cards(main()).find((c) => c.closest('[inert]'))!;
      expect(cardWords(leaving)).toBe(wordsOf(ROAM));
      expect(leaving.closest('[inert]')!.className).toContain('grid-rows-[0fr]');
      expect(cards(main()).indexOf(leaving)).toBe(1);
      await waitFor(() => expect(cards(main())).toHaveLength(2));
    });

    it('puts focus on «Створити ключ доступу» when the only one goes', async () => {
      const { main } = await toTheConfirmation(ROAM, [ROAM]);
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(0));
      await waitFor(() => expect(document.activeElement).toBe(buttonIn(main(), X.create)));
    });

    // The answer to the first press was lost, and the list read at the next focus knows it is gone.
    it('puts focus on the next one’s button when the list had lost the card before the answer', async () => {
      const { main, client } = await toTheConfirmation(ROAM);
      api.passkeys = keys(HELLO, PHONE);
      await readAgain(client);
      await waitFor(() => expect(cards(main())).toHaveLength(2));
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(removeOf(main(), PHONE)));
    });

    it('passes over a neighbour whose own card is folding away', async () => {
      const { main } = await toTheConfirmation(ROAM);
      api.passkeys = keys(HELLO, ROAM);
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(removeOf(main(), HELLO)));
    });

    // The sentence a creation left may be about the very passkey this press deletes.
    it('drops the sentence a failed creation left on the card', async () => {
      const { main } = await open();
      api.passkeyStart = 'failed';
      await press(buttonIn(main(), X.create));
      await waitFor(() => expect(main().querySelector('[role="alert"]')).not.toBeNull());
      await press(removeOf(main(), HELLO));
      expect(main().querySelector('[role="alert"]')).toBeNull();
    });

    it('says nothing to another account the tab came to hold while the delete was out', async () => {
      await toTheConfirmation(ROAM);
      const release = hold('/auth/passkey/delete');
      await confirm();
      api.account = { sub: 'another-account', email: 'b@example.com', authAge: 0 };
      await act(async () => void (await session.respond({})));
      await waitFor(() => expect(dialog()).toBeNull());
      const reads = api.passkeyLists;
      release();
      await wait(100);
      expect(success).not.toHaveBeenCalled();
      expect(api.passkeyLists).toBe(reads);
    });

    // The confirmation was open when another tab signed the same account in with Google.
    it('names the Google session that cannot delete one, with no call to try again', async () => {
      api.passkeyDelete = 'google';
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await waitFor(() => expect(alerts()).toEqual([p.passkeys.google]));
      expect(cards(main())).toHaveLength(3);
    });

    // The read after the delete is no answer to the delete: a card the relay has deleted stays gone.
    it('keeps the card gone when the list read after it fails', async () => {
      const { main } = await open();
      failing.add('/auth/passkey/list');
      await press(removeOf(main(), HELLO));
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(2));
      await wait(500);
      expect(cards(main()).map(cardWords)).toEqual([wordsOf(ROAM), wordsOf(PHONE)]);
      expect(api.passkeyDeletes).toEqual([sent(HELLO)]);
    });

    it('is busy while it deletes, and nothing closes it or sends a second one', async () => {
      await toTheConfirmation(ROAM);
      const release = hold('/auth/passkey/delete');
      await confirm();
      const busy = buttonIn(dialog(), X.busy);
      const cancel = buttonIn(dialog(), X.cancel);
      expect(busy, '«Видалити» does not read «Видаляємо…»').toBeDefined();
      for (const button of [busy!, cancel!]) {
        expect(button.getAttribute('aria-disabled')).toBe('true');
        expect(button.disabled).toBe(false);
      }
      await press(busy);
      await press(cancel);
      await act(async () => void fireEvent.keyDown(dialog()!, { key: 'Escape' }));
      expect(dialog()).not.toBeNull();
      expect(buttonIn(dialog(), X.busy)).toBeDefined();
      release();
      await waitFor(() => expect(dialog()).toBeNull());
      expect(api.passkeyDeletes).toEqual([sent(ROAM)]);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
    });
  });

  // A FAILED DELETE KEEPS EVERYTHING: the sentence stands under the buttons, the card and the dialog
  // stay, and the same button tries again.
  describe.each([
    [
      'a delete that fails',
      () => void (api.passkeyDelete = 'failed'),
      () => void (api.passkeyDelete = 'ok'),
      X.failed,
    ],
    [
      'a network that does not answer',
      () => void unreachable.add('/auth/passkey/delete'),
      () => void unreachable.delete('/auth/passkey/delete'),
      uk.auth.offline,
    ],
  ])('after %s', (_, fail, mend, sentence) => {
    it('says so as the one alert, under the buttons, keeping the card and the dialog', async () => {
      fail();
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await waitFor(() => expect(alerts()).toEqual([sentence]));
      const alert = dialog()!.querySelector('[role="alert"]')!;
      for (const name of [X.cancel, X.confirm]) {
        expect(following(buttonIn(dialog(), name)!, alert), `not under «${name}»`).toBe(true);
      }
      expect([...document.querySelectorAll('[role="alert"]')]).toHaveLength(1);
      expect(buttonIn(dialog(), X.confirm)!.getAttribute('aria-disabled')).toBeNull();
      expect(buttonIn(dialog(), X.cancel)!.getAttribute('aria-disabled')).toBeNull();
      expect(cards(main())).toHaveLength(3);
      expect(success).not.toHaveBeenCalled();
      expect(signal).not.toHaveBeenCalled();
    });

    it('is tried again by the same button, and then deletes', async () => {
      fail();
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await waitFor(() => expect(alerts()).toEqual([sentence]));
      mend();
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(2));
      expect(api.passkeyDeletes.at(-1)).toEqual(sent(ROAM));
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      expect(signal).toHaveBeenCalledExactlyOnceWith({ rpId: RP, credentialId: ROAM.id });
    });
  });

  // THE RELAY'S 401 FOR A SIGN-IN TOO OLD, to a delete the confirmation sent: the step comes with its
  // lead alone, as «Створити ключ доступу» does, and its own expired sentence is for its own action.
  describe('a delete the relay finds too old', () => {
    it('turns the confirmation to the re-authentication step, saying nothing but its lead', async () => {
      api.passkeyDelete = 'tooOld';
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await waitFor(() => expect(text(dialog()!)).toContain(uk.reauth.title));
      expect(text(dialog()!)).toContain(X.lead);
      expect(text(dialog()!)).toContain(ME_EMAIL);
      expect(dialog()!.querySelector('[data-bot-check]')).not.toBeNull();
      expect(text(dialog()!)).not.toContain(uk.reauth.expired);
      expect(text(dialog()!)).not.toContain(X.gone);
      expect(alerts()).toEqual([]);
      expect(api.passkeyDeletes).toEqual([sent(ROAM)]);
      expect(cards(main())).toHaveLength(3);
      expect(success).not.toHaveBeenCalled();
      expect(signal).not.toHaveBeenCalled();
    });

    it('deletes with the proof that follows, the card going', async () => {
      signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL });
      signIn.password.mockImplementation(proved);
      api.passkeyDelete = 'tooOld';
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await waitFor(() => expect(text(dialog()!)).toContain(uk.reauth.title));
      api.passkeyDelete = 'ok';
      await byPassword();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(2));
      expect(api.passkeyDeletes).toEqual([sent(ROAM), sent(ROAM)]);
    });
  });

  // PAST THE FIVE MINUTES the confirmation still comes first, and its press asks for a fresh sign-in.
  describe('past the five minutes', () => {
    beforeEach(async () => {
      signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL });
      signIn.password.mockImplementation(proved);
      await signedAgo(400);
    });

    it('asks the confirmation first, and its press opens the first state, sending nothing', async () => {
      await toTheConfirmation(ROAM);
      expect(titleText()).toBe(X.title);
      expect(dialog()!.querySelector('[data-bot-check]')).toBeNull();
      await confirm();
      const panel = dialog()!;
      expect(text(panel)).toContain(uk.reauth.title);
      expect(text(panel)).toContain(X.lead);
      expect(text(panel)).toContain(ME_EMAIL);
      expect(text(panel)).not.toContain(X.gone);
      expect(panel.querySelector('[data-bot-check]')).not.toBeNull();
      expect(buttonIn(panel, uk.reauth.continue)).toBeDefined();
      expect(api.passkeyDeletes).toEqual([]);
      expect(api.passkeyStarts).toEqual([]);
    });

    it('deletes with no second press once a password proves the sign-in, focus going to the next', async () => {
      const { main } = await toTheConfirmation(HELLO);
      await confirm();
      await byPassword();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(2));
      expect(api.passkeyDeletes).toEqual([sent(HELLO)]);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      expect(signal).toHaveBeenCalledExactlyOnceWith({ rpId: RP, credentialId: HELLO.id });
      await waitFor(() => expect(document.activeElement).toBe(removeOf(main(), ROAM)));
    });

    // The proof a person has to hand is often the passkey itself, and the only one is the last.
    it('deletes the only passkey with no second press when a proof made with it signs in', async () => {
      signIn.address.mockImplementation(
        async (_: string, __: string, ___: SignInDeps, onPasskey: (email: string) => unknown) => {
          onPasskey(ME_EMAIL);
          return proved();
        },
      );
      const { main } = await toTheConfirmation(ROAM, [ROAM]);
      expect(norm(text(dialog()!))).toContain(X.last);
      await confirm();
      pass();
      await press(buttonIn(dialog(), uk.reauth.continue));
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(0));
      expect(api.passkeyDeletes).toEqual([sent(ROAM)]);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(document.activeElement).toBe(buttonIn(main(), X.create)));
    });

    // GOOGLE CANNOT PROVE FOR THIS ACTION: its sign-in's token deletes no passkey.
    it('never offers «Продовжити з Google», an account with no password and Google on included', async () => {
      google.on = true;
      api.googleLinked = true;
      api.passwordSet = false;
      signIn.address.mockImplementation(
        (_: string, __: string, ___: SignInDeps, onPasskey: (email: string) => unknown) => {
          onPasskey(ME_EMAIL);
          return new Promise(() => {});
        },
      );
      await toTheConfirmation(ROAM);
      expect(buttonIn(dialog(), uk.auth.google.continue)).toBeUndefined();
      await confirm();
      expect(text(dialog()!)).toContain(X.lead);
      expect(buttonIn(dialog(), uk.auth.google.continue)).toBeUndefined();
      pass();
      await press(buttonIn(dialog(), uk.reauth.continue));
      await waitFor(() => expect(text(dialog()!)).toContain(uk.auth.passkey.title));
      expect(buttonIn(dialog(), uk.auth.google.continue)).toBeUndefined();
      expect(buttonIn(dialog(), uk.reauth.passkey.usePassword)).toBeUndefined();
    });

    // A FAILURE KEEPS THE PROOF: the confirmed state's press asks again with no new one.
    it.each([
      [
        'a delete that fails',
        () => void (api.passkeyDelete = 'failed'),
        () => void (api.passkeyDelete = 'ok'),
        X.failed,
      ],
      [
        'a network that does not answer',
        () => void unreachable.add('/auth/passkey/delete'),
        () => void unreachable.delete('/auth/passkey/delete'),
        uk.auth.offline,
      ],
    ])(
      'lands %s after the proof on the confirmed state, whose press tries again',
      async (_, fail, mend, sentence) => {
        fail();
        const { main } = await toTheConfirmation(ROAM);
        await confirm();
        await byPassword();
        await waitFor(() => expect(alerts()).toEqual([sentence]));
        expect(text(dialog()!)).toContain(uk.reauth.confirmed.title);
        expect(text(dialog()!)).toContain(X.confirmedLead);
        const again = buttonIn(dialog(), X.remove);
        expect(again, 'no «Видалити ключ доступу» to press').toBeDefined();
        expect(again!.getAttribute('aria-disabled')).toBeNull();
        expect(following(again!, dialog()!.querySelector('[role="alert"]')!)).toBe(true);
        expect(cards(main())).toHaveLength(3);
        expect(success).not.toHaveBeenCalled();
        expect(signal).not.toHaveBeenCalled();

        mend();
        await press(again);
        await waitFor(() => expect(dialog()).toBeNull());
        await waitFor(() => expect(cards(main())).toHaveLength(2));
        expect(api.passkeyDeletes.at(-1)).toEqual(sent(ROAM));
        expect(signIn.password).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      },
    );

    it('returns to the first state, saying the time ran out, when the relay finds the proof too old', async () => {
      api.passkeyDelete = 'tooOld';
      const { main } = await toTheConfirmation(ROAM);
      await confirm();
      await byPassword();
      await waitFor(() => expect(statuses()).toContain(uk.reauth.expired));
      expect(text(dialog()!)).toContain(uk.reauth.title);
      expect(text(dialog()!)).toContain(X.lead);
      expect(text(dialog()!)).not.toContain(uk.reauth.confirmed.title);
      expect(cards(main())).toHaveLength(3);
      expect(success).not.toHaveBeenCalled();
      expect(signal).not.toHaveBeenCalled();
    });
  });

  // THE BROWSER IS TOLD ONCE, AND ASKED NOTHING: where it has no call, or refuses it, the page says nothing.
  describe('telling the browser', () => {
    it('names the relying party and that one ID once, only after the delete', async () => {
      await toTheConfirmation(ROAM);
      expect(signal).not.toHaveBeenCalled();
      await confirm();
      await waitFor(() => expect(signal).toHaveBeenCalledTimes(1));
      await wait(100);
      expect(signal).toHaveBeenCalledExactlyOnceWith({ rpId: RP, credentialId: ROAM.id });
    });

    it('is told nothing of a delete that was cancelled', async () => {
      await toTheConfirmation(ROAM);
      await press(buttonIn(dialog(), X.cancel));
      await waitFor(() => expect(dialog()).toBeNull());
      expect(signal).not.toHaveBeenCalled();
    });

    it.each([
      [
        'has no PublicKeyCredential',
        () => void Reflect.deleteProperty(globalThis, 'PublicKeyCredential'),
      ],
      ['has no such call', () => browser({})],
      [
        'refuses the call',
        () =>
          browser({
            signalUnknownCredential: vi.fn(async () => {
              throw Object.assign(new Error('refused'), { name: 'SecurityError' });
            }),
          }),
      ],
      [
        'throws at once',
        () =>
          browser({
            signalUnknownCredential: vi.fn(() => {
              throw new TypeError('not supported');
            }),
          }),
      ],
    ])('shows no error where the browser %s', async (_, set) => {
      set();
      const { main } = await toTheConfirmation(HELLO);
      await confirm();
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(cards(main())).toHaveLength(2));
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      await wait(50);
      expect([...document.querySelectorAll('[role="alert"]')]).toEqual([]);
      expect(success).toHaveBeenCalledExactlyOnceWith(X.toast);
    });
  });

  // A GOOGLE SESSION CANNOT LIST PASSKEYS, so it has none to delete, and a list that failed has no card.
  it.each([
    ['a Google session', 'google' as const],
    ['a list that failed', 'failed' as const],
  ])('draws no delete control for %s', async (_, answer) => {
    api.passkeys = answer;
    const { main } = await open();
    expect(cards(main())).toHaveLength(0);
    expect(
      within(main()).queryAllByRole('button', { name: /^Видалити ключ доступу/, hidden: true }),
    ).toEqual([]);
    expect([...main().querySelectorAll('button')].map(text)).not.toContain(X.open);
    expect(dialog()).toBeNull();
    expect(api.passkeyDeletes).toEqual([]);
  });
});

describe('the account read', () => {
  it('shows nothing new for a second, then holds every value and every control', async () => {
    const release = hold('/me/account');
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/profile'] })} />
      </QueryClientProvider>,
    );
    const main = () => view.container.querySelector('main')!;
    await wait(900);
    expect(text(main())).toBe('');
    await wait(200);
    expect(text(main())).toContain(p.sections.account);
    expect(main().querySelectorAll('[data-dash]').length).toBeGreaterThan(0);
    expect(text(main())).not.toContain(ME_EMAIL);
    expect(main().querySelectorAll('a, button')).toHaveLength(0);
    release();
    await waitFor(() => expect(text(main())).toContain(ME_EMAIL));
  });

  // Once shown, the boxes stay their own while at least, so their fade-in always completes.
  it('keeps the held boxes for a while once shown, even when the read lands at once', async () => {
    const release = hold('/me/account');
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/profile'] })} />
      </QueryClientProvider>,
    );
    const main = () => view.container.querySelector('main')!;
    await wait(1100);
    expect(main().querySelectorAll('[data-dash]').length).toBeGreaterThan(0);
    release();
    await wait(100);
    expect(text(main())).not.toContain(ME_EMAIL);
    await waitFor(() => expect(text(main())).toContain(ME_EMAIL));
  });

  it('that fails shows the failed-screen state inside the shell', async () => {
    failing.add('/me');
    const { main, view } = mount('/profile');
    await waitFor(() => expect(text(main())).toContain(uk.boundary.failed.title));
    // The shell stands: the sidebar is still there around it.
    expect(view.container.querySelector('#app-sidebar')).not.toBeNull();
  });

  // The address, the ID and the role are the load's `/me`; the rest is the profile's own read (#600).
  it('takes the profile’s fields from /me/account, sent once for the visit', async () => {
    api.role = 'super_admin';
    const { main } = await open();
    const reads = (path: string) => api.seen.filter((r) => r.path === path).length;
    expect([reads('/me'), reads('/me/account')]).toEqual([1, 1]);
    const page = text(main());
    expect(page).toContain(ME_EMAIL);
    expect(page).toContain(ME_USER_ID);
    expect(page).toContain(p.superAdmin);
    expect(page).toContain('28.07.2026');
    expect(page).toContain(String(SEED.assets.length));
    expect(page).toContain(String(SEED.transactions.length));
  });

  it('stays held while /me/account is out, though /me has answered', async () => {
    const release = hold('/me/account');
    const { main } = mount('/profile');
    await waitFor(() => expect(api.seen.some((r) => r.path === '/me')).toBe(true));
    await wait(1100);
    expect(main().querySelectorAll('[data-dash]').length).toBeGreaterThan(0);
    expect(text(main())).not.toContain(ME_EMAIL);
    release();
    await waitFor(() => expect(text(main())).toContain(ME_EMAIL));
  });

  it('that fails on /me/account shows the failed-screen state inside the shell', async () => {
    failing.add('/me/account');
    const { main, view } = mount('/profile');
    await waitFor(() => expect(text(main())).toContain(uk.boundary.failed.title));
    expect(view.container.querySelector('#app-sidebar')).not.toBeNull();
  });

  // Signed out, the shell is never drawn: `/sign-in` takes the route's place.
  it('is not made, and the route goes to /sign-in, when nobody is signed in', async () => {
    await session.signOut();
    const { view, router } = mount('/profile');
    // Past the delay, after which a page that were made would show its held boxes.
    await wait(1100);
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(view.container.querySelector('#app-sidebar')).toBeNull();
    expect(api.seen.filter((r) => r.path.startsWith('/me'))).toHaveLength(0);
    expect(api.passkeyLists).toBe(0);
  });
});

describe('copying the account ID', () => {
  const copyButton = (main: Element) =>
    [...main.querySelectorAll('button')].find((b) => text(b).includes(p.copy))!;

  it('writes it, reads «Скопійовано» for 2 s once written, and announces it', async () => {
    const { main } = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const button = copyButton(main());
    await act(async () => void fireEvent.click(button));
    expect(writeText).toHaveBeenCalledWith(ME_USER_ID);
    expect(text(button)).toBe(p.copied);
    const status = main().querySelector('[data-copy-status]')!;
    expect(status.getAttribute('role')).toBe('status');
    expect(text(status)).toBe(p.copiedStatus);
    act(() => void vi.advanceTimersByTime(1999));
    expect(text(button)).toBe(p.copied);
    act(() => void vi.advanceTimersByTime(1));
    expect(text(button)).toBe(p.copy);
    expect(text(status)).toBe('');
  });

  // Primer's copy pattern: never a silent failure, and the value left selected to copy by hand.
  it('that the browser refuses says so for 2 s, announced, with the ID selected', async () => {
    writeText.mockRejectedValue(new DOMException('blocked', 'NotAllowedError'));
    const { main } = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const button = copyButton(main());
    await act(async () => void fireEvent.click(button));
    expect(text(button)).toBe(p.copyFailed);
    expect(text(main().querySelector('[data-copy-status]')!)).toBe(p.copyFailedStatus);
    expect(document.getSelection()?.toString()).toBe(ME_USER_ID);
    act(() => void vi.advanceTimersByTime(2000));
    expect(text(button)).toBe(p.copy);
  });
});

// «Вийти на всіх пристроях»: the confirmed state without its timer, the refusal, and the copy
// character for character.
describe('signing out everywhere', () => {
  const E = {
    open: 'Вийти всюди…',
    confirmTitle: 'Вийти на всіх пристроях?',
    confirmBody:
      'Вхід завершиться на кожному пристрої, зокрема на цьому. Далі підтвердьте, що це ви.',
    cancel: 'Скасувати',
    proceed: 'Продовжити',
    title: 'Підтвердьте, що це ви',
    lead: 'Перш ніж вийти на всіх пристроях, підтвердьте вхід.',
    confirm: 'Підтвердити',
    checking: 'Перевіряємо…',
    passkeyTitle: 'Підтвердьте ключем доступу',
    usePassword: 'Підтвердити паролем',
    notFinished:
      'Підтвердження ключем доступу не завершено: його скасовано, або на цьому пристрої немає ключа для цієї адреси.',
    retry: 'Спробувати ще раз',
    passwordTitle: 'Введіть пароль',
    missing: 'Вкажіть пароль.',
    wrong: 'Неправильний пароль.',
    tooMany: 'Забагато спроб. Спробуйте пізніше.',
    pending: 'Перевірка безпеки ще триває. Спробуйте ще раз за мить.',
    busy: 'Виходимо…',
    confirmedTitle: 'Ви підтвердили, що це ви',
    confirmedLead: 'Тепер можна вийти на всіх пристроях, зокрема на цьому.',
    action: 'Вийти всюди',
    failed: 'Не вдалося вийти на всіх пристроях. Спробуйте ще раз.',
    expired: 'Час на підтвердження минув. Підтвердьте ще раз.',
  };
  const LOGOUT = 'https://auth.dev.quirenote.com/logout?client_id=c';
  const SITE = 'https://dev.quirenote.com';

  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
  const buttonIn = (root: ParentNode | null, name: string) =>
    [...(root?.querySelectorAll('button') ?? [])].find((b) => text(b) === name);
  const press = async (el: HTMLElement | undefined) => {
    expect(el, 'nothing to press').toBeDefined();
    el!.focus();
    await act(async () => void fireEvent.click(el!));
  };
  const pass = (token = 'token') => act(() => check.props!.onToken(token));
  const alerts = () => [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])].map(text);
  const statuses = () => [...(dialog()?.querySelectorAll('[role="status"]') ?? [])].map(text);

  /** The page, the confirmation, and «Продовжити»: the first state. */
  async function toTheStep() {
    const view = await open();
    await press(buttonIn(view.main(), E.open));
    await press(buttonIn(dialog(), E.proceed));
    return view;
  }
  /** The first state passed and pressed, answered with no passkey: the password step. */
  async function toThePassword() {
    signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL });
    const view = await toTheStep();
    pass();
    await press(buttonIn(dialog(), E.confirm));
    await waitFor(() => expect(text(dialog()!)).toContain(E.passwordTitle));
    return view;
  }
  async function typeAndConfirm(password = 'secret') {
    const field = dialog()!.querySelector<HTMLInputElement>('input[type="password"]')!;
    fireEvent.change(field, { target: { value: password } });
    pass();
    await press(buttonIn(dialog(), E.confirm));
  }

  it('stands in a «Сеанси» card, whose outline button opens the confirmation', async () => {
    const { main } = await open();
    const card = [...main().querySelectorAll('section, div')].find(
      (c) => text(c).startsWith('Сеанси') && buttonIn(c, E.open),
    );
    expect(card, 'no «Сеанси» card holds «Вийти всюди…»').toBeDefined();
    expect(text(card!)).toContain('Вийти на всіх пристроях');
    expect(dialog()).toBeNull();
    await press(buttonIn(main(), E.open));
    expect(text(dialog()!)).toContain(E.confirmTitle);
    expect(text(dialog()!)).toContain(E.confirmBody);
    // At and above md the drawn order, «Скасувати» then «Продовжити».
    expect([...dialog()!.querySelectorAll('button')].map(text)).toEqual([E.cancel, E.proceed]);
  });

  it('closes on «Скасувати» and sends nothing', async () => {
    const { main } = await open();
    await press(buttonIn(main(), E.open));
    await press(buttonIn(dialog(), E.cancel));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(api.everywhereSent).toEqual([]);
  });

  // `motion.md` § Signed, E2, reaching re-authentication's steps (`open-values-shell-controls.md`).
  it('fades the confirmation out through the exit as the first state takes its place', async () => {
    const { exits, restore } = recordExits();
    try {
      await toTheStep();
      expect(exits).toHaveLength(1);
      expect(exits[0]).toContain(E.confirmTitle);
      expect(text(dialog()!)).toContain(E.title);
      expect(dialog()!.querySelector('.animate-in')).toBeNull();
    } finally {
      restore();
    }
  });

  it('swaps to the first state: the address shown, the check, its heading focused', async () => {
    await toTheStep();
    const panel = dialog()!;
    expect(text(panel)).toContain(E.title);
    expect(text(panel)).toContain(E.lead);
    expect(text(panel)).toContain(ME_EMAIL);
    expect(panel.querySelector('[data-bot-check]')).not.toBeNull();
    expect(check.props?.action).toBe('sign-in');
    expect(document.activeElement?.textContent).toBe(E.title);
    expect(signIn.address).not.toHaveBeenCalled();
  });

  it('refuses a press before the check’s token, and sends nothing', async () => {
    await toTheStep();
    await press(buttonIn(dialog(), E.confirm));
    expect(alerts()).toContain(E.pending);
    expect(signIn.address).not.toHaveBeenCalled();
  });

  it('opens the passkey sheet for the account’s own address; cancelled, says so with a retry', async () => {
    let finish!: (outcome: unknown) => void;
    signIn.address.mockImplementation(
      (_: string, __: string, ___: SignInDeps, onPasskey: (email: string) => unknown) => {
        onPasskey(ME_EMAIL);
        return new Promise((resolve) => (finish = resolve));
      },
    );
    await toTheStep();
    pass('t1');
    await press(buttonIn(dialog(), E.confirm));
    expect(signIn.address).toHaveBeenCalledWith(
      ME_EMAIL,
      't1',
      expect.anything(),
      expect.any(Function),
    );
    await waitFor(() => expect(text(dialog()!)).toContain(E.passkeyTitle));
    expect(buttonIn(dialog(), E.usePassword)).toBeDefined();
    await act(async () => finish({ kind: 'refused', reason: 'notFinished' }));
    expect(alerts()).toContain(E.notFinished);
    expect(buttonIn(dialog(), E.retry)).toBeDefined();
    await press(buttonIn(dialog(), E.usePassword));
    expect(text(dialog()!)).toContain(E.passwordTitle);
  });

  it('refuses an empty password on its field, sending nothing', async () => {
    await toThePassword();
    await press(buttonIn(dialog(), E.confirm));
    const field = dialog()!.querySelector('input[type="password"]')!;
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(text(dialog()!)).toContain(E.missing);
    expect(signIn.password).not.toHaveBeenCalled();
  });

  it.each([
    ['wrong', E.wrong],
    ['tooMany', E.tooMany],
  ] as const)('says a %s refusal under the row, the password kept', async (reason, sentence) => {
    await toThePassword();
    signIn.password.mockResolvedValue({ kind: 'refused', reason });
    await typeAndConfirm('kept');
    expect(signIn.password).toHaveBeenCalledWith(ME_EMAIL, 'kept', 'token', expect.anything());
    await waitFor(() => expect(alerts()).toContain(sentence));
    expect(dialog()!.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe('kept');
    expect(api.everywhereSent).toEqual([]);
  });

  // Wave 41 in the dialog: the password answers the first state's session, and the widget enters
  // the body's slot only once none is held (signed-out.md § Wave 41, step 3).
  describe('on the first state’s session', () => {
    const SESSION = { session: 'select-session', username: ME_EMAIL };
    const widget = () => dialog()!.querySelector('[data-bot-check]');
    const field = () => dialog()!.querySelector<HTMLInputElement>('input[type="password"]')!;
    async function toTheHeldPassword() {
      signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL, held: SESSION });
      await toTheStep();
      pass();
      await press(buttonIn(dialog(), E.confirm));
      await waitFor(() => expect(text(dialog()!)).toContain(E.passwordTitle));
    }
    const typeOnly = async (password: string) => {
      fireEvent.change(field(), { target: { value: password } });
      await press(buttonIn(dialog(), E.confirm));
    };

    it('shows no widget, and answers the held session at the press with no token', async () => {
      await toTheHeldPassword();
      expect(widget()).toBeNull();
      signIn.password.mockResolvedValue({ kind: 'refused', reason: 'tooMany' });
      await typeOnly('kept');
      expect(signIn.password).toHaveBeenCalledWith(ME_EMAIL, 'kept', SESSION, expect.anything());
      expect(signIn.address).toHaveBeenCalledTimes(1);
    });

    // The slot opens only once no session is held: never under a proof that succeeded.
    it('opens no slot while the action runs on a password the held session proved', async () => {
      await toTheHeldPassword();
      signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
      const release = hold('/auth/sign-out/global');
      await typeOnly('kept');
      await waitFor(() => expect(buttonIn(dialog(), E.busy)).toBeDefined());
      expect(widget()).toBeNull();
      release();
      await waitFor(() => expect(dialog()).toBeNull());
    });

    // Nothing reached Cognito, so the session is still the one to answer.
    it('keeps the held session through an offline refusal', async () => {
      await toTheHeldPassword();
      signIn.password.mockResolvedValueOnce({ kind: 'refused', reason: 'offline' });
      await typeOnly('kept');
      await waitFor(() => expect(signIn.password).toHaveBeenCalledTimes(1));
      expect(widget()).toBeNull();
      signIn.password.mockResolvedValueOnce({ kind: 'refused', reason: 'wrong' });
      await press(buttonIn(dialog(), E.confirm));
      await waitFor(() => expect(signIn.password).toHaveBeenCalledTimes(2));
      expect(signIn.password.mock.calls[1]?.[2]).toEqual(SESSION);
    });

    it('takes its widget after a refused password, and the next press starts on its token', async () => {
      await toTheHeldPassword();
      signIn.password.mockResolvedValue({ kind: 'refused', reason: 'wrong' });
      await typeOnly('kept');
      await waitFor(() => expect(alerts()).toContain(E.wrong));
      expect(widget()).not.toBeNull();
      expect(field().value).toBe('kept');

      await press(buttonIn(dialog(), E.confirm));
      expect(signIn.password).toHaveBeenCalledTimes(1);
      pass('fresh-token');
      await waitFor(() => expect(signIn.password).toHaveBeenCalledTimes(2));
      expect(signIn.password.mock.calls[1]?.slice(0, 3)).toEqual([ME_EMAIL, 'kept', 'fresh-token']);
    });

    it('keeps «Перевіряємо…» through an expired session, and starts afresh on the widget’s token', async () => {
      await toTheHeldPassword();
      signIn.password.mockResolvedValueOnce({ kind: 'stale' });
      await typeOnly('kept');
      await waitFor(() => expect(widget()).not.toBeNull());
      expect(buttonIn(dialog(), E.checking)?.getAttribute('aria-disabled')).toBe('true');
      expect(alerts()).toEqual([]);
      expect(field().value).toBe('kept');

      signIn.password.mockResolvedValueOnce({ kind: 'refused', reason: 'wrong' });
      pass('fresh-token');
      await waitFor(() => expect(signIn.password).toHaveBeenCalledTimes(2));
      expect(signIn.password.mock.calls[1]?.slice(0, 3)).toEqual([ME_EMAIL, 'kept', 'fresh-token']);
      expect(signIn.address).toHaveBeenCalledTimes(1);
    });
  });

  // RFC 9470 §3: the client repeats the request with the fresh sign-in; no second press.
  it('signs out everywhere at once once the password proves it, and lands signed out', async () => {
    const view = await toThePassword();
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const release = hold('/auth/sign-out/global');
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), E.busy)).toBeDefined());
    const confirm = buttonIn(dialog(), E.busy);
    expect(confirm, '«Підтвердити» does not read «Виходимо…»').toBeDefined();
    // Busy without `disabled`, which would drop focus to the page.
    expect(confirm!.disabled).toBe(false);
    expect(confirm!.getAttribute('aria-disabled')).toBe('true');
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    expect(buttonIn(dialog(), E.cancel)!.getAttribute('aria-disabled')).toBe('true');
    // A sent sign-out cannot be recalled: Escape is inert while it runs.
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    expect(dialog()).not.toBeNull();
    release();
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
    // Arrived as a sign-out: `/sign-in` says so, and uses the entry's state up.
    await waitFor(() => expect(text(view.view.container)).toContain(uk.auth.signedOut));
    expect(api.everywhereSent).toEqual([{ sub: ME_USER_ID }]);
    expect(session.status()).toBe('signedOut');
  });

  it('runs the action at once after a passkey, the status in the lead’s line', async () => {
    signIn.address.mockImplementation(
      async (_: string, __: string, ___: SignInDeps, onPasskey: (email: string) => unknown) => {
        onPasskey(ME_EMAIL);
        return { kind: 'signedIn', offerPasskey: false };
      },
    );
    const release = hold('/auth/sign-out/global');
    const view = await toTheStep();
    pass();
    await press(buttonIn(dialog(), E.confirm));
    await waitFor(() => expect(statuses()).toContain(E.busy));
    expect(buttonIn(dialog(), E.usePassword)!.getAttribute('aria-disabled')).toBe('true');
    release();
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
  });

  // GOOGLE ON: this device leaves through Cognito's logout, the only way its session cookie goes.
  it('leaves through Cognito’s logout when the answer names one', async () => {
    api.logout = LOGOUT;
    leaving.site = SITE;
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const view = await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(leaving.to).toHaveLength(1));
    const url = new URL(leaving.to[0]!);
    expect(`${url.origin}${url.pathname}`).toBe('https://auth.dev.quirenote.com/logout');
    expect(url.searchParams.get('logout_uri')).toBe(`${SITE}/sign-in`);
    expect(view.router.state.location.pathname).toBe('/profile');
  });

  it('lands signed out when the session was already over here', async () => {
    api.everywhere = ['endedHere'];
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const view = await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
    expect(session.status()).toBe('signedOut');
  });

  // A SESSION OVER HERE WHILE GOOGLE IS ON leaves through Cognito's logout, as every sign-out does.
  it('leaves through Cognito’s logout when a session over here names one', async () => {
    api.everywhere = ['endedHere'];
    api.logout = LOGOUT;
    leaving.site = SITE;
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(leaving.to).toHaveLength(1));
    const url = new URL(leaving.to[0]!);
    expect(`${url.origin}${url.pathname}`).toBe('https://auth.dev.quirenote.com/logout');
    expect(url.searchParams.get('logout_uri')).toBe(`${SITE}/sign-in`);
    expect(session.status()).toBe('signedOut');
  });

  // The session ended while the dialog waited, its cookie gone: one check says so.
  it('lands signed out after a plain refusal whose check finds nobody signed in', async () => {
    api.everywhere = ['cookieGone'];
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const view = await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
    expect(session.status()).toBe('signedOut');
  });

  // Back from Cognito's logout the page may be restored as it left, signed out: the dialog goes.
  it('closes on a back/forward restore once the page had set out', async () => {
    api.logout = LOGOUT;
    leaving.site = SITE;
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const added = vi.spyOn(globalThis, 'addEventListener');
    const pageshows = () => added.mock.calls.filter(([type]) => type === 'pageshow').length;
    try {
      await toThePassword();
      const before = pageshows();
      await typeAndConfirm();
      await waitFor(() => expect(leaving.to).toHaveLength(1));
      // The dialog listens anew from an effect once the page has set out; a restore before that
      // finds the listener of a page still here.
      await waitFor(() => expect(pageshows()).toBeGreaterThan(before));
      const restored = new Event('pageshow');
      Object.defineProperty(restored, 'persisted', { value: true });
      act(() => void window.dispatchEvent(restored));
      await waitFor(() => expect(dialog()).toBeNull());
    } finally {
      added.mockRestore();
    }
  });

  // A back/forward restore of a page still signed in keeps the dialog and its proof.
  it('stays open through a back/forward restore while nothing has left', async () => {
    api.everywhere = ['failed'];
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), E.action)).toBeDefined());
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    act(() => void window.dispatchEvent(restored));
    await wait(50);
    expect(dialog()).not.toBeNull();
  });

  // A FAILED ACTION KEEPS THE PROOF: the confirmed state, and «Вийти всюди» retries it.
  it('lands a failed action on the confirmed state, whose press retries it', async () => {
    api.everywhere = ['failed'];
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const view = await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(text(dialog()!)).toContain(E.confirmedTitle));
    expect(text(dialog()!)).toContain(E.confirmedLead);
    expect(alerts()).toContain(E.failed);
    expect(session.status()).toBe('signedIn');
    await press(buttonIn(dialog(), E.action));
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
    expect(api.everywhereSent).toHaveLength(2);
    expect(signIn.password).toHaveBeenCalledTimes(1);
  });

  // A press the server refuses as too old returns to the first state, said as a status.
  it('returns to the first state when the sign-in is too old', async () => {
    api.everywhere = ['failed', 'tooOld'];
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), E.action)).toBeDefined());
    await press(buttonIn(dialog(), E.action));
    await waitFor(() => expect(statuses()).toContain(E.expired));
    expect(text(dialog()!)).toContain(E.title);
    expect(text(dialog()!)).toContain(E.lead);
    expect(session.status()).toBe('signedIn');
  });

  // A STOP while Cognito's logout loads leaves the page here, signed out: the dialog can go.
  it('lets go once the page that set out for the logout stays', async () => {
    api.logout = LOGOUT;
    leaving.site = SITE;
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const navigation = new EventTarget();
    const added = vi.spyOn(navigation, 'addEventListener');
    vi.stubGlobal('navigation', navigation);
    try {
      await toThePassword();
      await typeAndConfirm();
      await waitFor(() => expect(leaving.to).toHaveLength(1));
      expect(dialog()).not.toBeNull();
      // The dialog listens from an effect once the page has set out, after the leave was recorded.
      await waitFor(() =>
        expect(added).toHaveBeenCalledWith('navigateerror', expect.any(Function)),
      );
      act(() => void navigation.dispatchEvent(new Event('navigateerror')));
      await waitFor(() => expect(dialog()).toBeNull());
    } finally {
      vi.stubGlobal('navigation', undefined);
    }
  });

  // No Navigation API to say so: Escape is the way out once nothing is left to send.
  it('closes on Escape once the sign-out has finished and the page has not left', async () => {
    api.logout = LOGOUT;
    leaving.site = SITE;
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(leaving.to).toHaveLength(1));
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    await waitFor(() => expect(dialog()).toBeNull());
  });

  // A touch screen has no Escape: once nothing is left to send, «Скасувати» is the way out.
  it('frees «Скасувати» once the page has set out', async () => {
    api.logout = LOGOUT;
    leaving.site = SITE;
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(leaving.to).toHaveLength(1));
    const cancel = buttonIn(dialog(), E.cancel)!;
    expect(cancel.getAttribute('aria-disabled')).not.toBe('true');
    await press(cancel);
    await waitFor(() => expect(dialog()).toBeNull());
  });

  // Another account ends the run too: the proof still out lands nowhere.
  it('ends a proof still out when the tab’s account changes', async () => {
    let finish!: (outcome: unknown) => void;
    await toThePassword();
    signIn.password.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await typeAndConfirm();
    api.account = { sub: 'another-account', email: 'b@example.com', authAge: 0 };
    await act(async () => void (await session.respond({})));
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => finish({ kind: 'signedIn', offerPasskey: false }));
    await wait(50);
    expect(api.everywhereSent).toEqual([]);
  });

  // Focus stays on the pressed button; the heading takes it only when a step arrives.
  it('keeps focus on «Підтвердити» pressed after a too-old return', async () => {
    api.everywhere = ['failed', 'tooOld'];
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), E.action)).toBeDefined());
    await press(buttonIn(dialog(), E.action));
    await waitFor(() => expect(statuses()).toContain(E.expired));
    signIn.address.mockImplementation(() => new Promise(() => {}));
    pass();
    await press(buttonIn(dialog(), E.confirm));
    expect(document.activeElement?.textContent).toBe(E.checking);
  });

  // THE PROOF WAS ONE ACCOUNT'S: another one in this tab ends the dialog, so its retry cannot
  // sign the other out everywhere.
  it('closes when the tab’s account changes, and sends nothing for the new one', async () => {
    api.everywhere = ['failed'];
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    await toThePassword();
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), E.action)).toBeDefined());
    api.account = { sub: 'another-account', email: 'b@example.com', authAge: 0 };
    await act(async () => void (await session.respond({})));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(api.everywhereSent).toEqual([{ sub: ME_USER_ID }]);
  });

  // A start that answers after the dialog closed opens no sheet over the page it left.
  it('opens no passkey sheet for a start that answers after the dialog closed', async () => {
    let answer!: () => void;
    const opened: unknown[] = [];
    signIn.address.mockImplementation(
      (_: string, __: string, ___: SignInDeps, onPasskey: (email: string) => unknown) =>
        new Promise((resolve) => {
          answer = () => {
            opened.push(onPasskey(ME_EMAIL));
            resolve({ kind: 'refused', reason: 'notFinished' });
          };
        }),
    );
    await toTheStep();
    pass();
    await press(buttonIn(dialog(), E.confirm));
    await press(buttonIn(dialog(), E.cancel));
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => answer());
    expect(opened).toEqual([false]);
  });

  // «Скасувати» stays live while a proof is checked; a late answer lands nowhere.
  it('closes while a proof is checked, and the late answer sends nothing', async () => {
    let finish!: (outcome: unknown) => void;
    await toThePassword();
    signIn.password.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await typeAndConfirm();
    expect(buttonIn(dialog(), E.checking)).toBeDefined();
    const cancel = buttonIn(dialog(), E.cancel)!;
    expect(cancel.getAttribute('aria-disabled')).not.toBe('true');
    await press(cancel);
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => finish({ kind: 'signedIn', offerPasskey: false }));
    await wait(50);
    expect(api.everywhereSent).toEqual([]);
  });

  // AN ACCOUNT WITH NO PASSWORD proves it through Google: alone, or beside its passkey.
  describe('through Google', () => {
    const G = {
      google: 'Продовжити з Google',
      completing: 'Завершуємо підтвердження через Google.',
      failed: 'Підтвердження через Google не завершено.',
      reminder: 'Залишилася 1 хвилина.',
    };
    // A code is redeemed once per page, whoever asks: each return brings its own.
    let codes = 0;
    const callback = () => `/auth/callback?code=c${++codes}&state=s`;
    const timer = () => dialog()?.querySelector('[role="timer"]');
    const onlyGoogle = () => {
      google.on = true;
      api.googleLinked = true;
      api.passwordSet = false;
    };
    /** Back from Google in this tab, its sign-in `ago` seconds old. */
    async function back(ago = 0, path = callback()) {
      onlyGoogle();
      api.account = { ...api.account, authAge: ago };
      carryReauthentication(sessionStorage);
      const view = mount(path);
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/profile'));
      await waitFor(() => expect(dialog()).not.toBeNull());
      return view;
    }

    for (const passkeys of [[], 'google'] satisfies FakeApi['passkeys'][]) {
      it(`offers Google alone, with no check, when the list is ${JSON.stringify(passkeys)}`, async () => {
        onlyGoogle();
        api.passkeys = passkeys;
        await toTheStep();
        const panel = dialog()!;
        expect(text(panel)).toContain(E.title);
        expect(text(panel)).toContain(ME_EMAIL);
        expect(buttonIn(panel, G.google)).toBeDefined();
        expect(buttonIn(panel, E.confirm)).toBeUndefined();
        expect(panel.querySelector('[data-bot-check]')).toBeNull();
      });
    }

    it('leaves for Google naming the account, this tab marked, «Скасувати» busy', async () => {
      onlyGoogle();
      await toTheStep();
      await press(buttonIn(dialog(), G.google));
      await waitFor(() => expect(leaving.google).toHaveLength(1));
      expect(api.googleBegun).toEqual([{ sub: ME_USER_ID }]);
      expect(reauthenticationFor(sessionStorage)).toBe('signOutEverywhere');
      expect(buttonIn(dialog(), E.cancel)?.getAttribute('aria-disabled')).toBe('true');
      expect(buttonIn(dialog(), G.google)?.getAttribute('aria-disabled')).toBe('true');
    });

    it('offers Google, not the password, beside a passkey of an account with none', async () => {
      onlyGoogle();
      api.passkeys = [{ id: 'dW5uYW1lZA', name: '', createdAt: '2026-07-01' }];
      signIn.address.mockImplementation(
        (_: string, __: string, ___: SignInDeps, onPasskey: (email: string) => unknown) => {
          onPasskey(ME_EMAIL);
          return new Promise(() => {});
        },
      );
      await toTheStep();
      expect(dialog()!.querySelector('[data-bot-check]')).not.toBeNull();
      pass();
      await press(buttonIn(dialog(), E.confirm));
      await waitFor(() => expect(text(dialog()!)).toContain(E.passkeyTitle));
      expect(buttonIn(dialog(), E.usePassword)).toBeUndefined();
      await press(buttonIn(dialog(), G.google));
      await waitFor(() => expect(leaving.google).toHaveLength(1));
      expect(api.googleBegun).toEqual([{ sub: ME_USER_ID }]);
    });

    it('holds the callback card while the code is redeemed, saying what it finishes', async () => {
      onlyGoogle();
      carryReauthentication(sessionStorage);
      const release = hold('/auth/google/complete');
      const view = mount(callback());
      // Still held a moment on, not only as first drawn.
      await wait(50);
      expect(text(view.view.container)).toContain(E.checking);
      expect(text(view.view.container)).toContain(G.completing);
      expect(view.router.state.location.pathname).toBe('/auth/callback');
      release();
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/profile'));
    });

    // Back on /profile the step is confirmed, and nothing runs without the press.
    it('comes back to the confirmed state, and signs out only on the press', async () => {
      const view = await back();
      await waitFor(() => expect(text(dialog()!)).toContain(E.confirmedTitle));
      expect(text(dialog()!)).toContain(E.confirmedLead);
      expect(document.activeElement?.textContent).toBe(E.confirmedTitle);
      expect(reauthenticationFor(sessionStorage)).toBeUndefined();
      await wait(50);
      expect(api.everywhereSent).toEqual([]);
      await press(buttonIn(dialog(), E.action));
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
      expect(api.everywhereSent).toEqual([{ sub: ME_USER_ID }]);
    });

    it('uses up its arrival, so a reload of /profile opens nothing', async () => {
      const first = await back();
      expect(first.router.state.location.state).toBeNull();
      cleanup();
      await open('/profile');
      await wait(50);
      expect(dialog()).toBeNull();
      expect(api.everywhereSent).toEqual([]);
    });

    it('reads a callback this tab did not begin as a sign-in’s, and opens nothing', async () => {
      onlyGoogle();
      const view = mount(callback());
      await waitFor(() => expect(view.router.state.location.pathname).not.toBe('/auth/callback'));
      expect(view.router.state.location.pathname).not.toBe('/profile');
      expect(dialog()).toBeNull();
      expect(api.everywhereSent).toEqual([]);
    });

    for (const [name, refuse, path] of [
      ['a refused code', () => (api.googleComplete = 'refused'), callback],
      ['another account', () => (api.googleComplete = 'anotherAccount'), callback],
      ['a cancel at Google', () => undefined, () => '/auth/callback?error=access_denied&state=s'],
    ] as const) {
      it(`returns to the first state after ${name}, said, with no trip through logout`, async () => {
        refuse();
        leaving.site = SITE;
        api.logout = LOGOUT;
        await back(0, path());
        await waitFor(() => expect(alerts()).toContain(G.failed));
        expect(text(dialog()!)).toContain(E.title);
        expect(buttonIn(dialog(), G.google)).toBeDefined();
        expect(leaving.to).toEqual([]);
        expect(reauthenticationFor(sessionStorage)).toBeUndefined();
        expect(session.status()).toBe('signedIn');
      });
    }

    // The time left: whole minutes rounded up, seconds from 60, one reminder; the expired sentence
    // at zero.
    it('counts the window from the sign-in, then returns to the first state at zero', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
      await back(30);
      // The window the dialog counts: the session's sign-in in this device's clock, 30 s back.
      expect(Math.abs(Date.now() / 1000 - 30 - session.authTime()!)).toBeLessThan(5);
      const until = (session.authTime()! + 300) * 1000;
      // To a moment `ms` before the window closes, half a second off any change of figure, so the
      // real time the clock also advances by cannot cross one.
      const to = (ms: number) =>
        act(async () => void vi.advanceTimersByTime(until - ms - Date.now()));
      await waitFor(() => expect(text(timer()!)).toBe('Залишилося 5\u00a0хв'));
      expect(statuses()).not.toContain(G.reminder);
      await to(240_500);
      expect(text(timer()!)).toBe('Залишилося 5\u00a0хв');
      await to(239_500);
      expect(text(timer()!)).toBe('Залишилося 4\u00a0хв');
      await to(60_500);
      expect(text(timer()!)).toBe('Залишилося 2\u00a0хв');
      expect(statuses()).not.toContain(G.reminder);
      await to(59_500);
      expect(text(timer()!)).toBe('Залишилося 60\u00a0с');
      expect(statuses()).toContain(G.reminder);
      await to(39_500);
      expect(text(timer()!)).toBe('Залишилося 40\u00a0с');
      await to(-500);
      expect(statuses()).toContain(E.expired);
      expect(document.activeElement?.textContent).toBe(E.expired);
      expect(text(dialog()!)).toContain(E.title);
      expect(buttonIn(dialog(), G.google)).toBeDefined();
      expect(timer()).toBeFalsy();
      expect(api.everywhereSent).toEqual([]);
    });

    // A window that ran out while the action was out is said once the action answers.
    it('returns to the first state when the window ran out during a failed action', async () => {
      await back(298);
      api.everywhere = ['failed'];
      const release = hold('/auth/sign-out/global');
      await press(buttonIn(dialog(), E.action));
      await wait(2500);
      release();
      await waitFor(() => expect(statuses()).toContain(E.expired));
      expect(text(dialog()!)).toContain(E.title);
    });

    // One sentence at a time: a press leaves the expired one behind, as «Підтвердити» does.
    it('drops the expired sentence once Google is pressed again', async () => {
      await back();
      api.everywhere = ['tooOld'];
      await press(buttonIn(dialog(), E.action));
      await waitFor(() => expect(statuses()).toContain(E.expired));
      failing.add('/auth/google/begin');
      await press(buttonIn(dialog(), G.google));
      await waitFor(() => expect(alerts()).toContain(G.failed));
      expect(statuses()).not.toContain(E.expired);
    });

    // A STOP before Google's page loads leaves this one here: nothing is bound for Google.
    it('lets go once a trip to Google is halted', async () => {
      const navigation = new EventTarget();
      const added = vi.spyOn(navigation, 'addEventListener');
      vi.stubGlobal('navigation', navigation);
      try {
        onlyGoogle();
        await toTheStep();
        await press(buttonIn(dialog(), G.google));
        await waitFor(() => expect(leaving.google).toHaveLength(1));
        // The dialog listens from an effect once it is bound for Google.
        await waitFor(() =>
          expect(added).toHaveBeenCalledWith('navigateerror', expect.any(Function)),
        );
        act(() => void navigation.dispatchEvent(new Event('navigateerror')));
        await waitFor(() =>
          expect(buttonIn(dialog(), E.cancel)?.getAttribute('aria-disabled')).toBeNull(),
        );
        expect(buttonIn(dialog(), G.google)?.getAttribute('aria-disabled')).toBeNull();
        expect(reauthenticationFor(sessionStorage)).toBeUndefined();
      } finally {
        vi.stubGlobal('navigation', undefined);
      }
    });

    // A trip abandoned by a reload ends there: a later callback in the tab is a sign-in's.
    it('forgets a mark the tab still carries when /profile loads', async () => {
      carryReauthentication(sessionStorage);
      await open('/profile');
      expect(reauthenticationFor(sessionStorage)).toBeUndefined();
    });

    // A region in place before its words, so the reminder is announced however late the step lands.
    it('inserts the reminder’s region empty, then fills it', async () => {
      // Each mutation that adds the reminder's words into a region already in the document.
      const filledInPlace: string[] = [];
      const seen = new MutationObserver((records) => {
        for (const record of records) {
          const region = record.target;
          if (!(region instanceof Element) || region.getAttribute('role') !== 'status') continue;
          for (const node of record.addedNodes) {
            if (node.textContent === G.reminder) filledInPlace.push(node.textContent);
          }
        }
      });
      seen.observe(document.body, { childList: true, subtree: true });
      try {
        await back(250);
        await waitFor(() => expect(statuses()).toContain(G.reminder));
        expect(filledInPlace).toEqual([G.reminder]);
      } finally {
        seen.disconnect();
      }
    });

    it('shows the time left on a failed action too, whichever proof came before it', async () => {
      // The proof is mocked, so the session's own sign-in, a moment old, carries the time.
      api.everywhere = ['failed'];
      signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
      await toThePassword();
      await typeAndConfirm();
      await waitFor(() => expect(alerts()).toContain(E.failed));
      expect(text(timer()!)).toBe('Залишилося 5\u00a0хв');
    });
  });
});

// «Видалити обліковий запис», the copy character for character. The day a 30-day deletion
// promises is the device's, the press on 30.10.2026 in Kyiv.
describe('deleting the account', () => {
  const D = {
    section: 'Видалення',
    title: 'Видалити обліковий запис',
    helper: 'Разом з ним видаляються портфель і способи входу. Спершу підтвердьте, що це ви.',
    open: 'Видалити обліковий запис…',
    superAdmin: 'Єдиного суперадміністратора видалити не можна.',
    confirmTitle: 'Видалити обліковий запис?',
    body: 'Видаляться портфель — активи, транзакції й ціни, які ви вводили, — і способи входу: пароль, ключі доступу, вхід через Google. З резервних копій бази дані зникнуть протягом 35 днів після видалення. Копію даних можна завантажити в Налаштуваннях.',
    nowMeans: '«Видалити одразу» — скасувати буде неможливо.',
    laterMeans:
      '«Видалити через 30 днів» — до кінця 29.11.2026 видалення можна скасувати: увійдіть і натисніть «Скасувати видалення».',
    typeToConfirm: `Введіть ${ME_EMAIL} для підтвердження`,
    now: 'Видалити одразу',
    later: 'Видалити через 30 днів',
    cancel: 'Скасувати',
    title2: 'Підтвердьте, що це ви',
    lead: 'Перш ніж видалити обліковий запис, підтвердьте вхід.',
    confirm: 'Підтвердити',
    passwordTitle: 'Введіть пароль',
    confirmedTitle: 'Ви підтвердили, що це ви',
    confirmedNow: 'Тепер можна видалити обліковий запис.',
    confirmedLater: 'Тепер можна запланувати видалення після 29.11.2026.',
    actionNow: 'Видалити обліковий запис',
    actionLater: 'Запланувати видалення',
    busyNow: 'Видаляємо…',
    busyLater: 'Плануємо видалення…',
    failedNow: 'Не вдалося видалити обліковий запис. Спробуйте ще раз.',
    failedLater: 'Не вдалося запланувати видалення. Спробуйте ще раз.',
    deleted: 'Обліковий запис видалено.',
    scheduled: (date: string) =>
      `Обліковий запис буде видалено після ${date}. Щоб скасувати, увійдіть до кінця цього дня й натисніть «Скасувати видалення».`,
    expired: 'Час на підтвердження минув. Підтвердьте ще раз.',
    google: 'Продовжити з Google',
  };
  const LOGOUT = 'https://auth.dev.quirenote.com/logout?client_id=c';
  const SITE = 'https://dev.quirenote.com';

  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
  const buttonIn = (root: ParentNode | null, name: string) =>
    [...(root?.querySelectorAll('button') ?? [])].find((b) => text(b) === name);
  const press = async (el: HTMLElement | undefined) => {
    expect(el, 'nothing to press').toBeDefined();
    el!.focus();
    await act(async () => void fireEvent.click(el!));
  };
  const pass = (token = 'token') => act(() => check.props!.onToken(token));
  const alerts = () => [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])].map(text);
  const field = () => dialog()!.querySelector<HTMLInputElement>('input:not([type="password"])')!;
  /** What the panel shows, without the words only a screen reader hears. */
  const visible = (el: Element) => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll('.sr-only').forEach((n) => n.remove());
    return text(copy);
  };
  const landed = (view: { view: { container: HTMLElement } }, line: string) =>
    waitFor(() => expect(text(view.view.container)).toContain(line));

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-10-30T09:00:00Z'),
      shouldAdvanceTime: true,
    });
  });

  async function toTheConfirmation() {
    const view = await open();
    await press(buttonIn(view.main(), D.open));
    return view;
  }
  /** The confirmation armed and one timing pressed, answered with no passkey: the password step. */
  async function toThePassword(timing: string) {
    signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL });
    const view = await toTheConfirmation();
    fireEvent.change(field(), { target: { value: ME_EMAIL } });
    await press(buttonIn(dialog(), timing));
    pass();
    await press(buttonIn(dialog(), D.confirm));
    await waitFor(() => expect(text(dialog()!)).toContain(D.passwordTitle));
    return view;
  }
  async function typeAndConfirm(password = 'secret') {
    signIn.password.mockResolvedValue({ kind: 'signedIn', offerPasskey: false });
    const input = dialog()!.querySelector<HTMLInputElement>('input[type="password"]')!;
    fireEvent.change(input, { target: { value: password } });
    pass();
    await press(buttonIn(dialog(), D.confirm));
  }

  it('stands last, in a «Видалення» card, whose outline button opens the confirmation', async () => {
    const { main } = await open();
    const page = text(main());
    expect(page.indexOf(D.section)).toBeGreaterThan(page.indexOf(p.sections.signIn));
    const card = [...main().querySelectorAll('div')].find(
      (c) => text(c).startsWith(D.section) && buttonIn(c, D.open),
    );
    expect(card, 'no «Видалення» card holds the trigger').toBeDefined();
    expect(text(card!)).toContain(D.title);
    expect(text(card!)).toContain(D.helper);
    expect(dialog()).toBeNull();
  });

  // The only super-admin is refused before any press, with no trigger.
  it('refuses the only super-admin in the card, with no button', async () => {
    api.role = 'super_admin';
    api.soleSuperAdmin = true;
    const { main } = await open();
    expect(text(main())).toContain(D.superAdmin);
    expect(text(main())).not.toContain(D.helper);
    expect(buttonIn(main(), D.open)).toBeUndefined();
  });

  it('offers it to a super-admin who is not the only one', async () => {
    api.role = 'super_admin';
    const { main } = await open();
    expect(buttonIn(main(), D.open)).toBeDefined();
  });

  // The address arms both timings, as typed whatever its case and edge spaces.
  it('opens with focus in the field, both timings unarmed until the address is typed', async () => {
    await toTheConfirmation();
    const panel = dialog()!;
    for (const line of [D.confirmTitle, D.body, D.nowMeans, D.laterMeans, D.typeToConfirm]) {
      expect(visible(panel)).toContain(line);
    }
    const link = [...panel.querySelectorAll('a')].find((a) => text(a).startsWith('Налаштуваннях'));
    expect(link?.getAttribute('href')).toBe('/settings');
    expect(document.activeElement).toBe(field());
    expect([...panel.querySelectorAll('button')].map(text)).toEqual([D.now, D.later, D.cancel]);
    expect(buttonIn(panel, D.now)!.disabled).toBe(true);
    expect(buttonIn(panel, D.later)!.disabled).toBe(true);
    fireEvent.change(field(), { target: { value: ME_EMAIL.slice(1) } });
    expect(buttonIn(panel, D.now)!.disabled).toBe(true);
    fireEvent.change(field(), { target: { value: `  ${ME_EMAIL.toUpperCase()} ` } });
    expect(buttonIn(panel, D.now)!.disabled).toBe(false);
    expect(buttonIn(panel, D.later)!.disabled).toBe(false);
  });

  it('closes on «Скасувати» and on Escape, sending nothing', async () => {
    const { main } = await toTheConfirmation();
    await press(buttonIn(dialog(), D.cancel));
    await waitFor(() => expect(dialog()).toBeNull());
    await press(buttonIn(main(), D.open));
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(api.deletionSent).toEqual([]);
  });

  // Either timing reaches the same step, with deletion's own lead.
  it.each([D.now, D.later])('swaps «%s» to the re-authentication step', async (timing) => {
    await toTheConfirmation();
    fireEvent.change(field(), { target: { value: ME_EMAIL } });
    await press(buttonIn(dialog(), timing));
    expect(text(dialog()!)).toContain(D.title2);
    expect(text(dialog()!)).toContain(D.lead);
    expect(dialog()!.querySelector('[data-bot-check]')).not.toBeNull();
    expect(api.deletionSent).toEqual([]);
  });

  // RFC 9470 §3: the proof runs the deletion at once; the landing says what became of it.
  it('deletes at once once the password proves it, and lands saying so', async () => {
    const view = await toThePassword(D.now);
    const release = hold('/me/deletion');
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), D.busyNow)).toBeDefined());
    expect(buttonIn(dialog(), D.busyNow)!.getAttribute('aria-disabled')).toBe('true');
    // A sent deletion cannot be recalled: Escape is inert while it runs.
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    expect(dialog()).not.toBeNull();
    release();
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
    await landed(view, D.deleted);
    expect(api.deletionSent).toEqual([{ timing: 'now' }]);
    expect(session.status()).toBe('signedOut');
  });

  // A read answered in the deletion's window, its rows gone and its identity not yet, is held as an
  // answer; the landing drops it, or it would stand over `/sign-in`, signed out.
  it.each([
    [D.now, D.busyNow, D.deleted],
    [D.later, D.busyLater, D.scheduled('29.11.2026')],
  ])(
    'lands «%s» saying so even when a read met the gate while it ran',
    async (timing, busy, line) => {
      const view = await toThePassword(timing);
      const release = hold('/me/deletion');
      await typeAndConfirm();
      await waitFor(() => expect(buttonIn(dialog(), busy)).toBeDefined());
      act(() => showAnswer({ answer: 'noApplication', email: ME_EMAIL }));
      release();
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
      await landed(view, line);
      expect(text(view.view.container)).not.toContain(uk.auth.noApplication.title);
    },
  );

  // Through Cognito's logout the page sets out from here; a Stop leaves it, and no answer may
  // stand over it saying who is signed in.
  it('drops an answer held while the rows went when it leaves through Cognito’s logout', async () => {
    api.logout = LOGOUT;
    leaving.site = SITE;
    const view = await toThePassword(D.now);
    const release = hold('/me/deletion');
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), D.busyNow)).toBeDefined());
    act(() => showAnswer({ answer: 'noApplication', email: ME_EMAIL }));
    release();
    await waitFor(() => expect(leaving.to).toHaveLength(1));
    await wait(50);
    expect(text(view.view.container)).not.toContain(uk.auth.noApplication.title);
  });

  // A 202 whose day no calendar has is no day to promise.
  it('says a schedule that named no calendar day failed', async () => {
    api.deletionDate = '2026-02-30';
    await toThePassword(D.later);
    await typeAndConfirm();
    await waitFor(() => expect(alerts()).toContain(D.failedLater));
  });

  it('schedules it once the password proves it, the landing naming the stored day', async () => {
    // The landing names the day the API stored, which wins over the device's.
    api.deletionDate = '2026-12-01';
    const view = await toThePassword(D.later);
    const release = hold('/me/deletion');
    await typeAndConfirm();
    await waitFor(() => expect(buttonIn(dialog(), D.busyLater)).toBeDefined());
    release();
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
    await landed(view, D.scheduled('01.12.2026'));
    expect(api.deletionSent).toEqual([{ timing: 'later' }]);
    expect(session.status()).toBe('signedOut');
  });

  // GOOGLE ON: the page leaves through Cognito's logout, the cause carried across it in the tab.
  it.each([
    [D.now, { kind: 'deleted' }],
    [D.later, { kind: 'scheduled', date: '2026-11-29' }],
  ])('leaves «%s» through Cognito’s logout carrying %j', async (timing, cause) => {
    api.logout = LOGOUT;
    leaving.site = SITE;
    const view = await toThePassword(timing);
    await typeAndConfirm();
    await waitFor(() => expect(leaving.to).toHaveLength(1));
    expect(new URL(leaving.to[0]!).searchParams.get('logout_uri')).toBe(`${SITE}/sign-in`);
    expect(leaving.causes).toEqual([cause]);
    expect(view.router.state.location.pathname).toBe('/profile');
  });

  // A failure keeps the proof; the confirmed state's press asks again with no new one.
  it.each([
    [D.now, D.failedNow, D.actionNow, 'now'],
    [D.later, D.failedLater, D.actionLater, 'later'],
  ])(
    'lands a failed «%s» on the confirmed state, whose press asks again',
    async (timing, failed, action, sent) => {
      api.deletions = ['failed'];
      const view = await toThePassword(timing);
      await typeAndConfirm();
      await waitFor(() => expect(alerts()).toContain(failed));
      expect(text(dialog()!)).toContain(D.confirmedTitle);
      await press(buttonIn(dialog(), action));
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
      expect(api.deletionSent).toEqual([{ timing: sent }, { timing: sent }]);
      expect(signIn.password).toHaveBeenCalledTimes(1);
    },
  );

  it('returns a sign-in past its five minutes to the first state, saying so', async () => {
    api.deletions = ['tooOld'];
    await toThePassword(D.now);
    await typeAndConfirm();
    await waitFor(() => expect(text(dialog()!)).toContain(D.expired));
    expect(text(dialog()!)).toContain(D.lead);
    expect(session.status()).toBe('signedIn');
  });

  // The API's refusal stands over the page's read: another super-admin left meanwhile.
  it('says the only super-admin’s refusal, and reads the account again', async () => {
    api.role = 'super_admin';
    api.deletions = ['sole'];
    await toThePassword(D.now);
    const reads = () =>
      api.seen.filter((r) => r.method === 'GET' && r.path === '/me/account').length;
    const before = reads();
    await typeAndConfirm();
    await waitFor(() => expect(alerts()).toContain(D.superAdmin));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(session.status()).toBe('signedIn');
  });

  describe('through Google', () => {
    let codes = 0;
    const callback = () => `/auth/callback?code=d${++codes}&state=s`;
    const onlyGoogle = () => {
      google.on = true;
      api.googleLinked = true;
      api.passwordSet = false;
    };

    it.each([
      [D.now, 'delete:now'],
      [D.later, 'delete:later'],
    ])('leaves for Google from «%s», this tab marked %s', async (timing, mark) => {
      onlyGoogle();
      await toTheConfirmation();
      fireEvent.change(field(), { target: { value: ME_EMAIL } });
      await press(buttonIn(dialog(), timing));
      await press(buttonIn(dialog(), D.google));
      await waitFor(() => expect(leaving.google).toHaveLength(1));
      expect(reauthenticationFor(sessionStorage)).toBe(mark);
    });

    // The card refuses the only super-admin before any press, and a return from Google opens nothing.
    it('opens nothing for the only super-admin back from Google', async () => {
      onlyGoogle();
      api.role = 'super_admin';
      api.soleSuperAdmin = true;
      carryReauthentication(sessionStorage, 'delete:now');
      const view = mount(callback());
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/profile'));
      await waitFor(() => expect(text(view.main())).toContain(D.superAdmin));
      await wait(50);
      expect(dialog()).toBeNull();
      // The return is spent: an account read later that no longer names them opens nothing.
      api.soleSuperAdmin = false;
      await act(() => view.client.invalidateQueries());
      await waitFor(() => expect(text(view.main())).toContain(D.helper));
      await wait(50);
      expect(dialog()).toBeNull();
    });

    // Back on /profile the deletion is confirmed, and nothing runs without the press.
    it.each([
      ['delete:now', D.confirmedNow, D.actionNow, 'now'],
      ['delete:later', D.confirmedLater, D.actionLater, 'later'],
    ] as const)(
      'comes back from %s confirmed, deleting only on the press',
      async (mark, lead, action, sent) => {
        onlyGoogle();
        carryReauthentication(sessionStorage, mark);
        const view = mount(callback());
        await waitFor(() => expect(view.router.state.location.pathname).toBe('/profile'));
        await waitFor(() => expect(text(dialog() ?? document.body)).toContain(D.confirmedTitle));
        expect(text(dialog()!)).toContain(lead);
        await wait(50);
        expect(api.deletionSent).toEqual([]);
        await press(buttonIn(dialog(), action));
        await waitFor(() => expect(view.router.state.location.pathname).toBe('/sign-in'));
        expect(api.deletionSent).toEqual([{ timing: sent }]);
      },
    );
  });
});

// «Пароль» on the «Вхід» card (Wave 57): changed in a dialog with the current one, or, for an account
// that has only signed in with Google, set for the first time, after Google's confirmation past the
// five minutes and straight on the field inside them.
describe('the password', () => {
  const W = {
    title: 'Пароль',
    change: 'Змінити пароль…',
    set: 'Встановити пароль…',
    googleOnly: 'Зараз ви входите через Google. З паролем зможете ввійти й без нього.',
    changeTitle: 'Змінити пароль',
    others: 'Вхід на всіх інших пристроях завершиться.',
    current: 'Поточний пароль',
    next: 'Новий пароль',
    rule: 'Щонайменше 8 символів: велика й мала літери, цифра та символ.',
    cancel: 'Скасувати',
    save: 'Змінити пароль',
    busy: 'Зберігаємо…',
    missing: 'Вкажіть пароль.',
    wrong: 'Неправильний пароль.',
    reused: 'Новий пароль має відрізнятися від поточного.',
    tooMany: 'Забагато спроб. Спробуйте пізніше.',
    offline: 'Не вдалося з’єднатися — перевірте мережу й спробуйте ще раз.',
    failed: 'Не вдалося змінити пароль. Спробуйте ще раз.',
    toast: 'Пароль змінено',
    setTitle: 'Встановіть пароль',
    setSave: 'Встановити пароль',
    setReused: 'Це тимчасовий пароль. Придумайте власний.',
    setFailed: 'Не вдалося встановити пароль. Спробуйте ще раз.',
    setToast: 'Пароль встановлено',
    confirmTitle: 'Підтвердьте, що це ви',
    lead: 'Перш ніж встановити пароль, підтвердьте вхід.',
    google: 'Продовжити з Google',
    googleFailed: 'Підтвердження через Google не завершено.',
    expired: 'Час на підтвердження минув. Підтвердьте ще раз.',
    timeLeft: 'Залишилося 5\u00a0хв',
  };
  const NEW = 'Brand-new-1!';
  const OLD = 'Old-pass-1!';
  const LOGOUT = 'https://auth.dev.quirenote.com/logout?client_id=c';
  const SITE = 'https://dev.quirenote.com';
  const HELD_SIZE = ['h-10', 'rounded-[10px]', 'max-md:h-11', 'max-md:rounded-[11px]'];

  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
  const buttonIn = (root: ParentNode | null | undefined, name: string) =>
    [...(root?.querySelectorAll('button') ?? [])].find((b) => text(b) === name);
  const press = async (el: HTMLElement | undefined) => {
    expect(el, 'nothing to press').toBeDefined();
    el!.focus();
    await act(async () => void fireEvent.click(el!));
  };
  const pass = (token = 'token') => act(() => check.props!.onToken(token));
  const alerts = () => [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])].map(text);
  const statuses = () => [...(dialog()?.querySelectorAll('[role="status"]') ?? [])].map(text);
  const timeLeft = () => {
    const timer = dialog()?.querySelector('[role="timer"]');
    expect(timer, 'no time left is shown').toBeTruthy();
    return text(timer!);
  };
  const following = (before: Node, after: Node) =>
    Boolean(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);
  /** The element that holds exactly this text and no element. */
  const leaf = (root: Element | undefined, label: string) =>
    [...(root?.querySelectorAll('*') ?? [])].find(
      (el) => el.children.length === 0 && text(el) === label,
    );
  /** The «Вхід» card, the first element that opens with its label. */
  const card = (main: Element) =>
    [...main.querySelectorAll<HTMLElement>('div')].find((d) =>
      text(d).startsWith(p.sections.signIn),
    );
  const block = (main: Element) =>
    main.querySelector<HTMLElement>('[data-password-block]') ?? undefined;
  const opener = (main: Element) =>
    main.querySelector<HTMLButtonElement>('[data-password-open]') ?? undefined;
  /** The block's button, which a case that reads it needs to be there. */
  const theOpener = (main: Element) => {
    const button = opener(main);
    expect(button, 'no password button').toBeDefined();
    return button!;
  };
  const currentField = () =>
    dialog()?.querySelector<HTMLInputElement>('input[autocomplete="current-password"]') ?? null;
  const nextField = () =>
    dialog()?.querySelector<HTMLInputElement>('input[autocomplete="new-password"]') ?? null;
  const wordsOf = (ids: string | null | undefined) =>
    (ids ?? '')
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
  const titleText = () =>
    document.getElementById(dialog()?.getAttribute('aria-labelledby') ?? '')?.textContent;
  const describedText = () => wordsOf(dialog()?.getAttribute('aria-describedby'));
  /** What a field says of itself: the words its `aria-describedby` names, its refusal among them. */
  const sayings = (field: Element | null) => wordsOf(field?.getAttribute('aria-describedby'));
  const type = (field: HTMLInputElement | null, value: string) => {
    expect(field, 'no field to type in').not.toBeNull();
    fireEvent.change(field!, { target: { value } });
  };
  const fill = (current: string, next: string) => {
    type(currentField(), current);
    type(nextField(), next);
  };
  /** The form's own submit, as Enter in a field sends it. */
  const submit = async () => {
    const form = dialog()?.querySelector('form');
    expect(form, 'no form in the dialog').toBeTruthy();
    await act(async () => void fireEvent.submit(form!));
  };
  const reads = () => api.seen.filter((r) => r.method === 'GET' && r.path === '/me/account').length;

  /** Signed in `seconds` ago, as the relay's session check says it. */
  const signedAgo = async (seconds: number) => {
    api.account = { ...api.account, authAge: seconds };
    await session.respond({});
  };
  /** An account that has only signed in with Google: Google on and linked, no password. */
  const onlyGoogle = () => {
    google.on = true;
    api.googleLinked = true;
    api.passwordSet = false;
  };

  // `toast.success` is spied on the real module for these cases alone, and put back after each.
  let success: ReturnType<typeof spyOnToast>;
  function spyOnToast() {
    return vi.spyOn(toast, 'success').mockImplementation(() => 0);
  }
  beforeEach(() => {
    success = spyOnToast();
  });
  afterEach(() => success.mockRestore());

  /** What a refusal leaves, once it is on the page: what was typed, the sentence where it belongs,
   *  the mark on the field it names and on no other, and focus on that field. A general one is the
   *  dialog's one alert, under both buttons. */
  async function expectRefused(
    { sentence, field, save }: { sentence: string; field?: 'current' | 'next'; save: string },
    typed: { current?: string; next: string },
  ) {
    const fieldOf = (name: 'current' | 'next' | undefined) =>
      name === 'current' ? currentField() : name === 'next' ? nextField() : null;
    await waitFor(() => {
      if (field) expect(fieldOf(field)?.getAttribute('aria-invalid')).toBe('true');
      else expect(alerts()).toEqual([sentence]);
    });
    if (typed.current !== undefined) expect(currentField()!.value).toBe(typed.current);
    expect(nextField()!.value).toBe(typed.next);
    for (const other of ['current', 'next'] as const) {
      if (other === field) continue;
      expect(fieldOf(other)?.getAttribute('aria-invalid') ?? null, `${other} is marked`).toBeNull();
    }
    if (field) {
      expect(sayings(fieldOf(field))).toContain(sentence);
      await waitFor(() => expect(document.activeElement).toBe(fieldOf(field)));
    } else {
      const alert = dialog()!.querySelector('[role="alert"]')!;
      expect([...document.querySelectorAll('[role="alert"]')]).toEqual([alert]);
      for (const name of [W.cancel, save]) {
        expect(following(buttonIn(dialog(), name)!, alert), `not under «${name}»`).toBe(true);
        expect(buttonIn(dialog(), name)!.getAttribute('aria-disabled')).toBeNull();
      }
    }
    expect(dialog()).not.toBeNull();
    expect(success).not.toHaveBeenCalled();
  }

  describe('the block', () => {
    it('reads «Змінити пароль…» for an account that has a password, with no sentence', async () => {
      const { main } = await open();
      const b = block(main());
      expect(b, 'no password block').toBeDefined();
      expect(leaf(b, W.title), 'no «Пароль» title').toBeDefined();
      expect(buttonIn(b, W.change)).toBe(theOpener(main()));
      expect(text(b!)).not.toContain('Google');
      expect(buttonIn(b, W.set)).toBeUndefined();
      expect(dialog()).toBeNull();
    });

    it('reads «Встановити пароль…» under the sentence about Google for an account with none', async () => {
      onlyGoogle();
      const { main } = await open();
      const b = block(main());
      const title = leaf(b, W.title);
      const sentence = leaf(b, W.googleOnly);
      expect(title, 'no «Пароль» title').toBeDefined();
      expect(sentence, 'no sentence about Google').toBeDefined();
      expect(following(title!, sentence!)).toBe(true);
      expect(following(sentence!, theOpener(main()))).toBe(true);
      expect(text(theOpener(main()))).toBe(W.set);
      expect(dialog()).toBeNull();
    });

    it('is the title and one block of the button’s size while /me/account is out, and no button', async () => {
      const release = hold('/me/account');
      const { main } = mount('/profile');
      await waitFor(() => expect(api.seen.some((r) => r.path === '/me')).toBe(true));
      await wait(1100);
      const held = block(main());
      expect(held, 'no password block is held').toBeDefined();
      expect(leaf(held, W.title)).toBeDefined();
      const blocks = [...held!.querySelectorAll('[data-placeholder="link"]')];
      expect(blocks).toHaveLength(1);
      expect(blocks[0]!.className.split(/\s+/)).toEqual(expect.arrayContaining(HELD_SIZE));
      expect(held!.querySelector('button')).toBeNull();
      expect(opener(main())).toBeUndefined();
      release();
      await waitFor(() => expect(opener(main())).toBeDefined());
      expect(block(main())!.querySelectorAll('[data-placeholder="link"]')).toHaveLength(0);
    });

    it('stands after the Google fact and before «Ключі доступу», in the «Вхід» card', async () => {
      google.on = true;
      api.googleLinked = true;
      const { main } = await open();
      const fact = main().querySelector('[data-fact="google"]')!;
      const b = block(main());
      expect(b, 'no password block').toBeDefined();
      const keys = leaf(card(main()), p.passkeys.title)!;
      expect(card(main())!.contains(b!)).toBe(true);
      expect(following(fact, b!)).toBe(true);
      expect(following(b!, keys)).toBe(true);
    });

    // The account says whether it has one; the session only says how it signed in.
    it('reads what the account has, so a Google session on an account with a password changes it with the current one', async () => {
      google.on = true;
      api.googleLinked = true;
      api.passkeys = 'google';
      const { main } = await open();
      expect(text(theOpener(main()))).toBe(W.change);
      await press(theOpener(main()));
      expect(titleText()).toBe(W.changeTitle);
      fill(OLD, NEW);
      await submit();
      await waitFor(() => expect(dialog()).toBeNull());
      expect(api.passwordChanges).toEqual([{ sub: ME_USER_ID, password: NEW, current: OLD }]);
    });
  });

  describe('changing it', () => {
    async function toTheDialog() {
      const view = await open();
      await press(theOpener(view.main()));
      await waitFor(() => expect(dialog()).not.toBeNull());
      return view;
    }

    it('opens on its title, the sentence about other devices, both fields with the rule, and the address', async () => {
      await toTheDialog();
      const panel = dialog()!;
      expect(titleText()).toBe(W.changeTitle);
      expect(describedText()).toContain(W.others);
      const current = within(panel).getByLabelText(W.current);
      const next = within(panel).getByLabelText(W.next);
      expect(current).toBe(currentField());
      expect(next).toBe(nextField());
      expect(following(current, next)).toBe(true);
      expect(text(panel)).toContain(W.rule);
      expect(alerts()).toEqual([]);
      const address = panel.querySelector<HTMLInputElement>('input[autocomplete="username"]');
      expect(address?.value).toBe(ME_EMAIL);
      expect(panel.querySelector('form')!.contains(address)).toBe(true);
      expect(buttonIn(panel, W.cancel)).toBeDefined();
      expect(buttonIn(panel, W.save)).toBeDefined();
      expect(api.passwordChanges).toEqual([]);
    });

    it('opens with focus in the current-password field', async () => {
      await toTheDialog();
      await waitFor(() => expect(document.activeElement).toBe(currentField()));
    });

    // The current password is the proof, so no step comes first, however old the sign-in is.
    it('asks for no re-authentication, a sign-in an hour old included', async () => {
      await signedAgo(3600);
      await toTheDialog();
      expect(currentField()).not.toBeNull();
      expect(dialog()!.querySelector('[data-bot-check]')).toBeNull();
      expect(text(dialog()!)).not.toContain(W.confirmTitle);
    });

    it('sends one { sub, password, current }, says «Пароль змінено», closes, and stays signed in', async () => {
      const { main, router } = await toTheDialog();
      fill(OLD, NEW);
      await submit();
      await waitFor(() => expect(dialog()).toBeNull());
      expect(api.passwordChanges).toEqual([{ sub: ME_USER_ID, password: NEW, current: OLD }]);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      await wait(100);
      expect(success).toHaveBeenCalledExactlyOnceWith(W.toast);
      expect(session.status()).toBe('signedIn');
      expect(router.state.location.pathname).toBe('/profile');
      expect(text(main())).toContain(ME_EMAIL);
      expect(text(theOpener(main()))).toBe(W.change);
      expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0);
      await waitFor(() => expect(document.activeElement).toBe(opener(main())));
    });

    it.each([
      ['«Скасувати»', (panel: HTMLElement) => press(buttonIn(panel, W.cancel))],
      [
        'Escape',
        (panel: HTMLElement) => act(async () => void fireEvent.keyDown(panel, { key: 'Escape' })),
      ],
    ])('closes on %s, sends nothing and gives focus back to the button', async (_, close) => {
      const { main } = await toTheDialog();
      fill(OLD, NEW);
      await close(dialog()!);
      await waitFor(() => expect(dialog()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(opener(main())));
      expect(api.passwordChanges).toEqual([]);
      expect(success).not.toHaveBeenCalled();
    });

    // A REFUSAL KEEPS WHAT WAS TYPED, and stands where it belongs; one that names a field takes
    // focus to it.
    const REFUSALS: [
      string,
      () => void,
      { current: string; next: string },
      { sentence: string; field?: 'current' | 'next' },
      number,
    ][] = [
      [
        'the current one left empty',
        () => undefined,
        { current: '', next: NEW },
        { sentence: W.missing, field: 'current' },
        0,
      ],
      [
        'both fields left empty, the current one alone',
        () => undefined,
        { current: '', next: '' },
        { sentence: W.missing, field: 'current' },
        0,
      ],
      [
        'the new one left empty',
        () => undefined,
        { current: OLD, next: '' },
        { sentence: W.rule, field: 'next' },
        0,
      ],
      [
        'a wrong current one',
        () => void (api.passwordChange = ['wrongCurrent']),
        { current: OLD, next: NEW },
        { sentence: W.wrong, field: 'current' },
        1,
      ],
      [
        'a new one that breaks the rule',
        () => void (api.passwordChange = ['rule']),
        { current: OLD, next: 'short' },
        { sentence: W.rule, field: 'next' },
        1,
      ],
      [
        'a new one equal to the current one',
        () => void (api.passwordChange = ['reused']),
        { current: OLD, next: OLD },
        { sentence: W.reused, field: 'next' },
        1,
      ],
      [
        'too many tries',
        () => void (api.passwordChange = ['tooMany']),
        { current: OLD, next: NEW },
        { sentence: W.tooMany },
        1,
      ],
      [
        'no connection',
        () => void unreachable.add('/auth/password/change'),
        { current: OLD, next: NEW },
        { sentence: W.offline },
        0,
      ],
      [
        'any other failure',
        () => void (api.passwordChange = ['failed']),
        { current: OLD, next: NEW },
        { sentence: W.failed },
        1,
      ],
    ];

    it.each(REFUSALS)(
      'says %s where it belongs, keeping what was typed',
      async (_, arrange, typed, refusal, reached) => {
        arrange();
        await toTheDialog();
        fill(typed.current, typed.next);
        await submit();
        await expectRefused({ ...refusal, save: W.save }, typed);
        expect(api.passwordChanges).toHaveLength(reached);
      },
    );

    it('is tried again by the same button once a refusal has been read, and then closes', async () => {
      api.passwordChange = ['failed'];
      await toTheDialog();
      fill(OLD, NEW);
      await submit();
      await waitFor(() => expect(alerts()).toEqual([W.failed]));
      await submit();
      await waitFor(() => expect(dialog()).toBeNull());
      const body = { sub: ME_USER_ID, password: NEW, current: OLD };
      expect(api.passwordChanges).toEqual([body, body]);
      expect(success).toHaveBeenCalledExactlyOnceWith(W.toast);
    });

    it('is busy while it saves, nothing closes it, and a second submit sends nothing', async () => {
      await toTheDialog();
      fill(OLD, NEW);
      const release = hold('/auth/password/change');
      await submit();
      const busy = buttonIn(dialog(), W.busy);
      const cancel = buttonIn(dialog(), W.cancel);
      expect(busy, '«Змінити пароль» does not read «Зберігаємо…»').toBeDefined();
      for (const button of [busy!, cancel!]) {
        expect(button.getAttribute('aria-disabled')).toBe('true');
        expect(button.disabled).toBe(false);
      }
      await press(busy);
      await press(cancel);
      await act(async () => void fireEvent.keyDown(dialog()!, { key: 'Escape' }));
      await submit();
      expect(dialog()).not.toBeNull();
      expect(buttonIn(dialog(), W.busy)).toBeDefined();
      release();
      await waitFor(() => expect(dialog()).toBeNull());
      expect(api.passwordChanges).toHaveLength(1);
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
    });

    it('closes when the tab comes to hold another account, and says nothing to it', async () => {
      await toTheDialog();
      fill(OLD, NEW);
      const release = hold('/auth/password/change');
      await submit();
      api.account = { sub: 'another-account', email: 'b@example.com', authAge: 0 };
      await act(async () => void (await session.respond({})));
      await waitFor(() => expect(dialog()).toBeNull());
      release();
      await wait(100);
      expect(success).not.toHaveBeenCalled();
    });
  });

  describe('the first one', () => {
    let codes = 0;
    const callback = () => `/auth/callback?code=p${++codes}&state=s`;
    /** Back from Google in this tab, its sign-in `ago` seconds old. */
    async function back(ago = 0, path = callback()) {
      onlyGoogle();
      api.account = { ...api.account, authAge: ago };
      carryReauthentication(sessionStorage, 'setPassword');
      const view = mount(path);
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/profile'));
      await waitFor(() => expect(dialog()).not.toBeNull());
      return view;
    }
    /** Inside the five minutes: the press opens the dialog on the field. */
    async function toTheField() {
      onlyGoogle();
      const view = await open();
      await press(theOpener(view.main()));
      await waitFor(() => expect(nextField()).not.toBeNull());
      return view;
    }

    describe('past the five minutes', () => {
      it('asks for Google alone, with no check, and leaves for it marked as a password’s', async () => {
        onlyGoogle();
        await signedAgo(3600);
        const { main } = await open();
        await press(theOpener(main()));
        const panel = dialog()!;
        expect(text(panel)).toContain(W.confirmTitle);
        expect(text(panel)).toContain(W.lead);
        expect(text(panel)).toContain(ME_EMAIL);
        expect(buttonIn(panel, W.google)).toBeDefined();
        expect(buttonIn(panel, uk.reauth.continue)).toBeUndefined();
        expect(panel.querySelector('[data-bot-check]')).toBeNull();
        expect(nextField()).toBeNull();
        await press(buttonIn(panel, W.google));
        await waitFor(() => expect(leaving.google).toHaveLength(1));
        expect(api.googleBegun).toEqual([{ sub: ME_USER_ID }]);
        expect(reauthenticationFor(sessionStorage)).toBe('setPassword');
      });

      it('returns from a cancel at Google to the first state, said, with no trip through logout', async () => {
        leaving.site = SITE;
        api.logout = LOGOUT;
        await back(0, '/auth/callback?error=access_denied&state=s');
        await waitFor(() => expect(alerts()).toContain(W.googleFailed));
        expect(text(dialog()!)).toContain(W.confirmTitle);
        expect(text(dialog()!)).toContain(W.lead);
        expect(buttonIn(dialog(), W.google)).toBeDefined();
        expect(nextField()).toBeNull();
        expect(leaving.to).toEqual([]);
        expect(reauthenticationFor(sessionStorage)).toBeUndefined();
        expect(session.status()).toBe('signedIn');
      });
    });

    describe('back from Google', () => {
      it('opens on «Встановіть пароль» with the sentence about other devices, the time left and one field, nothing sent', async () => {
        await back();
        await waitFor(() => expect(nextField()).not.toBeNull());
        const panel = dialog()!;
        expect(titleText()).toBe(W.setTitle);
        expect(describedText()).toContain(W.others);
        expect(timeLeft()).toBe(W.timeLeft);
        expect(panel.querySelectorAll('input[autocomplete="new-password"]')).toHaveLength(1);
        expect(currentField()).toBeNull();
        expect(text(panel)).toContain(W.rule);
        expect(text(panel)).not.toContain(uk.reauth.confirmed.title);
        const address = panel.querySelector<HTMLInputElement>('input[autocomplete="username"]');
        expect(address?.value).toBe(ME_EMAIL);
        expect(panel.querySelector('form')!.contains(address)).toBe(true);
        expect(buttonIn(panel, W.setSave)).toBeDefined();
        await waitFor(() => expect(document.activeElement?.textContent).toBe(W.setTitle));
        expect(reauthenticationFor(sessionStorage)).toBeUndefined();
        await wait(50);
        expect(api.passwordChanges).toEqual([]);
      });

      // A return for a password is a password's alone: the deletion is not another reading of it.
      it('never opens the deletion', async () => {
        await back();
        await wait(50);
        expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
        expect(text(dialog()!)).not.toContain('Видалити обліковий запис');
        expect(api.deletionSent).toEqual([]);
        expect(api.everywhereSent).toEqual([]);
      });

      // The deletion spends the only super-admin's return, since their card offers none; a password's
      // return is theirs as anybody's.
      it('opens for the only super-admin too', async () => {
        api.role = 'super_admin';
        api.soleSuperAdmin = true;
        await back();
        await waitFor(() => expect(nextField()).not.toBeNull());
        expect(titleText()).toBe(W.setTitle);
      });

      // Nothing on this page opened it, so there is no opener to give focus back to.
      it('gives focus to the block’s button when it is cancelled', async () => {
        const { main } = await back();
        await waitFor(() => expect(nextField()).not.toBeNull());
        await press(buttonIn(dialog(), W.cancel));
        await waitFor(() => expect(dialog()).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(theOpener(main())));
        expect(api.passwordChanges).toEqual([]);
      });

      it('opens nothing when the account has a password by then', async () => {
        google.on = true;
        api.googleLinked = true;
        carryReauthentication(sessionStorage, 'setPassword');
        const view = mount(callback());
        await waitFor(() => expect(view.router.state.location.pathname).toBe('/profile'));
        await waitFor(() => {
          expect(text(view.main())).toContain(ME_EMAIL);
          expect(view.main().querySelector('[data-placeholder="passkey"]')).toBeNull();
        });
        await wait(50);
        expect(dialog()).toBeNull();
        expect(api.deletionSent).toEqual([]);
        expect(api.everywhereSent).toEqual([]);
      });

      it('sets it with { sub, password } alone, says «Пароль встановлено», and the block reads «Змінити пароль…» with no reload and focus on it', async () => {
        const { main } = await back();
        await waitFor(() => expect(nextField()).not.toBeNull());
        // The read after the set stays out: the block is right without it.
        const release = hold('/me/account');
        const before = reads();
        type(nextField(), NEW);
        await submit();
        await waitFor(() => expect(dialog()).toBeNull());
        expect(api.passwordChanges).toEqual([{ sub: ME_USER_ID, password: NEW }]);
        expect('current' in (api.passwordChanges[0] as object)).toBe(false);
        await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
        expect(success).toHaveBeenCalledExactlyOnceWith(W.setToast);
        expect(text(theOpener(main()))).toBe(W.change);
        expect(text(block(main())!)).not.toContain(W.googleOnly);
        expect(block(main())!.querySelectorAll('[data-placeholder="link"]')).toHaveLength(0);
        await waitFor(() => expect(document.activeElement).toBe(opener(main())));
        release();
        await waitFor(() => expect(reads()).toBeGreaterThan(before));
        await wait(50);
        expect(text(theOpener(main()))).toBe(W.change);
        expect(block(main())!.querySelectorAll('[data-placeholder="link"]')).toHaveLength(0);
      });

      it('reads «Змінити пароль…» though the read after the set fails', async () => {
        const { main } = await back();
        await waitFor(() => expect(nextField()).not.toBeNull());
        failing.add('/me/account');
        type(nextField(), NEW);
        await submit();
        await waitFor(() => expect(dialog()).toBeNull());
        await wait(300);
        expect(text(main())).toContain(ME_EMAIL);
        expect(text(main())).not.toContain(uk.boundary.failed.title);
        expect(text(theOpener(main()))).toBe(W.change);
      });

      // The step owns the text: the time that runs out takes it with the field.
      it('returns to the first state when the time runs out, the typed password gone', async () => {
        vi.useFakeTimers({
          toFake: ['setTimeout', 'clearTimeout', 'Date'],
          shouldAdvanceTime: true,
        });
        await back(30);
        await waitFor(() => expect(nextField()).not.toBeNull());
        type(nextField(), NEW);
        const until = (session.authTime()! + 300) * 1000;
        await act(async () => void vi.advanceTimersByTime(until + 500 - Date.now()));
        await waitFor(() => expect(statuses()).toContain(W.expired));
        expect(text(dialog()!)).toContain(W.confirmTitle);
        expect(buttonIn(dialog(), W.google)).toBeDefined();
        expect(nextField()).toBeNull();
        expect([...dialog()!.querySelectorAll('input')].map((i) => i.value)).not.toContain(NEW);
        expect(api.passwordChanges).toEqual([]);
      });
    });

    describe('inside the five minutes', () => {
      it('opens straight on the field with the time left and no Google, focus in the field', async () => {
        await toTheField();
        const panel = dialog()!;
        expect(titleText()).toBe(W.setTitle);
        expect(describedText()).toContain(W.others);
        expect(timeLeft()).toBe(W.timeLeft);
        expect(panel.querySelectorAll('input[autocomplete="new-password"]')).toHaveLength(1);
        expect(currentField()).toBeNull();
        expect(buttonIn(panel, W.google)).toBeUndefined();
        expect(panel.querySelector('[data-bot-check]')).toBeNull();
        expect(api.googleBegun).toEqual([]);
        expect(leaving.google).toEqual([]);
        await waitFor(() => expect(document.activeElement).toBe(nextField()));
      });

      it('sets it, with the toast, the block reading «Змінити пароль…» and focus on its button', async () => {
        const { main } = await toTheField();
        type(nextField(), NEW);
        await submit();
        await waitFor(() => expect(dialog()).toBeNull());
        expect(api.passwordChanges).toEqual([{ sub: ME_USER_ID, password: NEW }]);
        expect(success).toHaveBeenCalledExactlyOnceWith(W.setToast);
        expect(text(theOpener(main()))).toBe(W.change);
        await waitFor(() => expect(document.activeElement).toBe(opener(main())));
      });

      it('is busy while it saves, nothing closes it, and a second submit sends nothing', async () => {
        await toTheField();
        type(nextField(), NEW);
        const release = hold('/auth/password/change');
        await submit();
        const busy = buttonIn(dialog(), W.busy);
        const cancel = buttonIn(dialog(), W.cancel);
        expect(busy, '«Встановити пароль» does not read «Зберігаємо…»').toBeDefined();
        for (const button of [busy!, cancel!]) {
          expect(button.getAttribute('aria-disabled')).toBe('true');
          expect(button.disabled).toBe(false);
        }
        await press(cancel);
        await act(async () => void fireEvent.keyDown(dialog()!, { key: 'Escape' }));
        await submit();
        expect(dialog()).not.toBeNull();
        release();
        await waitFor(() => expect(dialog()).toBeNull());
        expect(api.passwordChanges).toHaveLength(1);
      });

      const REFUSALS: [string, () => void, string, { sentence: string; field?: 'next' }, number][] =
        [
          ['an empty one', () => undefined, '', { sentence: W.rule, field: 'next' }, 0],
          [
            'one that breaks the rule',
            () => void (api.passwordChange = ['rule']),
            'short',
            { sentence: W.rule, field: 'next' },
            1,
          ],
          [
            'the invitation’s temporary one',
            () => void (api.passwordChange = ['reused']),
            NEW,
            { sentence: W.setReused, field: 'next' },
            1,
          ],
          [
            'too many tries',
            () => void (api.passwordChange = ['tooMany']),
            NEW,
            { sentence: W.tooMany },
            1,
          ],
          [
            'no connection',
            () => void unreachable.add('/auth/password/change'),
            NEW,
            { sentence: W.offline },
            0,
          ],
          [
            'any other failure',
            () => void (api.passwordChange = ['failed']),
            NEW,
            { sentence: W.setFailed },
            1,
          ],
        ];

      it.each(REFUSALS)(
        'says %s where it belongs, keeping what was typed',
        async (_, arrange, typed, refusal, reached) => {
          arrange();
          await toTheField();
          type(nextField(), typed);
          await submit();
          await expectRefused({ ...refusal, save: W.setSave }, { next: typed });
          expect(api.passwordChanges).toHaveLength(reached);
        },
      );

      it('returns to the first state, the typed password gone, when the relay finds the sign-in too old', async () => {
        api.passwordChange = ['tooOld'];
        await toTheField();
        type(nextField(), NEW);
        await submit();
        await waitFor(() => expect(statuses()).toContain(W.expired));
        expect(text(dialog()!)).toContain(W.confirmTitle);
        expect(text(dialog()!)).toContain(W.lead);
        expect(buttonIn(dialog(), W.google)).toBeDefined();
        expect(nextField()).toBeNull();
        expect([...dialog()!.querySelectorAll('input')].map((i) => i.value)).not.toContain(NEW);
      });

      // The relay says the account has a password, which this page had not read.
      it('says the failure, and reads the account again, when the relay asks for a current password', async () => {
        api.passwordChange = ['currentRequired'];
        await toTheField();
        const before = reads();
        type(nextField(), NEW);
        await submit();
        await waitFor(() => expect(alerts()).toEqual([W.setFailed]));
        await waitFor(() => expect(reads()).toBeGreaterThan(before));
      });

      // A 500 is also what an answer lost between the relay and Cognito reads as: the password may be set.
      it('reads the account again after a failure, so the block tells a password that was set', async () => {
        api.passwordChange = ['failed'];
        await toTheField();
        api.passwordSet = true;
        type(nextField(), NEW);
        await submit();
        await waitFor(() => expect(alerts()).toEqual([W.setFailed]));
        expect(nextField()!.value).toBe(NEW);
        await waitFor(() =>
          expect(document.querySelector('[data-password-open]')?.textContent).toBe(
            uk.profile.password.openChange,
          ),
        );
      });
    });
  });

  // THE CONFIRMED STATE HOSTS A FIELD FOR A FIRST PASSWORD ALONE.
  it('leaves creating a passkey as it was: its confirmed title, and no password field', async () => {
    signIn.address.mockResolvedValue({ kind: 'password', email: ME_EMAIL });
    signIn.password.mockImplementation(async () => {
      await signedAgo(0);
      return { kind: 'signedIn', offerPasskey: false };
    });
    await signedAgo(400);
    const { main } = await open();
    await press(buttonIn(card(main()), 'Створити ключ доступу'));
    await pass();
    await press(buttonIn(dialog(), uk.reauth.continue));
    await waitFor(() => expect(text(dialog()!)).toContain(uk.auth.password.title));
    type(dialog()!.querySelector<HTMLInputElement>('input[type="password"]'), 'secret');
    await pass();
    await press(buttonIn(dialog(), uk.reauth.continue));
    await waitFor(() => expect(text(dialog()!)).toContain('Ви підтвердили, що це ви'));
    expect(text(dialog()!)).toContain('Тепер можна створити ключ доступу.');
    expect(text(dialog()!)).not.toContain(W.setTitle);
    expect(nextField()).toBeNull();
    expect(buttonIn(dialog(), 'Створити ключ доступу')).toBeDefined();
  });
});
