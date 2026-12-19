// @vitest-environment jsdom
// The collapse and the expand morph ONE glass card (rail-and-account-foot.md § Wave 29, M2): the
// card is the same element in both states, and the contents a toggle leaves stay, inert, for their
// fade, then go, so a screen reader and the keyboard meet one state's contents only. The one button
// that presses it is outside both, on the card's edge (§ Wave 46).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { RouterProvider } from './__fixtures__/router';
import { fakeApi, ME_EMAIL, ME_USER_ID, type FakeApi } from './__fixtures__/fake-api';
import { NAV_TRIGGER_ID, SIDEBAR_COLLAPSE_ID, SIDEBAR_ID } from './app/nav-ids';
import { uk } from './i18n/messages';

const SEED = buildSeedBackup('2026-07-28T12:00:00');

let api: FakeApi;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init));
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
// Desktop: the card is the desktop shell's.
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

const { routes } = await import('./routes');
const { session } = await import('./auth/app');
const { useSettings } = await import('./state/settings');

beforeEach(async () => {
  api = fakeApi(
    {
      assets: SEED.assets as Asset[],
      transactions: SEED.transactions as Transaction[],
      prices: SEED.prices,
    },
    { today: '2026-07-28' },
  );
  api.claims = { sub: ME_USER_ID, email: ME_EMAIL };
  // The rail's state is the account's, so `GET /me` would undo a collapse made on the device.
  api.settings = JSON.stringify({ sidebarCollapsed: true });
  useSettings.setState({ sidebarCollapsed: true });
  await session.respond({});
});
afterEach(cleanup);

function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/balances'] })} />
    </QueryClientProvider>,
  );
}

const aside = () => document.getElementById(SIDEBAR_ID)!;
const byId = (id: string) => document.querySelectorAll(`#${id}`);
/** The one button, the aside's first child: before the card in the DOM, so it is the first stop. */
const toggle = () => aside().firstElementChild as HTMLButtonElement;
const cardOf = () => aside().lastElementChild!;

describe('the collapse and the expand morph one card', () => {
  it('keeps the card, holds the leaving contents inert for their fade, then drops them', async () => {
    mount();
    await waitFor(() => expect(byId(NAV_TRIGGER_ID)).toHaveLength(1));
    const card = cardOf();
    // At rest one state's contents, and the first paint fades nothing.
    expect(card.children).toHaveLength(1);
    expect(card.firstElementChild!.className).not.toMatch(/\banimate-in\b/);

    fireEvent.click(toggle());
    expect(cardOf(), 'the expand replaced the card').toBe(card);
    expect(card.children).toHaveLength(2);
    const [rail, panel] = [...card.children];
    // `inert` hides it from the accessibility tree as well as the keyboard.
    expect(rail!.hasAttribute('inert'), 'the leaving rail can still be reached').toBe(true);
    expect(rail!.className).toMatch(/\banimate-out\b/);
    expect(panel!.hasAttribute('inert')).toBe(false);
    expect(panel!.className).toMatch(/\banimate-in\b/);
    // The one button changes id at the press, so the handoff's `getElementById` finds it at once.
    expect(byId(SIDEBAR_COLLAPSE_ID)).toHaveLength(1);
    expect(byId(NAV_TRIGGER_ID)).toHaveLength(0);
    await waitFor(() => expect(document.activeElement?.id).toBe(SIDEBAR_COLLAPSE_ID));
    await waitFor(() => expect(card.children).toHaveLength(1), { timeout: 1000 });
    expect(card.firstElementChild, 'the panel did not stay').toBe(panel);

    fireEvent.click(toggle());
    expect(cardOf(), 'the collapse replaced the card').toBe(card);
    expect(card.children).toHaveLength(2);
    expect(card.children[1], 'the leaving panel was remounted').toBe(panel);
    expect(panel!.hasAttribute('inert')).toBe(true);
    expect(panel!.className).toMatch(/\banimate-out\b/);
    expect(byId(NAV_TRIGGER_ID)).toHaveLength(1);
    expect(byId(SIDEBAR_COLLAPSE_ID)).toHaveLength(0);
    await waitFor(() => expect(document.activeElement?.id).toBe(NAV_TRIGGER_ID));
    await waitFor(() => expect(card.children).toHaveLength(1), { timeout: 1000 });
    expect(card.querySelector(`#${SIDEBAR_COLLAPSE_ID}`)).toBeNull();
  });

  // A NODE MOVED IS A NODE RE-INSERTED: it loses its scroll and restarts its animations. A toggle
  // back mid-tween takes the leaving contents up where they stand.
  it('takes the leaving contents back in place when the toggle reverses mid-tween', async () => {
    mount();
    await waitFor(() => expect(byId(NAV_TRIGGER_ID)).toHaveLength(1));
    const card = cardOf();
    fireEvent.click(toggle());
    await waitFor(() => expect(byId(SIDEBAR_COLLAPSE_ID)).toHaveLength(1));
    const [rail, panel] = [...card.children];
    const moved: Node[] = [];
    const watch = new MutationObserver((records) =>
      records.forEach((r) => moved.push(...r.removedNodes)),
    );
    watch.observe(card, { childList: true });
    fireEvent.click(toggle());
    await waitFor(() => expect(rail!.hasAttribute('inert')).toBe(false));
    watch.disconnect();
    expect(moved, 'a toggle back re-inserted a node').toEqual([]);
    expect([...card.children]).toEqual([rail, panel]);
    expect(panel!.hasAttribute('inert')).toBe(true);
  });
});

// ONE BUTTON IN BOTH STATES (rail-and-account-foot.md § Wave 46): a child of the aside beside the
// card, so the morph carries it, outside the contents the morph fades and makes inert.
describe("the sidebar's one button", () => {
  const classesOf = (el: Element) => (el.getAttribute('class') ?? '').split(' ');
  const glyph = () => toggle().querySelector('svg')!;

  it("draws one button on the card's edge in both states", async () => {
    mount();
    await waitFor(() => expect(byId(NAV_TRIGGER_ID)).toHaveLength(1));
    const common = [
      'absolute',
      '-right-3',
      'z-10',
      'size-6',
      'rounded-[6px]',
      'bg-ink',
      'text-card',
      'hover:bg-ink-hover',
      'active:bg-ink-hover',
      'active:scale-[.97]',
      'after:absolute',
      'after:-inset-2.5',
    ];
    const check = (state: 'collapsed' | 'open') => {
      expect(aside().children, `${state}: the aside is not the button and the card`).toHaveLength(
        2,
      );
      const button = toggle();
      expect(button.tagName, `${state}: the aside's first child is not the button`).toBe('BUTTON');
      expect(cardOf().contains(button), `${state}: the button is inside the card`).toBe(false);
      const classes = classesOf(button);
      expect(classes, `${state}: the button's anatomy`).toEqual(expect.arrayContaining(common));
      expect(
        classes.filter((c) => /^shadow|^glass|^border/.test(c)),
        `${state}: the button draws a shadow, glass or an edge`,
      ).toEqual([]);
      if (state === 'collapsed') {
        expect(classes).toContain('top-[calc(max(8px,env(safe-area-inset-top))+16px)]');
        expect(classes).not.toContain('top-10');
      } else {
        expect(classes).toContain('top-10');
        expect(classes).not.toContain('top-[calc(max(8px,env(safe-area-inset-top))+16px)]');
      }
      // The aside no longer clips, which would cut the button's outer half, its ring and its hit
      // area; the card keeps the clip for the contents its morph leaves.
      expect(aside().className, `${state}: the aside clips the button`).not.toMatch(
        /\boverflow-hidden\b/,
      );
      expect(cardOf().className, `${state}: the card lost its clip`).toMatch(/\boverflow-hidden\b/);
      const svg = glyph();
      expect(svg.getAttribute('class'), `${state}: the glyph is not the left chevron`).toContain(
        'lucide-chevron-left',
      );
      expect(svg.getAttribute('width'), `${state}: the glyph is not 16`).toBe('16');
      expect(svg.getAttribute('stroke-width'), `${state}: the stroke is not 2`).toBe('2');
      // Nothing else left: neither id nor either label in the card.
      expect(cardOf().querySelector(`#${NAV_TRIGGER_ID}, #${SIDEBAR_COLLAPSE_ID}`)).toBeNull();
      for (const label of [uk.nav.collapseNav, uk.nav.expandNav]) {
        expect(
          [...cardOf().querySelectorAll('button')].filter(
            (b) => b.getAttribute('aria-label') === label,
          ),
          `${state}: a second «${label}» button stands in the card`,
        ).toEqual([]);
      }
    };

    check('collapsed');
    fireEvent.click(toggle());
    // Mid-tween the leaving rail is still in the card, and then the tween's end drops it.
    check('open');
    await waitFor(() => expect(cardOf().children).toHaveLength(1), { timeout: 1000 });
    check('open');
    fireEvent.click(toggle());
    check('collapsed');
  });

  it('keeps the focus on the one button, whose id and label follow the state', async () => {
    mount();
    await waitFor(() => expect(byId(NAV_TRIGGER_ID)).toHaveLength(1));
    const button = toggle();
    expect(button.getAttribute('aria-label')).toBe(uk.nav.expandNav);
    button.focus();
    fireEvent.click(button);
    expect(toggle(), 'the expand replaced the button').toBe(button);
    expect(document.activeElement, 'the expand took the focus off the button').toBe(button);
    expect(button.id).toBe(SIDEBAR_COLLAPSE_ID);
    expect(button.getAttribute('aria-label')).toBe(uk.nav.collapseNav);

    fireEvent.click(button);
    expect(toggle(), 'the collapse replaced the button').toBe(button);
    expect(document.activeElement, 'the collapse took the focus off the button').toBe(button);
    expect(button.id).toBe(NAV_TRIGGER_ID);
    expect(button.getAttribute('aria-label')).toBe(uk.nav.expandNav);

    // A pointer press of a browser that does not focus buttons: the press names the button itself.
    button.blur();
    expect(document.activeElement).not.toBe(button);
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(button.id).toBe(SIDEBAR_COLLAPSE_ID);
    button.blur();
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(button.id).toBe(NAV_TRIGGER_ID);
  });

  // The angle only grows, so the chevron turns the same way on every press (CSS Transforms 2:
  // two `rotate()` functions interpolate numerically, and 0 ↔ 180 would turn back).
  it('turns the chevron 180° clockwise at every press', async () => {
    mount();
    await waitFor(() => expect(byId(NAV_TRIGGER_ID)).toHaveLength(1));
    const svg = glyph();
    const classes = classesOf(svg);
    for (const term of ['transition-transform', 'duration-[260ms]', 'ease-soft']) {
      expect(classes, `the chevron does not turn with ${term}`).toContain(term);
    }
    expect(svg.style.transform, 'collapsed at mount').toBe('rotate(180deg)');
    fireEvent.click(toggle());
    expect(glyph(), 'the press remounted the chevron, which then cannot turn').toBe(svg);
    expect(svg.style.transform, 'after the expand').toBe('rotate(360deg)');
    fireEvent.click(toggle());
    expect(svg.style.transform, 'after the collapse').toBe('rotate(540deg)');
  });
});
