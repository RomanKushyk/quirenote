// @vitest-environment jsdom
// The current row of the sidebar, the rail and the «Ще» sheet is one glass knob inside it, and one
// traveller carries it to the row chosen on Web Animations (current-item.md § Signed and
// § Implementation checks). A slide between two sizes cross-fades two knobs of fixed size, so a
// keyframe holds a place, a scale and an opacity, and nothing the browser must lay out or paint.
// jsdom lays nothing out, so a row's place is stubbed by the link a node stands in, and the
// animations are recorded rather than played.
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { Dialog } from 'radix-ui';
import { StrictMode, useState, useSyncExternalStore } from 'react';
import { createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouterProvider } from '../__fixtures__/router';
import { uk } from '../i18n/messages';
import { useSettings } from '../state/settings';
import { Dock } from './Dock';
import { NAV_TRIGGER_ID, SIDEBAR_COLLAPSE_ID, SIDEBAR_ID } from './nav-ids';
import { EASE_SOFT } from './screen-entry';
import { useSheetDrag } from './sheet-drag';
import { MoreSheet, Sidebar } from './Sidebar';
import { SidebarRail } from './SidebarRail';

// The settings store persists as it loads, and this Node has no `localStorage` of its own.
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

// What `GET /me` and the relay have answered, and which shell is mounted; `version` and `listeners`
// let a test answer after the first paint.
const who = vi.hoisted(() => ({
  role: 'user' as 'user' | 'super_admin' | undefined,
  status: 'signedIn' as 'signedIn' | 'signedOut' | 'unknown',
  address: 'user@example.test',
  desktop: true,
  version: 0,
  listeners: new Set<() => void>(),
}));

vi.mock('../auth/app', () => ({
  hasAuthEnvironment: true,
  leaveThroughLogout: () => false,
  session: { signOut: () => Promise.resolve(undefined), signingOut: () => false },
  useSessionStatus: () => who.status,
  useSessionAddress: () => (who.status === 'signedIn' ? who.address : undefined),
  useSessionUnanswered: () => false,
  useSessionSigningOut: () => false,
}));
vi.mock('../hooks/queries', () => ({
  useRole: () => who.role,
  usePendingCount: () => undefined,
  COUNT_PAGE: 100,
}));
vi.mock('../hooks/useCapitalCard', () => ({
  useCapitalCard: () => ({
    value: '149 016 ₴',
    parts: [],
    pct: '+3,08 %',
    counter: '3 589,03 $',
    net: 3.08,
  }),
}));

/* ─────────────────────────── the shell, as Layout wires it ─────────────────────────── */

const subscribe = (listener: () => void) => {
  who.listeners.add(listener);
  return () => void who.listeners.delete(listener);
};

// The sidebar and its rail at and above 768, the dock and the sheet below it, keyed by the side so a
// crossing remounts the other shell and closes the sheet, as `Layout` does. The sheet stays open on
// a route change here, which `Layout` closes: its slide is then the track's alone to show.
function Navigation({ desktop }: { desktop: boolean }) {
  const collapsed = useSettings((s) => s.sidebarCollapsed);
  const [open, setOpen] = useState(false);
  const drag = useSheetDrag(() => setOpen(false));
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {desktop ? (
        <Sidebar
          collapsed={collapsed}
          onToggle={() => useSettings.getState().setSidebarCollapsed(!collapsed)}
        >
          <SidebarRail />
        </Sidebar>
      ) : (
        <>
          <Dock />
          <MoreSheet drag={drag} />
        </>
      )}
    </Dialog.Root>
  );
}

function Shell() {
  useSyncExternalStore(subscribe, () => who.version);
  return <Navigation key={String(who.desktop)} desktop={who.desktop} />;
}

type Kind = 'panel' | 'rail' | 'sheet';
const KINDS: Kind[] = ['panel', 'rail', 'sheet'];
/** The navigation on screen: the sidebar's panel, its collapsed rail, or the sheet below 768. */
let kind: Kind = 'panel';

function mount(path: string, as: Kind, { strict = false } = {}) {
  kind = as;
  who.desktop = as !== 'sheet';
  useSettings.setState({ sidebarCollapsed: as === 'rail' });
  paintRadii();
  const router = createMemoryRouter([{ path: '*', element: <Shell /> }], {
    initialEntries: [path],
  });
  const tree = <RouterProvider router={router} />;
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return router;
}
type Router = ReturnType<typeof mount>;

const root = () =>
  (kind === 'sheet'
    ? document.querySelector('[role="dialog"]')
    : document.getElementById(SIDEBAR_ID)) as HTMLElement;
const openSheet = () =>
  act(async () => void fireEvent.click(document.getElementById(NAV_TRIGGER_ID)!));

/** The navigation, drawn and settled: with the sheet open where it is the one under test. */
async function open(path: string, as: Kind = 'panel', options?: { strict?: boolean }) {
  const router = mount(path, as, options);
  if (as === 'sheet') await openSheet();
  played.length = 0;
  return { router, nav: root() };
}

const answer = (next: Partial<Pick<typeof who, 'role' | 'status' | 'desktop'>>) =>
  act(() => {
    Object.assign(who, next);
    who.version += 1;
    who.listeners.forEach((listener) => listener());
  });

const go = (router: Router, to: string) => act(() => router.navigate(to));
const back = (router: Router) => act(() => router.navigate(-1));
const link = (nav: HTMLElement, href: string) =>
  nav.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)!;
const tap = (nav: HTMLElement, href: string) =>
  act(async () => void fireEvent.click(link(nav, href)));

const classes = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const knobs = (nav: ParentNode) => [...nav.querySelectorAll<HTMLElement>('[data-knob]')];
const tracks = (nav: ParentNode) => [...nav.querySelectorAll<HTMLElement>('[data-knob-track]')];
const travellers = (nav: ParentNode) => [...nav.querySelectorAll<HTMLElement>('[data-knob-slide]')];
const landings = (nav: ParentNode) => [...nav.querySelectorAll<HTMLElement>('[data-knob-land]')];
const viewport = (nav: HTMLElement) =>
  nav.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]')!;

/* ───────────────── where a row stands, answered by the link a node stands in ───────────────── */

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
// Every row's top, distinct, in the track's own space before any scroll.
const TOPS: Record<string, number> = {
  '/': 120,
  '/transactions': 166,
  '/overview': 250,
  '/balances': 296,
  '/payouts': 342,
  '/yield': 388,
  '/attributes': 434,
  '/seasonality': 480,
  '/portfolio': 526,
  '/allocation': 572,
  '/admin/users': 150,
  '/admin/archive': 196,
  '/settings': 700,
  '/profile': 760,
};
// The address row is 36 at r9 in the panel and the sheet; every other row, and the rail's profile
// box, is 44 at r12.
const address = (href: string) => kind !== 'rail' && href === '/profile';
// The Scroller holds the rows alone in the panel and the rail, with Settings and the profile in the
// foot outside it, and the whole navigation in the sheet, where it stands above the track.
const scrolled = (href: string) => kind !== 'sheet' && href !== '/settings' && href !== '/profile';
// The panel's rows are narrower than the foot's items, so a slide between them changes width; the
// sheet's items and the rail's boxes are one width each.
const widthOf = (href: string) => {
  if (kind === 'rail') return 44;
  if (kind === 'sheet') return 232;
  return scrolled(href) ? 206 : 224;
};
const boxOf = (href: string): Box => ({
  left: kind === 'rail' ? 10 : 14,
  top: TOPS[href] ?? 0,
  width: widthOf(href),
  height: address(href) ? 36 : 44,
});
const radiusOf = (href: string) => (address(href) ? '9px' : '12px');

/** Where an item's box stands in the track, in the numbers a knob is drawn from. */
interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}
/** A row's place in its track: its offset, less the scroll it stands in. */
const placed = (href: string, scroll = 0): Place => {
  const b = boxOf(href);
  return {
    x: b.left,
    y: b.top - (scrolled(href) ? scroll : 0),
    width: b.width,
    height: b.height,
    radius: parseFloat(radiusOf(href)),
  };
};
const sameSize = (a: Place, b: Place) =>
  a.width === b.width && a.height === b.height && a.radius === b.radius;

// The nav's scroll box in its track, with the head over it and the foot under it.
const BAND = { left: 0, top: 110, width: 260, height: 500 };
const TRACK_HEIGHT = 800;

const OFFSETS = ['offsetParent', 'offsetTop', 'offsetLeft', 'offsetWidth', 'offsetHeight'] as const;
// How far the Scroller has scrolled, set before the navigation is drawn so a place is the same
// whenever it is read.
let scrolledBy = 0;

/** `offset*` for the links and what fills them, by the link's href: a link is placed in its track, a
 *  knob in its link; and the Scroller's `scrollTop`. Returns what puts the prototypes back. */
function stubLayout(): () => void {
  const proto = HTMLElement.prototype;
  const saved = OFFSETS.map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return this.matches('[data-radix-scroll-area-viewport]') ? scrolledBy : 0;
    },
    set() {},
  });
  const band = (el: HTMLElement) => (el.matches('[data-radix-scroll-area-viewport]') ? BAND : null);
  const own = (el: HTMLElement) =>
    el.matches('a') ? boxOf(el.getAttribute('href') ?? '') : band(el);
  const filled = (el: HTMLElement) => {
    const row = el.closest('a');
    return row && el.matches('a, [data-knob]') ? boxOf(row.getAttribute('href') ?? '') : null;
  };
  const getters = {
    offsetParent(this: HTMLElement) {
      return (
        this.parentElement?.closest('a') ?? this.parentElement?.closest('[data-knob-track]') ?? null
      );
    },
    offsetTop(this: HTMLElement) {
      return own(this)?.top ?? 0;
    },
    offsetLeft(this: HTMLElement) {
      return own(this)?.left ?? 0;
    },
    offsetWidth(this: HTMLElement) {
      return (filled(this) ?? band(this))?.width ?? 0;
    },
    offsetHeight(this: HTMLElement) {
      if (this.matches('[data-knob-track]')) return TRACK_HEIGHT;
      return (filled(this) ?? band(this))?.height ?? 0;
    },
  };
  for (const name of OFFSETS) {
    Object.defineProperty(proto, name, { configurable: true, get: getters[name] as () => unknown });
  }
  return () => {
    Object.defineProperty(Element.prototype, 'scrollTop', scrollTop);
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(proto, name, descriptor);
      else delete (proto as unknown as Record<string, unknown>)[name];
    }
  };
}

const radiusRule = (selector: string, r: string) =>
  `${selector} { border-radius: ${r}; border-top-left-radius: ${r}; border-top-right-radius: ${r}; ` +
  `border-bottom-right-radius: ${r}; border-bottom-left-radius: ${r}; }`;
/** A style the afterEach takes away. */
function paint(css: string) {
  const style = document.createElement('style');
  style.setAttribute('data-test-radii', '');
  style.textContent = css;
  document.head.append(style);
}

/** The radius a link and what is in it have, which the place reads from whichever it reads: the
 *  shorthand and each corner. The hidden knobs rest at the opacity their class gives, which
 *  Tailwind is not here to give. */
function paintRadii() {
  document.head.querySelectorAll('[data-test-radii]').forEach((style) => style.remove());
  paint(
    radiusRule('a, a *', '12px') +
      (kind === 'rail' ? '' : radiusRule('a[href="/profile"], a[href="/profile"] *', '9px')) +
      '.opacity-0 { opacity: 0; }',
  );
}

/** How far the cross-fade has gone, as the browser would answer for the land knob mid-slide. */
const crossFaded = (opacity: number) => paint(`[data-knob-land] { opacity: ${opacity}; }`);

/* ───────────────────────── the animations, recorded and never played ───────────────────────── */

interface FakeAnimation {
  cancelled: boolean;
  done: boolean;
  cancel: ReturnType<typeof vi.fn>;
  finish: () => void;
  onfinish: (() => void) | null;
  finished: Promise<unknown>;
  commitStyles: () => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}
interface Played {
  target: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  /** The target's inline size and radius as `animate` was called, which is when the browser reads
   *  them: a knob is drawn at them, and no keyframe carries them. */
  inline: { width: string; height: string; borderRadius: string };
  animation: FakeAnimation;
}
let played: Played[] = [];

function fakeAnimation(): FakeAnimation {
  let end!: (value: unknown) => void;
  const finishing: (() => void)[] = [];
  const animation: FakeAnimation = {
    cancelled: false,
    done: false,
    cancel: vi.fn(() => {
      animation.cancelled = true;
    }),
    finish: () => {
      if (animation.done || animation.cancelled) return;
      animation.done = true;
      animation.onfinish?.();
      finishing.forEach((listener) => listener());
      end(animation);
    },
    onfinish: null,
    finished: new Promise((resolve) => (end = resolve)),
    commitStyles: () => {},
    addEventListener: (type, listener) => {
      if (type === 'finish') finishing.push(listener);
    },
    removeEventListener: () => {},
  };
  return animation;
}

const rectOf = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;
// The track stands here on the screen; the slide knob stands at `flight`, far off until a test says
// where it is. The land knob, a knob or a link answers off the screen, so a place read from their
// box is plainly wrong.
const TRACK = { left: 20, top: 100 };
const FAR = rectOf(7000, 7000, 1, 1);
let flight = FAR;
// A theme flip eases the colours of everything, a resting traveller's too (`theme.ts`).
let themeFlips = false;

function record() {
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (
    this: Element,
    keyframes,
    options,
  ) {
    const animation = fakeAnimation();
    const { width, height, borderRadius } = (this as HTMLElement).style;
    played.push({
      target: this,
      keyframes: keyframes as Keyframe[],
      options: (options ?? {}) as KeyframeAnimationOptions,
      inline: { width, height, borderRadius },
      animation,
    });
    return animation as unknown as Animation;
  });
  // What the browser lists: the animations a target still holds, not those cancelled or ended.
  vi.spyOn(Element.prototype, 'getAnimations').mockImplementation(function (this: Element) {
    const own = played
      .filter((p) => p.target === this && !p.animation.cancelled && !p.animation.done)
      .map((p) => p.animation);
    return (themeFlips ? [fakeAnimation(), ...own] : own) as unknown as Animation[];
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('[data-knob-track]')) return rectOf(TRACK.left, TRACK.top, 300, 700);
    if (this.matches('[data-knob-slide]')) return flight;
    if (this.matches('[data-knob], [data-knob-land], a')) return FAR;
    return rectOf(0, 0, 0, 0);
  });
}

const slides = () => played.filter((p) => p.target.hasAttribute('data-knob-slide'));
const lands = () => played.filter((p) => p.target.hasAttribute('data-knob-land'));
const hides = () => played.filter((p) => p.target.hasAttribute('data-knob'));
/** Everything the knob is animated by, whichever element carries it. */
const knobMotion = () =>
  played
    .filter((p) => p.target.matches('[data-knob], [data-knob-slide], [data-knob-land]'))
    .map((p) => p.keyframes);
/** Time passing: every animation still playing has ended. */
const settle = () => act(async () => void played.forEach((p) => p.animation.finish()));

/* ─────────────────────────────────────── the setup ─────────────────────────────────────── */

const media = { reduced: false };
let restoreLayout: () => void;

beforeEach(() => {
  who.role = 'user';
  who.status = 'signedIn';
  who.desktop = true;
  who.version = 0;
  media.reduced = false;
  played = [];
  flight = FAR;
  themeFlips = false;
  scrolledBy = 0;
  kind = 'panel';
  useSettings.setState(useSettings.getInitialState(), true);
  vi.stubGlobal('__APP_VERSION__', '0.0.0');
  // The scroll area and the dock measure with an observer jsdom does not have.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('prefers-reduced-motion') && media.reduced;
    },
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
    onchange: null,
  }));
  restoreLayout = stubLayout();
  record();
});
afterEach(() => {
  cleanup();
  document.head.querySelectorAll('[data-test-radii]').forEach((style) => style.remove());
  document.body.innerHTML = '';
  restoreLayout();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/* ───────────────────────────────────── what the pins read ───────────────────────────────────── */

// The routes each navigation draws a row for, written out rather than read off the code.
const USER_ROUTES = [
  '/',
  '/transactions',
  '/overview',
  '/balances',
  '/payouts',
  '/yield',
  '/attributes',
  '/seasonality',
  '/portfolio',
  '/allocation',
  '/settings',
  '/profile',
];
const ADMIN_ROUTES = ['/admin/users', '/admin/archive', '/settings', '/profile'];
// The four the dock holds are in no sheet.
const DOCKED = ['/overview', '/yield', '/balances', '/payouts'];
const SHEET_USER = USER_ROUTES.filter((to) => !DOCKED.includes(to));
const SHEET_ADMIN = ['/settings', '/profile'];
/** A route each navigation holds, away from the first row and from Settings. */
const HELD: Record<Kind, string> = { panel: '/yield', rail: '/yield', sheet: '/attributes' };
/** Route changes from `HELD` through every kind of move: between rows, into the foot and within it,
 *  out to a route no row holds, and back in. */
const SEQUENCE: Record<Kind, string[]> = {
  panel: ['/yield', '/transactions', '/settings', '/profile', '/nowhere', '/overview'],
  rail: ['/yield', '/transactions', '/settings', '/profile', '/nowhere', '/overview'],
  sheet: ['/seasonality', '/transactions', '/settings', '/profile', '/nowhere', '/portfolio'],
};

/** The one knob stands in the one current link of `nav`, and in nothing else. */
function expectKnobOn(nav: HTMLElement, path: string) {
  const current = nav.querySelectorAll('[aria-current="page"]');
  expect(current, `${path}: one link is current`).toHaveLength(1);
  expect(current[0]!.getAttribute('href')).toBe(path);
  const found = knobs(nav);
  expect(found, `${path}: one knob in the navigation`).toHaveLength(1);
  expect(found[0]!.closest('a'), `${path}: the knob is not in the current link`).toBe(current[0]);
  expect(found[0]!.closest('button'), `${path}: the knob is in a button`).toBeNull();
}

function expectNoKnob(nav: HTMLElement) {
  expect(knobs(nav), 'a knob stands where no row is current').toHaveLength(0);
  expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
}

/* ─────────────────────────────── the harness, calibrated ─────────────────────────────── */

// Green before the knob: what every motion test below reads is answered here as it is meant to be.
describe('the harness answers as a browser would', () => {
  it('places a link in its track and a knob in its link, by the href', () => {
    document.body.innerHTML =
      '<div data-knob-track><div data-radix-scroll-area-viewport>' +
      '<a href="/yield"><span data-knob></span></a>' +
      '<a href="/settings"><span data-knob></span></a>' +
      '<a href="/profile"><span data-knob></span></a></div></div>';
    paintRadii();
    const [yielded, settings, profile] = knobs(document.body);
    const row = link(document.body, '/yield');
    expect(row.offsetParent).toBe(document.querySelector('[data-knob-track]'));
    expect(yielded!.offsetParent).toBe(row);
    expect(document.querySelector<HTMLElement>('[data-knob-track]')!.offsetParent).toBeNull();
    expect([row.offsetLeft, row.offsetTop, row.offsetWidth, row.offsetHeight]).toEqual([
      14, 388, 206, 44,
    ]);
    expect([yielded!.offsetLeft, yielded!.offsetTop]).toEqual([0, 0]);
    expect([yielded!.offsetWidth, yielded!.offsetHeight]).toEqual([206, 44]);
    // The foot's items stand outside the Scroller, wider than the rows in it.
    expect([settings!.offsetWidth, settings!.offsetHeight]).toEqual([224, 44]);
    expect([profile!.offsetWidth, profile!.offsetHeight]).toEqual([224, 36]);
    expect(getComputedStyle(yielded!).borderRadius).toBe('12px');
    expect(getComputedStyle(profile!).borderRadius).toBe('9px');
  });

  // A slide changes size where the design's boxes do: in the panel between a row and the foot, and
  // in the foot between Settings and the address row; in the sheet only the latter; in the rail never.
  it.each(KINDS)(
    'sizes the rows, Settings and the address row of the %s as the design does',
    (as) => {
      kind = as;
      const [row, settings, mine] = [HELD[as], '/settings', '/profile'].map((to) => placed(to));
      expect(sameSize(row!, settings!), 'a row and Settings').toBe(as !== 'panel');
      expect(sameSize(settings!, mine!), 'Settings and the address row').toBe(as === 'rail');
      expect(sameSize(row!, mine!), 'a row and the address row').toBe(as === 'rail');
    },
  );

  it('reads a box only for the track and the slide knob, and lists what still plays', () => {
    document.body.innerHTML =
      '<div data-knob-track><span data-knob-slide></span><span data-knob-land></span>' +
      '<a href="/yield"><span data-knob></span></a></div>';
    const track = document.querySelector<HTMLElement>('[data-knob-track]')!;
    const traveller = document.querySelector<HTMLElement>('[data-knob-slide]')!;
    const land = document.querySelector<HTMLElement>('[data-knob-land]')!;
    expect(track.getBoundingClientRect().left).toBe(TRACK.left);
    expect(traveller.getBoundingClientRect().left).toBe(7000);
    expect(land.getBoundingClientRect().left).toBe(7000);
    flight = rectOf(1, 2, 3, 4);
    expect(traveller.getBoundingClientRect().left).toBe(1);
    expect(land.getBoundingClientRect().left, 'the land knob stands where the slide is').toBe(7000);
    expect(link(document.body, '/yield').getBoundingClientRect().left).toBe(7000);
    expect(traveller.getAnimations()).toHaveLength(0);
    const first = traveller.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150 });
    expect(traveller.getAnimations()).toHaveLength(1);
    expect(traveller.getAnimations()[0]).toBe(first);
    expect(played).toHaveLength(1);
    played[0]!.animation.finish();
    expect(traveller.getAnimations()).toHaveLength(0);
    traveller.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150 }).cancel();
    expect(traveller.getAnimations()).toHaveLength(0);
  });

  // A knob's size is read when `animate` is called, so a later write must not reach what is recorded.
  it('records the inline size and radius a target has when it is animated', () => {
    document.body.innerHTML = '<span data-knob-slide></span>';
    const traveller = document.querySelector<HTMLElement>('[data-knob-slide]')!;
    Object.assign(traveller.style, { width: '10px', height: '20px', borderRadius: '3px' });
    traveller.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150 });
    traveller.style.width = '99px';
    expect(played[0]!.inline).toEqual({ width: '10px', height: '20px', borderRadius: '3px' });
  });

  it('answers a hidden knob as unseen, and the cross-fade a test paints for the land knob', () => {
    document.body.innerHTML = '<span data-knob-land class="opacity-0"></span>';
    paintRadii();
    const land = document.querySelector<HTMLElement>('[data-knob-land]')!;
    expect(getComputedStyle(land).opacity).toBe('0');
    crossFaded(0.5);
    expect(getComputedStyle(land).opacity).toBe('0.5');
  });
});

/* ───────────────────────────────── the knob stands on the current row ───────────────────────────────── */

describe('the knob stands on the current row', () => {
  it.each(['panel', 'rail'] as const)(
    "puts a user's %s knob on the one current row of each route",
    async (as) => {
      for (const path of USER_ROUTES) {
        const { nav } = await open(path, as);
        expectKnobOn(nav, path);
        cleanup();
      }
    },
  );

  it.each(['panel', 'rail'] as const)(
    "puts the super-admin's %s knob on the one current row of each route",
    async (as) => {
      who.role = 'super_admin';
      for (const path of ADMIN_ROUTES) {
        const { nav } = await open(path, as);
        expectKnobOn(nav, path);
        cleanup();
      }
    },
  );

  it("puts a user's sheet knob on the row of each route the sheet holds", async () => {
    for (const path of SHEET_USER) {
      const { nav } = await open(path, 'sheet');
      expectKnobOn(nav, path);
      cleanup();
    }
  });

  it("puts the super-admin's sheet knob on Settings and the address row", async () => {
    who.role = 'super_admin';
    for (const path of SHEET_ADMIN) {
      const { nav } = await open(path, 'sheet');
      expectKnobOn(nav, path);
      cleanup();
    }
  });

  // The dock holds these four, and a route nothing holds has no row: no knob, and no current link.
  it.each(['/overview', '/yield', '/balances', '/payouts', '/nowhere'])(
    'draws no knob in the sheet on %s, which it holds no row for',
    async (path) => {
      const { nav } = await open(path, 'sheet');
      expectNoKnob(nav);
    },
  );

  // The analytics routes the dock leaves, in the sidebar's order. Read on a route off the group and on
  // one in it, where its rows stand in three bands.
  it.each(['/settings', '/seasonality'])(
    "lists the sheet's analytics group as Атрибути, Сезонність, Портфель, Розподіл on %s",
    async (path) => {
      const { nav } = await open(path, 'sheet');
      const caption = within(nav).getByRole('button', {
        name: uk.nav.collapseGroup(uk.nav.groupAnalytics),
      });
      const rows = [...caption.parentElement!.querySelectorAll('a')].filter(
        (a) => caption.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(rows.map((a) => a.textContent)).toEqual([
        'Атрибути',
        'Сезонність',
        'Портфель',
        'Розподіл',
      ]);
    },
  );

  // On a route the sheet holds, the page's own link in the sheet has `aria-current`, so no tab does.
  it.each([
    ['/attributes', true],
    ['/allocation', true],
    ['/balances', false],
    ['/payouts', false],
  ])("marks the dock's «Ще» current on %s: %s", (path, current) => {
    mount(path, 'sheet');
    expect(document.getElementById(NAV_TRIGGER_ID)!.hasAttribute('data-current')).toBe(current);
    const tab = document.querySelector('[data-dock] a[aria-current="page"]');
    expect(tab?.getAttribute('href') ?? null, 'the dock marks the wrong tab').toBe(
      current ? null : path,
    );
  });

  it.each(['panel', 'rail', 'sheet'] as const)(
    'draws no knob in the %s on a route nothing holds',
    async (as) => {
      const { nav } = await open('/nowhere', as);
      expectNoKnob(nav);
      expect(tracks(nav), 'the track is drawn, hiding its traveller').toHaveLength(1);
    },
  );

  it.each(['panel', 'rail'] as const)('keeps the knob out of «Вийти» in the %s', async (as) => {
    const { nav } = await open('/settings', as);
    const out = [...nav.querySelectorAll('button')].filter((b) =>
      [b.getAttribute('aria-label'), b.textContent].includes(uk.auth.signOut),
    );
    expect(out, 'the sign-out is not drawn once').toHaveLength(1);
    expect(out[0]!.querySelector('[data-knob]')).toBeNull();
    expectKnobOn(nav, '/settings');
  });

  // Signed out, «Увійти» is a plain link and `/sign-in/x` falls into the shell, which marks nothing.
  it.each(KINDS)('keeps the knob out of «Увійти» in the %s', async (as) => {
    who.status = 'signedOut';
    const { nav } = await open('/sign-in/x', as);
    const entry = nav.querySelector('a[href="/sign-in"]');
    expect(entry, '«Увійти» is not drawn').not.toBeNull();
    expect(entry!.querySelector('[data-knob]')).toBeNull();
    expectNoKnob(nav);
    cleanup();
    const settings = await open('/settings', as);
    expectKnobOn(settings.nav, '/settings');
    expect(
      settings.nav.querySelector('a[href="/sign-in"]')!.querySelector('[data-knob]'),
    ).toBeNull();
  });

  // The knob is drawn in the link, in the rail in the box that is drawn: 44 × 44, which the link wraps.
  it('stands in the link in the panel and the sheet, and in the drawn box in the rail', async () => {
    for (const as of KINDS) {
      const { nav } = await open(HELD[as], as);
      const [knob] = knobs(nav);
      const current = nav.querySelector('[aria-current="page"]')!;
      if (as === 'rail') {
        expect(knob!.parentElement!.tagName).toBe('SPAN');
        expect(classes(knob!.parentElement!)).toContain('size-11');
        expect(knob!.parentElement!.parentElement).toBe(current);
      } else {
        expect(knob!.parentElement).toBe(current);
      }
      cleanup();
    }
  });

  // Green before the knob: Layout.test.tsx pins the dock's, and the navigations keep one each.
  it.each(KINDS)('marks one link current in the %s, and no knob is a current mark', async (as) => {
    const { nav } = await open(HELD[as], as);
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(nav.querySelectorAll('[aria-current]')).toHaveLength(1);
    for (const el of [...knobs(nav), ...travellers(nav), ...landings(nav), ...tracks(nav)]) {
      expect(el.hasAttribute('aria-current')).toBe(false);
      expect(el.hasAttribute('data-current')).toBe(false);
    }
  });
});

/* ─────────────────────────────────────── a folded group ─────────────────────────────────────── */

describe('a folded group keeps the knob on its current row', () => {
  const FOLDED: [group: string, path: string, role: 'user' | 'super_admin', as: Kind][] = [
    ['entry', '/transactions', 'user', 'panel'],
    ['entry', '/', 'user', 'panel'],
    ['analytics', '/portfolio', 'user', 'panel'],
    ['admin', '/admin/archive', 'super_admin', 'panel'],
    ['admin', '/admin/users', 'super_admin', 'panel'],
    ['entry', '/transactions', 'user', 'sheet'],
    ['analytics', '/portfolio', 'user', 'sheet'],
  ];

  it.each(FOLDED)(
    'leaves the %s group folded around %s with the knob on its row, in no inert band (%s, %s)',
    async (group, path, role, as) => {
      who.role = role;
      useSettings.setState({ collapsedNavGroups: [group] });
      const { nav } = await open(path, as);
      expectKnobOn(nav, path);
      for (const el of knobs(nav)) {
        expect(el.closest('[inert]'), 'the knob stands in a hidden band').toBeNull();
      }
      // The group is folded for real: the rows round the current one are in a band that is inert.
      const hidden = [...nav.querySelectorAll('a')].filter((a) => a.closest('[inert]'));
      expect(hidden.length, 'no row is folded away').toBeGreaterThan(0);
      expect(hidden.map((a) => a.getAttribute('href'))).not.toContain(path);
    },
  );

  it.each(['panel', 'sheet'] as const)(
    'rides the fold in the %s: the same knob, on its row, with no slide, as the group closes and opens',
    async (as) => {
      const path = as === 'panel' ? '/yield' : '/portfolio';
      const other = as === 'panel' ? '/overview' : '/attributes';
      const { nav } = await open(path, as);
      const [knob] = knobs(nav);
      expect(knob, 'no knob to ride the fold').toBeDefined();
      const press = (name: string) =>
        act(async () => void fireEvent.click(within(nav).getByRole('button', { name })));

      await press(uk.nav.collapseGroup(uk.nav.groupAnalytics));
      expect(link(nav, other).closest('[inert]'), 'the group did not fold').not.toBeNull();
      expect(knobs(nav)).toHaveLength(1);
      expect(knobs(nav)[0], 'the knob was remade by the fold').toBe(knob);
      expect(knob!.closest('[inert]')).toBeNull();

      await press(uk.nav.expandGroup(uk.nav.groupAnalytics));
      expect(link(nav, other).closest('[inert]'), 'the group did not open').toBeNull();
      expect(knobs(nav)[0], 'the knob was remade by the opening').toBe(knob);
      expectKnobOn(nav, path);
      expect(knobMotion(), 'the knob moved while the group folded').toEqual([]);
    },
  );
});

/* ─────────────────────────────────── the knob slides to the row chosen ─────────────────────────────────── */

/** A keyframe's `scale` as the two numbers it reads, across and down; one number is both. */
const scaleOf = (frame: Keyframe): [number, number] => {
  const [across = NaN, down = across] = String(frame.scale).trim().split(/\s+/).map(Number);
  return [across, down];
};
const PX = /^-?\d+(\.\d+)?px$/;
/** All a keyframe may hold: a size or a radius in one is laid out or painted, which the compositor
 *  cannot do. */
const COMPOSITED = ['opacity', 'scale', 'translate'];
const nameOf = (p: Played) =>
  p.target.hasAttribute('data-knob-land') ? 'the land knob' : 'the slide knob';

/** A knob's keyframe: where its corner stands, how far it is scaled from there, how opaque it is. */
function expectFrame(
  p: Played,
  index: 0 | 1,
  want: { at: Place; scale: [number, number]; opacity: number },
) {
  const frame = p.keyframes[index]!;
  const label = `${nameOf(p)}, keyframe ${index}`;
  expect(
    Object.keys(frame).sort(),
    `${label} holds more or less than the compositor takes`,
  ).toEqual(COMPOSITED);
  expect(frame.translate, `${label}: its place`).toBe(`${want.at.x}px ${want.at.y}px`);
  const [across, down] = scaleOf(frame);
  expect(across, `${label}: its scale across`).toBeCloseTo(want.scale[0], 3);
  expect(down, `${label}: its scale down`).toBeCloseTo(want.scale[1], 3);
  expect(frame.opacity, `${label}: its opacity`).toBe(want.opacity);
}

/** A knob's size and radius, written inline before it plays, in px. */
function expectInline(p: Played, size: Place) {
  const { width, height, borderRadius } = p.inline;
  for (const value of [width, height, borderRadius]) {
    expect(value, `${nameOf(p)} is not drawn at a size in px`).toMatch(PX);
  }
  expect(parseFloat(width), `${nameOf(p)}: its width`).toBeCloseTo(size.width, 2);
  expect(parseFloat(height), `${nameOf(p)}: its height`).toBeCloseTo(size.height, 2);
  expect(parseFloat(borderRadius), `${nameOf(p)}: its radius`).toBeCloseTo(size.radius, 2);
}

/** One travel of the traveller, `slide` and `land` as played: the slide knob is the old box and ends
 *  on the new place; where the size or radius differs a land knob is the new box and starts on the
 *  old place, and the two cross-fade over one place and one ease. */
function expectTravel(
  nav: HTMLElement,
  slide: Played | undefined,
  land: Played | undefined,
  from: Place,
  to: Place,
) {
  expect(slide, 'the traveller did not slide').toBeDefined();
  expect(slide!.target).toBe(travellers(nav)[0]);
  expect(slide!.keyframes, 'a slide is two keyframes').toHaveLength(2);
  const changes = !sameSize(from, to);
  expectFrame(slide!, 0, { at: from, scale: [1, 1], opacity: 1 });
  expectFrame(slide!, 1, {
    at: to,
    scale: [to.width / from.width, to.height / from.height],
    opacity: changes ? 0 : 1,
  });
  expectInline(slide!, from);
  expect(slide!.options).toMatchObject({ duration: 300, easing: EASE_SOFT });
  if (!changes) {
    expect(land, 'the land knob played for a slide of one size').toBeUndefined();
    return;
  }
  expect(land, 'a slide between two sizes plays no land knob').toBeDefined();
  expect(land!.target).toBe(landings(nav)[0]);
  expect(land!.keyframes, 'a land is two keyframes').toHaveLength(2);
  expectFrame(land!, 0, {
    at: from,
    scale: [from.width / to.width, from.height / to.height],
    opacity: 0,
  });
  expectFrame(land!, 1, { at: to, scale: [1, 1], opacity: 1 });
  expectInline(land!, to);
  expect(land!.options).toMatchObject({ duration: 300, easing: EASE_SOFT });
}

/** One slide of the traveller from `from` to `to`, and the new row's knob hidden while it passes. */
function expectSlide(nav: HTMLElement, from: string, to: string, scroll = 0) {
  const [a, b] = [placed(from, scroll), placed(to, scroll)];
  expect(slides(), 'the traveller did not slide once').toHaveLength(1);
  expectTravel(nav, slides()[0], lands()[0], a, b);
  expect(lands(), 'the land knob plays once between two sizes, and not between one').toHaveLength(
    sameSize(a, b) ? 0 : 1,
  );
  expect(hides(), "the new row's knob is not hidden for the slide").toHaveLength(1);
  const [hide] = hides();
  expect(hide!.target.closest('a')).toBe(link(nav, to));
  expect(hide!.keyframes).toEqual([{ opacity: 0 }, { opacity: 0 }]);
  expect(hide!.options).toMatchObject({ duration: 300 });
  expectKnobOn(nav, to);
}

describe('the knob slides to the row chosen', () => {
  const PANEL: [string, string, string][] = [
    ['a tap on another row of one group', '/overview', '/yield'],
    ['a move across the group rule', '/transactions', '/overview'],
    ['a move up across the group rule', '/attributes', '/transactions'],
    ['a move into Settings', '/portfolio', '/settings'],
    ['a move out of Settings', '/settings', '/overview'],
    ['a move from Settings to the address row', '/settings', '/profile'],
    ['a move from the address row to a group', '/profile', '/transactions'],
  ];
  const SHEET: [string, string, string][] = [
    ['a tap on another row of one group', '/attributes', '/seasonality'],
    ['a move across the groups', '/transactions', '/attributes'],
    ['a move into Settings', '/portfolio', '/settings'],
    ['a move from Settings to the address row', '/settings', '/profile'],
    ['a move from the address row to a group', '/profile', '/seasonality'],
  ];

  describe.each(KINDS)('in the %s', (as) => {
    it.each(as === 'sheet' ? SHEET : PANEL)(
      'slides on %s, 300 ms on the soft ease, from the old row to the new',
      async (_label, from, to) => {
        const { nav } = await open(from, as);
        await tap(nav, to);
        expectSlide(nav, from, to);
      },
    );
  });

  it("slides the super-admin's knob between its rows and into Settings", async () => {
    who.role = 'super_admin';
    const { nav } = await open('/admin/users');
    await tap(nav, '/admin/archive');
    expectSlide(nav, '/admin/users', '/admin/archive');
    await settle();
    played.length = 0;
    await tap(nav, '/settings');
    expectSlide(nav, '/admin/archive', '/settings');
  });

  // A slide is one change of the path under a mounted track: `main.tsx` mounts under StrictMode.
  it.each([
    ['one size', '/overview', '/yield'],
    ['two sizes', '/portfolio', '/settings'],
  ])('slides once under StrictMode, between %s', async (_label, from, to) => {
    const { nav } = await open(from, 'panel', { strict: true });
    await tap(nav, to);
    expectSlide(nav, from, to);
  });

  it('slides on Back as on a tap', async () => {
    const { router, nav } = await open('/overview');
    await tap(nav, '/yield');
    await settle();
    await tap(nav, '/attributes');
    await settle();
    played.length = 0;
    await back(router);
    expectSlide(nav, '/attributes', '/yield');
  });

  // The slide is the row's own place, so a traveller that stands far off is not read once it rests.
  it('starts a slide from the old row once the last one has ended', async () => {
    const { nav } = await open('/overview');
    await tap(nav, '/yield');
    await settle();
    flight = rectOf(100, 250, 200, 40);
    played.length = 0;
    await tap(nav, '/attributes');
    expectSlide(nav, '/yield', '/attributes');
  });

  // Radius-only is a size change too: a place has no other. A rule after the base one sets
  // Seasonality's.
  it('cross-fades two radii of one size, with a land knob', async () => {
    const { nav } = await open('/attributes', 'sheet');
    paint(radiusRule('a[href="/seasonality"], a[href="/seasonality"] *', '20px'));
    await tap(nav, '/seasonality');
    expectTravel(nav, slides()[0], lands()[0], placed('/attributes'), {
      ...placed('/seasonality'),
      radius: 20,
    });
  });

  // The traveller is a cross-fade of two knobs of fixed size, so every size, radius and scale it
  // is drawn at comes from an item's box, whichever way it goes.
  it.each([
    ['a row to Settings', 'panel', '/yield', '/settings'],
    ['Settings to the address row', 'panel', '/settings', '/profile'],
    ['the address row to a row', 'panel', '/profile', '/yield'],
    ['Settings to the address row', 'sheet', '/settings', '/profile'],
  ] as const)(
    'draws both knobs as the old box at the start and the new at the end: %s in the %s',
    async (_label, as, from, to) => {
      const { nav } = await open(from, as);
      await tap(nav, to);
      const [slide, land] = [slides()[0]!, lands()[0]!];
      expect(land, 'a slide between two sizes plays no land knob').toBeDefined();
      const ends = [placed(from), placed(to)] as const;
      for (const index of [0, 1] as const) {
        for (const knob of [slide, land]) {
          const [across, down] = scaleOf(knob.keyframes[index]!);
          const item = ends[index];
          expect(
            parseFloat(knob.inline.width) * across,
            `${nameOf(knob)} is not as wide`,
          ).toBeCloseTo(item.width, 1);
          expect(
            parseFloat(knob.inline.height) * down,
            `${nameOf(knob)} is not as high`,
          ).toBeCloseTo(item.height, 1);
          expect(knob.keyframes[index]!.translate, `${nameOf(knob)} is not on the item`).toBe(
            `${item.x}px ${item.y}px`,
          );
        }
      }
      // The knob that is opaque at an end is unscaled there, so its corners are the item's own.
      expect(slide.keyframes[0]!.opacity).toBe(1);
      expect(scaleOf(slide.keyframes[0]!)).toEqual([1, 1]);
      expect(parseFloat(slide.inline.borderRadius)).toBeCloseTo(ends[0].radius, 2);
      expect(land.keyframes[1]!.opacity).toBe(1);
      expect(scaleOf(land.keyframes[1]!)).toEqual([1, 1]);
      expect(parseFloat(land.inline.borderRadius)).toBeCloseTo(ends[1].radius, 2);
      // And the other is unseen there, whichever box it draws.
      expect(slide.keyframes[1]!.opacity).toBe(0);
      expect(land.keyframes[0]!.opacity).toBe(0);
    },
  );

  // The compositor takes a place, a scale and an opacity; a size or a radius in a keyframe falls the
  // slide to the main thread, which freezes while the new screen renders.
  it.each(KINDS)('animates nothing but translate, scale and opacity in the %s', async (as) => {
    const { router } = await open(HELD[as], as);
    for (const to of SEQUENCE[as]) {
      await go(router, to);
      await settle();
    }
    expect(slides().length, 'the journey slid nowhere').toBeGreaterThan(0);
    for (const keyframes of knobMotion()) {
      for (const frame of keyframes) {
        expect(
          Object.keys(frame).filter((key) => !COMPOSITED.includes(key)),
          `a keyframe holds ${JSON.stringify(frame)}`,
        ).toEqual([]);
      }
    }
    expect(lands().length > 0, 'a land knob where a size changes, and nowhere else').toBe(
      as !== 'rail',
    );
  });

  it('starts a slide from the old row while the theme cross-fades', async () => {
    const { nav } = await open('/overview');
    themeFlips = true;
    await tap(nav, '/settings');
    expectSlide(nav, '/overview', '/settings');
  });

  it('turns from where the traveller stands when a row is chosen mid-slide', async () => {
    const { nav } = await open('/overview');
    await tap(nav, '/yield');
    const [first] = slides();
    // The traveller is part of the way, 80 right of the track and 150 below its top, drawn at the
    // size of a row: no size is under way.
    flight = rectOf(TRACK.left + 80, TRACK.top + 150, 206, 44);
    await tap(nav, '/attributes');
    expect(slides(), 'the second choice did not slide').toHaveLength(2);
    const second = slides()[1]!;
    expectTravel(
      nav,
      second,
      undefined,
      { x: 80, y: 150, width: 206, height: 44, radius: 12 },
      placed('/attributes'),
    );
    // The first slide is not left playing under the second.
    expect(first!.animation.cancel, 'the traveller still plays the first slide').toHaveBeenCalled();
    expect(
      travellers(nav)[0]!
        .getAnimations()
        .map((a) => a as unknown),
      'the traveller plays more than the second slide',
    ).toEqual([second.animation]);
    expect(lands(), 'the land knob played a slide of one size').toEqual([]);
    expectKnobOn(nav, '/attributes');
  });

  // The box stood in is the slide knob's, so the turn's size is its rect, not an item's.
  it('turns a slide of one size to an item of another from the size it stands at', async () => {
    const { nav } = await open('/overview');
    await tap(nav, '/yield');
    flight = rectOf(TRACK.left + 80, TRACK.top + 150, 200, 40);
    await tap(nav, '/settings');
    expect(lands(), 'the second slide plays one land knob').toHaveLength(1);
    expectTravel(
      nav,
      slides()[1],
      lands()[0],
      { x: 80, y: 150, width: 200, height: 40, radius: 12 },
      placed('/settings'),
    );
  });

  // The traveller's radius is the two knobs' by how far the cross-fade has gone, which is the land
  // knob's opacity; a knob a test fades is read as the browser would read it.
  it.each([
    [0, 12],
    [0.5, 10.5],
    [1, 9],
  ])(
    'turns a slide between two sizes with the land knob at %s opacity, at a radius of %s px',
    async (opacity, radius) => {
      const { nav } = await open('/settings');
      await tap(nav, '/profile');
      const [first, firstLand] = [slides()[0]!, lands()[0]!];
      expect(firstLand, 'a slide between two sizes plays no land knob').toBeDefined();
      crossFaded(opacity);
      flight = rectOf(TRACK.left + 80, TRACK.top + 150, 210, 40);
      await tap(nav, '/yield');
      expect(slides(), 'the second choice did not slide').toHaveLength(2);
      expect(lands(), 'the second choice did not land').toHaveLength(2);
      const [second, secondLand] = [slides()[1]!, lands()[1]!];
      expectTravel(
        nav,
        second,
        secondLand,
        { x: 80, y: 150, width: 210, height: 40, radius },
        placed('/yield'),
      );
      // Neither of the first slide's knobs is left playing under the second.
      expect(
        first.animation.cancel,
        'the slide knob still plays the first slide',
      ).toHaveBeenCalled();
      expect(
        firstLand.animation.cancel,
        'the land knob still plays the first land',
      ).toHaveBeenCalled();
      expect(
        travellers(nav)[0]!
          .getAnimations()
          .map((a) => a as unknown),
        'the slide knob plays more than the second slide',
      ).toEqual([second.animation]);
      expect(
        landings(nav)[0]!
          .getAnimations()
          .map((a) => a as unknown),
        'the land knob plays more than the second land',
      ).toEqual([secondLand.animation]);
      expectKnobOn(nav, '/yield');
    },
  );

  describe.each(['panel', 'rail'] as const)('with the %s scrolled', (as) => {
    // The rows scroll inside the Scroller and Settings stands outside it: a place is the row's
    // offset less the scroll of every ancestor below the track.
    it('takes the scroll from a row inside the Scroller and none from Settings', async () => {
      scrolledBy = 30;
      const { nav } = await open('/yield', as);
      await tap(nav, '/settings');
      expectSlide(nav, '/yield', '/settings', 30);
      await settle();
      played.length = 0;
      await tap(nav, '/overview');
      expectSlide(nav, '/settings', '/overview', 30);
    });
  });

  // The sheet's one Scroller holds the track, so the scroll is above it and no row is less.
  it('takes no scroll in the sheet, where the Scroller holds the track', async () => {
    scrolledBy = 30;
    const { nav } = await open('/attributes', 'sheet');
    expect(
      tracks(nav)[0]!.closest('[data-radix-scroll-area-viewport]'),
      'the sheet track is not inside its Scroller',
    ).not.toBeNull();
    await tap(nav, '/seasonality');
    expectSlide(nav, '/attributes', '/seasonality', 30);
  });

  /** How much of the track the traveller is cut from, above and below. */
  const cut = (nav: HTMLElement) => {
    const clip = travellers(nav)[0]!.parentElement!.style.clipPath;
    const read = /^inset\(([\d.]+)px 0px ([\d.]+)px\)$/.exec(clip);
    return read ? [Number(read[1]), Number(read[2])] : clip;
  };
  const UNDER = TRACK_HEIGHT - BAND.top - BAND.height;

  // At rest the Scroller cuts a half-scrolled row's knob, so the traveller is cut there too; with one
  // end in the foot it must cross the Scroller's lower edge.
  it.each([
    ['between two rows', '/yield', '/overview', [BAND.top, UNDER]],
    ['into Settings', '/yield', '/settings', [BAND.top, 0]],
    ['out of Settings', '/settings', '/yield', [BAND.top, 0]],
    ['inside the foot', '/settings', '/profile', ''],
    ['to a route nothing holds', '/yield', '/nowhere', [BAND.top, UNDER]],
  ] as const)('cuts the traveller to the rows %s', async (_label, from, to, expected) => {
    const { router, nav } = await open(from);
    await go(router, to);
    expect(slides()).toHaveLength(1);
    expect(cut(nav)).toEqual(expected);
  });

  it('keeps the foot open when a slide out of it is turned', async () => {
    const { nav } = await open('/settings');
    await tap(nav, '/yield');
    flight = rectOf(TRACK.left + 14, TRACK.top + 650, 232, 44);
    await tap(nav, '/overview');
    expect(cut(nav)).toEqual([BAND.top, 0]);
  });

  it('keeps the cut when a slide into the foot is turned inside it', async () => {
    const { nav } = await open('/yield');
    await tap(nav, '/settings');
    flight = rectOf(TRACK.left + 14, TRACK.top + 60, 232, 44);
    await tap(nav, '/profile');
    expect(cut(nav)).toEqual([BAND.top, 0]);
  });

  it('cuts nothing in the sheet, whose Scroller holds the track', async () => {
    const { nav } = await open('/attributes', 'sheet');
    await tap(nav, '/seasonality');
    expect(cut(nav)).toBe('');
  });

  // The traveller does not scroll with the rows, so it would part from the one it goes to.
  it('ends a slide on its row when the rows scroll under it', async () => {
    const { nav } = await open('/overview');
    await tap(nav, '/yield');
    const [slide] = slides();
    const [hide] = hides();
    expect(slide!.animation.cancelled).toBe(false);
    await act(async () => void fireEvent.scroll(viewport(nav)));
    expect(slide!.animation.cancelled, 'the traveller slides on').toBe(true);
    expect(hide!.animation.cancelled, 'the row is left without its knob').toBe(true);
  });

  // Both knobs of the cross-fade stay put under a scroll as the one did, or the land knob would
  // finish a slide its row has left.
  it('ends a slide between two sizes on its row, both knobs, when the rows scroll under it', async () => {
    const { nav } = await open('/yield');
    await tap(nav, '/settings');
    const [slide, land, hide] = [slides()[0]!, lands()[0]!, hides()[0]!];
    expect(land, 'a slide between two sizes plays no land knob').toBeDefined();
    for (const p of [slide, land, hide]) expect(p.animation.cancelled).toBe(false);
    await act(async () => void fireEvent.scroll(viewport(nav)));
    expect(slide.animation.cancelled, 'the slide knob slides on').toBe(true);
    expect(land.animation.cancelled, 'the land knob slides on').toBe(true);
    expect(hide.animation.cancelled, 'the row is left without its knob').toBe(true);
  });

  // A row that changes bands in its group is a new element, which a transition cannot ease.
  it('eases the label and the glyph of the old row and the new over 150 ms, and no other', async () => {
    const style = document.createElement('style');
    style.setAttribute('data-test-radii', '');
    style.textContent =
      '.text-ink { color: rgb(1, 1, 1); } .text-sb-item { color: rgb(2, 2, 2); } ' +
      '.text-accent { color: rgb(3, 3, 3); } .text-sb-icon { color: rgb(4, 4, 4); }';
    const { nav } = await open('/overview');
    document.head.append(style);
    await tap(nav, '/yield');
    const eased = played.filter((p) => p.keyframes.some((k) => 'color' in k));
    const read = eased.map((p) => [
      p.target.closest('a')!.getAttribute('href'),
      p.target.tagName.toLowerCase(),
      p.keyframes[0]!.color,
    ]);
    expect(read).toEqual([
      ['/overview', 'a', 'rgb(1, 1, 1)'],
      ['/overview', 'svg', 'rgb(3, 3, 3)'],
      ['/yield', 'a', 'rgb(2, 2, 2)'],
      ['/yield', 'svg', 'rgb(4, 4, 4)'],
    ]);
    for (const p of eased) {
      expect(p.keyframes[1], 'it ends at the colour of its own class').toEqual({});
      expect(p.options).toMatchObject({ duration: 150 });
    }
  });

  it.each(['panel', 'rail'] as const)(
    'draws the Scroller of the %s inside the track, so the rows scroll with the knob',
    async (as) => {
      const { nav } = await open('/yield', as);
      expect(viewport(nav).closest('[data-knob-track]')).toBe(tracks(nav)[0]);
    },
  );
});

/* ───────────────────────────────────── a route no row holds ───────────────────────────────────── */

/** The slide knob alone fades in place, at the old item's size, with the land knob still. */
function expectFade(nav: HTMLElement, from: string) {
  expect(slides(), 'the traveller fades once').toHaveLength(1);
  const [fade] = slides();
  expect(fade!.target).toBe(travellers(nav)[0]);
  expect(fade!.keyframes).toHaveLength(2);
  const at = placed(from);
  expectFrame(fade!, 0, { at, scale: [1, 1], opacity: 1 });
  expectFrame(fade!, 1, { at, scale: [1, 1], opacity: 0 });
  expectInline(fade!, at);
  expect(fade!.options).toMatchObject({ duration: 150 });
  expect(lands(), 'the land knob played for a fade').toEqual([]);
}

describe('the knob where no row holds the route', () => {
  it.each(KINDS)('fades out in place over 150 ms in the %s', async (as) => {
    const from = HELD[as];
    const { router, nav } = await open(from, as);
    await go(router, '/nowhere');
    expectFade(nav, from);
    expect(hides(), 'a knob was animated where there is none').toEqual([]);
    expectNoKnob(nav);
  });

  // The fade is the old item's own box, whichever size that is.
  it.each([
    ['a row', 'panel', '/yield'],
    ['Settings', 'panel', '/settings'],
    ['the address row', 'panel', '/profile'],
    ['the address row', 'sheet', '/profile'],
  ] as const)('fades out from %s in the %s at its own size', async (_label, as, from) => {
    const { router, nav } = await open(from, as);
    await go(router, '/nowhere');
    expectFade(nav, from);
  });

  it.each(KINDS)('fades in over 150 ms in the %s, the traveller still', async (as) => {
    const to = HELD[as];
    const { router, nav } = await open('/nowhere', as);
    await go(router, to);
    expect(slides(), 'the traveller moved for a fade in').toEqual([]);
    expect(lands(), 'the land knob moved for a fade in').toEqual([]);
    expect(hides(), 'the new knob did not fade in once').toHaveLength(1);
    const [fade] = hides();
    expect(fade!.keyframes).toEqual([{ opacity: 0 }, {}]);
    expect(fade!.options).toMatchObject({ duration: 150 });
    expectKnobOn(nav, to);
    expect(fade!.target).toBe(knobs(nav)[0]);
  });

  // Held until the relay answers, the address row is laid out and current, and unseen.
  it.each(KINDS)('counts a held address row as none in the %s', async (as) => {
    const { router, nav } = await open('/profile', as);
    await answer({ status: 'unknown' });
    expect(link(nav, '/profile')!.closest('[inert]'), 'the row is not held').not.toBeNull();
    await go(router, '/settings');
    expect(slides(), 'the traveller left a row nobody sees').toEqual([]);
    expect(lands(), 'a land knob came from a row nobody sees').toEqual([]);
    expect(hides()).toHaveLength(1);
    expect(hides()[0]!.keyframes, 'Settings’ knob does not fade in').toEqual([{ opacity: 0 }, {}]);
    await settle();
    played.length = 0;
    await go(router, '/profile');
    expectFade(nav, '/settings');
  });

  it('fades out, fades in, then slides again', async () => {
    const { router, nav } = await open('/overview');
    await go(router, '/nowhere');
    await settle();
    await go(router, '/balances');
    await settle();
    expect(slides()).toHaveLength(1);
    played.length = 0;
    await tap(nav, '/yield');
    expectSlide(nav, '/balances', '/yield');
  });
});

/* ─────────────────────────────────── placed, never slid ─────────────────────────────────── */

describe('the knob is placed with no slide', () => {
  it.each(KINDS)('on the first paint and on a reload, in the %s', async (as) => {
    // The second pass is a reload: the same path, drawn again from nothing.
    for (let load = 0; load < 2; load += 1) {
      const { nav } = await open(HELD[as], as);
      expectKnobOn(nav, HELD[as]);
      expect(knobMotion(), `load ${load} moved the knob`).toEqual([]);
      cleanup();
    }
  });

  it('on the first paint under StrictMode', async () => {
    const { nav } = await open('/yield', 'panel', { strict: true });
    expectKnobOn(nav, '/yield');
    expect(knobMotion()).toEqual([]);
  });

  it('on opening the sheet, already on the current row', async () => {
    mount('/attributes', 'sheet');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await openSheet();
    expectKnobOn(root(), '/attributes');
    expect(knobMotion()).toEqual([]);
  });

  it('on the collapse and the expand of the sidebar, leaving one knob', async () => {
    await open('/yield', 'panel');
    const aside = document.getElementById(SIDEBAR_ID)!;
    await act(async () => void fireEvent.click(document.getElementById(SIDEBAR_COLLAPSE_ID)!));
    // The contents the toggle leaves stay for their fade, inert, and then go.
    expect(knobMotion(), 'the collapse moved the knob').toEqual([]);
    await waitFor(() => expect(tracks(aside)).toHaveLength(1), { timeout: 1000 });
    expectKnobOn(aside, '/yield');
    expect(knobs(document.body), 'a stray knob is left').toHaveLength(1);
    expect(classes(knobs(aside)[0]!.parentElement!)).toContain('size-11');

    await act(async () => void fireEvent.click(document.getElementById(NAV_TRIGGER_ID)!));
    expect(knobMotion(), 'the expand moved the knob').toEqual([]);
    await waitFor(() => expect(tracks(aside)).toHaveLength(1), { timeout: 1000 });
    expectKnobOn(aside, '/yield');
    expect(knobs(document.body), 'a stray knob is left').toHaveLength(1);
    expect(travellers(document.body)).toHaveLength(1);
    expect(landings(document.body)).toHaveLength(1);
    expect(knobMotion()).toEqual([]);
  });

  it('on crossing 768 either way, leaving no stray knob or track', async () => {
    await open('/attributes', 'panel');
    expectKnobOn(root(), '/attributes');
    await answer({ desktop: false });
    // The sheet is closed, so the shell below 768 draws none.
    expect(knobs(document.body)).toHaveLength(0);
    expect(tracks(document.body)).toHaveLength(0);
    kind = 'sheet';
    await openSheet();
    expectKnobOn(root(), '/attributes');
    expect(tracks(document.body)).toHaveLength(1);
    await answer({ desktop: true });
    kind = 'panel';
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expectKnobOn(root(), '/attributes');
    expect(knobs(document.body)).toHaveLength(1);
    expect(tracks(document.body)).toHaveLength(1);
    expect(knobMotion()).toEqual([]);
  });

  it.each([
    ['user', '/yield'],
    ['super_admin', '/admin/archive'],
  ] as const)('when the role arrives, a %s on %s', async (role, path) => {
    who.role = undefined;
    const { nav } = await open(path, 'panel');
    expect(knobs(nav), 'a knob stands before the role is known').toHaveLength(0);
    await answer({ role });
    expectKnobOn(nav, path);
    expect(knobMotion()).toEqual([]);
  });

  describe('under reduced motion', () => {
    it.each(KINDS)('places the knob on every route change in the %s, with no fade', async (as) => {
      media.reduced = true;
      const { router, nav } = await open(HELD[as], as);
      for (const to of SEQUENCE[as]) {
        await go(router, to);
        if (to === '/nowhere') expectNoKnob(nav);
        else expectKnobOn(nav, to);
      }
      await tap(nav, '/settings');
      expectKnobOn(nav, '/settings');
      await back(router);
      expect(knobMotion()).toEqual([]);
      expect(slides(), 'the slide knob played').toEqual([]);
      expect(lands(), 'the land knob played').toEqual([]);
    });

    it('slides again when motion is allowed again, between two sizes as between one', async () => {
      media.reduced = true;
      const { nav } = await open('/overview');
      await tap(nav, '/yield');
      expect(knobMotion()).toEqual([]);
      media.reduced = false;
      await tap(nav, '/attributes');
      expectSlide(nav, '/yield', '/attributes');
      await settle();
      played.length = 0;
      await tap(nav, '/settings');
      expectSlide(nav, '/attributes', '/settings');
    });
  });
});

/* ─────────────────────────────────── drawn as signed ─────────────────────────────────── */

describe('the knob and its track are drawn as signed', () => {
  const KNOB = [
    'glass-knob-tint',
    'absolute',
    'inset-0',
    '-z-10',
    'rounded-[inherit]',
    'pointer-events-none',
    'forced-colors:bg-[Highlight]',
    'forced-colors:forced-color-adjust-auto',
  ];

  it.each(KINDS)('draws the %s knob as a hidden glass layer behind the label', async (as) => {
    const { nav } = await open(HELD[as], as);
    const [knob] = knobs(nav);
    expect(knob!.tagName).toBe('SPAN');
    expect(knob!.getAttribute('aria-hidden')).toBe('true');
    expect(classes(knob!)).toEqual(expect.arrayContaining(KNOB));
    // At rest it shows, and only the slide hides it.
    expect(classes(knob!)).not.toContain('opacity-0');
  });

  it.each(KINDS)(
    'draws one track in the %s, with one hidden traveller that is never a link or a current mark',
    async (as) => {
      const { nav } = await open(HELD[as], as);
      expect(tracks(nav), 'not one track in the navigation').toHaveLength(1);
      expect(tracks(document.body), 'a track stands outside it').toHaveLength(1);
      const [track] = tracks(nav);
      expect(classes(track!)).toEqual(expect.arrayContaining(['relative', 'isolate']));
      expect(travellers(track!), 'not one traveller in the track').toHaveLength(1);
      const [traveller] = travellers(track!);
      expect(traveller!.tagName).toBe('SPAN');
      expect(traveller!.getAttribute('aria-hidden')).toBe('true');
      expect(classes(traveller!)).toEqual(
        expect.arrayContaining(['glass-knob-tint', 'opacity-0', 'origin-top-left']),
      );
      expect(classes(traveller!), 'only the land knob adds its light').not.toContain(
        'mix-blend-plus-lighter',
      );
      expect(traveller!.closest('a'), 'the traveller is in a link').toBeNull();
      expect(travellers(document.body)).toHaveLength(1);
    },
  );

  // The land knob is the traveller's other half, the new item's size: it fades in over the slide
  // knob, and adds its light so the glass does not dip where the two cross.
  it.each(KINDS)(
    'draws one hidden land knob beside the traveller in the %s, never a link or a current mark',
    async (as) => {
      const { nav } = await open(HELD[as], as);
      const [track] = tracks(nav);
      expect(landings(track!), 'not one land knob in the track').toHaveLength(1);
      expect(landings(document.body)).toHaveLength(1);
      const [land] = landings(track!);
      const [traveller] = travellers(track!);
      expect(land!.tagName).toBe('SPAN');
      expect(land!.getAttribute('aria-hidden')).toBe('true');
      expect(classes(land!)).toEqual(
        expect.arrayContaining([
          'glass-knob-tint',
          'opacity-0',
          'origin-top-left',
          'mix-blend-plus-lighter',
        ]),
      );
      expect(land!.parentElement, 'the land knob is cut or laid apart from the slide').toBe(
        traveller!.parentElement,
      );
      expect(land!.closest('a'), 'the land knob is in a link').toBeNull();
      expect(land!.hasAttribute('aria-current')).toBe(false);
    },
  );

  it('draws the sidebar as one track, whichever state it is in', async () => {
    await open('/yield', 'panel');
    expect(tracks(document.getElementById(SIDEBAR_ID)!)).toHaveLength(1);
    cleanup();
    await open('/yield', 'rail');
    expect(tracks(document.getElementById(SIDEBAR_ID)!)).toHaveLength(1);
  });

  const FORCED = [
    'forced-colors:text-[HighlightText]',
    'forced-colors:outline-[Highlight]',
    'forced-colors:forced-color-adjust-none',
    'forced-colors:[--focus-halo:0_0_#0000]',
  ];

  // The dock's current tab draws the same: bold ink on the knob, the platform's pair in forced colours.
  it.each(['panel', 'sheet'] as const)(
    'draws the current row of the %s bold and ink, with no fill, shadow or hover',
    async (as) => {
      for (const path of as === 'panel' ? ['/yield', '/settings', '/profile'] : ['/attributes']) {
        const { nav } = await open(path, as);
        const current = nav.querySelector('[aria-current="page"]')!;
        expect(classes(current)).toEqual(
          expect.arrayContaining(['font-bold', 'text-ink', ...FORCED]),
        );
        expect(classes(current)).not.toContain('font-normal');
        expect(
          classes(current).filter(
            (c) => /(^|:)bg-/.test(c) || c.includes('shadow-[') || c.startsWith('hover:'),
          ),
          `${path}: the knob draws the current row, not a fill, a shadow or a hover`,
        ).toEqual([]);
        const glyph = classes(current.querySelector('svg')!);
        expect(glyph).toEqual(
          expect.arrayContaining(['text-accent', 'forced-colors:text-[HighlightText]']),
        );
        expect(glyph).not.toContain('text-sb-icon');
        cleanup();
      }
    },
  );

  it.each(['panel', 'sheet'] as const)(
    'leaves every other row of the %s as it was, the veil on hover alone',
    async (as) => {
      const { nav } = await open(HELD[as], as);
      const rows = (as === 'sheet' ? SHEET_USER : USER_ROUTES).filter((to) => to !== HELD[as]);
      for (const to of rows) {
        const idle = link(nav, to);
        expect(classes(idle), to).toEqual(
          expect.arrayContaining([
            'font-normal',
            'text-sb-item',
            'hover:bg-sb-item-hover-bg',
            'hover:text-sb-item-hover',
          ]),
        );
        expect(classes(idle)).not.toContain('font-bold');
        expect(
          classes(idle).filter((c) => c.startsWith('forced-colors:')),
          `${to} is forced`,
        ).toEqual([]);
        expect(classes(idle.querySelector('svg')!)).toContain('text-sb-icon');
      }
    },
  );

  // The rail has no label, so the knob's shape and the glyph's hue are all it has; its link takes no
  // press and its box no fill or shadow of its own.
  it('draws the current item of the rail by the knob and the glyph alone', async () => {
    const { nav } = await open('/yield', 'rail');
    const current = nav.querySelector('[aria-current="page"]')!;
    expect(classes(current).filter((c) => c.startsWith('active:'))).toEqual([]);
    const box = current.querySelector('span')!;
    expect(classes(box)).toContain('size-11');
    expect(
      classes(box).filter((c) => c.includes('bg-accent-tint') || c.includes('shadow-[')),
      'the rail box paints a tint or an edge',
    ).toEqual([]);
    const glyph = classes(current.querySelector('svg')!);
    expect(glyph).toEqual(
      expect.arrayContaining(['text-accent', 'forced-colors:text-[HighlightText]']),
    );
    expect(glyph).not.toContain('text-sb-icon');
  });

  // A second `duration-` on a row, or on its glyph, would override the signed 150 ms; the glyph eases
  // on its own, since `--tw-duration` does not inherit.
  it.each(['panel', 'sheet'] as const)(
    'changes the label and glyph colour of each row of the %s in 150 ms, with no second duration',
    async (as) => {
      const { nav } = await open(HELD[as], as);
      for (const to of as === 'sheet' ? SHEET_USER : USER_ROUTES) {
        for (const el of [link(nav, to), link(nav, to).querySelector('svg')!]) {
          expect(
            classes(el).filter((c) => /(^|:)duration-/.test(c)),
            `${to} ${el.tagName}`,
          ).toEqual(['duration-150']);
        }
      }
    },
  );
});
