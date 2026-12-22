// The purge on PGlite with every migration (#576): a scheduled deletion runs as its last day ends in
// Kyiv, through the same core as a deletion asked for at once, and one that fails is finished by a
// later run with nobody asking. Each deletion is read back, never taken from the answer.
import type { PGlite } from '@electric-sql/pglite';
import { InvokeCommand } from '@aws-sdk/client-lambda';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { insertSessions, u } from './__fixtures__/account-rows';
import { ADDRESS, watchConsole } from './__fixtures__/console';
import { userDb } from './__fixtures__/pglite';
import { insertUser, writeLedger } from './__fixtures__/user-ledger';
import type { AccountIdentity } from './account-delete';
import { authorize } from './authorize';
import { connect } from './dsql';
import type { ApiEvent } from './http';
import type { MailEvent } from './mail';
import type { SqlClient } from './migrate';
import type { Notifier } from './notify';
import { type PurgeDeps, handler, purge } from './purge';

vi.mock('./dsql', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dsql')>()),
  connect: vi.fn(),
}));

// The handler's own client: every call answers as a pool with nobody to find, so nothing reaches AWS.
vi.mock('@aws-sdk/client-cognito-identity-provider', async (actual) => ({
  ...(await actual<typeof import('@aws-sdk/client-cognito-identity-provider')>()),
  CognitoIdentityProviderClient: vi.fn(function () {
    return { send: async () => ({}) };
  }),
}));

// The mail client's sends are kept, so what the handler invokes can be read and nothing reaches AWS.
const lambdaSend = vi.hoisted(() => vi.fn<(command: unknown) => Promise<object>>(async () => ({})));
vi.mock('@aws-sdk/client-lambda', async (actual) => ({
  ...(await actual<typeof import('@aws-sdk/client-lambda')>()),
  LambdaClient: vi.fn(function () {
    return { send: lambdaSend };
  }),
}));

const POOL = 'eu-north-1_EXAMPLE';
const MAIL_FUNCTION = 'quirenote-mail-function';
const ALICE = '9f1e2d3c-0000-4000-8000-0000000000a1';
const ALICE_EMAIL = 'alice@quirenote.com';
const BOB = '9f1e2d3c-0000-4000-8000-0000000000b2';
const BOB_EMAIL = 'bob@quirenote.com';
const DUE = '2026-11-29';
/** The last instant of the last day in Kyiv (UTC+2 in November), and the run after it. */
const LAST_INSTANT = Date.parse('2026-11-29T21:59:59.999Z');
const AFTER = Date.parse('2026-11-29T22:05:00Z');
const PLENTY = () => 60_000;
const AFTER_ISO = new Date(AFTER).toISOString();

let db: PGlite;
let pooled: Set<string>;
/** Username to `sub`, for the profiles only the `sub` filter finds. */
let keyed: Map<string, string>;
let calls: string[];
/** Every invoke the purge asked for, as the notifier received it. */
let invoked: Parameters<Notifier['invoke']>[0][];

const recording: Notifier = {
  invoke: async (input) => {
    invoked.push(input);
    return {};
  },
};
/** The mail events those invokes carry, as the mail function reads them. */
const sent = () => invoked.map(({ Payload }) => JSON.parse(Payload) as MailEvent);

const deletedNotice = (
  userId: string,
  address: string,
  language: 'uk' | 'en' = 'uk',
): MailEvent => ({
  kind: 'account-deleted',
  userId,
  to: { address, language },
  params: { deletedAt: AFTER_ISO },
});

const missing = () =>
  Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
const identity: AccountIdentity = {
  adminUserGlobalSignOut: async ({ Username }) => {
    calls.push(`signOut ${Username}`);
    if (!pooled.has(Username)) throw missing();
    return {};
  },
  adminDeleteUser: async ({ Username }) => {
    calls.push(`delete ${Username}`);
    if (!pooled.delete(Username)) throw missing();
    return {};
  },
  listUsers: async ({ Filter }) => {
    const sub = /^sub = "(.*)"$/.exec(Filter)?.[1];
    return {
      Users: [...keyed]
        .filter(([username, of]) => of === sub && pooled.has(username))
        .map(([Username]) => ({ Username, UserStatus: 'EXTERNAL_PROVIDER' })),
    };
  },
};

const deps = (over: Partial<PurgeDeps> = {}): PurgeDeps => ({
  user: db as unknown as SqlClient,
  identity,
  userPoolId: POOL,
  now: () => AFTER,
  notifier: recording,
  ...over,
});

const ledger = {
  assets: [
    {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'REIT',
      code: 'RE',
      colorKey: 'c1' as const,
      yieldType: 'dividends' as const,
      expectedPct: 10,
      targetPct: 25,
      payoutSchedule: 'monthly' as const,
      firstPurchase: '2026-03-02',
      createdAt: '2026-03-02T09:00:00',
    },
  ],
  transactions: [],
  userPrices: [],
};

const hold = (userId: string, due = DUE) =>
  db.query(
    `UPDATE app_user SET deletion_due = $2, deletion_requested_at = '2026-10-30T12:00:00Z'
      WHERE user_id = $1`,
    [userId, due],
  );
const rows = async () =>
  (await db.query<{ user_id: string }>('SELECT user_id FROM app_user ORDER BY email')).rows.map(
    (r) => r.user_id,
  );
const assets = async () => (await db.query('SELECT 1 FROM asset')).rows.length;

beforeEach(async () => {
  db = await userDb();
  await insertUser(db, ALICE, ALICE_EMAIL);
  await writeLedger(db, ALICE, ledger);
  await insertUser(db, BOB, BOB_EMAIL);
  await hold(ALICE);
  pooled = new Set([ALICE_EMAIL, BOB_EMAIL]);
  keyed = new Map();
  calls = [];
  invoked = [];
  lambdaSend.mockClear();
  vi.stubEnv('OPEN_REGISTRATION', 'false');
  vi.stubEnv('MAIL_FUNCTION_NAME', MAIL_FUNCTION);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.mocked(connect).mockRejectedValue(new Error('no cluster in a test'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the purge', () => {
  it('touches nothing while the last day has not ended in Kyiv', async () => {
    expect(await purge(deps({ now: () => LAST_INSTANT }), PLENTY)).toBe(true);
    expect(await rows()).toEqual([ALICE, BOB]);
    expect(await assets()).toBe(1);
    expect(calls).toEqual([]);
  });

  it('deletes the account, its data and its identity once that day has ended', async () => {
    expect(await purge(deps(), PLENTY)).toBe(true);
    expect(await rows()).toEqual([BOB]);
    expect(await assets()).toBe(0);
    expect(pooled).toEqual(new Set([BOB_EMAIL]));
    expect(calls).toContain(`signOut ${ALICE_EMAIL}`);
  });

  // EVERY SESSION OF THE ACCOUNT ENDS WITH IT (ASVS 5.0 7.4.2), by its id and by its address: an
  // unlinked Google profile has a `sub` of its own. Another account's stays.
  it('ends every session of the account it deletes, its address’s included, and nobody else’s', async () => {
    await insertSessions(db, ALICE, 2, { email: ALICE_EMAIL });
    await insertSessions(db, u(7_001), 1, { email: ALICE_EMAIL });
    const [other] = await insertSessions(db, BOB, 1, { email: BOB_EMAIL });

    expect(await purge(deps(), PLENTY)).toBe(true);

    const { rows: left } = await db.query<{ id_hash: string }>('SELECT id_hash FROM "session"');
    expect(left.map((row) => row.id_hash)).toEqual([other]);
  });

  // A SIGN-IN UNDER WAY can open one after the first pass, until its identity is gone.
  it('ends one opened under the address before the identity went', async () => {
    const racing: AccountIdentity = {
      ...identity,
      adminDeleteUser: async (input) => {
        await insertSessions(db, u(7_001), 1, { email: ALICE_EMAIL });
        return identity.adminDeleteUser(input);
      },
    };

    expect(await purge(deps({ identity: racing }), PLENTY)).toBe(true);

    expect((await db.query('SELECT id_hash FROM "session"')).rows).toEqual([]);
  });

  it('leaves an account no deletion waits on, and one whose day is still to end', async () => {
    await hold(BOB, '2026-11-30');
    await purge(deps(), PLENTY);
    expect(await rows()).toEqual([BOB]);
    await db.query('UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL');
    await purge(deps({ now: () => Date.parse('2026-12-31T00:00:00Z') }), PLENTY);
    expect(await rows()).toEqual([BOB]);
  });

  it('starts nothing past its reserve, leaving the account to the next run', async () => {
    expect(await purge(deps(), () => 0)).toBe(true);
    expect(await rows()).toEqual([ALICE, BOB]);
    expect(calls).toEqual([]);
  });

  it('answers false when one fails, goes on to the next, and a later run finishes it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await insertUser(db, '9f1e2d3c-0000-4000-8000-0000000000c3', 'carol@quirenote.com');
    await hold('9f1e2d3c-0000-4000-8000-0000000000c3');
    pooled.add('carol@quirenote.com');
    // A Google profile under a moved address, which only the row's `sub` reaches.
    pooled.add('google_9');
    keyed.set('google_9', ALICE);
    const failing: AccountIdentity = {
      ...identity,
      adminDeleteUser: (input) =>
        input.Username === ALICE_EMAIL
          ? Promise.reject(new Error('the pool said no'))
          : identity.adminDeleteUser(input),
    };
    expect(await purge(deps({ identity: failing }), PLENTY)).toBe(false);
    expect(pooled.has(ALICE_EMAIL)).toBe(true);
    // The row stays while the identity does: it is how the next run finds what is left.
    expect(await rows()).toContain(ALICE);
    expect(pooled.has('carol@quirenote.com')).toBe(false);
    // Nobody asks: the next run finds the rest due and finishes it.
    expect(await purge(deps({ now: () => AFTER + 3_600_000 }), PLENTY)).toBe(true);
    expect(await rows()).toEqual([BOB]);
    expect(pooled).toEqual(new Set([BOB_EMAIL]));
  });

  // COGNITO MAPS A FEDERATED PROFILE'S ADDRESS AGAIN AT EACH SIGN-IN, and the gate finds the row
  // by `sub` first, so the row's address no longer reaches a profile whose address moved.
  it('deletes the profile the row is keyed by when its address has moved', async () => {
    pooled.delete(ALICE_EMAIL);
    pooled.add('google_9');
    keyed.set('google_9', ALICE);
    expect(await purge(deps(), PLENTY)).toBe(true);
    expect(await rows()).toEqual([BOB]);
    expect(pooled).toEqual(new Set([BOB_EMAIL]));
    expect(calls).toContain('signOut google_9');
  });

  // A PAGE MAY COME BACK SHORT BEFORE THE END, as the ListUsers reference says of `Limit`.
  it('reads every page of the sub lookup, a short first one included', async () => {
    pooled.delete(ALICE_EMAIL);
    pooled.add('google_9');
    keyed.set('google_9', ALICE);
    const short: AccountIdentity = {
      ...identity,
      listUsers: async (input) =>
        input.Filter.startsWith('sub') && input.PaginationToken === undefined
          ? { Users: [], PaginationToken: 'next' }
          : identity.listUsers(input),
    };
    expect(await purge(deps({ identity: short }), PLENTY)).toBe(true);
    expect(pooled).toEqual(new Set([BOB_EMAIL]));
  });

  it('answers false and keeps the account when it is the only super-admin', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.query("UPDATE app_user SET role = 'super_admin' WHERE user_id = $1", [ALICE]);
    let listed = 0;
    const counting: AccountIdentity = {
      ...identity,
      listUsers: async (input) => {
        listed += 1;
        return identity.listUsers(input);
      },
    };
    expect(await purge(deps({ identity: counting }), PLENTY)).toBe(false);
    expect(await rows()).toEqual([ALICE, BOB]);
    // REFUSED BEFORE THE POOL IS ASKED anything, its lookups included.
    expect([calls, listed]).toEqual([[], 0]);
  });

  // Its own steps, once each: the sessions, the identities, then the rows, with no second pass of
  // the core over what it has just done, inside a run's bounded time.
  it('asks the pool for the profiles its sub keys once, and for the address’s once to end the sessions and once to delete', async () => {
    let listed = 0;
    const counting: AccountIdentity = {
      ...identity,
      listUsers: async (input) => {
        listed += 1;
        return identity.listUsers(input);
      },
    };
    expect(await purge(deps({ identity: counting }), PLENTY)).toBe(true);
    expect(listed).toBe(3);
    expect(calls).toEqual([`signOut ${ALICE_EMAIL}`, `delete ${ALICE_EMAIL}`]);
    expect(await rows()).toEqual([BOB]);
  });

  it('deletes a held super-admin while another stands free, and refuses both when both are held', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.query("UPDATE app_user SET role = 'super_admin'");
    expect(await purge(deps(), PLENTY)).toBe(true);
    expect(await rows()).toEqual([BOB]);

    await insertUser(db, ALICE, ALICE_EMAIL, 'active', 'super_admin');
    await hold(ALICE);
    await hold(BOB);
    expect(await purge(deps(), PLENTY)).toBe(false);
    expect(await rows()).toEqual([ALICE, BOB]);
  });

  it('names no address in what it logs', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing: AccountIdentity = {
      ...identity,
      adminDeleteUser: () => Promise.reject(new Error('the pool said no')),
    };
    await purge(deps({ identity: failing }), PLENTY);
    const logged = JSON.stringify([...errors.mock.calls, ...vi.mocked(console.log).mock.calls]);
    expect(logged).toContain(ALICE);
    expect(logged).not.toContain(ALICE_EMAIL);
  });

  it('leaves the account answering as deleted, never as held, to a token it signed in with', async () => {
    await purge(deps(), PLENTY);
    const e: ApiEvent = {
      requestContext: {
        authorizer: {
          jwt: {
            claims: {
              token_use: 'id',
              sub: ALICE,
              email: ALICE_EMAIL,
              email_verified: 'true',
              auth_time: String(Date.parse('2026-11-01T00:00:00Z') / 1000),
            },
          },
        },
      },
    };
    const gate = await authorize(db as unknown as SqlClient, e, { now: () => AFTER });
    expect(gate).toEqual({
      refusal: expect.objectContaining({ body: '{"error":"no_application"}' }),
    });
  });
});

const storeSettings = (userId: string, text: string | null) =>
  db.query('UPDATE app_user SET settings = $2 WHERE user_id = $1', [userId, text]);

/** The cluster, refusing each statement matching `sql`. */
const refusing = (sql: RegExp): SqlClient => ({
  query: (text, values) =>
    sql.test(text) ? Promise.reject(new Error('the cluster said no')) : db.query(text, values),
});

// The account is told once it is gone, and never for a purge that did not finish: the run that
// finishes it is the one that tells, and a notice that cannot be queued is a log line, not a failure.
describe('the notice a purge queues', () => {
  const cannotSignOut: AccountIdentity = {
    ...identity,
    adminUserGlobalSignOut: () => Promise.reject(new Error('the pool said no')),
  };
  const cannotDelete: AccountIdentity = {
    ...identity,
    adminDeleteUser: () => Promise.reject(new Error('the pool said no')),
  };

  it('invokes the mail function once for the account, with the address and language it held', async () => {
    await storeSettings(ALICE, '{"language":"en"}');
    expect(await purge(deps(), PLENTY)).toBe(true);
    expect(invoked).toEqual([
      expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
    ]);
    expect(sent()).toEqual([deletedNotice(ALICE, ALICE_EMAIL, 'en')]);
  });

  it.each([[null], ['{"theme":"dark"}'], ['{"language":"fr"}']])(
    'names uk for the settings %s, which hold no language the app offers',
    async (stored) => {
      await storeSettings(ALICE, stored);
      expect(await purge(deps(), PLENTY)).toBe(true);
      expect(sent()).toEqual([deletedNotice(ALICE, ALICE_EMAIL, 'uk')]);
    },
  );

  // The row is what holds the address, so it is read before the rows go.
  it('sends it once the rows and the identity are gone', async () => {
    const seen: unknown[] = [];
    const notifier: Notifier = {
      invoke: async () => {
        seen.push({ rows: await rows(), assets: await assets(), pooled: [...pooled] });
        return {};
      },
    };
    await purge(deps({ notifier }), PLENTY);
    expect(seen).toEqual([{ rows: [BOB], assets: 0, pooled: [BOB_EMAIL] }]);
  });

  it('sends each of two accounts due its own notice, to its own address and in its own language', async () => {
    await hold(BOB);
    await storeSettings(ALICE, '{"language":"en"}');
    await storeSettings(BOB, '{"language":"uk"}');
    expect(await purge(deps(), PLENTY)).toBe(true);
    expect(await rows()).toEqual([]);
    expect(sent()).toEqual([
      deletedNotice(ALICE, ALICE_EMAIL, 'en'),
      deletedNotice(BOB, BOB_EMAIL, 'uk'),
    ]);
  });

  it.each([
    ['a session the pool cannot end', cannotSignOut],
    ['an identity the pool cannot delete', cannotDelete],
  ])(
    'sends nothing for an account that fails in the pool before its rows: %s',
    async (_what, failing) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await purge(deps({ identity: failing }), PLENTY)).toBe(false);
      expect(await rows()).toEqual([ALICE, BOB]);
      expect(invoked).toEqual([]);
    },
  );

  it('sends nothing for the only super-admin, which it refuses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.query("UPDATE app_user SET role = 'super_admin' WHERE user_id = $1", [ALICE]);
    expect(await purge(deps(), PLENTY)).toBe(false);
    expect(await rows()).toEqual([ALICE, BOB]);
    expect(invoked).toEqual([]);
  });

  it.each([
    ['a batch of its data', /^\s*DELETE FROM asset/],
    ['its row', /^\s*DELETE FROM app_user/],
  ])('sends nothing for an account whose rows fail to delete at %s', async (_where, sql) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await purge(deps({ user: refusing(sql) }), PLENTY)).toBe(false);
    expect(await rows()).toContain(ALICE);
    expect(invoked).toEqual([]);
  });

  it.each([
    ['its identity', () => ({ identity: cannotDelete })],
    ['its rows', () => ({ user: refusing(/^\s*DELETE FROM app_user/) })],
  ])(
    'sends one notice when a run that failed at %s is finished by a later one',
    async (_where, failing) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await purge(deps(failing()), PLENTY)).toBe(false);
      expect(invoked).toEqual([]);

      const later = AFTER + 3_600_000;
      expect(await purge(deps({ now: () => later }), PLENTY)).toBe(true);
      expect(sent()).toEqual([
        {
          ...deletedNotice(ALICE, ALICE_EMAIL),
          params: { deletedAt: new Date(later).toISOString() },
        },
      ]);
    },
  );

  it('sends nothing while the last day has not ended, or when the run has no time left', async () => {
    await purge(deps({ now: () => LAST_INSTANT }), PLENTY);
    await purge(deps(), () => 0);
    expect(invoked).toEqual([]);
  });

  describe('an invoke that fails', () => {
    let watched: ReturnType<typeof watchConsole>;
    beforeEach(() => {
      watched = watchConsole();
    });
    afterEach(() => watched.restore());

    const failures: [string, Notifier][] = [
      [
        'rejects',
        {
          invoke: async (input) => {
            invoked.push(input);
            throw Object.assign(new Error(`Rate exceeded for ${ALICE_EMAIL}`), {
              name: 'TooManyRequestsException',
            });
          },
        },
      ],
      [
        'throws',
        {
          invoke: (input) => {
            invoked.push(input);
            throw new Error(`The client could not be built for ${ALICE_EMAIL}`);
          },
        },
      ],
    ];

    // The invoke is counted, so a purge that never asked passes none of these.
    it.each(failures)(
      'leaves the run clean and the account gone when the invoke %s',
      async (_how, notifier) => {
        expect(await purge(deps({ notifier }), PLENTY)).toBe(true);
        expect(invoked).toHaveLength(1);
        expect(await rows()).toEqual([BOB]);
        expect(await assets()).toBe(0);
        expect(pooled).toEqual(new Set([BOB_EMAIL]));
        for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
      },
    );

    it.each(failures)('goes on to the next account when the invoke %s', async (_how, notifier) => {
      await hold(BOB);
      expect(await purge(deps({ notifier }), PLENTY)).toBe(true);
      expect(invoked).toHaveLength(2);
      expect(await rows()).toEqual([]);
    });
  });
});

// A hand `{}` runs the same purge and is not the schedule's firing, which the two alarms read.
describe('the scheduled run’s own lines', () => {
  const context = (ms = 60_000) => ({ getRemainingTimeInMillis: () => ms });
  const RAN = { metric: 'purgeRun', value: 1 };
  const FAILED = { metric: 'purgeRunFailed', value: 1 };
  const signals = () =>
    vi.mocked(console.log).mock.calls.flatMap(([line]) => {
      try {
        const parsed = JSON.parse(String(line)) as { metric?: unknown };
        return parsed.metric === RAN.metric || parsed.metric === FAILED.metric ? [parsed] : [];
      } catch {
        return [];
      }
    });
  const connected = (query: SqlClient['query']) => {
    const end = vi.fn(async () => {});
    vi.mocked(connect).mockResolvedValue({ query, end } as never);
    return end;
  };

  beforeEach(() => {
    vi.stubEnv('USER_POOL_ID', POOL);
  });

  it('writes the run line alone when nothing is due, and closes its connection', async () => {
    await db.query('UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL');
    const end = connected((text, values) => db.query(text, values));
    await handler({ scheduled: true }, context());
    expect(signals()).toEqual([RAN]);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('writes both lines when a deletion fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    connected((text, values) =>
      /^\s*DELETE/.test(text)
        ? Promise.reject(new Error('the cluster went away'))
        : db.query(text, values),
    );
    vi.spyOn(Date, 'now').mockReturnValue(AFTER);
    await handler({ scheduled: true }, context());
    expect(signals()).toEqual([RAN, FAILED]);
  });

  it('writes the failed line alone when the connection is refused, and throws', async () => {
    await expect(handler({ scheduled: true }, context())).rejects.toThrow('no cluster in a test');
    expect(signals()).toEqual([FAILED]);
  });

  it('writes the failed line alone when the function names no pool, and throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('USER_POOL_ID', '');
    connected((text, values) => db.query(text, values));
    await expect(handler({ scheduled: true }, context())).rejects.toThrow('USER_POOL_ID');
    expect(signals()).toEqual([FAILED]);
  });

  it('writes no line on a hand run', async () => {
    await db.query('UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL');
    connected((text, values) => db.query(text, values));
    await handler({}, context());
    expect(signals()).toEqual([]);
  });

  // The notifier it builds is the one that asks the mail function, so the notice reaches the client
  // the SDK was given as an asynchronous invoke of the function the stack names.
  it('queues the notice through the real notifier, and writes the run line alone', async () => {
    connected((text, values) => db.query(text, values));
    vi.spyOn(Date, 'now').mockReturnValue(AFTER);
    await handler({ scheduled: true }, context());

    const [command, ...rest] = lambdaSend.mock.calls.map(([sent]) => sent as InvokeCommand);
    expect(rest).toEqual([]);
    expect(command).toBeInstanceOf(InvokeCommand);
    expect(command.input).toMatchObject({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' });
    expect(JSON.parse(String(command.input.Payload))).toEqual(deletedNotice(ALICE, ALICE_EMAIL));
    expect(signals()).toEqual([RAN]);
  });

  it('writes the run line alone when the real notifier’s invoke fails', async () => {
    const watched = watchConsole();
    lambdaSend.mockRejectedValueOnce(
      Object.assign(new Error(`Rate exceeded for ${ALICE_EMAIL}`), {
        name: 'TooManyRequestsException',
      }),
    );
    connected((text, values) => db.query(text, values));
    vi.spyOn(Date, 'now').mockReturnValue(AFTER);
    await handler({ scheduled: true }, context());

    expect(lambdaSend).toHaveBeenCalledTimes(1);
    expect(await rows()).toEqual([BOB]);
    expect(signals()).toEqual([RAN]);
    for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
    watched.restore();
  });
});
