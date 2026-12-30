# The current item is one glass knob that slides (wave 48)

Brief #898; #899 builds it in the dock, and #900 in the sidebar, the rail and the «Ще» sheet. As built, the current item is a flat `accent-tint` box with a 2 px edge that bends around its corner, and nothing moves from one item to the next. The owner asked for an item that reads as glass and slides to the one chosen, as Apple's does.

Each navigation draws one knob, the segmented control's own, which stands under the current item and travels to the next. The 2 px edge goes, and nothing takes its place.

It overturns these lines, each of which points here:

- the active row, the rail's active box, the dock's active tab, the active contrast, the three records of the 2 px indicator and the check that keeps the active-route sentence in [shell.md](shell.md#signed);
- /profile's address row, the currency box's place over Settings, and the rail's fit point and gap in [rail-and-account-foot.md](rail-and-account-foot.md#signed);
- the sheet's rows and the super-admin's tab width in [mobile-bar-and-sheet.md](mobile-bar-and-sheet.md#signed);
- "the active item changes at once" in [motion.md](motion.md#signed);
- the role dock's colour in [super-admin.md](super-admin.md#signed).

## Renders

Every frame is the shipped shell with its current item redrawn.

1440, the sidebar expanded and collapsed, dark and light:

![/attributes at 1440, the sidebar expanded and collapsed, dark and light](renders/w48f1.jpeg)

360, the dock on /attributes and the sheet on /balances, dark and light:

![The dock and the «Ще» sheet at 360, dark and light](renders/w48f2.jpeg)

The other places: «Ще» in the dock, Settings, and /profile in the sidebar, the rail and the sheet:

![«Ще», Settings and the address row as the current item, dark and light](renders/w48f3.jpeg)

The super-admin:

![The super-admin's sidebar, rail and dock on /admin/users, dark and light](renders/w48f4.jpeg)

The slide, frame by frame, with reduced motion in the third row:

![One tap in the dock and two in the sidebar, at seven moments, and the dock under reduced motion](renders/w48f5.jpeg)

Hover and press:

![A neighbour hovered, a neighbour held down and the current item held down, in the dock and the sidebar](renders/w48f6.jpeg)

Forced colours:

![The dock, the sidebar and the rail in forced colours](renders/w48f7.jpeg)

The rounds, each on the dock at 360 and the sidebar and rail at 1440:

1. The knob's material, A to D: [dark](renders/w48s1-dark.jpeg), [light](renders/w48s1-light.jpeg).
2. What stands beside the knob, E to H: [dark](renders/w48s2-dark.jpeg), [light](renders/w48s2-light.jpeg).
3. The slide, I to L: [stills, dark](renders/w48s3-dark.jpeg). The review page plays them.
4. The current item under a press, M to O: [dark](renders/w48s4-dark.jpeg), [light](renders/w48s4-light.jpeg).
5. Where the knob meets its neighbours, P and Q: [dark and light](renders/w48s5.jpeg).

## Signed

- **The knob (step 1, A).** `glass-knob-tint` as the segmented control draws it: `glass-knob-tint` under the `glass-knob-sheen`, the `glass-bevel-top` line and `shadow-glass-knob`. No new token, and no edge, ring or bar.
- **Its box** is the item's own: the dock's tab, 48 tall at r12; a row, 44 at r12; a rail box, 44 × 44 at r12; the address row, 36 at r9. No item changes its size or radius, except the super-admin's tabs (*The space around it*).
- **What marks the current item (step 2, E).** The knob, the label in `ink` 700 and the glyph in `accent`. Idle items hold: `sb-item` and `sb-icon`.
  - The non-colour cue is the label's weight: 400 to 700 in the sidebar and the sheet, 600 to 700 in the dock. The rail has no label, so there it is the knob's shape alone.
  - Contrast, read on the renders, dark / light:

    | | The dock | The sidebar | The rail | The sheet |
    | --- | --- | --- | --- | --- |
    | The knob against the glass beside an idle item | 1.49 / 1.15 | 1.51 / 1.17 | 1.40 / 1.15 | 1.54 / 1.10 |
    | The current label against an idle one | 2.15 / 2.47 | 2.15 / 2.51 | — | 2.15 / 2.51 |
    | The current glyph against an idle one | 1.83 / 1.09 | 1.83 / 1.09 | 1.83 / 1.09 | 1.83 / 1.09 |
    | The current label on the knob | 9.51 / 13.28 | 9.65 / 13.19 | — | 9.55 / 13.16 |
    | The current glyph on the knob | 5.91 / 4.46 | 6.00 / 4.43 | 5.98 / 4.42 | 5.94 / 4.42 |

  - **An accepted shortfall.** No cue reaches the 3 : 1 that WCAG 1.4.11 asks of a state. The weight carries it where there is a label. On the collapsed rail the state rests on a faint shape and the glyph's hue, which also falls short of 1.4.1. The owner accepted both in picking E, and again at sign-off. `aria-current` and the page's title still name the screen.
- **Where it stands.**
  - The knob also takes the address row on /profile, in the sidebar and the sheet, as it does Profile's box on the rail. «Вийти» and «Увійти» never take it.
  - In the dock, a route the sheet holds puts the knob on «Ще».
  - A current row in a folded group stays visible, as signed in wave 5, and the knob stays on it.
  - A route with no item, such as not found, shows no knob. Neither does a route whose item is not drawn: while the role is unknown, none stands over the dock's placeholders. Settings and «Ще» are drawn for every role, so they take the knob then too, as they take the active state today.
- **The slide (step 3, I).** 300 ms on `ease-soft`, the segmented control's. Labels and glyphs change colour in 150 ms, not in the 220 ms default they take today.
  - It slides for a press, a key, a link on the page, Back and Forward alike. Across the rail's rule, or into Settings, it passes under what stands between.
  - Between Settings and the address row it changes size on the way, 44 at r12 to 36 at r9.
  - A new choice during a slide turns the knob from where it stands.
  - While a group folds, the knob rides with its row.
  - To a route with no item it fades out in place, and from one it fades in.
  - It is placed, with no slide, on the first paint, on a reload, when the sheet opens, when the window crosses 768 and when the sidebar collapses or expands.
  - Reduced motion: placed every time, with no slide and no fade.
- **Hover and press (step 4, N).**
  - Hovering an idle item gives it today's veil. Hovering the current item changes nothing.
  - A press takes the whole item to 97 %, the knob with it where the item is current. The rail's boxes have no press today and gain none.
  - The focus ring is the app's two-tone ring, drawn over the knob.
- **The space around it (step 5, Q).**
  - The super-admin's dock: 6 of padding at each side of every tab, so a tab is 79 wide and the dock 253. «Користувачі» filled its 67 tab from edge to edge.
  - The super-admin's rail: 12 under the role strip, as over it.
  - The rail, for a user: 4 between the currency box and Settings. **The fit point is 697**: the rail's 681 plus 8 above and 8 below.
    - *Overturned by wave 50: a user's rail holds one item more, the support link, and fits from 741 ([donate.md](donate.md#signed)).*
    - *Overturned by wave 56: it fits from 745 ([rail-and-account-foot.md](rail-and-account-foot.md#wave-56-the-plate-stands-12-from-the-cards-top)).*
- **Forced colours.** The platform's selected pair, as on the segmented control: the knob in `Highlight`, the label and the glyph in `HighlightText`.
- **Reduced transparency.** The knob is opaque.

## Rejected

- **B, the buttons' neutral glass, with copper only in the glyph.** In dark it all but disappears against the nav's glass, 1.02 : 1.
- **C, A with `accent-tint` over it.** The most visible, but it reads as a solid fill and differs from the theme and currency sets in the same panel.
- **D, A in a recessed well.** It frames every group, and the knob has to leave the well to reach another group or Settings.
- **F, a straight 20 × 2 bar inside the knob, G, a 1 px copper ring, and H, today's 2 px edge.** Each reaches 4.4 : 1 or more against the knob in both themes. The owner picked the glass with nothing on it. G also looks like a focus ring, and H keeps the bend that the issue's screenshot shows.
- **J, SwiftUI's default spring.** It arrives at about 580 ms, after the new screen (540 ms).
- **K, a livelier spring.** Its 1.5 % overshoot reaches about 10 px on the long way to Settings.
- **L, a knob that stretches as it travels.** In the sidebar it covers several rows for a moment.
- **M, a knob that stays still under a press, as in the segmented control.** A press on the current item is barely seen.
- **O, a knob that lifts to 104 % under a press.** It needs a new shadow, and nothing else in the app grows when pressed.
- **P, the spacing as built.** The label touches both edges of its knob, and on the rail the knob touches the role strip and the currency box.

## Settled by research

Each quote was found in a saved copy of its page.

- **One selection across the app's controls.**
  - Apple: "components like tab bars, segmented controls, and sidebars all signal selection, navigation, and state in consistent ways" ([WWDC25 356](https://developer.apple.com/videos/play/wwdc2025/356/)).
  - Apple publishes no shape, duration or curve for the iOS 26 tab bar's selection, so steps 1 and 3 were picked by eye.
- **The address row.** WCAG 3.2.4 asks that components with the same functionality are identified consistently ([Understanding](https://www.w3.org/WAI/WCAG22/Understanding/consistent-identification.html)). WinUI moves one indicator through the menu and the footer items alike ([NavigationView.cpp](https://raw.githubusercontent.com/microsoft/microsoft-ui-xaml/winui2/main/dev/NavigationView/NavigationView.cpp)).
- **A folded group.** Microsoft marks the folded parent: "their first visible ancestor will show as selected" ([NavigationView](https://learn.microsoft.com/en-us/windows/apps/design/controls/navigationview)). Wave 5 keeps the current row visible, so the knob has a row to stand on.
- **The first paint.** Base UI hides its tab indicator "before the layout is settled" ([TabsIndicator.tsx](https://raw.githubusercontent.com/mui/base-ui/master/packages/react/src/tabs/indicator/TabsIndicator.tsx)).
- **A state's contrast.** WCAG 1.4.11 ([Understanding](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)) and 1.4.1 ([Understanding](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)).
- **Reduced motion.** WCAG 2.3.3 ([Understanding](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)).
- **The gaps.** Wave 46 gave the first link 12 under the plate so that its active tint would not touch it ([Wave 46](rail-and-account-foot.md#wave-46-the-sidebars-open-and-close-buttons)).

## Implementation checks

- **One element per navigation,** moved by `transform`, as `SegmentedControl`'s knob is. It carries `data-owns-motion`, so a theme change does not slide it.
  - *Overturned by #900 for the sidebar, the rail and the sheet: the row draws its own knob at rest, and one traveller plays the slide ([Implementation amendment](#implementation-amendment-the-knob-at-rest-is-its-rows-own-900)).*
- **The sidebar's and the rail's knob crosses a scroll box.** Their rows scroll inside `Scroller`, and Settings and the address row, or Profile's box, stand outside it. The knob must scroll and clip with the rows, and still reach the foot. In the sheet one `Scroller` holds them all.
- **Measure with layout offsets, not `getBoundingClientRect`,** which a press's 97 % changes. Measure again when a group folds, the role or the language changes, the users' count arrives or the box resizes, and place the knob rather than slide it.
- **Layers.** The knob lies over the glass and under the labels, the glyphs, the count, the theme and currency sets and the focus ring. It takes no pointer events and is `aria-hidden`.
- **Reduced transparency.** Today `prefers-reduced-transparency` makes the glass surfaces opaque and leaves the knob utilities as they are, so the opaque knob is a rule to add.
- **`sb-indicator`** goes when nothing reads it, and `accent-tint` stays, for the role strip and /admin/users' chip.
- **Tests that pin the old state:** `focus-ring.test.ts`, `floating-edges.test.ts`, `sidebar-plane.test.ts`, `sidebar-rail.test.ts`, with its fit point of 693, and `palette-mirror.test.ts`. `glass-material.test.ts` lists every file that names a glass class, so it gains the knob's.
- **Records.** When this is built:
  - `docs/DECISIONS.md`, *Interaction rules*: the sentence that gives the active route a tint and a 2 px indicator, "never a fill, so a state is never colour alone", and the one that calls the indicator "the half that survives a colour-blind reading". Both become the knob, the label's weight and the accepted shortfall. *Legal documents* cites the rail's 693. *Two shells, one breakpoint* has "every tab as wide as the widest label or a user's tab", which gains the 6 at each side;
  - `navigation-map.md`: the *Shell* and *Mobile shell* rows, and the Settings row's check under `/settings`.

## Implementation amendment: the knob at rest is its row's own (#900)

In the sidebar, the rail and the «Ще» sheet, as built:

- **At rest** the knob is a child of the current row (`ItemKnob`, `src/app/NavKnob.tsx`). It scrolls, clips, folds, resizes and goes to 97 % with the row, so nothing is measured while it stands.
- **During a slide or a fade out** one traveller under every row plays the way, and the row's own knob is hidden for the same 300 ms, so one knob is seen at any moment. Both run on Web Animations, which a theme change does not touch, so neither carries `data-owns-motion`.
- Between two items of different size the traveller is two knobs, one at each item's size and radius. Both ride one box by `translate` and `scale`, and the old one fades out as the new one fades in, so each is unscaled where it is the one seen. The slide animates no size and no radius, which Chrome plays only on the main thread: there the knob froze while the new screen rendered (#932).
- The traveller is cut where the rows are cut, and open to the foot when one end stands there or a slide was turned on its way. If the rows scroll during a slide, the slide ends on its row.
- A row nobody sees, as the address row is while the relay has not answered, counts as no row: the knob fades.
- A row that changes bands in its group is a new element, so its label's and glyph's 150 ms is played the same way.

Nothing signed changes. The dock keeps its single sliding element.
