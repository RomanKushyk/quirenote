import type { ReactNode } from 'react';

import { kyivDateIso, kyivTimeHm } from '@quirenote/core/dates';
import type { Lang } from '@quirenote/core/money';

import { ACCOUNT_DELETED, CODE, DELETION_CANCELLED, DELETION_SCHEDULED, INVITATION } from './copy';
import { Action, Credential, Note, Paragraph } from './layout';

/** Cognito fills its code, or the temporary password, into this placeholder. */
const COGNITO_CODE = '{####}';

/** The deletion notices' params are text, an ISO instant or a `yyyy-MM-dd` day: they arrive in an
 *  event, which is JSON. */
export type Params = {
  /** `expiresAt` is the instant the temporary password lapses; it is shown in Kyiv time. */
  invitation: { origin: string; email: string; expiresAt: Date };
  code: { origin: string };
  /** `lastDay` is the last day the deletion can be cancelled, as the account's row stores it. */
  'deletion-scheduled': { origin: string; requestedAt: string; lastDay: string };
  'deletion-cancelled': { origin: string; cancelledAt: string };
  'account-deleted': { origin: string; deletedAt: string };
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

// Dates are dd.MM.yyyy in both languages (*Language, numbers, fonts*).
const shownDay = (iso: string) => iso.split('-').reverse().join('.');
const kyivDay = (instant: Date) => shownDay(kyivDateIso(instant));
/** An ISO instant as its Kyiv day and time. */
const kyivMoment = (iso: string): [day: string, time: string] => {
  const instant = new Date(iso);
  return [kyivDay(instant), kyivTimeHm(instant)];
};

export const KIND: { [K in Kind]: (language: Lang, params: Params[K]) => Message } = {
  invitation(language, { origin, email, expiresAt }) {
    const copy = INVITATION[language];
    return {
      subject: copy.subject,
      preheader: copy.preheader(kyivDay(expiresAt)),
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
          <Paragraph>{copy.validity(`${kyivDay(expiresAt)}, ${kyivTimeHm(expiresAt)}`)}</Paragraph>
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
  'deletion-scheduled'(language, { origin, requestedAt, lastDay }) {
    const copy = DELETION_SCHEDULED[language];
    const day = shownDay(lastDay);
    return {
      subject: copy.subject,
      heading: copy.heading(day),
      preheader: copy.preheader(day),
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.requested(...kyivMoment(requestedAt))}</Paragraph>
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
          <Paragraph>{copy.cancelled(...kyivMoment(cancelledAt))}</Paragraph>
          <Paragraph>{copy.ifYou}</Paragraph>
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
  'account-deleted'(language, { deletedAt }) {
    const copy = ACCOUNT_DELETED[language];
    return {
      subject: copy.subject,
      preheader: copy.preheader,
      footer: copy.footer,
      content: (
        <>
          <Paragraph>{copy.deleted(...kyivMoment(deletedAt))}</Paragraph>
          <Paragraph>{copy.scope}</Paragraph>
          <Paragraph>{copy.thanks}</Paragraph>
          <Note lead={copy.noteLead}>{copy.note}</Note>
        </>
      ),
    };
  },
};
