// @vitest-environment jsdom
// `/about` and the ways in to it, through the real router and shells: first on the legal line under
// the signed-out card and at a screen's end, and first on the links line in the panel and the drawer.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, ME_EMAIL, ME_USER_ID, type FakeApi } from '../__fixtures__/fake-api';
import { en, uk } from '../i18n/messages';
import { LEGAL_LINKS } from './legal-links';
import { NAV_TRIGGER_ID, SIDEBAR_COLLAPSE_ID } from './nav-ids';

let api: FakeApi;
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => api.fetch(input, init));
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
const { session, showAnswer } = await import('../auth/app');
const { useSettings } = await import('../state/settings');

const LANGUAGES = [
  ['uk', uk],
  ['en', en],
] as const;
const SECTIONS = ['maker', 'sources', 'contact', 'support', 'documents'];
/** The links, in the order every place shows them. */
const LINE = ['/about', '/privacy', '/terms'];

beforeEach(async () => {
  api = fakeApi({}, { today: '2026-07-28' });
  api.claims = { sub: ME_USER_ID, email: ME_EMAIL };
  await session.respond({});
});
afterEach(() => {
  cleanup();
  breakpoint.desktop = true;
  useSettings.setState(useSettings.getInitialState(), true);
  showAnswer(undefined);
  vi.restoreAllMocks();
});

async function open(path: string) {
  const client = new QueryClient();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.isFetching()).toBe(0));
  return { page: view.container, router };
}

const aboutLinks = (root: ParentNode) => [...root.querySelectorAll('a[href="/about"]')];
const heading = (root: ParentNode) => root.querySelector('h1')?.textContent;
const hrefs = (line: Element | null) =>
  [...(line?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'));
/** A block's sentence as the page reads it: each `[text](href)` is its text. */
const plain = (text: string) => text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1');

/** Follows a link and reads where it landed. */
async function follow(link: Element, router: Awaited<ReturnType<typeof open>>['router']) {
  await act(async () => void fireEvent.click(link));
  return router.state.location.pathname;
}

/** The link stands first on the line of links it is on, ahead of the two documents. */
function expectFirst(link: Element) {
  expect(link.parentElement?.querySelector('a')).toBe(link);
  expect(hrefs(link.parentElement)).toEqual(LINE);
}

describe('the legal links', () => {
  it('hold the page first, so each place that maps them shows it first', () => {
    expect(LEGAL_LINKS.map(([to, copy]) => [to, copy])).toEqual([
      ['/about', 'about'],
      ['/privacy', 'privacy'],
      ['/terms', 'terms'],
    ]);
  });
});

describe('the page', () => {
  it.each(LANGUAGES)(
    'reads in %s, with one title and its sections in order',
    async (language, t) => {
      useSettings.setState({ language });
      const { page } = await open('/about');
      expect([...page.querySelectorAll('h1')].map((h) => h.textContent)).toEqual([t.about.title]);
      const sections = [...page.querySelectorAll('[data-document] section')];
      expect(sections.map((s) => s.id)).toEqual(SECTIONS);
      const titles = [
        t.about.sections.maker.title,
        t.about.sections.sources.title,
        t.about.sections.contact.title,
        t.about.support.title,
        t.about.documents,
      ];
      sections.forEach((section, i) => {
        // Bare, as the copy has it: unlike the documents', these sections carry no number.
        expect([...section.querySelectorAll('h2')].map((h) => h.textContent)).toEqual([titles[i]]);
      });
    },
  );

  it.each(LANGUAGES)(
    'says in %s what its copy says: the opening, then each section',
    async (language, t) => {
      useSettings.setState({ language });
      const { page } = await open('/about');
      const box = page.querySelector('[data-document]')!;
      const first = box.querySelector('#maker')!;
      for (const text of t.about.intro) {
        const opening = [...box.querySelectorAll('p')].find((p) => p.textContent === plain(text));
        expect(opening, text).toBeDefined();
        // Over the first section.
        expect(
          opening!.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
      for (const id of ['maker', 'sources', 'contact'] as const) {
        const section = box.querySelector(`#${id}`)!;
        for (const block of t.about.sections[id].body) {
          for (const item of typeof block === 'string' ? [block] : block) {
            expect(section.textContent, `#${id}`).toContain(plain(item));
          }
        }
      }
      const support = box.querySelector('#support')!;
      for (const text of [t.about.support.link, t.about.support.note]) {
        expect(support.textContent, '#support').toContain(text);
      }
    },
  );

  it('offers the support address as a mail link, the address the terms give', async () => {
    const { page } = await open('/about');
    const links = [...page.querySelectorAll('#contact a')];
    expect(links).toHaveLength(1);
    const address = links[0]!.textContent!;
    expect(links[0]!.getAttribute('href')).toBe(`mailto:${address}`);
    expect(JSON.stringify(uk.terms.sections.operator.body)).toContain(address);
  });

  it.each(LANGUAGES)('says in %s its two paragraphs, then the link', async (language, t) => {
    useSettings.setState({ language });
    const { page } = await open('/about');
    const section = page.querySelector('#support')!;
    expect(section, 'no support section').not.toBeNull();
    const body = t.about.support.body.flat();
    expect(body).toHaveLength(2);
    const paragraphs = body.map((text) =>
      [...section.querySelectorAll('p')].find((p) => p.textContent === plain(text)),
    );
    expect(paragraphs.every(Boolean), 'a paragraph of the copy is not drawn').toBe(true);
    expect(
      paragraphs[0]!.compareDocumentPosition(paragraphs[1]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const link = section.querySelector('a')!;
    expect(
      paragraphs[1]!.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each(LANGUAGES)('holds one link in %s, which says it opens a new tab', async (language, t) => {
    useSettings.setState({ language });
    const { page } = await open('/about');
    const links = [...page.querySelectorAll('#support a')];
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe(`${t.about.support.link} ${t.privacy.newTab}`);
    expect(links[0]?.querySelector('.sr-only')?.textContent?.trim()).toBe(t.privacy.newTab);
  });

  // Where it goes is pinned in `donate-ways-in.test.tsx`, which finds this link by the jar's address.
  it('opens in a new tab, keeping the opener and the referrer back', async () => {
    const { page } = await open('/about');
    const [link] = [...page.querySelectorAll('#support a')];
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')?.split(/\s+/).sort()).toEqual(['noopener', 'noreferrer']);
  });

  it('is followed by the browser alone: the app asks for nothing', async () => {
    const asked = vi.spyOn(globalThis, 'fetch');
    const opened = vi.spyOn(window, 'open');
    const { page, router } = await open('/about');
    const [link] = [...page.querySelectorAll('#support a')];
    expect(link).toBeDefined();
    const before = asked.mock.calls.length;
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
    expect(asked.mock.calls).toHaveLength(before);
    expect(api.seen).toEqual([]);
    expect(router.state.location.pathname).toBe('/about');
  });

  it('lists the two documents under their heading, the privacy notice first', async () => {
    const { page } = await open('/about');
    expect(
      [...page.querySelectorAll('#documents a')].map((a) => [
        a.getAttribute('href'),
        a.textContent,
      ]),
    ).toEqual([
      ['/privacy', uk.privacy.title],
      ['/terms', uk.terms.title],
    ]);
  });

  it.each([
    ['/privacy', uk.privacy.title],
    ['/terms', uk.terms.title],
  ])('reaches %s from its documents list, inside the app', async (path, title) => {
    const { page, router } = await open('/about');
    expect(await follow(page.querySelector(`#documents a[href="${path}"]`)!, router)).toBe(path);
    expect(heading(page)).toBe(title);
  });

  it('ends on the version, with no contents, no arrow and no date', async () => {
    const { page } = await open('/about');
    const box = page.querySelector('[data-document]')!;
    const last = box.lastElementChild!;
    expect(last.textContent).toBe(uk.about.version('0.0.0'));
    expect(
      page.querySelector('#documents')!.compareDocumentPosition(last) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(page.querySelector('#contents')).toBeNull();
    expect(page.querySelectorAll('a[href="#contents"]')).toHaveLength(0);
    expect(page.querySelectorAll('nav a[href^="#"]')).toHaveLength(0);
    expect(box.textContent).not.toMatch(/\d{2}\.\d{2}\.\d{4}/);
  });

  it('is the same page signed in and out, with no app shell and no data request', async () => {
    const signedIn = (await open('/about')).page.innerHTML;
    expect(api.seen).toEqual([]);
    cleanup();
    await session.signOut();
    const { page } = await open('/about');
    expect(page.innerHTML).toBe(signedIn);
    expect(page.querySelector('#app-sidebar')).toBeNull();
    expect(api.seen).toEqual([]);
  });

  it('leads back to the app with «До Quirenote»', async () => {
    const { page, router } = await open('/about');
    const back = [...page.querySelectorAll('a')].find((a) => a.textContent === uk.privacy.back);
    expect(back?.getAttribute('href')).toBe('/');
    expect(await follow(back!, router)).toBe('/');
  });
});

describe('under the signed-out card', () => {
  it.each(['/sign-in', '/apply', '/privacy', '/terms'])(
    '%s carries the link, first on its line, and it reaches the page',
    async (path) => {
      await session.signOut();
      const { page, router } = await open(path);
      const link = aboutLinks(page).find((a) => a.textContent === uk.about.link);
      expect(link).toBeDefined();
      expect(link?.hasAttribute('aria-current')).toBe(false);
      expectFirst(link!);
      expect(await follow(link!, router)).toBe('/about');
      expect(heading(page)).toBe(uk.about.title);
    },
  );

  // The answer holds a sign-out that may still be running, so its page stays: the page opens beside it.
  it('under an answer opens the page in a new tab, and says so', async () => {
    showAnswer({ answer: 'pending', email: ME_EMAIL });
    const { page } = await open('/settings');
    expect(heading(page)).toBe(uk.auth.pending.title);
    const [link] = aboutLinks(page);
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
    expect(link?.textContent).toBe(`${uk.about.link} ${uk.privacy.newTab}`);
    expectFirst(link!);
  });

  it('names the page it is on', async () => {
    const { page } = await open('/about');
    const link = aboutLinks(page).find((a) => a.textContent === uk.about.link);
    expect(link?.getAttribute('aria-current')).toBe('page');
  });
});

describe('the links line', () => {
  it('carries the link first in the panel, over the version, and it reaches the page', async () => {
    const { page, router } = await open('/settings');
    const links = aboutLinks(page.querySelector('#app-sidebar')!);
    expect(links).toHaveLength(1);
    const [link] = links;
    expect(link?.textContent).toBe(uk.about.link);
    expectFirst(link!);
    expect(link?.parentElement?.nextElementSibling?.textContent).toBe('v0.0.0');
    // At 8 from each «·» the three links outgrow the panel in Ukrainian; the sheet keeps 8.
    expect(link?.parentElement?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['gap-2', 'md:gap-[5px]', 'whitespace-nowrap']),
    );
    expect(await follow(link!, router)).toBe('/about');
    expect(heading(page)).toBe(uk.about.title);
  });

  it('carries the link first in the «Ще» sheet, and it reaches the page', async () => {
    breakpoint.desktop = false;
    const { page, router } = await open('/settings');
    await act(async () => void fireEvent.click(page.ownerDocument.getElementById(NAV_TRIGGER_ID)!));
    const dialog = await waitFor(() => {
      const found = page.ownerDocument.querySelector('[role="dialog"]');
      expect(found).not.toBeNull();
      return found!;
    });
    const links = aboutLinks(dialog);
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe(uk.about.link);
    expectFirst(links[0]!);
    expect(await follow(links[0]!, router)).toBe('/about');
  });

  it('stands first on the legal line at a screen’s end below md', async () => {
    breakpoint.desktop = false;
    const { page, router } = await open('/settings');
    const links = aboutLinks(page.querySelector('main [data-legal-line]')!);
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe(uk.about.link);
    expectFirst(links[0]!);
    expect(await follow(links[0]!, router)).toBe('/about');
  });

  // The rail takes no link; while it is collapsed the screen's legal line carries it
  // (rail-and-account-foot.md § Wave 39, R5).
  it('is not in the collapsed rail, and stands first on the screen’s legal line', async () => {
    const { page, router } = await open('/settings');
    expect(page.querySelector('main [data-legal-line]')).toBeNull();
    await act(async () => void fireEvent.click(page.querySelector(`#${SIDEBAR_COLLAPSE_ID}`)!));
    // The panel the collapse leaves stays, inert, for its fade (rail-and-account-foot.md § Wave 29).
    await waitFor(() => expect(aboutLinks(page.querySelector('#app-sidebar')!)).toHaveLength(0));
    const links = aboutLinks(page.querySelector('main [data-legal-line]')!);
    expect(links).toHaveLength(1);
    expectFirst(links[0]!);
    expect(await follow(links[0]!, router)).toBe('/about');
  });
});
