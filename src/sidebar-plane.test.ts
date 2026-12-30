import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import {
  barePlanes,
  channels,
  composite,
  glassPlanes,
  knobTintOf,
  mixOf,
  ratio,
  resolve,
  stripCss,
  themeBlocks,
  veilOf,
} from './__fixtures__/palette';

// THE WALL FOLLOWS THE THEME, AND THE ACTIVE ROUTE STANDS ON A KNOB. The sidebar is a step
// deeper than the canvas in BOTH themes, so nothing here may assume a plane that is dark in
// either. The current item is drawn by one glass knob, the label's weight and the glyph's accent,
// and no fill or edge of its own (current-item.md § Signed): the knob is faint against the
// glass, which the spec records as a shortfall, so what is held here is the item's reading ON it.
//
// TWO HALVES, NEITHER CATCHING THE OTHER — the split `field-border.test.ts` records. The
// tokens can be perfect and the pill still carry the old lozenge, because nothing else
// reads `Sidebar.tsx` for colour.
//
// WHAT DELIBERATELY TAKES NO FLOOR HERE: `sb-label`, a shortfall the owner ruled on and
// `palette-mirror.test.ts` records AT its value — a floor here would be this file quietly
// overruling it.
const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');

/** Copied SIGNATURE AND ALL rather than imported:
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
const THEMES = ['light', 'dark'] as const;

// THE ROWS STAND ON TWO GROUNDS: the floating panel's glass, read at its opaque fallback `card`
// (glass.md § Signed: the default is built to pass on its own), and the «Ще» sheet's dialog glass
// over the scrim, read on each plane the page behind can put under it (mobile-bar-and-sheet.md,
// § Implementation amendment). The current row's reading on its knob is held apart, below.
type Ground = 'panel' | 'sheet';
const planesOf = (theme: (typeof THEMES)[number], ground: Ground): string[] =>
  ground === 'panel'
    ? [resolve(BLOCKS, theme, 'card')]
    : glassPlanes(CSS, theme, {
        fill: 'glass-dialog-fill',
        over: ['card', 'panel'],
        veil: 'scrim',
      });
/** The least reading of `text` over `ground`, each plane first veiled by `over` where it is given. */
const leastOn = (
  theme: (typeof THEMES)[number],
  ground: Ground,
  text: string,
  over?: (plane: string) => string,
) => Math.min(...planesOf(theme, ground).map((plane) => ratio(text, over ? over(plane) : plane)));
const GROUND_CASES = THEMES.flatMap((theme) =>
  (['panel', 'sheet'] as const).map((ground) => [theme, ground] as const),
);

describe('the rows read on the panel and on the sheet', () => {
  const cases = GROUND_CASES;

  it.each(cases)('%s on %s: an idle route clears 4.5 : 1', (theme, ground) => {
    expect(leastOn(theme, ground, resolve(BLOCKS, theme, 'sb-item'))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(cases)('%s on %s: a hovered route clears 4.5 : 1 on its ground', (theme, ground) => {
    const hovered = (plane: string) => composite(veilOf(BLOCKS, theme, 'sb-item-hover-bg'), plane);
    expect(
      leastOn(theme, ground, resolve(BLOCKS, theme, 'sb-item-hover'), hovered),
    ).toBeGreaterThanOrEqual(4.5);
  });

  // The capital line is 11 px text under the wordmark, the panel's alone.
  it.each(THEMES)('%s: the capital line and its change clear 4.5 : 1 on `card`', (theme) => {
    const card = resolve(BLOCKS, theme, 'card');
    for (const token of ['muted', 'pos', 'neg'] as const) {
      expect(ratio(resolve(BLOCKS, theme, token), card), token).toBeGreaterThanOrEqual(4.5);
    }
  });

  // The super-admin's role band: the shield on `ink` 5 % over the panel, the band's one ground.
  it.each(THEMES)('%s: the role band shield clears 3 : 1', (theme) => {
    const band = composite(
      { ch: channels(resolve(BLOCKS, theme, 'ink')), alpha: 0.05 },
      resolve(BLOCKS, theme, 'card'),
    );
    expect(ratio(resolve(BLOCKS, theme, 'sb-icon-active'), band)).toBeGreaterThanOrEqual(3);
  });
});

// AND ON THE GLASS ITSELF, wherever the glow can put it: the fallback above is what Safari's
// unreported reduced transparency may still show, this is what every blurring browser paints
// (glass.md § Signed: the default must pass on its own). The same planes the KPI cards read on.
describe('the panel reads on its glass over the glow', () => {
  const least = (theme: (typeof THEMES)[number], ink: string, veil?: string) =>
    Math.min(
      ...glassPlanes(CSS, theme).map((plane) =>
        ratio(ink, veil ? composite(veilOf(BLOCKS, theme, veil), plane) : plane),
      ),
    );

  it.each(
    THEMES.flatMap((theme) =>
      (
        [
          ['sb-item', 'an idle route'],
          ['muted', 'the capital line and the captions'],
          ['pos', 'a gain on the capital line'],
          ['neg', 'a loss on the capital line'],
        ] as const
      ).map(([token, role]) => [theme, token, role] as const),
    ),
  )('%s: `%s` (%s) clears 4.5 : 1 on its least contrasting plane', (theme, token) => {
    expect(least(theme, resolve(BLOCKS, theme, token))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEMES)('%s: a hovered route clears 4.5 : 1 on its ground', (theme) => {
    expect(
      least(theme, resolve(BLOCKS, theme, 'sb-item-hover'), 'sb-item-hover-bg'),
    ).toBeGreaterThanOrEqual(4.5);
  });

  // The super-admin's role band, `ink` 5 % over the glass.
  it.each(THEMES)('%s: the role band reads, its word 4.5 : 1 and its shield 3 : 1', (theme) => {
    const band = (ink: string) =>
      Math.min(
        ...glassPlanes(CSS, theme).map((plane) =>
          ratio(
            ink,
            composite({ ch: channels(resolve(BLOCKS, theme, 'ink')), alpha: 0.05 }, plane),
          ),
        ),
      );
    expect(band(resolve(BLOCKS, theme, 'ink')), 'the word').toBeGreaterThanOrEqual(4.5);
    expect(band(resolve(BLOCKS, theme, 'sb-icon-active')), 'the shield').toBeGreaterThanOrEqual(3);
  });
});

// The current item stands on the knob wherever a navigation is drawn (current-item.md § Signed): the
// dock, the panel and the rail over their glass and its opaque fallback, the sheet over the dialog's
// glass and its fallback, each with the knob at its alpha and opaque too where transparency is
// reduced. The rail has no label, so its glyph is all it reads.
describe('the current item reads on its knob', () => {
  const glass = (theme: (typeof THEMES)[number]) => [
    ...glassPlanes(CSS, theme),
    resolve(BLOCKS, theme, 'card'),
  ];
  const SURFACES = {
    dock: { planes: glass, label: true },
    panel: { planes: glass, label: true },
    rail: { planes: glass, label: false },
    sheet: {
      planes: (theme: (typeof THEMES)[number]) => [
        ...planesOf(theme, 'sheet'),
        resolve(BLOCKS, theme, 'card'),
      ],
      label: true,
    },
  } as const;
  const SURFACE_CASES = THEMES.flatMap((theme) =>
    (Object.keys(SURFACES) as (keyof typeof SURFACES)[]).map(
      (surface) => [theme, surface] as const,
    ),
  );

  const least = (theme: (typeof THEMES)[number], surface: keyof typeof SURFACES, ink: string) => {
    const tint = knobTintOf(BLOCKS, theme);
    return Math.min(
      ...SURFACES[surface]
        .planes(theme)
        .flatMap((plane) => [
          ratio(ink, composite(tint, plane)),
          ratio(ink, composite({ ...tint, alpha: 1 }, plane)),
        ]),
    );
  };

  it.each(SURFACE_CASES)('%s on the %s: the glyph clears 3 : 1', (theme, surface) => {
    expect(least(theme, surface, resolve(BLOCKS, theme, 'accent'))).toBeGreaterThanOrEqual(3);
  });

  it.each(SURFACE_CASES.filter(([, surface]) => SURFACES[surface].label))(
    '%s on the %s: the label clears 4.5 : 1',
    (theme, surface) => {
      expect(least(theme, surface, resolve(BLOCKS, theme, 'ink'))).toBeGreaterThanOrEqual(4.5);
    },
  );
});

// A GLYPH THAT STANDS ALONE IS BOUND BY 1.4.11, which is what separates the rail from the
// expanded pills: beside its own visible label a glyph is decorative, and the rail has no
// labels — the name is an `aria-label` and the tooltip is for the pointer — so the glyph is
// the whole of what identifies a route.
// On the rail's glass over the glow, and on the opaque `card` its fallback shows
// (rail-and-account-foot.md § Signed, O3; glass.md § Signed: the default must pass on its own).
describe('the rail draws its glyphs alone, so they are held to 1.4.11', () => {
  const least = (theme: (typeof THEMES)[number], ink: string, veil?: string) =>
    Math.min(
      ...[...glassPlanes(CSS, theme), resolve(BLOCKS, theme, 'card')].map((plane) =>
        ratio(ink, veil ? composite(veilOf(BLOCKS, theme, veil), plane) : plane),
      ),
    );

  it.each(THEMES)('%s: an idle rail glyph clears 3 : 1 on the glass', (theme) => {
    expect(least(theme, resolve(BLOCKS, theme, 'sb-icon'))).toBeGreaterThanOrEqual(3);
  });

  it.each(THEMES)('%s: a hovered rail glyph clears 3 : 1 on its ground', (theme) => {
    expect(
      least(theme, resolve(BLOCKS, theme, 'sb-icon'), 'sb-item-hover-bg'),
    ).toBeGreaterThanOrEqual(3);
  });

  // It shows a value rather than offering two, so it is TEXT and reads `ink`.
  it.each(THEMES)('%s: the rail currency symbol clears 4.5 : 1 on the glass', (theme) => {
    expect(least(theme, resolve(BLOCKS, theme, 'ink'))).toBeGreaterThanOrEqual(4.5);
  });

  // The super-admin's strip: the shield names the role on its own (its word is the tooltip).
  it.each(THEMES)('%s: the role strip shield clears 3 : 1 on `accent-tint`', (theme) => {
    expect(least(theme, resolve(BLOCKS, theme, 'accent'), 'accent-tint')).toBeGreaterThanOrEqual(3);
  });
});

// C1 (rail-and-account-foot.md § Signed): a solid box, so it reads on its own fill wherever it sits.
describe('the count is solid accent', () => {
  it.each(THEMES)('%s: `accent-fg` clears 4.5 : 1 on `accent`', (theme) => {
    expect(
      ratio(resolve(BLOCKS, theme, 'accent-fg'), resolve(BLOCKS, theme, 'accent')),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

// J2 (rail-and-account-foot.md § Wave 29, and § Wave 30): the collapsed header has no surface and
// scrolls with the page, so its planes are the bare page and each glow peak, never a card. The 360
// bar is the same form (mobile-bar-and-sheet.md § Implementation amendment: the dissolved bar). Its
// plate is a logotype, which 1.4.11 exempts; the mark reads on the plate, not on the page.
describe('the collapsed header and the 360 bar read on the bare page', () => {
  const least = (theme: (typeof THEMES)[number], ink: string) =>
    Math.min(...barePlanes(CSS, theme).map((plane) => ratio(ink, plane)));

  it.each(
    THEMES.flatMap((theme) =>
      (
        [
          ['ink', 'the wordmark, the figure and the role'],
          ['muted', "the label, the rate line and the figure's ₴"],
          ['pos', 'a gain'],
          ['neg', 'a loss'],
        ] as const
      ).map(([token, role]) => [theme, token, role] as const),
    ),
  )('%s: `%s` (%s) clears 4.5 : 1', (theme, token) => {
    expect(least(theme, resolve(BLOCKS, theme, token))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEMES)('%s: the role shield clears 3 : 1', (theme) => {
    expect(least(theme, resolve(BLOCKS, theme, 'accent'))).toBeGreaterThanOrEqual(3);
  });
});

// The foot's two sets are the one segmented control (controls.md § Signed, D2), on the panel's
// ground and on the sheet's: the glass well over the ground, the selected segment the tinted knob
// over the well.
describe("the foot's segmented control reads on the panel and on the sheet", () => {
  const well = (theme: (typeof THEMES)[number]) => (plane: string) =>
    composite(mixOf(BLOCKS, theme, 'glass-well'), plane);
  const knob = (theme: (typeof THEMES)[number]) => (plane: string) =>
    composite(knobTintOf(BLOCKS, theme), well(theme)(plane));
  const cases = GROUND_CASES;

  it.each(cases)(
    '%s on %s: the idle currency symbol clears 4.5 : 1 on the well',
    (theme, ground) => {
      expect(
        leastOn(theme, ground, resolve(BLOCKS, theme, 'muted'), well(theme)),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  // The same label under H2's `ink` 5 % hover veil: the drawer's wall left it under 1.4.3, and
  // the sheet's glass clears it.
  it.each(cases)(
    '%s on %s: the hovered currency symbol clears 4.5 : 1 on the veiled well',
    (theme, ground) => {
      const veiled = (plane: string) =>
        composite({ ch: channels(resolve(BLOCKS, theme, 'ink')), alpha: 0.05 }, well(theme)(plane));
      expect(
        leastOn(theme, ground, resolve(BLOCKS, theme, 'muted'), veiled),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(cases)('%s on %s: the selected label clears 4.5 : 1 on the knob', (theme, ground) => {
    expect(
      leastOn(theme, ground, resolve(BLOCKS, theme, 'segment-label'), knob(theme)),
    ).toBeGreaterThanOrEqual(4.5);
  });

  // A theme segment is a GLYPH with no visible word, so 1.4.11 asks 3 of it, not 1.4.3's 4.5.
  it.each(cases)('%s on %s: an idle theme glyph clears 3 : 1 on the well', (theme, ground) => {
    expect(
      leastOn(theme, ground, resolve(BLOCKS, theme, 'muted'), well(theme)),
    ).toBeGreaterThanOrEqual(3);
  });
});

describe('the inverted plane is gone from the stylesheet', () => {
  // THE WHOLE STYLESHEET, not the two palette blocks: a name re-minted under `:root`, a
  // media query or a new scope would be just as real and invisible to a two-block check.
  const RETIRED = ['sidebar', 'sidebar-text', 'sidebar-muted', 'sidebar-inset', 'sidebar-nav'];

  it.each(RETIRED)('declares no `--color-%s` anywhere', (name) => {
    expect(CSS).not.toMatch(new RegExp(`--color-${name}\\s*:`));
  });

  // Retired for their reason rather than as a tidy-up: it existed for "the one plane that is
  // dark in both themes", and there is no such plane.
  it('declares no `--color-pos-on-dark`', () => {
    expect(CSS).not.toMatch(/--color-pos-on-dark\s*:/);
  });

  // `[data-dark-surface]` gave a light theme's rail dark furniture and a light focus ring,
  // both right while the wall was dark in both themes and both wrong now. STRIPPED, like
  // every other reading here: prose may go on explaining what the scope was and why it went.
  it('has no `[data-dark-surface]` scope left', () => {
    expect(CSS).not.toContain('[data-dark-surface]');
  });
});

/* ───────────────────────── the markup half ───────────────────────── */

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const SOURCES = new Map(
  sourceFiles(here)
    .map((f) => relative(here, f).split(sep).join('/'))
    .map((f) => [f, stripTs(read(f), f)] as const),
);
const source = (f: string) => {
  const s = SOURCES.get(f);
  expect(s, `${f} is gone — this pin needs rewriting`).toBeDefined();
  return s!;
};
const wearing = (re: RegExp) =>
  [...SOURCES.entries()].filter(([, s]) => re.test(s)).map(([f]) => f);

describe('the rail paints its pill recipe', () => {
  /** `pillClass`'s body alone: the active arm is three utilities inside one returned
   *  template string, and a whole-file match would go green with any of them on the capital
   *  card or the currency toggle instead. */
  const pillClass = () => {
    const src = source('app/Sidebar.tsx');
    const at = src.indexOf('function pillClass(');
    expect(
      at,
      '`pillClass` is gone — the nav recipe moved and this pin must follow',
    ).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf('\n}', at));
  };

  /** The two arms of the `isActive` ternary, separately. Every utility NOT inside an arm is
   *  shared by both pills, and a `hover:` in the shared part outranks the active arm beside
   *  it: one specificity class higher, emitted later. */
  const arms = () => {
    const body = pillClass();
    const q = body.match(/'[^']*'/g) ?? [];
    expect(
      q.length,
      'the two arms of `pillClass` are no longer two strings',
    ).toBeGreaterThanOrEqual(2);
    // The active arm is the bold one; the idle arm is regular and holds the hover.
    const active = q.find((a) => /\bfont-bold\b/.test(a));
    expect(active, 'no arm names the active state').toBeDefined();
    // Everything before the first arm. Comments are already stripped, so an apostrophe in
    // prose cannot be mistaken for the start of one.
    return { body, active: active!, shared: body.slice(0, body.indexOf("'")) };
  };

  // The current row is the knob, the label's weight and ink, and the glyph's accent
  // (current-item.md § Signed); the weight is the cue that is not colour.
  it('marks the active route by the label alone, the knob drawing the rest', () => {
    const { active } = arms();
    // The label is `ink` 700 (shell.md § Signed, G1); the glyph's `accent` is `nav-glyphs`'.
    expect(active, 'the active label').toMatch(/\btext-ink\b/);
    expect(active, 'the active label is not 700').toMatch(/\bfont-bold\b/);
    // The platform's selected pair, as the dock's current tab takes it: the knob is `Highlight`.
    for (const forced of [
      'forced-colors:text-[HighlightText]',
      'forced-colors:outline-[Highlight]',
      'forced-colors:forced-color-adjust-none',
      'forced-colors:[--focus-halo:0_0_#0000]',
    ]) {
      expect(active.split(/[\s']+/), `the active label has no ${forced}`).toContain(forced);
    }
  });

  // THE REGRESSION NAMED, NOT A DEAD TOKEN. Asserting `bg-sidebar-text` was absent cannot
  // fail: the stylesheet half above proves that name is declared nowhere. What the rail must
  // not grow back is a fill, an edge or a hover on the active pill: the knob under it is the
  // whole of its ground.
  it('leaves no fill, no shadow and no hover on the active pill', () => {
    const { active } = arms();
    const words = active.split(/[\s']+/).filter(Boolean);
    expect(
      words.filter((w) => /(^|:)bg-/.test(w)),
      'the active arm paints a fill',
    ).toEqual([]);
    expect(
      words.filter((w) => w.includes('shadow')),
      'the active arm paints a shadow',
    ).toEqual([]);
    expect(
      words.filter((w) => w.startsWith('hover:')),
      'the active arm answers a hover',
    ).toEqual([]);
  });

  // G1 (shell.md § Signed): 44 tall at r12, padding 0 12, one recipe for every row.
  it('draws every row 44 tall at r12 with 12 px sides', () => {
    // The template both arms extend, not `shared`, which stops at the signature's own quotes.
    expect(arms().body, 'the row is not padded 0 12').toMatch(/`block w-full[^`]*\spx-3\s/);
    const src = source('app/Sidebar.tsx');
    expect(src, 'the row is not 44 tall at r12').toMatch(
      /const ROW = pillClass\('py-\[13px\]', 'rounded-\[12px\]'\);/,
    );
  });

  it('lifts a hovered route onto its own ground rather than fading the pill', () => {
    const { body } = arms();
    expect(body, 'the hover ground').toContain('sb-item-hover-bg');
    // `opacity-85` dimmed label and fill together, which is not a state the palette can
    // score; a ground plus a text lift is two readable values.
    expect(body, 'the pill still fades instead of lifting').not.toContain('hover:opacity-85');
  });

  // THE COLLISION THIS FILE SHIPPED ONCE: `hover:` beats the active arm's plain utilities —
  // higher specificity, later in the sheet — so a hover in the SHARED part repaints the
  // current route as an idle one under the pointer, taking the tint and the accent label
  // together. Nothing renders in this suite, so it is pinned structurally.
  it('keeps hover out of the part both pills share', () => {
    expect(arms().shared).not.toMatch(/hover:/);
  });
});

// THE PANEL FLOATS ON THE GLASS (shell.md § Signed, G1; glass.md § Signed): 260 wide, 16 from the
// top, the left and the bottom, r26, padding 16 14 12. It is the expanded state of the one card the
// rail collapses into (rail-and-account-foot.md § Wave 29), so the card wears the glass and the
// panel's geometry is that card's `CARD_PANEL`. The glass utility carries the opaque fallback, so
// the card names the utility and nothing that would override its edge.
describe('the expanded panel is a floating glass card', () => {
  const constant = (name: string) => {
    const value = source('app/Sidebar.tsx').match(new RegExp(`const ${name} =\\s*'([^']*)'`))?.[1];
    expect(value, `\`${name}\` is not declared`).toBeDefined();
    return value!;
  };
  const card = () => {
    const lines = source('app/Sidebar.tsx')
      .split('\n')
      .filter((l) => /\$\{collapsed \? CARD_RAIL : CARD_PANEL\}/.test(l));
    expect(lines.length, 'the card is not one element').toBe(1);
    return lines[0]!;
  };

  it('wears the glass at r26, with no edge or fill of its own', () => {
    expect(card()).toMatch(/(?<![-\w[])glass(?![-\w])/);
    expect(constant('CARD_PANEL')).toMatch(/\brounded-\[26px\]/);
    // The tween's own property list names `border-radius`, which is no edge.
    const drawn = card().replace(/transition-\[[^\]]*\]/, '');
    for (const classes of [drawn, constant('CARD_PANEL')]) {
      expect(classes, 'the panel overrides the glass edge').not.toMatch(/--glass-edge|\bborder\b/);
      expect(classes, 'the panel paints a fill over the glass').not.toMatch(/\bbg-/);
    }
  });

  it('stands 16 from the top, the left and the bottom, 260 wide', () => {
    const panel = constant('CARD_PANEL');
    expect(panel).toMatch(/\bmt-4\b/);
    expect(panel).toMatch(/\bml-\[max\(16px,env\(safe-area-inset-left\)\)\]/);
    expect(panel).toMatch(/\bh-\[calc\(100dvh-16px-max\(16px,env\(safe-area-inset-bottom\)\)\)\]/);
    expect(panel).toMatch(/\bw-\[260px\]/);
  });

  it('is padded 16 14 12', () => {
    const contents = constant('CONTENTS_PANEL');
    expect(contents).toMatch(/\bpt-4\b/);
    expect(contents).toMatch(/\bpx-3\.5\b/);
    expect(contents).toMatch(/\bpb-3\b/);
  });
});

describe('nothing still assumes a plane that is dark in both themes', () => {
  it.each(['app/Sidebar.tsx', 'components/ui/KpiCard.tsx'])('%s carries no `text-white`', (f) => {
    expect(
      source(f),
      'a `text-white` is back on a plane that follows the theme — a literal that cannot ' +
        'invert, correct only while this plane was dark in both',
    ).not.toMatch(/\btext-white\b/);
  });

  it('paints no `pos-on-dark` anywhere in `src/`', () => {
    expect(wearing(/\bpos-on-dark\b/)).toEqual([]);
  });

  it('opens no overlay on `bg-sidebar/40`', () => {
    expect(
      wearing(/\bbg-sidebar\/40\b/),
      'an overlay is back on a fraction of the wall, which LIGHTENS the light backdrop ' +
        'instead of veiling it now that the wall follows the theme; `scrim` is the per-theme veil',
    ).toEqual([]);
  });

  it('stamps `data-dark-surface` on nothing', () => {
    expect(wearing(/data-dark-surface/)).toEqual([]);
  });
});
