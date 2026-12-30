import type { Lang } from '@quirenote/core/money';

/** The address the copy below names, which the layout turns into a link. */
export const SUPPORT = 'support@quirenote.com';

// The signed copy, from the spec's tables (docs/superpowers/specs/2026-11-07-email/README.md).
// «Ви» is capitalised in mail and lower case in the app (*Voice*).
export const SHARED: Record<Lang, { greeting: string; closing: [string, string]; orOpen: string }> =
  {
    uk: {
      greeting: 'Вітаємо!',
      closing: ['З повагою,', 'команда Quirenote'],
      orOpen: 'Або відкрийте:',
    },
    en: {
      greeting: 'Hello,',
      closing: ['Best regards,', 'The Quirenote team'],
      orOpen: 'Or open:',
    },
  };

// An account that is gone is spoken of in the past.
const FOOTER_DELETED: Record<Lang, string> = {
  uk: 'Ви отримали цей лист, бо мали обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com.',
  en: 'You’re receiving this email because you had a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com.',
};

const FOOTER_ACCOUNT: Record<Lang, string> = {
  uk: 'Ви отримали цей лист, бо маєте обліковий запис у Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com.',
  en: 'You’re receiving this email because you have a Quirenote account. If you have any questions, reply to this email or write to support@quirenote.com.',
};

export const INVITATION = {
  uk: {
    subject: 'Вашу заявку схвалено',
    preheader: (day: string) => `Увійдіть до ${day} з тимчасовим паролем із цього листа.`,
    intro:
      'Дякуємо за інтерес до Quirenote — застосунку для обліку інвестицій: ОВДП, REIT та ін. Ми схвалили Вашу заявку, тож для Вас було створено обліковий запис.',
    address: 'Адреса',
    password: 'Тимчасовий пароль',
    validity: (until: string) =>
      `Тимчасовий пароль діє лише для першого входу — до ${until} за київським часом. Після входу важливо встановити власний пароль.`,
    action: 'Увійти',
    noteLead: 'Не подавали заявку?',
    note: 'Напишіть на support@quirenote.com, і ми видалимо обліковий запис. Ми ніколи не просимо надсилати нам пароль.',
    footer:
      'Ви отримали цей лист, бо з цієї адреси подали заявку на доступ до Quirenote. Якщо маєте запитання, відповідайте на цей лист або пишіть на support@quirenote.com.',
  },
  en: {
    subject: 'Your application is approved',
    preheader: (day: string) => `Sign in by ${day} with the temporary password in this email.`,
    intro:
      'Thank you for your interest in Quirenote, an app for tracking your investments: Ukrainian government bonds, REITs and more. We’ve approved your application, so an account has been created for you.',
    address: 'Address',
    password: 'Temporary password',
    validity: (until: string) =>
      `The temporary password is valid for your first sign-in only, until ${until} Kyiv time. After signing in, it’s important to set your own password.`,
    action: 'Sign in',
    noteLead: 'Didn’t apply?',
    note: 'Write to support@quirenote.com, and we’ll delete the account. We never ask you to send us a password.',
    footer:
      'You’re receiving this email because an application to Quirenote was made with this address. If you have any questions, reply to this email or write to support@quirenote.com.',
  },
} satisfies Record<Lang, unknown>;

export const CODE = {
  uk: {
    subject: 'Ваш код підтвердження',
    preheader: 'Введіть його в Quirenote, щоб продовжити.',
    intro: 'Введіть цей код у Quirenote, щоб продовжити.',
    code: 'Код',
    noteLead: 'Не запитували код?',
    note: 'Просто проігноруйте цей лист — нічого не зміниться. Якщо такі листи надходитимуть знову, напишіть на support@quirenote.com.',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'Your verification code',
    preheader: 'Enter it in Quirenote to continue.',
    intro: 'Enter this code in Quirenote to continue.',
    code: 'Code',
    noteLead: 'Didn’t request a code?',
    note: 'You can ignore this email; nothing will change. If you keep receiving them, write to support@quirenote.com.',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

export const PASSKEY_ADDED = {
  uk: {
    subject: 'Додано новий ключ доступу',
    preheader: (day: string, time: string) =>
      `${day} о ${time}. Якщо це були Ви, нічого робити не потрібно.`,
    added: (day: string, time: string) =>
      `${day} о ${time} за київським часом до Вашого облікового запису додано ключ доступу. Відтепер ним можна входити замість пароля.`,
    ifYou: 'Якщо це були Ви, нічого робити не потрібно.',
    noteLead: 'Це були не Ви?',
    note: 'Якнайшвидше напишіть на support@quirenote.com — ми тимчасово вимкнемо обліковий запис, щоб захистити Ваші дані.',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'A new passkey was added',
    preheader: (day: string, time: string) =>
      `On ${day} at ${time}. If this was you, no action is needed.`,
    added: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, a passkey was added to your account. You can now use it to sign in instead of a password.`,
    ifYou: 'If this was you, no action is needed.',
    noteLead: 'Wasn’t you?',
    note: 'Write to support@quirenote.com as soon as possible, and we’ll temporarily disable the account to protect your data.',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

export const PASSKEY_REMOVED = {
  uk: {
    subject: 'Ключ доступу видалено',
    preheader: (day: string, time: string) =>
      `${day} о ${time}. Якщо це були Ви, нічого робити не потрібно.`,
    removed: (day: string, time: string) =>
      `${day} о ${time} за київським часом з Вашого облікового запису видалено ключ доступу. Увійти ним більше не можна.`,
    ifYou: 'Якщо це були Ви, нічого робити не потрібно.',
    noteLead: 'Це були не Ви?',
    note: 'Якнайшвидше напишіть на support@quirenote.com — ми тимчасово вимкнемо обліковий запис, щоб захистити Ваші дані.',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'A passkey was deleted',
    preheader: (day: string, time: string) =>
      `On ${day} at ${time}. If this was you, no action is needed.`,
    removed: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, a passkey was deleted from your account. It can no longer be used to sign in.`,
    ifYou: 'If this was you, no action is needed.',
    noteLead: 'Wasn’t you?',
    note: 'Write to support@quirenote.com as soon as possible, and we’ll temporarily disable the account to protect your data.',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

export const WELCOME = {
  uk: {
    subject: 'Ласкаво просимо до Quirenote',
    preheader: 'Ваш обліковий запис готовий до роботи.',
    ready:
      'Пароль встановлено — Ваш обліковий запис готовий до роботи. Дякуємо, що обрали Quirenote.',
    start:
      'Почніть з додавання активів і транзакцій: Quirenote розрахує дохідність, виплати й поточну вартість портфеля.',
    action: 'Відкрити Quirenote',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'Welcome to Quirenote',
    preheader: 'Your account is ready to use.',
    ready:
      'Your password is set, and your account is ready to use. Thank you for choosing Quirenote.',
    start:
      'Start by adding your assets and transactions, and Quirenote will calculate your yield, payouts and current portfolio value.',
    action: 'Open Quirenote',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

export const DELETION_SCHEDULED = {
  uk: {
    subject: 'Обліковий запис буде видалено',
    heading: (lastDay: string) => `Обліковий запис буде видалено після ${lastDay}`,
    preheader: (lastDay: string) =>
      `Після ${lastDay}. До кінця цього дня видалення можна скасувати.`,
    requested: (day: string, time: string) =>
      `${day} о ${time} за київським часом Ви попросили видалити обліковий запис через 30 днів.`,
    scope:
      'Буде видалено портфель — активи, транзакції й ціни, які Ви вводили, — і всі способи входу. Резервні копії бази очистяться протягом 35 днів.',
    cancel: (lastDay: string) =>
      `Якщо передумаєте, увійдіть до кінця ${lastDay} й натисніть «Скасувати видалення».`,
    action: 'Увійти й скасувати',
    noteLead: 'Ви не просили видаляти обліковий запис?',
    note: 'Увійдіть, скасуйте видалення й напишіть на support@quirenote.com.',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'Your account will be deleted',
    heading: (lastDay: string) => `Your account will be deleted after ${lastDay}`,
    preheader: (lastDay: string) => `After ${lastDay}. You can cancel until the end of that day.`,
    requested: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, you asked for your account to be deleted in 30 days.`,
    scope:
      'This will delete your portfolio — the assets, transactions and prices you entered — and every way to sign in. Database backups are cleared within 35 days.',
    cancel: (lastDay: string) =>
      `If you change your mind, sign in by the end of ${lastDay} and press “Cancel deletion”.`,
    action: 'Sign in to cancel',
    noteLead: 'Didn’t request this?',
    note: 'Sign in, cancel the deletion and write to support@quirenote.com.',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

export const DELETION_CANCELLED = {
  uk: {
    subject: 'Видалення скасовано',
    preheader: 'Обліковий запис і портфель залишаються без змін.',
    cancelled: (day: string, time: string) =>
      `${day} о ${time} за київським часом видалення облікового запису скасовано. Обліковий запис і портфель залишаються без змін.`,
    ifYou: 'Якщо це були Ви, нічого робити не потрібно.',
    noteLead: 'Це були не Ви?',
    note: 'Отже, хтось інший увійшов у Ваш обліковий запис. Якнайшвидше напишіть на support@quirenote.com.',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'Deletion cancelled',
    preheader: 'Your account and portfolio remain unchanged.',
    cancelled: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, the deletion of your account was cancelled. Your account and portfolio remain unchanged.`,
    ifYou: 'If this was you, no action is needed.',
    noteLead: 'Wasn’t you?',
    note: 'Then someone else has signed in to your account. Write to support@quirenote.com as soon as possible.',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

export const ACCOUNT_DELETED = {
  uk: {
    subject: 'Обліковий запис видалено',
    preheader: 'Портфель і способи входу видалено.',
    deleted: (day: string, time: string) =>
      `${day} о ${time} за київським часом Ваш обліковий запис видалено, як Ви просили.`,
    scope:
      'Портфель і всі способи входу видалено без можливості відновлення. Резервні копії бази очистяться протягом 35 днів.',
    thanks: 'Дякуємо, що користувалися Quirenote. Якщо захочете повернутися, подайте нову заявку.',
    noteLead: 'Ви не просили видаляти обліковий запис?',
    note: 'Напишіть на support@quirenote.com.',
    footer: FOOTER_DELETED.uk,
  },
  en: {
    subject: 'Your account has been deleted',
    preheader: 'Your portfolio and sign-in methods have been deleted.',
    deleted: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, your account was deleted, as you requested.`,
    scope:
      'Your portfolio and every way to sign in have been deleted and can’t be restored. Database backups are cleared within 35 days.',
    thanks:
      'Thank you for using Quirenote. If you’d like to return, you’re welcome to apply again.',
    noteLead: 'Didn’t request this?',
    note: 'Write to support@quirenote.com.',
    footer: FOOTER_DELETED.en,
  },
} satisfies Record<Lang, unknown>;

export const ACCOUNT_DISABLED = {
  uk: {
    subject: 'Обліковий запис вимкнено',
    preheader: 'Дані збережено. Щоб дізнатися причину, напишіть на support@quirenote.com.',
    disabled: (day: string, time: string) =>
      `${day} о ${time} за київським часом адміністратор вимкнув Ваш обліковий запис. Увійти наразі неможливо, усі сеанси завершено. Ваші дані збережено.`,
    noteLead: 'Маєте запитання?',
    note: 'Щоб дізнатися причину, напишіть на support@quirenote.com.',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'Your account has been disabled',
    preheader: 'Your data is kept. To find out why, write to support@quirenote.com.',
    disabled: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, an administrator disabled your account. You can’t sign in for now, and all sessions have ended. Your data is kept.`,
    noteLead: 'Questions?',
    note: 'To find out why, write to support@quirenote.com.',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

export const ACCOUNT_ENABLED = {
  uk: {
    subject: 'Обліковий запис знову активний',
    preheader: 'Можна знову входити. Дані залишилися без змін.',
    enabled: (day: string, time: string) =>
      `${day} о ${time} за київським часом адміністратор знову ввімкнув Ваш обліковий запис. Ви можете входити, як і раніше; дані залишилися без змін.`,
    action: 'Увійти',
    noteLead: 'Не очікували цього листа?',
    note: 'Напишіть на support@quirenote.com.',
    footer: FOOTER_ACCOUNT.uk,
  },
  en: {
    subject: 'Your account is active again',
    preheader: 'You can sign in again. Your data is unchanged.',
    enabled: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, an administrator enabled your account again. You can sign in as before, and your data is unchanged.`,
    action: 'Sign in',
    noteLead: 'Weren’t expecting this email?',
    note: 'Write to support@quirenote.com.',
    footer: FOOTER_ACCOUNT.en,
  },
} satisfies Record<Lang, unknown>;

// It claims no reason: the route that sends it cannot tell a request from a breach.
export const ACCOUNT_DELETED_BY_ADMIN = {
  uk: {
    ...ACCOUNT_DELETED.uk,
    deleted: (day: string, time: string) =>
      `${day} о ${time} за київським часом адміністратор видалив Ваш обліковий запис.`,
    noteLead: 'Маєте запитання?',
  },
  en: {
    ...ACCOUNT_DELETED.en,
    deleted: (day: string, time: string) =>
      `On ${day} at ${time} Kyiv time, an administrator deleted your account.`,
    noteLead: 'Questions?',
  },
} satisfies Record<Lang, unknown>;
