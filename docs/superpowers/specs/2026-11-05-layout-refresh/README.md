# The layout refresh: the signed spec

The layout refresh moves Quirenote toward a floating shell, glass surfaces over an ambient glow of the asset hues, and a dock at 360, keeping the parchment and copper palette. It was decided wave by wave, each wave a set of rendered variants that the owner picked from. This folder is its written record: one file per area, holding the signed picks with their values, the rejected options with their reasons, what research settled, and what an implementation must check. Beside them, `renders/` holds the signed frames.

This folder is the only design reference (*Design pipeline* in `docs/DECISIONS.md`). A new or amended area file joins the wave table below with its renders; a signed line is overturned by a later file, never rewritten.

**What is in a file and what is not.** Signed values are spec: sizes, radii, tokens, opacities, timings and copy. Readings measured on the renders, such as contrast ratios, are not; a figure lives in a test. Where a later wave overturns an earlier one, the later wave's file says so, and the overturned line in the earlier file points to it.

**«Перенесено».** Where a file ends with this section, it holds the rules of the retired design sheets (named in these files as `parchment-5h`, `mobile` and the like, readable [at the last commit that held them](https://github.com/RomanKushyk/investment-tracker/tree/40aba902b95a0d8edc2c46f39c73f4acfe869eb4/design)) that, once checked, no code, test or decision recorded. Each section names the area whose sheets it covers.

**Provenance.** The waves were signed on two private review pages, which also hold every round's variants: [part 1](https://claude.ai/artifact/2885hXysnZCFidJP5gtRoR) for waves 1–14 and [part 2](https://claude.ai/artifact/Bc8Yh9sY1EnR6hE9zS4ZMw) for waves 15–24. The frames here are copied unchanged from each wave's «Final» block, with these exceptions:
- Waves 4 and 23 have no «Final» frame, so their frames are those of their picks.
- Wave 19 was signed on players. Its frames are their end states: the arrived screens from the «Final», and the placeholder states from its slow-read player at 1440 and from Step 2's player at 360.
- Wave 21 adds the step frames its «Final» names (the feet, the rail and the counts) and its hover label's (T1). Wave 22 adds the nested container its «Final» names.
- Wave 25 adds each round's sheet, its variants side by side, beside the five composite frames of its «Final».
- Wave 26 adds each round's sheet beside the six composite frames of its «Final»; its motion is shown as stills, and the review page plays it.
- Wave 27 adds each round's sheet beside the four composite frames of its «Final», two per language.
- Wave 28 adds each round's sheet beside the four composite frames of its «Final»; step 3's three rounds keep a sheet each.
- Wave 29 adds each round's sheet beside the two composite frames of its «Final» and its two motion strips, collapsing and expanding; its motion is shown as strips of stills, and the review page plays them.
- Wave 30 adds its round's two sheets and two window frames beside the five frames of its «Final».
- Wave 31 composes its «Final» frames, two themes to a frame, and adds its round's sheet at each width.
- Wave 32 adds each of its eight rounds' sheets beside the four frames of its «Final».
- Wave 33 adds each round's sheets beside the two frames of its «Final», one per theme.
- Wave 34 adds each round's sheets beside the four frames of its «Final».
- Wave 35 adds each round's sheets beside the seven frames of its «Final»: four on the seed, one in English and two of the edge states.
- Wave 36 composes its «Final» frames, one sheet per sheet surface with both widths, themes and languages, and adds each round's sheet; its timer is drawn as a timeline, and its motion as stills 100 ms apart, which the review page plays.
- Wave 37 composes its «Final» frames, one sheet per page and width with both themes; its rounds and its motion, played over the live page, stay on the review page.
- Wave 38 copies its nine «Final» frames and the thumb round's two crops; its seven rounds' variants stay on the review page.
- Wave 39 composes its «Final» frames into four sheets, three by surface and one in English, and adds each round's sheet, the one after review included.
- Wave 40 composes its «Final» frames into four sheets, the offer and «Вхід» at 1280 and at 360, and adds each round's sheet, the overturned switch's included.
- Wave 41 composes its «Final» frames into four sheets, sign-in and the re-authentication dialog at 1280 and at 360, and adds each round's sheet, the rounds drawn on step 1's first pick included; its motion is shown as stills, and the review page holds them.
- Wave 44 composes its «Final» frames into two sheets, the sell form and its ledger record, and adds each round's sheet; its motion round is shown as stills, and the review page plays it.
- Wave 45 composes its «Final» frames into four sheets, the seed over the top-up and the thin cases at each width, and adds each round's sheet at each width.
- Wave 46 composes its «Final» frames into five sheets, the shell at each width, the rail's edge cases and every state in each theme, with two motion strips and the tooltip, and adds each round's sheets; the review page plays its motion.
- Wave 47 composes its «Final» frames into five sheets, the form, its list, the day with no price, the ledger and English, and adds each round's sheet; its motion is shown as stills, and the review page plays it.
- Wave 48 composes its «Final» frames into seven sheets, the shell at each width, the item's other places, the super-admin, the slide frame by frame, hover and press, and forced colours, and adds each round's sheets; the review page plays its motion.
- Wave 49 composes its «Final» frames into three sheets, the page at each width and every place its link stands, and adds each round's sheets.
- Wave 50 composes its «Final» frames into three sheets, the control in both shells, the section on /about and the terms' paragraph, and adds each round's sheets.
- Wave 51 was signed on its two sheets, one per width, with no rounds and no review page.
- Wave 52 composes its «Final» frames into eight sheets, the card, the confirmation and the re-authentication step at each width, English, and the end, and adds the sheets of steps 1 to 4; step 5, the email, keeps its variants on the review page.
- Waves 54 and 55 compose their frames from the built app and the files it ships. Wave 54's rounds stay on the review page, which shows other apps' icons beside the variants; wave 55 had none.

A third private review page, [part 3](https://claude.ai/artifact/TgGrhxuQGwSY1MBWxdz1os), holds wave 25, with every round's variants.
Wave 26 is on the same page, above wave 25, and wave 27 above both. Wave 28 is on a fourth, [part 4](https://claude.ai/artifact/75rbRfaz7WSfEjFikWTEjN), with every round's variants, wave 29 above it, and wave 30 above both. Wave 31 is on a fifth, [part 5](https://claude.ai/artifact/UXPo1odHAmWGdFeixhFMw1), with wave 32 above it. Wave 33 is on a sixth, [part 6](https://claude.ai/artifact/BvhE5tFHdAU8DU8FMbWZm2), with every round's variants, wave 34 above it, and wave 35 above both. Wave 36 is on a seventh, [part 7](https://claude.ai/artifact/WxSs1UdrAMpsSHi6qNmY99), with every round's variants. Wave 37 is on an eighth, [part 8](https://claude.ai/artifact/PjxUVnRKrfpADrPmu3WNs9), with every round's variants. Wave 38 is on a ninth, [part 9](https://claude.ai/artifact/28ffBBrFYQQ6Bp3JbTrAsF), with every round's variants. Wave 39 is on a tenth, [part 10](https://claude.ai/artifact/EhAgUJ9DMxoPQBUDV3pg4N), with every round's variants. Wave 40 is on an eleventh, [part 11](https://claude.ai/artifact/2TM7BPGmuqVE7VbSbB2F4T), with every round's variants. Wave 41 is on a twelfth, [part 12](https://claude.ai/artifact/QUGR5L5ppv9texCNuGXW1U), with every round's variants. Wave 44 is on a fifteenth, [part 15](https://claude.ai/artifact/QXA9Y7NjWSyrKQ79vFMpLe), with every round's variants and the motion round playing at real speed. Wave 45 is on a sixteenth, [part 16](https://claude.ai/artifact/T1HGCEDE5pa4aN11TRt9h1), with every round's variants. Wave 46 is on a seventeenth, [part 17](https://claude.ai/artifact/F3QFHbB99kqQy6LCf51JwP), with every round's variants and its motion playing at real speed. Wave 47 is on an eighteenth, [part 18](https://claude.ai/artifact/JGtM7xYen3HXnJEosb6r35), with every round's variants and its motion playing at real speed. Wave 48 is on a nineteenth, [part 19](https://claude.ai/artifact/8DqpYqd4BjBdsMnMyV62UR), with every round's variants and its motion playing at real speed. Wave 49 is on a twentieth, [part 20](https://claude.ai/artifact/T5E1rrG22dDXvh4FjRnbFa), with every round's variants. Wave 50 is on a twenty-first, [part 21](https://claude.ai/artifact/MRPWWgjrmHqs8bco7KAjJy), with every round's variants. Wave 52 is on a twenty-second, [part 22](https://claude.ai/artifact/CnsRNtZX7VSsPL4g8YCwbR), with every round's variants. Wave 54 is on a twenty-third, [part 23](https://claude.ai/artifact/JepQ2XohHuH3ybTmv1cZ82), with every round's variants.

## Waves

| Wave | Area | File | Renders |
| --- | --- | --- | --- |
| 1 | The shell: the floating sidebar, the page anatomy, the figures and the dock | [shell.md](shell.md) | [/overview, 1440, dark](renders/fin-o-1440-dark.jpeg) |
| 2 | Glass on the content cards, the sidebar and the dock | [glass.md](glass.md) | [/overview, 1440, dark](renders/w2f-o-1440-dark.jpeg) |
| 3 | Charts: anatomy, series identity, allocation and bars | [charts.md](charts.md) | [/yield, 1440, dark](renders/w3f-yield-1440-dark.jpeg) |
| 3, amended | /payouts: a cap that would overlap another is not drawn, and the tooltip carries the total, the owner's ruling on #772 | [charts.md](charts.md#the-caps-that-collide-the-owners-ruling-on-772) | none: a ruling on a rule, built and checked in the app |
| 3, amended | /payouts: a cap at the plot's edge moves inward to stay whole, #326 | [charts.md](charts.md#the-caps-at-the-plots-edges-326) | none: a rule, built and checked in the app |
| 4 | The glass material, revised | [glass.md](glass.md) | [T2, dark](renders/w4-T2-dark.jpeg) |
| 5 | The 360 bar, the «Ще» sheet and the docks | [mobile-bar-and-sheet.md](mobile-bar-and-sheet.md) | [the user's dock, dark](renders/w5f-user-dark.jpeg) |
| 6 | Tables and ledgers | [tables.md](tables.md) | [/balances, 1440, dark](renders/w6f-balances-1440-dark.jpeg) |
| 7 | The «Атрибути» asset item | [attributes-item.md](attributes-item.md) | [1440, dark](renders/w7f-1440-dark.jpeg) |
| 8 | Forms and dialogs | [forms-and-dialogs.md](forms-and-dialogs.md) | [/transactions, 1440, dark](renders/w8f-tx-1440-dark.jpeg) |
| 9 | Sign-in and the signed-out pages | [signed-out.md](signed-out.md) | [the address step, 1440, dark](renders/w9f-address-1440-dark.jpeg) |
| 10 | The super-admin pages | [super-admin.md](super-admin.md) | [«Архів цін», 1440, dark](renders/w10f-read-1440-dark.jpeg) |
| 11 | Notices and toasts | [notices-and-toasts.md](notices-and-toasts.md) | [the reminders card, 1440, dark](renders/w11f-strip-1440-dark.jpeg) |
| 12 | Empty, loading and error | [empty-loading-error.md](empty-loading-error.md) | [the first look, 1440, dark](renders/w12f-first-1440-dark.jpeg) |
| 13 | Privacy and Terms | [legal.md](legal.md) | [/privacy, 1440](renders/w13f-privacy-1440.jpeg) |
| 14 | Telling the /yield lines apart | [yield-series-shapes.md](yield-series-shapes.md) | [the «Разом» chart](renders/w14f.jpeg) |
| 15 | The glass in the light theme | [glass-light.md](glass-light.md) | [light beside dark](renders/w15f.jpeg) |
| 16 | Dialog buttons, dialog and field radii | [dialog-buttons-and-radii.md](dialog-buttons-and-radii.md) | [360, 1440 and the radii](renders/w16f.jpeg) |
| 17 | Interactive controls | [controls.md](controls.md) | [Settings, popovers and the focus walk](renders/w17g.jpeg) |
| 18 | Typography and numbers | [type.md](type.md) | [/overview, Settings and the tables](renders/w18f.jpeg) |
| 19 | Page transitions and load motion | [motion.md](motion.md) | [«Баланси» arrived, 1440, dark](renders/w19-dark-d-new.jpeg) |
| 20 | The asset palette and its selector | [palette.md](palette.md) | [eight assets, dark](renders/w20s1-C3-dark.jpeg) |
| 21 | The rail, the collapsed shell and the account foot | [rail-and-account-foot.md](rail-and-account-foot.md) | [1440, 1024 and 768](renders/w21f.jpeg) |
| 22 | Controls and overlays the refresh never drew | [controls-and-overlays.md](controls-and-overlays.md) | [«Щоденні котирування»](renders/w22f.jpeg) |
| 23 | Loading shapes, compositions and the sweep | [loading-and-compositions.md](loading-and-compositions.md) | [the placeholders](renders/w23s1-L2.jpeg) |
| 24 | The logo | [brand.md](brand.md) | [every site](renders/w24f.jpeg) |
| 25 | Open values: charts, tables, type and the palette | [open-values-charts-type.md](open-values-charts-type.md) | [/yield, 1440 and 360](renders/w25f1.jpeg) |
| 26 | Open values: the shell, dialogs, motion, the overview and controls | [open-values-shell-controls.md](open-values-shell-controls.md) | [the shell, 1440 and 360](renders/w26f1.jpeg) |
| 27 | /seasonality: a day several assets pay, the expected bar and the tooltip | [open-values-charts-type.md](open-values-charts-type.md#wave-27-a-day-several-assets-pay-the-expected-bar-and-the-tooltip) | [the day bars, 1440 and 360](renders/w27f1.jpeg) |
| 28 | The scroll surface: a glass thumb on a rail half its width | [controls.md](controls.md#wave-28-the-scroll-surface) | [the ledger's box, 1280](renders/w28f1.jpeg) |
| 28, amended | The scroll thumb at 6, the owner's ruling on #527 | [controls.md](controls.md#the-thumb-at-6-the-owners-ruling-on-527) | none: a ruling on values, built and checked in the app |
| 29 | The floating rail: a glass card with the plate, the header dissolved into the page, and the morph | [rail-and-account-foot.md](rail-and-account-foot.md#wave-29-the-floating-rail) | [the shell, 1440, 768 and 700](renders/w29f1.jpeg) |
| 30 | The dissolved header's change line on the bare glow: three `pos` / `neg` values move | [rail-and-account-foot.md](rail-and-account-foot.md#wave-30-the-change-line-on-the-bare-glow) | [/balances, 1440 and 768](renders/w30f1.jpeg) |
| 31 | A KPI figure wider than its tile: a role step down, then fewer columns | [kpi-figure-fit.md](kpi-figure-fit.md) | [/overview's tiles, 360 and 320](renders/w31f3.jpeg) |
| 32 | The /overview hero leads with the net return: its chart from the eve, the day's card, the tiles without repeats | [overview-hero.md](overview-hero.md) | [/overview, 1440, dark](renders/w32f-1440-dark.jpeg) |
| 33 | The asset palette in the parchment families: eight colours apart from every other, their tints and names | [asset-palette-parchment.md](asset-palette-parchment.md) | [eight assets, light](renders/w33f-light.jpeg) |
| 33, amended | The asset keys are ordinal and a backup from before is refused, the owner's ruling on #865 | [asset-palette-parchment.md](asset-palette-parchment.md#the-keys-are-ordinal-the-owners-ruling-on-865) | none: a ruling on keys, no colour moves |
| 34 | /portfolio: a colour dot marks the asset, and the yield-type tag goes neutral | [portfolio-asset-mark.md](portfolio-asset-mark.md) | [/portfolio, 1440, light](renders/w34f-1440-light.jpeg) |
| 35 | /attributes: each item draws its yield chart where the bar was, its line running on to a bond's expected end | [attributes-chart.md](attributes-chart.md) | [/attributes, 1440, dark](renders/w35f-1440-dark.jpeg) |
| 36 | A toast over an open sheet: the sheet stands below it, the whole sentence with no control, and only a success times out | [notices-and-toasts.md](notices-and-toasts.md#wave-36-a-toast-over-an-open-sheet) | [«Ще», 360 and 700](renders/w36f1.jpeg) |
| 37 | Privacy and Terms: the lockup links home, and one «Зміст» arrow at the right, shown by position | [legal.md](legal.md#wave-37-the-way-home-and-the-contents-arrow) | [/privacy, 1440](renders/w37f-privacy-1440.jpeg) |
| 38 | The disabled primary and danger take their own hue in `card` with a `muted` label, and the glass knob a lit top edge and a soft drop | [controls.md](controls.md#wave-38-the-disabled-filled-button-and-the-glass-knob) | [/allocation, 1440, light](renders/w38f-alloc-1440-light.jpeg) |
| 39 | The legal links and the version on every screen: one line under the signed-out card, at each screen's end while the rail is collapsed and below md, and above /balances' rows below md | [rail-and-account-foot.md](rail-and-account-foot.md#wave-39-the-legal-links-and-the-version-while-the-rail-is-collapsed), [signed-out.md](signed-out.md#wave-39-the-version-under-the-card), [mobile-bar-and-sheet.md](mobile-bar-and-sheet.md#wave-39-the-legal-line-with-the-sheet-closed) | [the collapsed shell, 1280](renders/w39f1.jpeg) |
| 40 | The passkey offer gains «Більше не питати» under «Не зараз», and /profile's «Ключі доступу» a header with «Створити ключ доступу», each sign-in method a block with its own action | [signed-out.md](signed-out.md#wave-40-a-box-that-stops-the-passkey-offer), [rail-and-account-foot.md](rail-and-account-foot.md#wave-40-creating-a-passkey-on-profile) | [the offer, 1280](renders/w40f1.jpeg) |
| 41 | The password step takes no bot check while it holds the address step's session; once it holds none, the widget opens into its slot above the action, «Увійти» in sign-in and «Підтвердити» in re-authentication | [signed-out.md](signed-out.md#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session) | [sign-in, 1280](renders/w41f1.jpeg) |
| 42 | One look for toggles: the sidebar's sets and «Σ / 1» take `md`'s padding at 24 px, and the switch is drawn from the segmented control's well and knob, with no symbol | [controls.md](controls.md#wave-42-one-look-for-toggles) | [/settings, 1440, light](renders/w42f-settings-1440-light.jpeg) |
| 43 | The import's safety backup becomes «Зберегти резервну копію даних», a box in the footer above the buttons, ticked on every open; unticked, a warning line «Поточні дані буде втрачено.» in a slot that never moves the footer | [forms-and-dialogs.md](forms-and-dialogs.md#wave-43-the-imports-safety-backup-becomes-a-box-in-the-footer-ticked-on-every-open) | [the preview, 1280](renders/w43f1.jpeg) |
| 44 | A sell offers «Утримано податку, ₴» on a row of its own under units and amount, revealed as the form's other fields are, and its ledger record reads «після податку» back as a payout's does | [forms-and-dialogs.md](forms-and-dialogs.md#wave-44-a-sells-withholding-takes-its-own-row-under-units-and-amount) | [the sell form, 1280 and 360](renders/w44f1.jpeg) |
| 45 | /overview's «Активи» rows: each line plots the asset's net return over the period, over a line at 0, and the figure beside it is its total return | [overview-row-lines.md](overview-row-lines.md) | [the seed and a top-up, 1440](renders/w45f1.jpeg) |
| 46 | One button opens and closes the sidebar: a 24 px `ink` box with a chevron on the card's right edge, level with the plate in both states; the rail's menu row is gone | [rail-and-account-foot.md](rail-and-account-foot.md#wave-46-the-sidebars-open-and-close-buttons) | [the shell, 1440](renders/w46f1.jpeg) |
| 47 | A gift in the transaction form: after «Реінвестиція» in the list, units and no amount, its value on the day as plain text in the amount's place, «немає ціни» with a hint when the day has none; its ledger row shows the value in `muted` and its delete question names the units | [forms-and-dialogs.md](forms-and-dialogs.md#wave-47-a-gift-shows-its-value-where-the-amount-stood), [tables.md](tables.md#wave-47-a-gifts-row-and-its-delete-question) | [the form, 1280 and 360](renders/w47f1.jpeg) |
| 48 | The current item in the dock, the sidebar, the rail and the «Ще» sheet: one glass knob that slides to the item chosen in 300 ms, with no edge or bar | [current-item.md](current-item.md) | [the shell, 1440](renders/w48f1.jpeg) |
| 49 | /about: what Quirenote is, who makes it, where its figures come from and how to write, in the legal documents' card, its link first on every line that holds the legal links | [about.md](about.md) | [the page, 1280](renders/w49f1.jpeg) |
| 50 | Supporting the project: a quiet link to the owner's monobank jar after Settings in the panel and the rail and at each screen's end below md, a section on /about that says it buys nothing, and the same in the terms | [donate.md](donate.md) | [the control, 1280 and 360](renders/w50f1.jpeg) |
| 51 | The passkey offer is made once in a browser: «Більше не питати» goes, and a muted line under «Не зараз» says a passkey can be created later in the profile | [signed-out.md](signed-out.md#wave-51-the-passkey-offer-is-made-once-and-its-box-goes) | [the offer, 1280](renders/w51f1.jpeg) |
| 52 | Deleting a passkey on /profile: «Видалити…» on each card, a confirmation that shows the passkey's own card and warns on the last one, a fresh sign-in past five minutes, a failure said in the dialog and a toast at the end | [rail-and-account-foot.md](rail-and-account-foot.md#wave-52-deleting-a-passkey-on-profile), [the email](../2026-11-07-email/README.md#passkey-removed--passkey-removed) | [the card, 1280](renders/w52f1.jpeg) |
| 53 | Below md the support link is the panel's row under Settings in the «Ще» sheet, and no longer at each screen's end | [donate.md](donate.md#wave-53-the-row-in-the-ще-sheet) | [the sheet, 360](renders/w53f1.jpeg) |
| 54 | The logo is the clipped coupon, a bond less its corner and the coupon tilted away, on wave 24's plate; the home-screen icon takes the dark pair | [brand.md](brand.md#wave-54-the-clipped-coupon) | [every site](renders/w54f.jpeg) |
| 55 | The logo's mark fills its plate: its box is the plate's side in the app and in mail, as on the home-screen icon | [brand.md](brand.md#wave-55-the-mark-fills-its-plate) | [every site](renders/w55f.jpeg) |

Each file shows all of its wave's frames.
