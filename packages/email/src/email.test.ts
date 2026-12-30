import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { makeFormat } from '@quirenote/core/money';

import {
  channels,
  composite,
  declaredIn,
  mixOf,
  resolve,
  stripCss,
  themeBlocks,
  type Theme,
} from '../../../src/__fixtures__/palette.ts';
import { KINDS, LANGUAGES, assertLinksOn, render, type Kind, type Params } from './index.ts';
// A namespace, so a name palette.ts does not export yet fails the tests that read it, not the file.
import * as palette from './palette.ts';

const { PALETTE } = palette;

// The spec is docs/superpowers/specs/2026-11-07-email/README.md. Its sample values are used here,
// so a render can be laid beside the signed frames.
const ORIGIN = 'https://quirenote.com';
// An English date joins its parts with no-break spaces, so a client never wraps inside one.
const nb = (date: string) => date.replace(/ /g, '\u00A0');
const SUPPORT = 'support@quirenote.com';
const MAILTO = `mailto:${SUPPORT}`;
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
// which claims no reason: its route cannot tell a request from a breach. The English dates are
// *The latest design*'s: the app's own `d MMM yyyy`; Ukrainian stays `dd.MM.yyyy`.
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
      preheader: `On ${nb('7 Nov 2026')} at 14:41. If this was you, no action is needed.`,
      body: [
        `On ${nb('7 Nov 2026')} at 14:41 Kyiv time, a passkey was added to your account. You can now use it to sign in instead of a password.`,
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
      preheader: `On ${nb('29 Dec 2026')} at 14:41. If this was you, no action is needed.`,
      body: [
        `On ${nb('29 Dec 2026')} at 14:41 Kyiv time, a passkey was deleted from your account. It can no longer be used to sign in.`,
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
      preheader: `After ${nb('7 Dec 2026')}. You can cancel until the end of that day.`,
      heading: `Your account will be deleted after ${nb('7 Dec 2026')}`,
      body: [
        `On ${nb('7 Nov 2026')} at 14:32 Kyiv time, you asked for your account to be deleted in 30 days.`,
        'This will delete your portfolio — the assets, transactions and prices you entered — and every way to sign in. Database backups are cleared within 35 days.',
        `If you change your mind, sign in by the end of ${nb('7 Dec 2026')} and press “Cancel deletion”.`,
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
        `On ${nb('9 Nov 2026')} at 09:10 Kyiv time, the deletion of your account was cancelled. Your account and portfolio remain unchanged.`,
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
        `On ${nb('8 Dec 2026')} at 00:05 Kyiv time, your account was deleted, as you requested.`,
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
        `On ${nb('7 Nov 2026')} at 16:05 Kyiv time, an administrator disabled your account. You can’t sign in for now, and all sessions have ended. Your data is kept.`,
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
        `On ${nb('10 Nov 2026')} at 11:20 Kyiv time, an administrator enabled your account again. You can sign in as before, and your data is unchanged.`,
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
        `On ${nb('12 Nov 2026')} at 10:40 Kyiv time, an administrator deleted your account.`,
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

/** What a reader gets from the text part: its blocks on one line, whatever the 78-column wrap.
 *  A no-break space is not a wrap, so it stays one. */
const reading = (text: string) => text.replace(/[ \t\r\n]+/g, ' ').trim();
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
// Ukrainian is `dd.MM.yyyy`; English is the app's `d MMM yyyy`, no leading zero, no-break spaces.
const UK_DATE = /\b\d{2}\.\d{2}\.\d{4}\b/;
const EN_DATE = /\b[1-9]\d?\u00A0(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\u00A0\d{4}\b/;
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
    '$kind/$language shows every date in its language’s form, never as stored',
    async ({ kind, language }) => {
      const { html, text } = await rendered(kind, language);
      expect(html).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(text).toMatch(language === 'uk' ? UK_DATE : EN_DATE);
    },
  );

  it.each(LANGUAGES)('the welcome in %s names no date or time, and no note', async (language) => {
    const { subject, preheader, text } = await rendered('welcome', language);
    for (const part of [subject, preheader, text])
      expect(part).not.toMatch(
        /\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2}|\b\d{1,2}:\d{2}\b|\b\d{1,2}\s[A-Z][a-z]{2}\s\d{4}\b/,
      );
    // The footer names the address on every letter, so a note would make a second mention.
    expect(text.split('support@quirenote.com')).toHaveLength(2);
  });

  // The stored day is `2026-12-07`; the reader gets it in their language's form: the heading, the
  // pre-header and the body, and the subject, which the inbox line shows, carries no day at all.
  it.each(LANGUAGES)(
    'writes the scheduled day in %s in that language’s form, never as 2026-12-07',
    async (language) => {
      const day = { uk: '07.12.2026', en: nb('7 Dec 2026') }[language];
      const { subject, preheader, html, text } = await rendered('deletion-scheduled', language);
      expect(headingOf(html).endsWith(` ${day}`)).toBe(true);
      expect(preheader).toContain(day);
      expect(subject).not.toMatch(/\d/);
      expect(`${html}${text}`).not.toContain('2026-12-07');
    },
  );

  // The day is the route's stored one and the instant the press's: neither is a sample baked in.
  it.each(LANGUAGES)('follows the params it is given, in %s', async (language) => {
    const [lastDay, day, sampleDay] = {
      uk: ['04.02.2027', '05.01.2027', '07.12.2026'],
      en: [nb('4 Feb 2027'), nb('5 Jan 2027'), nb('7 Dec 2026')],
    }[language];
    const { preheader, html, text } = await render('deletion-scheduled', language, {
      origin: ORIGIN,
      requestedAt: '2027-01-05T08:15:00.000Z',
      lastDay: '2027-02-04',
    });
    expect(headingOf(html)).toContain(lastDay);
    expect(preheader).toContain(lastDay);
    expect(reading(text)).toContain(day);
    expect(reading(text)).toContain('10:15');
    expect(reading(text)).not.toContain(sampleDay);
  });

  // The instant is the relay's clock at the registration or the delete, not the sample's: 08:15Z is
  // 10:15 in Kyiv.
  const AT = '2027-01-05T08:15:00.000Z';
  it.each(
    (
      [
        {
          kind: 'passkey-added',
          params: { origin: ORIGIN, addedAt: AT },
          sampleDay: { uk: '07.11.2026', en: nb('7 Nov 2026') },
        },
        {
          kind: 'passkey-removed',
          params: { origin: ORIGIN, removedAt: AT },
          sampleDay: { uk: '29.12.2026', en: nb('29 Dec 2026') },
        },
      ] as const
    ).flatMap((notice) => LANGUAGES.map((language) => ({ ...notice, language }))),
  )(
    'the $kind notice follows the instant it is given, in $language',
    async ({ kind, params, sampleDay, language }) => {
      const day = { uk: '05.01.2027', en: nb('5 Jan 2027') }[language];
      const { preheader, html, text } = await render(kind, language, params);
      for (const part of [preheader, stripTags(html), reading(text)]) {
        expect(part).toContain(day);
        expect(part).toContain('10:15');
        expect(part).not.toContain(sampleDay[language]);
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
    ['2026-11-07T22:30:00.000Z', '08.11.2026 о 00:30', `${nb('8 Nov 2026')} at 00:30`],
    ['2026-07-07T11:32:00.000Z', '07.07.2026 о 14:32', `${nb('7 Jul 2026')} at 14:32`],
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

  // The support address is the one link that is not on the origin, and every footer carries it.
  it.each(CASES)(
    '$env/$kind/$language links only to the origin passed in, and to the support address',
    async ({ kind, language, origin }) => {
      const { html } = await renderedOn(kind, language, origin);
      const hrefs = attributes(html, 'href');
      expect(hrefs.length).toBeGreaterThan(0);
      for (const url of hrefs)
        expect(url === origin || url.startsWith(`${origin}/`) || url === MAILTO, url).toBe(true);
      expect(hrefs).toContain(MAILTO);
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

  it('lets the support address through as a link, for dev and for production', () => {
    for (const origin of [DEV, ORIGIN])
      expect(() => assertLinksOn(link(MAILTO), origin)).not.toThrow();
  });

  // The exception is that one href exactly: no other address, case, query or recipient, and not
  // as an image.
  it.each([
    ['as an image', img(MAILTO)],
    ['with a subject added', link(`${MAILTO}?subject=x`)],
    ['for another address', link('mailto:other@quirenote.com')],
    ['as the start of a longer host', link(`${MAILTO}.evil.example`)],
    ['with the scheme in capitals', link(`MAILTO:${SUPPORT}`)],
    ['with the address in capitals', link('mailto:Support@quirenote.com')],
    ['with a second recipient', link(`${MAILTO},evil@example.com`)],
  ])('refuses the support address %s, for dev and for production', (_, html) => {
    for (const origin of [DEV, ORIGIN]) expect(() => assertLinksOn(html, origin)).toThrow();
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
const THEMES = ['light', 'dark'] as const;

const glassOf = (theme: Theme) => {
  expect(palette.GLASS, 'palette.ts exports GLASS').toBeDefined();
  return palette.GLASS[theme];
};
const shadowGlass = () => {
  expect(palette.SHADOW_GLASS, 'palette.ts exports SHADOW_GLASS').toBeDefined();
  return palette.SHADOW_GLASS;
};
/** A token as the opaque colour it paints on the card: a translucent one flattened onto it, an
 *  opaque one as it is. */
const overCard = (theme: Theme, name: string) => {
  const value = declaredIn(BLOCKS[theme], name) ?? declaredIn(BLOCKS.light, name);
  return value?.startsWith('color-mix(')
    ? composite(mixOf(BLOCKS, theme, name), resolve(BLOCKS, theme, 'card'))
    : resolve(BLOCKS, theme, name);
};
/** A declaration's value without the spacing round commas and `!important`, which a minifier
 *  and a reader both treat as nothing. */
const tight = (value: string) =>
  value
    .trim()
    .replace(/\s*,\s*/g, ',')
    .replace(/\s*!important$/, '!important');

describe('every colour is a src/index.css token', () => {
  it('holds each palette entry equal to its token, in both themes', () => {
    for (const theme of ['light', 'dark'] as const)
      for (const [token, hex] of Object.entries(PALETTE[theme]))
        expect(hex, `${theme} ${token}`).toBe(resolve(BLOCKS, theme, token));
  });

  // Each bevel is the token over `card`, flat, since classic Outlook reads no translucent colour.
  it('holds the bevels and the glow spots to their tokens, in both themes', () => {
    for (const theme of THEMES) {
      const glass = glassOf(theme);
      expect(Object.keys(glass).sort(), theme).toEqual([
        'glass-bevel-bottom',
        'glass-bevel-top',
        'glow',
      ]);
      for (const name of ['glass-bevel-top', 'glass-bevel-bottom'] as const)
        expect(glass[name], `${theme} ${name}`).toBe(overCard(theme, name));
      expect(glass.glow, `${theme} glow`).toHaveLength(4);
      glass.glow.forEach((spot, i) => {
        const peak = mixOf(BLOCKS, theme, `glow-${i + 1}-peak`);
        expect(spot.rgb, `${theme} glow-${i + 1}`).toBe(peak.ch.join(','));
        expect(spot.peak, `${theme} glow-${i + 1}-peak`).toBeCloseTo(peak.alpha, 10);
      });
    }
  });

  // Light's `shadow-glass` is `glass-shade` at an alpha; dark's casts none, so dark clears it.
  it('holds SHADOW_GLASS to light’s --shadow-glass, and dark’s casts none', () => {
    const token = (theme: Theme) =>
      BLOCKS[theme].match(/--shadow-glass:\s*([^;]+);/)?.[1].replace(/\s+/g, ' ');
    const shadow = token('light')?.match(
      /^(.+?) color-mix\(in srgb, var\(--color-([a-z0-9-]+)\) ([0-9.]+)%, transparent\)$/,
    );
    expect(shadow, 'light’s --shadow-glass is an offset and a mixed token').not.toBeNull();
    const [, offsets, name, percent] = shadow!;
    const rgb = channels(resolve(BLOCKS, 'light', name)).join(',');
    expect(tight(shadowGlass())).toBe(tight(`${offsets} rgba(${rgb},${+percent / 100})`));
    expect(token('dark')).toMatch(/^0 0 #0{4}$/);
  });

  // Mail has no `color-mix()`: the glow and the shadow are the palette's `rgba()` and nothing else.
  it('writes rgba() only as a glow at its peak or at zero, or the glass’s shadow', async () => {
    const flat = (rgba: string) => rgba.replace(/\s+/g, '');
    const allowed = new Set([
      ...THEMES.flatMap((theme) =>
        glassOf(theme).glow.flatMap(({ rgb, peak }) => [`rgba(${rgb},${peak})`, `rgba(${rgb},0)`]),
      ),
      flat(shadowGlass().match(/rgba\([^)]*\)/)![0]),
    ]);
    for (const { kind, language } of ALL) {
      const { html } = await rendered(kind, language);
      for (const rgba of html.match(/rgba\([^)]*\)/g) ?? [])
        expect(allowed, `${kind}/${language}`).toContain(flat(rgba));
    }
  });

  it('writes no hex outside the palette, in the source or the output', async () => {
    const bevels = THEMES.flatMap((theme) => {
      const glass = glassOf(theme);
      return [glass['glass-bevel-top'], glass['glass-bevel-bottom']];
    });
    const allowed = new Set([
      ...Object.values(PALETTE).flatMap((t) => Object.values(t)),
      ...bevels,
    ]);
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    for (const path of files(here).filter(
      (p) => !p.endsWith('.test.ts') && !p.endsWith('palette.ts'),
    )) {
      const code = stripTs(readFileSync(path, 'utf8'), path);
      expect(code.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], path).toEqual([]);
      // The glow and the shadow come from palette.ts's values, never a literal where they are used.
      expect(code.match(/rgba\(\s*\d/g) ?? [], path).toEqual([]);
    }
    for (const { kind, language } of ALL) {
      const { html } = await rendered(kind, language);
      for (const hex of html.match(/#[0-9a-fA-F]{6}\b/g) ?? [])
        expect(allowed).toContain(hex.toLowerCase());
    }
  });
});

// What the signed section *The latest design* fixes, read off the rendered messages. React Email's
// Section puts a style's `padding*` on its cell, and the rest of it and its class on its table.
type Declaration = [property: string, value: string];
const declarationsOf = (css: string): Declaration[] =>
  css
    .split(';')
    .map((declaration) => declaration.trim())
    .filter(Boolean)
    .map((declaration): Declaration => {
      const colon = declaration.indexOf(':');
      return [declaration.slice(0, colon).trim(), tight(declaration.slice(colon + 1))];
    });
const tagsOf = (html: string, tag: string) => html.match(new RegExp(`<${tag}\\b[^>]*>`, 'g')) ?? [];
const attr = (tag: string, name: string) =>
  tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1].replace(/&#x27;/g, "'");
const styleOf = (tag: string) => Object.fromEntries(declarationsOf(attr(tag, 'style') ?? ''));
const withClass = (html: string, tag: string, name: string) =>
  tagsOf(html, tag).filter((open) => attr(open, 'class')?.split(/\s+/).includes(name));
/** The inline style of the one `<tag>` of that class, a property's last declaration winning. */
const inlineOf = (html: string, tag: string, name: string) => {
  const found = withClass(html, tag, name);
  expect(found, `one <${tag}> of class ${name}`).toHaveLength(1);
  return styleOf(found[0]);
};

type Rule = { selector: string; declarations: Declaration[] };
const rulesOf = (css: string): Rule[] =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim(),
    declarations: declarationsOf(body),
  }));
/** What the rules that name `selector` declare, a property's last declaration winning. */
const ruleFor = (rules: Rule[], selector: string) =>
  Object.fromEntries(
    rules
      .filter((rule) => rule.selector.split(',').some((part) => part.trim() === selector))
      .flatMap((rule) => rule.declarations),
  );
/** The message's `<style>`: the rules outside a query, and the dark and the phone blocks. */
function sheetOf(html: string) {
  const css = html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '';
  expect(css, 'a <style>').not.toBe('');
  const media: { query: string; rules: Rule[] }[] = [];
  let rest = '';
  let from = 0;
  for (let at = css.indexOf('@media'); at !== -1; at = css.indexOf('@media', from)) {
    rest += css.slice(from, at);
    const open = css.indexOf('{', at);
    let depth = 0;
    let end = open;
    for (; end < css.length; end++) {
      if (css[end] === '{') depth++;
      else if (css[end] === '}' && --depth === 0) break;
    }
    media.push({
      query: css.slice(at + '@media'.length, open).replace(/\s+/g, ''),
      rules: rulesOf(css.slice(open + 1, end)),
    });
    from = end + 1;
  }
  rest += css.slice(from);
  const block = (query: string) => {
    const found = media.find((m) => m.query.includes(query));
    expect(found, `a @media ${query} block`).toBeDefined();
    return found!.rules;
  };
  return {
    base: rulesOf(rest),
    dark: block('prefers-color-scheme:dark'),
    narrow: block('max-width:599px'),
  };
}

// The spec's four spots by radius and centre; 3 and 4 sit higher than the app's, so the glow ends
// inside a message, not on a hard line in a taller reading pane.
const SPOTS = [
  { radius: 420, at: '85% 0%' },
  { radius: 380, at: '10% 15%' },
  { radius: 420, at: '20% calc(100% - 286px)' },
  { radius: 380, at: '95% calc(100% - 259px)' },
];
/** The `background-image` of a theme: each spot fades from its peak to the same colour at zero. */
const glowOf = (theme: Theme) => {
  const { glow } = glassOf(theme);
  expect(glow, `${theme} glow`).toHaveLength(SPOTS.length);
  return glow
    .map(({ rgb, peak }, i) => {
      const { radius, at } = SPOTS[i];
      return `radial-gradient(circle ${radius}px at ${at},rgba(${rgb},${peak}),rgba(${rgb},0) 68%)`;
    })
    .join(',');
};

const ACTION_KINDS: Kind[] = ['invitation', 'welcome', 'deletion-scheduled', 'account-enabled'];
const ACTIONS = ALL.filter(({ kind }) => ACTION_KINDS.includes(kind));

describe('the latest design: the card', () => {
  it.each(ALL)(
    '$kind/$language lays the card r24 with a lit and a shaded edge, over the glass’s shadow',
    async ({ kind, language }) => {
      const { html } = await rendered(kind, language);
      const card = inlineOf(html, 'table', 'qn-card');
      const { 'glass-bevel-top': lit, 'glass-bevel-bottom': shaded } = glassOf('light');
      expect(card['border-top']).toBe(`1px solid ${lit}`);
      expect(card['border-left']).toBe(`1px solid ${lit}`);
      expect(card['border-right']).toBe(`1px solid ${shaded}`);
      expect(card['border-bottom']).toBe(`1px solid ${shaded}`);
      // Four sides and no shorthand: classic Outlook does not let `border-color` override it.
      expect(card).not.toHaveProperty('border');
      expect(card).not.toHaveProperty('border-color');
      expect(card['border-radius']).toBe('24px');
      // A table keeps a radius only while its borders are separate.
      expect(card['border-collapse']).toBe('separate');
      expect(card.background ?? card['background-color']).toBe(PALETTE.light.card);
      expect(card['box-shadow']).toBe(tight(shadowGlass()));
    },
  );

  it.each(ALL)('$kind/$language insets the card 24 and pads it 28', async ({ kind, language }) => {
    const { html } = await rendered(kind, language);
    expect(inlineOf(html, 'td', 'qn-outer').padding).toBe('24px');
    expect(inlineOf(html, 'td', 'qn-inner').padding).toBe('28px');
  });

  it.each(ALL)('$kind/$language sets the wordmark 12 from the plate', async (c) => {
    const { html } = await rendered(c.kind, c.language);
    const cellBefore = (next: string) => {
      const open = html.match(new RegExp(`<td\\b[^>]*>(?=${next})`))?.[0];
      expect(open, `the cell before ${next}`).toBeDefined();
      return styleOf(open!);
    };
    const plate = cellBefore('<img\\b[^>]*\\bclass="qn-mark-light"');
    const wordmark = cellBefore('quirenote</td>');
    const side = (style: Record<string, string>, property: string) =>
      parseFloat(style[property] ?? '0');
    expect(side(plate, 'padding-right') + side(wordmark, 'padding-left')).toBe(12);
  });

  it.each(COGNITO)(
    '$kind/$language boxes the credential at r16, whatever its height',
    async ({ kind, language }) => {
      const { html } = await rendered(kind, language);
      const panel = inlineOf(html, 'table', 'qn-panel');
      expect(panel['border-radius']).toBe('16px');
      expect(panel['border-collapse']).toBe('separate');
    },
  );

  // An address has no space to wrap at, so a long one widened the card past a phone's edge. Gmail
  // strips `overflow-wrap`, and `overflow-wrap: break-word` does not narrow a table's cell.
  it.each(LANGUAGES)(
    'the invitation in %s breaks an address longer than its box',
    async (language) => {
      const { html } = await rendered('invitation', language);
      const value = html.match(/<p\b[^>]*>(?=reader@example\.com<)/)?.[0];
      expect(value, 'the address’s own paragraph').toBeDefined();
      expect(styleOf(value!)['word-break']).toBe('break-word');
    },
  );

  it.each(ACTIONS)('$kind/$language keeps the button as wide as its label', async (c) => {
    const { html } = await rendered(c.kind, c.language);
    expect(inlineOf(html, 'a', 'qn-button').display).toBe('inline-block');
  });

  // The app's signed-out card: 12 from the page, r24, all four edges; no longer full-bleed.
  it.each(ALL)('$kind/$language keeps the card a card under 600', async ({ kind, language }) => {
    const { narrow } = sheetOf((await rendered(kind, language)).html);
    expect(ruleFor(narrow, '.qn-outer')).toEqual({ padding: '12px!important' });
    expect(ruleFor(narrow, '.qn-inner')).toEqual({ padding: '22px!important' });
    expect(ruleFor(narrow, '.qn-button')).toMatchObject({
      display: 'block!important',
      'text-align': 'center!important',
    });
    const properties = narrow.flatMap((rule) => rule.declarations.map(([property]) => property));
    expect(properties.filter((property) => /radius|border.*width/.test(property))).toEqual([]);
  });

  it.each(ALL)('$kind/$language restates the edge in dark and casts no shadow', async (c) => {
    const { dark } = sheetOf((await rendered(c.kind, c.language)).html);
    const { 'glass-bevel-top': lit, 'glass-bevel-bottom': shaded } = glassOf('dark');
    const card = ruleFor(dark, '.qn-card');
    // Top, right, bottom, left.
    expect(card['border-color']).toBe(`${lit} ${shaded} ${shaded} ${lit}!important`);
    expect(card['box-shadow']).toBe('none!important');
    expect(card.background ?? card['background-color']).toBe(`${PALETTE.dark.card}!important`);
  });
});

describe('the latest design: the glow', () => {
  it.each(ALL)('$kind/$language lays the four spots on the full-width block', async (c) => {
    const { html } = await rendered(c.kind, c.language);
    const articles = tagsOf(html, 'div').filter((open) => attr(open, 'role') === 'article');
    expect(articles).toHaveLength(1);
    expect((attr(articles[0], 'class') ?? '').split(/\s+/)).toContain('qn-glow');
    const { base, dark } = sheetOf(html);
    const light = ruleFor(base, '.qn-glow');
    expect(light['background-image']?.replace(/!important$/, '')).toBe(glowOf('light'));
    expect(ruleFor(dark, '.qn-glow')['background-image']).toBe(`${glowOf('dark')}!important`);
    // A client that cannot read a gradient drops a whole shorthand, the page colour with it.
    expect(light).not.toHaveProperty('background');
    expect(ruleFor(dark, '.qn-glow')).not.toHaveProperty('background');
  });

  // Gmail on Android draws no inline gradient, so it lives in <style>, and `page` stays its own
  // inline colour.
  it.each(ALL)(
    '$kind/$language paints no gradient inline, and keeps the page colour inline',
    async ({ kind, language }) => {
      const { html } = await rendered(kind, language);
      expect(html.replace(/<style\b[\s\S]*?<\/style>/, '')).not.toMatch(/gradient/i);
      const body = inlineOf(html, 'body', 'qn-page');
      expect(body.background ?? body['background-color']).toBe(PALETTE.light.page);
    },
  );

  // `background:` in the dark page rule would wipe the glow; the colour alone leaves it.
  it.each(ALL)('$kind/$language sets dark’s page colour alone', async ({ kind, language }) => {
    const { dark } = sheetOf((await rendered(kind, language)).html);
    // Body copies its background onto a classless inner cell, which the rule reaches by position.
    for (const selector of ['.qn-page', '.qn-page>table>tbody>tr>td']) {
      const page = ruleFor(dark, selector);
      expect(page['background-color'], selector).toBe(`${PALETTE.dark.page}!important`);
      expect(page, selector).not.toHaveProperty('background');
    }
  });
});

// The visible mentions of the address, by place: a message's note or body, and the footer. The
// hidden pre-header may name it too; that is not a mention a reader sees.
const mentionsOf = (kind: Kind, language: (typeof LANGUAGES)[number]) => {
  const count = (text: string) => text.split(SUPPORT).length - 1;
  if (kind === 'invitation' || kind === 'code') return { message: 1, footer: 1 };
  const copy = SIGNED[kind][language];
  const message = [copy.heading, ...copy.body, copy.noteLead, copy.note].join(' ');
  return { message: count(message), footer: count(copy.footer) };
};

describe('the latest design: the support address', () => {
  it.each(ALL)('$kind/$language links every visible mention', async ({ kind, language }) => {
    const { html } = await rendered(kind, language);
    const visible = html.slice(html.indexOf('role="article"'));
    // Every mention is the text of a link: nothing is left once the links are taken out.
    expect(visible.replace(/<a\b[^>]*>[\s\S]*?<\/a>/g, '')).not.toContain(SUPPORT);
    const footerAt = visible.indexOf('data-text-footer="true"');
    expect(footerAt).toBeGreaterThan(-1);
    const links = [...visible.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)]
      .map((match) => ({
        at: match.index ?? 0,
        open: match[0].match(/^<a\b[^>]*>/)![0],
        text: stripTags(match[1]),
      }))
      .filter(({ open, text }) => text.includes(SUPPORT) || attr(open, 'href')?.includes(SUPPORT));
    const mentions = mentionsOf(kind, language);
    expect(links.filter(({ at }) => at < footerAt)).toHaveLength(mentions.message);
    expect(links.filter(({ at }) => at > footerAt)).toHaveLength(mentions.footer);
    for (const { at, open, text } of links) {
      expect(attr(open, 'href')).toBe(MAILTO);
      expect(text).toBe(SUPPORT);
      // `accent` in the message, `muted` in the footer beside the site's own link.
      const [className, colour] = at < footerAt ? ['qn-link', 'accent'] : ['qn-muted', 'muted'];
      expect(attr(open, 'class')?.split(/\s+/)).toContain(className);
      const style = declarationsOf(attr(open, 'style') ?? '');
      expect(Object.fromEntries(style).color).toBe(PALETTE.light[colour as 'accent' | 'muted']);
      // The last word on the decoration, as the cascade reads the shorthand and its longhand.
      const underlined = style.reduce(
        (on, [property, value]) =>
          property === 'text-decoration' || property === 'text-decoration-line'
            ? value.includes('underline')
            : on,
        false,
      );
      expect(underlined, 'underlined').toBe(true);
    }
    const { dark } = sheetOf(html);
    expect(ruleFor(dark, '.qn-link').color).toBe(`${PALETTE.dark.accent}!important`);
    expect(ruleFor(dark, '.qn-muted').color).toBe(`${PALETTE.dark.muted}!important`);
  });

  // The text part prints a link as its text, with no `mailto:`: the address once per mention.
  it.each(ALL)('$kind/$language prints the address in the text once per mention', async (c) => {
    const { text } = await rendered(c.kind, c.language);
    const { message, footer } = mentionsOf(c.kind, c.language);
    expect(text).not.toContain('mailto:');
    expect(text.split(SUPPORT).length - 1).toBe(message + footer);
  });
});

describe('the latest design: dates in English', () => {
  const EN = ALL.filter(({ language }) => language === 'en');
  const UK = ALL.filter(({ language }) => language === 'uk');
  // `reading()` and a pattern with `\s` fold a no-break space into a plain one, so these two tell
  // them apart: every date a message names is joined by U+00A0 alone.
  const SPACED = /\d{1,2}[ \u00A0][A-Z][a-z]{2}[ \u00A0]\d{4}/g;
  const JOINED = /\d{1,2}\u00A0[A-Z][a-z]{2}\u00A0\d{4}/g;
  // The pre-headers that carry a date: the invitation, the scheduled deletion, the passkey notices.
  const DATED_PREHEADERS: Kind[] = [
    'invitation',
    'deletion-scheduled',
    'passkey-added',
    'passkey-removed',
  ];

  it.each(EN)('$kind/en names no date as dd.MM.yyyy, anywhere', async ({ kind, language }) => {
    const { subject, preheader, html, text } = await rendered(kind, language);
    for (const part of [subject, preheader, html, text])
      expect(part).not.toMatch(/\d{2}\.\d{2}\.\d{4}/);
  });

  it.each(UK)('$kind/uk names no English date', async ({ kind, language }) => {
    const { subject, preheader, html, text } = await rendered(kind, language);
    for (const part of [subject, preheader, html, text]) expect(part.match(SPACED)).toBeNull();
  });

  it.each(EN.filter(({ kind }) => kind !== 'welcome' && kind !== 'code'))(
    '$kind/en joins each date with no-break spaces, in the html and the text',
    async ({ kind, language }) => {
      const { preheader, html, text } = await rendered(kind, language);
      const parts = { 'pre-header': preheader, html, text };
      for (const [name, part] of Object.entries(parts))
        expect(part.match(SPACED), name).toEqual(part.match(JOINED));
      expect(html.match(JOINED), 'html').not.toBeNull();
      expect(text.match(JOINED), 'text').not.toBeNull();
      expect(preheader.match(JOINED) !== null, 'pre-header').toBe(DATED_PREHEADERS.includes(kind));
    },
  );

  it('writes the invitation’s pre-header and limit as the signed section does', async () => {
    const en = await rendered('invitation', 'en');
    expect(en.preheader).toBe(
      `Sign in by ${nb('14 Nov 2026')} with the temporary password in this email.`,
    );
    expect(en.html).toContain(en.preheader);
    const limit = `until ${nb('14 Nov 2026')}, 14:32 Kyiv time.`;
    expect(en.html).toContain(limit);
    expect(reading(en.text)).toContain(limit);
  });

  it('leaves the invitation’s Ukrainian dates as they were', async () => {
    const uk = await rendered('invitation', 'uk');
    expect(uk.preheader).toBe('Увійдіть до 14.11.2026 з тимчасовим паролем із цього листа.');
    expect(uk.html).toContain(uk.preheader);
    expect(uk.html).toContain('до 14.11.2026, 14:32 за київським часом');
  });

  // The signed form is the app's own, so the days typed above are held to its formatter.
  it('writes each English day as the app’s own date does', () => {
    const f = makeFormat('en');
    for (const [iso, shown] of [
      ['2026-11-07', '7 Nov 2026'],
      ['2026-11-08', '8 Nov 2026'],
      ['2026-11-09', '9 Nov 2026'],
      ['2026-11-10', '10 Nov 2026'],
      ['2026-11-12', '12 Nov 2026'],
      ['2026-11-14', '14 Nov 2026'],
      ['2026-12-07', '7 Dec 2026'],
      ['2026-12-08', '8 Dec 2026'],
      ['2026-12-29', '29 Dec 2026'],
      ['2026-07-07', '7 Jul 2026'],
      ['2027-01-05', '5 Jan 2027'],
      ['2027-02-04', '4 Feb 2027'],
    ])
      expect(f.date(iso), iso).toBe(nb(shown));
  });
});
