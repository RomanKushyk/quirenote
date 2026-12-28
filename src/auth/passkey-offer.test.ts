// @vitest-environment jsdom
// The browser's record of which accounts have answered the passkey offer: one key holding a JSON
// list of account ids. A browser that refuses its storage holds no record, so the offer shows and
// sign-in goes on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PASSKEY_OFFERED_KEY, answerOffer, offerAnswered } from './passkey-offer';

// Under this Node, jsdom has no `localStorage` to give, so a map stands in for it.
const disk = new Map<string, string>();
const memory = {
  getItem: (key: string) => disk.get(key) ?? null,
  setItem: (key: string, value: string) => void disk.set(key, value),
  removeItem: (key: string) => void disk.delete(key),
};
const denied = () => {
  throw new DOMException('denied', 'SecurityError');
};
const list = () => JSON.parse(disk.get(PASSKEY_OFFERED_KEY) ?? 'null') as unknown;

beforeEach(() => {
  disk.clear();
  vi.stubGlobal('localStorage', memory);
});
afterEach(() => void vi.unstubAllGlobals());

// The key is the format on the owner's disk: a rename would forget every answer already given.
it('keeps the record under one key', () => {
  expect(PASSKEY_OFFERED_KEY).toBe('quirenote-passkey-offered');
});

describe('offerAnswered', () => {
  it('reads an empty storage as not answered', () => {
    expect(offerAnswered('u1')).toBe(false);
  });

  it('reads an account the list holds as answered, and one it does not hold as not', () => {
    disk.set(PASSKEY_OFFERED_KEY, '["u1","u2"]');
    expect(offerAnswered('u1')).toBe(true);
    expect(offerAnswered('u2')).toBe(true);
    expect(offerAnswered('u3')).toBe(false);
  });

  // `"u1"` is JSON, and a string holds `u1` as a substring: only a list answers.
  it.each(['', 'not json', '{', '{"u1":true}', '"u1"', '7', 'null', 'true'])(
    'reads the stored %j as not answered',
    (text) => {
      disk.set(PASSKEY_OFFERED_KEY, text);
      expect(offerAnswered('u1')).toBe(false);
    },
  );

  it('never reads an undefined account as answered, whatever the list holds', () => {
    disk.set(PASSKEY_OFFERED_KEY, '["undefined","","null"]');
    expect(offerAnswered(undefined)).toBe(false);
  });

  it('reads storage that throws on a read as not answered', () => {
    disk.set(PASSKEY_OFFERED_KEY, '["u1"]');
    vi.stubGlobal('localStorage', { ...memory, getItem: denied });
    expect(offerAnswered('u1')).toBe(false);
  });

  // Some browsers refuse at the property, before any method is reached.
  it('reads a browser whose storage cannot be reached at all as not answered', () => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: denied });
    expect(offerAnswered('u1')).toBe(false);
  });
});

describe('answerOffer', () => {
  it('records the account as a one-entry list, which offerAnswered then reads as answered', () => {
    answerOffer('u1');
    expect(list()).toEqual(['u1']);
    expect(offerAnswered('u1')).toBe(true);
  });

  it('keeps one entry when the same account answers twice', () => {
    answerOffer('u1');
    answerOffer('u1');
    expect(list()).toEqual(['u1']);
  });

  it('keeps the first account when a second one answers', () => {
    answerOffer('u1');
    answerOffer('u2');
    expect(list()).toEqual(['u1', 'u2']);
    expect(offerAnswered('u1')).toBe(true);
    expect(offerAnswered('u2')).toBe(true);
  });

  it('writes the one key and no other', () => {
    answerOffer('u1');
    expect([...disk.keys()]).toEqual([PASSKEY_OFFERED_KEY]);
  });

  it('records nothing for an undefined account, and leaves what is held as it was', () => {
    answerOffer(undefined);
    expect(disk.size).toBe(0);

    answerOffer('u1');
    answerOffer(undefined);
    expect(list()).toEqual(['u1']);
  });

  it.each(['not json', '{', '{"u1":true}', '"x"', '7', 'null'])(
    'replaces the stored %j with a good list on the next answer',
    (text) => {
      disk.set(PASSKEY_OFFERED_KEY, text);
      answerOffer('u2');
      expect(list()).toEqual(['u2']);
      expect(offerAnswered('u2')).toBe(true);
    },
  );

  it('says nothing when the write throws, and answers nothing in its stead', () => {
    vi.stubGlobal('localStorage', { ...memory, setItem: denied });
    expect(() => answerOffer('u1')).not.toThrow();
    expect(disk.size).toBe(0);
    expect(offerAnswered('u1')).toBe(false);
  });

  it('says nothing when the read it goes by throws', () => {
    vi.stubGlobal('localStorage', { ...memory, getItem: denied });
    expect(() => answerOffer('u1')).not.toThrow();
  });

  it('says nothing when the storage cannot be reached at all', () => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: denied });
    expect(() => answerOffer('u1')).not.toThrow();
  });
});
