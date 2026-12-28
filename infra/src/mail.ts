// The one function that mails what the app sends (*Cloud target*). A producer invokes it through
// `notify.ts` and never waits; a throw here is what makes Lambda try again.
import { SESv2Client, SendEmailCommand, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import type { Lang } from '@quirenote/core/money';
import { settingsOf } from '@quirenote/core/settings';
import { type Kind, type Params, render } from '@quirenote/email';

import { connect } from './dsql';
import { loggable, rethrowable } from './log';
import type { SqlClient } from './migrate';

const SENDER = 'Quirenote <support@quirenote.com>';
const CONFIGURATION_SET = 'quirenote-mail';

/** Cognito sends the invitation itself. `code` is a template of Cognito's too, its `{####}` unfilled
 *  here: no producer sends it, and an invoke by hand proves the path with it. */
export type MailKind = Exclude<Kind, 'invitation'>;

type Recipient = { address: string; language: Lang };

/** `userId` always, since a log line may name an account by nothing else; `to` when its row is
 *  already gone. No `origin`: the function adds its environment's own. */
export type MailEvent<Of extends MailKind = MailKind> = {
  [K in Of]: { kind: K; userId: string; to?: Recipient; params: Omit<Params[K], 'origin'> };
}[Of];

export interface MailDeps {
  connect: () => Promise<SqlClient & { end(): Promise<void> }>;
  ses: { sendEmail(input: SendEmailCommandInput): Promise<{ MessageId?: string }> };
  origin: string;
}

const RECIPIENT = `SELECT email, settings FROM app_user WHERE user_id = $1`;

/** The token, the connect and the query together. `pg` sets no limit on either, and a lookup killed
 *  by the function's own timeout writes no line saying whose mail was lost. */
export const LOOKUP_MS = 5_000;

type Connection = Awaited<ReturnType<MailDeps['connect']>>;

const closed = (client: Connection) =>
  client.end().catch((err: unknown) => console.error('mail disconnect failed', err));

async function recipientOf(
  open: MailDeps['connect'],
  userId: string,
): Promise<Recipient | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the account lookup took longer than ${LOOKUP_MS} ms`)),
      LOOKUP_MS,
    );
  });
  const opening = open();
  let client: Connection | undefined;
  try {
    client = await Promise.race([opening, expired]);
    const { rows } = await Promise.race([
      client.query<{ email: string; settings: string | null }>(RECIPIENT, [userId]),
      expired,
    ]);
    if (rows.length === 0) return undefined;
    return { address: rows[0].email, language: settingsOf(rows[0].settings).language };
  } catch (err) {
    // A connect still under way is closed if it ever opens; its late failure has no one to tell.
    if (client === undefined) void opening.then(closed, () => undefined);
    throw err;
  } finally {
    clearTimeout(timer);
    // `pg` destroys the socket under a query still running, so a hung one settles too.
    if (client !== undefined) await closed(client);
  }
}

/** The message and where it goes; `undefined` for an account that is not there. */
async function composed<K extends MailKind>(
  deps: MailDeps,
  { kind, userId, to, params }: MailEvent<K>,
) {
  const recipient = to ?? (await recipientOf(deps.connect, userId));
  if (recipient === undefined) return undefined;
  // `Omit` and the origin put back is `Params[K]`, which TypeScript does not work out for a `K`.
  const whole = { ...params, origin: deps.origin } as Params[K];
  const message = await render(kind, recipient.language, whole);
  return { address: recipient.address, ...message };
}

export async function mail(deps: MailDeps, event: MailEvent): Promise<void> {
  const { kind, userId } = event;
  const message = await composed(deps, event).catch((err: unknown) => {
    // The line is all that says whose mail was lost: no queue and no alarm stand behind this.
    console.error(`mail: ${kind} for ${userId} failed before the send`, loggable(err));
    throw rethrowable(err);
  });
  if (message === undefined) {
    console.error(`mail: ${kind} not sent, no account ${userId}`);
    return;
  }

  const { subject, html, text } = message;
  const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' });
  const { MessageId } = await deps.ses
    .sendEmail({
      FromEmailAddress: SENDER,
      Destination: { ToAddresses: [message.address] },
      ConfigurationSetName: CONFIGURATION_SET,
      Content: {
        Simple: { Subject: utf8(subject), Body: { Html: utf8(html), Text: utf8(text) } },
      },
    })
    .catch((err: unknown) => {
      // THE NAME ALONE, and no `cause`: SES quotes the recipient in its message, and the runtime
      // prints whatever this throws (*Deployment*).
      const name = (err as { name?: unknown } | null)?.name;
      throw new Error(`mail: ${kind} for ${userId} was refused by SES (${String(name)})`);
    });
  console.log(JSON.stringify({ mail: kind, userId, messageId: MessageId }));
}

// The SDK sets no timeout, and a send that hangs into the function's own is killed with no line
// written. The SDK's three attempts, bounded: a throttle or a dropped socket is over in one more,
// and spends none of Lambda's two retries.
const client = new SESv2Client({
  maxAttempts: 3,
  requestHandler: { requestTimeout: 4_000, throwOnRequestTimeout: true },
});
const ses: MailDeps['ses'] = { sendEmail: (input) => client.send(new SendEmailCommand(input)) };

export async function handler(event: MailEvent): Promise<void> {
  const origin = process.env.APP_ORIGIN;
  if (!origin) throw new Error('mail: APP_ORIGIN is not set on this function');
  await mail({ connect, ses, origin }, event);
}
