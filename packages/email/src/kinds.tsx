import type { ReactNode } from 'react';

import { kyivDateIso, kyivTimeHm } from '@quirenote/core/dates';
import { makeFormat, type Lang } from '@quirenote/core/money';

import {
  ACCOUNT_DELETED,
  ACCOUNT_DELETED_BY_ADMIN,
  ACCOUNT_DISABLED,
  ACCOUNT_ENABLED,
  CODE,
  DELETION_CANCELLED,
  DELETION_SCHEDULED,
  INVITATION,
  PASSKEY_ADDED,
  PASSKEY_REMOVED,
  WELCOME,
} from './copy';
import { Action, Credential, Note, Paragraph } from './layout';

/** Cognito fills its code, or the temporary password, into this placeholder. */
const COGNITO_CODE = '{####}';

/** The notices' params are text, an ISO instant or a `yyyy-MM-dd` day: they arrive in an
 *  event, which is JSON. */
export type Params = {
  /** `expiresAt` is the instant the temporary password lapses; it is shown in Kyiv time. */
  invitation: { origin: string; email: string; expiresAt: Date };
  code: { origin: string };
  'passkey-added': { origin: string; addedAt: string };
  'passkey-removed': { origin: string; removedAt: string };
  welcome: { origin: string };
  /** `lastDay` is the last day the deletion can be cancelled, as the account's row stores it. */
  'deletion-scheduled': { origin: string; requestedAt: string; lastDay: string };
  'deletion-cancelled': { origin: string; cancelledAt: string };
  'account-deleted': { origin: string; deletedAt: string };
  'account-disabled': { origin: string; disabledAt: string };
  'account-enabled': { origin: string; enabledAt: string };
  'account-deleted-by-admin': { origin: string; deletedAt: string };
};
export type Kind = keyof Params;

export type Message = {
  subject: string;
  preheader: string;
  /** The `h1`, where it says more than the subject. */
  heading?: string;
  footer: string;
  content: ReactNode;
};

/** A day as the app writes it in that language (*Language, numbers, fonts*). */
const shownDay = (language: Lang, iso: string) => makeFormat(language).date(iso);
const kyivDay = (language: Lang, instant: Date) => shownDay(language, kyivDateIso(instant));
/** An ISO instant as its Kyiv day and time. */
const kyivMoment = (language: Lang, iso: string): [day: string, time: string] => {
  const instant = new Date(iso);
  return [kyivDay(language, instant), kyivTimeHm(instant)];
};

const deleted = (
  language: Lang,
  copy: (typeof ACCOUNT_DELETED | typeof ACCOUNT_DELETED_BY_ADMIN)[Lang],
  deletedAt: string,
): Message => ({
  subject: copy.subject,
  preheader: copy.preheader,
  footer: copy.footer,
  content: (
    <>
      <Paragraph>{copy.deleted(...kyivMoment(language, deletedAt))}</Paragraph>
      <Paragraph>{copy.scope}</Paragraph>
      <Paragraph>{copy.thanks}</Paragraph>
      <Note lead={copy.noteLead}>{copy.note}</Note>
    </>
  ),
});

export const KIND: { [K in Kind]: (language: Lang, params: Params[K]) => Message } = {
  invitation(language, { origin, email, expiresAt }) {
    const copy = INVITATION[language];
    const day = kyivDay(language, expiresAt);
    return {
      subject: copy.subject,
      preheader: copy.preheader(day),
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.intro}</Paragraph>
          <Credential
            rows={[
              { label: copy.address, value: email },
              { label: copy.password, value: COGNITO_CODE, secret: true },
            ]}
          />
          <Paragraph>{copy.validity(`${day}, ${kyivTimeHm(expiresAt)}`)}</Paragraph>
          <Action language={language} label={copy.action} href={`${origin}/sign-in`} />
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  code(language) {
    const copy = CODE[language];
    return {
      subject: copy.subject,
      preheader: copy.preheader,
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.intro}</Paragraph>
          <Credential rows={[{ label: copy.code, value: COGNITO_CODE, secret: true }]} />
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  'passkey-added'(language, { addedAt }) {
    const copy = PASSKEY_ADDED[language];
    const moment = kyivMoment(language, addedAt);
    return {
      subject: copy.subject,
      preheader: copy.preheader(...moment),
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.added(...moment)}</Paragraph>
          <Paragraph>{copy.ifYou}</Paragraph>
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  'passkey-removed'(language, { removedAt }) {
    const copy = PASSKEY_REMOVED[language];
    const moment = kyivMoment(language, removedAt);
    return {
      subject: copy.subject,
      preheader: copy.preheader(...moment),
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.removed(...moment)}</Paragraph>
          <Paragraph>{copy.ifYou}</Paragraph>
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  welcome(language, { origin }) {
    const copy = WELCOME[language];
    return {
      subject: copy.subject,
      preheader: copy.preheader,
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.ready}</Paragraph>
          <Paragraph>{copy.start}</Paragraph>
          <Action language={language} label={copy.action} href={origin} />
        </>
      ),
    };
  },
  'deletion-scheduled'(language, { origin, requestedAt, lastDay }) {
    const copy = DELETION_SCHEDULED[language];
    const day = shownDay(language, lastDay);
    return {
      subject: copy.subject,
      heading: copy.heading(day),
      preheader: copy.preheader(day),
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.requested(...kyivMoment(language, requestedAt))}</Paragraph>
          <Paragraph>{copy.scope}</Paragraph>
          <Paragraph>{copy.cancel(day)}</Paragraph>
          <Action language={language} label={copy.action} href={`${origin}/sign-in`} />
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  'deletion-cancelled'(language, { cancelledAt }) {
    const copy = DELETION_CANCELLED[language];
    return {
      subject: copy.subject,
      preheader: copy.preheader,
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.cancelled(...kyivMoment(language, cancelledAt))}</Paragraph>
          <Paragraph>{copy.ifYou}</Paragraph>
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  'account-deleted'(language, { deletedAt }) {
    return deleted(language, ACCOUNT_DELETED[language], deletedAt);
  },
  'account-disabled'(language, { disabledAt }) {
    const copy = ACCOUNT_DISABLED[language];
    return {
      subject: copy.subject,
      preheader: copy.preheader,
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.disabled(...kyivMoment(language, disabledAt))}</Paragraph>
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  'account-enabled'(language, { origin, enabledAt }) {
    const copy = ACCOUNT_ENABLED[language];
    return {
      subject: copy.subject,
      preheader: copy.preheader,
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.enabled(...kyivMoment(language, enabledAt))}</Paragraph>
          <Action language={language} label={copy.action} href={`${origin}/sign-in`} />
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  'account-deleted-by-admin'(language, { deletedAt }) {
    return deleted(language, ACCOUNT_DELETED_BY_ADMIN[language], deletedAt);
  },
};
