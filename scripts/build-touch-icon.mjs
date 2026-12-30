// Regenerates public/apple-touch-icon.png and the mail's public/email/mark-{light,dark}.png.
//
//   node scripts/build-touch-icon.mjs
//
// A raster cannot be compared to an SVG in the suite, so src/app/mark.test.ts pins every
// const below and reads each PNG back against them. Run this after touching any of them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The mark in its 120 box, the bond and the coupon clipped off it. The box is what is centred: the
// coupon leans out of the bond, so the ink rides off the box's centre.
const MARK_BOND =
  'M38 26 H82 A12 12 0 0 1 94 38 V54 A4 4 0 0 1 90 58 H62 A4 4 0 0 0 58 62 V90 A4 4 0 0 1 54 94 H38 A12 12 0 0 1 26 82 V38 A12 12 0 0 1 38 26 Z';
const MARK_COUPON =
  'M70.58 68.14 L84.16 64.75 A8 8 0 0 1 93.86 70.58 L97.25 84.16 A8 8 0 0 1 91.42 93.86 L77.84 97.25 A8 8 0 0 1 68.14 91.42 L64.75 77.84 A8 8 0 0 1 70.58 68.14 Z';

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const dir = mkdtempSync(join(tmpdir(), 'quirenote-icon-'));

// The home-screen icon: an opaque full-bleed plate in the dark pair, unmasked because iOS applies
// the mask; one PNG serves every appearance. The 120 box fills it.
const TOUCH_PX = 180;
const TOUCH_PLATE = '#d8b494';
const TOUCH_MARK = '#19181a';

const touch = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:${TOUCH_PX}px;height:${TOUCH_PX}px;overflow:hidden}
body{background:${TOUCH_PLATE}}
svg{display:block;width:${TOUCH_PX}px;height:${TOUCH_PX}px}</style>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
<path d="${MARK_BOND}" fill="${TOUCH_MARK}"/>
<path d="${MARK_COUPON}" fill="${TOUCH_MARK}"/>
</svg>`;
const page = join(dir, 'icon.html');
writeFileSync(page, touch);
execFileSync(CHROME, [
  '--headless',
  '--disable-gpu',
  '--hide-scrollbars',
  `--window-size=${TOUCH_PX},${TOUCH_PX}`,
  `--screenshot=${join(process.cwd(), 'public/apple-touch-icon.png')}`,
  page,
]);
console.log('wrote public/apple-touch-icon.png');

// The plate takes `logo-outline` and the mark takes `card`, per theme, pinned by mark.test.ts.
const MAIL_PLATE_LIGHT = '#8a5a3a';
const MAIL_PLATE_DARK = '#d8b494';
const MAIL_MARK_LIGHT = '#f8f5ef';
const MAIL_MARK_DARK = '#19181a';
// The sidebar's plate at 2×, with the shape rule's corner and the 120 box at the lockup's ratio.
const MAIL_PX = 80;
const MAIL_RADIUS = 20;
const MAIL_MARK_PX = 50.4;

for (const [theme, plate, mark] of [
  ['light', MAIL_PLATE_LIGHT, MAIL_MARK_LIGHT],
  ['dark', MAIL_PLATE_DARK, MAIL_MARK_DARK],
]) {
  const mail = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:${MAIL_PX}px;height:${MAIL_PX}px;overflow:hidden;background:transparent}
div{width:${MAIL_PX}px;height:${MAIL_PX}px;border-radius:${MAIL_RADIUS}px;background:${plate};display:grid;place-items:center}
svg{display:block;width:${MAIL_MARK_PX}px;height:${MAIL_MARK_PX}px}</style>
<div><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
<path d="${MARK_BOND}" fill="${mark}"/>
<path d="${MARK_COUPON}" fill="${mark}"/>
</svg></div>`;
  const out = `public/email/mark-${theme}.png`;
  const mailPage = join(dir, `mail-${theme}.html`);
  writeFileSync(mailPage, mail);
  mkdirSync(join(process.cwd(), 'public/email'), { recursive: true });
  execFileSync(CHROME, [
    '--headless',
    '--disable-gpu',
    '--hide-scrollbars',
    // The plate's corners are left transparent, so they take whatever the card is painted.
    '--default-background-color=00000000',
    `--window-size=${MAIL_PX},${MAIL_PX}`,
    `--screenshot=${join(process.cwd(), out)}`,
    mailPage,
  ]);
  console.log(`wrote ${out}`);
}
