// @vitest-environment jsdom
// The browser no longer fetches the Inzhur feed (#846), so there is no parse of it to report: `/` and
// `/settings` draw no diagnostics, even on a device that still holds the record an earlier load
// wrote. Mounted on the seed through the router and a fake of the API. The copy is written out
// here, since the dictionary no longer carries it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { en, uk } from '../i18n/messages';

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
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
afterAll(() => vi.unstubAllGlobals());

const { routes } = await import('../routes');
const { useSettings } = await import('../state/settings');

const AT = '2026-07-28T09:30:00.000Z';
const CLEAN = { at: AT, entries: 36, skipped: [] };
const SKIPPED = { at: AT, entries: 34, skipped: [{ ref: 'feed-entry-1', reason: 'no_price' }] };

beforeEach(() => {
  kept.clear();
  api = fakeApi(
    {
      assets: SEED.assets as Asset[],
      transactions: SEED.transactions as Transaction[],
      prices: SEED.prices,
    },
    { today: '2026-07-28' },
  );
});
afterEach(() => {
  cleanup();
  useSettings.setState({ language: 'uk' });
});

/** What each screen draws once it is up, so a panel that is gone is gone from a screen that came. */
const SCREENS = [
  { path: '/', up: (d: typeof uk) => screen.findByText(d.dailyQuotes.dateLabel) },
  { path: '/settings', up: (d: typeof uk) => screen.findByText(d.settings.reminders.leadTitle) },
];
const DICT = { uk, en };

// Ukrainian is the default language, English the other: what each said of a parse.
const WORDS = {
  uk: {
    clean: /прочитано чисто/,
    failed: /стрічки не вдалося прочитати/,
    row: /Останній розбір стрічки/,
  },
  en: {
    clean: /feed entries read cleanly/,
    failed: /feed entr(?:y|ies) could not be read/,
    row: /Last feed parse/,
  },
} as const;

async function open(path: string, language: 'uk' | 'en', up: (d: typeof uk) => Promise<unknown>) {
  const client = new QueryClient();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await up(DICT[language]);
  await waitFor(() => expect(client.isFetching()).toBe(0), { timeout: 3_000 });
}

describe.each(SCREENS)('$path', ({ path, up }) => {
  describe.each(['uk', 'en'] as const)('in %s', (language) => {
    const words = WORDS[language];

    it.each([
      ['an all-clean parse', CLEAN, words.clean],
      ['a parse that skipped an entry', SKIPPED, words.failed],
    ])('says nothing of %s a device still holds', async (_name, record, said) => {
      api.settings = JSON.stringify({ language });
      kept.set('inzhur:lastParse', JSON.stringify(record));

      await open(path, language, up);

      expect(document.body.textContent).not.toMatch(said);
    });
  });
});

describe('/settings', () => {
  it.each(['uk', 'en'] as const)('has no row for the last feed parse in %s', async (language) => {
    api.settings = JSON.stringify({ language });

    await open('/settings', language, SCREENS[1].up);

    expect(document.body.textContent).not.toMatch(WORDS[language].row);
  });
});
