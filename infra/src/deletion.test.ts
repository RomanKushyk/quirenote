// `POST /me/deletion` on PGlite with every migration (#573): the caller deletes their own account,
// and only behind a sign-in under five minutes old (*Auth model*). Each deletion is read back: the
// answer alone would pass a route that answered 200 and deleted nothing.
import type { PGlite } from '@electric-sql/pglite';
import { InvokeCommand } from '@aws-sdk/client-lambda';
import { MAX_BODY_BYTES } from '@quirenote/core/ops';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { insertSessions, u } from './__fixtures__/account-rows';
import { ADDRESS, watchConsole } from './__fixtures__/console';
import { userDb } from './__fixtures__/pglite';
import {
  type SessionRow,
  crossSite,
  insertSession,
  signedIn,
  signedOut,
} from './__fixtures__/signed-in';
import { insertUser, writeLedger } from './__fixtures__/user-ledger';
import type { AccountIdentity } from './account-delete';
import {
  CANCEL_ROUTE,
  DELETION_ROUTE,
  REQUEST_BODY,
  RESPONSES,
  type DeletionDeps,
  cancelDeletion,
  deleteOwnAccount,
  handler as rawHandler,
} from './deletion';
import { DEMO_USER_EMAIL, DEMO_USER_ID } from './demo-user';
import { connect } from './dsql';
import type { ApiEvent, ApiResult, EmptyResult } from './http';
import type { MailEvent } from './mail';
import type { SqlClient } from './migrate';
import type { Notifier } from './notify';
import { proveRouteContract, recorder } from './route-contract';

vi.mock('./dsql', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dsql')>()),
  connect: vi.fn(),
}));

// The handler's own clients: the identity one answers every call with nobody to find, and the
// mail one's sends are kept, so nothing reaches AWS and what the handler invokes can be read.
const lambdaSend = vi.hoisted(() => vi.fn<(command: unknown) => Promise<object>>(async () => ({})));
vi.mock('@aws-sdk/client-lambda', async (actual) => ({
  ...(await actual<typeof import('@aws-sdk/client-lambda')>()),
  LambdaClient: vi.fn(function () {
    return { send: lambdaSend };
  }),
}));
vi.mock('@aws-sdk/client-cognito-identity-provider', async (actual) => ({
  ...(await actual<typeof import('@aws-sdk/client-cognito-identity-provider')>()),
  CognitoIdentityProviderClient: vi.fn(function () {
    return { send: async () => ({}) };
  }),
}));

const { observed, record } = recorder(DELETION_ROUTE);

const POOL = 'eu-north-1_EXAMPLE';
const SUB = '9f1e2d3c-0000-4000-8000-0000000000e7';
const EMAIL = 'leaving@quirenote.com';
/** The clock every test reads, in milliseconds. */
const NOW = Date.UTC(2026, 9, 30, 12, 0, 0);
const NOW_S = NOW / 1000;
const NOW_BODY = { timing: 'now' };
const LATER_BODY = { timing: 'later' };
/** The last day a press at NOW gives (#572): the 30th Kyiv day after it. */
const DUE = '2026-11-29';
const MAIL_FUNCTION = 'quirenote-mail-function';
const NOW_ISO = new Date(NOW).toISOString();

let db: PGlite;
let pooled: Set<string>;
let calls: string[];
/** Every invoke the deletion asked for, as the notifier received it. */
let invoked: Parameters<Notifier['invoke']>[0][];

const recording: Notifier = {
  invoke: async (input) => {
    invoked.push(input);
    return {};
  },
};
/** The mail events those invokes carry, as the mail function reads them. */
const sent = () => invoked.map(({ Payload }) => JSON.parse(Payload) as MailEvent);

const scheduledNotice: MailEvent = {
  kind: 'deletion-scheduled',
  userId: SUB,
  params: { requestedAt: NOW_ISO, lastDay: DUE },
};
const cancelledNotice: MailEvent = {
  kind: 'deletion-cancelled',
  userId: SUB,
  params: { cancelledAt: NOW_ISO },
};
const deletedNotice = (language: 'uk' | 'en' = 'uk'): MailEvent => ({
  kind: 'account-deleted',
  userId: SUB,
  to: { address: EMAIL, language },
  params: { deletedAt: NOW_ISO },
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
  listUsers: async () => ({ Users: [] }),
};

const deps = (over: Partial<DeletionDeps> = {}): DeletionDeps => ({
  user: db as unknown as SqlClient,
  identity,
  userPoolId: POOL,
  now: () => NOW,
  notifier: recording,
  ...over,
});

type Session = Partial<SessionRow>;
/** The caller's session, written over the one `beforeEach` left. NEVER WRITTEN BY AN ASK THAT NAMES NONE:
 *  a deletion that lost the caller's own session has to show in the ask that follows it. */
const signIn = (over: Session = {}) =>
  insertSession(db, {
    userId: SUB,
    email: EMAIL,
    // The one name `pooled` holds the account under, unless a test is about a second.
    username: EMAIL,
    authenticatedAt: NOW_S - 30,
    ...over,
  });

const event = (body: unknown, raw?: string, sub = SUB): ApiEvent => ({
  routeKey: DELETION_ROUTE,
  ...signedIn(sub, { 'content-type': 'application/json' }),
  body: raw ?? JSON.stringify(body),
});

const post = async (body: unknown, o: { s?: Session; raw?: string; d?: DeletionDeps } = {}) => {
  if (o.s) await signIn(o.s);
  const e = event(body, o.raw, o.s?.userId);
  return record(e, await deleteOwnAccount(o.d ?? deps(), e));
};

const answer = (res: ApiResult | EmptyResult) =>
  [res.statusCode, 'body' in res ? JSON.parse(res.body) : undefined] as const;

const rowOf = async (email = EMAIL) =>
  (await db.query<{ user_id: string }>('SELECT user_id FROM app_user WHERE email = $1', [email]))
    .rows;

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
  userPrices: [{ assetId: '00000000-0000-4000-8000-000000000001', asOf: '2026-03-02', price: 5 }],
};

beforeEach(async () => {
  db = await userDb();
  await insertUser(db, SUB, EMAIL, 'active', 'user', { session: false });
  await signIn();
  await writeLedger(db, SUB, ledger);
  pooled = new Set([EMAIL]);
  calls = [];
  invoked = [];
  lambdaSend.mockClear();
  vi.stubEnv('OPEN_REGISTRATION', 'false');
  vi.stubEnv('MAIL_FUNCTION_NAME', MAIL_FUNCTION);
  vi.mocked(connect).mockRejectedValue(new Error('no cluster in a test'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('deleting your own account', () => {
  it('deletes the row, its data and the identity, and says so', async () => {
    expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
    expect(await rowOf()).toEqual([]);
    expect((await db.query('SELECT 1 FROM asset')).rows).toEqual([]);
    expect(pooled.size).toBe(0);
    expect(calls).toContain(`signOut ${EMAIL}`);
  });

  it('does not wait on the terms: an account that holds none is deleted all the same', async () => {
    await db.query('UPDATE app_user SET terms_version = NULL, terms_accepted_at = NULL');
    expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
  });
});

describe('only behind a sign-in under five minutes old', () => {
  it('takes a sign-in 299 seconds old', async () => {
    const res = await post(NOW_BODY, { s: { authenticatedAt: NOW_S - 299 } });
    expect(answer(res)).toEqual([200, { status: 'deleted' }]);
  });

  it.each([
    ['300 seconds old', NOW_S - 300],
    ['an hour old', NOW_S - 3_600],
  ])('refuses one %s, and touches nothing', async (_, authenticatedAt) => {
    expect(answer(await post(NOW_BODY, { s: { authenticatedAt } }))).toEqual([
      401,
      { error: 'insufficient_user_authentication' },
    ]);
    expect(await rowOf()).toHaveLength(1);
    expect(calls).toEqual([]);
  });
});

describe('the body names the timing', () => {
  it.each([
    ['no timing', {}],
    ['another timing', { timing: '30d' }],
    ['an extra key', { timing: 'now', also: 1 }],
    ['an array', ['now']],
  ])('refuses %s, and touches nothing', async (_, body) => {
    expect(answer(await post(body))).toEqual([400, { error: 'invalid_request' }]);
    expect(await rowOf()).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it('refuses a body that is not JSON', async () => {
    expect((await post(undefined, { raw: '{' })).statusCode).toBe(400);
  });

  it('refuses a body past the shared ceiling', async () => {
    const res = await post(undefined, { raw: 'x'.repeat(MAX_BODY_BYTES + 1) });
    expect(res.statusCode).toBe(413);
  });

  it('publishes the two timings it takes', () => {
    const { schema } = REQUEST_BODY.content['application/json'];
    expect(schema.required).toEqual(['timing']);
    expect(schema.properties.timing.enum).toEqual(['now', 'later']);
  });
});

describe('the refusals', () => {
  it('refuses the only super-admin, and touches nothing', async () => {
    await db.query("UPDATE app_user SET role = 'super_admin'");
    expect(answer(await post(NOW_BODY))).toEqual([409, { error: 'sole_super_admin' }]);
    expect(await rowOf()).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it('refuses a session that reaches the demo by its address', async () => {
    await insertUser(db, DEMO_USER_ID, DEMO_USER_EMAIL, 'active', 'demo');
    const s = { userId: '9f1e2d3c-0000-4000-8000-0000000000d0', email: DEMO_USER_EMAIL };
    expect(answer(await post(NOW_BODY, { s }))).toEqual([403, { error: 'forbidden' }]);
    expect(answer(await cancel({ s }))).toEqual([403, { error: 'forbidden' }]);
    expect(await rowOf(DEMO_USER_EMAIL)).toHaveLength(1);
  });

  it.each([
    ['pending', 'pending'],
    ['rejected', 'rejected'],
  ])('answers a %s row as the gate does', async (status, error) => {
    // One statement, as `app_user_decided_ck` reads the status and the decision pair together.
    await db.query(
      `UPDATE app_user SET status = $1,
              decided_at = CASE WHEN $1 = 'pending' THEN NULL ELSE decided_at END,
              decided_by = CASE WHEN $1 = 'pending' THEN NULL ELSE decided_by END`,
      [status],
    );
    expect(answer(await post(NOW_BODY))).toEqual([403, { error }]);
    expect(await rowOf()).toHaveLength(1);
  });

  it.each([
    ['with no session', signedOut, 401, 'not_authorized'],
    ['from another site', crossSite, 403, 'csrf'],
  ] as const)(
    'refuses either route a request %s, touching nothing',
    async (_, from, status, error) => {
      const ask = from(event(NOW_BODY));
      const undo = from<ApiEvent>({ ...event(undefined), routeKey: CANCEL_ROUTE, body: undefined });
      expect([
        answer(record(ask, await deleteOwnAccount(deps(), ask))),
        answer(record(undo, await cancelDeletion(deps(), undo))),
      ]).toEqual([
        [status, { error }],
        [status, { error }],
      ]);
      expect(await rowOf()).toHaveLength(1);
      expect(calls).toEqual([]);
    },
  );

  it('answers 500 when the function names no pool', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post(NOW_BODY, { d: deps({ userPoolId: undefined }) });
    expect(answer(res)).toEqual([500, { error: 'internal' }]);
    expect(await rowOf()).toHaveLength(1);
  });

  it('answers 500 when the cluster fails part way, and the next ask finishes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing: SqlClient = {
      query: (text, values) =>
        /^\s*DELETE FROM app_user/.test(text)
          ? Promise.reject(new Error('the cluster said no'))
          : db.query(text, values),
    };
    expect(answer(await post(NOW_BODY, { d: deps({ user: failing }) }))).toEqual([
      500,
      { error: 'internal' },
    ]);
    expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
    expect(pooled.size).toBe(0);
  });
});

describe("the caller's own pool username", () => {
  it('goes with a row whose address the pool no longer holds', async () => {
    pooled = new Set(['Google_1234567890']);
    const s = { username: 'Google_1234567890' };
    expect(answer(await post(NOW_BODY, { s }))).toEqual([200, { status: 'deleted' }]);
    expect(calls).toContain('signOut Google_1234567890');
    expect(pooled.size).toBe(0);
    expect(await rowOf()).toEqual([]);
  });
});

describe('a deletion that stopped after the row, before the identity', () => {
  beforeEach(async () => {
    await db.query('DELETE FROM user_price');
    await db.query('DELETE FROM asset');
    await db.query('UPDATE app_user SET dataset_id = NULL');
    await db.query('DELETE FROM dataset');
    await db.query('DELETE FROM account');
    await db.query('DELETE FROM app_user');
  });

  // The function ships no registration switch, so the gate reads it closed.
  it('is finished when asked again, and no row is made', async () => {
    vi.stubEnv('OPEN_REGISTRATION', undefined);
    const sent: string[] = [];
    const watched: SqlClient = {
      query: (text, values) => {
        sent.push(text);
        return db.query(text, values);
      },
    };
    const res = await post(NOW_BODY, { d: deps({ user: watched }) });
    expect(answer(res)).toEqual([200, { status: 'deleted' }]);
    expect(sent.filter((t) => /INSERT INTO (app_user|account|dataset)/.test(t))).toEqual([]);
    expect(pooled.size).toBe(0);
  });

  it("reaches the caller's own pool username, which the address does not find", async () => {
    pooled = new Set(['Google_1234567890']);
    const s = { username: 'Google_1234567890' };
    expect(answer(await post(NOW_BODY, { s }))).toEqual([200, { status: 'deleted' }]);
    expect(calls).toContain('signOut Google_1234567890');
    expect(pooled.size).toBe(0);
  });

  it('touches no identity under an address the provider left unverified', async () => {
    const s = { emailVerified: false };
    expect(answer(await post(NOW_BODY, { s }))).toEqual([403, { error: 'forbidden' }]);
    expect(calls).toEqual([]);
    expect(pooled.size).toBe(1);
  });

  it('still asks for a fresh sign-in', async () => {
    const s = { authenticatedAt: NOW_S - 600 };
    expect((await post(NOW_BODY, { s })).statusCode).toBe(401);
    expect(pooled.size).toBe(1);
  });

  // The row, and the settings it held, went with the first try: the language is the default.
  it('sends account-deleted to the session’s own verified address, in the default language', async () => {
    expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
    expect(sent()).toEqual([deletedNotice('uk')]);
  });

  it('sends no notice under an address the provider left unverified', async () => {
    const s = { emailVerified: false };
    expect((await post(NOW_BODY, { s })).statusCode).toBe(403);
    expect(invoked).toEqual([]);
  });
});

/** The hold as the row stores it: the last day, and the request's instant to the millisecond. */
const holdOf = async () =>
  (
    await db.query<{ due: string | null; requested: string | null }>(
      `SELECT deletion_due::text AS due,
              to_char(deletion_requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                AS requested
         FROM app_user WHERE email = $1`,
      [EMAIL],
    )
  ).rows[0];

/** Held as a press an hour before NOW left it. */
const REQUESTED = NOW - 3_600_000;
const hold = () =>
  db.query('UPDATE app_user SET deletion_due = $1, deletion_requested_at = $2', [
    DUE,
    new Date(REQUESTED).toISOString(),
  ]);

const cancel = async (o: { s?: Session; d?: DeletionDeps } = {}) => {
  if (o.s) await signIn(o.s);
  const e: ApiEvent = {
    ...event(undefined, undefined, o.s?.userId),
    routeKey: CANCEL_ROUTE,
    body: undefined,
  };
  return record(e, await cancelDeletion(o.d ?? deps(), e));
};

describe('scheduling the deletion for 30 days on', () => {
  it('holds the account, ends every session and answers the last day, deleting nothing', async () => {
    expect(answer(await post(LATER_BODY))).toEqual([202, { status: 'scheduled', date: DUE }]);
    expect(await holdOf()).toEqual({ due: DUE, requested: '2026-10-30T12:00:00.000Z' });
    expect(await rowOf()).toHaveLength(1);
    expect((await db.query('SELECT 1 FROM asset')).rows).toHaveLength(1);
    expect(pooled).toEqual(new Set([EMAIL]));
    expect(calls).toEqual([`signOut ${EMAIL}`]);
  });

  it('ends the sessions before it holds the account', async () => {
    const watched: SqlClient = {
      query: (text, values) => {
        if (/SET deletion_due/.test(text)) calls.push('hold');
        return db.query(text, values);
      },
    };
    await post(LATER_BODY, { d: deps({ user: watched }) });
    expect(calls).toEqual([`signOut ${EMAIL}`, 'hold']);
  });

  it("ends the caller's own pool username's sessions too", async () => {
    pooled = new Set([EMAIL, 'Google_1234567890']);
    const s = { username: 'Google_1234567890' };
    expect((await post(LATER_BODY, { s })).statusCode).toBe(202);
    expect(calls).toEqual([`signOut ${EMAIL}`, 'signOut Google_1234567890']);
  });

  it('holds nothing when a session cannot be ended, and the next ask holds it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing: AccountIdentity = {
      ...identity,
      adminUserGlobalSignOut: () => Promise.reject(new Error('the pool said no')),
    };
    const res = await post(LATER_BODY, { d: deps({ identity: failing }) });
    expect(answer(res)).toEqual([500, { error: 'internal' }]);
    expect(await holdOf()).toEqual({ due: null, requested: null });
    expect((await post(LATER_BODY)).statusCode).toBe(202);
  });

  it('asks for a sign-in under five minutes old, and holds nothing without one', async () => {
    const s = { authenticatedAt: NOW_S - 300 };
    expect((await post(LATER_BODY, { s })).statusCode).toBe(401);
    expect(await holdOf()).toEqual({ due: null, requested: null });
    expect(calls).toEqual([]);
  });

  it('refuses the only super-admin, and holds nothing', async () => {
    await db.query("UPDATE app_user SET role = 'super_admin'");
    expect(answer(await post(LATER_BODY))).toEqual([409, { error: 'sole_super_admin' }]);
    expect(await holdOf()).toEqual({ due: null, requested: null });
    expect(calls).toEqual([]);
  });

  // A held super-admin reaches no route, so counting them would let the last free one leave too.
  it.each([
    ['30 days on', LATER_BODY],
    ['at once', NOW_BODY],
  ])('counts no super-admin a deletion holds as the other one, asked %s', async (_, body) => {
    const other = '9f1e2d3c-0000-4000-8000-0000000000f8';
    await db.query("UPDATE app_user SET role = 'super_admin'");
    await insertUser(db, other, 'other-admin@quirenote.com', 'active', 'super_admin');
    await db.query(
      `UPDATE app_user SET deletion_due = '2026-11-29', deletion_requested_at = now()
        WHERE user_id = $1`,
      [other],
    );
    expect(answer(await post(body))).toEqual([409, { error: 'sole_super_admin' }]);
    expect(await rowOf()).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it.each([
    ['30 days on', LATER_BODY],
    ['at once', NOW_BODY],
  ])(
    'answers an account already held, asked %s, with the hold, changing nothing',
    async (_, body) => {
      await hold();
      expect(answer(await post(body))).toEqual([
        403,
        { error: 'scheduled', date: DUE, cancellable: true },
      ]);
      expect(await holdOf()).toEqual({ due: DUE, requested: '2026-10-30T11:00:00.000Z' });
      expect(await rowOf()).toHaveLength(1);
      expect(calls).toEqual([]);
    },
  );
});

// EVERY SESSION OF THE ACCOUNT ENDS WITH ITS DELETION, now or held (ASVS 5.0 7.4.2): by its id, and by
// its address for an unlinked Google profile that has a `sub` of its own. Another account's stays.
describe('a deletion, now or held, ends every session of the account and nobody else’s', () => {
  const OTHER_EMAIL = 'someone-else@quirenote.com';
  const live = async () => {
    await insertSessions(db, SUB, 2, { email: EMAIL });
    await insertSessions(db, u(7_001), 1, { email: EMAIL });
    const [other] = await insertSessions(db, u(7_002), 1, { email: OTHER_EMAIL });
    return other;
  };
  const left = async () =>
    (await db.query<{ id_hash: string }>('SELECT id_hash FROM "session"')).rows.map(
      (row) => row.id_hash,
    );

  it('ends them when the account is deleted at once', async () => {
    const other = await live();
    expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
    expect(await left()).toEqual([other]);
  });

  it('ends them when the deletion is held for 30 days, the account staying', async () => {
    const other = await live();
    expect(answer(await post(LATER_BODY))).toEqual([202, { status: 'scheduled', date: DUE }]);
    expect(await rowOf()).toHaveLength(1);
    expect(await left()).toEqual([other]);
  });
});

// A sign-in Cognito answered before its sign-out can store its session after the first pass over the rows.
describe('a session stored while Cognito ends the others', () => {
  const storing = (): AccountIdentity => ({
    ...identity,
    adminUserGlobalSignOut: async (input) => {
      await insertSessions(db, SUB, 1, { email: EMAIL });
      return identity.adminUserGlobalSignOut(input);
    },
  });

  it.each([
    ['held', LATER_BODY, 202],
    ['deleted at once', NOW_BODY, 200],
  ])('ends with them when the account is %s', async (_, body, status) => {
    const res = await post(body, { d: deps({ identity: storing() }) });
    expect(res.statusCode).toBe(status);
    expect((await db.query('SELECT 1 FROM "session"')).rows).toEqual([]);
  });
});

// The caller's own session outlives a failure, or the page that asks again would be signed out.
describe('a hold the cluster refuses', () => {
  it('leaves the session it was asked in, and the next ask holds the account', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await insertSessions(db, SUB, 1, { email: EMAIL });
    const failing = refusing(/SET deletion_due/);
    expect((await post(LATER_BODY, { d: deps({ user: failing }) })).statusCode).toBe(500);
    expect((await db.query('SELECT 1 FROM "session"')).rows).toHaveLength(1);
    expect((await post(LATER_BODY)).statusCode).toBe(202);
    expect((await db.query('SELECT 1 FROM "session"')).rows).toEqual([]);
  });
});

describe('cancelling a scheduled deletion', () => {
  beforeEach(hold);

  it('lifts the hold for a sign-in made after the request', async () => {
    const res = await cancel();
    expect(res.statusCode).toBe(204);
    expect('body' in res).toBe(false);
    expect(await holdOf()).toEqual({ due: null, requested: null });
    expect(calls).toEqual([]);
  });

  it('takes no sign-in fresher than the one that followed the request', async () => {
    const s = { authenticatedAt: Math.floor(REQUESTED / 1000) + 60 };
    expect((await cancel({ s })).statusCode).toBe(204);
  });

  it('refuses a sign-in made before the request, and the hold stays', async () => {
    const s = { authenticatedAt: Math.floor(REQUESTED / 1000) - 60 };
    expect(answer(await cancel({ s }))).toEqual([
      403,
      { error: 'scheduled', date: DUE, cancellable: false },
    ]);
    expect(await holdOf()).toEqual({ due: DUE, requested: '2026-10-30T11:00:00.000Z' });
  });

  it('answers as deleted once the last day has ended in Kyiv, and the hold stays', async () => {
    const d = deps({ now: () => Date.parse('2026-11-29T22:00:00Z') });
    expect(answer(await cancel({ d }))).toEqual([403, { error: 'no_application' }]);
    expect(await holdOf()).toEqual({ due: DUE, requested: '2026-10-30T11:00:00.000Z' });
  });

  it('answers 204 when no deletion waits, as a DELETE of nothing is', async () => {
    await db.query('UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL');
    expect((await cancel()).statusCode).toBe(204);
  });

  it('answers a pending row as the gate does', async () => {
    await db.query(
      `UPDATE app_user SET status = 'pending', decided_at = NULL, decided_by = NULL,
                           deletion_due = NULL, deletion_requested_at = NULL`,
    );
    expect(answer(await cancel())).toEqual([403, { error: 'pending' }]);
  });

  it('answers a rejected row as the gate does', async () => {
    await db.query(
      `UPDATE app_user SET status = 'rejected', deletion_due = NULL, deletion_requested_at = NULL`,
    );
    expect(answer(await cancel())).toEqual([403, { error: 'rejected' }]);
  });

  it('answers 500 when the cluster fails, and the hold stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing: SqlClient = {
      query: (text, values) =>
        /^\s*UPDATE app_user/.test(text)
          ? Promise.reject(new Error('the cluster said no'))
          : db.query(text, values),
    };
    expect(answer(await cancel({ d: deps({ user: failing }) }))).toEqual([
      500,
      { error: 'internal' },
    ]);
    expect((await holdOf()).due).toBe(DUE);
  });
});

const storeSettings = (text: string | null) =>
  db.query('UPDATE app_user SET settings = $1', [text]);

/** A notifier that reads the world as it is when invoked, which is what "after the write" means. */
const observing = <T>(look: () => Promise<T>, seen: T[]): Notifier => ({
  invoke: async () => {
    seen.push(await look());
    return {};
  },
});

/** The cluster, with something that happens first to each statement matching `sql`. */
const ahead = (sql: RegExp, first: () => Promise<unknown>): SqlClient => ({
  query: async (text, values) => {
    if (sql.test(text)) await first();
    return db.query(text, values);
  },
});

/** The cluster, refusing each statement matching `sql`. */
const refusing = (sql: RegExp): SqlClient => ({
  query: (text, values) =>
    sql.test(text) ? Promise.reject(new Error('the cluster said no')) : db.query(text, values),
});

const liftHold = () =>
  db.query('UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL');

// The account's holder is told after each write that earned it, once, and never for one that did
// not happen: the notice is queued, and a failure to queue it is not the deletion's.
describe('the notices a deletion queues', () => {
  describe('scheduling it', () => {
    it('invokes the mail function once, asynchronously, with the press’s instant and the stored day', async () => {
      expect(answer(await post(LATER_BODY))).toEqual([202, { status: 'scheduled', date: DUE }]);
      expect(invoked).toEqual([
        expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
      ]);
      expect(sent()).toEqual([scheduledNotice]);
      // The account is there to be read, so the event carries no address of its own.
      expect(sent()[0]).not.toHaveProperty('to');
    });

    it('sends the day the row stores, not the one the rule computes', async () => {
      // A row whose day differs from the rule's, which only a read of the row names.
      const stored = '2026-11-28';
      const restating: SqlClient = {
        query: (text, values) =>
          db.query(
            text,
            /SET deletion_due/.test(text) && values ? [values[0], stored, values[2]] : values,
          ),
      };
      const res = await post(LATER_BODY, { d: deps({ user: restating }) });
      expect(answer(res)).toEqual([202, { status: 'scheduled', date: stored }]);
      expect(sent()).toEqual([
        { ...scheduledNotice, params: { requestedAt: NOW_ISO, lastDay: stored } },
      ]);
    });

    it('sends it once the sessions have ended and the hold is stored', async () => {
      const seen: unknown[] = [];
      const notifier = observing(async () => ({ hold: await holdOf(), calls: [...calls] }), seen);
      await post(LATER_BODY, { d: deps({ notifier }) });
      expect(seen).toEqual([
        {
          hold: { due: DUE, requested: '2026-10-30T12:00:00.000Z' },
          calls: [`signOut ${EMAIL}`],
        },
      ]);
    });

    // Once held, the account is refused here, so no later press could send what this one lost.
    it('needs no second read of the row to answer and to send it', async () => {
      const d = deps({ user: refusing(/^\s*SELECT deletion_due/) });
      expect(answer(await post(LATER_BODY, { d }))).toEqual([
        202,
        { status: 'scheduled', date: DUE },
      ]);
      expect(sent()).toEqual([scheduledNotice]);
    });

    it('sends nothing for a press another one beat to the hold, which keeps its own day', async () => {
      const raced = ahead(/SET deletion_due/, hold);
      const res = await post(LATER_BODY, { d: deps({ user: raced }) });
      expect(answer(res)).toEqual([202, { status: 'scheduled', date: DUE }]);
      expect(await holdOf()).toEqual({ due: DUE, requested: '2026-10-30T11:00:00.000Z' });
      expect(invoked).toEqual([]);
    });

    // A DISABLE THAT LANDS BEFORE THE HOLD'S WRITE leaves the account disabled with nothing waiting,
    // and the answer is the gate's for a disabled account: no deletion is scheduled over it.
    it('holds nothing and sends nothing for an account disabled just before the hold', async () => {
      const disabled = ahead(/SET deletion_due/, () =>
        db.query("UPDATE app_user SET status = 'rejected'"),
      );
      const res = await post(LATER_BODY, { d: deps({ user: disabled }) });
      expect(answer(res)).toEqual([403, { error: 'rejected' }]);
      expect(await holdOf()).toEqual({ due: null, requested: null });
      expect((await db.query('SELECT status FROM app_user')).rows).toEqual([
        { status: 'rejected' },
      ]);
      expect(invoked).toEqual([]);
    });
  });

  describe('cancelling it', () => {
    beforeEach(hold);

    it('invokes the mail function once with the clock’s instant', async () => {
      expect((await cancel()).statusCode).toBe(204);
      expect(invoked).toEqual([
        expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
      ]);
      expect(sent()).toEqual([cancelledNotice]);
      expect(sent()[0]).not.toHaveProperty('to');
    });

    it('sends it once the hold is lifted', async () => {
      const seen: unknown[] = [];
      const notifier = observing(async () => ({ hold: await holdOf() }), seen);
      await cancel({ d: deps({ notifier }) });
      expect(seen).toEqual([{ hold: { due: null, requested: null } }]);
    });

    it('sends nothing when no deletion waits, and answers 204 all the same', async () => {
      await liftHold();
      expect((await cancel()).statusCode).toBe(204);
      expect(invoked).toEqual([]);
    });

    it('sends nothing for a cancel another one beat to the hold, and answers 204 all the same', async () => {
      const raced = ahead(/SET deletion_due = NULL/, liftHold);
      expect((await cancel({ d: deps({ user: raced }) })).statusCode).toBe(204);
      expect(invoked).toEqual([]);
    });
  });

  describe('deleting at once', () => {
    it('invokes the mail function once with the address and language the account held', async () => {
      await storeSettings('{"language":"en"}');
      expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
      expect(invoked).toEqual([
        expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
      ]);
      expect(sent()).toEqual([deletedNotice('en')]);
    });

    it.each([[null], ['{"theme":"dark"}'], ['{"language":"fr"}']])(
      'names uk for the settings %s, which hold no language the app offers',
      async (stored) => {
        await storeSettings(stored);
        expect((await post(NOW_BODY)).statusCode).toBe(200);
        expect(sent()).toEqual([deletedNotice('uk')]);
      },
    );

    // The row is what the identities were deleted under, and it is gone before the notice is sent.
    it('mails the address the row holds, which the session’s own may have moved from', async () => {
      const s = { email: 'moved@quirenote.com' };
      expect((await post(NOW_BODY, { s })).statusCode).toBe(200);
      expect(sent()).toEqual([deletedNotice('uk')]);
    });

    it('sends it once the rows and the identity are gone', async () => {
      const seen: unknown[] = [];
      const notifier = observing(
        async () => ({
          rows: await rowOf(),
          assets: (await db.query('SELECT 1 FROM asset')).rows.length,
          pooled: pooled.size,
        }),
        seen,
      );
      await post(NOW_BODY, { d: deps({ notifier }) });
      expect(seen).toEqual([{ rows: [], assets: 0, pooled: 0 }]);
    });

    // The gate answers such an account as gone, and its row still holds the address and language.
    it('mails a held account whose last day has ended by its row, as the purge would', async () => {
      await storeSettings('{"language":"en"}');
      await hold();
      const now = Date.parse('2026-11-29T22:01:00Z');
      const s = { authenticatedAt: now / 1000 - 30, email: 'moved@quirenote.com' };
      expect((await post(NOW_BODY, { s, d: deps({ now: () => now }) })).statusCode).toBe(200);
      expect(await rowOf()).toEqual([]);
      expect(sent()).toEqual([
        { ...deletedNotice('en'), params: { deletedAt: new Date(now).toISOString() } },
      ]);
    });

    // The first ask may have deleted all of it and failed before its notice, so the last one sends:
    // twice is a repeated letter, never is an account that went without one.
    it('sends the notice when an ask that failed at the end is asked again', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const failing: AccountIdentity = {
        ...identity,
        listUsers: async (input) => {
          if (pooled.size === 0) throw new Error('the pool said no');
          return identity.listUsers(input);
        },
      };
      expect((await post(NOW_BODY, { d: deps({ identity: failing }) })).statusCode).toBe(500);
      expect([await rowOf(), pooled.size, invoked]).toEqual([[], 0, []]);
      expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
      expect(sent()).toEqual([deletedNotice('uk')]);
    });

    it('sends one notice across a deletion that failed part way and the ask that finished it', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await storeSettings('{"language":"en"}');
      const failing = refusing(/^\s*DELETE FROM app_user/);
      expect((await post(NOW_BODY, { d: deps({ user: failing }) })).statusCode).toBe(500);
      expect(invoked).toEqual([]);
      expect(answer(await post(NOW_BODY))).toEqual([200, { status: 'deleted' }]);
      expect(sent()).toEqual([deletedNotice('en')]);
    });
  });

  // The notice is asked for after the write, so failing to ask costs a log line and nothing else.
  // The invoke is counted: a route that never asked would pass these without it.
  describe('an invoke that fails', () => {
    const failures: [string, Notifier][] = [
      [
        'rejects',
        {
          invoke: async (input) => {
            invoked.push(input);
            throw Object.assign(new Error(`Rate exceeded for ${EMAIL}`), {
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
            throw new Error(`The client could not be built for ${EMAIL}`);
          },
        },
      ],
    ];
    const assetsHeld = async () => (await db.query('SELECT 1 FROM asset')).rows.length;
    const cases: {
      name: string;
      before?: () => Promise<unknown>;
      run: (d: DeletionDeps) => Promise<ApiResult | EmptyResult>;
      answered: readonly [number, unknown];
      stands: () => Promise<unknown>;
      stood: unknown;
    }[] = [
      {
        name: 'scheduling',
        run: (d) => post(LATER_BODY, { d }),
        answered: [202, { status: 'scheduled', date: DUE }],
        stands: async () => ({
          hold: await holdOf(),
          rows: (await rowOf()).length,
          pooled: [...pooled],
          calls,
        }),
        stood: {
          hold: { due: DUE, requested: '2026-10-30T12:00:00.000Z' },
          rows: 1,
          pooled: [EMAIL],
          calls: [`signOut ${EMAIL}`],
        },
      },
      {
        name: 'cancelling',
        before: hold,
        run: (d) => cancel({ d }),
        answered: [204, undefined],
        stands: async () => ({
          hold: await holdOf(),
          rows: (await rowOf()).length,
          pooled: [...pooled],
          calls,
        }),
        stood: { hold: { due: null, requested: null }, rows: 1, pooled: [EMAIL], calls: [] },
      },
      {
        name: 'deleting at once',
        run: (d) => post(NOW_BODY, { d }),
        answered: [200, { status: 'deleted' }],
        stands: async () => ({
          rows: (await rowOf()).length,
          assets: await assetsHeld(),
          pooled: [...pooled],
          calls,
        }),
        stood: { rows: 0, assets: 0, pooled: [], calls: [`signOut ${EMAIL}`, `delete ${EMAIL}`] },
      },
    ];

    describe.each(cases)('$name', ({ before, run, answered, stands, stood }) => {
      let watched: ReturnType<typeof watchConsole>;
      beforeEach(() => {
        watched = watchConsole();
      });
      afterEach(() => watched.restore());

      it.each(failures)(
        'answers as it would without it when the invoke %s, and leaves the database so',
        async (_how, notifier) => {
          await before?.();
          expect(answer(await run(deps({ notifier })))).toEqual(answered);
          expect(invoked).toHaveLength(1);
          expect(await stands()).toEqual(stood);
          for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
        },
      );
    });
  });

  // Nothing was written, so nothing is told.
  describe('a refusal or a failure', () => {
    const stale = { authenticatedAt: NOW_S - 300 };
    const soleSuperAdmin = () => db.query("UPDATE app_user SET role = 'super_admin'");
    const after = async <T>(setup: () => Promise<unknown>, run: () => Promise<T>) => {
      await setup();
      return run();
    };
    const secondPass = (): SqlClient => {
      let passes = 0;
      return {
        query: (text, values) =>
          /^\s*DELETE FROM app_user/.test(text) && (passes += 1) === 2
            ? Promise.reject(new Error('the cluster said no'))
            : db.query(text, values),
      };
    };
    const cannotSignOut: AccountIdentity = {
      ...identity,
      adminUserGlobalSignOut: () => Promise.reject(new Error('the pool said no')),
    };

    it.each([
      ['a sign-in five minutes old, asked at once', 401, () => post(NOW_BODY, { s: stale })],
      ['a sign-in five minutes old, asked 30 days on', 401, () => post(LATER_BODY, { s: stale })],
      [
        'the only super-admin, asked at once',
        409,
        () => after(soleSuperAdmin, () => post(NOW_BODY)),
      ],
      [
        'the only super-admin, asked 30 days on',
        409,
        () => after(soleSuperAdmin, () => post(LATER_BODY)),
      ],
      ['an account already held, asked at once', 403, () => after(hold, () => post(NOW_BODY))],
      ['an account already held, asked 30 days on', 403, () => after(hold, () => post(LATER_BODY))],
      [
        'sessions that cannot be ended',
        500,
        () => post(LATER_BODY, { d: deps({ identity: cannotSignOut }) }),
      ],
      [
        'a hold the cluster refuses',
        500,
        () => post(LATER_BODY, { d: deps({ user: refusing(/SET deletion_due/) }) }),
      ],
      [
        'a cluster that fails part way through the delete',
        500,
        () => post(NOW_BODY, { d: deps({ user: refusing(/^\s*DELETE FROM app_user/) }) }),
      ],
      [
        'a cluster that fails on the second pass over the rows',
        500,
        () => post(NOW_BODY, { d: deps({ user: secondPass() }) }),
      ],
      [
        'a function that names no pool',
        500,
        () => post(NOW_BODY, { d: deps({ userPoolId: undefined }) }),
      ],
      [
        'a cancel the cluster fails',
        500,
        () => after(hold, () => cancel({ d: deps({ user: refusing(/^\s*UPDATE app_user/) }) })),
      ],
      [
        'a cancel signed in before the request',
        403,
        () => after(hold, () => cancel({ s: { authenticatedAt: REQUESTED / 1000 - 60 } })),
      ],
      [
        'a cancel after the last day',
        403,
        () =>
          after(hold, () => cancel({ d: deps({ now: () => Date.parse('2026-11-29T22:00:00Z') }) })),
      ],
    ] as [string, number, () => Promise<ApiResult | EmptyResult>][])(
      '%s answers %i and invokes nothing',
      async (_what, status, run) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect((await run()).statusCode).toBe(status);
        expect(invoked).toEqual([]);
      },
    );
  });
});

describe('the function that serves it', () => {
  it('serves the deletion at /me/deletion, and its cancel as a DELETE of it', () => {
    expect(DELETION_ROUTE).toBe('POST /me/deletion');
    expect(CANCEL_ROUTE).toBe('DELETE /me/deletion');
  });

  it('sends a DELETE to the cancel', async () => {
    await hold();
    vi.mocked(connect).mockResolvedValue({
      query: (text: string, values?: unknown[]) => db.query(text, values),
      end: async () => {},
    } as unknown as Awaited<ReturnType<typeof connect>>);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const e: ApiEvent = { ...event(undefined), routeKey: CANCEL_ROUTE, body: undefined };
    expect(record(e, await rawHandler(e)).statusCode).toBe(204);
    expect(await holdOf()).toEqual({ due: null, requested: null });
  });

  it('closes its connection after answering', async () => {
    let ended = 0;
    vi.mocked(connect).mockResolvedValue({
      query: (text: string, values?: unknown[]) => db.query(text, values),
      end: async () => {
        ended += 1;
      },
    } as unknown as Awaited<ReturnType<typeof connect>>);
    // Stale, so the answer comes before any call to the pool this test has no client for.
    await signIn({ authenticatedAt: 1 });
    const e = event(NOW_BODY);
    expect(record(e, await rawHandler(e)).statusCode).toBe(401);
    expect(ended).toBe(1);
  });

  it('answers a connection failure with its own 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = event(NOW_BODY);
    expect(answer(record(e, await rawHandler(e)))).toEqual([500, { error: 'internal' }]);
  });

  // The notifier it builds is the one that asks the mail function, so each notice reaches the
  // client the SDK was given, as an asynchronous invoke of the function the stack names.
  describe('queues each notice through the real notifier', () => {
    beforeEach(() => {
      vi.mocked(connect).mockResolvedValue({
        query: (text: string, values?: unknown[]) => db.query(text, values),
        end: async () => {},
      } as unknown as Awaited<ReturnType<typeof connect>>);
      vi.stubEnv('USER_POOL_ID', POOL);
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
    });

    const invokedOnce = (notice: MailEvent) => {
      const [command, ...rest] = lambdaSend.mock.calls.map(([sent]) => sent as InvokeCommand);
      expect(rest).toEqual([]);
      expect(command).toBeInstanceOf(InvokeCommand);
      expect(command.input).toMatchObject({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' });
      expect(JSON.parse(String(command.input.Payload))).toEqual(notice);
    };

    it('for a deletion scheduled 30 days on', async () => {
      const e = event(LATER_BODY);
      expect(record(e, await rawHandler(e)).statusCode).toBe(202);
      invokedOnce(scheduledNotice);
    });

    it('for a cancelled deletion', async () => {
      await hold();
      const e: ApiEvent = { ...event(undefined), routeKey: CANCEL_ROUTE, body: undefined };
      expect(record(e, await rawHandler(e)).statusCode).toBe(204);
      invokedOnce(cancelledNotice);
    });

    it('for an account deleted at once', async () => {
      const e = event(NOW_BODY);
      expect(record(e, await rawHandler(e)).statusCode).toBe(200);
      invokedOnce(deletedNotice('uk'));
    });
  });
});

proveRouteContract({ declared: RESPONSES, observed, minimum: 25 });
