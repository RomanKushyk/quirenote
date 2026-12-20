import { describe, expect, it } from 'vitest';

import { en, uk, type Block } from '../../i18n/messages';

const LANGUAGES = [
  ['en', en],
  ['uk', uk],
] as const;

/** Every leaf of a copy tree by its path: a string, or the function that makes one. */
function leaves(node: unknown, path: string): [path: string, leaf: unknown][] {
  if (Array.isArray(node)) {
    return (node as unknown[]).flatMap((item, i) => leaves(item, `${path}.${i}`));
  }
  if (node !== null && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, child]) => leaves(child, `${path}.${key}`));
  }
  return [[path, node]];
}

/** A section's blocks as one text, a list's items among its paragraphs. */
const said = (body: Block[]) => body.flat().join('\n');

/** What the terms' operator section says of who provides Quirenote and how to write to them: the
 *  description is its first paragraph up to the parenthesis, the address the one in it. */
function operator(dict: typeof en) {
  const [first] = dict.terms.sections.operator.body;
  if (typeof first !== 'string')
    throw new Error('the terms’ operator section opens on no paragraph');
  const description = first.split('(')[0]!.trim();
  const address = first.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0];
  expect(first, 'the description has no parenthesis to end at').toContain('(');
  expect(description, 'the terms’ description came out empty').not.toBe('');
  expect(address, 'the terms give no address').toBeDefined();
  return { description, address: address! };
}

describe('the About copy holds the same page in both languages', () => {
  it('has the same keys, in the same shape', () => {
    const shape = (dict: typeof en) =>
      leaves(dict.about, 'about').map(([path, leaf]) => [path, typeof leaf]);
    expect(shape(uk)).toEqual(shape(en));
    // Two copies that both lack a key are equal, so the keys the page reads are named.
    expect(shape(uk)).toEqual(
      expect.arrayContaining([
        ['about.link', 'string'],
        ['about.title', 'string'],
        ['about.intro.0', 'string'],
        ['about.intro.1', 'string'],
        ['about.sections.maker.title', 'string'],
        ['about.sections.sources.title', 'string'],
        ['about.sections.contact.title', 'string'],
        ['about.support.title', 'string'],
        ['about.support.body.0', 'string'],
        ['about.support.body.1', 'string'],
        ['about.support.link', 'string'],
        ['about.support.note', 'string'],
        ['about.documents', 'string'],
        ['about.version', 'function'],
      ]),
    );
  });

  it.each(LANGUAGES)(
    '%s: names the sections the page draws, in order, each with a body',
    (_language, dict) => {
      expect(Object.keys(dict.about.sections)).toEqual(['maker', 'sources', 'contact']);
      for (const [id, { body }] of Object.entries(dict.about.sections)) {
        expect(body.length, `${id} has no body`).toBeGreaterThan(0);
      }
    },
  );

  it.each(LANGUAGES)('%s: leaves no string empty', (_language, dict) => {
    const strings = leaves(dict.about, 'about').filter(([, leaf]) => typeof leaf === 'string');
    expect(strings.length).toBeGreaterThan(0);
    for (const [path, leaf] of strings) {
      expect((leaf as string).trim(), `${path} is empty`).not.toBe('');
    }
  });

  it.each(LANGUAGES)('%s: prints the version it is given', (_language, dict) => {
    expect(dict.about.version('1.2.3')).toContain('1.2.3');
  });

  it('is named as signed: «Про Quirenote» for the link and the title, in English About and About Quirenote', () => {
    expect([uk.about.link, uk.about.title]).toEqual(['Про Quirenote', 'Про Quirenote']);
    expect([en.about.link, en.about.title]).toEqual(['About', 'About Quirenote']);
  });
});

// The support section (donate.md § Signed), which sits beside the sections and not among them: its
// two paragraphs, its link and the sentence beside the link.
const SUPPORT = [
  {
    language: 'uk',
    dict: uk,
    // A Cyrillic letter is no `\b` boundary, so a short word is bounded by what is not a letter.
    voluntary: /добровільн/i,
    nothing: /нічого/i,
    rights: /(?<![а-яіїєґ])прав(?![а-яіїєґ])/i,
    features: /функці/i,
    priority: /пріоритет/i,
    // «Пожертва» sets a purpose in advance, «благодійний» claims a status, «донат» is contested.
    status: /пожертв|благодійн|донат/i,
  },
  {
    language: 'en',
    dict: en,
    voluntary: /voluntary/i,
    nothing: /nothing/i,
    rights: /\brights?\b/i,
    features: /\bfeatures?\b/i,
    priority: /\bpriority\b/i,
    status: /charit|fundrais/i,
  },
] as const;

describe('the support section says what support is and is not', () => {
  it.each(LANGUAGES)('%s: has a title, two paragraphs, a link and a note', (_language, dict) => {
    const { title, body, link, note } = dict.about.support;
    expect(body).toHaveLength(2);
    for (const text of [title, ...body, link, note]) expect(typeof text).toBe('string');
  });

  it.each(SUPPORT)(
    '$language: says the support is voluntary and buys nothing, naming rights, features and priority',
    ({ dict, voluntary, nothing, rights, features, priority }) => {
      const body = said(dict.about.support.body);
      expect(body).toMatch(voluntary);
      expect(body).toMatch(nothing);
      expect(body).toMatch(rights);
      expect(body).toMatch(features);
      expect(body).toMatch(priority);
    },
  );

  it.each(SUPPORT)('$language: claims no status and names no sum', ({ dict, status }) => {
    const { title, body, link, note } = dict.about.support;
    const section = [title, said(body), link, note].join('\n');
    expect(section).not.toMatch(status);
    expect(section).not.toMatch(/\d|[₴$€]|грн|\buah\b|\busd\b/i);
  });

  it.each(LANGUAGES)('%s: names the bank in the link and in the note beside it', (_l, dict) => {
    expect(dict.about.support.link).toContain('monobank');
    expect(dict.about.support.note).toContain('monobank');
  });

  it('is worded as signed: the label, the heading, the link and the note', () => {
    expect([uk.nav.donate, uk.about.support.title]).toEqual([
      'Підтримати проєкт',
      'Підтримати проєкт',
    ]);
    expect([uk.about.support.link, uk.about.support.note]).toEqual([
      'Підтримати проєкт у monobank',
      'Картка monobank не потрібна.',
    ]);
    expect([en.nav.donate, en.about.support.title]).toEqual(['Donate', 'Support the project']);
    expect([en.about.support.link, en.about.support.note]).toEqual([
      'Donate through monobank',
      'You do not need a monobank card.',
    ]);
  });
});

// The operator and the address are the terms', word for word, and change with them: the test reads
// both out of the terms and holds the About page to them, so the two cannot drift apart.
describe('the About page says the operator and the address as the terms do', () => {
  it.each(LANGUAGES)('%s: finds both in the terms to begin with', (_language, dict) => {
    const { description, address } = operator(dict);
    expect(description.length).toBeGreaterThan(0);
    expect(address).toMatch(/^[^@\s]+@[^@\s]+\.[^@\s]+$/);
  });

  it.each(LANGUAGES)(
    '%s: the maker section holds the operator’s description',
    (_language, dict) => {
      expect(said(dict.about.sections.maker.body)).toContain(operator(dict).description);
    },
  );

  it.each(LANGUAGES)(
    '%s: the contact section holds the address, as a mail link',
    (_language, dict) => {
      const { address } = operator(dict);
      expect(said(dict.about.sections.contact.body)).toContain(`[${address}](mailto:${address})`);
    },
  );

  // Whose price wins is the code's rule, which the terms state (about.md § Own price).
  it.each(LANGUAGES)(
    '%s: the sources section closes on the terms’ own-price sentence',
    (_language, dict) => {
      const own = dict.terms.sections.sources.body
        .flat()
        .find((line) => /price you entered yourself|внесли самі/.test(line));
      expect(own, 'the terms no longer state it').toBeDefined();
      expect(said(dict.about.sections.sources.body).endsWith(` ${own}`)).toBe(true);
    },
  );
});
