# The About page (wave 49)

Brief #913, on the issue; the same issue builds it. Nothing in Quirenote said what it is, who makes it, where its figures come from or how to reach that person, except the terms. `/about` says it on one public page, and its link stands first wherever the legal links already stand.

It changes these lines, each of which points here:

- the panel's foot, its legal line, in [rail-and-account-foot.md](rail-and-account-foot.md#signed);
- the legal line's recipe in [rail-and-account-foot.md](rail-and-account-foot.md#wave-39-the-legal-links-and-the-version-while-the-rail-is-collapsed), [signed-out.md](signed-out.md#wave-39-the-version-under-the-card) and [mobile-bar-and-sheet.md](mobile-bar-and-sheet.md#wave-39-the-legal-line-with-the-sheet-closed).

## Renders

The page is drawn in the live `/terms` frame. 1280, dark, light and in English:

![/about at 1280, dark, light and in English](renders/w49f1.jpeg)

360, signed out in both themes, signed in, and in English:

![/about at 360: dark, light, signed in and in English](renders/w49f2.jpeg)

Where the link stands: `/sign-in` at 360 and 320, the panel, the «Ще» sheet, and a screen's end at 360 and while the rail is collapsed:

![The link under the sign-in card, in the panel, in the «Ще» sheet and at a screen's end, dark, light and in English](renders/w49f3.jpeg)

The rounds:

1. The ways in, A to C: [dark](renders/w49s1-dark.jpeg), [light](renders/w49s1-light.jpeg).
2. The frame, A to C: [dark](renders/w49s2-dark.jpeg), [light](renders/w49s2-light.jpeg).
3. The anatomy, A to C: [dark](renders/w49s3-dark.jpeg), [light](renders/w49s3-light.jpeg).
4. The words, A to C: [dark](renders/w49s4-dark.jpeg), [light](renders/w49s4-light.jpeg). The name, D to F: [dark](renders/w49s4n-dark.jpeg), [light](renders/w49s4n-light.jpeg).

## Signed

- **The ways in (step 1, A).** «Про Quirenote» is the first link of the legal line and of the links line in the panel's and the sheet's foot, before «Конфіденційність». So it stands under every signed-out card, in both shells, and at the end of every screen the panel's foot is not beside. Where the line opens its links in a new tab, this one does too.
  - It takes the recipe of the links beside it: the type, the colour, the underline, the hover, the 44 hit area below md.
  - **The panel's «·» separators stand 5 from each side**, in both languages, where three links at 8 do not fit its 224 in Ukrainian. The sheet's and the legal line's stay at 8.
  - **At 320 the legal line takes a second line** in Ukrainian. It breaks only after a «·»; a link never breaks inside.
  - The rail takes no glyph for it, as it takes none for the legal links.
- **The frame (step 2, A).** The legal documents' card and shell ([legal.md](legal.md#signed)): 680 at md and up, 336 at 360, with the bar's lockup a link home and «До Quirenote» over the title. It has no «Зміст», no contents arrow and no date. The page is the same for every reader, signed in or not.
- **The anatomy (step 3, A; its first gap is read in [Amended](#amended)).** The title; two opening paragraphs, 12 under it and 8 apart; four sections, 28 apart, each an `<h2>` at the sub-heading role with its text 8 under it, as the documents' sections are but with no number; the version last, 28 under the sections, at the small role in `muted`.
  - The address and the documents are links in `accent`, underlined at offset 2.
  - The two documents stand one under the other, 6 apart, as «Зміст»'s entries do, with no bullets.
  - #912's support section joins as one more of the same.
    - *Built by wave 50: the fourth section, before «Документи» ([donate.md](donate.md#signed)).*
- **The name (step 4, D).** «Про Quirenote» is the link and the title. In English the link is "About" and the title "About Quirenote".
- **The words (step 4, B).**

| | Українською | English |
| --- | --- | --- |
| Opening | Quirenote — застосунок для обліку власних інвестицій. Він показує, скільки коштує ваш портфель, яка в нього дохідність і коли чекати виплат. | Quirenote is an app for keeping track of your own investments. It shows what your portfolio is worth, what it yields and when to expect payouts. |
| | Він для тих, хто тримає облігації внутрішньої державної позики, фонди Inzhur і гроші на рахунках та хоче бачити їх в одному місці. | It is for people who hold Ukrainian domestic government bonds, Inzhur funds and cash in accounts and want to see them in one place. |
| Хто його робить / Who makes it | Quirenote надає Роман Кушик, фізична особа, Україна. Я зробив його, щоб вести власний портфель ОВДП і фондів. | Quirenote is provided by Roman Kushyk, a private individual in Ukraine. I made it to keep track of my own portfolio of government bonds and funds. |
| Звідки цифри / Where the figures come from (its last sentence is overturned in [Amended](#amended)) | Quirenote рахує їх із ваших записів і двох джерел. Курс гривні до долара — офіційний курс Національного банку України. Ціни й графіки виплат для активів, пов’язаних з Inzhur, він бере з архіву, який веде сам. Якщо ви внесли свою ціну, він рахує за нею. | Quirenote computes them from your records and two sources. The hryvnia’s rate to the dollar is the National Bank of Ukraine’s official rate. Prices and payment schedules for assets linked to Inzhur come from the archive Quirenote keeps. If you entered your own price, it uses that. |
| Як зв’язатися / Get in touch | Якщо маєте питання чи щось не працює, пишіть на support@quirenote.com. | If you have a question or something does not work, write to support@quirenote.com. |
| Документи / Documents | Політика конфіденційності · Умови користування | Privacy policy · Terms of use |
| Last | Версія + the `package.json` version | Version + the `package.json` version |

- **The operator's description and the address are the terms'**, word for word, and change with them.
- **Colours, glyphs and motion:** none new.

## Amended

- **The own-price sentence**, by the owner's ruling after the code review: the last sentence under «Звідки цифри» is the terms' own, «Ціна, яку ви внесли самі на певний день, має перевагу.» / "A price you entered yourself for a day takes precedence." The signed one held for any day, and the newest price wins whichever source it is from (*Derived figures and the seed* in `docs/DECISIONS.md`). The renders show the signed one.
- **The gap under the title** is 12 from the title's own box, which keeps 4 below its line, so 16 is drawn, as in the renders.

## Rejected

- **Step 1.**
  - B, a row with a glyph under Settings in the panel and the sheet: the sheet starts to scroll at 360 × 740, and while the rail is collapsed a signed-in reader has no link on screen.
  - C, a row in the profile's «Ваші дані»: signed in, only a reader who opens the profile finds it.
- **Step 2.**
  - B, sign-in's 440 card: lines are easier to read, but the card changes width between the pages of one line.
  - C, the 680 card under a 64 logo with the version beside the title: two logos on one screen, the pair wave 9 turned down on sign-in.
- **Step 3.**
  - B, the opening over a list of names and answers: the shortest, with long answers in a narrow column, no heading under the title and no place for #912's section.
  - C, sections for the prose and a list for the address, the documents and the version: two ways of presenting on one short page, and a divider.
- **Step 4.**
  - A, the terms' own words («інформаційний інструмент»): the first sentence does not say what a reader will see.
  - C, the shortest: it hardly says who the app is for, and leaves out that the reader's own price comes first.
  - E, «Про сервіс» everywhere: the title does not name Quirenote. F, the link «Про сервіс» and the title «Про Quirenote»: two names for one thing.
  - «Про застосунок» does not fit the panel, at 5 either.
- **A link to the source code**, by the owner's ruling.

## Settled by research

- Nielsen Norman Group, *About Us*: readers "often wonder who's behind a business"; open with "1–2 short, scannable paragraphs at the top"; "Explain what you do". Readers "heavily relied on the footer as a fallback", and links need "explicit link labels".
- Mastodon's `link_footer.tsx` lists About, the privacy policy, the terms and the version on one footer; Ghostfolio links About from its footer.
- Oracle's *Alta Mobile* About pattern lists the version, the contact and the legal links, and puts the page under no other section. Actual Budget keeps its About in Settings.
- WCAG 2.2 SC 3.2.6 keeps a contact detail that repeats across pages in the same place in the order.
