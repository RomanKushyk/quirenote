# Email: the shared layout and every message

The design of every message the released app sends, in Ukrainian and English. The brief is a comment on #584; the code that builds from it is #585 (the template package), #587 (the invitation), #589 (passkey added, welcome), #989 (passkey removed), #590 (the deletion notices) and #591 (the super-admin's notices), and #592 takes its list of kinds for the legal copy.

It is drawn against the signed layout refresh, `../2026-11-05-layout-refresh/`: the wave-24 «q» plate, wave 18's faces, wave 17's primary button, wave 1's opaque card as the glass's signed fallback. It is not drawn against the app as it ships today. **The email leads with the «q»**: it carries the new mark before the app does, and *Brand* records that exception.

*Overturned by [The latest design](#the-latest-design): it is drawn against the app as it ships, and its renders replace the ones each message shows below.*

The renders below are the email HTML itself, drawn in the fallback font stack, at 600 and 360 wide, in both palettes. Every frame is Ukrainian; English is in each message's copy table. *Overturned by #988 for “Passkey removed”, which has an English frame too.* *Overturned by [The latest design](#the-latest-design) for the invitation, “Passkey added” and “Deletion scheduled”, which have English frames there.*

## Layout

| Part | Rule |
| --- | --- |
| Width | Fluid up to 600; a fixed 600 table for classic Outlook. The narrow layout below applies under 600 (`max-width: 599px`). |
| Composition | One card holds everything: the header, the message and the footer. On `page`, the card is `card` with a 1 px `hairline` edge and r20, inset 24 from the page. At 360 the card runs full-bleed with square corners (*Shape system*: a full-bleed band is square) and a `hairline` above and below. |
| Padding | 32 inside the card at 600, 16 at 360. 32 between the header and the heading at 600, 24 at 360. |
| Header | The 40 plate (r10, the «q» at 22/40 of the side) and «quirenote» at 17/600, `ink`, 10 apart. In mail the plate is a 2× PNG per theme, with `width`, `height` and `alt="Quirenote"`: the light plate by default, the dark one under `prefers-color-scheme: dark`. Clients that ignore the query (Gmail, classic Outlook) show the light plate. |
| Greeting | «Вітаємо!» / “Hello,” as its own paragraph under the heading. |
| Body | Paragraphs 16 apart. |
| Action | One primary button per message at most: `accent` fill and edge, `accent-fg` label, 44 tall, r11 = round(44 × 0.26), 24 side padding, 8 above. Classic Outlook squares its corners. Under it, always, a `muted` small line: «Або відкрийте:» / “Or open:” and the full URL as an `accent` link. |
| Credential | A `panel` box, r = round(height × 0.26), padding 16 / 20. Each row is a label (label role, 600, +.04em, `muted`) over its value: the address in the body face, the password or code in the mono stack at 22/28, 700, +.08em, `ink`. Live text, never an image. |
| Note | The “if it was not you” block: a `hairline` rule above, 16 padding, the lead in 700 and the rest in the body role. |
| Closing | «З повагою,» / “Best regards,” then «команда Quirenote» / “The Quirenote team”, 24 above, two lines. |
| Footer | Under a `hairline`, in the small role, `muted`: why the reader got the mail, and how to reach support; then «Quirenote · quirenote.com». No unsubscribe line and no postal address: these are transactional messages. |

*Header: the «q» is overturned by [wave 54](../2026-11-05-layout-refresh/brand.md#wave-54-the-clipped-coupon). The plate holds a bond and its clipped coupon, their 120 box the plate's whole side ([wave 55](../2026-11-05-layout-refresh/brand.md#wave-55-the-mark-fills-its-plate)), here and wherever this page says «q»; the plate, its two PNGs and the wordmark stand.*

*Overturned by [The latest design](#the-latest-design): in Composition, the plain page, the card's edge and radius, and the full-bleed card at 360; in Padding, the 32 and the 16 inside the card; in Header, the gap of 10; in Action, the width at 360; in Credential, the radius; in Note and Footer, the bare support address.*

**Type.** The faces are wave 18's, with a fallback stack that is the main rendering in mail: Manrope, then `-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`; the mono is JetBrains Mono, then `Menlo, Consolas, 'Courier New', monospace`. The sizes are mail's own role table, since mail practice sets the body at 16:

| Role | Size / line | Use |
| --- | --- | --- |
| heading | 26 / 32 (360: 22 / 28), 600 | the message's one `h1` |
| body | 16 / 24 | paragraphs, the note, the closing, the address |
| small | 13 / 18 | the URL line, the footer |
| label | 12 / 16, 600, +.04em | credential labels |
| credential | 22 / 28 mono, 700, +.08em | the password and the code |
| button | 16 / 20, 600 | the button label |

**Colour.** Every colour is a `src/index.css` token in the frame's theme; none is minted here. Light is the default; the dark tokens apply under `prefers-color-scheme: dark` (Apple Mail, Outlook.com, Outlook for iOS, Android and macOS honour it); Gmail and classic Outlook apply their own inversion. The `color-scheme` meta is `light dark`, never `light only`.

*Overturned by [The latest design](#the-latest-design): `hairline` is no longer the card's edge, the support address is a link in `accent` or `muted`, and the glass and glow tokens join the table.*

| Token | Use |
| --- | --- |
| `page` | around the card |
| `card` | the card; the «q» in the plate |
| `hairline` | the card's edge, the rules above the note and the footer |
| `ink` | the heading, body, values, wordmark, closing |
| `muted` | labels, the URL line, the footer |
| `panel` | the credential box |
| `accent`, `accent-fg` | the button; the URL link |
| `logo-outline` | the plate |

## Markup rules for #585

- `lang` and `dir` on the wrapper, `role="presentation"` on every layout table, a `color-scheme` meta.
- Links are absolute, to the environment's own origin, never built from a request, and never through a tracking redirect. *The support address is a `mailto:` link since [The latest design](#the-latest-design).*
- The `format-detection` meta and the `x-apple-data-detectors` rule, so the code and the dates are not turned into links.
- A plain-text twin with the same facts for every mail the mail function sends (#588), wrapped at 78 columns, the action's URL on its own line (see the passkey notice's below). Cognito's CustomMessage answers with one HTML `emailMessage` and no text part, so the invitation and the code have none.
- The HTML stays well under Gmail's ~102 KB clip. Both Cognito kinds keep `{####}`, the invitation also `{username}`, and each stays under Cognito's 20,000 characters.
- The invitation's address row reads the account's `email` attribute. Cognito requires `{username}` in the message, but in this pool the username is a UUID and the address reaches the account by alias (`docs/reference/COGNITO-POOL-PARAMS.md`), so #587 places `{username}` where the reader is never asked to use it.

## Voice

Light, pleasant and professional: the reader is looked after, not befriended.

- «Ви» and every form of it are capitalised in mail (Правопис 2019 §60.2; Microsoft's Ukrainian style guide: “capitalized in private letters, emails and email notifications addressed to specific people”); the app's own screens keep lower case.
- «Вітаємо!» / “Hello,”, never «Привіт» (a greeting “з друзями або знайомими”, Горох); «З повагою» closes it.
- No exclamation mark past the greeting (Microsoft: “usually they should not be used in Ukrainian”; Mailchimp: “Never use exclamation points in failure messages or alerts”).
- Warmth is one thank-you where it fits (the invitation, the welcome, and both account-deleted mails), clear help and a named way to support, never chummy phrases (NN/g: “The speech is too chummy … takes away some of the credibility”).
- A security notice says what happened and when (`dd.MM.yyyy HH:mm` Kyiv time), that nothing is needed if it was the reader, and what to do if it was not, with support@ (NIST SP 800-63B-4 Sec. 4.6; Ory Kratos and Keycloak notices). *In English the date is overturned by [The latest design](#the-latest-design).*
- Subjects keep their meaning in the first 33 characters and stay under 45; pre-headers stay under 90. The brand is in the From name, `Quirenote <support@quirenote.com>`; only the welcome, whose subject is the name itself, carries it in the subject. #585's tests pin these limits.
- The invitation says what Quirenote is and that it follows an application, and that no one will ask for the password (Postmark: invitations “can be eerily similar to phishing scams”). It names no other company.

## Messages

Each section shows the message at 600 and 360 in both palettes, with its inbox line (From, subject, pre-header) above. The sample values are fixed: the deletion's day is core's `deletionLastDay` for a press at 07.11.2026 14:32 Kyiv.

### Invitation — `invitation`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

![Invitation](renders/invitation.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Вашу заявку схвалено | Your application is approved |
| Pre-header | Увійдіть до 14.11.2026 з тимчасовим паролем із цього листа. | Sign in by 14.11.2026 with the temporary password in this email. |
| Body | **Вашу заявку схвалено** | **Your application is approved** |
| Body | Вітаємо! | Hello, |
| Body | Дякуємо за інтерес до Quirenote — застосунку для обліку інвестицій: ОВДП, REIT та ін. Ми схвалили Вашу заявку, тож для Вас було створено обліковий запис. | Thank you for your interest in Quirenote, an app for tracking your investments: Ukrainian government bonds, REITs and more. We’ve approved your application, so an account has been created for you. |
| Body | Адреса: `reader@example.com` · Тимчасовий пароль: `R4t!vq8Zm2` | Address: `reader@example.com` · Temporary password: `R4t!vq8Zm2` |
| Body | Тимчасовий пароль діє лише для першого входу — до 14.11.2026, 14:32 за київським часом. Після входу важливо встановити власний пароль. | The temporary password is valid for your first sign-in only, until 14.11.2026, 14:32 Kyiv time. After signing in, it’s important to set your own password. |
| Body | [Увійти] https://quirenote.com/sign-in | [Sign in] https://quirenote.com/sign-in |
| Body | **Не подавали заявку?** Напишіть на support@quirenote.com, і ми видалимо обліковий запис. Ми ніколи не просимо надсилати нам пароль. | **Didn’t apply?** Write to support@quirenote.com, and we’ll delete the account. We never ask you to send us a password. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо з цієї адреси подали заявку на доступ до Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because an application to Quirenote was made with this address. If you have any questions, reply to this email or write to support@quirenote.com. |

### Code (Cognito’s other triggers) — `code`

*Its render is overturned by [The latest design](#the-latest-design).*

![Code (Cognito’s other triggers)](renders/code.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Ваш код підтвердження | Your verification code |
| Pre-header | Введіть його в Quirenote, щоб продовжити. | Enter it in Quirenote to continue. |
| Body | **Ваш код підтвердження** | **Your verification code** |
| Body | Вітаємо! | Hello, |
| Body | Введіть цей код у Quirenote, щоб продовжити. | Enter this code in Quirenote to continue. |
| Body | Код: `482913` | Code: `482913` |
| Body | **Не запитували код?** Просто проігноруйте цей лист — нічого не зміниться. Якщо такі листи надходитимуть знову, напишіть на support@quirenote.com. | **Didn’t request a code?** You can ignore this email; nothing will change. If you keep receiving them, write to support@quirenote.com. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Passkey added — `passkey-added`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

![Passkey added](renders/passkey-added.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Додано новий ключ доступу | A new passkey was added |
| Pre-header | 07.11.2026 о 14:41. Якщо це були Ви, нічого робити не потрібно. | On 07.11.2026 at 14:41. If this was you, no action is needed. |
| Body | **Додано новий ключ доступу** | **A new passkey was added** |
| Body | Вітаємо! | Hello, |
| Body | 07.11.2026 о 14:41 за київським часом до Вашого облікового запису додано ключ доступу. Відтепер ним можна входити замість пароля. | On 07.11.2026 at 14:41 Kyiv time, a passkey was added to your account. You can now use it to sign in instead of a password. |
| Body | Якщо це були Ви, нічого робити не потрібно. | If this was you, no action is needed. |
| Body | **Це були не Ви?** Якнайшвидше напишіть на support@quirenote.com — ми тимчасово вимкнемо обліковий запис, щоб захистити Ваші дані. | **Wasn’t you?** Write to support@quirenote.com as soon as possible, and we’ll temporarily disable the account to protect your data. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Passkey removed — `passkey-removed`

*Its two renders and its English dates are overturned by [The latest design](#the-latest-design).*

Brief #988, built by #989: one for each passkey its holder deletes on `/profile` ([Wave 52](../2026-11-05-layout-refresh/rail-and-account-foot.md#wave-52-deleting-a-passkey-on-profile)). It is the twin of “Passkey added”, with the same blocks, and says “deleted” because the app's button does.

![Passkey removed](renders/passkey-removed.png)

![Passkey removed, in English](renders/passkey-removed-en.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Ключ доступу видалено | A passkey was deleted |
| Pre-header | 29.12.2026 о 14:41. Якщо це були Ви, нічого робити не потрібно. | On 29.12.2026 at 14:41. If this was you, no action is needed. |
| Body | **Ключ доступу видалено** | **A passkey was deleted** |
| Body | Вітаємо! | Hello, |
| Body | 29.12.2026 о 14:41 за київським часом з Вашого облікового запису видалено ключ доступу. Увійти ним більше не можна. | On 29.12.2026 at 14:41 Kyiv time, a passkey was deleted from your account. It can no longer be used to sign in. |
| Body | Якщо це були Ви, нічого робити не потрібно. | If this was you, no action is needed. |
| Body | **Це були не Ви?** Якнайшвидше напишіть на support@quirenote.com — ми тимчасово вимкнемо обліковий запис, щоб захистити Ваші дані. | **Wasn’t you?** Write to support@quirenote.com as soon as possible, and we’ll temporarily disable the account to protect your data. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

It does not say which passkey. Rejected: the day the passkey was created, which says little once its card is gone and costs a read of the list before each delete; and its name, as [Mastodon](https://github.com/mastodon/mastodon/blob/main/app/views/user_mailer/webauthn_credential_deleted.html.haml) prints it, because the name is often a company's and mail names no other company. [Keycloak](https://github.com/keycloak/keycloak/blob/main/themes/src/main/resources/theme/base/email/html/event-remove_credential.ftl) names the credential only by its type.

### Welcome — `welcome`

*Its render is overturned by [The latest design](#the-latest-design).*

![Welcome](renders/welcome.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Ласкаво просимо до Quirenote | Welcome to Quirenote |
| Pre-header | Ваш обліковий запис готовий до роботи. | Your account is ready to use. |
| Body | **Ласкаво просимо до Quirenote** | **Welcome to Quirenote** |
| Body | Вітаємо! | Hello, |
| Body | Пароль встановлено — Ваш обліковий запис готовий до роботи. Дякуємо, що обрали Quirenote. | Your password is set, and your account is ready to use. Thank you for choosing Quirenote. |
| Body | Почніть з додавання активів і транзакцій: Quirenote розрахує дохідність, виплати й поточну вартість портфеля. | Start by adding your assets and transactions, and Quirenote will calculate your yield, payouts and current portfolio value. |
| Body | [Відкрити Quirenote] https://quirenote.com | [Open Quirenote] https://quirenote.com |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Deletion scheduled — `deletion-scheduled`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

![Deletion scheduled](renders/deletion-scheduled.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Обліковий запис буде видалено | Your account will be deleted |
| Pre-header | Після 07.12.2026. До кінця цього дня видалення можна скасувати. | After 07.12.2026. You can cancel until the end of that day. |
| Body | **Обліковий запис буде видалено після 07.12.2026** | **Your account will be deleted after 07.12.2026** |
| Body | Вітаємо! | Hello, |
| Body | 07.11.2026 о 14:32 за київським часом Ви попросили видалити обліковий запис через 30 днів. | On 07.11.2026 at 14:32 Kyiv time, you asked for your account to be deleted in 30 days. |
| Body | Буде видалено портфель — активи, транзакції й ціни, які Ви вводили, — і всі способи входу. Резервні копії бази очистяться протягом 35 днів. | This will delete your portfolio — the assets, transactions and prices you entered — and every way to sign in. Database backups are cleared within 35 days. |
| Body | Якщо передумаєте, увійдіть до кінця 07.12.2026 й натисніть «Скасувати видалення». | If you change your mind, sign in by the end of 07.12.2026 and press “Cancel deletion”. |
| Body | [Увійти й скасувати] https://quirenote.com/sign-in | [Sign in to cancel] https://quirenote.com/sign-in |
| Body | **Ви не просили видаляти обліковий запис?** Увійдіть, скасуйте видалення й напишіть на support@quirenote.com. | **Didn’t request this?** Sign in, cancel the deletion and write to support@quirenote.com. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Deletion cancelled — `deletion-cancelled`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

![Deletion cancelled](renders/deletion-cancelled.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Видалення скасовано | Deletion cancelled |
| Pre-header | Обліковий запис і портфель залишаються без змін. | Your account and portfolio remain unchanged. |
| Body | **Видалення скасовано** | **Deletion cancelled** |
| Body | Вітаємо! | Hello, |
| Body | 09.11.2026 о 09:10 за київським часом видалення облікового запису скасовано. Обліковий запис і портфель залишаються без змін. | On 09.11.2026 at 09:10 Kyiv time, the deletion of your account was cancelled. Your account and portfolio remain unchanged. |
| Body | Якщо це були Ви, нічого робити не потрібно. | If this was you, no action is needed. |
| Body | **Це були не Ви?** Отже, хтось інший увійшов у Ваш обліковий запис. Якнайшвидше напишіть на support@quirenote.com. | **Wasn’t you?** Then someone else has signed in to your account. Write to support@quirenote.com as soon as possible. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Account deleted — `account-deleted`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

![Account deleted](renders/account-deleted.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Обліковий запис видалено | Your account has been deleted |
| Pre-header | Портфель і способи входу видалено. | Your portfolio and sign-in methods have been deleted. |
| Body | **Обліковий запис видалено** | **Your account has been deleted** |
| Body | Вітаємо! | Hello, |
| Body | 08.12.2026 о 00:05 за київським часом Ваш обліковий запис видалено, як Ви просили. | On 08.12.2026 at 00:05 Kyiv time, your account was deleted, as you requested. |
| Body | Портфель і всі способи входу видалено без можливості відновлення. Резервні копії бази очистяться протягом 35 днів. | Your portfolio and every way to sign in have been deleted and can’t be restored. Database backups are cleared within 35 days. |
| Body | Дякуємо, що користувалися Quirenote. Якщо захочете повернутися, подайте нову заявку. | Thank you for using Quirenote. If you’d like to return, you’re welcome to apply again. |
| Body | **Ви не просили видаляти обліковий запис?** Напишіть на support@quirenote.com. | **Didn’t request this?** Write to support@quirenote.com. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо мали обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you had a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Disabled by the super-admin — `account-disabled`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

![Disabled by the super-admin](renders/account-disabled.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Обліковий запис вимкнено | Your account has been disabled |
| Pre-header | Дані збережено. Щоб дізнатися причину, напишіть на support@quirenote.com. | Your data is kept. To find out why, write to support@quirenote.com. |
| Body | **Обліковий запис вимкнено** | **Your account has been disabled** |
| Body | Вітаємо! | Hello, |
| Body | 07.11.2026 о 16:05 за київським часом адміністратор вимкнув Ваш обліковий запис. Увійти наразі неможливо, усі сеанси завершено. Ваші дані збережено. | On 07.11.2026 at 16:05 Kyiv time, an administrator disabled your account. You can’t sign in for now, and all sessions have ended. Your data is kept. |
| Body | **Маєте запитання?** Щоб дізнатися причину, напишіть на support@quirenote.com. | **Questions?** To find out why, write to support@quirenote.com. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Enabled again — `account-enabled`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

![Enabled again](renders/account-enabled.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Обліковий запис знову активний | Your account is active again |
| Pre-header | Можна знову входити. Дані залишилися без змін. | You can sign in again. Your data is unchanged. |
| Body | **Обліковий запис знову активний** | **Your account is active again** |
| Body | Вітаємо! | Hello, |
| Body | 10.11.2026 о 11:20 за київським часом адміністратор знову ввімкнув Ваш обліковий запис. Ви можете входити, як і раніше; дані залишилися без змін. | On 10.11.2026 at 11:20 Kyiv time, an administrator enabled your account again. You can sign in as before, and your data is unchanged. |
| Body | [Увійти] https://quirenote.com/sign-in | [Sign in] https://quirenote.com/sign-in |
| Body | **Не очікували цього листа?** Напишіть на support@quirenote.com. | **Weren’t expecting this email?** Write to support@quirenote.com. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

### Deleted by the super-admin — `account-deleted-by-admin`

*Its render and its English dates are overturned by [The latest design](#the-latest-design).*

*Its pre-header, first paragraph and note are overturned by [The delete letter claims no reason](#the-delete-letter-claims-no-reason).*

![Deleted by the super-admin](renders/account-deleted-by-admin.png)

| Part | Українська | English |
| --- | --- | --- |
| Subject | Обліковий запис видалено | Your account has been deleted |
| Pre-header | На Ваше прохання. Портфель і способи входу видалено. | At your request. Your portfolio and sign-in methods have been deleted. |
| Body | **Обліковий запис видалено** | **Your account has been deleted** |
| Body | Вітаємо! | Hello, |
| Body | 12.11.2026 о 10:40 за київським часом адміністратор видалив Ваш обліковий запис на Ваше прохання. | On 12.11.2026 at 10:40 Kyiv time, an administrator deleted your account at your request. |
| Body | Портфель і всі способи входу видалено без можливості відновлення. Резервні копії бази очистяться протягом 35 днів. | Your portfolio and every way to sign in have been deleted and can’t be restored. Database backups are cleared within 35 days. |
| Body | Дякуємо, що користувалися Quirenote. Якщо захочете повернутися, подайте нову заявку. | Thank you for using Quirenote. If you’d like to return, you’re welcome to apply again. |
| Body | **Ви не просили видаляти обліковий запис?** Напишіть на support@quirenote.com. | **Didn’t request this?** Write to support@quirenote.com. |
| Closing | З повагою, / команда Quirenote | Best regards, / The Quirenote team |
| Footer | Ви отримали цей лист, бо мали обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com. | You’re receiving this email because you had a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com. |

## The delete letter claims no reason

`account-deleted-by-admin` was signed as «на Ваше прохання» / “at your request”, but `DELETE /admin/users/{id}` cannot tell a deletion the holder asked for from one that closes a breach, which the terms allow and no other route does. The letter now says only what happened, so it is true of both; a reason is the operator's own letter to give. Discourse's `account_deleted` states the act the same way, “has been deleted by a staff member”, and keeps any reason to a line of its own.

*Its render and its English date are overturned by [The latest design](#the-latest-design); its words stand.*

![Deleted by the super-admin, no reason claimed](renders/account-deleted-by-admin-no-reason.png)

These three parts change; the rest of the message stands as signed.

| Part | Українська | English |
| --- | --- | --- |
| Pre-header | Портфель і способи входу видалено. | Your portfolio and sign-in methods have been deleted. |
| Body | 12.11.2026 о 10:40 за київським часом адміністратор видалив Ваш обліковий запис. | On 12.11.2026 at 10:40 Kyiv time, an administrator deleted your account. |
| Body | **Маєте запитання?** Напишіть на support@quirenote.com. | **Questions?** Write to support@quirenote.com. |

## The latest design

Brief [#974](https://github.com/RomanKushyk/quirenote/issues/974#issuecomment-8231096478), built by #975: the layout every message shares, brought to the app as it ships. The words of every message stand; only the English dates change. What this section does not name stands as signed above.

### Layout

| Part | Rule |
| --- | --- |
| Page | `page`, with the app's four glow spots over it, on the full-width block around the 600 column (today's `role="article"` div), so they spread with the reading pane and are never cut at the column's sides. Each is a circle that fades from its `glow-N-peak` to the same colour at zero by 68% of its radius. By radius and centre: 1 is 420 at `85% 0%`, 2 is 380 at `10% 15%`, 3 is 420 at `20% calc(100% - 286px)`, 4 is 380 at `95% calc(100% - 259px)`. Spots 3 and 4 sit higher than the app's, so that the glow ends inside the message: a reading pane is often taller, and there the app's places leave a hard line where the message stops. No grain. |
| Card | `card`, opaque, r24, inset 24 from the page. Its edge is the glass's lit and shaded line, as four 1 px borders: `glass-bevel-top` above and on the left, `glass-bevel-bottom` below and on the right. In light, `shadow-glass` under it; in dark, no shadow. |
| Card under 600 | The app's signed-out card: 12 from the page on every side, r24, all four borders. It is no longer full-bleed. |
| Padding | 28 inside the card, 22 under 600. |
| Header | The plate and the wordmark 12 apart, as the app's own lockup at the 40 plate. |
| Credential | The `panel` box at r16, whatever its height, as the import dialog's panel. |
| Action | Under 600 the button fills the card, its label centred. From 600 it is as wide as its label. |
| Support address | A `mailto:` link, underlined: `accent` in the message, `muted` in the footer, beside the site's link. |

**Colour.** Every colour is still a `src/index.css` token. Classic Outlook reads neither `rgba()` nor `color-mix()`, so a translucent token is written as what it resolves to: the two bevels as the flat hex each gives over `card`, the glow and the shadow as `rgba()`.

**What each client shows.** Apple Mail shows all of it. Gmail drops the shadow. Outlook.com and Outlook for iOS, Android and macOS drop the glow. Classic Outlook drops both and squares the corners, and keeps the lit and shaded edge. The page never carries text, so a client that inverts colours and leaves the gradient alone cannot make a line unreadable.

### Dates in English

| Form | Reads | Where |
| --- | --- | --- |
| A date alone | 7 Dec 2026 | the invitation's pre-header; “Deletion scheduled”: the heading, the pre-header and the last day to cancel |
| With a time, in a sentence | On 7 Nov 2026 at 14:41 Kyiv time, … | every notice of an event |
| With a time, in a pre-header | On 7 Nov 2026 at 14:41. | “Passkey added”, “Passkey removed” |
| With a time, as a limit | until 14 Nov 2026, 14:32 Kyiv time | the invitation |

The date is the app's own, `makeFormat('en').date` in `packages/core/src/money.ts`: the day without a leading zero, a three-letter month, no-break spaces between the parts. The time is 24-hour. The plain-text twin writes the same dates. Ukrainian stays `dd.MM.yyyy`, and `dd.MM.yyyy о HH:mm`.

### Renders

In a pane wider and taller than the message, for the glow:

![The code message in a 1000 by 900 pane, light and dark](renders/latest-wide.png)

In English, for the dates; “Passkey removed” reads as “Passkey added” does:

![Invitation, in English](renders/latest-invitation-en.png)

![Deletion scheduled, in English](renders/latest-deletion-scheduled-en.png)

![Passkey added, in English](renders/latest-passkey-added-en.png)

In Ukrainian, every message:

![Invitation](renders/latest-invitation.png)

![Code](renders/latest-code.png)

![Passkey added](renders/latest-passkey-added.png)

![Passkey removed](renders/latest-passkey-removed.png)

![Welcome](renders/latest-welcome.png)

![Deletion scheduled](renders/latest-deletion-scheduled.png)

![Deletion cancelled](renders/latest-deletion-cancelled.png)

![Account deleted](renders/latest-account-deleted.png)

![Disabled by the super-admin](renders/latest-account-disabled.png)

![Enabled again](renders/latest-account-enabled.png)

![Deleted by the super-admin](renders/latest-account-deleted-by-admin.png)

### For #975 and #1001

- **The glow goes in `<style>`**, as `background-image` on that full-width block, never inline and never in a `background` shorthand: Gmail on Android does not draw an inline gradient, and a client that cannot read one drops the whole shorthand, `page` included. `page` stays inline as its own colour.
- **The dark block restates the edge's four colours and the glow, and clears the shadow.** The page's dark rule sets `background-color` alone, or it wipes the glow.
- **`palette.ts` gains the glass and glow values**, held to `src/index.css`. Today's test resolves a plain hex or an alias alone; these are `color-mix()` values, which `mixOf` and `composite` in `src/__fixtures__/palette.ts` read.
- **`assertLinksOn` refuses the support link today**, and every footer has one. It lets through exactly `mailto:support@quirenote.com`, as an `href` alone. The origin test in `email.test.ts` and the sentence on `assertLinksOn` in *Brand* change with it.
- **A Gmail account of another provider gets no `<style>`** in Gmail's phone apps: it shows the 600 layout's padding, a button as wide as its label and no glow. Nothing is lost but the look.
- **#1001** draws “Password changed” on this layout: the blocks of “Passkey added”, with the dates above.

### Rejected in this session

- **Surface:** the opaque card on a plain page (none of the app's light reaches the mail); the edge without the glow; the glass's sheen inside the card (it lies under text, and in a client that inverts the text but not the gradient the wordmark falls below WCAG's contrast).
- **Phone:** the full-bleed card, as before (neither the edge nor the glow shows); a 12 margin with 16 inside (a padding neither the app nor the wide card has).
- **Credential:** the radius by height (on the invitation it is rounder than the card); a `hairline` outline (barely visible in dark).
- **Button:** as wide as its label everywhere; the full width everywhere (a bar across the wide card).
- **Support address:** bare text (Gmail makes it a link of its own, in its own blue); `accent` in the footer too (it outweighs the site's link beside it).

### Sources of this session

- [caniemail's data](https://www.caniemail.com/api/data.json): gradients, `box-shadow`, `border-radius`, `calc()`, `rgba()`, `prefers-color-scheme`; [Google's CSS list for Gmail](https://developers.google.com/workspace/gmail/design/css).
- Litmus on [dark mode](https://www.litmus.com/blog/the-ultimate-guide-to-dark-mode-for-email-marketers) and on [Gmail's blue links](https://www.litmus.com/blog/how-to-fix-blue-links-in-gmail); [html-email-guide](https://html-email-guide.vercel.app/guides/dark-mode), a community guide, on gradients under inversion.
- Templates read in source: Mastodon, Postmark, GitLab, GOV.UK Notify, and react-email's examples after Stripe, Vercel, Linear, Notion and GitHub. None has a decorative page; Postmark's button fills a phone.
- [CLDR's en-GB calendar](https://raw.githubusercontent.com/unicode-org/cldr-json/main/cldr-json/cldr-dates-full/main/en-GB/ca-gregorian.json) (`d MMM y`, `HH:mm`). Google's and GOV.UK's style guides prefer the full month and a 12-hour clock; one form across the app and its mail won.

## The plain-text twin

![The passkey notice as text/plain](renders/passkey-added-text.png)

The text part carries the same blocks in the same order: the heading, the greeting, each paragraph wrapped at 78 columns, the action as its label and then the URL on its own line, the note, the closing, then `--` and the footer.

## For the code issues

- **#585** builds the layout and the invitation and code kinds from this page, ships the 40 plate of the «q» as a light and a dark PNG, the mail's own mark, and pins them in `mark.test.ts`. *Brand* already records that the mail's mark leads the app's.
- **#587** renders the invitation for `CustomMessage_AdminCreateUser` and the code message for every other trigger source, in the `locale` attribute's language. The super-admin bootstrap also goes through `AdminCreateUser`, and that reader never applied: #587 gives it copy that does not claim an application.
- **#589**, **#590** and **#591** each add their kinds from the sections above, under the keys the headings name. «На Ваше прохання» in `account-deleted-by-admin` holds only for a deletion on request; #591 sends other copy if the route deletes for any other reason (it does: [The delete letter claims no reason](#the-delete-letter-claims-no-reason)). Every timestamp is the event's own, in Kyiv time; the deletion's day is the one the route stored.
- **#592** names these kinds where the apply page and the privacy notice say which mail comes.

## Rejected

- **Composition:** the letter on `card` with no frame (it loses the app's surface); the header and footer outside the card (at 360 the page bands read as extra chrome).
- **Type:** wave 18's app roles as they are (a 13 px body is under every mail source read); a 15 px midpoint.
- **Header:** the 28 plate of the 56 px bars (the brand then reads mostly from the From name); the plate without the wordmark (a new mark nobody knows yet).
- **Action:** wave 17's secondary flattened (on the card it is almost only an edge); a text link (a 24 px target instead of 44).
- **Credential:** 17 px (a symbol-heavy password is easy to misread); 28 px (a longer password wraps at 360).
- **Voice:** lower-case «ви» in mail; «Привіт!» and a soft, friendly draft («Нічого страшного», «Раді…», exclamations in the body), both read as familiar.

## Sources

- caniemail.com feature tables: `css-at-media-prefers-color-scheme`, `html-meta-color-scheme`, `css-at-font-face`, `image-svg`, `css-border-radius`.
- Mailchimp, “About HTML email” (width) and its Content Style Guide (voice, exclamation points).
- React Email source: `Container` (`maxWidth: '37.5em'`), `Button`, `Html` (`lang`, `dir`).
- GOV.UK Notify email template; GOV.UK Service Manual, “Sending emails and text messages”; NHS service manual, “Writing NHS messages”.
- Postmark, “Transactional email best practices” and its open-source templates.
- Litmus guides to dark mode, bulletproof buttons and preview text; Email on Acid on retina images; goodemailcode.com's template.
- WCAG 2.2 (2.5.5, 1.4.3, 3.1.1); RFC 5322 §2.1.1; SpamAssassin's `MPART_ALT_DIFF`.
- EmailToolTester, subject-line limits by client.
- NIST SP 800-63B-4 Sec. 4.6 and 4.1.2.1; OWASP Multifactor Authentication and Forgot Password cheat sheets.
- Gmail sender FAQ (transactional mail needs no unsubscribe); 16 CFR 316.3; Закон 675-VIII art. 3; Закон 2297-VI art. 21(3).
- Ory Kratos and Keycloak notification templates; Courier's new-device recipe.
- NN/g, “The Four Dimensions of Tone of Voice” and “The Impact of Tone of Voice on Users' Brand Perception”; Microsoft Writing Style Guide; Google developer documentation style guide; Atlassian Design System, voice and tone; Monzo, tone of voice.
- Microsoft Ukrainian Localization Style Guide; Український правопис 2019 §60; Горох and СУМ-11 on «привіт»; ВНТУ, «Ділове електронне листування: нові рекомендації».
