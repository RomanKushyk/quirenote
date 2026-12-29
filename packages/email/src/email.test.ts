import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { resolve, stripCss, themeBlocks } from '../../../src/__fixtures__/palette.ts';
import { KINDS, LANGUAGES, assertLinksOn, render, type Kind, type Params } from './index.ts';
import { PALETTE } from './palette.ts';

// The spec is docs/superpowers/specs/2026-11-07-email/README.md. Its sample values are used here,
// so a render can be laid beside the signed frames.
const ORIGIN = 'https://quirenote.com';
// The notices' instants and day are strings, as an event is when it crosses Lambda. Kyiv is UTC+2 in
// November and December: 14:32, 14:41 twice, 09:10, 00:05, 16:05, 11:20 and 10:40 on the spec's days.
const SAMPLE: { [K in Kind]: Params[K] } = {
  invitation: {
    origin: ORIGIN,
    email: 'reader@example.com',
    expiresAt: new Date('2026-11-14T12:32:00Z'),
  },
  code: { origin: ORIGIN },
  'passkey-added': { origin: ORIGIN, addedAt: '2026-11-07T12:41:00.000Z' },
  'passkey-removed': { origin: ORIGIN, removedAt: '2026-12-29T12:41:00.000Z' },
  welcome: { origin: ORIGIN },
  'deletion-scheduled': {
    origin: ORIGIN,
    requestedAt: '2026-11-07T12:32:00.000Z',
    lastDay: '2026-12-07',
  },
  'deletion-cancelled': { origin: ORIGIN, cancelledAt: '2026-11-09T07:10:00.000Z' },
  'account-deleted': { origin: ORIGIN, deletedAt: '2026-12-07T22:05:00.000Z' },
  'account-disabled': { origin: ORIGIN, disabledAt: '2026-11-07T14:05:00.000Z' },
  'account-enabled': { origin: ORIGIN, enabledAt: '2026-11-10T09:20:00.000Z' },
  'account-deleted-by-admin': { origin: ORIGIN, deletedAt: '2026-11-12T08:40:00.000Z' },
};
const ALL = KINDS.flatMap((kind) => LANGUAGES.map((language) => ({ kind, language })));
// Cognito sends these two itself, filling `{####}` in; the app's own kinds go through SES.
const COGNITO = ALL.filter(({ kind }) => kind === 'invitation' || kind === 'code');
const BY_ADMIN = ['account-disabled', 'account-enabled', 'account-deleted-by-admin'] as const;
const NOTICE_KINDS = [
  'passkey-added',
  'passkey-removed',
  'welcome',
  'deletion-scheduled',
  'deletion-cancelled',
  'account-deleted',
  ...BY_ADMIN,
] as const;
const NOTICES = NOTICE_KINDS.flatMap((kind) => LANGUAGES.map((language) => ({ kind, language })));
// The letters whose note tells the reader to write to support, beyond the footer's mention.
const WRITE_TO_SUPPORT_CASES = ([...BY_ADMIN, 'passkey-added', 'passkey-removed'] as const).flatMap(
  (kind) => LANGUAGES.map((language) => ({ kind, language })),
);
const rendered = async (kind: Kind, language: (typeof LANGUAGES)[number]) =>
  render(kind, language, SAMPLE[kind] as never);

describe('every kind renders in both languages, within the limits that drop or clip it', () => {
  it.each(ALL)('$kind/$language', async ({ kind, language }) => {
    const { subject, html, text } = await rendered(kind, language);
    expect(subject).not.toBe('');
    // Gmail clips the message body past about 102 KB.
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThanOrEqual(102_000);
    expect(text.trim()).not.toBe('');
  });

  // Cognito drops a CustomMessage longer than 20,000 UTF-8 characters without an error and sends
  // its default instead, and it fills the code into `{####}`.
  it.each(COGNITO)(
    '$kind/$language keeps {####} under Cognito’s cap',
    async ({ kind, language }) => {
      const { html } = await rendered(kind, language);
      expect(html).toContain('{####}');
      expect([...html].length).toBeLessThanOrEqual(20_000);
    },
  );

  // SES sends these as they are, so a placeholder left in would reach the reader.
  it.each(NOTICES)('$kind/$language carries no {####}', async ({ kind, language }) => {
    const { html, text } = await rendered(kind, language);
    expect(html).not.toContain('{####}');
    expect(text).not.toContain('{####}');
  });

  it('lists the nine notices, so the loops over every kind read them', () => {
    expect(KINDS).toEqual(expect.arrayContaining([...NOTICE_KINDS]));
  });

  it('carries the signed copy and the sample’s Kyiv time', async () => {
    const uk = await rendered('invitation', 'uk');
    expect(uk.subject).toBe('Вашу заявку схвалено');
    expect(uk.html).toContain('14.11.2026, 14:32');
    expect(uk.html).toContain('reader@example.com');
    const en = await rendered('code', 'en');
    expect(en.subject).toBe('Your verification code');
  });
});

describe('the markup rules', () => {
  it.each(ALL)('$kind/$language', async ({ kind, language }) => {
    const { html } = await rendered(kind, language);
    expect(html).toMatch(new RegExp(`<div[^>]*\\blang="${language}"[^>]*\\bdir="ltr"`));
    // React Email's Body writes lang="en" unless told otherwise, which a reader's voice obeys.
    for (const [, lang] of html.matchAll(/\blang="([^"]*)"/g)) expect(lang).toBe(language);
    const tables = html.match(/<table\b[^>]*>/g) ?? [];
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) expect(table).toContain('role="presentation"');
    expect(html).toContain('<meta name="color-scheme" content="light dark"');
    expect(html).toContain('<meta name="format-detection"');
    const images = html.match(/<img\b[^>]*>/g) ?? [];
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) expect(img).toContain('alt="Quirenote"');
  });

  it.each(ALL)('$kind/$language is titled by its subject', async ({ kind, language }) => {
    const { subject, html } = await rendered(kind, language);
    expect(html.match(/<title>[^<]*<\/title>/g)).toEqual([`<title>${subject}</title>`]);
  });

  // The swap is a string replace, so a marker React stops writing byte for byte fails silently.
  it.each(ALL)(
    '$kind/$language gives classic Outlook its 600 table',
    async ({ kind, language }) => {
      const { html } = await rendered(kind, language);
      expect(html).not.toContain('data-mso-marker');
      expect(html).toContain('<!--[if mso]><table role="presentation" align="center" width="600"');
      expect(html).toContain('<!--[if mso]></td></tr></table><![endif]-->');
    },
  );

  it.each(ALL)('$kind/$language subject and pre-header fit the inbox line', async (c) => {
    const { subject, preheader } = await rendered(c.kind, c.language);
    expect(subject.length).toBeLessThan(45);
    expect(preheader.length).toBeLessThan(90);
  });

  it('puts the action’s URL on its own line in the text part', async () => {
    const { text } = await rendered('invitation', 'uk');
    expect(text.split('\n')).toContain(`${ORIGIN}/sign-in`);
    expect(text.split('\n').every((line) => line.length <= 78)).toBe(true);
  });
});

type Signed = {
  subject: string;
  preheader: string;
  /** Set only where the heading is not the subject. */
  heading?: string;
  body: string[];
  /** The button's label; its URL follows in the text part. */
  action?: string;
  /** Absent where the spec draws no note: the welcome has nothing to say if it was not the reader. */
  noteLead?: string;
  note?: string;
  footer: string;
};

const GREETING = { uk: 'Вітаємо!', en: 'Hello,' };
const CLOSING = { uk: 'З повагою, команда Quirenote', en: 'Best regards, The Quirenote team' };
const FOOTER_ACCOUNT = {
  uk: 'Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com.',
  en: 'You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com.',
};
// The account is gone, so it says «мали», not «маєте».
const FOOTER_DELETED = {
  uk: 'Ви отримали цей лист, бо мали обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com.',
  en: 'You’re receiving this email because you had a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com.',
};

// The spec's tables for the notices, word for word; the admin's delete letter is the later section's,
// which claims no reason: its route cannot tell a request from a breach.
const SIGNED: Record<(typeof NOTICE_KINDS)[number], Record<'uk' | 'en', Signed>> = {
  'passkey-added': {
    uk: {
      subject: 'Додано новий ключ доступу',
      preheader: '07.11.2026 о 14:41. Якщо це були Ви, нічого робити не потрібно.',
      body: [
        '07.11.2026 о 14:41 за київським часом до Вашого облікового запису додано ключ доступу. Відтепер ним можна входити замість пароля.',
        'Якщо це були Ви, нічого робити не потрібно.',
      ],
      noteLead: 'Це були не Ви?',
      note: 'Якнайшвидше напишіть на support@quirenote.com — ми тимчасово вимкнемо обліковий запис, щоб захистити Ваші дані.',
      footer: FOOTER_ACCOUNT.uk,
    },
    en: {
      subject: 'A new passkey was added',
      preheader: 'On 07.11.2026 at 14:41. If this was you, no action is needed.',
      body: [
        'On 07.11.2026 at 14:41 Kyiv time, a passkey was added to your account. You can now use it to sign in instead of a password.',
        'If this was you, no action is needed.',
      ],
      noteLead: 'Wasn’t you?',
      note: 'Write to support@quirenote.com as soon as possible, and we’ll temporarily disable the account to protect your data.',
      footer: FOOTER_ACCOUNT.en,
    },
  },
  'passkey-removed': {
    uk: {
      subject: 'Ключ доступу видалено',
      preheader: '29.12.2026 о 14:41. Якщо це були Ви, нічого робити не потрібно.',
      body: [
        '29.12.2026 о 14:41 за київським часом з Вашого облікового запису видалено ключ доступу. Увійти ним більше не можна.',
        'Якщо це були Ви, нічого робити не потрібно.',
      ],
      noteLead: 'Це були не Ви?',
      note: 'Якнайшвидше напишіть на support@quirenote.com — ми тимчасово вимкнемо обліковий запис, щоб захистити Ваші дані.',
      footer: FOOTER_ACCOUNT.uk,
    },
    en: {
      subject: 'A passkey was deleted',
      preheader: 'On 29.12.2026 at 14:41. If this was you, no action is needed.',
      body: [
        'On 29.12.2026 at 14:41 Kyiv time, a passkey was deleted from your account. It can no longer be used to sign in.',
        'If this was you, no action is needed.',
      ],
      noteLead: 'Wasn’t you?',
      note: 'Write to support@quirenote.com as soon as possible, and we’ll temporarily disable the account to protect your data.',
      footer: FOOTER_ACCOUNT.en,
    },
  },
  welcome: {
    uk: {
      subject: 'Ласкаво просимо до Quirenote',
      preheader: 'Ваш обліковий запис готовий до роботи.',
      body: [
        'Пароль встановлено — Ваш обліковий запис готовий до роботи. Дякуємо, що обрали Quirenote.',
        'Почніть з додавання активів і транзакцій: Quirenote розрахує дохідність, виплати й поточну вартість портфеля.',
      ],
      action: 'Відкрити Quirenote',
      footer: FOOTER_ACCOUNT.uk,
    },
    en: {
      subject: 'Welcome to Quirenote',
      preheader: 'Your account is ready to use.',
      body: [
        'Your password is set, and your account is ready to use. Thank you for choosing Quirenote.',
        'Start by adding your assets and transactions, and Quirenote will calculate your yield, payouts and current portfolio value.',
      ],
      action: 'Open Quirenote',
      footer: FOOTER_ACCOUNT.en,
    },
  },
  'deletion-scheduled': {
    uk: {
      subject: 'Обліковий запис буде видалено',
      preheader: 'Після 07.12.2026. До кінця цього дня видалення можна скасувати.',
      heading: 'Обліковий запис буде видалено після 07.12.2026',
      body: [
        '07.11.2026 о 14:32 за київським часом Ви попросили видалити обліковий запис через 30 днів.',
        'Буде видалено портфель — активи, транзакції й ціни, які Ви вводили, — і всі способи входу. Резервні копії бази очистяться протягом 35 днів.',
        'Якщо передумаєте, увійдіть до кінця 07.12.2026 й натисніть «Скасувати видалення».',
      ],
      action: 'Увійти й скасувати',
      noteLead: 'Ви не просили видаляти обліковий запис?',
      note: 'Увійдіть, скасуйте видалення й напишіть на support@quirenote.com.',
      footer: FOOTER_ACCOUNT.uk,
    },
    en: {
      subject: 'Your account will be deleted',
      preheader: 'After 07.12.2026. You can cancel until the end of that day.',
      heading: 'Your account will be deleted after 07.12.2026',
      body: [
        'On 07.11.2026 at 14:32 Kyiv time, you asked for your account to be deleted in 30 days.',
        'This will delete your portfolio — the assets, transactions and prices you entered — and every way to sign in. Database backups are cleared within 35 days.',
        'If you change your mind, sign in by the end of 07.12.2026 and press “Cancel deletion”.',
      ],
      action: 'Sign in to cancel',
      noteLead: 'Didn’t request this?',
      note: 'Sign in, cancel the deletion and write to support@quirenote.com.',
      footer: FOOTER_ACCOUNT.en,
    },
  },
  'deletion-cancelled': {
    uk: {
      subject: 'Видалення скасовано',
      preheader: 'Обліковий запис і портфель залишаються без змін.',
      body: [
        '09.11.2026 о 09:10 за київським часом видалення облікового запису скасовано. Обліковий запис і портфель залишаються без змін.',
        'Якщо це були Ви, нічого робити не потрібно.',
      ],
      noteLead: 'Це були не Ви?',
      note: 'Отже, хтось інший увійшов у Ваш обліковий запис. Якнайшвидше напишіть на support@quirenote.com.',
      footer: FOOTER_ACCOUNT.uk,
    },
    en: {
      subject: 'Deletion cancelled',
      preheader: 'Your account and portfolio remain unchanged.',
      body: [
        'On 09.11.2026 at 09:10 Kyiv time, the deletion of your account was cancelled. Your account and portfolio remain unchanged.',
        'If this was you, no action is needed.',
      ],
      noteLead: 'Wasn’t you?',
      note: 'Then someone else has signed in to your account. Write to support@quirenote.com as soon as possible.',
      footer: FOOTER_ACCOUNT.en,
    },
  },
  'account-deleted': {
    uk: {
      subject: 'Обліковий запис видалено',
      preheader: 'Портфель і способи входу видалено.',
      body: [
        '08.12.2026 о 00:05 за київським часом Ваш обліковий запис видалено, як Ви просили.',
        'Портфель і всі способи входу видалено без можливості відновлення. Резервні копії бази очистяться протягом 35 днів.',
        'Дякуємо, що користувалися Quirenote. Якщо захочете повернутися, подайте нову заявку.',
      ],
      noteLead: 'Ви не просили видаляти обліковий запис?',
      note: 'Напишіть на support@quirenote.com.',
      footer: FOOTER_DELETED.uk,
    },
    en: {
      subject: 'Your account has been deleted',
      preheader: 'Your portfolio and sign-in methods have been deleted.',
      body: [
        'On 08.12.2026 at 00:05 Kyiv time, your account was deleted, as you requested.',
        'Your portfolio and every way to sign in have been deleted and can’t be restored. Database backups are cleared within 35 days.',
        'Thank you for using Quirenote. If you’d like to return, you’re welcome to apply again.',
      ],
      noteLead: 'Didn’t request this?',
      note: 'Write to support@quirenote.com.',
      footer: FOOTER_DELETED.en,
    },
  },
  'account-disabled': {
    uk: {
      subject: 'Обліковий запис вимкнено',
      preheader: 'Дані збережено. Щоб дізнатися причину, напишіть на support@quirenote.com.',
      body: [
        '07.11.2026 о 16:05 за київським часом адміністратор вимкнув Ваш обліковий запис. Увійти наразі неможливо, усі сеанси завершено. Ваші дані збережено.',
      ],
      noteLead: 'Маєте запитання?',
      note: 'Щоб дізнатися причину, напишіть на support@quirenote.com.',
      footer: FOOTER_ACCOUNT.uk,
    },
    en: {
      subject: 'Your account has been disabled',
      preheader: 'Your data is kept. To find out why, write to support@quirenote.com.',
      body: [
        'On 07.11.2026 at 16:05 Kyiv time, an administrator disabled your account. You can’t sign in for now, and all sessions have ended. Your data is kept.',
      ],
      noteLead: 'Questions?',
      note: 'To find out why, write to support@quirenote.com.',
      footer: FOOTER_ACCOUNT.en,
    },
  },
  'account-enabled': {
    uk: {
      subject: 'Обліковий запис знову активний',
      preheader: 'Можна знову входити. Дані залишилися без змін.',
      body: [
        '10.11.2026 о 11:20 за київським часом адміністратор знову ввімкнув Ваш обліковий запис. Ви можете входити, як і раніше; дані залишилися без змін.',
      ],
      action: 'Увійти',
      noteLead: 'Не очікували цього листа?',
      note: 'Напишіть на support@quirenote.com.',
      footer: FOOTER_ACCOUNT.uk,
    },
    en: {
      subject: 'Your account is active again',
      preheader: 'You can sign in again. Your data is unchanged.',
      body: [
        'On 10.11.2026 at 11:20 Kyiv time, an administrator enabled your account again. You can sign in as before, and your data is unchanged.',
      ],
      action: 'Sign in',
      noteLead: 'Weren’t expecting this email?',
      note: 'Write to support@quirenote.com.',
      footer: FOOTER_ACCOUNT.en,
    },
  },
  'account-deleted-by-admin': {
    uk: {
      subject: 'Обліковий запис видалено',
      preheader: 'Портфель і способи входу видалено.',
      body: [
        '12.11.2026 о 10:40 за київським часом адміністратор видалив Ваш обліковий запис.',
        'Портфель і всі способи входу видалено без можливості відновлення. Резервні копії бази очистяться протягом 35 днів.',
        'Дякуємо, що користувалися Quirenote. Якщо захочете повернутися, подайте нову заявку.',
      ],
      noteLead: 'Маєте запитання?',
      note: 'Напишіть на support@quirenote.com.',
      footer: FOOTER_DELETED.uk,
    },
    en: {
      subject: 'Your account has been deleted',
      preheader: 'Your portfolio and sign-in methods have been deleted.',
      body: [
        'On 12.11.2026 at 10:40 Kyiv time, an administrator deleted your account.',
        'Your portfolio and every way to sign in have been deleted and can’t be restored. Database backups are cleared within 35 days.',
        'Thank you for using Quirenote. If you’d like to return, you’re welcome to apply again.',
      ],
      noteLead: 'Questions?',
      note: 'Write to support@quirenote.com.',
      footer: FOOTER_DELETED.en,
    },
  },
};
const SIGNED_CASES = NOTICES.map((c) => ({ ...c, copy: SIGNED[c.kind][c.language] }));

/** What a reader gets from the text part: its blocks on one line, whatever the 78-column wrap. */
const reading = (text: string) => text.replace(/\s+/g, ' ').trim();
// The welcome opens the app itself; every other button goes to the sign-in page.
const actionUrl = (kind: Kind) => (kind === 'welcome' ? ORIGIN : `${ORIGIN}/sign-in`);
const signedText = (copy: Signed, language: 'uk' | 'en', url: string) =>
  [
    copy.heading ?? copy.subject,
    GREETING[language],
    ...copy.body,
    ...(copy.action ? [copy.action, url] : []),
    ...(copy.note ? [`${copy.noteLead} ${copy.note}`] : []),
    CLOSING[language],
    '--',
    copy.footer,
    `Quirenote · ${ORIGIN}`,
  ].join(' ');
const stripTags = (fragment: string) =>
  fragment.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, '');
const headingOf = (html: string) => stripTags(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '');
const actionHref = (html: string) =>
  html.match(/<a\b(?=[^>]*\bdata-action)[^>]*\bhref="([^"]*)"/)?.[1];

describe('the notices', () => {
  // Blocks in the spec's order, the greeting and closing round them: a missing or reordered
  // paragraph, a wrong note or the account footer on the deleted account all fail it.
  it.each(SIGNED_CASES)(
    '$kind/$language carries the signed copy, block for block',
    async ({ kind, language, copy }) => {
      const { subject, preheader, html, text } = await rendered(kind, language);
      expect(subject).toBe(copy.subject);
      expect(preheader).toBe(copy.preheader);
      expect(html).toContain(copy.preheader);
      expect(reading(text)).toBe(signedText(copy, language, actionUrl(kind)));
    },
  );

  // Only the scheduled message's heading carries the day: its subject stays short in the inbox.
  it.each(SIGNED_CASES)(
    '$kind/$language heads the message with the signed heading, and titles it by the subject',
    async ({ kind, language, copy }) => {
      const { html } = await rendered(kind, language);
      expect(headingOf(html)).toBe(copy.heading ?? copy.subject);
      expect(html.match(/<title>[^<]*<\/title>/g)).toEqual([`<title>${copy.subject}</title>`]);
    },
  );

  it.each(SIGNED_CASES)(
    '$kind/$language acts only where the spec draws a button, to the page it names',
    async ({ kind, language, copy }) => {
      const { html, text } = await rendered(kind, language);
      expect(actionHref(html)).toBe(copy.action ? actionUrl(kind) : undefined);
      expect(text.split('\n').includes(actionUrl(kind))).toBe(copy.action !== undefined);
      expect(text.split('\n').every((line) => line.length <= 78)).toBe(true);
    },
  );

  it.each(LANGUAGES)(
    'the welcome in %s opens the app itself, not the sign-in page',
    async (language) => {
      const { html, text } = await rendered('welcome', language);
      expect(actionHref(html)).toBe(ORIGIN);
      expect(text.split('\n')).toContain(ORIGIN);
      expect(`${html}${text}`).not.toContain('/sign-in');
    },
  );

  // The welcome names no moment, so it has no date to show.
  it.each(SIGNED_CASES.filter(({ kind }) => kind !== 'welcome'))(
    '$kind/$language shows every date as dd.MM.yyyy, never as stored',
    async ({ kind, language }) => {
      const { html, text } = await rendered(kind, language);
      expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(text).toMatch(/\b\d{2}\.\d{2}\.\d{4}\b/);
    },
  );

  it.each(LANGUAGES)('the welcome in %s names no date or time, and no note', async (language) => {
    const { subject, preheader, text } = await rendered('welcome', language);
    for (const part of [subject, preheader, text])
      expect(part).not.toMatch(/\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2}|\b\d{1,2}:\d{2}\b/);
    // The footer names the address on every letter, so a note would make a second mention.
    expect(text.split('support@quirenote.com')).toHaveLength(2);
  });

  // The stored day is `2026-12-07`; the reader gets 07.12.2026, in the heading, the pre-header and
  // the body, and the subject, which the inbox line shows, carries no day at all.
  it.each(LANGUAGES)(
    'writes the scheduled day in %s as 07.12.2026, never as 2026-12-07',
    async (language) => {
      const { subject, preheader, html, text } = await rendered('deletion-scheduled', language);
      expect(headingOf(html)).toMatch(/ 07\.12\.2026$/);
      expect(preheader).toContain('07.12.2026');
      expect(subject).not.toMatch(/\d/);
      expect(`${html}${text}`).not.toContain('2026-12-07');
    },
  );

  // The day is the route's stored one and the instant the press's: neither is a sample baked in.
  it.each(LANGUAGES)('follows the params it is given, in %s', async (language) => {
    const { preheader, html, text } = await render('deletion-scheduled', language, {
      origin: ORIGIN,
      requestedAt: '2027-01-05T08:15:00.000Z',
      lastDay: '2027-02-04',
    });
    expect(headingOf(html)).toContain('04.02.2027');
    expect(preheader).toContain('04.02.2027');
    expect(reading(text)).toContain('05.01.2027');
    expect(reading(text)).toContain('10:15');
    expect(reading(text)).not.toContain('07.12.2026');
  });

  // The instant is the relay's clock at the registration or the delete, not the sample's: 08:15Z is
  // 10:15 in Kyiv.
  const AT = '2027-01-05T08:15:00.000Z';
  it.each(
    (
      [
        { kind: 'passkey-added', params: { origin: ORIGIN, addedAt: AT }, sampleDay: '07.11.2026' },
        {
          kind: 'passkey-removed',
          params: { origin: ORIGIN, removedAt: AT },
          sampleDay: '29.12.2026',
        },
      ] as const
    ).flatMap((notice) => LANGUAGES.map((language) => ({ ...notice, language }))),
  )(
    'the $kind notice follows the instant it is given, in $language',
    async ({ kind, params, sampleDay, language }) => {
      const { preheader, html, text } = await render(kind, language, params);
      for (const part of [preheader, stripTags(html), reading(text)]) {
        expect(part).toContain('05.01.2027');
        expect(part).toContain('10:15');
        expect(part).not.toContain(sampleDay);
        expect(part).not.toContain('14:41');
      }
    },
  );

  // The footer names the address on every letter, so a second mention in the text is the note's.
  it.each(WRITE_TO_SUPPORT_CASES)(
    '$kind/$language names the support address, in its text and in its html',
    async ({ kind, language }) => {
      const { html, text } = await rendered(kind, language);
      expect(text.split('support@quirenote.com').length).toBeGreaterThan(2);
      expect(html).toContain('support@quirenote.com');
    },
  );

  // The route cannot tell a deletion on request from one for a breach, so the letter gives no reason.
  it.each(LANGUAGES)('the admin’s delete letter in %s claims no request', async (language) => {
    const { subject, preheader, html, text } = await rendered('account-deleted-by-admin', language);
    for (const part of [subject, preheader, stripTags(html), text])
      expect(part).not.toMatch(/прохання|request/i);
  });

  // The time is Kyiv's, and the day is Kyiv's with it: 22:30 UTC in November is already tomorrow,
  // and in July Kyiv is three hours ahead, not two.
  it.each([
    ['2026-11-07T22:30:00.000Z', '08.11.2026 о 00:30', '08.11.2026 at 00:30'],
    ['2026-07-07T11:32:00.000Z', '07.07.2026 о 14:32', '07.07.2026 at 14:32'],
  ])('writes %s in Kyiv time', async (cancelledAt, uk, en) => {
    const read = async (language: 'uk' | 'en') =>
      reading((await render('deletion-cancelled', language, { origin: ORIGIN, cancelledAt })).text);
    expect(await read('uk')).toContain(`${uk} за київським часом`);
    expect(await read('en')).toContain(`On ${en} Kyiv time`);
  });
});

describe('links stay on the environment’s own origin', () => {
  // Dev is behind basic auth, so a mail client's request for an image there gets a 401: the two
  // plates come from the public site in every environment, and nothing else leaves the origin.
  const DEV = 'https://dev.quirenote.com';
  const PLATES = [
    'https://quirenote.com/email/mark-light.png',
    'https://quirenote.com/email/mark-dark.png',
  ];
  const CASES = [
    { env: 'production', origin: ORIGIN },
    { env: 'dev', origin: DEV },
  ].flatMap((environment) => ALL.map((c) => ({ ...environment, ...c })));
  const renderedOn = async (kind: Kind, language: (typeof LANGUAGES)[number], origin: string) =>
    render(kind, language, { ...SAMPLE[kind], origin } as never);
  const attributes = (html: string, name: 'href' | 'src') =>
    [...html.matchAll(new RegExp(`\\b${name}="([^"]*)"`, 'g'))].map((m) => m[1]);
  const img = (src: string) => `<img src="${src}" alt="Quirenote">`;
  const link = (href: string) => `<a href="${href}">x</a>`;

  it.each(CASES)(
    '$env/$kind/$language takes both plates from the public site',
    async ({ kind, language, origin }) => {
      const { html } = await renderedOn(kind, language, origin);
      expect(new Set(attributes(html, 'src'))).toEqual(new Set(PLATES));
    },
  );

  it.each(CASES)(
    '$env/$kind/$language links only to the origin passed in',
    async ({ kind, language, origin }) => {
      const { html } = await renderedOn(kind, language, origin);
      const hrefs = attributes(html, 'href');
      expect(hrefs.length).toBeGreaterThan(0);
      for (const url of hrefs)
        expect(url === origin || url.startsWith(`${origin}/`), url).toBe(true);
    },
  );

  it.each(PLATES)('lets %s through as an image, for dev and for production', (plate) => {
    for (const origin of [DEV, ORIGIN])
      expect(() => assertLinksOn(img(plate), origin)).not.toThrow();
  });

  // The exception is the two addresses exactly, and only as an image: no prefix, host or path
  // rule, so nothing else on the public site gets through for dev.
  it.each([
    ['a link to the public site', link('https://quirenote.com')],
    ['a link to a page of the public site', link('https://quirenote.com/sign-in')],
    ['a link to a plate’s own address', link(PLATES[0])],
    ['a link to the public site, beside a plate', img(PLATES[0]) + link('https://quirenote.com')],
    ['another image on the public site', img('https://quirenote.com/email/logo.png')],
    ['an image elsewhere on the public site', img('https://quirenote.com/favicon.svg')],
    ['a plate with a query added', img(`${PLATES[0]}?v=2`)],
    ['a plate with a fragment added', img(`${PLATES[1]}#x`)],
    ['a plate with a path added', img(`${PLATES[1]}/x`)],
    ['a plate with a character added', img(`${PLATES[0]}x`)],
    ['a plate over http', img(PLATES[0].replace('https:', 'http:'))],
    ['a plate’s path on another host', img('https://evil.example/email/mark-light.png')],
    ['a plate’s host as a prefix', img('https://quirenote.com.evil.example/email/mark-dark.png')],
    ['a plate’s address inside another address', img(`https://evil.example/?u=${PLATES[0]}`)],
    ['an image on another host', img('https://evil.example/a.png')],
  ])('refuses for dev: %s', (_, html) => {
    expect(() => assertLinksOn(html, DEV)).toThrow();
  });

  it('refuses an http: origin, and an origin with a path', async () => {
    await expect(render('code', 'uk', { origin: 'http://quirenote.com' })).rejects.toThrow();
    await expect(render('code', 'uk', { origin: 'https://quirenote.com/x' })).rejects.toThrow();
  });

  it('refuses a link off the origin, and any http: link', () => {
    const page = (href: string) => `<p><a href="${href}">x</a></p>`;
    expect(() => assertLinksOn(page(`${ORIGIN}/sign-in`), ORIGIN)).not.toThrow();
    expect(() => assertLinksOn(page('https://quirenote.com.evil.example/'), ORIGIN)).toThrow();
    expect(() => assertLinksOn(page('https://dev.quirenote.com/'), ORIGIN)).toThrow();
    expect(() => assertLinksOn(page('http://quirenote.com/'), ORIGIN)).toThrow();
    expect(() => assertLinksOn('<img src="https://x.example/a.png">', ORIGIN)).toThrow();
  });
});

// THE PALETTE IS A COPY OF `src/index.css`, and mail cannot read a custom property, so the copy
// is held to the stylesheet rather than to hexes written here.
const here = dirname(fileURLToPath(import.meta.url));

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

// The stylesheet read as mark.test.ts reads it: comments stripped quote-aware, each theme a rule
// body matched on its braces, and the last declaration taken, as the browser does.
const CSS = stripCss(
  readFileSync(join(here, '..', '..', '..', 'src', 'index.css'), 'utf8'),
  'index.css',
);

const BLOCKS = themeBlocks(CSS);

describe('every colour is a src/index.css token', () => {
  it('holds each palette entry equal to its token, in both themes', () => {
    for (const theme of ['light', 'dark'] as const)
      for (const [token, hex] of Object.entries(PALETTE[theme]))
        expect(hex, `${theme} ${token}`).toBe(resolve(BLOCKS, theme, token));
  });

  it('writes no hex outside the palette, in the source or the output', async () => {
    const allowed = new Set(Object.values(PALETTE).flatMap((t) => Object.values(t)));
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    for (const path of files(here).filter(
      (p) => !p.endsWith('.test.ts') && !p.endsWith('palette.ts'),
    ))
      expect(
        stripTs(readFileSync(path, 'utf8'), path).match(/#[0-9a-fA-F]{3,8}\b/g) ?? [],
        path,
      ).toEqual([]);
    for (const { kind, language } of ALL) {
      const { html } = await rendered(kind, language);
      for (const hex of html.match(/#[0-9a-fA-F]{6}\b/g) ?? [])
        expect(allowed).toContain(hex.toLowerCase());
    }
  });
});
