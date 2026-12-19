# Forms and dialogs (wave 8)

The shell, cards and tables moved to glass; the forms and dialogs never did. Each form writes its own field classes, a dialog on a phone is still a floating card, and at 360 a toast can land on the new dock. This wave settles the field on glass, the dialog surface, what a dialog becomes on a phone, and the toast.

## Renders

Every frame is the live app's own form or dialog, opened through its real trigger. The toast frames show two real toasts from the app: the success «Зріз збережено», and the error «Не вдалося зв’язатися з Inzhur — перевірте з’єднання.» with its 28 px r7 close box.

At 1440: the transaction form submitted empty, the asset dialog, the delete confirmation and the toasts.

![The transaction form submitted empty, 1440, dark](renders/w8f-tx-1440-dark.jpeg)

![The transaction form submitted empty, 1440, light](renders/w8f-tx-1440-light.jpeg)

![The asset dialog on the glass panel, 1440, dark](renders/w8s2-add-D2-dark.jpeg)

![The asset dialog on the glass panel, 1440, light](renders/w8s2-add-D2-light.jpeg)

![The delete confirmation on the glass panel, 1440, dark](renders/w8s2-del-D2-dark.jpeg)

![The delete confirmation on the glass panel, 1440, light](renders/w8s2-del-D2-light.jpeg)

![A success and a failure toast in glass, 1440, dark](renders/w8s4-T3-1440-dark.jpeg)

![A success and a failure toast in glass, 1440, light](renders/w8s4-T3-1440-light.jpeg)

At 360: the form errors, the asset sheet, the delete sheet and the toasts above the dock.

![The transaction form errors, 360, dark](renders/w8f-tx-360-dark.jpeg)

![The transaction form errors, 360, light](renders/w8f-tx-360-light.jpeg)

![The asset dialog as an inset sheet, 360, dark](renders/w8s3-add-M2.jpeg)

![The asset dialog as an inset sheet, 360, light](renders/w8f-add-360-light.jpeg)

![The delete confirmation as an inset sheet, 360, dark](renders/w8s3-del-M2.jpeg)

![The delete confirmation as an inset sheet, 360, light](renders/w8f-del-360-light.jpeg)

![A success and a failure toast in glass above the dock, 360, dark](renders/w8s4-T3-360-dark.jpeg)

![A success and a failure toast in glass above the dock, 360, light](renders/w8s4-T3-360-light.jpeg)

The 360 sheet at real speed: a flip-book of renders, one per 60 Hz frame. The delete sheet rises in 260 ms and leaves in 220 ms on `ease-soft`, and the scrim fades over 220 ms, the «Ще» sheet's own tokens. Under reduced motion the global kill-switch makes it appear at once.

![The delete sheet rising at 360, the flip-book's first frame](renders/w8m-fo00.jpeg)

## Signed

- **Held from the record, not re-asked.**
  - A field is 36 px at r9 with a `field-border` edge ≥ 3 : 1, hover to `ink`, invalid `neg`, and the global 2 px focus ring.
    - *Overturned by wave 17: the focus ring is two-tone, a `card` halo inside the `accent` ring (F2) ([controls.md](controls.md#signed)).*
  - 44 is hit area, never geometry.
  - The button variants and their 60/30/10 ration.
    - *Overturned by wave 17: the secondary button is the glass knob (B4) ([controls.md](controls.md#signed)).*
  - Radix's trap, Escape and focus return.
  - "No refusal sentence moves its button".
    - *Overturned by wave 41 for re-authentication's password step: once it holds no session, the widget enters above the button row, which moves down ([signed-out.md](signed-out.md#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session)).*
  - The toast's r13 and its 28 px close box.
    - *Amended by wave 36: over an open sheet a toast shows no close box until the sheet closes ([notices-and-toasts.md](notices-and-toasts.md#wave-36-a-toast-over-an-open-sheet)).*
- **Field (F2), every form.** Fields take the recessed `page` fill, one step darker than the card in light, so every field reads as a well in the surface. It makes the two forms agree.
  - Held: 36 px at r9, a `field-border` edge, hover to `ink`, invalid `neg`, the global 2 px focus ring, labels above at 11 px `muted`, the 44 hit area below md, 16 px type below md.
    - *Overturned by wave 17: the focus ring is two-tone, a `card` halo inside the `accent` ring (F2) ([controls.md](controls.md#signed)).*
  - Errors: an 11 px `neg` line under the field, and the summary under the submit (as shipped).
  - One shared field recipe replaces the per-surface ones.
- **Dialog at md and up (D2).** The wave-4 glass (`card` 80 % + `blur(30px) saturate(180%)`, bevel and sheen), with the `field-border` edge kept (the record’s floating-edge rule).
  - *Overturned in light by wave 15: the light fill is `card` 70 %, with the lit edge ([glass-light.md](glass-light.md#signed)).*
  - *Overturned by wave 26: the fill is `card` 90 % in light and 92 % in dark ([open-values-shell-controls.md](open-values-shell-controls.md#signed)).*
  - r24, and three bands: the header `pt-6 pb-4`, a scrolling body, the footer `pt-4 pb-6`, all at `px-[28px]`.
  - The secondary action sits left of the primary, and the scrim is held.
  - Over the scrim the page behind is dimmed, so the glass reads mostly through its bevel and sheen.
  - Drawn on the asset dialog («Додати актив», 520) and the delete confirmation (AlertDialog, 420).
- **Dialog below md (M2), an inset sheet like «Ще».**
  - *Overturned by wave 26: re-authentication stays top-anchored in M2's glass, and the fill is `card` 90 % / 92 % ([open-values-shell-controls.md](open-values-shell-controls.md#signed)).*
  - Geometry: 12 px from the sides, `bottom: calc(12px + env(safe-area-inset-bottom))` above the keyboard inset, r24, `max-height: calc(100dvh − 80px)`, with the body scrolling inside.
    - *Settled by #715: the safe area and the keyboard take the larger, not the sum, and the cap keeps the top 68 down whatever the insets ([below](#settled-in-implementation-715)).*
  - The buttons end up within thumb reach. Fields stay 36 px with the 44 hit area, at the 16 px type the app forces below md.
  - Motion: it rises `translateY(calc(100% + 12px))` → 0 in 260 ms and leaves in 220 ms on `ease-soft`; the scrim fades over 220 ms. Reduced motion uses the global kill-switch.
    - *Settled by #715: it travels its height plus its bottom offset, and takes no tap while it leaves ([below](#settled-in-implementation-715)).*
  - The same sheet serves forms and confirmations; Radix keeps trap, Escape and focus return.
- **Toast (T2 + T3), T2's status glyph in T3's glass.**
  - *Overturned by wave 22: the toast's edge is wave 15's glass edge ([controls-and-overlays.md](controls-and-overlays.md#signed)).*
  - The wave-4 glass, r13, the `field-border` edge, 14/16 padding, 13 px text.
  - A leading 18 px glyph: Lucide circle-check in `ink` for success (`pos` and `neg` are reserved for deltas), circle-alert in `neg` for a failure. The shape says the status, so colour is never alone.
  - A failure keeps its 28 px r7 close box and stays until closed. `role=status`.
    - *Amended by wave 36: over an open sheet the close box waits for the sheet to close ([notices-and-toasts.md](notices-and-toasts.md#wave-36-a-toast-over-an-open-sheet)).*
  - Placement at md and up: bottom-right, 24 px from the edges.
  - Placement at 360: 12 px from the sides, and the offset adds the dock's height + 12, so the toasts sit above the dock.

## Rejected

- **F1, the card fill** (the transaction form today): on a card-coloured dialog the field is the panel's colour, so in light it reads as a line, not a box.
- **F3, a light ink tint** (`ink` at 4 % over its surface): a translucent fill that shifts with the backdrop over the glass.
- **D1, today's solid card** (r24, the `field-border` edge): no cost was recorded against it; D2 brings the dialog into the glass that waves 2/4 gave every card and the dock.
- **D3, glass with a title band** (the title row on the wave-6 band, `ink` 7 %): the band's height follows each dialog's own title row, so it varies between dialogs.
- **M1, today's floating card** (centred, 100vw − 32 wide, capped at 85 % of the height): the buttons sit mid-screen, away from the thumb.
- **M3, forms full-screen, confirmations stay sheets:** two forms to maintain, the page behind disappears, and the top needs the safe-area inset.
- **T1, today's text toast** (text only, on the opaque card): success and failure differ only by the close box.

## Settled by research

- **Labels sit above fields.** GOV.UK: "align labels above the text input"; NN/g.
- **Errors show on submit and clear as a field is corrected.** GOV.UK: "Do not validate when the user moves away from a field".
- **Confirmations name what happens** (NN/g).
- **Toasts announce politely** (WCAG 4.1.3, `role=status`).
- **At 360 a toast clears the dock.**
- **The footer order**, secondary left of primary, follows Carbon.
- **The inset sheet** reuses the signed «Ще» sheet. Apple HIG: "A sheet helps people perform a scoped task". Its cost is a long form scrolling inside the sheet (Apple: "For complex or prolonged user flows, consider alternatives to sheets").
- **The status glyph** follows WCAG 1.4.1 (not colour alone); Carbon notifications carry a status icon.
- **The glass panel and toast** follow waves 2/4: every floating surface is glass.

## Implementation checks

- The shared field recipe replaces the per-surface ones in `TransactionPanel.tsx`, `AssetForm.tsx` and `sign-in/parts.tsx`.
- `field-border.test.ts`: the shared recipe and the fill.
- `floating-edges.test.ts`: glass panels and toasts keep the edge.
- `toaster-press.test.ts`: the offset gains the dock. Today's offset knows the action bar and the drawer band, not the dock.
- The Dialog's below-md geometry, which no test pins today.
- `transaction-form-reset.test.ts`: the errors are unchanged.

## Settled in implementation (#715)

M2's values hold where both insets are 0. With either inset, the sheet follows three rules:

- **The bottom offset is the larger of `12px + env(safe-area-inset-bottom)` and `12px` above the keyboard, not their sum.** The keyboard covers the home indicator, so its edge replaces the safe area. UIKit's keyboard layout guide rests on the safe area while no keyboard shows. Ionic drops its safe-area padding while the keyboard is up. iOS keeps reporting the inset under the keyboard (WebKit 217754), so a sum would leave the sheet floating above the keyboard.
- **The cap is `100dvh − 68px −` that offset.** The top stays 68 down whatever the insets.
- **It travels `100% +` that offset, and takes no tap while it leaves.** So it starts wholly off screen, and a second tap during the exit lands on nothing it draws.

## Left open

Wave 8 left these record conflicts open:

- Stacked button order below md (import: destructive last; re-authentication: action first).
- Dialog r24 vs the record’s r20 for floating edges.
- Field radius 10 (the asset form's record) vs 9.

Wave 16 settles all three ([dialog-buttons-and-radii.md](dialog-buttons-and-radii.md#signed)).

## Findings left to their own issues

- The forms use example placeholders («6 164», «10 000,00», «ОВДП UA4000241234», «16,5»), which GOV.UK rules out "for hints or examples". In the asset form they read as filled values.
- In light theme the placeholder text is under 4.5 : 1. That is Tailwind's default, `currentColor` at 50 %.
- Портфель's edit mode at 1440 runs «Приріст капіталу, %» into «Частка» (wave 6's column gap fixes it).
- At 360 the asset form keeps its field pairs side by side, so «Раз на півроку» truncates. The record says pairs "stack at narrow widths; the form fits 360px unclipped".
- In dark the scrim (the page colour at 64 %) barely dims a dark page.

## Wave 43: the import's safety backup becomes a box in the footer, ticked on every open

Brief #802, on the issue. The import preview downloaded `quirenote-before-import-<date>.json` on every press, said so in one muted line, and offered no way to decline it. The owner asked for the backup to be optional and on by default. The owner ruled that the box is ticked on every open and nothing is remembered: Microsoft's "safest … value by default" and NN/g's *The Danger of Defaults*. Four steps settled it, drawn on the live preview. #801 builds it.

It amends K2's "Used by" line ([controls-and-overlays.md](controls-and-overlays.md#signed)), which points here. It overturns no other signed line. Wave 8 never drew the import dialog, so the safety backup's line had no spec line. Nothing else in the preview changes: the banner, the diff, the warnings, the settings opt-in and the buttons stay as built.

### Renders

The preview at 1280, ticked and unticked, in both themes, for a file that carries settings and one that does not, and English.

![The import preview at 1280: dark and light, ticked and unticked, with and without settings, and English](renders/w43f1.jpeg)

At a true 360, the same states.

![The import preview at 360: dark and light, ticked and unticked, with and without settings](renders/w43f2.jpeg)

The rounds: [step 1, the place](renders/w43s1.jpeg); [step 2, the label and helper](renders/w43s2.jpeg); [step 3, the unticked state](renders/w43s3.jpeg); [step 4, a done line, refused](renders/w43s4.jpeg).

### Signed

- **Where (step 1, P3).** The box stands in the footer band, its own row above the buttons; the row's `p-2` box ends 12 above them. The footer never scrolls, so the box is in view on open at 360, where the body scrolls and a box in it would sit below the fold. At md and up the footer band reads as before, with the row above the buttons.
- **The box.** It is K2 as built: 16 at r4, a 1 px `field-border` edge on `page`, and when on, an `accent` fill and edge with a 10 `accent-fg` check. The row is the settings opt-in's own anatomy: a `<label>` row with `p-2`, r12 and the `page` 60 % hover. Its label is `text-body` in `ink`, with a `text-small` `muted` helper 3 below. The box is ticked on every open, the settings opt-in stays unticked, and neither is remembered.
- **The copy (step 2, the owner's label with R1).**

  | | uk | en |
  | --- | --- | --- |
  | Label | «Зберегти резервну копію даних» | "Save a backup of your data" |
  | Helper | «Файл quirenote-before-import-<дата>.json завантажиться, перш ніж щось буде замінено.» | "quirenote-before-import-<date>.json downloads before anything is replaced." |
  | Unticked | «Поточні дані буде втрачено.» | "Your current data will be lost." |

- **The helper never changes (step 3).** It describes the option in both states. An unticked box raises a separate warning in its own line under the helper: a 12 `TriangleAlert` in `warn` with the sentence in `ink`, `text-small`, a 5 gap. This is the app's glyph-and-word sentence line, the one RunLog's `Stale` line draws (`src/screens/archive/RunLog.tsx`). The slot is the `role="status"` element and is always rendered, so the region exists before the warning appears in it, as sign-in's held line does.
  - *Overturned by [Built by #801](#built-by-801-the-status-is-a-hidden-sibling) for the status: the drawn line stays as signed, and the region is a separate element.*
- **The warning's line is held (step 3, W1).** The slot keeps its height while the box is ticked and stays empty. Toggling the box moves nothing: neither button and nothing above them, at 1280 and 360, in both languages, with a file that carries settings and one that does not. Measured on the renders. The cost is one empty line above the buttons while the box is ticked.
- **No "downloaded" line (step 4).** The press shows «Заміна…» as before. The dialog says nothing about the download, so it never reports a result while the import is still under way.
- **While pending.** The box is disabled and the row takes the settings row's `opacity-70` and `pointer-events-none`.
- **What it does.** Ticked, the press reads the export again, compares the tag, downloads the backup and then commits, as today. A backup that fails stops the import with the failure toast. Unticked, the press reads and compares the same way, skips the download, and commits. Toggling writes nothing.
- **Motion.** The warning fades in and out over 200 ms on `ease-soft`, and its slot never changes height. K2 keeps its `transition-control` and the check's fade. The global reduced-motion kill-switch makes both instant.
- **The two opt-ins are not grouped.** They stand apart, one in the body and one in the footer, with no legend and no box around them.

### Rejected

- **Step 1.**
  - P1, under the settings row where today's line stands: at 360 it is the body's last item, below the fold on open.
  - P2, above the settings row: also below the fold at 360, and it pushes the settings row down.
- **Step 2.** L1 «Спершу завантажити копію поточних даних», L2 «Спершу завантажити страхувальну копію» and L3 «Зберегти копію поточних даних». The owner wrote the label. With it, R2 «Ваші поточні дані — …» and R3 «Завантажується як …» lost to R1, which says what happens and when.
- **Step 3, a helper that swaps.** U1, U3 and U4 rewrote the helper when the box was unticked. The owner refused the swap itself: a description that changes with the state reads as a flipped label. The warning comes as an element of its own.
- **Step 3, W2 and W3.**
  - W2, a third «!» item in the warnings block: it moved both buttons at 1280 when the box was toggled, and at 360 it sits in the scrolled body, out of view and far from the box.
  - W3, a warning line that takes space only when shown: it moved both buttons at 1280.
- **Step 4, a done line.** D1 (a muted check), D2 (the toast's circle-check) and D3 (the line with the file name) each reported the download while «Заміна…» was still running, a result shown before the import has finished.

### Settled by research

- **On by default, never remembered.** This is the owner's ruling (above). Hexagon I-Configure's restore keeps "Keep backup of the current Project data" on by default. Kaspersky's vault reset says "By default, this checkbox is selected". Home Assistant's remembered "Backup preference when updating" was weighed and declined.
- **A positive label.** Microsoft's check boxes: "Use positive phrasing."
- **No legend for the two boxes.** Microsoft: "A group of check boxes is used for independent choices", and "Reconsider using group boxes … this often results in unnecessary screen clutter". W3C H71: "A set of radio buttons or checkboxes is related when they all submit values for a single named field." These two submit to different things.
- **The helper names the file.** Six of the nine products read name the backup's file or location: Hexagon, Kaspersky, PrestaShop, KeePassXC, Money Manager Ex and Visual Studio.
- **The warning's tone.** deceptive.design defines confirmshaming as "The user is emotionally manipulated into doing something that they would not otherwise have done". The sentence states the consequence and nothing more. GOV.UK's warning text is for "legal consequences of an action, or lack of action".
- **The warning is a status.** WCAG 2.2's *status message* is a "change in content that is not a change of context", so it is announced without taking focus (SC 4.1.3).

### Implementation checks

- #801:
  - The box is K2's `Checkbox` inside a `<label>` in `DialogFooter`, before `DialogActions`.
  - The helper uses the settings row's classes and keeps today's `[overflow-wrap:anywhere]`, so the long file name wraps at 360 instead of being clipped by the footer, which does not scroll. The slot is the always-rendered `role="status"` element; the warning inside it is `visibility`-hidden while ticked, never `display: none`, so the slot holds its height.
    - *Overturned by [Built by #801](#built-by-801-the-status-is-a-hidden-sibling) for the status.*
  - Today's muted line with the `Download` glyph goes. With it go `safetyBackupLine` in `import-labels.ts`, `importing.safetyBackupPending` and `safetyBackupDone` in `messages.ts`, and the `backedUp` state that fed only that line.
  - `messages.ts` gains the label, the helper and the warning in both languages; `messages.test.ts` holds the parity.
  - The failure toast (`safetyFailed`) takes the label's term in both languages: «резервна копія», "backup". The Settings Import row's helper takes it too («…страхувальна копія завантажується автоматично», "…a safety backup downloads automatically"), and says the backup can be declined.
  - In the chrome-devtools MCP at 1280 and 360, both themes and both languages: toggling the box moves neither button.
  - The decision and the routes this reverses, rewritten in #801:
    - `docs/DECISIONS.md` *Persistence today*'s import sentence, "after a safety backup … that cannot be cancelled", and *Cloud target*'s safety-backup sentence;
    - `navigation-map.md`'s */settings* Data → Import row ("an automatic safety backup"), checkpoint 23 (the safety-backup line) and the export → erase → import recipe ("A safety backup lands in Downloads");
    - the SAFETY FIRST header comment in `ImportDialog.tsx`.

### Built by #801: the status is a hidden sibling

The drawn warning line is as signed: inside the row's `<label>`, under the helper, held with `visibility`. It is `aria-hidden`, and the `role="status"` element is a visually hidden sibling after the label, always rendered, with the sentence inserted when the box is cleared.

- **Why not the slot as signed.** Inside the label, the status's text becomes part of the box's name once visible: accname's name from content takes "each rendered child node", and only `visibility:hidden` nodes drop out. The box's name would change with its state, which step 3 refused.
- **Why insertion.** A region announces content added to it. web.dev's *Hiding and updating content* says toggling a descendant from hidden to shown triggers an announcement "on some screen readers", and react-aria's LiveAnnouncer appends a node instead. So the region gains the text rather than revealing it.
- **What stays.** The row is the padded label, so its padding and the warning line toggle the box. Nothing moves: the line holds its room and the region is out of flow.

## Wave 44: a sell's withholding takes its own row under units and amount

Brief on #812. The model lets a sell carry the tax withheld from it (#811). The transaction form offered «Утримано податку, ₴» on the payout pair only, where it takes the slot «Одиниці» leaves; a sell keeps its units, so the amount row had no slot for it. Four steps settled it on the live form and ledger. #813 builds it.

It overturns no signed line. Wave 8 never drew the amount row's shapes; they are what the code and `navigation-map.md` /transactions record, and #813 rewrites both. Wave 42's /transactions frames ([controls.md](controls.md#wave-42-one-look-for-toggles)) draw a Buy's [Units][Amount] row with «Σ / 1», which a sell keeps unchanged. The payout's [Amount][Withholding] row and its read-back stay as shipped.

### Renders

The sell form at 1280 and 360, dark and light, filled and refused, and English.

![The sell form with its withholding row at 1280 and 360, dark and light, filled and refused, and English](renders/w44f1.jpeg)

The taxed sell's ledger record at 1280 and 360, dark and light.

![The taxed sell's ledger read-back at 1280 and 360, dark and light](renders/w44f2.jpeg)

The rounds: [step 1, the rule](renders/w44s1.jpeg); [step 2, the place](renders/w44s2.jpeg); [step 3, the motion: eight moments of one take, read left to right and down (Buy, Sell, the dividend, Sell, Buy), each a triple of M1, M2 and M3 from the left](renders/w44s3.jpeg); [step 4, the read-back](renders/w44s4.jpeg).

### Signed

- **When (step 1, S1).** The withholding is offered on every sell, as on the payout pair. On Buy, Reinvest, Redemption, Deposit and Withdrawal it is hidden and cleared, value and error together. An ОВДП sale, which is exempt, leaves it blank.
- **Where (step 2, A).** The amount row on a sell stays [Units][Amount], 81 with the «Σ / 1» well. The withholding takes a row of its own under it, across both columns: the 16 label row and the 36 field at r9 on the F2 fill, 10 below the amount row.
- **The field is the payout's own.** Label «Утримано податку, ₴» / "Tax withheld, ₴", placeholder «65,44» / "65.44", and the payout's three refusals. A withholding at or above the amount takes the `neg` edge and «Утриманий податок має бути меншим за суму.» / "The withholding has to be smaller than the amount." under the field, 12/16 in `neg`, and nothing is written.
- **Motion (step 3, M1).** The owner ruled for the form's existing approach: `Reveal` as its other conditional fields use it, a fade and an 8 px slide over 300 ms with no height fold, so the note and the button move in one step. Sell → payout: the units fade out in place, and when their exit ends the amount moves to column one and the withholding up into column two of the amount row, in one step. Payout → Sell: the units fade in at once in column one, the amount moves to column two and the withholding down to its own row, in one step. Nothing glides. The global reduced-motion kill-switch makes all of it instant.
- **The read-back (step 4, R1).** Held as on a payout: «−58,65 ₴ · після податку 5 441,35 ₴» / "−₴58.65 · net of tax ₴5,441.35", mono 12/16 in `muted`, under the record's figures and above the note. It costs the record one line, as on a payout. At 360 it holds one line for this sale in both languages; for a 1 250 000,00 sale with 23 000,00 withheld it wraps to a second line in Ukrainian and in English's «net of tax».
- **Tokens.** `ink`, `muted`, `neg`, `field-border`, `page`, and the focus ring's `accent`. No new token.

### Rejected

- **Step 1.**
  - S2, the field behind a «+ Утриманий податок» line: a press on every taxed fund sale, and the only control of its kind in the form.
  - S3, the field on a fund's sell only: the form would encode tax law the model does not, and an asset carries no kind to read it from.
- **Step 2.**
  - B, the field at half width under the amount, and D, under the units: each leaves a hole beside it.
  - C, [Amount][Withholding] first with the units below: Buy → Sell, the commoner switch, would rebuild the whole row, and the units would follow the amount.
- **Step 3.**
  - M2, the row folding its height: the owner kept the form's existing approach.
  - M3, the fold plus a glide on Sell ↔ payout: the amount and the withholding cross paths through the fading units.
- **Step 4.**
  - R2 «після оподаткування» / "after tax": it wraps a four-figure sale at 360, and it would be a second word for the sum the dictionary calls «після податку».
  - R3 «зараховано» / "credited": the line stops saying the figure is net of tax, and a payout's net is credited too.

### Settled by research

- **No three fields in one row.** NN/g allows a shared row only for "short and/or logically related fields such as City, State, and Zip". Baymard allows 2–3 per line only "when they logically belonged to the same single entity". Units, an amount and a tax are three quantities.
- **A tax field on every sell.** Portfolio Performance's sell dialog shows "- Taxes" on every sell (`SecurityTransactionDialog.java`), and Wealthfolio's sell form keeps "Tax" in its grid (`sell-form.tsx`). Ghostfolio, Sharesight and Quicken have no tax on a sell. None of them gates the field by asset.
- **Revealed fields are a change of content.** WCAG 2.2's *On Input* Understanding page: "If the user selects the meeting option, additional fields are displayed on the page… the basic context remains for the user", so focus stays where it is.
- **The read-back's word.** Inzhur calls the net figure «після оподаткування» and the tax «утримано». The app's dictionary already calls that sum «після податку» (`tables.md` § Перенесено), so a sell keeps the payout's word.

### Implementation checks

- #813:
  - `takesWithholding` covers the sell (`carriesWithholding`), and the withholding cell spans both columns while the units are shown.
  - The lines that say a withholding is a payout's alone are rewritten:
    - `TransactionPanel.tsx`: `takesWithholding`'s "belongs only to a distribution" comment, the "row is always full" comment's shapes, and the "a deduction on two" comment beside the cell;
    - `navigation-map.md` /transactions: the type select's "a field on the payout it was taken from", the «Утримано податку, ₴» bullet's "on the payout pair only", and the three shapes, which gain the sell's fourth: [Units][Amount], then the withholding's row.
  - No new string: the label, the placeholder and the refusals are the payout's. `withheldAndNet` serves the sell's read-back unchanged. (#813 adds the per-unit refusal's string: `navigation-map.md` /transactions, «Утримано податку, ₴».)
  - Measured on the renders, for `navigation-map.md`: the sell form is 402 at 1280 and 406 at 360 (329 and 333 without the row), and 415 and 419 with the refusal. A taxed sell's record is 54 at 1280 and 78 at 360.
  - In the chrome-devtools MCP at 1280 and 360, both themes: the sell form matches the renders, a refused withholding writes nothing, and a taxed sell's record reads its line back.
- **Not drawn, left to #813 to ask:** the refusal in per-unit («1») mode. The bound reads the total (`packages/core/src/schemas.ts`), while the sentence names «суму» and the field beside it reads «За одиницю, ₴». Every render is in «Σ» mode. (Answered on #813: `navigation-map.md` /transactions, «Утримано податку, ₴».)

## Wave 47: a gift shows its value where the amount stood

Brief on #895. A gift brings units in with no price, and the build values it at the latest price on or before its day (#894). The transaction form leaves the type out of its list. Five steps settled the form and the ledger row on the live screen. #896 builds both; the ledger's half is in [tables.md](tables.md#wave-47-a-gifts-row-and-its-delete-question).

It overturns no signed line. A gift is the first type with no amount, so the amount cell, on every type today, gains an exit.

### Renders

A gift filled in and one refused for its missing units, at 1280 and 360, dark and light.

![A gift filled in and one refused, at 1280 and 360, dark and light](renders/w47f1.jpeg)

The type list open, at 1280 and 360, dark and light.

![The type list with the gift after the reinvest, at 1280 and 360, dark and light](renders/w47f2.jpeg)

A day with no price, at rest and with the hint open, at 1280 and 360, dark and light.

![A gift on a day with no price, at rest and with its hint open, at 1280 and 360, dark and light](renders/w47f3.jpeg)

English: the form, the hint, the ledger and its question, dark at 1280 and light at 360.

![The form, the hint, the ledger and its question in English](renders/w47f5.jpeg)

The rounds: [step 1, the place in the list](renders/w47s1.jpeg); [step 2, the fields](renders/w47s2.jpeg); step 3, a day with no price, its [first round](renders/w47s3.jpeg), its [second](renders/w47s3b.jpeg) and [the hint's wording](renders/w47s3c.jpeg); [step 4, the motion: six moments, Buy → gift above and gift → Buy below, each a pair with M1 on the left](renders/w47s4.jpeg).

### Signed

- **Place (step 1, P2).** «Подарунок» / "Gift" stands after «Реінвестиція» and before «Погашення». The first seven types keep their places.
- **Fields (step 2, F4).** Date, type, asset, then [Units][Value], then the note. Units keep the column they have on a Buy. The amount, its «Σ / 1» well and the withholding are hidden and cleared, values and errors together.
- **The value.** Label «Вартість на дату» / "Value on the date", 12/16 in `muted`. Under it the figure is plain text, with no field and no edge: mono body in `ink`, centred on the 36 line of the units field, in ₴ with kopecks: «383,56 ₴» / "₴383.56". It follows the date, the asset and the units as they change. With no asset or no valid units it reads «—», whether or not the day has a price.
- **The refusal.** The units' own, as on a Buy: the `neg` edge and «Введіть кількість одиниць.» / "Enter the number of units." under the field. The value reads «—» beside it.
- **A day with no price (step 3, H2 with the owner's icon).** The value's place reads «немає ціни» / "no price" in Manrope body, `muted`, then a 14 px `Info` glyph in `info`, 6 apart. The owner asked for a short line with the text on hover, and for the info icon instead of the warning triangle. The gift can still be saved. An asset created in the same form with no Inzhur link reads the same. A linked one reads «—»: the archive may price it, and the form cannot know before it is saved.
- **Its hint.** «На цю дату немає ціни. Збережіть подарунок, а потім запишіть котирування на 15.01.2026.» / "No price by this date. Save the gift, then record a quote for 15 Jan 2026.", with the gift's own date. The gift goes first: a quote for a day with no units held is dropped.
  - It opens on hover after 300 ms, on keyboard focus at once, and on a tap, where there is no hover. A second tap, Escape or leaving closes it.
  - The whole value cell is the trigger, 36 high and as wide as its column, with the 44 hit area below md.
  - It wears the rail tooltip's surface (r8, a `field-border` edge, `card`, 12 / 16 at 500, padding 6 / 10), wraps at 240, and stands above the cell, overlapping it by 2, with its right edge on the fields' right edge.
- **Motion (step 4, M1).** The owner ruled for the form's existing approach, as in wave 44: `Reveal`'s fade and 8 px slide over 300 ms with no height fold. Buy → gift: the amount fades out in place while the value fades in on a row of its own below; when the exit ends the value moves up into column two in one step. Gift → Buy: the value moves down to its own row and fades out while the amount fades in in column two; when the exit ends that row goes in one step. While both stand the form is 73 taller. Every other type follows the same rule: what the new type brings fades in, what it lacks fades out, and the cells take their places in one step when the exits end. A field both types have stays, and the asset enters only from a deposit or a withdrawal. The global reduced-motion kill-switch makes all of it instant.
- **Tokens.** `ink`, `muted`, `neg`, `info`, `card`, `field-border`, `page`, and the focus ring's `accent`. No new token.

### Rejected

- **Step 1.**
  - P1, after «Купівля» and «Продаж»: a rare type would stand third and push «Поповнення» and the rest down.
  - P3, last: it stands after «Погашення», which it has nothing to do with.
- **Step 2.**
  - F1, the units alone across the row: nothing says where the amount went.
  - F2, a fixed line «Вартість — за котируванням на дату подарунка.» under the units: it explains the value without showing it, and the form grows by 13.
  - F3, the computed value in a line under the units: the same figure, smaller, 13 taller.
- **Step 3.**
  - First round: N1, «—» alone, gives no reason. N2, «—» and the hint's text as a line under the row, makes the form 29 taller. N3, «немає ціни» alone, gives no way to mend it.
  - Second round, drawn with the `warn` triangle and the first wording: H1, «—» and the glyph, keeps the reason inside the hint. H3, «—» with the hint and no glyph, shows no sign that a hint exists.
  - The hint's first wording, «Запишіть котирування на 15.01.2026, і вартість з’явиться.»: followed before the gift is saved, it stores nothing when the gift is the asset's first. K2, the signed wording with «, і вартість з’явиться» kept: a line taller for a result the user can see.
- **Step 4.** M2, the amount and the value fading through each other in column two, with no extra height: the owner kept the form's existing approach.

### Settled by research

- **No price is asked for.** TradingView's Reward asks for none: "Reward transactions add assets to your portfolio at zero cost — for example, gifted shares or employer stock rewards." Navexa records a gift as a buy at "the market value per share on that date", which is the figure this form computes.
- **The list groups by relation.** Microsoft's drop-down guideline: "Sort list items in a logical order, such as grouping highly related options together, placing most common options first, or using alphabetical order." It asks for the alphabet only at 12 items or more; this list has nine.
- **The value is text, not a disabled field.** The NSW Design System: "Render fields only when users can edit them, and present read-only information as plain text." Ghostfolio's form shows its computed total as a value beside its inputs.
- **The reason stays outside the hint.** NN/g: "Don’t use tooltips for information that is vital to task completion", and tooltips "are not normally available on touchscreens". So «немає ціни» is always readable and a tap opens the rest.
- **The hint's behaviour.** WCAG 2.2's 1.4.13 asks that content shown on hover or focus be dismissible, hoverable and persistent.

### Implementation checks

- #896:
  - **The API gains the price.** `GET /view/day`'s answer (`DayQuotes`) carries positions' values and no unit price. It gains each asset's price on or before the day, from either source, as `valuedGifts` reads it. An asset with none has no entry, which is «немає ціни». `/view`'s `today` is the same type and serves the form's default date, so it gains the price too.
  - **The archive read widens with it.** `archiveSpan` (`packages/core/src/view/serve.ts`) starts 7 days before the first stored row and is empty on an empty ledger. For a first gift, or one dated before that window, a linked asset would read «немає ціни» and show a value once saved. The span must also cover the day asked for and the lookback before it.
  - **A failed or pending read never reaches the typed form.** `useDayQuotes` throws a failed first read to the screen's boundary, which would take the form with it. While the day is read, or if the read fails, the value is «—», never «немає ціни».
  - **The leaving value holds its figure.** In the step 4 stills it drops to «—» as it leaves; that is the harness's, not the design's.
  - **`Tooltip.tsx` does not do this today.** It is one line (`whitespace-nowrap`), its text is `aria-hidden`, and Radix ignores a touch pointer and closes on a press. This hint wraps, is the cell's description, and opens on a tap.
  - `TYPE_ORDER` in `TransactionPanel.tsx` gains the gift. The amount cell, a plain `div`, gains a `Reveal`.
  - Measured on the renders, for `navigation-map.md`: the gift form is 311 at 1280 and 315 at 360 (a Buy is 329 and 333), with or without a price, and 340 and 344 refused. Mid-change it is 384 from a gift to a deposit, 402 back, and 475 from a payout or a sell. The hint is 240 × 61, 45 in English. The list of nine fits at 1280 × 900 and at 360 × 800.
  - In the chrome-devtools MCP at 1280 and 360, both themes: the form matches the renders, and the hint opens by pointer, by keyboard and by tap.

## Перенесено

Rules that no code, test or decision records: of the re-authentication and deletion dialogs on /profile, the asset and transaction forms and their field edges, Settings with its appearance, its Data card with the import's drop zone, and the import dialog, and the targets on /allocation.

- **No extend control.** The window is a security limit, which WCAG 2.2.1's essential exception covers, and confirming again is the extension.
- **The panel's height follows its content at once,** with no height transition: an exception to *Interaction rules*, so the panel's top and each step's row stand still.
  - *Overturned by wave 41 for the password step's widget: its slot opens with its height over 300 ms ([signed-out.md](signed-out.md#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session)).*
- **The time left is replaced in place,** with no motion of its own: an exception to *Interaction rules*, since it changes on a clock, not on an interaction.
- **No emailed code** as a way to confirm.
- **No toast for a refusal.** The sentence stands next to its source.
- **No radios or option blocks for the deletion's timing.** The button pressed is the timing, so nothing is chosen in advance.
- **The deletion is confirmed in a dialog,** never on a separate page.
- **The body's link to Settings is enough for the copy,** so no «Спершу завантажте копію» button stands beside it.
- **A deletion that stopped part way leaves no marker.** Closed after a failure, /profile is as it stands, and the same trigger asks again.
- **No mailed reminder before the purge.**
- **The asset form's motion.** A field's error line fades and slides in over 220 ms, and a field's hover edge changes over 150 ms. A conditional group (the fixed-coupon fields the yield type shows, the Inzhur group its switch shows) reveals with its height as well as the fade and slide, 300 ms soft, and hides the same way.
- **The Inzhur picker and the manual field swap by a crossfade with a height change,** over 220 ms.
- **The 1.10× band between a field's edges binds its resting edges only:** the error edge and the hover may stand above it, since an error and a pointer's response should outrank a resting edge.
- **A "new asset" cue on the trigger, if one is wanted, comes back dashed, never as a heavier stroke:** a dash is how a field says "proposed".
- **The note takes no character counter.** It would be furniture for a bound the field refuses at by a sentence, and the only character counter in the app.
- **The note's refusal reads «Нотатка — не більше 100 символів.»**
- **Automation has no switch for fetching quotes.** A fetch only ever starts from its button, so there is nothing to turn off.
- **Automation's sub-rows reveal and collapse with their height** as well as the fade and slide, 300 ms soft. The lead time's error fades and slides in over 220 ms.
- **The erase's typed confirmation in Settings shows no error while it is unarmed.** A word not yet typed out is a step toward arming, not a mistake.
- **Changing the theme shows no toast:** the whole screen repainting is the feedback.
- **The backup button stays enabled on an empty portfolio:** an empty export is a valid export.
- **A CSV button shows no spinner,** since the file is built too quickly for one to say anything. **An empty table's button stays enabled:** a header-only file is the honest answer, and a disabled button would look like a bug.
- **No error shows at the Data card's level;** each belongs to the row that caused it, and an empty portfolio changes nothing in the card.
- **Dragging a file over the import panel never scrolls the page.**
- **The drop zone's edge is no furniture, so 3 : 1 binds it:** it has three states, two of them drawn as changes of that edge, and a pointer aims at it.
- **The drop zone's hover is judged by its edge against the surface, not by its step from rest,** so a step that narrows in one theme is accepted.
- **The import panel's motion.** The rejection line fades and slides in over 220 ms and fades out over 220 ms. A row whose content changes height animates the height with a fade over 220 ms.
- **At md and up, the import dialog is capped at `calc(100dvh - 48px)`.**
- **A problem in the import's list is inert but selectable text, with no copy button:** a person copies a line by selecting it.
- **The import diff's motion.** The rows fade and slide in over 220 ms. The warnings block reveals with its height and a fade over 300 ms.
- **The targets' error on /allocation fades and slides in over 220 ms.**
- **A plan that tracked the draft would tell a person to buy something on the strength of a number they have not committed to,** so the rebalance plan reads the saved targets.
- **While the targets are edited, each row's signed delta re-derives against the draft,** as its target tick does.
- **One verb puts a page into its edit mode and the other changes one record, and Ukrainian is the language that shows it,** so «Редагувати» and «Змінити» are never unified.
