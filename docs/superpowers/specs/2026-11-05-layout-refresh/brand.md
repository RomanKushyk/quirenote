# The logo (wave 24)

The mark is redrawn in the refresh's style, its form as well as its material. The old mark, the 5h from `parchment-5h`, is three copper strokes (loop, shaft, head) with no fill, and at 16 px its three tones blur into one (issue #103). The new logo is a solid «q» knocked into a plate, with a separate drawing for the browser tab and one for the home-screen icon. It is still drawn in four places, all changing together.

*Overturned by wave 54: the mark is a bond and its clipped coupon, not a «q» ([The clipped coupon](#wave-54-the-clipped-coupon)). The plate, its tokens, its sizes and the wordmark stand.*

It overturns wave 1's `panel` logo tile at r12 ([shell.md](shell.md#signed)) and the bare mark in the 360 bar ([mobile-bar-and-sheet.md](mobile-bar-and-sheet.md#signed)) and in the signed-out header ([signed-out.md](signed-out.md#signed)), and wave 20's `logo-pill-a` ([palette.md](palette.md#signed)).

## Renders

Every pick in its place: the sidebar, the rail, the 360 bar, the signed-out header, the tab at 16 and 32 px, and the home-screen icon. Light is on top, dark below, all at 2×.

![The signed logo on every site](renders/w24f.jpeg)

## Signed

- **The form (F2), a solid «q», in a 120 box.**
  - A bowl: a rounded rect at x32 y21, 56 × 56, r15.
  - A counter cut out of it: x48 y37, 22 × 24, r6.
  - A stem joined to the bowl: x70 y49, 18 × 50, r5.
  - It is all fill, one colour, with nothing baked in (no sheen, bevel, blur or shadow).
  - *Overturned by wave 54: the form is the bond and the coupon; all fill, one colour and nothing baked in stand ([The clipped coupon](#wave-54-the-clipped-coupon)).*
- **The material (M4), a solid plate.** The «q» sits knocked into a solid plate, at 22/40 of the plate's side everywhere. The counter shows the plate. The plate's corner is round(side × 0.26), by the shape system.
  - *Overturned by wave 54: the mark's 120 box is 0.63 of the plate's side, and the plate shows between the bond and the coupon; the solid plate and its corner stand ([The clipped coupon](#wave-54-the-clipped-coupon)).*
- **The tokens: two per theme.** The three part tokens become two.

  | Token | Light | Dark |
  | --- | --- | --- |
  | the plate, today's `logo-outline` | `#8a5a3a` | `#d8b494` |
  | the «q», `card` | `#f8f5ef` | `#19181a` |

  `logo-pill-a` and `logo-pill-b` retire. On the glass sidebar the plate and the «q» keep these values; the glass does not change them.
  - *Overturned by wave 54: `card` fills the bond and the coupon; both tokens and their values stand ([The clipped coupon](#wave-54-the-clipped-coupon)).*
- **The lockup (K1), one tile in two sizes.**

  | Site | Plate | Corner | «q» | Wordmark «quirenote» |
  | --- | --- | --- | --- | --- |
  | the sidebar and the collapsed rail | 40 | r10 | 22 | 17 / 600 (sidebar) |
  | the 56 px bars: the 360 bar and the signed-out header | 28 | r7 | 15 | 15 / 600 |

  - *Overturned by wave 54: the «q» column. The mark's box is 25.2 at 40 and 17.64 at 28 ([The clipped coupon](#wave-54-the-clipped-coupon)).*

  In the rail the plate stands over the 14 × 12 burger, so the rail head grows by 18 px. Wave 21's O3 fit point (670) moves to about 688, to be measured at implementation ([rail-and-account-foot.md](rail-and-account-foot.md#signed)).
  - *Overturned by wave 29: the rail is a floating card that fits from 725 ([rail-and-account-foot.md](rail-and-account-foot.md#wave-29-the-floating-rail)); by wave 46: the burger is gone, 12 px stand under the plate, and the card fits from 693 ([rail-and-account-foot.md](rail-and-account-foot.md#wave-46-the-sidebars-open-and-close-buttons)).*
- **The tab (T3), a separate drawing on the 16 grid.**
  - A 16 × 16 plate at r4.
  - The bowl `M6 3 H10 A2 2 0 0 1 12 5 V8 A2 2 0 0 1 10 10 H6 A2 2 0 0 1 4 8 V5 A2 2 0 0 1 6 3 Z` with the counter `M7 5 H9 A1 1 0 0 1 10 6 V7 A1 1 0 0 1 9 8 H7 A1 1 0 0 1 6 7 V6 A1 1 0 0 1 7 5 Z` (even-odd).
  - The stem `M10 6 H12 V12 A1 1 0 0 1 11 13 A1 1 0 0 1 10 12 Z`.
  - The light pair is the default, since Safari ignores the query; `prefers-color-scheme: dark` flips it to the dark pair. 32 px is the same drawing doubled.
  - *Overturned by wave 54: the bowl, counter and stem give way to the tab's own bond and coupon; the plate, the default pair and the flip stand ([The clipped coupon](#wave-54-the-clipped-coupon)).*
- **The home-screen icon (I1), the copper plate.** A 180 px opaque square, full-bleed `#8a5a3a`, with the «q» in `#f8f5ef` at 22/40 (a 99 px box) centred on its paint. It is unmasked, since iOS applies the mask. One PNG serves every iOS appearance.
  - *Overturned by wave 54: the icon takes the dark pair, `#d8b494` with the mark in `#19181a`, and the box fills the square; one opaque, unmasked PNG stands ([The clipped coupon](#wave-54-the-clipped-coupon)).*
- **Brand invariant.** The logo is still drawn in four places, all changing together: `Sidebar.tsx`'s `Mark`, `favicon.svg` (now its own 16-grid drawing), `build-touch-icon.mjs` and the PNG it writes. `mark.test.ts` and `palette-mirror.test.ts` are rewritten to pin the new values. The box is still never cropped to the ink.
- **Records superseded.**
  - The *Brand* decision's "the 5h mark, all stroke and no fill" and its three per-theme parts.
  - `parchment-5h`'s logo row and its `logo-mono` rule.
  - Wave 1's `panel` logo tile at r12 (now solid, at r10).
  - Issue #103's open question, answered as a two-colour plate redrawn for 16 px rather than a one-colour cut.

## Rejected

- **F1, the 5h refined** (one stroke weight, the head as the bay's leg): still all stroke, and at 16 px the loop and bay smear into one shape.
- **F3, the quire** (three overlapping sheets): close to the common "copy" and "documents" glyphs.
- **F4, the «q» alone in stroke:** beside F2 it is the same letter in outline.
- **M1, one colour on wave 1's `panel` tile:** in dark the tile all but vanishes on the glass sidebar.
- **M2, two tones on wave 1's tile:** at 22 px the seam reads as a smudge.
- **M3, one colour on a glass tile** (wave 17's knob recipe): the logo becomes a control look-alike, a raised knob that does nothing when pressed.
- **T1, the M4 plate scaled to 16 px:** the «q» becomes a smear.
- **T2, the bare «q» in one colour** (#103's `logo-mono` answer): the tab no longer matches the plate-and-mark, and the counter fills in at 16 px.
- **I2, the sand plate:** the brightest icon on a dark home screen. **I3, today's dark plate with a sand «q»:** the inverse of M4, so it breaks the plate-and-mark match, and on a dark wallpaper the plate's edge is lost.
  - *Overturned by wave 54: I2's ground is chosen, its brightness on a dark home screen known ([The clipped coupon](#wave-54-the-clipped-coupon)).*
- **K2, one 32 tile everywhere:** in the sidebar the tile no longer matches the two-line block beside it. **K3, the tile only where there is room:** two forms of the logo in the app.

## Settled by research

- **Filled shapes, few of them.** Apple: "Consider basing your icon design around filled, overlapping shapes"; "express it in a simple, unique way with a minimal number of shapes". Liquid Glass is not applied "to smaller, more complex elements in an icon like text and thin lines". Material 1: "Don't use delicate, thin stroke weights".
- **Nothing baked in.** Apple: "there's no need to include specular highlights, drop shadows between layers, beveled edges, blurs, glows, and other effects". Fluent: "Color gradients, overlays of varying opacity, and tints of color should be kept to a minimum". Where glass appears, it belongs to the plate, not the glyph.
- **Corners match the grid.** Fluent: "The corners of these shapes should match the rounded corners in the icon grid".
- **A separate small drawing.** Primer: "Always design two versions of each icon: a 16px version and a 24px version"; "Align the outer edge of shapes to pixel boundaries when possible". Evil Martians: "a special version of the logo that's tailored to fit small pixel grids".
- **The plate is the opaque backing** Apple's Materials page describes, and it matches the app-icon pattern of a mark on a plate. Its cost is Apple's "branding always defers to content": a solid block of brand colour at the top of the sidebar.

## Settled by rule

- The plate's corner follows the shape system, round(size × 0.26): r10 at 40, r8 at 32, r7 at 28. Wave 1's r12 tile was `panel` on `panel` and barely visible; now that the tile is solid, its corner shows, so it takes the rule.
- The «q» is 22/40 of its plate on every site.
  - *Overturned by wave 54: the mark's box is 0.63 of its plate, and the whole of the home-screen icon ([The clipped coupon](#wave-54-the-clipped-coupon)).*
- The wordmark is held: «quirenote» at 17 / 600 in the sidebar and 15 / 600 in the bars.

## Wave 54: the clipped coupon

Issue #979. The mark becomes a bond certificate less its corner, and the coupon cut off it and tilted 14° away, as bearer bonds' coupons were clipped and cashed. The owner asked for a fresh start with the copper accent kept and signed the result. It overturns wave 24's «q», its size on the plate and the home-screen icon's colours; the lines above point here.

### Renders

The built mark in its places: the sidebar, the rail, the 360 bar over the signed-out header, the tab at 16 and 32 px enlarged and in a tab strip, the home-screen icon, and mail's mark. Light is on top, dark below, all at 2×. The rounded corner on the home-screen icon is the phone's mask, not the file's.

![The clipped coupon on every site](renders/w54f.jpeg)

### Signed

- **The form (A1), a bond and its coupon, in a 120 box.** All fill, one colour, nothing baked in. The box is never cropped to the ink, and it is the box that is centred on the plate: the coupon leans out to the right and below.
  - The bond: `M38 26 H82 A12 12 0 0 1 94 38 V54 A4 4 0 0 1 90 58 H62 A4 4 0 0 0 58 62 V90 A4 4 0 0 1 54 94 H38 A12 12 0 0 1 26 82 V38 A12 12 0 0 1 38 26 Z`.
  - The coupon, a 30 × 30 square at r8 from (66,66), turned −14° about (81,81): `M70.58 68.14 L84.16 64.75 A8 8 0 0 1 93.86 70.58 L97.25 84.16 A8 8 0 0 1 91.42 93.86 L77.84 97.25 A8 8 0 0 1 68.14 91.42 L64.75 77.84 A8 8 0 0 1 70.58 68.14 Z`.
- **The size.** The 120 box is 0.63 of the plate, which makes the bond as tall as the «q» was. The plates are wave 24's.

  | Site | Plate | Corner | The 120 box |
  | --- | --- | --- | --- |
  | the sidebar and the collapsed rail | 40 | r10 | 25.2 |
  | the 56 px bars: the 360 bar and the signed-out header | 28 | r7 | 17.64 |
  | mail's mark, a file at 2× | 80 | r20 | 50.4 |
  | the home-screen icon | 180, full-bleed | none | 180 |

  - *Overturned by wave 55: the box is the whole plate in the app and in mail too, 40, 28 and 80 ([The mark fills its plate](#wave-55-the-mark-fills-its-plate)).*

- **The colours.** In the app and in mail the plate is `logo-outline` and the mark `card`, per theme, at wave 24's values.
- **The tab (T2, P3), its own drawing on the 16 grid.** A 16 × 16 plate at r4. The bond keeps to the pixel grid. The coupon, 4 × 4 at r1 from (9,9), keeps the 14° about (11,11): the owner's call, so its edges fall between pixels and its gap to the bond is under a pixel. 32 px is the same drawing doubled.
  - The bond: `M5 3 H11 A2 2 0 0 1 13 5 V7 A1 1 0 0 1 12 8 H9 A1 1 0 0 0 8 9 V12 A1 1 0 0 1 7 13 H5 A2 2 0 0 1 3 11 V5 A2 2 0 0 1 5 3 Z`.
  - The coupon: `M9.55 9.3 L11.49 8.82 A1 1 0 0 1 12.7 9.55 L13.18 11.49 A1 1 0 0 1 12.45 12.7 L10.51 13.18 A1 1 0 0 1 9.3 12.45 L8.82 10.51 A1 1 0 0 1 9.55 9.3 Z`.
  - The light pair is the default and `prefers-color-scheme: dark` flips it, as in wave 24.
- **The home-screen icon takes the dark pair.** One opaque, unmasked 180 px PNG, `#d8b494` with the mark in `#19181a`, for every appearance. Wave 24 turned a sand icon down as the brightest on a dark home screen; the owner chose it knowing that.
- **Unchanged.** The wordmark, the copper accent, the lockup, the rail, and the four places the logo is drawn.

### Rejected

- **B, coupons over time, a staircase:** it reads as a bar chart, which finance icons are full of.
- **C, the yield curve:** its cut breaks up below 32 px, and it recalls fintech swooshes.
- **D, a coupon «q»:** one of eight Q marks among the surveyed apps, and a weak mark in law.
- **A2, a perforated coupon:** the bites read as a jigsaw piece. **A3, a strip of coupons:** it reads as a tile layout. **A4, the corner cut on a diagonal:** too near PlanetScale's logo.
- **A slate plate:** it shares a colour with the app's coupon data and sits near the many blue icons. **Deep copper:** its edge is lost in dark. **Ink:** the commonest icon background; it vanishes on a dark wallpaper and is another product's plate.
- **T1, a square coupon on the tab, and T3, a smaller one:** the owner kept the tilt.
- **P1 and P2, one colour pair on every tab strip:** Chrome and Firefox can match the strip, and the default pair serves Safari.

### Settled by research

- **A coupon is the bond's own sign.** A holder would detach a coupon and present it for payment, "clipping the coupon" ([Wikipedia](https://en.wikipedia.org/wiki/Coupon_(finance))). None of the 55 finance icons surveyed shows a coupon or a copper background.
- **It is unlike other marks.** Compared by shape with 12,757 brand logos and icon-set glyphs, turned and mirrored all eight ways, no brand scored above 0.50, where 1.0 is identical.
- **A lone letter is weak.** EU trade-mark law gives a barely stylised single letter little protection ([Bird & Bird](https://brandwrites.twobirds.com/post/102itot/single-letter-big-nuisance-comparing-single-letter-trade-marks)).
- **One icon for every look.** Nothing found from Apple or WebKit gives a web app's icon its own dark version.
- **Safari keeps the tab's default pair:** it ignores the colour-scheme query inside an SVG icon ([WebKit bug 309949](https://bugs.webkit.org/show_bug.cgi?id=309949)).

## Wave 55: the mark fills its plate

The owner found wave 54's mark small on its plate and asked for the proportion design standards recommend. Its ink was 38 % of the plate, where the home-screen icon's was 60 %. It overturns wave 54's size and nothing else.

### Renders

The built mark in the same places and order as wave 54's render, light over dark at 2×.

![The mark at its size on every site](renders/w55f.jpeg)

### Signed

- **The size.** The mark's 120 box is the whole plate: 40 in the sidebar and the rail, 28 in the 56 px bars, 80 in mail's file. The ink spans 60 % of the plate, as it already did on the home-screen icon.
- **Unchanged.** The two paths, the plates and their corners, the colours, the tab's drawing and the home-screen icon.

### Rejected

- **Half the plate:** it still reads small on the 28 plate.
- **Two thirds of the plate:** the coupon leaves the safe circle and crowds the plate's corner.

### Settled by research

- **The safe zone.** The W3C manifest keeps an icon's important parts in a centred circle "with a radius of 2/5 (40%) of the icon size" ([W3C](https://w3c.github.io/manifest/#icon-masks)). At the full box the mark's circle is 79 % of the plate, so this is about the largest size that stays inside 80 %.
- **Other systems sit around it.** Material's icon button draws a 24 icon in a 40 container ([Material Web](https://github.com/material-components/material-web/blob/main/tokens/versions/v0_192/_md-comp-filled-icon-button.scss)). Android asks for a launcher logo of 48 to 66 on a 108 layer that shows 72 ([Android](https://developer.android.com/develop/ui/views/launch/icon_design_adaptive)), larger than this one.
- **The box stays centred.** The mark's centre of mass falls within one unit of the 120 box's centre, so it needs no optical shift.
