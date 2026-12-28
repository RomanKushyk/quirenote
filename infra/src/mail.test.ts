// The mail function on PGlite: one SendEmail to the account's address in its language, and no
// address in a log line or a thrown error, since SES's refusals quote the recipient.
import type { PGlite } from '@electric-sql/pglite';
import { SESv2Client, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Kind, type Params, render } from '@quirenote/email';

import { ADDRESS, asRuntimePrints, watchConsole } from './__fixtures__/console';
import { userDb } from './__fixtures__/pglite';
import { timeoutOf } from './__fixtures__/template-timeout';
import { insertUser } from './__fixtures__/user-ledger';
import { LOOKUP_MS, type MailDeps, type MailEvent, mail } from './mail';
import type { SqlClient } from './migrate';

// Built as the module loads, so the settings it was given are read off the constructor.
vi.mock('@aws-sdk/client-sesv2', async (actual) => ({
  ...(await actual<typeof import('@aws-sdk/client-sesv2')>()),
  SESv2Client: vi.fn(),
}));
const [settingsGiven] = vi.mocked(SESv2Client).mock.calls[0];

const ALICE = '9f1e2d3c-0000-4000-8000-0000000000a1';
const ALICE_EMAIL = 'alice@quirenote.com';
const BOB = '9f1e2d3c-0000-4000-8000-0000000000b2';
const BOB_EMAIL = 'bob@quirenote.com';
const NOBODY = '9f1e2d3c-0000-4000-8000-00000000dead';
const ORIGIN = 'https://dev.quirenote.com';
const FROM = 'Quirenote <support@quirenote.com>';
const CONFIGURATION_SET = 'quirenote-mail';

let db: PGlite;
let watched: ReturnType<typeof watchConsole>;
let sent: SendEmailCommandInput[];
let opened: number;
let ended: number;

const query: SqlClient['query'] = async <R>(text: string, values?: unknown[]) =>
  (await db.query<R>(text, values)) as { rows: R[] };

const open = (run: SqlClient['query'] = query) => {
  opened += 1;
  return { query: run, end: async () => void (ended += 1) };
};

const deps = (over: Partial<MailDeps> = {}): MailDeps => ({
  connect: async () => open(),
  ses: {
    sendEmail: async (input) => {
      sent.push(input);
      return { MessageId: 'message-1' };
    },
  },
  origin: ORIGIN,
  ...over,
});

type CodeEvent = Extract<MailEvent, { kind: 'code' }>;
const event = (over: Partial<CodeEvent> = {}): CodeEvent => ({
  kind: 'code',
  userId: ALICE,
  params: {},
  ...over,
});

const settings = (userId: string, text: string | null) =>
  db.query('UPDATE app_user SET settings = $2 WHERE user_id = $1', [userId, text]);

/** The message the real templates make, in the shape `SendEmail` takes it. */
const contentOf = async <K extends Kind>(kind: K, language: 'uk' | 'en', params: Params[K]) => {
  const { subject, html, text } = await render(kind, language, params);
  return {
    Simple: {
      Subject: { Data: subject, Charset: 'UTF-8' },
      Body: { Html: { Data: html, Charset: 'UTF-8' }, Text: { Data: text, Charset: 'UTF-8' } },
    },
  };
};
const content = (language: 'uk' | 'en', origin = ORIGIN) => contentOf('code', language, { origin });

const settled = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (err: unknown) => err,
  );

/** SES quotes the recipient in the message of a refusal. */
const refusing = (address: string): MailDeps['ses'] => ({
  sendEmail: async () => {
    throw Object.assign(
      new Error(
        `Email address is not verified. The following identities failed the check in region EU-NORTH-1: ${address}`,
      ),
      { name: 'MessageRejected', $fault: 'client', $metadata: { httpStatusCode: 400 } },
    );
  },
});

beforeEach(async () => {
  db = await userDb();
  await insertUser(db, ALICE, ALICE_EMAIL);
  sent = [];
  opened = 0;
  ended = 0;
  watched = watchConsole();
});

afterEach(() => {
  watched.restore();
  vi.restoreAllMocks();
});

describe('the message', () => {
  it('is one SendEmail with the From, the configuration set, and an HTML and a text part', async () => {
    await settings(ALICE, '{"language":"en"}');
    await mail(deps(), event());

    expect(sent).toHaveLength(1);
    const [input] = sent;
    expect(input.FromEmailAddress).toBe(FROM);
    expect(input.ConfigurationSetName).toBe(CONFIGURATION_SET);
    expect(input.Destination).toEqual({ ToAddresses: [ALICE_EMAIL] });
    expect(input.Content).toEqual(await content('en'));
  });

  it.each([
    ['{"language":"en"}', 'en'],
    ['{"language":"uk"}', 'uk'],
    [null, 'uk'],
    ['{"theme":"dark"}', 'uk'],
  ] as const)('reads the language from the settings %s as %s', async (stored, language) => {
    await settings(ALICE, stored);
    await mail(deps(), event());

    const other = language === 'uk' ? 'en' : 'uk';
    expect(sent).toHaveLength(1);
    expect(sent[0].Content).toEqual(await content(language));
    expect(sent[0].Content?.Simple?.Subject?.Data).not.toBe(
      (await content(other)).Simple.Subject.Data,
    );
  });

  it('goes to the account of the id it was given and to no other', async () => {
    await insertUser(db, BOB, BOB_EMAIL);
    await settings(BOB, '{"language":"en"}');

    await mail(deps(), event());
    await mail(deps(), event({ userId: BOB }));

    expect(sent.map((input) => input.Destination)).toEqual([
      { ToAddresses: [ALICE_EMAIL] },
      { ToAddresses: [BOB_EMAIL] },
    ]);
    expect(sent.map((input) => input.Content)).toEqual([await content('uk'), await content('en')]);
  });

  it('links to the origin the function was given, whatever the event carries', async () => {
    const prod = 'https://quirenote.com';
    await mail(deps({ origin: prod }), event());
    const evil = { origin: 'https://evil.example' } as unknown as CodeEvent['params'];
    await mail(deps(), event({ params: evil }));

    expect(sent[0].Content).toEqual(await content('uk', prod));
    expect(sent[1].Content).toEqual(await content('uk', ORIGIN));
    expect(JSON.stringify(sent)).not.toContain('evil.example');
  });
});

describe('an event that carries its own address', () => {
  // The account may already be deleted, so there is no row to read.
  it('sends to it in its language, without opening a connection', async () => {
    const connect = vi.fn(async () => {
      throw new Error('a connection was opened');
    });
    await mail(
      deps({ connect }),
      event({ userId: NOBODY, to: { address: BOB_EMAIL, language: 'en' } }),
    );

    expect(connect).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0].Destination).toEqual({ ToAddresses: [BOB_EMAIL] });
    expect(sent[0].Content).toEqual(await content('en'));
  });
});

// Lambda hands the function what JSON made of the event, so none of these carries a `Date`.
describe('the deletion notices', () => {
  const REQUESTED_AT = '2026-11-07T12:32:00.000Z';
  const scheduled: MailEvent = {
    kind: 'deletion-scheduled',
    userId: ALICE,
    params: { requestedAt: REQUESTED_AT, lastDay: '2026-12-07' },
  };
  const cancelled: MailEvent = {
    kind: 'deletion-cancelled',
    userId: ALICE,
    params: { cancelledAt: '2026-11-09T07:10:00.000Z' },
  };
  const deleted: MailEvent = {
    kind: 'account-deleted',
    userId: NOBODY,
    to: { address: BOB_EMAIL, language: 'en' },
    params: { deletedAt: '2026-12-07T22:05:00.000Z' },
  };
  const asLambdaDeliversIt = (event: MailEvent) => JSON.parse(JSON.stringify(event)) as MailEvent;

  it.each([
    ['uk', null],
    ['en', '{"language":"en"}'],
  ] as const)(
    'renders a deletion-scheduled event as render() does, for an account in %s',
    async (language, stored) => {
      await settings(ALICE, stored);
      await mail(deps(), asLambdaDeliversIt(scheduled));

      expect(sent).toHaveLength(1);
      expect(sent[0].Destination).toEqual({ ToAddresses: [ALICE_EMAIL] });
      expect(sent[0].Content).toEqual(
        await contentOf('deletion-scheduled', language, {
          origin: ORIGIN,
          requestedAt: REQUESTED_AT,
          lastDay: '2026-12-07',
        }),
      );
    },
  );

  it('renders a deletion-cancelled event as render() does, for the account in its language', async () => {
    await settings(ALICE, '{"language":"en"}');
    await mail(deps(), asLambdaDeliversIt(cancelled));

    expect(sent).toHaveLength(1);
    expect(sent[0].Destination).toEqual({ ToAddresses: [ALICE_EMAIL] });
    expect(sent[0].Content).toEqual(
      await contentOf('deletion-cancelled', 'en', {
        origin: ORIGIN,
        cancelledAt: '2026-11-09T07:10:00.000Z',
      }),
    );
  });

  // The account is already deleted, so there is no row to read the address or language from.
  it('sends an account-deleted event to its own address and language, without opening a connection', async () => {
    const connect = vi.fn(async () => {
      throw new Error('a connection was opened');
    });
    await mail(deps({ connect }), asLambdaDeliversIt(deleted));

    expect(connect).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0].Destination).toEqual({ ToAddresses: [BOB_EMAIL] });
    expect(sent[0].Content).toEqual(
      await contentOf('account-deleted', 'en', {
        origin: ORIGIN,
        deletedAt: '2026-12-07T22:05:00.000Z',
      }),
    );
    expect(watched.lines().some((line) => line.includes(NOBODY))).toBe(true);
    for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
  });

  it.each([scheduled, cancelled].map((ev) => [ev.kind, ev] as const))(
    'sends no %s for an account that is not there, and logs the id',
    async (_kind, ev) => {
      await mail(deps(), asLambdaDeliversIt({ ...ev, userId: NOBODY }));

      expect(sent).toEqual([]);
      expect(watched.lines().some((line) => line.includes(NOBODY))).toBe(true);
      for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
    },
  );
});

describe('an unknown user', () => {
  it('sends nothing, resolves, and logs the id', async () => {
    await expect(mail(deps(), event({ userId: NOBODY }))).resolves.toBeUndefined();

    expect(sent).toEqual([]);
    expect(watched.lines().some((line) => line.includes(NOBODY))).toBe(true);
    for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
  });
});

describe('the connection', () => {
  it('is ended after a send', async () => {
    await mail(deps(), event());
    expect([opened, ended]).toEqual([1, 1]);
  });

  it('is ended when the user is unknown', async () => {
    await mail(deps(), event({ userId: NOBODY }));
    expect([opened, ended]).toEqual([1, 1]);
  });

  it('is ended when SES refuses', async () => {
    await settled(mail(deps({ ses: refusing(ALICE_EMAIL) }), event()));
    expect([opened, ended]).toEqual([1, 1]);
  });

  it('is ended when the lookup fails, and nothing is sent', async () => {
    const failing = () => Promise.reject(new Error('the cluster went away'));
    const error = await settled(mail(deps({ connect: async () => open(failing) }), event()));

    expect(error).toBeInstanceOf(Error);
    expect(sent).toEqual([]);
    expect([opened, ended]).toEqual([1, 1]);
  });
});

// No queue and no alarm stand behind a send, so the log line is all that says whose mail was lost.
describe('a failure before the send', () => {
  const down = () => Promise.reject(new Error('the cluster went away'));
  it.each([
    ['the connection', { connect: down }],
    ['the lookup', { connect: async () => open(down) }],
    ['the rendering', { origin: 'not an origin' }],
  ] as [string, Partial<MailDeps>][])(
    'in %s throws, for Lambda to retry, and is logged by kind and user id',
    async (_where, over) => {
      const error = await settled(mail(deps(over), event()));

      expect(error).toBeInstanceOf(Error);
      expect(sent).toEqual([]);
      const lines = watched.lines();
      expect(lines.some((line) => line.includes('code') && line.includes(ALICE))).toBe(true);
      for (const line of [...lines, inspect(error)]) expect(line).not.toMatch(ADDRESS);
    },
  );
});

// A connect or a query that hangs into the function's own timeout is killed with no line written,
// so the lookup gives up first, by itself. Only `setTimeout` and `clearTimeout` are faked, so
// PGlite and the rendering run on real time.
describe('a lookup that hangs', () => {
  type Client = Awaited<ReturnType<MailDeps['connect']>>;
  const never = () => new Promise<never>(() => {});
  const flushed = () => new Promise<void>((done) => setImmediate(done));

  /** A connect the test settles itself, when it chooses. */
  const connecting = () => {
    const hold = {} as { resolve: (client: Client) => void; reject: (err: unknown) => void };
    const promise = new Promise<Client>((resolve, reject) =>
      Object.assign(hold, { resolve, reject }),
    );
    return { ...hold, promise };
  };

  /** `mail()` under way, its outcome kept: a promise that never settles is not awaited, so a
   *  lookup with no bound fails the test where it would hang it. */
  const underway = (over: Partial<MailDeps>) => {
    const run = { over: false, error: undefined as unknown };
    void settled(mail(deps(over), event())).then((error) => {
      run.over = true;
      run.error = error;
    });
    return run;
  };

  /** Nothing ends before the bound; at it the lookup throws, and the line says whose mail it was. */
  const givesUpAtTheBound = async (run: ReturnType<typeof underway>) => {
    await vi.advanceTimersByTimeAsync(LOOKUP_MS - 1);
    expect(run.over).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await flushed();

    expect(run.over).toBe(true);
    expect(run.error).toBeInstanceOf(Error);
    expect(sent).toEqual([]);
    const lines = watched.lines();
    expect(
      lines.some(
        (line) =>
          line.includes('failed before the send') && line.includes('code') && line.includes(ALICE),
      ),
    ).toBe(true);
    for (const line of [...lines, inspect(run.error)]) expect(line).not.toMatch(ADDRESS);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives up on a connect that never settles, and is logged by kind and user id', async () => {
    await givesUpAtTheBound(underway({ connect: never }));
  });

  it('gives up on a query that never answers, ends its connection, and is logged by kind and user id', async () => {
    await givesUpAtTheBound(underway({ connect: async () => open(never) }));
    expect([opened, ended]).toEqual([1, 1]);
  });

  it('closes a connection that opens after the bound has passed', async () => {
    const late = connecting();
    await givesUpAtTheBound(underway({ connect: () => late.promise }));
    expect([opened, ended]).toEqual([0, 0]);

    late.resolve(open());
    await flushed();
    expect([opened, ended]).toEqual([1, 1]);
  });

  it('leaves no unhandled rejection when a connection fails after the bound has passed', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const late = connecting();
      await givesUpAtTheBound(underway({ connect: () => late.promise }));

      late.reject(new Error('the cluster went away'));
      await flushed();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('leaves no timer behind when the lookup answers in time', async () => {
    await mail(deps(), event());

    expect(sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// A send that hangs into the function's own timeout is killed with no line written.
describe('the SES client', () => {
  const { maxAttempts, requestHandler } = settingsGiven as {
    maxAttempts: number;
    requestHandler: { requestTimeout: number; throwOnRequestTimeout: boolean };
  };

  it('tries a brief refusal again, and gives up inside the function’s timeout', () => {
    expect(requestHandler.throwOnRequestTimeout).toBe(true);
    expect(maxAttempts).toBeGreaterThan(1);
    expect(maxAttempts * requestHandler.requestTimeout).toBeLessThan(timeoutOf('MailFunction') / 2);
  });

  it('ends, with the lookup before it, inside the function’s timeout', () => {
    expect(LOOKUP_MS + maxAttempts * requestHandler.requestTimeout).toBeLessThan(
      timeoutOf('MailFunction'),
    );
  });
});

describe('an address', () => {
  it('is in no line a send writes, and the account is', async () => {
    await mail(deps(), event());

    expect(sent).toHaveLength(1);
    expect(watched.lines().some((line) => line.includes(ALICE))).toBe(true);
    for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
  });

  // SES quotes the address in a refusal, Lambda retries a throw, and CloudWatch keeps what the
  // runtime prints of it: the error says which kind, which account and which refusal, no more.
  it.each([
    ['the row', event(), {}],
    [
      'the event',
      event({ to: { address: ALICE_EMAIL, language: 'en' } }),
      {
        connect: async () => {
          throw new Error('a connection was opened');
        },
      },
    ],
  ] as const)(
    'is in neither a line nor the error when SES refuses the one from %s',
    async (_from, ev, over) => {
      const error = await settled(mail(deps({ ...over, ses: refusing(ALICE_EMAIL) }), ev));

      expect(error).toBeInstanceOf(Error);
      const { message } = error as Error;
      expect(message).toContain('code');
      expect(message).toContain(ALICE);
      expect(message).toContain('MessageRejected');
      expect(message).not.toContain('not verified');
      for (const printed of [message, asRuntimePrints(error), inspect(error)])
        expect(printed).not.toMatch(ADDRESS);
      for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
    },
  );
});
