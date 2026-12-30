# Sign-in and the signed-out pages (wave 9)

The signed-out pages (/sign-in and its steps, /apply, the refused-caller answers, the app-failure page, and privacy and terms when signed out) are the last surface in the old look: a plain page, a solid bar, a solid card. Almost everything inside the card is already ruled by the record (the sign-in surface, the bot check, password reuse, the sign-out landing and the terms step), so this wave restyles the page around it.

## Renders

These are the real pages. The address step answers a passkey challenge (the OS sheet left pending) or a password challenge, and the application is recorded. In every frame the card keeps its recorded top and nothing scrolls sideways. The bot check is the real Turnstile widget on Cloudflare's test sitekey: its red «Тільки для тестування…» strip is Cloudflare's notice for that key and does not ship.

At 1440, dark: the address step with Google on, the passkey step, the password step, /apply, the recorded application, and the page after a sign-out with Google off.

![/sign-in address step with Google on, 1440, dark](renders/w9f-address-1440-dark.jpeg)

![/sign-in passkey step, 1440, dark](renders/w9f-passkey-1440-dark.jpeg)

![/sign-in password step, 1440, dark](renders/w9f-password-1440-dark.jpeg)

![/apply, 1440, dark](renders/w9f-apply-1440-dark.jpeg)

![/apply with the application recorded, 1440, dark](renders/w9f-recorded-1440-dark.jpeg)

![/sign-in after a sign-out with Google off, 1440, dark](renders/w9f-noteNoGoogle-1440-dark.jpeg)

At 1440, light: the same five states.

![/sign-in address step with Google on, 1440, light](renders/w9f-address-1440-light.jpeg)

![/sign-in passkey step, 1440, light](renders/w9f-passkey-1440-light.jpeg)

![/sign-in password step, 1440, light](renders/w9f-password-1440-light.jpeg)

![/apply, 1440, light](renders/w9f-apply-1440-light.jpeg)

![/apply with the application recorded, 1440, light](renders/w9f-recorded-1440-light.jpeg)

At 360, dark: the same five states and the page after a sign-out with Google off.

![/sign-in address step with Google on, 360, dark](renders/w9f-address-360-dark.jpeg)

![/sign-in passkey step, 360, dark](renders/w9f-passkey-360-dark.jpeg)

![/sign-in password step, 360, dark](renders/w9f-password-360-dark.jpeg)

![/apply, 360, dark](renders/w9f-apply-360-dark.jpeg)

![/apply with the application recorded, 360, dark](renders/w9f-recorded-360-dark.jpeg)

![/sign-in after a sign-out with Google off, 360, dark](renders/w9f-noteNoGoogle-360-dark.jpeg)

At 360, light: the same five states.

![/sign-in address step with Google on, 360, light](renders/w9f-address-360-light.jpeg)

![/sign-in passkey step, 360, light](renders/w9f-passkey-360-light.jpeg)

![/sign-in password step, 360, light](renders/w9f-password-360-light.jpeg)

![/apply, 360, light](renders/w9f-apply-360-light.jpeg)

![/apply with the application recorded, 360, light](renders/w9f-recorded-360-light.jpeg)

## Signed

- **Held from the record.**
  - A bar with the mark and the language control over one top-anchored card, with the legal links under it.
    - *Amended by wave 39: the links line carries the version at its end ([Wave 39](#wave-39-the-version-under-the-card)).*
  - The card at 440 / 336, padding 28 / 22, r24, top 64 / 16.
  - Every step's content and copy.
    - *Amended by wave 40: the passkey offer gains a box under «Не зараз» ([Wave 40](#wave-40-a-box-that-stops-the-passkey-offer)).*
    - *Overturned by wave 51: the box goes, and a line stands in its place ([Wave 51](#wave-51-the-passkey-offer-is-made-once-and-its-box-goes)).*
    - *Amended by wave 41: the password step has no widget while it holds the address step's session ([Wave 41](#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session)).*
    - *Amended by wave 58: «Забули пароль?» under «Увійти», and two steps that reset the password ([Wave 58](#wave-58-a-forgotten-password)).*
  - "No refusal sentence moves its button".
    - *Overturned by wave 41 for the password step: once it holds no session, the widget enters above «Увійти», which moves down ([Wave 41](#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session)).*
    - *Narrowed by wave 58: on the reset's code step, a wrong code's sentence or the refused rule can take a second line and move «Зберегти пароль» down by it ([Wave 58](#wave-58-a-forgotten-password)).*
  - Google's button in Google's own colours.
  - No theme control on the bar.
- **Page (P2).** The signed wave-1 glow behind everything: the asset hues at their caps (dark ≤ 20 %, light × 0.7), scaled to the viewport, and down at 360. The shell's `bg-page` stays underneath. The first screen anyone sees now matches the app behind it.
  - *Overturned in light by wave 15: each light glow hue sits at its own cap (B3) ([glass-light.md](glass-light.md#signed)).*
- **Card (C2).** The wave-4 glass (`card` 80 % with `blur(30px) saturate(180%)`), with bevel and sheen, as every card, the dock and the dialogs now are.
  - *Overturned in light by wave 15: the light fill is `card` 70 %, with the lit edge ([glass-light.md](glass-light.md#signed)).*
  - *Overturned by wave 26 for dialogs: they take `card` 90 % / 92 % ([open-values-shell-controls.md](open-values-shell-controls.md#signed)).*
  - Held: 440 / 336, padding 28 / 22, r24, top 64 / 16, and the legal links under it.
    - *Amended by wave 39: the links line carries the version at its end ([Wave 39](#wave-39-the-version-under-the-card)).*
  - Turnstile and Google's button keep their own opaque fills, in their makers' colours.
  - The glass edge is drawn inset. Drawn as an outer border, it moves «Продовжити» at 360, and the record says the button never moves.
  - Over the calm glow the card reads as a tint more than glass (wave 4's finding).
- **Bar (B2).** 57 px, the wave-4/5 glass (`card` 80 % with `blur(30px) saturate(180%)`) with its hairline bottom, the same material as the portfolio's 360 bar. Its contents are held: the mark 22, «quirenote», the language control; no theme control. Only the fill and the edge change.
  - *Overturned in light by wave 15: the light fill is `card` 70 % ([glass-light.md](glass-light.md#signed)). By wave 24: the mark is a 28 plate at r7 with the «q» at 15 ([brand.md](brand.md#signed)).*
  - *Overturned by the owner on #885: the bar is dissolved into the page, as the signed-in bar is ([Implementation amendment](#implementation-amendment-the-dissolved-bar-885)).*
  - *Amended by wave 37 on /privacy and /terms: the plate and «quirenote» are one link to `/` ([legal.md](legal.md#wave-37-the-way-home-and-the-contents-arrow)).*
- **Contents.** Unchanged: every step, sentence and slot as the record has them. Fields already take the page fill (wave 8's F2).
  - *Amended by wave 40: the passkey offer gains a box under «Не зараз» ([Wave 40](#wave-40-a-box-that-stops-the-passkey-offer)).*
  - *Overturned by wave 51: the box goes, and a line stands in its place ([Wave 51](#wave-51-the-passkey-offer-is-made-once-and-its-box-goes)).*
  - *Amended by wave 41: the password step's slot is there only while the step holds no session ([Wave 41](#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session)).*
  - *Amended by wave 58: «Забули пароль?» under «Увійти», and two steps that reset the password ([Wave 58](#wave-58-a-forgotten-password)).*

## Rejected

- **P1, today's plain page** (the page colour, nothing behind the card): the one screen that does not look like the signed app.
- **P3, a split page with a brand panel** (the mark at 96 px and the wordmark at 44 px in the body face, beside the card): two lockups on one screen, though the record keeps the mark in the bar, and the panel says nothing the bar doesn't.
- **C1, today's solid card:** the one card left outside the glass language.
- **C3, bevel and sheen on an opaque card** (no backdrop filter): a third material, glass-looking but not glass.
- **B1, today's solid bar with a hairline** (the page fill): over the glow it reads as a dark band, a solid band across the top of a glass page.
- **B3, a bare bar** (the mark and the language control on the glow, no fill, no hairline): if the page scrolls (a long apply page at 360), the card slides under bare controls.
  - *Overturned by the owner on #885: the bar is not sticky and scrolls away with the page, so nothing slides under it ([Implementation amendment](#implementation-amendment-the-dissolved-bar-885)).*

## Settled by research

- **A finance app may put everything behind sign-in.** NN/g: "highly personal (such as email or banking apps) are justified in raising login walls".
- **Centred card or split page** is a style choice: no source takes a position on it, and at 360 it is one column either way.
- **The glass bar** follows wave 5 (B2 + B3 for the 360 bar); **the glass card** follows waves 2/4/8; **the glow** is the signed wave-1 backdrop.
  - *Overturned for the bar by #885: the 360 bar it followed is dissolved (#722), and this bar follows it there ([Implementation amendment](#implementation-amendment-the-dissolved-bar-885)).*

## Implementation checks

- `SignedOutShell.tsx` draws today's page, bar and card.
- `boundaries.test.ts`: AppFailure in the signed-out bar.
- `privacy-ways-in` and `terms-ways-in`: the links under the card.
- No test pins the shell's background or the bar's fill today. `language-holders`, `sign-out-landing` and `field-border` are unaffected.

## Not drawn

The same shell serves these, not drawn here:

- the refused-caller answers;
- the app-failure page;
- /auth/callback;
- privacy and terms when signed out.

## Implementation amendment: the dissolved bar (#885)

The owner's ruling on #885: "unify page header. For example sign-out page hase glass header while the rest of the app has it disolved". One answer was given in its implementation.

- **The form.** The bar takes the signed-in bar's form, wave 29's J2 as #722 drew it below md ([mobile-bar-and-sheet.md](mobile-bar-and-sheet.md#implementation-amendment-the-dissolved-bar-722)): no fill, no blur, no edge and not sticky. It is a 56 px row under the top safe area, padded 0 36 from md and 0 12 below, on every page this shell serves. B2's reason, "the same material as the portfolio's 360 bar", now points here. NN/g's *Consistency and standards* asks for "the same patterns everywhere inside the system".
- **What holds.** The 28 plate lockup on the left, the language control on the right, no theme control. The card stays 64 below the bar from md and 16 below it, so with the hairline gone it rises 1 px.
- **Why B3's rejection does not apply.** It described a bar that stays put while the card slides under it. This bar is in the page's flow and scrolls away with it, as the signed-in bar does.
- **The language control's unselected label is `ink`, in this bar alone.** `muted` on the well falls under 4.5 : 1 over a light glow peak, where the band had held it above. An unselected option is operable, and WCAG 1.4.3 exempts only components "not currently operable". So the label takes `ink`, as Material 3 labels an unselected segment `onSurface`. Elsewhere the control keeps D2's `muted`, which clears on glass and on cards ([controls.md](controls.md#signed)). The knob and the 700 weight still mark the selection.
- **Contrast.** On the bare page and every glow peak, `signed-out-shell.test.ts` pins these readings, light and dark:
  - the wordmark at 4.5 : 1;
  - the plate at 3 : 1;
  - the unselected segment on its well at 4.5 : 1;
  - the selected segment on its knob at 4.5 : 1.
- **Retired.** `glass-band`, whose only wearer was this bar ([rail-and-account-foot.md](rail-and-account-foot.md#wave-29-the-floating-rail) foresaw it).

## Wave 39: the version under the card

Brief #903. The links line under the card gains the version, in the one recipe wave 39 signed for every screen. The whole wave, its research and its rejected options are in [rail-and-account-foot.md](rail-and-account-foot.md#wave-39-the-legal-links-and-the-version-while-the-rail-is-collapsed). It amends the record's "the legal links under it" in *Signed* (both lines point here).

### Renders

/sign-in at 1280 and 360, dark and light.

![/sign-in at 1280 and 360, dark and light, the version on the links line](renders/w39f2.jpeg)

### Signed

- **The line (wave 39's step 2, A3).** The links line under the card becomes «Конфіденційність» · «Умови» · `v` + the `package.json` version, one centred line at 12 / 16 in `muted`, the links underlined at offset 2, `ink` on hover, the «·» separators 8 from each side.
  - *Amended by wave 49: «Про Quirenote» stands first, and at 320 the line takes a second line in Ukrainian ([about.md](about.md#signed)).*
- **What holds.** It stays 16 under the card, on every page of this shell: /sign-in and its steps, /apply, /auth/callback, /privacy, /terms, a refused caller's answer, the terms step and the app failure. Under an answer the links keep their new tab and its spoken note. Below md each link keeps its 44 hit area.
- **The version is text, not a link.**

### Implementation checks

- #627:
  - `privacy-ways-in` and `terms-ways-in` keep their links under the card; a test reads the version on every page of the shell against `package.json`.
  - The line is `muted`, which `glow.test.ts` already pins on every bare-page plane.
  - In the chrome-devtools MCP, at 1280 and 360, both themes: one line under the card, no horizontal scroll at 360.

## Wave 40: a box that stops the passkey offer

*Overturned by wave 51: the box and its setting go, and the offer is made once in a browser ([Wave 51](#wave-51-the-passkey-offer-is-made-once-and-its-box-goes)).*

Brief #459 (on the issue, with its amendment). The passkey offer follows every password sign-in while the account has no passkey, and «Не зараз» was remembered nowhere. The owner asked for a «Більше не питати» box on that step, owned by the account. The way back is «Створити ключ доступу» on `/profile`, which this wave draws in [rail-and-account-foot.md](rail-and-account-foot.md#wave-40-creating-a-passkey-on-profile). Three steps settled the box, drawn on the live offer step. Its step 4, a `/profile` switch, was overturned by the owner after research and replaced by that button. #460 builds the box.

It amends *Signed*'s "Every step's content and copy" and *Contents*, which both point here. Nothing else on the step changes: the title, the lead, both buttons and the outcome sentence stay as built.

### Renders

The offer at 1280, unchecked and checked in both themes, the outcome sentence shown under a checked box, and English.

![The passkey offer at 1280: dark and light, unchecked and checked, the outcome shown, and English](renders/w40f1.jpeg)

At 360, the same states.

![The passkey offer at 360: dark and light, unchecked and checked, the outcome shown](renders/w40f2.jpeg)

The rounds: [step 1, the place](renders/w40s1.jpeg); [step 2, the label](renders/w40s2.jpeg); [step 3, while «Створити ключ доступу» is busy](renders/w40s3.jpeg).

### Signed

- **Where (step 1, P1).** The box stands on its own row 12 under «Не зараз», left-aligned, with the outcome sentence under it. The buttons keep their place and their 10 gap.
- **The box.** K2 as built: 16 at r4, a 1 px `field-border` edge on `page`, and on, an `accent` fill and edge with a 10 `accent-fg` check (`controls-and-overlays.md`). It is unchecked on every arrival.
- **The label (step 2, A3).** «Більше не питати» / "Don't ask again", 12 / 16 in `ink`, 8 right of the box. It is the row's `<label>`, so a press anywhere on the row toggles the box.
- **Hit area.**
  - Below md the row is 44 tall, the label centred on the box.
  - From md the row is the label's own line, and WCAG 2.5.8's spacing exception holds: a 24 circle on the row clears «Не зараз».
- **While «Створити ключ доступу» is busy (step 3, B1).** The box stays live, as «Не зараз» does: it qualifies that button, and a dismissal is never disabled.
- **What it does.** The box is read only on «Не зараз»; «Створити ключ доступу» ignores it, since a created passkey ends the offer anyway. Its setting belongs to the account (#458).
- **Nothing moves.** Measured at 1280 and 360: checking the box, and the outcome sentence arriving, move neither button nor the box.
- **Motion.** None new: K2's `transition-control` and the check's fade; the sentence's 200 ms fade.

### Rejected

- **Step 1.**
  - P2, between the buttons (Auth0's minimal sample): «Не зараз» moves down a row, and the record's 10 gap between the buttons splits in two.
  - P3, under the lead above both buttons (Auth0's hosted screen): both buttons move down, and the box reads as a condition of «Створити ключ доступу» too.
- **Step 2.** A1, 13 body in `ink`: as loud as «Не зараз», which it qualifies. A2, 12 / 16 in `muted`: an operable control named in the secondary-text colour.
- **Step 3.** B2, aria-disabled at 70 % while busy: «Не зараз» stays pressable, so a person deciding at that moment could not tick the box first.
- **The `/profile` switch (step 4), overturned by the owner.** Of 19 products whose passkey-prompt dismissal is documented, none uses a settings-only control, and the switch did not let anyone create a passkey. The button replaces it ([rail-and-account-foot.md](rail-and-account-foot.md#wave-40-creating-a-passkey-on-profile)).

### Settled by research

- **A box, in the command area, unchecked.** Microsoft's dialog guideline: "A command area for commit buttons, including a Cancel button, and optional More options and Don't show this <item> again controls"; "Don't select the option by default". Apple's NSAlert suppression box is "unselected" by default. GOV.UK: "Do not pre-select checkbox options".
- **Under the buttons.** Apple's `showsSuppressionButton` figure and Microsoft's task dialog figure both put the box on its own left-aligned row under the commit buttons.
- **A negative label.** Microsoft's check boxes allow one exception, "Don't show this <item> again check boxes"; Apple's choice alert says "Do not ask again". In Ukrainian, Firefox ships «Не питати знову», KDE «Більше не питати» and Chromium «Більше не запитувати».
- **A permanent opt-out at all.** Repeated prompting with no permanent decline is nagging: the DSA's Art. 25(3)(b), "repeatedly requesting that the recipient of the service make a choice where that choice has already been made", and the EDPB's "Continuous prompting". Where products offer one, it sits on the prompt (Auth0, FusionAuth, GitHub).
- **A visible `<label>` bound to the box** (WCAG 3.3.2, H44): "clicking on either the label or the control will activate the control".

### Implementation checks

- #460:
  - The box is K2's `Checkbox` inside a `<label>`, after the buttons' column and before `StepAlert`. A component test shows it unchecked on arrival, that «Не зараз» with it ticked writes the setting and without it writes nothing, and that «Створити ключ доступу» never writes it.
  - The box stays enabled while `busy`.
  - `messages.ts` gains the label in both languages; `messages.test.ts` holds the parity.
  - In the chrome-devtools MCP at 1280 and 360, both themes: nothing on the step moves when the box is checked or an outcome sentence shows.
  - `navigation-map.md` *Sign-in*, «The passkey offer» and interactions 10 and 11 (the cancelled dialog's sentence now sits under the box).
  - DECISIONS: *Auth model*'s "no «not now» is remembered", *Persistence today*'s account settings, and the API's settings paragraph ("the ten fields"); `settings-copy.ts`'s comment.
- **Ship order.** #460 ships with the `/profile` button (#908), in v2.0.4 (the owner's ruling), so the box never ships before the way to a passkey.

## Wave 41: the password step takes its widget only when it holds no session

Brief #551 (on the issue). Epic #550 ruled that the password step answers the Cognito session the address step already holds, so a password sign-in solves one Turnstile, not two. This wave draws the step with that session held and without it, in `/sign-in` and in the re-authentication dialog. #552 builds it.

It amends *Signed*'s "Every step's content and copy" and *Contents*, and overturns "No refusal sentence moves its button" for this step alone; each points here. It also overturns, for this step, the reason [`bot-check.dc.html` T9](https://github.com/RomanKushyk/investment-tracker/blob/40aba902/design/extensions/bot-check.dc.html#L295-L298) gave against a widget shown only when needed, "the button drops 65 under a resting pointer". T9's refusal of Turnstile's interaction-only appearance stands: the widget is always visible whenever it is mounted. It overturns `forms-and-dialogs.md`'s "The panel's height follows its content at once" for this entry too. The retired sheet takes no pointer, since `design/` is gone from the tree.

### Renders

Sign-in at 1280: held, refused and the expired press, dark and light, and English.

![Sign-in at 1280: held, refused and the expired press, dark and light, and English](renders/w41f1.jpeg)

Sign-in at 360, the same states.

![Sign-in at 360: held, refused and the expired press, dark and light](renders/w41f2.jpeg)

«Підтвердьте, що це ви» at 1280 and at 360, the same states.

![The re-authentication dialog at 1280: held, refused and the expired press, dark and light](renders/w41f3.jpeg)

![The re-authentication dialog at 360: held, refused and the expired press, dark and light](renders/w41f4.jpeg)

The widget is Cloudflare's always-pass test key; its red «Тільки для тестування…» strip comes with that key and does not ship.

The rounds: step 1, the place, [at 1280](renders/w41s1-1280.jpeg) and [at 360](renders/w41s1-360.jpeg); step 2, [the expired press](renders/w41s2.jpeg); step 3, [the dialog](renders/w41s3.jpeg). Steps 2 and 3 were drawn on C, step 1's first pick, then [redrawn on A](renders/w41s2a.jpeg) when the owner changed step 1. Step 4, [the entry's motion](renders/w41s4.jpeg).

### Signed

- **While the session is held.** The step has no widget and no slot: «Увійти» keeps its 8 under the field's line. A press answers the held session and sends no `/auth/start`.
- **Once no session is held (step 1, A).** The widget enters the record's slot between the field and «Увійти»: the 65 block at the field's width, 300 at minimum. «Увійти» and anything under it move down by the slot. The step holds no session:
  - after a refused password, since a session answers once;
  - after a press finds the held session expired;
  - on arrival from the passkey step through «Увійти з паролем», when Cognito will not answer `SELECT_CHALLENGE` on a `WEB_AUTHN` session (#552's measurement). It then stands as the refused frame without the sentence, the widget already in its slot, with no entry motion. When Cognito will answer, the step arrives as the held frame.
- **The refused password.** The record's sentence under «Увійти», the typed password kept, and the widget entering its slot. Each answer resets the widget, as today.
- **The expired press (step 2, E1).** The press keeps waiting: «Входимо…» holds at 70 %, the widget enters its slot, and its token sends a fresh start. No new copy. A person who typed the right password signs in with that one press (WCAG 2.2.5).
- **A press before the token** waits, as the step's press does today (*Auth model*). The bot check's own sentences and their places are unchanged.
- **The re-authentication dialog (step 3).** The same rule in «Підтвердьте, що це ви»: no slot while held, and once none is held the widget enters the body's slot between the field and the button row, which moves down by the slot. The sentence stays under the buttons.
- **Motion (step 4, M2).** The slot opens from 0 to 65 with the widget's fade, together over 300 ms on `ease-soft`, so «Увійти» slides down rather than jumping. Reduced motion makes it instant (the global kill-switch). Nothing else animates on its own: what sits below the slot rides with it.
- **Colour.** Nothing new is drawn: the slot, the widget, the buttons and the sentence are the shipped ones.
- **Unchanged.** The address step's widget, the passkey retry's and `/apply`'s stay as built, so every application solves a check before it is sent. The first sign-in's «Встановіть пароль» answers the challenge the password step won and takes none, so a sign-in still solves exactly one check.
- **Why A, against T9 and *Interaction rules*.** T9 refused a widget shown only when needed because "the button drops 65 under a resting pointer", and *Interaction rules* says a click target never moves under a hovering pointer. The owner picked A over C (under «Увійти», nothing moving) after seeing both. The widget then stands where every product with a visible check puts it, between the field and the action, and where the step has always drawn it. The drop happens only once no session is held, never on the ordinary sign-in, and M2 makes it a slide.

### Rejected

- **Step 1.**
  - B, a 65 slot reserved on every password step: an unexplained gap on every ordinary sign-in.
  - C, the widget under «Увійти» and the sentence, as the passkey retry's: first picked, then replaced by A. The widget sits below the button it gates, two rows below it in the stacked dialog below md.
  - D, the step re-entering by the E2 swap: the whole card blinks after each wrong password, and the button still ends lower.
- **Step 2.**
  - E2, the press stops with «Час на вхід минув. Натисніть «Увійти» ще раз.»: a second press and new copy about a limit the person never saw.
  - E3, the widget entering when the three minutes run out: content changing on a clock while someone types, and a clock the page would have to keep.
- **Step 4.** M1, the slot opening at once with a 200 ms fade: «Увійти» jumps in one frame and a blank band shows while the widget fades.

### Settled by research

- **Between the field and the button.** Auth0's guide for custom login pages: "render the CAPTCHA below your password input and above your sign-up and login buttons", its slot hidden until the server asks for a challenge. Cloudflare's own login example and WordPress's `login_form` hook put it there too.
- **The press waits for the token.** Clerk's sign-in resolves the press on the token; Keycloak's and Wordfence's invisible checks submit from the token's callback.
- **A fresh token per attempt.** Cloudflare: tokens are single-use, and "call `turnstile.reset(widgetId)` after the request completes before allowing a retry".
- **The password is kept.** GOV.UK: "Do not clear any form fields". WCAG 2.2.5: "the user can continue the activity without loss of data after re-authenticating". Keycloak and WordPress clear the field; Clerk keeps it.
- **One check per attempt, not per screen.** NIST SP 800-63B-4 and OWASP (#550).
- **Motion.** NN/g: "the duration of most animations should be in the range of 100–500 ms", 200–300 ms for substantial changes. The app's conditional groups reveal with their height over 300 ms (`forms-and-dialogs.md` § Перенесено).

### Implementation checks

- #552:
  - `SignIn.test.tsx`: no widget and no `POST …/auth/start` while the session is held; the widget after a refused password; the expired press keeps «Входимо…» and sends one start with the new token, the password kept.
  - `profile.test.tsx`: the same three in the re-authentication dialog.
  - The slot's entry: height and opacity over 300 ms `ease-soft`, instant under reduced motion.
  - In the chrome-devtools MCP at 1280 and 360, both themes: one widget across address → password with a correct password, and the widget in its slot after a wrong one.
  - `navigation-map.md` *Sign-in* interaction 2 (the password step's slot and the button's place in both states) and */profile* item 5 (the password step).
  - DECISIONS, with the code:
    - *Auth model*'s "starts afresh" sentence and its "every `/auth/start` carries a token from the widget of the step that sends it" wording, for the password step.
    - *Interaction rules* names the exception to "A click target never moves under a hovering pointer": the password step's widget opening above «Увійти» in sign-in, and above «Підтвердити» in re-authentication, whenever the step holds no session.

## Wave 51: the passkey offer is made once, and its box goes

#968, with no brief of its own: the owner asked for Renuix's rule in place of the box, and signed the line from these renders. The offer is made once for an account in a browser, and either answer is final there. A person who wants a passkey later makes one with «Створити ключ доступу» on `/profile` (Wave 40).

It overturns [Wave 40](#wave-40-a-box-that-stops-the-passkey-offer)'s box, its label and its account setting. Wave 40's button on `/profile` stands. Nothing else on the step changes: the title, the lead, both buttons and the outcome sentence stay as built.

### Renders

At 1280, in both themes, with the outcome sentence shown, and in English.

![The passkey offer with its line at 1280: dark, light, the outcome shown, and English](renders/w51f1.jpeg)

At 360, the same states.

![The passkey offer with its line at 360: dark, light, the outcome shown, and English](renders/w51f2.jpeg)

### Signed

- **The line.** «Створити його можна й потім, у профілі.» / "You can also create one later, in your profile.", 12 / 16 in `muted`, plain text and no link.
- **Where.** In the box's place: 12 under «Не зараз», left-aligned with the title, the outcome sentence under it. One line at both widths in both languages.
- **Nothing moves.** The outcome sentence arriving moves neither button nor the line.
- **What answers the offer.** «Не зараз», or a passkey created. A cancelled or failed creation does not: the offer stays, and left unanswered it comes back at the next sign-in.

### Rejected

- «Додати його можна й потім, у профілі.», after Renuix's own sentence: both buttons the line speaks of say «Створити».
- «Запитуємо один раз. Створити ключ можна й потім, у профілі.»: longer, and it says how the app behaves where the person needs only the way back.

### Settled by research

- **A way back is named.** Google's passkey guide, on an offer left without a passkey: let the person "revisit and create a new passkey in the future, such as from the security settings".
- **Once.** Wave 40 already cites the DSA's Art. 25(3)(b) on asking again after a refusal.

### Implementation checks

- #968:
  - The line stands after the buttons' column and before `StepAlert`; no checkbox is on the step.
  - In the chrome-devtools MCP at 1280 and 360, both themes: the line's place and size, and nothing moving when an outcome sentence shows.
  - `navigation-map.md` *Sign-in*, «The passkey offer» and its interactions.
  - DECISIONS: *Auth model*, *Persistence today* and *Legal documents*' storage list.

## Wave 58: a forgotten password

Brief #957, under the epic #955: a person who forgot their password asks for a code by email, sets a new password with it, and is back at the password step with the address filled in. Six steps settled it, drawn on the live page. #959 and #960 build the relay's side, #961 the page.

It adds two steps to the card and a link to the password step, so it amends *Signed*'s "Every step's content and copy" and *Contents*. It narrows "No refusal sentence moves its button": the wrong code's sentence can take a second line, and so can the refused rule, which gives up room to its glyph. Either moves «Зберегти пароль» down by one line. Each points here. § Перенесено's "No password confirmation field" and "A refused new password keeps what was typed" bind this step too.

### Renders

The way to the code, at 1280 and at 360, dark and light: the password step at rest and refused, the passkey step, asking for the code, sending, every refusal, and asking again.

![The way to the code at 1280, dark](renders/w58f1.jpeg)

![The way to the code at 1280, light](renders/w58f3.jpeg)

![The way to the code at 360, dark](renders/w58f5.jpeg)

![The way to the code at 360, light](renders/w58f7.jpeg)

The code and the way back: the step as it opens, filled in, saving, every refusal, after sending again, and the password step once the password is changed.

![The code and the way back at 1280, dark](renders/w58f2.jpeg)

![The code and the way back at 1280, light](renders/w58f4.jpeg)

![The code and the way back at 360, dark](renders/w58f6.jpeg)

![The code and the way back at 360, light](renders/w58f8.jpeg)

In English.

![Six states in English, at 1280 in light and at 360 in dark](renders/w58f9.jpeg)

A long address at 360 and at 320.

![A long address at 360 and at 320](renders/w58f10.jpeg)

The widget is Cloudflare's always-pass test key; its red «Тільки для тестування…» strip comes with that key and does not ship.

The rounds: step 1, the link's place ([1280](renders/w58s1-1280.jpeg), [360](renders/w58s1-360.jpeg)) and [the passkey step](renders/w58s1-passkey.jpeg); step 2, asking for the code ([1280](renders/w58s2-1280.jpeg), [360](renders/w58s2-360.jpeg)); step 3, the code field ([1280](renders/w58s3-1280.jpeg), [360](renders/w58s3-360.jpeg)); step 4, the temporary password ([1280](renders/w58s4-1280.jpeg), [360](renders/w58s4-360.jpeg)); step 5, sending again ([1280](renders/w58s5-1280.jpeg), [360](renders/w58s5-360.jpeg), and [as picked](renders/w58s5-picked.jpeg)); step 6, the end ([1280](renders/w58s6-1280.jpeg), [360](renders/w58s6-360.jpeg)), a refusal's place ([1280](renders/w58s6-place-1280.jpeg), [360](renders/w58s6-place-360.jpeg)) and [what each refusal says](renders/w58s6-refusals.jpeg).

### Signed

- **Nothing says whether an address has an account.** Every step looks the same and says the same for any address, and each sentence about the email is an «якщо». The page says «лист», never which of the two emails it was: the code, or the invitation again.
- **The link (step 1, C).** «Забули пароль?» / "Forgot your password?", 13 / 18 in `accent`, underlined, 16 under «Увійти» and left-aligned with it. The passkey step has none (P1): it is there after «Увійти з паролем».
- **Asking for the code (step 2, A).** A step of its own, in this order:
  - the title, «Скиньте пароль» / "Reset your password", and the address with «Змінити»;
  - the lead, «Надішлемо лист, якщо для цієї адреси є обліковий запис.» / "We’ll send an email if this address has an account.", in `muted`;
  - the bot check, in the slot it has on every step, always there;
  - «Надіслати код» / "Send the code" in the filled `accent`, «Надсилаємо…» / "Sending…" while it is on its way. A press before the check is done waits under the same words, and the code is sent when the check passes, as on the password step;
  - 16 under it, «Згадали пароль? Увійти» / "Remembered it? Sign in", which goes back to the password step.
  - While the request is on its way the links stay live: leaving loses nothing.
- **The code and the new password are one step.** In this order:
  - the title, «Введіть код із листа» / "Enter the code from the email", and the address with «Змінити»;
  - the lead, «Якщо для цієї адреси є обліковий запис, ми надіслали на неї лист.» / "If this address has an account, we’ve sent it an email.";
  - «Код» / "Code", and its message line;
  - 8 under that line, «Новий пароль» / "New password" with the eye, the rule on screen from the start;
  - «Зберегти пароль» / "Save password" in the filled `accent`, «Зберігаємо…» / "Saving…" while it is on its way;
  - 16 under it, the two help lines, 12 apart, 13 / 18 in `muted` with their links in `accent`.
  - While the password is being saved, «Змінити» and the links under the button do nothing and stand at 70 %, as the button does. Leaving then would hide that the password changed.
- **The code field (step 3, C).** Six cells drawn over one input that covers them all.
  - A cell is 40 × 44 at r10, 8 apart, filled with `page` and edged with `field-border`, or with `neg` when the code is refused. The digit is JetBrains Mono at 17 / 22, weight 400, in `ink`. Where the card is too narrow, as at 320, the cells shrink together and keep the gap.
  - The focus ring stands on the cell the next digit goes to, on the last one when all six are filled: `focus` 2 px at offset 2 with the `card` halo.
  - The input takes digits alone. Spaces and hyphens in a pasted code are dropped.
- **The help lines.**
  - «Не прийшов код? Надіслати ще раз» / "No code yet? Send again".
  - «У листі тимчасовий пароль, а не код? Увійдіть із ним.» / "Does the email hold a temporary password, not a code? Sign in with it." (step 4, B). It is there for everybody and goes to the password step.
  - That link, and «Увійти» on the asking step, return to the password step with the session it held while that is still good, so with no bot check ([Wave 41](#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session)).
- **Sending again (step 5, the owner's own mix).**
  - For 30 seconds after each send, the first included, the first line reads «Не прийшов код? Надіслати ще раз через 28 с» / "No code yet? Send again in 28 s", counting down as plain text. The number and its unit stay on one line. Then the link takes its place, and the line keeps its height, so nothing under it moves at 320.
  - The link opens the asking step again, with a bot check of its own. The lead is «Надішлемо новий лист, якщо для цієї адреси є обліковий запис.» / "We’ll send a new email if this address has an account.", the button «Надіслати ще раз» / "Send again", and the line under it «Код уже прийшов? Введіть його» / "Has the code arrived? Enter it", which goes back to the code step. Nothing was sent, so that step is as it was left: the code, the password, the lead, and no new 30 seconds.
  - Once sent, the code step returns with the status line of a sign-out in the lead's place: «Якщо обліковий запис є, новий лист уже в дорозі.» / "If there’s an account, a new email is on its way.". The cells and the password are empty.
- **The password is changed (step 6, B).** Nobody is signed in. The password step comes at once, its field empty, with the status line above the title: «Пароль змінено. Увійдіть із новим.» / "Password changed. Sign in with the new one.". It holds no session, so the bot check stands in its slot from the start, with no entry motion ([Wave 41](#wave-41-the-password-step-takes-its-widget-only-when-it-holds-no-session)).
- **A refusal keeps what was typed,** and stands where it belongs. One about the whole step stands 12 under the button, above the lines and links (step 6, R1), on the password step too:

  | Refusal | Where | Sentence |
  |---|---|---|
  | The code left empty | under the cells, `neg` | «Введіть код.» / "Enter the code." |
  | Fewer than six digits | under the cells, `neg` | «Введіть усі шість цифр коду.» / "Enter all six digits of the code." |
  | A wrong or an expired code | under the cells, `neg` | «Код неправильний або застарів. Перевірте його чи надішліть новий.» / "The code is wrong or has expired. Check it or send a new one." |
  | The new password breaks the rule | the rule's own line, in `neg` with its glyph | the rule |
  | Equal to the current one | the rule's line | «Новий пароль має відрізнятися від поточного.» / "The new password must differ from the current one." |
  | Too many requests or too many codes | under the button | the app's «Забагато спроб. Спробуйте пізніше.» |
  | No connection, asking for the code | under the button | the app's «Не вдалося з’єднатися — перевірте мережу й спробуйте ще раз.» |
  | Any other failure, asking for the code | under the button | «Не вдалося надіслати код. Спробуйте ще раз.» / "Couldn’t send the code. Try again." |
  | The bot check refused or not loaded | under the button | its two sentences, as built |
  | Saving, with no answer or any other failure | under the button | «Не вдалося дізнатися, чи змінився пароль.» / "We couldn’t confirm the change.", then on a line of its own, 4 under it, the link «Спробуйте ввійти з новим.» / "Try signing in with the new password." |

  - The last one never says only "try again": the password may be set and the code spent. Its link goes to the password step.
  - Once it has been said, a wrong-code answer to the same code says it again, with its link: the first save may have spent the code.
  - A code left empty or too short is not sent, so it costs none of Cognito's attempts.
  - Both fields empty: the code alone is refused. A new password left empty breaks the rule.
- **Nothing new moves on its own.** The step swap and the sentences' fade are the shipped ones.

### Rejected

- **Step 1.**
  - A, beside the label «Пароль»: at 360 its hit area is cut to 34 by the field under it.
  - B, on the field's message line: its hit area covers the bottom 10 of the field.
  - P2, the link on the passkey step too: that step asks for no password.
- **Step 2.**
  - B, the code step at once, its bot check sending by itself: a stray press on the link sends an email.
  - C, one step where the fields open under the request: two buttons and a bot check on one card.
- **Step 3.**
  - A, the ordinary field: nothing says how long the code is.
  - B, a short field with wider spacing: the recommended one. The owner chose the cells.
- **Step 4.**
  - A, in the lead: everybody reads about a case few people have.
  - C, behind «Не прийшов код?»: an email did come, so nobody would look there.
- **Step 5.**
  - A, back to the asking step with no wait, and B, in place with no wait: a second press before the first email lands.
  - C, in place after 30 seconds: the bot check opens in the middle of the help lines.
- **Step 6.**
  - A, the address step with the address filled in: it asks for what the page already has.
  - C, a screen that says it is done: a press that does nothing else.
  - R2, a refusal last on the card: at 360 it stands 46 below the button on the password step and 94 on the code step.

### Settled by research

- **One message for every address.** OWASP: "Return a consistent message for both existent and non-existent accounts" ([OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)).
- **The link under the button.** Amplify, built on the same Cognito, puts it there ([Amplify](https://github.com/aws-amplify/amplify-ui/blob/main/packages/react/src/components/Authenticator/SignIn/SignIn.tsx)). Clerk's passkey card has no such link ([Clerk](https://github.com/clerk/javascript/blob/main/packages/ui/src/components/SignIn/SignInFactorOnePasskey.tsx)).
- **The code and the password in one form.** Cognito checks both in one call, and Amplify asks for both at once ([Amplify](https://github.com/aws-amplify/amplify-ui/blob/main/packages/ui/src/helpers/authenticator/formFields/defaults.ts)). On two steps a wrong code would look accepted.
- **Cells over one real input.** WCAG's F109 fails boxes that refuse a paste ([W3C](https://www.w3.org/WAI/WCAG22/Techniques/failures/F109)). Clerk draws its cells the same way ([Clerk](https://github.com/clerk/javascript/blob/main/packages/ui/src/elements/CodeControl.tsx)). GOV.UK: "Allow additional spaces, hyphens and dashes" ([GOV.UK](https://design-system.service.gov.uk/patterns/confirm-a-phone-number/)).
- **A wrong and an expired code are one sentence.** Discourse: "That code is incorrect or has expired. Request a new code and try again." ([Discourse](https://github.com/discourse/discourse/blob/main/config/locales/server.en.yml)).
- **A sentence of its own for a short code.** GOV.UK: "You’ve not entered enough numbers, the code must be 5 numbers" ([GOV.UK](https://design-system.service.gov.uk/patterns/confirm-a-phone-number/)).
- **A countdown of 30 seconds.** Clerk's resend link counts down from 30 by default, and Discourse writes "Resend code (%{count}s)" ([Discourse](https://github.com/discourse/discourse/blob/main/config/locales/client.en.yml)). No source gives a standard wait.
- **The person signs in by hand.** OWASP's sheet says not to sign them in after a reset, and Amplify goes back to sign-in.
- **An answer that never came is not a refusal.** Stripe: "you might not know whether Stripe received or executed the request" ([Stripe](https://docs.stripe.com/error-low-level)). No published sentence was found for a reset, so this one is ours.
- **Not measured: whether an older code still works after a new one is sent.** The cells are emptied for that reason.

### Implementation checks

- #961:
  - The code is one input: `inputmode="numeric"`, `autocomplete="one-time-code"`, named «Код». The cells are hidden from assistive technology. The caret, a selection and an edit in the middle of the code show in the cells.
  - The bot check on the asking step has its own action, `password-reset`, and is reset by each answer.
  - Focus: the asking step's title, and the code field on the code step. Once the password is changed, the password field. A refusal that names a field moves focus to it; any other is an alert.
  - The countdown is not read out each second. The link taking its place, and a button on its way, drop no focus.
  - The address goes with the new password for a password manager, as on the password step.
  - The link from the unconfirmed change opens the password step as after a change, without the status line.
  - The leads, the wrong code's sentence and the help lines wrap with `text-pretty`.
  - Every link's hit area is 44 high below md, and no two overlap. The unconfirmed change's link needs 12 more under it there.
  - In the chrome-devtools MCP at 1280 and 360, both themes: every state above, a pasted «482 915», the browser's own fill, the whole way by keyboard, and no sideways scroll at 320.
  - `navigation-map.md` *Sign-in*, and DECISIONS *Auth model*, whose "A press before the token waits" names the password step alone, and *Interaction rules*, whose exceptions to "A click target never moves under a hovering pointer" do not name the second line that moves «Зберегти пароль».
- #558: the MFA step's code starts from these cells.

## Перенесено

Rules of sign-in, the bot check, the first sign-in and the Google callback that no code, test or decision records.

- **The language control has no flags.** Its languages' own names, as on /settings, say what a flag would.
- **One address box for sign-in and application is refused.** It would branch on whether the address has an account and say so to anybody typing one; `/apply`'s constant answer exists to prevent that.
- **No password confirmation field.** The show toggle catches the typo a second field was for.
- **The page never compares the new password with the temporary one.** The pool's password history is the one rule; a second copy in the page could drift from it.
- **A refused new password keeps what was typed.** No refusal clears the field.
- **The app draws no edge around the bot check's frame, and owes none.** The checkbox inside it identifies the control, and WCAG 1.4.11 asks for no boundary around a control whose own content identifies it (Understanding 1.4.11, *Boundaries*).
- **The compact widget is refused.** It breaks the full-width column the fields and buttons share, and stands taller than the flexible one.
- **The card keeps its padding for the widget below md.** A narrower padding would move every auth page to fit one control.
- **No privacy line under the widget on /sign-in.** The widget carries its own «Конфіденційність» link. The privacy first layer under `/apply`'s button is the legal notice (*Legal documents*), not the widget's.
- **The passkey retry's widget slot and link fade in with its sentence,** on StepAlert's 200 ms fade.
- **The sentence on the new password's rule line fades in over 200 ms on `ease-soft`,** as the rule's own refusal does; nothing slides, since the line's height does not change.
- **The busy controls of the way in and out owe no contrast minimum at their 70 % dim.** WCAG 1.4.3 and 1.4.11 set none for an inactive component, and each is aria-disabled or disabled while it is drawn so.
- **/auth/callback is never the bar alone.** It would leave the page blank for seconds on a cold relay, with nothing saying the system is working.
- **On a sign-in's return, /auth/callback never shows the portfolio's placeholder.** A refused return would show the shell to a caller who is not signed in, then drop to /sign-in.
- **No spinner on /auth/callback.** The busy state is a word with an ellipsis.
