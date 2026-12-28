// Approve is a COGNITO WRITE, not a status flip: `AdminCreateUser` is the only thing that mints
// the `sub` the row is keyed by, and it sends the invitation itself.
//
// TWO RULES GOVERN THE DISABLE/ENABLE MATRIX BELOW. Approve turns an identity off only when nothing
// still refers to it; reject turns the address off before it knows its own write landed, so a
// rejection never leaves a signed-in owner.
//
// APPROVAL OWNS "ON", unconditionally: a row it is adopting is `pending` by definition, so an
// identity found disabled is switched back on with nothing else asked. REJECT'S REPAIR TAKES TWO
// THINGS and neither is enough alone — `live`, meaning this call is what turned it off, which an
// operator's out-of-band suspension fails; and a row that still wants it, where `pending` wants it
// as much as `active` does. Where the evidence is missing, the call fails towards the state a
// retry can repair.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InvokeCommand } from '@aws-sdk/client-lambda';
import type { PGlite } from '@electric-sql/pglite';
import { TERMS_VERSION } from '@quirenote/core/terms';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  datasetsOf,
  held,
  insertSessions,
  nothing,
  pool,
  seedAccount,
  u,
  type Profile,
} from './__fixtures__/account-rows';
import { ADDRESS, watchConsole } from './__fixtures__/console';
import { userDb } from './__fixtures__/pglite';
import { crossSite, insertSession, signedIn, signedOut } from './__fixtures__/signed-in';
import { applications } from './applications';
import {
  APPROVE_ROUTE,
  DELETE_ROUTE,
  ENABLE_ROUTE,
  REJECT_ROUTE,
  RESPONSES,
  approve as approveRoute,
  handler as rawHandler,
  type IdentityClient,
  type Notices,
} from './approve';
import { DEMO_USER_EMAIL, DEMO_USER_ID } from './demo-user';
import { connect } from './dsql';
import type { ApiEvent, ApiResult } from './http';
import type { MailEvent } from './mail';
import type { SqlClient } from './migrate';
import type { Notifier } from './notify';
import { proveRouteContract, recorder } from './route-contract';

vi.mock('./dsql', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dsql')>()),
  connect: vi.fn(),
}));

// The handler's own clients: the identity one answers every call, and the mail one's sends are kept,
// so nothing reaches AWS and what the handler invokes can be read.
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

const { observed, record } = recorder(APPROVE_ROUTE);

const MAIL_FUNCTION = 'quirenote-mail-function';
/** The clock every ruling reads, in milliseconds. */
const NOW = Date.UTC(2026, 10, 12, 8, 40, 0);
const NOW_ISO = new Date(NOW).toISOString();

/** Every invoke the routes asked for, as the notifier received it. */
let invoked: Parameters<Notifier['invoke']>[0][] = [];
const recording: Notifier = {
  invoke: async (input) => {
    invoked.push(input);
    return {};
  },
};
/** The mail events those invokes carry, as the mail function reads them. */
const sent = () => invoked.map(({ Payload }) => JSON.parse(Payload) as MailEvent);
const noticesTo = (notifier: Notifier): Notices => ({ notifier, now: () => NOW });

const approve = async (
  client: SqlClient,
  idp: IdentityClient,
  event: ApiEvent,
  notices: Notices = noticesTo(recording),
): ReturnType<typeof approveRoute> =>
  record(event, await approveRoute(client, idp, event, notices));

const handler = async (...args: Parameters<typeof rawHandler>): ReturnType<typeof rawHandler> =>
  record(args[0], await rawHandler(...args));

const POOL = 'eu-north-1_EXAMPLE';
/** The super-admin doing the ruling — `decided_by` must end up naming this one. */
const ADMIN = '9f1e2d3c-0000-4000-8000-00000000ad11';
const ADMIN_EMAIL = 'owner@quirenote.com';
/** The placeholder `POST /applications` wrote, which approval REPLACES. */
const PLACEHOLDER = '9f1e2d3c-0000-4000-8000-0000000000c3';
/** What the create call hands back, and what the row must end up keyed by. */
const SUB = '9f1e2d3c-0000-4000-8000-0000000000d4';
const EMAIL = 'applicant@quirenote.com';
const APPLIED = '2026-09-01T10:00:00Z';

const token = (sub = ADMIN) => signedIn(sub);
/** Signed in under `email`, whatever row the account has, or none. */
const as = async (sub: string, email: string) => {
  await insertSession(db, { userId: sub, email });
  return signedIn(sub);
};

const call = (
  routeKey: string,
  id: string | undefined = PLACEHOLDER,
  context = token(),
): ApiEvent => ({
  routeKey,
  pathParameters: id === undefined ? {} : { id },
  ...context,
});

/**
 * Records every Cognito call, and answers `UsernameExistsException` when `existing` is set.
 * `UserStatus` defaults to what an identity THIS SYSTEM made looks like; an `UNCONFIRMED` account
 * is somebody who claimed the address and never proved it.
 */
const spy = (existing?: string, UserStatus = 'FORCE_CHANGE_PASSWORD', Enabled = true) => {
  const created: { Username: string; MessageAction?: string }[] = [];
  const fetched: unknown[] = [];
  const disabled: { Username: string }[] = [];
  const enabled: { Username: string }[] = [];
  const deleted: { Username: string }[] = [];
  const signedOut: { Username: string }[] = [];
  const idp = {
    adminUserGlobalSignOut: async (input: { UserPoolId: string; Username: string }) => {
      signedOut.push(input);
      return {};
    },
    adminCreateUser: async (input: { UserPoolId: string; Username: string }) => {
      created.push(input as { Username: string });
      if (existing !== undefined) {
        throw Object.assign(new Error('User account already exists'), {
          name: 'UsernameExistsException',
        });
      }
      return { User: { Attributes: [{ Name: 'sub', Value: SUB }] } };
    },
    adminGetUser: async (input: { UserPoolId: string; Username: string }) => {
      fetched.push(input);
      return { UserAttributes: [{ Name: 'sub', Value: existing ?? SUB }], UserStatus, Enabled };
    },
    adminDisableUser: async (input: { UserPoolId: string; Username: string }) => {
      disabled.push(input);
      return {};
    },
    adminEnableUser: async (input: { UserPoolId: string; Username: string }) => {
      enabled.push(input);
      return {};
    },
    adminDeleteUser: async (input: { UserPoolId: string; Username: string }) => {
      deleted.push(input);
      return {};
    },
    listUsers: async (): Promise<{ Users?: { Username?: string; UserStatus?: string }[] }> => ({
      Users: [],
    }),
  };
  return { idp, created, fetched, disabled, enabled, deleted, signedOut };
};

/**
 * A pool holding no LOCAL account for the address. `UserNotFoundException` is the only pool answer
 * reject treats as an absence; every other failure still stops it.
 */
const holdingNobody = () => {
  const base = spy();
  const fetched: unknown[] = [];
  return {
    ...base,
    fetched,
    idp: {
      ...base.idp,
      adminGetUser: async (input: { UserPoolId: string; Username: string }) => {
        fetched.push(input);
        throw Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
      },
    },
  };
};

let db: PGlite;

/** The real cluster, except that one statement fails — so a failure lands mid-flow. */
const failingOn = (needle: string): SqlClient => ({
  query: async <R>(text: string, values?: unknown[]) => {
    if (text.includes(needle)) throw new Error('the cluster said no');
    return db.query<R>(text, values) as Promise<{ rows: R[] }>;
  },
});

/** The real cluster, except that one statement matches nothing — a write somebody else beat. */
const swallowing = (needle: string): SqlClient => ({
  query: async <R>(text: string, values?: unknown[]) =>
    text.includes(needle)
      ? { rows: [] as R[] }
      : (db.query<R>(text, values) as Promise<{ rows: R[] }>),
});

/**
 * The real cluster, except that somebody else decided the row between the read and the write.
 *
 * The delete is ANSWERED rather than run, so the pending row survives and the real `REPLACE`
 * collides on `app_user_email_uq` — a genuine constraint violation, which is what a decided row
 * produces. The read-back is answered too, because a row the harness wrote inside the transaction
 * would be rolled back with it and the read would see the old state again. It is matched on its
 * PARAMETER as well as its text: looking the row up BY ADDRESS is the whole point of it.
 */
const decidedDuring = (status?: string): SqlClient => ({
  query: async <R>(text: string, values?: unknown[]) => {
    if (text.includes('DELETE FROM app_user') || text.includes('UPDATE app_user')) {
      return { rows: [] as R[] };
    }
    if (text.includes('SELECT status FROM app_user')) {
      // CAPTURED RATHER THAN ASSERTED: both cleanups catch a failing read by design, so an
      // expectation thrown here is swallowed into the very "no call" outcome the negative tests
      // assert. It has to be checked by the test afterwards.
      askedFor.push(values);
      return { rows: (status === undefined ? [] : [{ status }]) as R[] };
    }
    return db.query<R>(text, values) as Promise<{ rows: R[] }>;
  },
});

/** What the read-back was looked up by. Reading it BY ADDRESS is the whole point of `ROW_NOW`. */
let askedFor: unknown[] = [];

/** The real cluster, except that the read-back the cleanup depends on is the statement that fails. */
const blindTo = (needle: string): SqlClient => ({
  query: async <R>(text: string, values?: unknown[]) => {
    if (text.includes('DELETE FROM app_user') || text.includes('UPDATE app_user')) {
      return { rows: [] as R[] };
    }
    if (text.includes(needle)) throw new Error('the cluster said no');
    return db.query<R>(text, values) as Promise<{ rows: R[] }>;
  },
});

const insert = (userId: string, email: string, status: string, role = 'user') =>
  status === 'pending'
    ? `INSERT INTO app_user (user_id, email, status, role, applied_at)
         VALUES ('${userId}', '${email}', 'pending', '${role}', '${APPLIED}');`
    : `INSERT INTO app_user (user_id, email, status, role, applied_at, decided_at, decided_by,
                             terms_version, terms_accepted_at)
         VALUES ('${userId}', '${email}', '${status}', '${role}', '${APPLIED}', now(),
                 '${userId}',
                 '${TERMS_VERSION}', now());`;

type Row = {
  user_id: string;
  email: string;
  status: string;
  role: string;
  decided_by: string | null;
  decided: boolean;
  applied_at: Date;
};

/** The super-admin below is inserted as raw SQL and provisions nothing, so every row here is one
 *  the call under test wrote. */
const accounts = async () =>
  (
    await db.query<{ user_id: string; provider: string; name: string }>(
      'SELECT user_id, provider, name FROM account',
    )
  ).rows;

const rows = async (email = EMAIL) =>
  (
    await db.query<Row>(
      `SELECT user_id, email, status, role, decided_by, decided_at IS NOT NULL AS decided,
              applied_at
         FROM app_user WHERE email = $1`,
      [email],
    )
  ).rows;

beforeEach(async () => {
  db = await userDb();
  await db.exec(insert(ADMIN, ADMIN_EMAIL, 'active', 'super_admin'));
  await insertSession(db, { userId: ADMIN, email: ADMIN_EMAIL });
  askedFor = [];
  invoked = [];
  vi.stubEnv('USER_POOL_ID', POOL);
  vi.stubEnv('OPEN_REGISTRATION', 'false');
  vi.stubEnv('MAIL_FUNCTION_NAME', MAIL_FUNCTION);
  lambdaSend.mockClear();
  vi.mocked(connect).mockRejectedValue(new Error('no cluster in a test'));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('approving replaces the placeholder with the sub the create call returned', () => {
  it('creates the identity and rekeys the row, decision pair and all', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created } = spy();
    const res = await approve(db, idp, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(created).toHaveLength(1);
    expect(created[0].Username).toBe(EMAIL);

    const [row] = await rows();
    expect({ ...row, applied_at: undefined }).toEqual({
      user_id: SUB,
      email: EMAIL,
      status: 'active',
      role: 'user',
      decided_by: ADMIN,
      decided: true,
      applied_at: undefined,
    });
    expect(row.user_id).not.toBe(PLACEHOLDER);
    expect(row.applied_at.toISOString()).toBe(new Date(APPLIED).toISOString());
  });

  // The acceptance record is the pending row's too, and as unreconstructable as `applied_at`;
  // microseconds included, which pg's Date would drop.
  it('carries the accepted terms across, to the microsecond', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await db.exec(`UPDATE app_user SET terms_version = '2026-10-29',
                     terms_accepted_at = '2026-09-01 10:00:00.123456+00' WHERE email = '${EMAIL}';`);
    await approve(db, spy().idp, call(APPROVE_ROUTE));
    const { rows: terms } = await db.query<{ user_id: string; version: string; accepted: string }>(
      `SELECT user_id, terms_version::text AS version,
              (terms_accepted_at AT TIME ZONE 'UTC')::text AS accepted
         FROM app_user WHERE email = $1`,
      [EMAIL],
    );
    expect(terms).toEqual([
      { user_id: SUB, version: '2026-10-29', accepted: '2026-09-01 10:00:00.123456' },
    ]);
  });

  // An account that predates the terms has no record, and approval invents none (#553).
  it('carries no terms across when the application accepted none', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await approve(db, spy().idp, call(APPROVE_ROUTE));
    const { rows: terms } = await db.query<{ version: string | null; accepted: string | null }>(
      `SELECT terms_version::text AS version, terms_accepted_at::text AS accepted
         FROM app_user WHERE email = $1`,
      [EMAIL],
    );
    expect(terms).toEqual([{ version: null, accepted: null }]);
  });

  // The language the application recorded is the account's from its first sign-in.
  it('carries the language an application recorded into the approved row', async () => {
    const applied = await applications(db, {
      body: JSON.stringify({
        email: EMAIL,
        botCheck: 'token',
        termsVersion: TERMS_VERSION,
        language: 'en',
      }),
    });
    expect(applied.statusCode).toBe(202);
    const [{ user_id: pending }] = await rows();
    const res = await approve(db, spy().idp, call(APPROVE_ROUTE, pending));
    expect(res.statusCode).toBe(200);
    const { rows: kept } = await db.query<{ user_id: string; settings: string | null }>(
      'SELECT user_id, settings FROM app_user WHERE email = $1',
      [EMAIL],
    );
    expect(kept).toEqual([{ user_id: SUB, settings: '{"language":"en"}' }]);
  });

  it('carries no settings across when the application recorded none', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await approve(db, spy().idp, call(APPROVE_ROUTE));
    const { rows: kept } = await db.query<{ settings: string | null }>(
      'SELECT settings FROM app_user WHERE email = $1',
      [EMAIL],
    );
    expect(kept).toEqual([{ settings: null }]);
  });

  it('carries the role across rather than assuming one', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending', 'super_admin'));
    await approve(db, spy().idp, call(APPROVE_ROUTE));
    expect((await rows())[0].role).toBe('super_admin');
  });

  it('leaves the pending row whole when the replacement fails', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const res = await approve(failingOn('INSERT INTO app_user'), spy().idp, call(APPROVE_ROUTE));
    expect(res.statusCode).toBe(500);
    expect(await rows()).toEqual([
      expect.objectContaining({ user_id: PLACEHOLDER, status: 'pending' }),
    ]);
  });

  // THE ACCOUNT IS KEYED BY THE MINTED SUB, not by the placeholder: the row is deleted and
  // re-inserted, so an account written earlier would belong to an id that no longer exists.
  it('gives the rekeyed row an account, inside the transaction that rekeys it', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await approve(db, spy().idp, call(APPROVE_ROUTE));
    expect(await accounts()).toEqual([{ user_id: SUB, provider: 'inzhur', name: 'Inzhur' }]);
  });

  // The dataset its rows will live in goes with the account, keyed by the minted sub too (#390).
  it('gives the rekeyed row one live dataset beside its account', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await approve(db, spy().idp, call(APPROVE_ROUTE));
    const { rows: sets } = await db.query<{ user_id: string; id: string; live: string }>(
      `SELECT d.user_id, d.id, u.dataset_id AS live
         FROM dataset d JOIN app_user u ON u.user_id = d.user_id`,
    );
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ user_id: SUB, live: sets[0].id });
  });

  it('leaves the pending row whole, owning no dataset, when the dataset insert fails', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const res = await approve(failingOn('INSERT INTO dataset'), spy().idp, call(APPROVE_ROUTE));
    expect(res.statusCode).toBe(500);
    expect(await rows()).toEqual([
      expect.objectContaining({ user_id: PLACEHOLDER, status: 'pending' }),
    ]);
    expect((await db.query('SELECT 1 FROM dataset')).rows).toEqual([]);
  });

  // The replay answer for THIS path is a refusal, not a second idempotent write: approve turns away
  // every non-pending row before it reaches the account insert at all. One account either way.
  it('refuses a second approval of the same row, and adds no account', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await approve(db, spy().idp, call(APPROVE_ROUTE));
    const again = await approve(db, spy().idp, call(APPROVE_ROUTE, SUB));
    expect(again.statusCode).toBe(409);
    expect(await accounts()).toHaveLength(1);
  });

  it('leaves the pending row whole when the account insert fails', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const res = await approve(failingOn('INSERT INTO account'), spy().idp, call(APPROVE_ROUTE));
    expect(res.statusCode).toBe(500);
    expect(await rows()).toEqual([
      expect.objectContaining({ user_id: PLACEHOLDER, status: 'pending' }),
    ]);
    expect(await accounts()).toEqual([]);
  });

  /**
   * WHY `applications.ts` PROVISIONS NOTHING, measured rather than asserted in a comment. A pending
   * row is DELETED to rekey it onto the minted `sub`, and `account_user_fk` is `ON DELETE restrict`
   * — so an account hung off the placeholder makes every approval fail on the foreign key. A
   * pending row owns nothing, and this is what holds anyone to it.
   */
  it('could not approve at all if the pending row had been given an account', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await db.exec(`INSERT INTO account (user_id, id, provider, name, created_at)
                     VALUES ('${PLACEHOLDER}', '${SUB}', 'inzhur', 'Inzhur', now());`);
    const res = await approve(db, spy().idp, call(APPROVE_ROUTE));
    expect(res.statusCode).toBe(500);
    expect(await rows()).toEqual([
      expect.objectContaining({ user_id: PLACEHOLDER, status: 'pending' }),
    ]);
  });

  // The same rule for the dataset: `dataset_user_fk` restricts the delete the rekey makes.
  it('could not approve at all if the pending row had been given a dataset', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await db.exec(`INSERT INTO dataset (user_id, id, created_at)
                     VALUES ('${PLACEHOLDER}', '${SUB}', now());`);
    const res = await approve(db, spy().idp, call(APPROVE_ROUTE));
    expect(res.statusCode).toBe(500);
    expect(await rows()).toEqual([
      expect.objectContaining({ user_id: PLACEHOLDER, status: 'pending' }),
    ]);
  });

  // Suppressing the invitation is a trap: a suppressed message that Cognito accepts leaves the
  // account in `FORCE_CHANGE_PASSWORD` with a generated password nobody was sent, and
  // `ForgotPassword` refuses that state.
  it('asks for an emailed invitation and suppresses nothing', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created } = spy();
    await approve(db, idp, call(APPROVE_ROUTE));
    expect(created[0]).toMatchObject({ UserPoolId: POOL, DesiredDeliveryMediums: ['EMAIL'] });
    expect(created[0].MessageAction).toBeUndefined();
  });

  it('creates no second identity on a repeat, and does not call it a fresh approval', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await approve(db, spy().idp, call(APPROVE_ROUTE));

    const again = spy();
    const res = await approve(db, again.idp, call(APPROVE_ROUTE));
    expect(res.statusCode).not.toBe(200);
    expect(again.created).toEqual([]);
    expect(await rows()).toHaveLength(1);
  });

  it('recovers a run whose identity was made and whose row was not', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created, fetched } = spy(SUB);
    const res = await approve(db, idp, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(created).toHaveLength(1);
    expect(fetched).toHaveLength(1);
    expect((await rows())[0].user_id).toBe(SUB);
  });

  it('adopts the identity of an owner who signed themselves up', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created, fetched } = spy(SUB, 'CONFIRMED');
    const res = await approve(db, idp, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(200);
    expect([created.length, fetched.length]).toEqual([1, 1]);
    expect((await rows())[0].user_id).toBe(SUB);
  });

  it('turns an adopted account back on rather than approving onto a disabled one', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, enabled } = spy(SUB, 'CONFIRMED', false);
    const res = await approve(db, idp, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(enabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect((await rows())[0].user_id).toBe(SUB);
  });

  it('does not touch an adopted account that is already on', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, enabled } = spy(SUB, 'CONFIRMED');
    await approve(db, idp, call(APPROVE_ROUTE));

    expect(enabled).toEqual([]);
  });

  // An unconfirmed account is not the owner: the pool holds a username as taken even for a sign-up
  // nobody confirmed, so adopting that `sub` bricks the address rather than merely taking it.
  it('refuses an identity whose holder never proved the address', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp } = spy(SUB, 'UNCONFIRMED');
    const res = await approve(db, idp, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('unclaimed_identity');
    expect(await rows()).toEqual([
      expect.objectContaining({ user_id: PLACEHOLDER, status: 'pending', decided: false }),
    ]);
  });

  it('disables the identity it minted when a reject won the race', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled } = spy();
    const res = await approve(decidedDuring('rejected'), idp, call(APPROVE_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
  });

  it('leaves the identity alone when a concurrent approve won the race', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created, disabled } = spy();
    const res = await approve(decidedDuring('active'), idp, call(APPROVE_ROUTE));

    expect(res.statusCode).not.toBe(200);
    // The mint has to have happened for "left alone" to mean anything.
    expect(created).toHaveLength(1);
    expect(disabled).toEqual([]);
  });

  it('disables the identity it minted when the address ends up holding no row', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created, disabled } = spy();
    const res = await approve(decidedDuring(undefined), idp, call(APPROVE_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(created).toHaveLength(1);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    // BY ADDRESS, not by the id this call was rekeying — the row may now be keyed by a `sub`.
    expect(askedFor).toEqual([[EMAIL]]);
  });

  it('leaves the identity enabled when it cannot read what the address holds', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created, disabled } = spy();
    const res = await approve(blindTo('SELECT status FROM app_user'), idp, call(APPROVE_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(created).toHaveLength(1);
    expect(disabled).toEqual([]);
  });

  it('leaves the identity enabled when the write failed and the application still stands', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled } = spy();
    const res = await approve(failingOn('INSERT INTO app_user'), idp, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(500);
    expect(disabled).toEqual([]);

    const retry = spy(SUB);
    expect((await approve(db, retry.idp, call(APPROVE_ROUTE))).statusCode).toBe(200);
    expect((await rows())[0].user_id).toBe(SUB);
  });

  // A DECLINE DELETES THE ROW, which frees the address: an approve that read the row before the
  // decline committed would otherwise write an `active` row over an application already refused.
  it('writes no account for an application a decline deleted under it', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const declinedFirst: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        if (text === 'BEGIN')
          await db.query('DELETE FROM app_user WHERE user_id = $1', [PLACEHOLDER]);
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };
    const { idp, created, disabled } = spy();
    const res = await approve(declinedFirst, idp, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('already_decided');
    expect(await rows()).toEqual([]);
    expect(await accounts()).toEqual([]);
    // Minted by this call and wanted by no row, so it is withdrawn.
    expect(created).toHaveLength(1);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
  });

  it('leaves the identity enabled when the create answered no sub', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp } = spy();
    const idpWithoutSub = { ...idp, adminCreateUser: async () => ({ User: { Attributes: [] } }) };
    const res = await approve(db, idpWithoutSub, call(APPROVE_ROUTE));

    expect(res.statusCode).toBe(500);
    expect((await rows())[0].status).toBe('pending');
  });
});

describe('what approve refuses before it asks Cognito anything', () => {
  const refusals: [string, () => Promise<unknown>, string][] = [
    ['a row that is not there', async () => undefined, 'missing'],
    [
      'the demo identity',
      async () => db.exec(insert(DEMO_USER_ID, EMAIL, 'active', 'demo')),
      'demo',
    ],
    ['a row already active', async () => db.exec(insert(PLACEHOLDER, EMAIL, 'active')), 'active'],
    [
      'a row already rejected',
      async () => db.exec(insert(PLACEHOLDER, EMAIL, 'rejected')),
      'rejected',
    ],
  ];

  for (const [what, seed, tag] of refusals) {
    it(`refuses ${what}, and the injected client records nothing`, async () => {
      await seed();
      const { idp, created, fetched, disabled } = spy();
      const id = tag === 'demo' ? DEMO_USER_ID : PLACEHOLDER;
      const res = await approve(db, idp, call(APPROVE_ROUTE, id));
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect([created, fetched, disabled]).toEqual([[], [], []]);
    });
  }

  it('names the demo refusal as its own, not as "already decided"', async () => {
    await db.exec(insert(DEMO_USER_ID, DEMO_USER_EMAIL, 'active', 'demo'));
    const res = await approve(db, spy().idp, call(APPROVE_ROUTE, DEMO_USER_ID));
    expect(res.body).toContain('demo');
  });
});

// THE ORDER IS DISABLE, ROW, IDENTITY: the row delete decides against a racing approve, so the one
// step nothing can undo comes after it (*Auth model*).
describe('declining a pending application deletes the row and the identity under its address', () => {
  it('deletes the row and the identity it disabled', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled, deleted } = spy();
    const res = await approve(db, idp, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(await rows()).toEqual([]);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(deleted).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
  });

  it('deletes the row of an applicant who holds no identity, a missing one counting as deleted', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp } = holdingNobody();
    const absent = {
      ...idp,
      adminDeleteUser: async () => {
        throw Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
      },
    };
    const res = await approve(db, absent, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(await rows()).toEqual([]);
  });

  it('leaves the application pending and its identity in place when the row delete fails', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const first = spy();
    const res = await approve(failingOn('DELETE FROM app_user'), first.idp, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(500);
    expect(await rows()).toEqual([
      expect.objectContaining({ user_id: PLACEHOLDER, status: 'pending', decided: false }),
    ]);
    expect(first.deleted).toEqual([]);

    const second = spy();
    expect((await approve(db, second.idp, call(REJECT_ROUTE))).statusCode).toBe(200);
    expect(await rows()).toEqual([]);
    expect(second.deleted).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
  });

  // Logged by the row's id, never the address (*Deployment*).
  it('answers a failure when the identity outlives the deleted row, and names the row', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled } = spy();
    const failing = {
      ...idp,
      adminDeleteUser: async () => {
        throw new Error('TooManyRequestsException');
      },
    };
    const watched = watchConsole();
    try {
      const res = await approve(db, failing, call(REJECT_ROUTE));
      expect(res.statusCode).toBe(500);
      expect(await rows()).toEqual([]);
      // The local account was disabled before the row went, so it cannot sign in.
      expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
      const lines = watched.lines();
      expect(lines.some((line) => line.includes(PLACEHOLDER))).toBe(true);
      for (const line of lines) expect(line).not.toMatch(ADDRESS);
    } finally {
      watched.restore();
    }
  });

  // A Google sign-in during an open window leaves a profile of its own, which the address alias
  // does not reach (*Auth model*).
  it('deletes a Google profile made under the address as well', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, deleted } = holdingNobody();
    const asked: unknown[] = [];
    const google = {
      ...idp,
      listUsers: async (input: unknown) => {
        asked.push(input);
        return { Users: [{ Username: 'Google_1234', UserStatus: 'EXTERNAL_PROVIDER' }] };
      },
    };
    const res = await approve(db, google, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(await rows()).toEqual([]);
    expect(asked).toEqual([{ UserPoolId: POOL, Filter: `email = "${EMAIL}"`, Limit: 60 }]);
    expect(deleted).toContainEqual({ UserPoolId: POOL, Username: 'Google_1234' });
  });

  it('lets a declined address apply again, as a fresh application', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    await approve(db, spy().idp, call(REJECT_ROUTE));
    const res = await applications(db, {
      body: JSON.stringify({ email: EMAIL, botCheck: 'token', termsVersion: TERMS_VERSION }),
    });

    expect(res.statusCode).toBe(202);
    const again = await rows();
    expect(again).toEqual([expect.objectContaining({ status: 'pending', decided: false })]);
    expect(again[0].user_id).not.toBe(PLACEHOLDER);
  });
});

describe('rejecting turns the identity off before the row changes', () => {
  it('asks the pool even for a row that never had an identity, and still deletes the application', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, created, fetched, disabled } = holdingNobody();
    const res = await approve(db, idp, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(200);
    // Asked — without this the test passes for a reject that short-circuited before Cognito.
    expect(fetched).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect([created, disabled]).toEqual([[], []]);
    expect(await rows()).toEqual([]);
  });

  it('disables the identity of an applicant who signed up during an open window', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled } = spy();
    const res = await approve(db, idp, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(await rows()).toEqual([]);
  });

  // An account owns a dataset, so its identity is turned off and kept, never deleted.
  it('disables the identity of somebody who was approved', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp, disabled, deleted } = spy();
    const res = await approve(db, idp, call(REJECT_ROUTE, SUB));

    expect(res.statusCode).toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(deleted).toEqual([]);
    expect((await rows())[0].status).toBe('rejected');
  });

  it('stops the rejection when the pool cannot be asked at all', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const idp = {
      ...spy().idp,
      adminGetUser: async () => {
        throw new Error('TooManyRequestsException');
      },
    };
    const res = await approve(db, idp, call(REJECT_ROUTE));
    expect(res.statusCode).toBe(500);
    expect((await rows())[0].status).toBe('pending');
  });

  // Logged by the row's id, never the address (*Deployment*).
  it('records the decision when the account vanishes between the read and the disable', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const idp = {
      ...spy().idp,
      adminDisableUser: async () => {
        throw Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
      },
    };
    const watched = watchConsole();
    try {
      const res = await approve(db, idp, call(REJECT_ROUTE, SUB));
      expect(res.statusCode).toBe(200);
      expect((await rows())[0].status).toBe('rejected');
      const lines = watched.lines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(SUB);
      expect(lines[0]).not.toMatch(ADDRESS);
    } finally {
      watched.restore();
    }
  });

  it('leaves the row active when the disable fails, so a retry still repairs it', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const idp = {
      ...spy().idp,
      adminDisableUser: async () => {
        throw new Error('TooManyRequestsException');
      },
    };
    const res = await approve(db, idp, call(REJECT_ROUTE, SUB));
    expect(res.statusCode).toBe(500);
    expect((await rows())[0].status).toBe('active');
  });

  it('does not report a rejection that changed nothing', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const res = await approve(swallowing('DELETE FROM app_user'), spy().idp, call(REJECT_ROUTE));
    expect(res.statusCode).not.toBe(200);
    expect((await rows())[0].status).toBe('pending');
  });

  it('puts the account back when an approve won the race', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled, enabled } = spy();
    const res = await approve(decidedDuring('active'), idp, call(REJECT_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(enabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
  });

  it('leaves the account off when another reject won the race', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled, enabled } = spy();
    const res = await approve(decidedDuring('rejected'), idp, call(REJECT_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(enabled).toEqual([]);
  });

  it('leaves the account off when it arrives after the winner disabled it', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled, enabled } = spy(undefined, undefined, false);
    const res = await approve(decidedDuring('rejected'), idp, call(REJECT_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([]);
    expect(enabled).toEqual([]);
  });

  it('leaves an account suspended elsewhere off when its own write fails', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp, disabled, enabled } = spy(undefined, undefined, false);
    const res = await approve(swallowing('UPDATE app_user'), idp, call(REJECT_ROUTE, SUB));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([]);
    expect(enabled).toEqual([]);
  });

  it('puts the account back where the row still wants it', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled, enabled } = spy();
    const res = await approve(decidedDuring('pending'), idp, call(REJECT_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(enabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    // BY ADDRESS — the row this reject read may now be keyed by a `sub` the winner wrote.
    expect(askedFor).toEqual([[EMAIL]]);
  });

  it('records the decision for an account somebody else had already turned off', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp, disabled, enabled, deleted } = spy(undefined, undefined, false);
    const res = await approve(db, idp, call(REJECT_ROUTE, SUB));

    expect(res.statusCode).toBe(200);
    expect([disabled, enabled, deleted]).toEqual([[], [], []]);
    expect((await rows())[0].status).toBe('rejected');
  });

  it('leaves the account off when the address ends up holding no row', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, disabled, enabled } = spy();
    const res = await approve(decidedDuring(undefined), idp, call(REJECT_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(enabled).toEqual([]);
  });

  // The failed read-back is logged by the row's id and the cluster's answer, never the address
  // it was looked up by (*Deployment*).
  it('puts the account back when it cannot tell whether the row was decided', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, enabled } = spy();
    const watched = watchConsole();
    try {
      const res = await approve(blindTo('SELECT status FROM app_user'), idp, call(REJECT_ROUTE));

      expect(res.statusCode).not.toBe(200);
      expect(enabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
      const lines = watched.lines();
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.some((line) => line.includes(PLACEHOLDER))).toBe(true);
      for (const line of lines) expect(line).not.toMatch(ADDRESS);
    } finally {
      watched.restore();
    }
  });

  it('puts the account back when the decision is aborted rather than unmatched', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp, enabled } = spy();
    const res = await approve(failingOn('UPDATE app_user'), idp, call(REJECT_ROUTE, SUB));

    expect(res.statusCode).toBe(500);
    expect(enabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
  });

  it('puts nothing back on an aborted decision it never turned off', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp, enabled } = spy(undefined, undefined, false);
    const res = await approve(failingOn('UPDATE app_user'), idp, call(REJECT_ROUTE, SUB));

    expect(res.statusCode).toBe(500);
    expect(enabled).toEqual([]);
  });

  it('leaves the account off when the rejection is the one that decided the row', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, enabled } = spy();
    const res = await approve(db, idp, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(enabled).toEqual([]);
  });

  it('retries the disable for an enabled account under a rejected row', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'rejected'));
    const { idp, disabled, enabled } = spy();
    const res = await approve(db, idp, call(REJECT_ROUTE));

    expect(res.statusCode).not.toBe(200);
    expect(disabled).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
    expect(enabled).toEqual([]);
  });

  it('does not restamp the decision pair on a second rejection, nor report it as a fresh one', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    await approve(db, spy().idp, call(REJECT_ROUTE, SUB));
    // The RAW pair, not the boolean `rows()` projects: a restamped `decided_at` is invisible to
    // "is not null".
    const pair = async () =>
      (
        await db.query<{ decided_at: Date; decided_by: string }>(
          `SELECT decided_at, decided_by FROM app_user WHERE email = $1`,
          [EMAIL],
        )
      ).rows;
    const first = await pair();

    const again = spy(undefined, undefined, false);
    const other = '9f1e2d3c-0000-4000-8000-00000000ad22';
    await db.exec(insert(other, 'second@quirenote.com', 'active', 'super_admin'));
    const res = await approve(
      db,
      again.idp,
      call(REJECT_ROUTE, SUB, await as(other, 'second@quirenote.com')),
    );
    expect(res.statusCode).not.toBe(200);
    expect([again.disabled, again.enabled]).toEqual([[], []]);
    expect(await pair()).toEqual(first);
  });
});

/** `holding`, with the disable and the enable written to the same log as the pool's own calls, so
 *  their order against the sign-out is visible. An enable finds only a profile the pool holds. */
const ruling = (profiles: Record<string, Profile>) => {
  const held = holding(profiles);
  return {
    ...held,
    idp: {
      ...held.idp,
      adminDisableUser: async ({ Username }: { UserPoolId: string; Username: string }) => {
        held.log.push(`disable ${Username}`);
        return {};
      },
      adminEnableUser: async ({ Username }: { UserPoolId: string; Username: string }) => {
        held.log.push(`enable ${Username}`);
        if (!held.users.has(Username)) {
          throw Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
        }
        return {};
      },
    },
  };
};

const MOVED = { email: 'moved@quirenote.com', external: true, sub: SUB };

describe('rejecting an active account ends its sessions everywhere (ASVS 5.0.0 7.4.2)', () => {
  it('disables the account, then signs out its address, its Google profiles and its sub', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp, log } = ruling({
      [EMAIL]: { email: EMAIL },
      google_1: { email: EMAIL, external: true },
      google_2: MOVED,
    });

    const res = await approve(db, idp, call(REJECT_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"rejected"}']);
    expect(log.filter((l) => !l.startsWith('list'))).toEqual([
      `disable ${EMAIL}`,
      `signOut ${EMAIL}`,
      'signOut google_1',
      'signOut google_2',
    ]);
    expect((await rows())[0].status).toBe('rejected');
  });

  it('answers a failure and keeps the row rejected when the sign-out fails, naming the row', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
    const failing = {
      ...idp,
      adminUserGlobalSignOut: async () => {
        throw new Error('TooManyRequestsException');
      },
    };
    const watched = watchConsole();
    try {
      const res = await approve(db, failing, call(REJECT_ROUTE, SUB));
      expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
      expect((await rows())[0].status).toBe('rejected');
      const lines = watched.lines();
      expect(lines.some((line) => line.includes(SUB))).toBe(true);
      for (const line of lines) expect(line).not.toMatch(ADDRESS);
    } finally {
      watched.restore();
    }
  });

  // THE REPAIR FOR THE FAILURE ABOVE: rejecting again is how the sign-out is retried.
  it('signs the account out again when it is rejected again', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    const { idp, log } = ruling({ [EMAIL]: { email: EMAIL } });
    const off = { ...idp, adminGetUser: async () => ({ Enabled: false }) };

    const res = await approve(db, off, call(REJECT_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([409, '{"error":"already_decided"}']);
    expect(log.filter((l) => !l.startsWith('list'))).toEqual([`signOut ${EMAIL}`]);
  });

  it('signs nothing out when the reject lost the row to another decision', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const { idp, log } = ruling({ [EMAIL]: { email: EMAIL } });

    const res = await approve(swallowing('UPDATE app_user'), idp, call(REJECT_ROUTE, SUB));

    expect(res.statusCode).toBe(409);
    expect(log.filter((l) => l.startsWith('signOut'))).toEqual([]);
  });
});

describe('enabling turns a rejected account back on, its identity first', () => {
  it('re-enables the identity and the row, the caller now named as deciding it', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    const { idp, log } = ruling({ [EMAIL]: { email: EMAIL } });

    const res = await approve(db, idp, call(ENABLE_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"enabled"}']);
    expect(log).toEqual([`enable ${EMAIL}`]);
    const [row] = await rows();
    expect([row.status, row.decided_by, row.decided]).toEqual(['active', ADMIN, true]);
  });

  it('turns the row back on when the pool holds no local identity for it', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    const { idp } = ruling({});

    const res = await approve(db, idp, call(ENABLE_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"enabled"}']);
    expect((await rows())[0].status).toBe('active');
  });

  it('leaves the row rejected when the pool cannot enable the identity', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
    const failing = {
      ...idp,
      adminEnableUser: async () => {
        throw new Error('TooManyRequestsException');
      },
    };

    const res = await approve(db, failing, call(ENABLE_ROUTE, SUB));

    expect(res.statusCode).toBe(500);
    expect((await rows())[0].status).toBe('rejected');
  });

  // An enabled identity under a `rejected` row is refused by every route, and enabling again
  // finishes the job.
  it('leaves the row rejected when its write fails, and enabling again completes it', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    const { idp } = ruling({ [EMAIL]: { email: EMAIL } });

    const first = await approve(failingOn('UPDATE app_user'), idp, call(ENABLE_ROUTE, SUB));
    expect(first.statusCode).toBe(500);
    expect((await rows())[0].status).toBe('rejected');

    const again = await approve(db, idp, call(ENABLE_ROUTE, SUB));
    expect([again.statusCode, (await rows())[0].status]).toEqual([200, 'active']);
  });

  it('does not report an enable that changed nothing', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    const { idp } = ruling({ [EMAIL]: { email: EMAIL } });

    const res = await approve(swallowing('UPDATE app_user'), idp, call(ENABLE_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([409, '{"error":"already_decided"}']);
  });
});

describe('what enable refuses, touching nothing', () => {
  for (const [what, status, body] of [
    ['a pending application, with a key of its own', 'pending', '{"error":"undecided"}'],
    ['an account that is already on', 'active', '{"error":"already_decided"}'],
  ] as const) {
    it(`refuses ${what}`, async () => {
      await db.exec(insert(status === 'pending' ? PLACEHOLDER : SUB, EMAIL, status));
      const { idp, log } = ruling({ [EMAIL]: { email: EMAIL } });
      const id = status === 'pending' ? PLACEHOLDER : SUB;

      const res = await approve(db, idp, call(ENABLE_ROUTE, id));

      expect([res.statusCode, res.body]).toEqual([409, body]);
      expect(log).toEqual([]);
      expect((await rows())[0].status).toBe(status);
    });
  }

  it('refuses the demo row, as its own answer', async () => {
    await db.exec(insert(DEMO_USER_ID, DEMO_USER_EMAIL, 'active', 'demo'));
    const { idp, log } = ruling({});
    const res = await approve(db, idp, call(ENABLE_ROUTE, DEMO_USER_ID));
    expect([res.statusCode, res.body]).toEqual([409, '{"error":"demo"}']);
    expect(log).toEqual([]);
  });

  it('answers not_found for a row that is not there', async () => {
    const res = await approve(db, ruling({}).idp, call(ENABLE_ROUTE, SUB));
    expect([res.statusCode, res.body]).toEqual([404, '{"error":"not_found"}']);
  });

  it('refuses an id that is not a uuid', async () => {
    const res = await approve(db, ruling({}).idp, call(ENABLE_ROUTE, 'not-a-uuid'));
    expect([res.statusCode, res.body]).toEqual([400, '{"error":"invalid_request"}']);
  });
});

describe('every admin route reads the caller off the row', () => {
  const callers: [string, string][] = [
    ['an ordinary user', 'user'],
    ['a pending applicant', 'pending'],
  ];

  for (const route of [APPROVE_ROUTE, REJECT_ROUTE, DELETE_ROUTE, ENABLE_ROUTE]) {
    for (const [what, kind] of callers) {
      it(`refuses ${what} on ${route}`, async () => {
        await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
        const caller = '9f1e2d3c-0000-4000-8000-0000000000e5';
        await db.exec(
          kind === 'user'
            ? insert(caller, 'someone@quirenote.com', 'active')
            : insert(caller, 'someone@quirenote.com', 'pending'),
        );
        const { idp, created, disabled } = spy();
        const res = await approve(
          db,
          idp,
          call(route, PLACEHOLDER, await as(caller, 'someone@quirenote.com')),
        );
        expect(res.statusCode).toBe(403);
        expect([created, disabled]).toEqual([[], []]);
        expect((await rows())[0].status).toBe('pending');
      });
    }

    it.each([
      ['with no session', signedOut, 401, '{"error":"not_authorized"}'],
      ['from another site', crossSite, 403, '{"error":"csrf"}'],
    ] as const)(
      `refuses a request %s on ${route}, deciding nothing`,
      async (_, from, status, body) => {
        await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
        const { idp, created, disabled } = spy();
        const res = await approve(db, idp, from(call(route)));
        expect([res.statusCode, res.body]).toEqual([status, body]);
        expect([created, disabled]).toEqual([[], []]);
        expect((await rows())[0].status).toBe('pending');
      },
    );
  }

  const malformed: [string, ApiEvent][] = [
    ['an unknown route', call('POST /admin/users/{id}/promote')],
    ['no route at all', { pathParameters: { id: PLACEHOLDER }, ...token() }],
    // NOT `call(APPROVE_ROUTE, undefined)` — a default parameter fires on `undefined`, so that
    // spelling sends the PLACEHOLDER and quietly approves a row instead of being refused.
    ['no id', { routeKey: APPROVE_ROUTE, pathParameters: {}, ...token() }],
    ['an id that is not a uuid', call(APPROVE_ROUTE, 'not-a-uuid')],
  ];

  // The target row is seeded and the code is pinned: without a row every case passes against a
  // handler with no guards at all, since a 404 is also `>= 400`. With one present an unknown route
  // would fall through to reject and DECIDE THE APPLICANT.
  for (const [what, event] of malformed) {
    it(`refuses ${what} with a 400, touching neither the row nor Cognito`, async () => {
      await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
      const { idp, created, fetched, disabled } = spy();
      const res = await approve(db, idp, event);
      expect([res.statusCode, res.body]).toEqual([400, '{"error":"invalid_request"}']);
      expect([created, fetched, disabled]).toEqual([[], [], []]);
      expect((await rows())[0].status).toBe('pending');
    });
  }

  // Nobody rules on their own row, because the state it makes has no repair in code. SPELLED BOTH
  // WAYS, and the second spelling is the whole test: a `uuid` column compares canonically, so
  // capitals are the same row to the cluster and a different string to `===`.
  for (const route of [APPROVE_ROUTE, REJECT_ROUTE, DELETE_ROUTE, ENABLE_ROUTE]) {
    for (const [spelling, id] of [
      ['as it is stored', ADMIN],
      ['in capitals', ADMIN.toUpperCase()],
    ] as const) {
      it(`refuses the caller's own row ${spelling} on ${route}`, async () => {
        const { idp, created, disabled } = spy();
        const res = await approve(db, idp, call(route, id));
        expect([res.statusCode, res.body]).toEqual([409, '{"error":"self"}']);
        expect([created, disabled]).toEqual([[], []]);
        expect((await rows(ADMIN_EMAIL))[0].status).toBe('active');
      });
    }
  }

  // The other half of the same fold: a guard refusing capitals outright would be safe and wrong.
  it('approves a target whose id arrived in capitals', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const res = await approve(db, spy().idp, call(APPROVE_ROUTE, PLACEHOLDER.toUpperCase()));
    expect(res.statusCode).toBe(200);
    expect((await rows())[0].user_id).toBe(SUB);
  });
});

describe('the handler answers rather than throwing', () => {
  // An uncaught throw would reach the caller as API Gateway's own 502, so the 500 is proof the
  // failure was answered.
  it('answers a connection failure with its own 500', async () => {
    await expect(handler(call(APPROVE_ROUTE))).resolves.toEqual(
      expect.objectContaining({ statusCode: 500, body: '{"error":"internal"}' }),
    );
  });

  // `pg` EMITS A DROPPED CONNECTION as well as rejecting its query, and an `error` nobody listens for
  // ends the process before a decline has put its disable back.
  it('listens for a dropped connection', async () => {
    const connection = Object.assign(new EventEmitter(), {
      query: (text: string, values?: unknown[]) => db.query(text, values),
      end: async () => {},
    });
    vi.mocked(connect).mockResolvedValue(
      connection as unknown as Awaited<ReturnType<typeof connect>>,
    );
    await handler(call(ENABLE_ROUTE, SUB));
    expect(() => connection.emit('error', new Error('terminated'))).not.toThrow();
  });

  it('queues a notice through the real notifier, at the clock’s own time', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    vi.mocked(connect).mockResolvedValue({
      query: (text: string, values?: unknown[]) => db.query(text, values),
      end: async () => {},
      on: () => {},
    } as unknown as Awaited<ReturnType<typeof connect>>);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      expect((await handler(call(ENABLE_ROUTE, SUB))).statusCode).toBe(200);
    } finally {
      clock.mockRestore();
    }

    const commands = lambdaSend.mock.calls.map(([command]) => command as InvokeCommand);
    expect(commands).toEqual([expect.any(InvokeCommand)]);
    expect(commands[0].input).toMatchObject({
      FunctionName: MAIL_FUNCTION,
      InvocationType: 'Event',
    });
    expect(JSON.parse(String(commands[0].input.Payload))).toEqual(enabledNotice);
  });
});

/** The mail assertion reads `approve.ts` through this, so a comment explaining why no mail client
 *  exists may name one.
 *
 *  Copied SIGNATURE AND ALL rather than imported — the house idiom is a guard that stands
 *  alone, and a copy that drifts in shape cannot be folded back if they are ever pooled. */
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

describe('the function sends no mail itself, Cognito the invitation and the mail function the rest', () => {
  // Asserted on the source: a client never constructed cannot be observed not calling anything.
  it('constructs no mail client and imports no mail SDK', () => {
    const source = stripTs(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'approve.ts'), 'utf8'),
      'approve.ts',
    );
    for (const name of ['client-ses', 'SESClient', 'SendEmail', 'sendMail', 'nodemailer']) {
      expect([name, source.includes(name)]).toEqual([name, false]);
    }
  });
});

// The answers the routes share, driven through each. The gate's own refusals are covered in
// `authorize.test.ts`.
describe('every route meets the gate, and reject reads its argument like approve does', () => {
  const OUTSIDER = '9f1e2d3c-0000-4000-8000-0000000000f7';

  for (const route of [APPROVE_ROUTE, REJECT_ROUTE, DELETE_ROUTE, ENABLE_ROUTE]) {
    it(`refuses a caller whose own row was rejected, on ${route}`, async () => {
      await db.exec(insert(OUTSIDER, 'outsider@quirenote.com', 'rejected'));
      const res = await approve(
        db,
        spy().idp,
        call(route, PLACEHOLDER, await as(OUTSIDER, 'outsider@quirenote.com')),
      );
      expect([route, res.statusCode, res.body]).toEqual([route, 403, '{"error":"rejected"}']);
    });

    it(`refuses a caller with no application at all, on ${route}`, async () => {
      const res = await approve(
        db,
        spy().idp,
        call(route, PLACEHOLDER, await as(OUTSIDER, 'nobody@quirenote.com')),
      );
      expect([route, res.statusCode, res.body]).toEqual([route, 403, '{"error":"no_application"}']);
    });

    it(`asks a super-admin whose row holds no terms version to accept them, on ${route}`, async () => {
      await db.exec(insert(OUTSIDER, 'outsider@quirenote.com', 'active', 'super_admin'));
      await db.query(
        `UPDATE app_user SET terms_version = NULL, terms_accepted_at = NULL WHERE user_id = $1`,
        [OUTSIDER],
      );
      const { idp, created } = spy();
      const res = await approve(
        db,
        idp,
        call(route, PLACEHOLDER, await as(OUTSIDER, 'outsider@quirenote.com')),
      );
      expect([route, res.statusCode, res.body]).toEqual([route, 403, '{"error":"terms"}']);
      expect(created).toEqual([]);
    });

    it(`answers a super-admin a scheduled deletion holds with the date, on ${route}`, async () => {
      await db.exec(insert(OUTSIDER, 'outsider@quirenote.com', 'active', 'super_admin'));
      await db.query(
        `UPDATE app_user SET deletion_due = '2099-12-31', deletion_requested_at = now()
          WHERE user_id = $1`,
        [OUTSIDER],
      );
      const { idp, created } = spy();
      const res = await approve(
        db,
        idp,
        call(route, PLACEHOLDER, await as(OUTSIDER, 'outsider@quirenote.com')),
      );
      expect([route, res.statusCode, res.body]).toEqual([
        route,
        403,
        '{"error":"scheduled","date":"2099-12-31","cancellable":false}',
      ]);
      expect(created).toEqual([]);
    });
  }

  it('refuses an unparseable id on reject, the way approve does', async () => {
    const res = await approve(db, spy().idp, call(REJECT_ROUTE, 'not-a-uuid'));
    expect([res.statusCode, res.body]).toEqual([400, '{"error":"invalid_request"}']);
  });

  it('answers not_found when reject names a row that is not there', async () => {
    const res = await approve(db, spy().idp, call(REJECT_ROUTE, OUTSIDER));
    expect([res.statusCode, res.body]).toEqual([404, '{"error":"not_found"}']);
  });

  it('refuses a demo row on reject, as its own answer', async () => {
    await db.exec(insert(DEMO_USER_ID, DEMO_USER_EMAIL, 'active', 'demo'));
    const res = await approve(db, spy().idp, call(REJECT_ROUTE, DEMO_USER_ID));
    expect([res.statusCode, res.body]).toEqual([409, '{"error":"demo"}']);
  });
});

/** The deletion's pool behind the rest of approve's client: the three calls a deletion makes act
 *  on `profiles`, and the others answer as `spy` does. */
const holding = (profiles: Record<string, Profile>) => {
  const fake = pool(profiles);
  return { ...fake, idp: { ...spy().idp, ...fake.idp } };
};

/** The account a super-admin is asked to delete, keyed by the sub approval minted for it. */
const LEAVING = '9f1e2d3c-0000-4000-8000-0000000000e8';
const LEAVING_EMAIL = 'leaving@quirenote.com';

// The first two name the account and nothing else: the mail function reads its address itself.
const disabledNotice: MailEvent = {
  kind: 'account-disabled',
  userId: SUB,
  params: { disabledAt: NOW_ISO },
};
const enabledNotice: MailEvent = {
  kind: 'account-enabled',
  userId: SUB,
  params: { enabledAt: NOW_ISO },
};
// The row is gone by then, so this one carries the address and language it held.
const deletedNotice = (
  userId = LEAVING,
  address = LEAVING_EMAIL,
  language: 'uk' | 'en' = 'uk',
): MailEvent => ({
  kind: 'account-deleted-by-admin',
  userId,
  to: { address, language },
  params: { deletedAt: NOW_ISO },
});

describe('deleting an account on request', () => {
  for (const status of ['active', 'rejected']) {
    it(`leaves no row of the ${status} account and no identity under its address, ending its sessions first`, async () => {
      await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000, { status });
      const datasets = await datasetsOf(db, LEAVING);
      const { idp, users, log } = holding({
        [LEAVING_EMAIL]: { email: LEAVING_EMAIL },
        google_1: { email: LEAVING_EMAIL, external: true },
      });

      const res = await approve(db, idp, call(DELETE_ROUTE, LEAVING));

      expect([res.statusCode, res.body]).toEqual([200, '{"status":"deleted"}']);
      expect(await held(db, LEAVING, datasets)).toEqual(nothing);
      expect(users.size).toBe(0);
      const firstDelete = log.findIndex((l) => l.startsWith('delete'));
      expect(log.slice(0, firstDelete).filter((l) => l.startsWith('signOut'))).toEqual(
        expect.arrayContaining([`signOut ${LEAVING_EMAIL}`, 'signOut google_1']),
      );
      expect(await rows(ADMIN_EMAIL)).toHaveLength(1);
    });
  }

  // THE ADDRESS CAN MOVE: a Google profile's is mapped again at each sign-in, and the gate finds the
  // row by `sub` first, so the profile the row was written for answers the `sub` filter alone.
  it('deletes the profile the row is keyed by when its address has moved', async () => {
    await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
    const { idp, users, log } = holding({
      google_9: { email: 'moved@quirenote.com', external: true, sub: LEAVING },
    });

    const res = await approve(db, idp, call(DELETE_ROUTE, LEAVING));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"deleted"}']);
    expect(log).toContain('signOut google_9');
    expect(users.size).toBe(0);
  });

  // NAMED BEFORE ANYTHING IRREVERSIBLE, so a deletion nobody asks again still says who began it.
  it('logs who deletes whom, by id, before the first call to the pool', async () => {
    await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
    const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });
    const failing: typeof idp = {
      ...idp,
      listUsers: async () => {
        throw new Error('TooManyRequestsException');
      },
    };
    const watched = watchConsole();
    try {
      const res = await approve(db, failing, call(DELETE_ROUTE, LEAVING));
      expect(res.statusCode).toBe(500);
      const said = watched.lines().filter((l) => l.includes('is deleting'));
      expect(said).toEqual([`approve: ${ADMIN} is deleting the account of row ${LEAVING}`]);
      expect(watched.lines().join('\n')).not.toMatch(ADDRESS);
    } finally {
      watched.restore();
    }
  });

  // A PAGE MAY COME BACK SHORT BEFORE THE END, as the ListUsers reference says of `Limit`.
  it('reads every page of the sub lookup, a short first one included', async () => {
    await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
    const { idp, users, log } = holding({
      google_9: { email: 'moved@quirenote.com', external: true, sub: LEAVING },
    });
    const short: typeof idp = {
      ...idp,
      listUsers: async (input) =>
        input.Filter.startsWith('sub') && input.PaginationToken === undefined
          ? { Users: [], PaginationToken: 'next' }
          : idp.listUsers(input),
    };

    const res = await approve(db, short, call(DELETE_ROUTE, LEAVING));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"deleted"}']);
    expect(log).toContain('signOut google_9');
    expect(users.size).toBe(0);
  });

  // THE ROW GOES LAST, so a row already gone is a deletion that finished.
  it('answers not_found for a row that is not there, and asks the pool nothing', async () => {
    const { idp, log } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });

    const res = await approve(db, idp, call(DELETE_ROUTE, LEAVING));

    expect([res.statusCode, res.body]).toEqual([404, '{"error":"not_found"}']);
    expect(log).toEqual([]);
  });

  it('lets the deleted address apply again, as a fresh application', async () => {
    await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
    const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });
    const gone = await approve(db, idp, call(DELETE_ROUTE, LEAVING));
    expect(gone.statusCode).toBe(200);

    const res = await applications(db, {
      body: JSON.stringify({
        email: LEAVING_EMAIL,
        botCheck: 'token',
        termsVersion: TERMS_VERSION,
      }),
    });

    expect(res.statusCode).toBe(202);
    const again = await rows(LEAVING_EMAIL);
    expect(again).toEqual([expect.objectContaining({ status: 'pending', decided: false })]);
    expect(again[0].user_id).not.toBe(LEAVING);
  });
});

// EVERY SESSION OF THE ACCOUNT ENDS WITH THE RULING (ASVS 5.0 7.4.2), by its id and by its address:
// an unlinked Google profile has a `sub` of its own, and a pending application's row id is a
// placeholder that its identity's sub is not. Another account's session is the one a ruling leaves.
describe('a ruling that takes an account away ends every session of it, and nobody else’s', () => {
  /** Two sessions under `userId`, one under another sub with the same address, and another
   *  account's: the last one's hash. */
  const sessionsOf = async (userId: string, address: string) => {
    await insertSessions(db, userId, 2, { email: address });
    await insertSessions(db, u(7_001), 1, { email: address });
    const [other] = await insertSessions(db, u(7_002), 1, { email: 'someone-else@quirenote.com' });
    return other;
  };
  /** What is left beside the session of the super-admin who ruled. */
  const left = async () =>
    (
      await db.query<{ id_hash: string }>('SELECT id_hash FROM "session" WHERE user_id <> $1', [
        ADMIN,
      ])
    ).rows.map((row) => row.id_hash);

  it('ends them when a pending application is declined', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const other = await sessionsOf(SUB, EMAIL);

    const res = await approve(db, spy().idp, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(200);
    expect(await left()).toEqual([other]);
  });

  // A SIGN-IN UNDER WAY can open one after the first pass, until its identity is gone.
  for (const [what, id, email, status, route] of [
    ['a decline', PLACEHOLDER, EMAIL, 'pending', REJECT_ROUTE],
    ['a deletion', LEAVING, LEAVING_EMAIL, 'active', DELETE_ROUTE],
  ] as const) {
    it(`ends one opened under the address before ${what} has deleted the identity`, async () => {
      await db.exec(insert(id, email, status));
      const { idp } = holding({ [email]: { email } });
      const racing = {
        ...idp,
        adminDeleteUser: async (input: { UserPoolId: string; Username: string }) => {
          await insertSessions(db, u(7_001), 1, { email });
          return idp.adminDeleteUser(input);
        },
      };

      const res = await approve(db, racing, call(route, id));

      expect(res.statusCode).toBe(200);
      expect(await left()).toEqual([]);
    });
  }

  // THE DISABLE IS PUT BACK when the decline stops here and another admin has approved meanwhile.
  it('re-enables the identity when the sessions cannot end and the row was approved meanwhile', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp } = spy();
    const enabled: string[] = [];
    const on = {
      ...idp,
      adminGetUser: async () => ({ Enabled: true }),
      adminEnableUser: async ({ Username }: { UserPoolId: string; Username: string }) => {
        enabled.push(Username);
      },
    };
    const failing: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        if (/DELETE\s+FROM\s+"?session/i.test(text)) {
          await db.query(`UPDATE app_user SET status = 'active' WHERE user_id = $1`, [PLACEHOLDER]);
          throw Object.assign(new Error('the connection dropped'), { code: '08006' });
        }
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await approve(failing, on, call(REJECT_ROUTE));

    expect(res.statusCode).toBe(500);
    expect(enabled).toEqual([EMAIL]);
  });

  it('ends them when an active account is disabled', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const other = await sessionsOf(SUB, EMAIL);
    const { idp } = ruling({ [EMAIL]: { email: EMAIL } });

    const res = await approve(db, idp, call(REJECT_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"rejected"}']);
    expect(await left()).toEqual([other]);
  });

  // THE REPAIR FOR A SIGN-OUT THAT FAILED: rejecting again ends what survived.
  it('ends the ones that survived when a rejected account is rejected again', async () => {
    await db.exec(insert(SUB, EMAIL, 'rejected'));
    const other = await sessionsOf(SUB, EMAIL);
    const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
    const off = { ...idp, adminGetUser: async () => ({ Enabled: false }) };

    const res = await approve(db, off, call(REJECT_ROUTE, SUB));

    expect(res.statusCode).toBe(409);
    expect(await left()).toEqual([other]);
  });

  it('ends them when an account is deleted on request', async () => {
    await db.exec(insert(LEAVING, LEAVING_EMAIL, 'active'));
    const other = await sessionsOf(LEAVING, LEAVING_EMAIL);
    const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });

    const res = await approve(db, idp, call(DELETE_ROUTE, LEAVING));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"deleted"}']);
    expect(await left()).toEqual([other]);
  });
});

describe('what the deletion refuses, touching nothing', () => {
  it("refuses the caller's own row", async () => {
    const { idp, log } = holding({ [ADMIN_EMAIL]: { email: ADMIN_EMAIL } });
    const res = await approve(db, idp, call(DELETE_ROUTE, ADMIN));
    expect([res.statusCode, res.body]).toEqual([409, '{"error":"self"}']);
    expect(log).toEqual([]);
    expect(await rows(ADMIN_EMAIL)).toHaveLength(1);
  });

  it('refuses the demo row', async () => {
    await db.exec(insert(DEMO_USER_ID, DEMO_USER_EMAIL, 'active', 'demo'));
    const { idp, log } = holding({});
    const res = await approve(db, idp, call(DELETE_ROUTE, DEMO_USER_ID));
    expect([res.statusCode, res.body]).toEqual([409, '{"error":"demo"}']);
    expect(log).toEqual([]);
    expect(await rows(DEMO_USER_EMAIL)).toHaveLength(1);
  });

  // A DECLINE ALREADY DELETES ONE. The key is not the gate's `pending`, which the app reads as the
  // caller's own application.
  it('refuses a pending application with a key of its own', async () => {
    await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
    const { idp, log } = holding({ [EMAIL]: { email: EMAIL } });
    const res = await approve(db, idp, call(DELETE_ROUTE, PLACEHOLDER));
    expect([res.statusCode, res.body]).toEqual([409, '{"error":"undecided"}']);
    expect(log).toEqual([]);
    expect((await rows())[0].status).toBe('pending');
  });

  it('refuses an id that is not a uuid', async () => {
    const { idp, log } = holding({});
    const res = await approve(db, idp, call(DELETE_ROUTE, 'not-a-uuid'));
    expect([res.statusCode, res.body]).toEqual([400, '{"error":"invalid_request"}']);
    expect(log).toEqual([]);
  });
});

describe('a deletion cut short completes when asked again', () => {
  /** Fails the `at`-th call of either kind, once, and counts every call it sees. */
  const failingAt = (at: number, idp: ReturnType<typeof holding>['idp']) => {
    let calls = 0;
    const tick = () => {
      calls += 1;
      if (calls === at) throw new Error('cut short');
    };
    const client: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        tick();
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };
    const identity: typeof idp = {
      ...idp,
      adminUserGlobalSignOut: async (input) => (tick(), idp.adminUserGlobalSignOut(input)),
      adminDeleteUser: async (input) => (tick(), idp.adminDeleteUser(input)),
      listUsers: async (input) => (tick(), idp.listUsers(input)),
    };
    return { client, identity, calls: () => calls };
  };

  it('from a cut at every step it takes, the row standing until the last one, one notice in all', async () => {
    let cuts = 0;
    let rowGone = 0;
    for (let at = 1; ; at += 1) {
      invoked = [];
      const userId = u(900_000 + at);
      const email = `cut-${at}@quirenote.com`;
      await seedAccount(db, userId, email, at * 1_000);
      const datasets = await datasetsOf(db, userId);
      const { idp, users } = holding({
        [email]: { email },
        [`google_${at}`]: { email: `moved-${at}@quirenote.com`, external: true, sub: userId },
      });
      const cut = failingAt(at, idp);

      const first = await approve(cut.client, cut.identity, call(DELETE_ROUTE, userId));
      if (first.statusCode === 200) {
        // Past the last call: the cut never landed, and every earlier one did.
        expect(cut.calls()).toBe(at - 1);
        expect(sent()).toEqual([deletedNotice(userId, email)]);
        break;
      }
      expect([at, first.statusCode]).toEqual([at, 500]);
      cuts += 1;
      if ((await rows(email)).length === 0) rowGone += 1;
      // The notice follows the row, and a cut ask never reached the row’s end.
      expect([at, invoked]).toEqual([at, []]);

      const again = await approve(db, idp, call(DELETE_ROUTE, userId));
      expect([at, again.statusCode]).toEqual([at, 200]);
      expect(await held(db, userId, datasets)).toEqual(nothing);
      expect(users.size).toBe(0);
      expect([at, sent()]).toEqual([at, [deletedNotice(userId, email)]]);
    }
    expect(cuts).toBeGreaterThan(20);
    // THE ROW IS WHAT ASKING AGAIN FINDS: no cut leaves the account without it.
    expect(rowGone).toBe(0);
  });
});

/** A notifier that reads the world as it is when invoked, which is what "after the write" means. */
const observing = <T>(look: () => Promise<T>, seen: T[]): Notifier => ({
  invoke: async (input) => {
    invoked.push(input);
    seen.push(await look());
    return {};
  },
});

const standing = async (email = EMAIL) =>
  (await rows(email)).map(({ status, decided_by }) => ({ status, decided_by }));

/** The holder's own request for a deletion, as the schedule route stores it. */
const schedule = (userId: string) =>
  db.query(
    `UPDATE app_user SET deletion_due = '2099-12-31', deletion_requested_at = now()
      WHERE user_id = $1`,
    [userId],
  );

// A DELETION AND A DISABLE ARE EACH GUARDED AGAINST THE OTHER'S STATE, so the two never meet: the
// disabled letter says the data is kept, and the purge would delete it.
describe('disabling an account whose deletion is scheduled', () => {
  /** The row's own columns, the decision pair as text so a restamp shows. */
  const stateOf = async () =>
    (
      await db.query<{
        status: string;
        decided_at: string;
        decided_by: string;
        due: string | null;
      }>(
        `SELECT status, decided_at::text AS decided_at, decided_by, deletion_due::text AS due
           FROM app_user WHERE user_id = $1`,
        [SUB],
      )
    ).rows;
  const sessionsOf = async (userId: string) =>
    (await db.query('SELECT 1 FROM "session" WHERE user_id = $1', [userId])).rows;
  /** The real cluster, except that the holder presses the schedule just before the ruling's own
   *  write: after this reject read the row, before its write. */
  const heldDuring = (userId: string): SqlClient => ({
    query: async <R>(text: string, values?: unknown[]) => {
      if (text.includes("SET status = 'rejected'")) await schedule(userId);
      return db.query<R>(text, values) as Promise<{ rows: R[] }>;
    },
  });
  const address = [{ UserPoolId: POOL, Username: EMAIL }];

  it('refuses it with its own 409, leaving the row, the identity and the sessions as they were', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    await insertSession(db, { userId: SUB, email: EMAIL });
    await schedule(SUB);
    const before = await stateOf();
    const { idp, disabled, enabled, signedOut } = spy();

    const res = await approve(db, idp, call(REJECT_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([409, '{"error":"deletion_scheduled"}']);
    expect(before).toEqual([expect.objectContaining({ status: 'active', due: '2099-12-31' })]);
    expect(await stateOf()).toEqual(before);
    expect([disabled, enabled, signedOut]).toEqual([[], [], []]);
    expect(await sessionsOf(SUB)).toHaveLength(1);
    expect(invoked).toEqual([]);
  });

  // The hold lands after the read this reject decided on, so only the write's own guard can see it.
  it('refuses it the same when the hold lands between the read and the write, and the identity ends enabled', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    const [was] = await stateOf();
    const { idp, disabled, enabled } = spy();

    const res = await approve(heldDuring(SUB), idp, call(REJECT_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([409, '{"error":"deletion_scheduled"}']);
    expect([disabled, enabled]).toEqual([address, address]);
    expect(await stateOf()).toEqual([{ ...was, due: '2099-12-31' }]);
    expect(invoked).toEqual([]);
  });

  // The refusal ends with the hold: the account refused while held is disabled once it is cancelled.
  it('disables the same account once the holder has cancelled, and asks for its letter', async () => {
    await db.exec(insert(SUB, EMAIL, 'active'));
    await schedule(SUB);
    const { idp } = ruling({ [EMAIL]: { email: EMAIL } });

    const refused = await approve(db, idp, call(REJECT_ROUTE, SUB));
    expect([refused.statusCode, refused.body]).toEqual([409, '{"error":"deletion_scheduled"}']);
    expect(invoked).toEqual([]);

    await db.query(
      'UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL WHERE user_id = $1',
      [SUB],
    );
    const res = await approve(db, idp, call(REJECT_ROUTE, SUB));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"rejected"}']);
    expect((await rows())[0].status).toBe('rejected');
    expect(sent()).toEqual([disabledNotice]);
  });

  // The deletion the holder asked for may be carried out at once, so the delete takes a held row.
  it('still deletes it from the users page’s route', async () => {
    await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
    await schedule(LEAVING);
    const datasets = await datasetsOf(db, LEAVING);
    const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });

    const res = await approve(db, idp, call(DELETE_ROUTE, LEAVING));

    expect([res.statusCode, res.body]).toEqual([200, '{"status":"deleted"}']);
    expect(await held(db, LEAVING, datasets)).toEqual(nothing);
  });
});

// The account's holder is told once its write has landed, and never for a ruling that changed
// nothing: the notice is queued, and a failure to queue it is not the route's.
describe('the notices a ruling queues', () => {
  describe('disabling an account', () => {
    it('invokes the mail function once, asynchronously, naming the account and no address', async () => {
      await db.exec(insert(SUB, EMAIL, 'active'));
      const { idp } = ruling({ [EMAIL]: { email: EMAIL } });

      const res = await approve(db, idp, call(REJECT_ROUTE, SUB));

      expect([res.statusCode, res.body]).toEqual([200, '{"status":"rejected"}']);
      expect(invoked).toEqual([
        expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
      ]);
      expect(sent()).toEqual([disabledNotice]);
      expect(sent()[0]).not.toHaveProperty('to');
      expect(invoked[0].Payload).not.toMatch(ADDRESS);
    });

    it('sends it once the row is rejected', async () => {
      await db.exec(insert(SUB, EMAIL, 'active'));
      const seen: unknown[] = [];
      const notifier = observing(async () => standing(), seen);

      await approve(db, ruling({ [EMAIL]: { email: EMAIL } }).idp, call(REJECT_ROUTE, SUB), {
        notifier,
        now: () => NOW,
      });

      expect(seen).toEqual([[{ status: 'rejected', decided_by: ADMIN }]]);
    });

    // The row is decided, so no later call could send what this one lost: rejecting again finds
    // it `rejected` and cannot tell whether a notice went.
    it('answers 500 when the sign-out fails and still sends its notice, and rejecting again sends no second', async () => {
      await db.exec(insert(SUB, EMAIL, 'active'));
      const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
      const failing = {
        ...idp,
        adminUserGlobalSignOut: async () => {
          throw new Error('TooManyRequestsException');
        },
      };
      const watched = watchConsole();
      try {
        const res = await approve(db, failing, call(REJECT_ROUTE, SUB));
        expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
        expect(sent()).toEqual([disabledNotice]);

        const off = { ...idp, adminGetUser: async () => ({ Enabled: false }) };
        const again = await approve(db, off, call(REJECT_ROUTE, SUB));
        expect(again.statusCode).toBe(409);
        expect(sent()).toEqual([disabledNotice]);
      } finally {
        watched.restore();
      }
    });
  });

  describe('enabling an account', () => {
    it('invokes the mail function once, asynchronously, naming the account and no address', async () => {
      await db.exec(insert(SUB, EMAIL, 'rejected'));
      const { idp } = ruling({ [EMAIL]: { email: EMAIL } });

      const res = await approve(db, idp, call(ENABLE_ROUTE, SUB));

      expect([res.statusCode, res.body]).toEqual([200, '{"status":"enabled"}']);
      expect(invoked).toEqual([
        expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
      ]);
      expect(sent()).toEqual([enabledNotice]);
      expect(sent()[0]).not.toHaveProperty('to');
      expect(invoked[0].Payload).not.toMatch(ADDRESS);
    });

    it('sends it once the row is active again', async () => {
      await db.exec(insert(SUB, EMAIL, 'rejected'));
      const seen: unknown[] = [];
      const notifier = observing(async () => standing(), seen);

      await approve(db, ruling({ [EMAIL]: { email: EMAIL } }).idp, call(ENABLE_ROUTE, SUB), {
        notifier,
        now: () => NOW,
      });

      expect(seen).toEqual([[{ status: 'active', decided_by: ADMIN }]]);
    });
  });

  describe('deleting an account', () => {
    it.each([
      [null, 'uk'],
      ['{"language":"en"}', 'en'],
    ] as const)(
      'invokes the mail function once with the address and language the row held, settings %s',
      async (settings, language) => {
        await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
        await db.query('UPDATE app_user SET settings = $1 WHERE user_id = $2', [settings, LEAVING]);
        const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });

        const res = await approve(db, idp, call(DELETE_ROUTE, LEAVING));

        expect([res.statusCode, res.body]).toEqual([200, '{"status":"deleted"}']);
        expect(invoked).toEqual([
          expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
        ]);
        expect(sent()).toEqual([deletedNotice(LEAVING, LEAVING_EMAIL, language)]);
      },
    );

    it('tells the holder of a disabled account too', async () => {
      await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000, { status: 'rejected' });
      const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });

      expect((await approve(db, idp, call(DELETE_ROUTE, LEAVING))).statusCode).toBe(200);
      expect(sent()).toEqual([deletedNotice()]);
    });

    // The row is what the address was read from, and it is gone before the notice is asked for.
    it('sends it once the rows and the identities are gone', async () => {
      await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
      const { idp, users } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });
      const seen: unknown[] = [];
      const notifier = observing(
        async () => ({ rows: await rows(LEAVING_EMAIL), pooled: users.size }),
        seen,
      );

      await approve(db, idp, call(DELETE_ROUTE, LEAVING), { notifier, now: () => NOW });

      expect(seen).toEqual([{ rows: [], pooled: 0 }]);
      expect(sent()).toEqual([deletedNotice()]);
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
    const cases: {
      name: string;
      kind: string;
      id: string;
      run: (notices: Notices) => Promise<ApiResult>;
      answered: readonly [number, string];
      stands: () => Promise<unknown>;
      stood: unknown;
    }[] = [
      {
        name: 'disabling',
        kind: 'account-disabled',
        id: SUB,
        run: async (notices) => {
          await db.exec(insert(SUB, EMAIL, 'active'));
          const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
          return approve(db, idp, call(REJECT_ROUTE, SUB), notices);
        },
        answered: [200, '{"status":"rejected"}'],
        stands: standing,
        stood: [{ status: 'rejected', decided_by: ADMIN }],
      },
      {
        name: 'enabling',
        kind: 'account-enabled',
        id: SUB,
        run: async (notices) => {
          await db.exec(insert(SUB, EMAIL, 'rejected'));
          const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
          return approve(db, idp, call(ENABLE_ROUTE, SUB), notices);
        },
        answered: [200, '{"status":"enabled"}'],
        stands: standing,
        stood: [{ status: 'active', decided_by: ADMIN }],
      },
      {
        name: 'deleting',
        kind: 'account-deleted-by-admin',
        id: LEAVING,
        run: async (notices) => {
          await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
          const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });
          return approve(db, idp, call(DELETE_ROUTE, LEAVING), notices);
        },
        answered: [200, '{"status":"deleted"}'],
        stands: async () => ({
          rows: await rows(LEAVING_EMAIL),
          assets: (await db.query('SELECT 1 FROM asset')).rows.length,
        }),
        stood: { rows: [], assets: 0 },
      },
    ];

    describe.each(cases)('$name', ({ kind, id, run, answered, stands, stood }) => {
      let watched: ReturnType<typeof watchConsole>;
      beforeEach(() => {
        watched = watchConsole();
      });
      afterEach(() => watched.restore());

      it.each(failures)(
        'answers as it would without it when the invoke %s, and leaves the database so',
        async (_how, notifier) => {
          const res = await run(noticesTo(notifier));
          expect([res.statusCode, res.body]).toEqual(answered);
          expect(invoked).toHaveLength(1);
          expect(await stands()).toEqual(stood);
          const lines = watched.lines();
          expect(lines.some((line) => line.includes(kind) && line.includes(id))).toBe(true);
          for (const line of lines) expect(line).not.toMatch(ADDRESS);
        },
      );
    });
  });

  // Nothing was decided, so nothing is told.
  describe('a refusal, a ruling that changed nothing, or a failure', () => {
    // Already off in the pool, so the repeat has nothing to disable.
    const off = { adminGetUser: async () => ({ Enabled: false }) };

    it.each([
      [
        'approving an application',
        200,
        async () => {
          await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
          return approve(db, spy().idp, call(APPROVE_ROUTE));
        },
      ],
      [
        'declining a pending application',
        200,
        async () => {
          await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
          return approve(db, spy().idp, call(REJECT_ROUTE));
        },
      ],
      [
        'rejecting an account already rejected',
        409,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'rejected'));
          const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
          return approve(db, { ...idp, ...off }, call(REJECT_ROUTE, SUB));
        },
      ],
      [
        'enabling an account already on',
        409,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'active'));
          return approve(db, ruling({ [EMAIL]: { email: EMAIL } }).idp, call(ENABLE_ROUTE, SUB));
        },
      ],
      // A scheduled deletion refuses the disable; the enabled letter says sign-in works as before,
      // which is not true while one is scheduled.
      [
        'disabling an account whose deletion is scheduled',
        409,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'active'));
          await schedule(SUB);
          return approve(db, ruling({ [EMAIL]: { email: EMAIL } }).idp, call(REJECT_ROUTE, SUB));
        },
      ],
      [
        'enabling an account whose deletion is scheduled',
        200,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'rejected'));
          await schedule(SUB);
          return approve(db, ruling({ [EMAIL]: { email: EMAIL } }).idp, call(ENABLE_ROUTE, SUB));
        },
      ],
      [
        'a reject whose write matched no row',
        409,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'active'));
          const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
          return approve(swallowing('UPDATE app_user'), idp, call(REJECT_ROUTE, SUB));
        },
      ],
      [
        'an enable whose write matched no row',
        409,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'rejected'));
          const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
          return approve(swallowing('UPDATE app_user'), idp, call(ENABLE_ROUTE, SUB));
        },
      ],
      [
        'a reject whose write failed',
        500,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'active'));
          const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
          return approve(failingOn('UPDATE app_user'), idp, call(REJECT_ROUTE, SUB));
        },
      ],
      [
        'an enable whose write failed',
        500,
        async () => {
          await db.exec(insert(SUB, EMAIL, 'rejected'));
          const { idp } = ruling({ [EMAIL]: { email: EMAIL } });
          return approve(failingOn('UPDATE app_user'), idp, call(ENABLE_ROUTE, SUB));
        },
      ],
      [
        'a deletion of the caller’s own row',
        409,
        async () => approve(db, holding({}).idp, call(DELETE_ROUTE, ADMIN)),
      ],
      [
        'a deletion of the demo account',
        409,
        async () => {
          await db.exec(insert(DEMO_USER_ID, DEMO_USER_EMAIL, 'active', 'demo'));
          return approve(db, holding({}).idp, call(DELETE_ROUTE, DEMO_USER_ID));
        },
      ],
      [
        'a deletion of a pending application',
        409,
        async () => {
          await db.exec(insert(PLACEHOLDER, EMAIL, 'pending'));
          return approve(db, holding({}).idp, call(DELETE_ROUTE, PLACEHOLDER));
        },
      ],
      [
        'a deletion that failed before the row went',
        500,
        async () => {
          await seedAccount(db, LEAVING, LEAVING_EMAIL, 1_000);
          const { idp } = holding({ [LEAVING_EMAIL]: { email: LEAVING_EMAIL } });
          return approve(failingOn('DELETE FROM app_user'), idp, call(DELETE_ROUTE, LEAVING));
        },
      ],
    ] as [string, number, () => Promise<ApiResult>][])(
      '%s answers %i and invokes nothing',
      async (_what, status, run) => {
        const watched = watchConsole();
        try {
          expect((await run()).statusCode).toBe(status);
          expect(invoked).toEqual([]);
        } finally {
          watched.restore();
        }
      },
    );
  });
});

proveRouteContract({ declared: RESPONSES, observed, minimum: 20 });
