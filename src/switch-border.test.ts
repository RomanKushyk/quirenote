import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import {
  channels,
  composite,
  declaredIn,
  knobTintOf,
  mixInto,
  mixOf,
  ratio,
  resolve,
  ruleBody,
  stripCss,
  themeBlocks,
} from './__fixtures__/palette';

// THE SWITCH, AS SIGNED (controls.md § Wave 42): drawn from the segmented control's parts. Off, the
// well's fill, inset and `ink` 8 % ring, the ring on the 1 px border; on, an `accent` fill and
// edge; the knob is the selected segment's `glass-knob-tint` in both. No symbol: the track's two
// fills stand 3 : 1 apart (WCAG 1.4.1's distinction in lightness) and the knob changes side.
//
// A GUARD OF ITS OWN ON PURPOSE: folding this into `field-border.test.ts` would put the switch
// inside the FIELD guard, whose sites are fields and whose edge is a field's state.
const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');
/** Not cosmetic: a comment naming a utility would fail an assertion the code passes.
 *
 *  Copied SIGNATURE AND ALL rather than imported:
 *  `ts-reader-census.test.ts` holds every copy to one text. */
function stripTs(source: string, file: string): string {
  const sf = ts.createSourceFile(
    file,
    source,
    // Parsed JSDoc puts a comment's own tokens in the walk: a `//` inside a JSDoc type is then
    // cut on its own, and the rest of the block is left.
    { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
    true,
  );
  // Not in the public typings; typescript-estree reads the same field and throws on it too.
  const [error] = (sf as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  if (error) {
    const why = ts.flattenDiagnosticMessageText(error.messageText, ' ');
    throw new Error(`${file} does not parse: ${why}`);
  }
  const cuts: [number, number][] = [];
  // Returns nothing: a truthy return stops TypeScript's iteration.
  const cut = (pos: number, end: number) => {
    cuts.push([pos, end]);
  };
  // Every comment is trivia before some token; JSX text is a token, never trivia.
  const visit = (node: ts.Node): void => {
    if (!ts.isTokenKind(node.kind)) return node.getChildren(sf).forEach(visit);
    if (node.kind === ts.SyntaxKind.JsxText) return;
    ts.forEachTrailingCommentRange(source, node.pos, cut);
    ts.forEachLeadingCommentRange(source, node.pos, cut);
  };
  visit(sf);
  let out = '';
  let at = 0;
  for (const [pos, end] of cuts) {
    // At position 0 the leading scan starts collecting at once and repeats the trailing scan.
    if (pos < at) continue;
    out += source.slice(at, pos) + source.slice(pos, end).replace(/[^\r\n\u2028\u2029]/g, '');
    at = end;
  }
  return out + source.slice(at);
}

const CSS = stripCss(read('index.css'), 'index.css');

/* ─────────────────────────── the CSS half ─────────────────────────── */

const BLOCKS = themeBlocks(CSS);

const SURFACES = ['page', 'card', 'panel'] as const;
const THEMES = ['light', 'dark'] as const;

/** The off track as it paints on `surface`: the well's veil over it. */
const offOn = (theme: (typeof THEMES)[number], surface: string) =>
  composite(mixOf(BLOCKS, theme, 'glass-well'), resolve(BLOCKS, theme, surface));

describe('the on fill clears 3 : 1 on every surface, in both themes', () => {
  // The on arm's boundary is its `accent` fill and edge; a re-valued `accent` must not take it under.
  it.each(THEMES)('%s `accent` is at or above 3 : 1 on page, card and panel', (theme) => {
    const on = resolve(BLOCKS, theme, 'accent');
    for (const surface of SURFACES)
      expect(
        ratio(on, resolve(BLOCKS, theme, surface)),
        `accent on ${surface}`,
      ).toBeGreaterThanOrEqual(3);
  });
});

describe('on and off are told apart by the fill, with no symbol', () => {
  // WCAG 1.4.1's Understanding counts a 3 : 1 difference in lightness as a distinction beyond
  // colour; the knob's side is the other.
  it.each(THEMES)('%s `accent` stands 3 : 1 from the off well on page, card and panel', (theme) => {
    const on = resolve(BLOCKS, theme, 'accent');
    for (const surface of SURFACES)
      expect(ratio(on, offOn(theme, surface)), `on vs off on ${surface}`).toBeGreaterThanOrEqual(3);
  });
});

describe('the two arms keep one shadow shape, so a focused toggle fades', () => {
  // A list pair where one shadow is inset and the other is not interpolates discretely (CSS
  // Backgrounds 3, box-shadow animation), so the on arm holds an inset slot of its own.
  it('paints `switch-on` in `accent`, with an inset slot first and the halo last', () => {
    const body = ruleBody(CSS, '@utility switch-on');
    expect(body).toMatch(/background-color:\s*var\(--color-accent\);/);
    expect(body).toMatch(/box-shadow:\s*inset [^,;]+,\s*var\(--focus-halo\);\s*\}$/);
  });

  it('gives `switch-well` the well inset first and the halo last', () => {
    expect(ruleBody(CSS, '@utility switch-well')).toMatch(
      /box-shadow:\s*var\(--shadow-glass-well\),\s*var\(--focus-halo\);\s*\}$/,
    );
  });

  it.each(THEMES)(
    "%s `--shadow-glass-well`, the off arm's first slot, is an inset shadow",
    (theme) => {
      expect(BLOCKS[theme]).toMatch(/--shadow-glass-well:\s*inset /);
    },
  );
});

describe("the off track is the segmented control's well", () => {
  it("fills with the well's colour and draws the well's `ink` 8 % ring on the border", () => {
    const body = ruleBody(CSS, '@utility switch-well');
    expect(body).toMatch(/background-color:\s*var\(--color-glass-well\);/);
    // The well's own ring, as `glass-well` writes it, so the two cannot drift apart.
    const ring = ruleBody(CSS, '@utility glass-well').match(
      /inset 0 0 0 1px (color-mix\(in srgb, var\(--color-ink\) 8%, transparent\))/,
    );
    expect(ring, "the well's ring moved").not.toBeNull();
    expect(body).toContain(`border-color: ${ring![1]};`);
  });
});

describe("the knob is the selected segment's, in both states", () => {
  it('leaves no knob token or utility of its own', () => {
    for (const block of [BLOCKS.light, BLOCKS.dark])
      expect(declaredIn(block, 'switch-knob')).toBeUndefined();
    expect(CSS).not.toMatch(/@utility switch-knob\b/);
  });

  // DESCRIPTIVE, not a floor: the readings the signed recipe gives, so a change cannot be quiet.
  // `glass-knob-tint` is less opaque than the old switch knob, so on `accent` it takes more copper.
  it.each([
    ['light', 3.72],
    ['dark', 4.88],
  ] as const)('%s reads the knob against the on track as recorded', (theme, at) => {
    const accent = resolve(BLOCKS, theme, 'accent');
    const knob = composite(knobTintOf(BLOCKS, theme), accent);
    expect(ratio(knob, accent)).toBeCloseTo(at, 2);
  });

  // Under 3 : 1, the glass knob's recorded shortfall against its well (`index.css`, THE GLASS KNOB):
  // off, the fill's 3 : 1 against on and the knob's side carry the state.
  it.each([
    ['light', 1.09],
    ['dark', 1.58],
  ] as const)('%s reads the knob against the off track on `card` as recorded', (theme, at) => {
    const off = offOn(theme, 'card');
    const knob = composite(knobTintOf(BLOCKS, theme), off);
    expect(ratio(knob, off)).toBeCloseTo(at, 2);
  });
});

// controls.md § Wave 42, Disabled and busy: on takes wave 38's `accent-disabled`, opaque, the knob
// held. Disabled is exempt from contrast (1.4.3, 1.4.11), so these are readings, not floors.
describe('a disabled switch that is on is the primary’s disabled fill', () => {
  it.each(THEMES)('%s `accent-disabled` is `accent` 26 %% into `card`, opaque', (theme) => {
    const fill = mixInto(BLOCKS, theme, 'accent-disabled');
    const signed = composite(
      { ch: channels(resolve(BLOCKS, theme, 'accent')), alpha: 0.26 },
      resolve(BLOCKS, theme, 'card'),
    );
    expect(fill).toBe(signed);
  });

  it.each([
    ['light', 1.13],
    ['dark', 1.1],
  ] as const)('%s reads the held knob against the disabled on track as recorded', (theme, at) => {
    const fill = mixInto(BLOCKS, theme, 'accent-disabled');
    const knob = composite(knobTintOf(BLOCKS, theme), fill);
    expect(ratio(knob, fill)).toBeCloseTo(at, 2);
  });
});

/* ────────────────────────── the markup half ────────────────────────── */

describe('the markup points at the recipe', () => {
  // ON THE ARM, not merely in the file: a whole-file match stays green with the edge on any
  // sibling of the track.
  it('`Switch.tsx` wears `accent` on the on arm and no `field-border` anywhere', () => {
    const src = stripTs(read('components/ui/Switch.tsx'), 'components/ui/Switch.tsx');
    const off = src.split('\n').filter((l) => /\bswitch-well\b/.test(l));
    expect(off.length, 'the off arm vanished').toBeGreaterThan(0);
    const on = src.split('\n').filter((l) => /\bswitch-on\b/.test(l));
    expect(on.length, 'the on arm vanished').toBeGreaterThan(0);
    for (const line of on) expect(line).toMatch(/\bborder-accent\b/);
    expect(src, '`field-border` is back on the switch').not.toMatch(/\bborder-field-border\b/);
    expect(src, 'the `ink` on-fill is back').not.toMatch(/\bbg-ink\b/);
    expect(src, 'the switch is back on `panel-border`').not.toMatch(/\bborder-panel-border\b/);
    expect(src, 'the knob is not the segmented knob').toMatch(/\bglass-knob-tint\b/);
  });
});
