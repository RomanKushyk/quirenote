import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { declaredHex, resolve, stripCss, themeBlocks } from '../__fixtures__/palette';

// THE LOGO, THE BOND AND ITS CLIPPED COUPON ON A PLATE, IS DRAWN IN FOUR PLACES (*Brand*): `Mark`
// in ./Sidebar.tsx, ../../public/favicon.svg (the tab's own 16-grid drawing),
// ../../scripts/build-touch-icon.mjs, and the PNGs it writes. Comparing a raster to an SVG needs
// a renderer vitest does not have, so each PNG is pinned through its GENERATOR and then READ
// BACK, because nothing re-runs that command and a corrected script would otherwise go green
// over a stale icon. The geometry below is the signed spec's (brand.md § Wave 54), pinned by
// hand and never derived from the copies it checks: derived, it would agree with whatever they
// draw.
//
// Paths resolve from THIS file, not `process.cwd()`, or the suite goes down with ENOENT the
// moment vitest is given a different root.
const here = dirname(fileURLToPath(import.meta.url));
/** Comments out of the two copies that are code. Not cosmetic: `Sidebar.tsx` annotates the
 *  mark it draws and the script transcribes the geometry in prose, so an unstripped read
 *  lets a comment answer for a drawing.
 *
 *  THE FAVICON IS READ RAW and must stay that way: it is XML, and the well-formedness arm
 *  below reads its `<!-- -->` comments as its subject.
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
const SIDEBAR = stripTs(readFileSync(join(here, 'Sidebar.tsx'), 'utf8'), 'Sidebar.tsx');
const RAIL = stripTs(readFileSync(join(here, 'SidebarRail.tsx'), 'utf8'), 'SidebarRail.tsx');
const APP_HEADER = stripTs(readFileSync(join(here, 'AppHeader.tsx'), 'utf8'), 'AppHeader.tsx');
const SIGNED_OUT = stripTs(
  readFileSync(join(here, 'SignedOutShell.tsx'), 'utf8'),
  'SignedOutShell.tsx',
);
const FAVICON = readFileSync(join(here, '..', '..', 'public', 'favicon.svg'), 'utf8');
/** What the favicon draws, its comments cut: a comment may name a path or a rule the file no
 *  longer holds, and only the well-formedness arm below wants the comments themselves. */
const FAVICON_DRAWN = FAVICON.replace(/<!--[\s\S]*?-->/g, '');
const SCRIPT = stripTs(
  readFileSync(join(here, '..', '..', 'scripts', 'build-touch-icon.mjs'), 'utf8'),
  'build-touch-icon.mjs',
);
/** The script's touch-icon half, from its first const to the mail's. */
const TOUCH_SCRIPT = SCRIPT.slice(
  SCRIPT.indexOf('const TOUCH_PX'),
  SCRIPT.indexOf('const MAIL_PLATE_LIGHT'),
);
/** The script's mail half, from its first const to the end. */
const MAIL_SCRIPT = SCRIPT.slice(SCRIPT.indexOf('const MAIL_PLATE_LIGHT'));
const ICON = readFileSync(join(here, '..', '..', 'public', 'apple-touch-icon.png'));

const CSS = stripCss(readFileSync(join(here, '..', 'index.css'), 'utf8'), 'index.css');

const BLOCKS = themeBlocks(CSS);

/** The plate and the mark, per theme. */
const PAIR = (theme: 'light' | 'dark') => [
  resolve(BLOCKS, theme, 'logo-outline'),
  declaredHex(BLOCKS, theme, 'card'),
];

const VIEW_BOX = '0 0 120 120';
/** The 120 box is this much of the plate, never cropped to the ink (brand.md § Wave 54). */
const BOX_RATIO = 0.63;

/** The signed bond in its 120 box: a certificate less its corner, with its fillets. */
const BOND =
  'M38 26 H82 A12 12 0 0 1 94 38 V54 A4 4 0 0 1 90 58 H62 A4 4 0 0 0 58 62 V90 A4 4 0 0 1 54 94 H38 A12 12 0 0 1 26 82 V38 A12 12 0 0 1 38 26 Z';
/** The signed coupon: a 30 × 30 square at r8 from (66,66) turned −14° about (81,81), the turn
 *  baked into the path, so it needs `L` and leans out of the bond's right and bottom edges. */
const COUPON =
  'M70.58 68.14 L84.16 64.75 A8 8 0 0 1 93.86 70.58 L97.25 84.16 A8 8 0 0 1 91.42 93.86 L77.84 97.25 A8 8 0 0 1 68.14 91.42 L64.75 77.84 A8 8 0 0 1 70.58 68.14 Z';
/** Two filled paths, the bond first, one colour: nothing is cut out of either. */
const DRAWING = [BOND, COUPON];

/** The tab's own drawing on the 16 grid (brand.md § Wave 54): the bond's coordinates are whole,
 *  the coupon keeps the 120 box's tilt at 16 px by the owner's ruling, so its are not. */
const TAB_BOND =
  'M5 3 H11 A2 2 0 0 1 13 5 V7 A1 1 0 0 1 12 8 H9 A1 1 0 0 0 8 9 V12 A1 1 0 0 1 7 13 H5 A2 2 0 0 1 3 11 V5 A2 2 0 0 1 5 3 Z';
const TAB_COUPON =
  'M9.55 9.3 L11.49 8.82 A1 1 0 0 1 12.7 9.55 L13.18 11.49 A1 1 0 0 1 12.45 12.7 L10.51 13.18 A1 1 0 0 1 9.3 12.45 L8.82 10.51 A1 1 0 0 1 9.55 9.3 Z';
const TAB = [TAB_BOND, TAB_COUPON];

/** Every `d="…"` in source order. */
function paths(source: string): string[] {
  return [...source.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]);
}

/** One presentation attribute's values in source order, camel or kebab — JSX
 *  writes `fillRule`, the two plain files write `fill-rule`. */
function attr(source: string, name: string): string[] {
  const kebab = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  return [...source.matchAll(new RegExp(`\\b(?:${name}|${kebab})="([^"]+)"`, 'g'))].map(
    (m) => m[1],
  );
}

/** The plate sizes `Mark` takes, as `[side, corner, mark box]` in px, read off its table. */
function plates(): number[][] {
  return [
    ...SIDEBAR.matchAll(
      /(\d+):\s*\{\s*plate:\s*'size-\[(\d+)px\] rounded-\[(\d+)px\]',\s*mark:\s*'size-\[([\d.]+)px\]',?\s*\}/g,
    ),
  ].map((m) => {
    expect(Number(m[2]), `the ${m[1]} entry draws a plate of another size`).toBe(Number(m[1]));
    return [Number(m[1]), Number(m[3]), Number(m[4])];
  });
}

/** The sizes a file asks `Mark` for, in source order. */
function markSizes(source: string): number[] {
  return [...source.matchAll(/<Mark size=\{(\d+)\}/g)].map((m) => Number(m[1]));
}

/** A non-interlaced 8-bit RGB PNG to raw pixels, or RGBA for the mail's mark — the five
 *  unfiltering cases of the spec, against a whole image dependency for a few questions about
 *  checked-in files. Written narrow on purpose: anything but the format the script emits
 *  throws rather than being decoded approximately. */
function decode(png: Buffer, alpha = false): Buffer {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  expect(png[24], 'the icon is no longer 8 bits a channel').toBe(8);
  expect(
    png[25],
    alpha
      ? 'the mail mark lost its alpha channel — its corners must take the card behind them'
      : 'the icon grew an alpha channel — iOS needs it opaque',
  ).toBe(alpha ? 6 : 2);
  expect(png[28], 'the icon is interlaced, which this walk does not undo').toBe(0);
  const idat: Buffer[] = [];
  for (let i = 8; i < png.length;) {
    const len = png.readUInt32BE(i);
    if (png.toString('ascii', i + 4, i + 8) === 'IDAT') idat.push(png.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = alpha ? 4 : 3;
  const stride = width * bpp + 1;
  const out = Buffer.alloc(width * height * bpp);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * stride];
    for (let x = 0; x < width * bpp; x++) {
      const a = x >= bpp ? out[y * width * bpp + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * width * bpp + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * width * bpp + x - bpp] : 0;
      let v = raw[y * stride + 1 + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`unknown PNG filter ${filter} on row ${y}`);
      out[y * width * bpp + x] = v & 255;
    }
  }
  return out;
}

type Pixel = { hex: string; alpha: number };

/** A square PNG as `at(x, y)`: the colour as `#rrggbb` and the alpha, 255 for the opaque icon. */
function reader(png: Buffer, alpha: boolean): (x: number, y: number) => Pixel {
  const width = png.readUInt32BE(16);
  const raw = decode(png, alpha);
  const bpp = alpha ? 4 : 3;
  return (x, y) => {
    const i = (y * width + x) * bpp;
    const hex = `#${[0, 1, 2].map((k) => raw[i + k].toString(16).padStart(2, '0')).join('')}`;
    return { hex, alpha: alpha ? raw[i + 3] : 255 };
  };
}

/** One numeric const out of the script. Its sizes and offsets are figures, so they are
 *  recomputed here rather than restated — the icon is checked against what the script says,
 *  not against a number typed twice. */
function scriptNum(name: string): number {
  const m = SCRIPT.match(new RegExp(`^const ${name} = (-?[\\d.]+);$`, 'm'));
  expect(m, `${name} is no longer a plain number in build-touch-icon.mjs`).not.toBeNull();
  return Number(m![1]);
}

/** One path const out of the script. Prettier may break the line after the `=`. */
function scriptPath(name: string): string {
  const m = SCRIPT.match(new RegExp(`^const ${name} =\\s*'([^']+)';$`, 'm'));
  expect(m, `${name} is no longer a path const in build-touch-icon.mjs`).not.toBeNull();
  return m![1];
}

/** One named const, so a colour is compared to the stylesheet rather than to a substring of
 *  the whole file — `toContain('#…')` passes on a hex surviving only in a comment. */
function scriptConst(name: string): string {
  const m = SCRIPT.match(new RegExp(`^const ${name} = '(#[0-9a-fA-F]{6})';$`, 'm'));
  expect(m, `${name} is no longer a hex const in build-touch-icon.mjs`).not.toBeNull();
  return m![1].toLowerCase();
}

/** A path flattened to points, in viewBox units. Absolute `M`/`L`/`A`/`H`/`V`/`Z` only;
 *  anything else stops the walk, because a command it cannot read is a drawing it cannot
 *  measure.
 *
 *  ARCS ARE SAMPLED, NOT ASSUMED: AN ARC'S ENDPOINTS DO NOT BOUND IT. `A16 16 0 1 1` from
 *  (72,56) to (56,72) paints 16 units past both of them — so the arc is converted to its
 *  centre form (SVG F.6.5) and walked, and the drawing can be anything. */
function flatten(d: string): [number, number][] {
  const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? [];
  const out: [number, number][] = [];
  let x = 0;
  let y = 0;
  let start: [number, number] = [0, 0];
  for (let i = 0; i < tokens.length;) {
    const cmd = tokens[i++];
    const n = () => Number(tokens[i++]);
    if (cmd === 'M') {
      x = n();
      y = n();
      start = [x, y];
    } else if (cmd === 'Z') {
      // SVG 2 closepath: the current point returns to the subpath's initial point.
      [x, y] = start;
    } else if (cmd === 'A') {
      const [rx, ry, rotation, large, sweep] = [n(), n(), n(), n(), n()];
      expect(rotation, 'a rotated ellipse needs the full F.6.5 rotation terms').toBe(0);
      const [x2, y2] = [n(), n()];
      out.push(...arc(x, y, rx, ry, large, sweep, x2, y2));
      x = x2;
      y = y2;
    } else if (cmd === 'L') {
      x = n();
      y = n();
    } else if (cmd === 'H') x = n();
    else if (cmd === 'V') y = n();
    else throw new Error(`the drawing grew a "${cmd}" command this walk cannot read`);
    out.push([x, y]);
  }
  return out;
}

/** An unrotated elliptical arc, endpoint form to points along it. */
function arc(
  x1: number,
  y1: number,
  rx: number,
  ry: number,
  large: number,
  sweep: number,
  x2: number,
  y2: number,
): [number, number][] {
  const [hx, hy] = [(x1 - x2) / 2, (y1 - y2) / 2];
  const over = (hx * hx) / (rx * rx) + (hy * hy) / (ry * ry);
  if (over > 1) {
    rx *= Math.sqrt(over);
    ry *= Math.sqrt(over);
  }
  const top = rx * rx * ry * ry - rx * rx * hy * hy - ry * ry * hx * hx;
  const bottom = rx * rx * hy * hy + ry * ry * hx * hx;
  const c = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, top / bottom));
  const cx = (c * rx * hy) / ry + (x1 + x2) / 2;
  const cy = (-c * ry * hx) / rx + (y1 + y2) / 2;
  const t1 = Math.atan2((y1 - cy) / ry, (x1 - cx) / rx);
  let span = Math.atan2((y2 - cy) / ry, (x2 - cx) / rx) - t1;
  if (sweep === 0 && span > 0) span -= 2 * Math.PI;
  if (sweep === 1 && span < 0) span += 2 * Math.PI;
  // 256 steps over at most a full turn: under a hundredth of a unit of chord
  // error at these radii, where the box has whole units of margin to spare.
  return Array.from({ length: 257 }, (_, i) => {
    const t = t1 + (span * i) / 256;
    return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)] as [number, number];
  });
}

/** The painted extent of filled paths: all fill and no stroke, so the outline is the paint. */
function ink(drawing: string[]) {
  const points = drawing.flatMap(flatten);
  return { xs: points.map(([x]) => x), ys: points.map(([, y]) => y) };
}

/** What an icon must show once the 120 box is `box` px wide and centred on a `size` px plate:
 *  the plate in the gap, the mark in the bond and in the coupon, and the ink's edges where the
 *  signed paths put them. */
function expectMarkOn(
  at: (x: number, y: number) => Pixel,
  {
    size,
    box,
    plate,
    mark,
    what,
  }: Record<'size' | 'box', number> & Record<'plate' | 'mark' | 'what', string>,
) {
  const inset = (size - box) / 2;
  const onPlate = (v: number) => (v * box) / 120 + inset;
  const pixel = (x: number, y: number) => at(Math.floor(onPlate(x)), Math.floor(onPlate(y)));

  // (62,62) is the gap between the bond's notch and the coupon, where the «q» had ink: a raster
  // left from the old drawing fails here.
  expect(pixel(62, 62), `${what}: the gap between the bond and the coupon is filled in`).toEqual({
    hex: plate,
    alpha: 255,
  });
  expect(pixel(42, 42), `${what}: the bond is not in the mark's colour`).toEqual({
    hex: mark,
    alpha: 255,
  });
  expect(pixel(81, 81), `${what}: the coupon is not in the mark's colour`).toEqual({
    hex: mark,
    alpha: 255,
  });

  // EVERY PIXEL OFF THE PLATE IN THE BOX, antialiased ones included, so a half-covered edge pixel
  // still counts. The scan stays in the box: the mail's plate has rounded, partly transparent
  // corners of its own.
  const [lo, hi] = [Math.floor(inset), Math.min(size, Math.ceil(inset + box))];
  const edge = { minX: size, maxX: -1, minY: size, maxY: -1 };
  for (let y = lo; y < hi; y++)
    for (let x = lo; x < hi; x++) {
      const p = at(x, y);
      if (p.alpha !== 255 || p.hex === plate) continue;
      edge.minX = Math.min(edge.minX, x);
      edge.maxX = Math.max(edge.maxX, x);
      edge.minY = Math.min(edge.minY, y);
      edge.maxY = Math.max(edge.maxY, y);
    }
  const { xs, ys } = ink(DRAWING);
  // One pixel of slack, for the antialiased edge.
  for (const [side, got, want] of [
    ['left', edge.minX, onPlate(Math.min(...xs))],
    ['right', edge.maxX + 1, onPlate(Math.max(...xs))],
    ['top', edge.minY, onPlate(Math.min(...ys))],
    ['bottom', edge.maxY + 1, onPlate(Math.max(...ys))],
  ] as [string, number, number][])
    expect(
      Math.abs(got - want),
      `${what}: the mark's ${side} edge is at ${got}, not ${want} — regenerate it`,
    ).toBeLessThanOrEqual(1);
}

describe('the clipped coupon is one drawing, a bond and a coupon, in every copy drawn from it', () => {
  it('draws the bond, then the coupon, in the sidebar copy', () => {
    expect(paths(SIDEBAR)).toEqual(DRAWING);
    expect(attr(SIDEBAR, 'fillRule'), 'a path is filled even-odd').toEqual([]);
    expect(SIDEBAR).toContain(`viewBox="${VIEW_BOX}"`);
  });

  it('holds the same two paths in the script, which writes the touch icon and the mail', () => {
    expect([scriptPath('MARK_BOND'), scriptPath('MARK_COUPON')]).toEqual(DRAWING);
    // AND THE TEMPLATES SPEND THEM: a const pinned here says nothing about the path a template
    // draws, and a fifth `d="…"` is a drawing that is not the signed one.
    expect(paths(SCRIPT)).toEqual([
      '${MARK_BOND}',
      '${MARK_COUPON}',
      '${MARK_BOND}',
      '${MARK_COUPON}',
    ]);
    // Each template draws in the whole 120 box, never one cropped to the ink.
    expect(SCRIPT.match(new RegExp(`viewBox="${VIEW_BOX}"`, 'g'))).toHaveLength(2);
  });

  // THE PAINT IS NOT CENTRED IN ITS BOX: the coupon leans out to the right and below, so the box
  // is what sits on the plate's centre and the ink rides off it (brand.md § Wave 54).
  it('paints inside the 120 box, which is never cropped to the ink', () => {
    const [vx, vy, vw, vh] = VIEW_BOX.split(' ').map(Number);
    const { xs, ys } = ink(DRAWING);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(vx);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(vy);
    expect(Math.max(...xs)).toBeLessThanOrEqual(vx + vw);
    expect(Math.max(...ys)).toBeLessThanOrEqual(vy + vh);
  });

  // THE «q» DOES NOT COME BACK: it was a counter cut out of a bowl, so even-odd and the rects
  // it was built from are the marks of it, and the exact path lists above catch the rest.
  it('leaves no «q» in the four places', () => {
    for (const [where, source] of [
      ['the sidebar', SIDEBAR],
      ['the tab', FAVICON_DRAWN],
      ['the script', SCRIPT],
    ])
      // The match and not the source is compared, so a failure names the rule and not the file.
      expect(
        source.match(/evenodd|fill-?rule/i)?.[0],
        `${where} fills a path even-odd, which only a counter needs`,
      ).toBeUndefined();
    for (const gone of ['roundRect', 'Q_BOWL', 'Q_COUNTER', 'Q_STEM', 'TOUCH_Q', 'MAIL_Q'])
      expect(SCRIPT.includes(gone), `the script still holds ${gone}`).toBe(false);
  });
});

describe('the sidebar copy is the mark on its plate, at the lockup’s two sizes', () => {
  // K1: the larger plate in the sidebar and the rail, the smaller in the signed-out header and the
  // 360 bar. The corner is the shape system's rule, the 120 box the lockup's ratio of the side.
  it('sizes each plate by the shape rule, with the 120 box at 0.63 of the side', () => {
    expect(plates()).toEqual([
      [40, 10, 25.2],
      [28, 7, 17.64],
    ]);
    for (const [side, corner, box] of plates()) {
      expect(corner, `the ${side} plate's corner`).toBe(Math.round(side * 0.26));
      expect(box, `the ${side} plate's box`).toBeCloseTo(side * BOX_RATIO, 6);
    }
  });

  it('draws the 40 in the sidebar and the rail, and the 28 in the 360 bar and the signed-out header', () => {
    expect(markSizes(SIDEBAR)).toEqual([40]);
    expect(markSizes(RAIL)).toEqual([40]);
    expect(markSizes(APP_HEADER)).toEqual([28]);
    expect(markSizes(SIGNED_OUT)).toEqual([28]);
  });

  it('takes the plate and the mark from their tokens, never a hex, and stays decorative', () => {
    // Naming both is what makes the logo follow the theme; neither part may inherit
    // `currentColor`. The wordmark beside it says the brand, so the copy is `aria-hidden`.
    const block = SIDEBAR.slice(SIDEBAR.indexOf('function Mark('));
    const body = block.slice(0, block.indexOf('\n}'));
    expect(body).toContain('bg-logo-outline');
    expect(
      body.match(/\bfill-card\b/g),
      'each of the two paths is filled from `card`',
    ).toHaveLength(2);
    expect(body, 'the svg is not sized from the table').toContain('PLATE[size].mark');
    expect(body).toContain('aria-hidden="true"');
    expect(body.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
  });
});

describe('the tab is its own drawing on the 16 grid', () => {
  it('draws the signed paths on a 16 plate at r4', () => {
    expect(FAVICON_DRAWN).toContain('viewBox="0 0 16 16"');
    expect(FAVICON_DRAWN).toMatch(/<rect class="plate" width="16" height="16" rx="4"\s*\/>/);
    expect(paths(FAVICON_DRAWN)).toEqual(TAB);
    expect(attr(FAVICON_DRAWN, 'fillRule'), 'a path is filled even-odd').toEqual([]);
    expect(attr(FAVICON_DRAWN, 'class')).toEqual(['plate', 'mark', 'mark']);
  });

  // Primer: "Align the outer edge of shapes to pixel boundaries when possible". The coupon is the
  // owner's exception, so only the bond is held to it.
  it('keeps the bond on the pixel grid, and every point inside the box', () => {
    for (const n of TAB_BOND.match(/-?\d+(?:\.\d+)?/g)!)
      expect(Number.isInteger(Number(n))).toBe(true);
    const { xs, ys } = ink(TAB);
    expect(Math.min(...xs, ...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs, ...ys)).toBeLessThanOrEqual(16);
  });

  it('paints the light pair by default and the dark pair under the dark query', () => {
    // A fixed colour goes invisible in one theme, and the tab is painted by the browser, so
    // the file carries the query itself. Read PER BRANCH, because a pair landing in the wrong
    // branch is what a flat `toContain` cannot see. The default branch has to be the light
    // one: Safari ignores the query entirely.
    //
    // THE COMMENT IS CUT OUT FIRST: this repository argues from its hexes in prose, so
    // scanning the raw prefix would fail the next author who explains a value here.
    const at = FAVICON_DRAWN.indexOf('@media (prefers-color-scheme: dark)');
    expect(at, 'the favicon no longer carries a dark branch').toBeGreaterThan(-1);
    const fills = (part: string) =>
      [...part.matchAll(/\.(plate|mark) \{ fill: (#[0-9a-fA-F]{6}) \}/g)].map((m) => [
        m[1],
        m[2].toLowerCase(),
      ]);
    const [plate, mark] = PAIR('light');
    const [darkPlate, darkMark] = PAIR('dark');
    expect(fills(FAVICON_DRAWN.slice(0, at))).toEqual([
      ['plate', plate],
      ['mark', mark],
    ]);
    expect(fills(FAVICON_DRAWN.slice(at))).toEqual([
      ['plate', darkPlate],
      ['mark', darkMark],
    ]);
  });

  // THIS TEST EXISTS BECAUSE THE FAVICON WAS SHIPPED BLANK ONCE and nothing else noticed. A
  // double hyphen cannot appear inside an XML comment, so a comment naming a custom property
  // in full makes the file not well-formed and the browser draws NOTHING — while every
  // assertion above passes, since they read it as text and prettier has no `.svg` parser.
  // The trap is specific to this repository: every colour it owns is a custom property.
  it('keeps the favicon well-formed, so it does not render blank', () => {
    const comments = [...FAVICON.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1]);
    expect(
      comments.length,
      'no comment to check — a vacuous pass is worse than none',
    ).toBeGreaterThan(0);
    for (const body of comments) expect(body).not.toContain('--');
    expect(
      FAVICON.match(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g),
      'the favicon holds a bare `&`, which is an entity start — the other classic way to ' +
        'kill an SVG',
    ).toBeNull();
  });
});

describe('the touch icon is the dark pair, full-bleed, with the 120 box filling the square', () => {
  // One image for every iOS appearance, since iOS has no query to answer: the DARK pair, from
  // the stylesheet, because this is the copy furthest from the app and a re-valuing leaves a
  // raster behind silently. brand.md § Wave 54.
  it('paints the dark pair, read from the stylesheet', () => {
    expect([scriptConst('TOUCH_PLATE'), scriptConst('TOUCH_MARK')]).toEqual(PAIR('dark'));
  });

  it('sizes the plate at 180, with the 120 box filling it', () => {
    expect(scriptNum('TOUCH_PX'), 'Apple’s apple-touch-icon size').toBe(180);
    expect(TOUCH_SCRIPT, 'the svg is not the whole square').toMatch(
      /svg\{[^}]*width:\$\{TOUCH_PX\}px;height:\$\{TOUCH_PX\}px/,
    );
  });

  it('spends each const in the template, on an unmasked opaque square', () => {
    for (const hole of [
      'width:${TOUCH_PX}px;height:${TOUCH_PX}px',
      'background:${TOUCH_PLATE}',
      '<path d="${MARK_BOND}" fill="${TOUCH_MARK}"/>',
      '<path d="${MARK_COUPON}" fill="${TOUCH_MARK}"/>',
    ])
      expect(TOUCH_SCRIPT, `the template no longer spends ${hole}`).toContain(hole);
    // iOS applies the mask; a corner drawn here would be masked twice.
    expect(TOUCH_SCRIPT).not.toContain('border-radius');
  });

  // THE RASTER ITSELF, not just the script that writes it: nothing re-runs the script — no
  // gate, no CI step — so a corrected script goes green over an icon still painting the old
  // drawing. The size, the opaque plate to the corners, and where the mark lands.
  it('ships a touch icon the current script would write', () => {
    const size = scriptNum('TOUCH_PX');
    expect(ICON.readUInt32BE(16), 'the icon is not the width the script writes').toBe(size);
    expect(ICON.readUInt32BE(20), 'the icon is not the height the script writes').toBe(size);
    const at = reader(ICON, false);
    const plate = scriptConst('TOUCH_PLATE');
    for (const [x, y] of [
      [0, 0],
      [size - 1, 0],
      [0, size - 1],
      [size - 1, size - 1],
    ])
      expect(at(x, y), `the plate is not full-bleed at ${x},${y}`).toEqual({
        hex: plate,
        alpha: 255,
      });
    expectMarkOn(at, {
      size,
      box: size,
      plate,
      mark: scriptConst('TOUCH_MARK'),
      what: 'the touch icon',
    });
  });
});

// THE MAIL'S MARK is the sidebar's plate at 2×, one PNG per theme with transparent corners, drawn
// from the same paths; the two PNGs are read back as the touch icon is.
describe("the mail's mark is the bond and the coupon on their plate, in both themes", () => {
  const THEMES = [
    ['light', 'MAIL_PLATE_LIGHT', 'MAIL_MARK_LIGHT'],
    ['dark', 'MAIL_PLATE_DARK', 'MAIL_MARK_DARK'],
  ] as const;

  it('draws the bond and the coupon, in the theme’s mark colour', () => {
    for (const hole of [
      '<path d="${MARK_BOND}" fill="${mark}"/>',
      '<path d="${MARK_COUPON}" fill="${mark}"/>',
    ])
      expect(MAIL_SCRIPT, `the template no longer spends ${hole}`).toContain(hole);
  });

  it('paints the plate in `logo-outline` and the mark in `card`, per theme', () => {
    for (const [theme, plate, mark] of THEMES) {
      expect(scriptConst(plate), `${theme} plate`).toBe(resolve(BLOCKS, theme, 'logo-outline'));
      expect(scriptConst(mark), `${theme} mark`).toBe(declaredHex(BLOCKS, theme, 'card'));
      expect(SCRIPT).toContain(`['${theme}', ${plate}, ${mark}]`);
    }
    for (const hole of ['background:${plate}', 'border-radius:${MAIL_RADIUS}px'])
      expect(MAIL_SCRIPT, `the template no longer spends ${hole}`).toContain(hole);
  });

  it('sizes the 40 plate at 2×, with the shape system’s corner and the 120 box at 0.63', () => {
    const px = scriptNum('MAIL_PX');
    expect(px).toBe(80);
    expect(scriptNum('MAIL_RADIUS')).toBe(2 * Math.round(40 * 0.26));
    expect(scriptNum('MAIL_MARK_PX')).toBeCloseTo(px * BOX_RATIO, 6);
    expect(MAIL_SCRIPT, 'the svg is not the 120 box').toContain(
      'width:${MAIL_MARK_PX}px;height:${MAIL_MARK_PX}px',
    );
  });

  it.each(THEMES)('ships a %s PNG the current script would write', (theme, plateName, markName) => {
    const png = readFileSync(join(here, '..', '..', 'public', 'email', `mark-${theme}.png`));
    const size = scriptNum('MAIL_PX');
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
    const at = reader(png, true);
    const plate = scriptConst(plateName);
    for (const [x, y] of [
      [0, 0],
      [size - 1, 0],
      [0, size - 1],
      [size - 1, size - 1],
    ])
      expect(at(x, y).alpha, `the corner at ${x},${y} is painted — it must take the card`).toBe(0);
    expect(at(size / 2, 4)).toEqual({ hex: plate, alpha: 255 });
    expectMarkOn(at, {
      size,
      box: scriptNum('MAIL_MARK_PX'),
      plate,
      mark: scriptConst(markName),
      what: `the ${theme} mail mark`,
    });
  });
});
