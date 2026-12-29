// @vitest-environment jsdom
// The dock's current tab is one glass knob under the tabs, placed by `translate` and sliding to the
// tab chosen (current-item.md § Signed).
import { __unstable__loadDesignSystem } from '@tailwindcss/node';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Dialog } from 'radix-ui';
import { useSyncExternalStore } from 'react';
import { createMemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { stripCss } from '../__fixtures__/palette';
import { RouterProvider } from '../__fixtures__/router';
import { useSettings } from '../state/settings';
import { Dock } from './Dock';
import { NAV_TRIGGER_ID } from './nav-ids';

// The settings store persists as it is set, and this Node has no `localStorage` of its own.
vi.hoisted(() => {
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    },
  });
});

// What `GET /me` and the relay have answered, which the dock draws by; `version` and `listeners`
// let a test answer after the first paint.
const who = vi.hoisted(() => ({
  role: 'user' as 'user' | 'super_admin' | undefined,
  status: 'signedIn' as 'signedIn' | 'signedOut' | 'unknown',
  pending: undefined as number | undefined,
  version: 0,
  listeners: new Set<() => void>(),
}));

vi.mock('../auth/app', () => ({
  useSessionStatus: () => who.status,
  useSessionUnanswered: () => false,
}));
vi.mock('../hooks/queries', () => ({
  useRole: () => who.role,
  usePendingCount: (enabled: boolean) => (enabled ? who.pending : undefined),
  COUNT_PAGE: 100,
}));

const here = dirname(fileURLToPath(import.meta.url));
const CSS = stripCss(readFileSync(join(here, '..', 'index.css'), 'utf8'), 'index.css');

let DS: Awaited<ReturnType<typeof __unstable__loadDesignSystem>>;
beforeAll(async () => {
  DS = await __unstable__loadDesignSystem(CSS, { base: join(here, '..') });
});

beforeEach(() => {
  who.role = 'user';
  who.status = 'signedIn';
  who.pending = undefined;
  // The dock measures its band for the toaster; jsdom has no observer to do it with.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const subscribe = (listener: () => void) => {
  who.listeners.add(listener);
  return () => void who.listeners.delete(listener);
};

// The mocked hooks read plain state, so the stage redraws the dock whenever a test answers.
function Stage() {
  useSyncExternalStore(subscribe, () => who.version);
  return (
    <Dialog.Root>
      <Dock />
    </Dialog.Root>
  );
}

function mount(path: string) {
  const router = createMemoryRouter([{ path: '*', element: <Stage /> }], {
    initialEntries: [path],
  });
  render(<RouterProvider router={router} />);
  return router;
}
type Router = ReturnType<typeof mount>;

const go = (router: Router, to: string) => act(() => router.navigate(to));
const back = (router: Router) => act(() => router.navigate(-1));
const tap = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole('link', { name })));
const answer = (next: Partial<Pick<typeof who, 'role' | 'status' | 'pending'>>) =>
  act(() => {
    Object.assign(who, next);
    who.version += 1;
    who.listeners.forEach((listener) => listener());
  });

const classes = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const forced = (el: Element) => classes(el).filter((c) => c.startsWith('forced-colors:'));
const nav = () => document.querySelector<HTMLElement>('[data-dock]')!;
const more = () => document.getElementById(NAV_TRIGGER_ID)!;
const tabs = () => Array.from(nav().querySelectorAll<HTMLElement>('a, button'));
// What stands in the grid's columns, in order: tabs, or placeholders while the role is out.
const cells = () => Array.from(nav().children).filter((c) => !c.hasAttribute('data-owns-motion'));
const isCurrent = (el: Element) =>
  el.getAttribute('aria-current') === 'page' || el.hasAttribute('data-current');
const currentTab = () => tabs().find(isCurrent)!;

function knob(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-dock] > [data-owns-motion]');
  expect(el, 'the dock draws no knob').not.toBeNull();
  return el!;
}

/** The index of the tab the knob stands under, read from `calc(<i> * (100% + 2px))`. */
function place(el: HTMLElement): number {
  const read = /^calc\(\s*(\d+)\s*\*\s*\(\s*100%\s*\+\s*2px\s*\)\s*\)$/.exec(el.style.translate);
  expect(read, `the knob's translate is ${JSON.stringify(el.style.translate)}`).not.toBeNull();
  return Number(read![1]);
}

const shown = (el: HTMLElement) => !classes(el).includes('opacity-0');

const SLIDE = ['transition-[translate,scale,opacity]', 'duration-[300ms,150ms,150ms]'];
const STILL = ['transition-[scale,opacity]', 'duration-150'];
/** How the knob reaches its place: by the slide's transitions, or by the fade's alone. */
function motion(el: HTMLElement): string {
  const own = classes(el);
  if (SLIDE.every((c) => own.includes(c)) && !STILL.some((c) => own.includes(c))) return 'slide';
  if (STILL.every((c) => own.includes(c)) && !SLIDE.some((c) => own.includes(c))) return 'placed';
  return `neither: ${el.className}`;
}

/** The knob stands shown under tab `at`, which is the dock's current one. */
function expectUnder(at: number) {
  const el = knob();
  expect(shown(el), 'the knob is hidden').toBe(true);
  expect(place(el), 'the knob is under another tab').toBe(at);
  expect(isCurrent(cells()[at]), `tab ${at} is not the current one`).toBe(true);
}

// The user's order is DOCKED's, written out; «Ще» is the last of five.
const USER_PLACES: [string, number][] = [
  ['/overview', 0],
  ['/yield', 1],
  ['/balances', 2],
  ['/payouts', 3],
  ['/attributes', 4],
  ['/allocation', 4],
  ['/seasonality', 4],
  ['/portfolio', 4],
  ['/transactions', 4],
  ['/settings', 4],
  ['/profile', 4],
  ['/', 4],
];
const ADMIN_PLACES: [string, number][] = [
  ['/admin/archive', 0],
  ['/admin/users', 1],
  ['/settings', 2],
  ['/profile', 2],
];

describe('the knob stands under the current tab', () => {
  it.each(USER_PLACES)('puts a user on %s under tab %i', (path, at) => {
    mount(path);
    expectUnder(at);
  });

  it.each(ADMIN_PLACES)('puts the super-admin on %s under tab %i', (path, at) => {
    who.role = 'super_admin';
    mount(path);
    expectUnder(at);
  });

  it('puts a signed-out visitor on «Ще» alone at /settings, and shows nothing elsewhere', () => {
    who.role = undefined;
    who.status = 'signedOut';
    mount('/settings');
    expectUnder(0);
    cleanup();
    mount('/overview');
    expect(shown(knob())).toBe(false);
  });

  // A reload is a fresh mount at the same route, so the second `/yield` stands for one.
  it('places the knob on the first paint and on a reload, with no entrance animation', () => {
    for (const [path, at] of [
      ['/yield', 1],
      ['/yield', 1],
      ['/attributes', 4],
    ] as const) {
      mount(path);
      expectUnder(at);
      expect(classes(knob()), 'the knob is animated in').not.toContain('animate-in');
      cleanup();
    }
  });
});

describe('the knob slides to the tab chosen', () => {
  it('slides from the old tab to the one tapped', async () => {
    mount('/overview');
    const el = knob();
    await tap('Дохідність');
    expect(knob(), 'the knob was replaced, so it could not travel').toBe(el);
    expectUnder(1);
    expect(motion(el)).toBe('slide');
    await tap('Баланси');
    expectUnder(2);
    expect(motion(el)).toBe('slide');
  });

  it('slides on Back as on a tap', async () => {
    const router = mount('/overview');
    await go(router, '/yield');
    await go(router, '/balances');
    const el = knob();
    await back(router);
    expect(knob()).toBe(el);
    expectUnder(1);
    expect(motion(el)).toBe('slide');
  });

  // The route comes from a link in the sheet, so no tab is tapped.
  it('slides to «Ще» for a sheet route, and from «Ще» to a tab', async () => {
    const router = mount('/yield');
    const el = knob();
    await go(router, '/attributes');
    expect(knob()).toBe(el);
    expectUnder(4);
    expect(motion(el)).toBe('slide');
    await go(router, '/transactions');
    expectUnder(4);
    await go(router, '/overview');
    expect(knob()).toBe(el);
    expectUnder(0);
    expect(motion(el)).toBe('slide');
  });

  it('writes its slide and its fade as the transitions they stand for', async () => {
    const router = mount('/overview');
    await go(router, '/yield');
    expect(motion(knob())).toBe('slide');
    const css = (token: string) => DS.candidatesToCss([token])[0]?.replace(/\s+/g, ' ') ?? '';
    expect(css(SLIDE[0])).toContain('transition-property: translate,scale,opacity;');
    expect(css(SLIDE[1])).toContain('transition-duration: 300ms,150ms,150ms;');
    expect(css(STILL[0])).toContain('transition-property: scale,opacity;');
    expect(css(STILL[1])).toContain('transition-duration: 150ms;');
  });
});

describe('the knob where no tab or sheet holds the route', () => {
  it('is hidden on a first paint at a route nothing holds', () => {
    mount('/nowhere');
    expect(shown(knob())).toBe(false);
  });

  it('hides in place, shows at the next tab with no slide, then slides again', async () => {
    const router = mount('/overview');
    const el = knob();
    const stood = el.style.translate;
    await go(router, '/nowhere');
    expect(knob()).toBe(el);
    expect(shown(el), 'the knob stayed on a route nothing holds').toBe(false);
    expect(el.style.translate, 'the knob moved while it faded').toBe(stood);
    await go(router, '/yield');
    expect(knob()).toBe(el);
    expectUnder(1);
    expect(motion(el), 'the knob slid out of hiding').toBe('placed');
    await go(router, '/balances');
    expectUnder(2);
    expect(motion(el)).toBe('slide');
  });

  // Dropping `translate` from the transition would jump a knob still travelling to its end.
  it('lets a slide finish under the fade that interrupts it', async () => {
    const router = mount('/overview');
    await go(router, '/yield');
    await go(router, '/nowhere');
    expect(shown(knob())).toBe(false);
    expect(motion(knob())).toBe('slide');
  });
});

describe('the knob while the role is unknown or answers', () => {
  beforeEach(() => {
    who.role = undefined;
  });

  // The second route is off the first tab, so a slide out of hiding would show as a move.
  it.each([
    ['/overview', 0],
    ['/payouts', 3],
  ])('is hidden over the placeholders on %s, then placed when a user answers', async (path, at) => {
    mount(path);
    expect(nav().querySelectorAll('[data-placeholder]')).toHaveLength(4);
    expect(shown(knob())).toBe(false);
    await answer({ role: 'user' });
    expectUnder(at);
    expect(motion(knob()), 'the knob slid out of hiding').toBe('placed');
  });

  it('stands on «Ще» at /settings, and is placed when the super-admin answers', async () => {
    mount('/settings');
    expectUnder(4);
    await answer({ role: 'super_admin' });
    expectUnder(2);
    expect(motion(knob()), 'the knob slid across the role change').toBe('placed');
  });
});

describe('the dock keeps one current element', () => {
  // Green before the knob: the sheet's link holds `aria-current`, and «Ще» says it holds the page
  // by its name (Layout.test.tsx pins the same).
  it.each([
    ...USER_PLACES.map(([path, at]) => ['user', path, at] as const),
    ...ADMIN_PLACES.map(([path, at]) => ['super_admin', path, at] as const),
  ])('marks one tab current for %s on %s and «Ще» by its name only', (role, path, at) => {
    who.role = role;
    mount(path);
    const onSheet = at === cells().length - 1;
    expect(nav().querySelectorAll('[aria-current="page"]')).toHaveLength(onSheet ? 0 : 1);
    expect(nav().querySelectorAll('[aria-current]')).toHaveLength(onSheet ? 0 : 1);
    expect(more().getAttribute('aria-label')).toBe(onSheet ? 'Ще, зокрема поточна сторінка' : null);
  });

  it('never gives the knob a current mark of its own', () => {
    mount('/overview');
    expect(knob().hasAttribute('aria-current')).toBe(false);
    expect(knob().hasAttribute('data-current')).toBe(false);
  });
});

describe('the dock is drawn as signed', () => {
  it('paints the knob first, under the tabs, as one hidden glass layer', () => {
    mount('/overview');
    const el = knob();
    expect(nav().firstElementChild, 'a tab paints under the knob').toBe(el);
    expect(nav().querySelectorAll('[data-owns-motion]')).toHaveLength(1);
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(classes(el)).toEqual(
      expect.arrayContaining([
        'glass-knob-tint',
        'rounded-[12px]',
        'pointer-events-none',
        'ease-soft',
      ]),
    );
  });

  // The press is one class on the knob, reading the current tab's `:active` through the dock.
  it('takes the knob to 97 % with a press on the current tab, as the tab itself goes', () => {
    mount('/overview');
    const press = 'group-has-[:is([aria-current],[data-current]):active]/dock:scale-[.97]';
    expect(classes(nav())).toContain('group/dock');
    expect(classes(knob())).toContain(press);
    const css = DS.candidatesToCss([press])[0]?.replace(/\s+/g, ' ') ?? '';
    expect(css).toContain('scale: .97;');
    expect(css).toContain('.group\\/dock');
    expect(css).toContain('[aria-current], [data-current]');
    expect(css).toContain(':active');
    for (const tab of tabs()) expect(classes(tab)).toContain('active:scale-[.97]');
  });

  // The segmented control's selected label: the platform's pair, and the ring the browser forces.
  const SELECTED_FORCED = [
    'forced-colors:text-[HighlightText]',
    'forced-colors:forced-color-adjust-none',
    'forced-colors:outline-[Highlight]',
    'forced-colors:[--focus-halo:0_0_#0000]',
  ];

  it.each([['/overview'], ['/attributes']])(
    'fills the knob Highlight under forced colours, and the current tab on %s HighlightText',
    (path) => {
      mount(path);
      expect(forced(knob())).toEqual(['forced-colors:bg-[Highlight]']);
      const current = currentTab();
      expect(forced(current).sort()).toEqual([...SELECTED_FORCED].sort());
      expect(forced(current.querySelector('svg')!)).toContain('forced-colors:text-[HighlightText]');
      for (const idle of tabs().filter((tab) => tab !== current)) {
        expect(forced(idle), `idle ${idle.textContent} is forced`).toEqual([]);
        expect(forced(idle.querySelector('svg')!), `idle ${idle.textContent}'s glyph`).toEqual([]);
      }
    },
  );

  it.each([['/overview'], ['/attributes']])(
    'draws the current tab on %s bold and ink with no fill, the others semibold',
    (path) => {
      mount(path);
      const current = currentTab();
      expect(classes(current)).toEqual(expect.arrayContaining(['font-bold', 'text-ink']));
      expect(classes(current)).not.toContain('font-semibold');
      expect(
        classes(current).filter(
          (c) => /(^|:)bg-/.test(c) || c.includes('shadow-[') || c.startsWith('hover:'),
        ),
        'the knob draws the current tab, not a fill, a shadow or a hover',
      ).toEqual([]);
      for (const idle of tabs().filter((tab) => tab !== current)) {
        expect(classes(idle), idle.textContent ?? '').toEqual(
          expect.arrayContaining([
            'font-semibold',
            'hover:bg-sb-item-hover-bg',
            'hover:text-sb-item-hover',
          ]),
        );
        expect(classes(idle)).not.toContain('font-bold');
      }
    },
  );

  // A second `duration-` on a tab, as an entrance fade's on a link, would override the signed
  // 150 ms; the glyph eases on its own, since `--tw-duration` does not inherit.
  it('changes each tab label and glyph colour in 150 ms, with no second duration', () => {
    mount('/overview');
    for (const tab of tabs()) {
      for (const el of [tab, tab.querySelector('svg')!]) {
        expect(
          classes(el).filter((c) => /(^|:)duration-/.test(c)),
          `${tab.textContent} ${el.tagName}`,
        ).toEqual(['duration-150']);
      }
    }
  });

  // `glass` drops its blur where transparency is reduced, and the blur would otherwise be all that
  // makes the dock the knob's containing block; the area is the first tab's track.
  it("stands in the first tab's grid area of a positioned dock", () => {
    mount('/overview');
    expect(classes(nav())).toContain('relative');
    expect(classes(knob())).toEqual(
      expect.arrayContaining([
        'absolute',
        'inset-0',
        'col-start-1',
        'col-end-2',
        'row-start-1',
        'row-end-2',
      ]),
    );
  });

  // The knob is as wide as its track, so a floor on the tab alone would leave it narrower than its
  // tab where five no longer fit, at 320; the short dock's floor is its tracks'.
  it('sets the least width on the tracks, never on a tab', () => {
    mount('/overview');
    expect(classes(nav())).toContain('auto-cols-fr');
    for (const tab of tabs()) expect(tab.className).not.toMatch(/min-w-/);
    cleanup();
    who.role = 'super_admin';
    mount('/admin/users');
    expect(classes(nav())).toContain('auto-cols-[minmax(63px,1fr)]');
    for (const tab of tabs()) expect(tab.className).not.toMatch(/min-w-/);
  });

  // «Користувачі» fills a 67 tab edge to edge; 6 each side makes it 79, clear of its knob.
  it("pads the super-admin's three tabs by 6 px at each side", () => {
    who.role = 'super_admin';
    mount('/admin/users');
    expect(tabs()).toHaveLength(3);
    for (const tab of tabs()) expect(classes(tab), tab.textContent ?? '').toContain('px-1.5');
  });

  it("leaves a user's five tabs without padding", () => {
    mount('/overview');
    expect(tabs()).toHaveLength(5);
    for (const tab of tabs()) {
      expect(
        classes(tab).filter((c) => /(^|:)px-/.test(c)),
        tab.textContent ?? '',
      ).toEqual([]);
    }
  });
});

describe("a user's five tabs are named in either language", () => {
  afterEach(() => useSettings.setState({ language: 'uk' }));

  // The order is the owner's ruling, so the labels are written out and not read from the messages.
  it.each([
    ['uk', ['Огляд', 'Дохідність', 'Баланси', 'Виплати', 'Ще']],
    ['en', ['Overview', 'Yield', 'Balances', 'Payouts', 'More']],
  ] as const)('draws %s as %j, in that order', (language, labels) => {
    useSettings.setState({ language });
    mount('/overview');
    expect(tabs().map((tab) => tab.textContent)).toEqual(labels);
  });
});
