// The browser no longer keeps the Inzhur feed (#846): a device that still holds the payload and
// its parse record from an earlier load has them removed, and nothing else of the browser's store.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { forgetFeedCaches } from './device-meta';

function storage(seed: Record<string, string> = {}) {
  const held = new Map(Object.entries(seed));
  return {
    held,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => void held.set(k, v),
    removeItem: (k: string) => void held.delete(k),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('forgetFeedCaches', () => {
  it('removes the last fetch and the last parse record, and leaves every other key', () => {
    const local = storage({
      'inzhur:lastFetch': JSON.stringify({ payload: [], fetchedAt: '2026-10-11T08:00:00.000Z' }),
      'inzhur:lastParse': JSON.stringify({
        at: '2026-10-11T08:00:00.000Z',
        entries: 12,
        skipped: [],
      }),
      'quirenote-settings': '{"state":{"language":"uk"}}',
      'inzhur:other': 'kept',
    });
    vi.stubGlobal('localStorage', local);

    forgetFeedCaches();

    expect([...local.held.keys()].sort()).toEqual(['inzhur:other', 'quirenote-settings']);
  });

  it('does nothing to a device that holds neither', () => {
    const local = storage({ 'quirenote-settings': '{}' });
    vi.stubGlobal('localStorage', local);

    expect(() => forgetFeedCaches()).not.toThrow();

    expect([...local.held.keys()]).toEqual(['quirenote-settings']);
  });

  it('is the same on a second load, once they are gone', () => {
    const local = storage({ 'inzhur:lastFetch': '{}', 'inzhur:lastParse': '{}' });
    vi.stubGlobal('localStorage', local);

    forgetFeedCaches();
    forgetFeedCaches();

    expect(local.held.size).toBe(0);
  });
});

describe('a store that cannot be trusted', () => {
  const refused = () => {
    throw new Error('denied');
  };

  it('does not throw where the browser refuses a read', () => {
    vi.stubGlobal('localStorage', { getItem: refused, removeItem: () => {} });
    expect(() => forgetFeedCaches()).not.toThrow();
  });

  it('does not throw where the browser refuses a removal', () => {
    vi.stubGlobal('localStorage', { getItem: () => '{}', removeItem: refused });
    expect(() => forgetFeedCaches()).not.toThrow();
  });

  it('does not throw where the browser has no storage at all', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => forgetFeedCaches()).not.toThrow();
  });
});
