// The session the auth relay keeps for each signed-in browser, on PGlite with every migration: what a
// sign-in writes, what a request may read of it, and every way it ends. The id is the browser's alone
// and the table holds its hash, so a copy of the table signs nobody in (*Auth model*).
import { createHash, randomBytes } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';

import { insertSessions, u } from './__fixtures__/account-rows';
import { ceilingClient, userDb } from './__fixtures__/pglite';
import { BATCH_ROWS } from './collect';
import type { SqlClient } from './migrate';
import { RETRY_DELAYS_MS } from './provision';
import { seal, unseal } from './sealed';
import {
  SESSION_IDLE_SECONDS,
  SESSION_SECONDS,
  type SignIn,
  accessKeyOf,
  endSession,
  endSessionsOf,
  openSession,
  readSession,
  renewSession,
} from './session';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 9, 0, 0);
/** The sign-in Cognito dates, in seconds as the token spells it. */
const AUTH_TIME = 1_793_014_704;
const ACCESS_TOKEN = [
  'eyJhbGciOiJSUzI1NiJ9',
  'eyJ1c2UiOiJhY2Nlc3MiLCJzdWIiOiJvd25lciJ9',
  'c2lnbmF0dXJlLW9mLXRoZS1hY2Nlc3MtdG9rZW4',
].join('.');

const ALICE = u(1);
const ALICE_EMAIL = 'alice@quirenote.com';
const BOB = u(2);
const BOB_EMAIL = 'bob@quirenote.com';

const WHO: SignIn = {
  userId: ALICE,
  email: ALICE_EMAIL,
  username: 'alice-username',
  emailVerified: true,
  google: false,
  authenticatedAt: AUTH_TIME,
  accessToken: ACCESS_TOKEN,
};

const hashOf = (id: string) => createHash('sha256').update(id).digest('hex');

type Row = {
  id_hash: string;
  user_id: string;
  email: string;
  username: string;
  email_verified: boolean;
  google: boolean;
  authenticated_at: Date;
  access_token: string;
  created_at: Date;
  last_used_at: Date;
  expires_at: Date;
};

let db: PGlite;
let cluster: SqlClient;

const rows = async () => (await db.query<Row>('SELECT * FROM "session" ORDER BY id_hash')).rows;
const hashes = async () => (await rows()).map((r) => r.id_hash).sort();
const sessionsOf = async (userId: string) =>
  (await rows()).filter((r) => r.user_id === userId).map((r) => r.id_hash);

beforeEach(async () => {
  db = await userDb();
  cluster = { query: (text, values) => db.query(text, values) };
});

describe('the limits', () => {
  it('are two hours idle and twenty-four in all', () => {
    expect(SESSION_IDLE_SECONDS).toBe(7_200);
    expect(SESSION_SECONDS).toBe(86_400);
  });
});

describe('opening a session', () => {
  it('answers a 32-byte random id as 43 base64url characters, a new one every time', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) ids.push(await openSession(cluster, WHO, NOW));

    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(id, 'base64url')).toHaveLength(32);
    }
    expect(new Set(ids).size).toBe(20);
    expect(await hashes()).toEqual(ids.map(hashOf).sort());
  });

  it('writes the sign-in under the hash of the id, dated by the clock it is given', async () => {
    const id = await openSession(cluster, WHO, NOW);

    expect(await rows()).toEqual([
      {
        id_hash: hashOf(id),
        user_id: ALICE,
        email: ALICE_EMAIL,
        username: 'alice-username',
        email_verified: true,
        google: false,
        authenticated_at: new Date(AUTH_TIME * 1000),
        access_token: expect.any(String),
        created_at: new Date(NOW),
        last_used_at: new Date(NOW),
        expires_at: new Date(NOW + 24 * HOUR),
      },
    ]);
  });

  it('keeps what the sign-in says of Google and of the address as it was said', async () => {
    await openSession(cluster, { ...WHO, google: true, emailVerified: false }, NOW);

    expect(await rows()).toEqual([
      expect.objectContaining({ google: true, email_verified: false }),
    ]);
  });

  it('keeps the sessions of one account side by side', async () => {
    await openSession(cluster, WHO, NOW);
    await openSession(cluster, WHO, NOW + 1);

    expect(await sessionsOf(ALICE)).toHaveLength(2);
  });
});

// NEITHER THE ID NOR A TOKEN CAN BE READ IN THE TABLE: the id is hashed, the token sealed under a key
// drawn from the id, which the table does not hold.
describe('what the table holds of a sign-in', () => {
  it('holds neither the id nor the access token, or any part of either, in any column', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const [row] = await rows();

    for (const [column, value] of Object.entries(row)) {
      const text = value instanceof Date ? value.toISOString() : String(value);
      const decoded = Buffer.from(text, 'base64url').toString('latin1');
      for (const secret of [id, ACCESS_TOKEN, ...ACCESS_TOKEN.split('.')]) {
        expect([column, text.includes(secret), decoded.includes(secret)]).toEqual([
          column,
          false,
          false,
        ]);
      }
    }
  });

  it('holds the access token sealed under a key the id alone gives', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const [{ access_token: stored }] = await rows();

    expect(unseal(accessKeyOf(id), stored)).toBe(ACCESS_TOKEN);
    expect(unseal(accessKeyOf(await openSession(cluster, WHO, NOW)), stored)).toBeUndefined();
  });

  it('gives a key the table itself cannot make', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const [{ id_hash: hash, access_token: stored }] = await rows();
    const key = accessKeyOf(id);

    expect(key).toHaveLength(32);
    expect(accessKeyOf(id).equals(key)).toBe(true);
    expect(accessKeyOf(randomBytes(32).toString('base64url')).equals(key)).toBe(false);
    expect(key.equals(Buffer.from(hash, 'hex'))).toBe(false);
    expect(unseal(Buffer.from(hash, 'hex'), stored)).toBeUndefined();
  });

  it('does not let the hash stand in for the id', async () => {
    const id = await openSession(cluster, WHO, NOW);

    expect(await readSession(cluster, id, NOW)).toBeDefined();
    expect(await readSession(cluster, hashOf(id), NOW)).toBeUndefined();
  });
});

// THE CRITERION'S LIMITS, each at its edge: a session is live strictly before the instant a limit
// names, so the limit's own instant is already over. A read writes nothing, so it moves neither.
describe('reading a session', () => {
  const at = (ms: number) => NOW + ms;

  it('answers the account of a live session, its pool username and the access token it holds', async () => {
    const id = await openSession(cluster, { ...WHO, google: true }, NOW);

    expect(await readSession(cluster, id, at(1_000))).toEqual({
      userId: ALICE,
      email: ALICE_EMAIL,
      username: 'alice-username',
      google: true,
      authenticatedAt: AUTH_TIME,
      accessToken: ACCESS_TOKEN,
    });
  });

  it('answers each session its own username and token, whatever else the table holds', async () => {
    const bob = { ...WHO, userId: BOB, email: BOB_EMAIL, username: 'bob-username' };
    const [a, b] = [
      await openSession(cluster, WHO, NOW),
      await openSession(cluster, { ...bob, accessToken: 'another.access.token' }, NOW),
    ];

    expect(await readSession(cluster, a, NOW)).toMatchObject({
      username: 'alice-username',
      accessToken: ACCESS_TOKEN,
    });
    expect(await readSession(cluster, b, NOW)).toMatchObject({
      username: 'bob-username',
      accessToken: 'another.access.token',
    });
  });

  // A VALUE THE ID'S KEY DOES NOT OPEN IS NO TOKEN, and costs the session nothing else: the caller
  // answers a new sign-in is needed, and the session goes on.
  const UNOPENABLE: [string, (stored: string) => string][] = [
    ['text that was never sealed', () => 'not-a-sealed-value'],
    ['the token itself, unsealed', () => ACCESS_TOKEN],
    ['a value sealed under another session’s key', () => seal(randomBytes(32), ACCESS_TOKEN)],
    [
      'a sealed value with one character changed',
      (stored) => stored.slice(0, 20) + (stored[20] === 'A' ? 'B' : 'A') + stored.slice(21),
    ],
    ['a sealed value cut short', (stored) => stored.slice(0, 20)],
  ];
  for (const [what, spoil] of UNOPENABLE) {
    it(`answers the rest of a live session, and no token, for ${what}`, async () => {
      const id = await openSession(cluster, { ...WHO, google: true }, NOW);
      const [{ access_token: stored }] = await rows();
      await db.query('UPDATE "session" SET access_token = $1', [spoil(stored)]);

      const read = await readSession(cluster, id, at(1_000));

      expect(read).toMatchObject({ username: 'alice-username' });
      expect(read).toEqual({
        userId: ALICE,
        email: ALICE_EMAIL,
        username: 'alice-username',
        google: true,
        authenticatedAt: AUTH_TIME,
        accessToken: undefined,
      });
    });
  }

  it('is live a millisecond inside two hours idle, and over at two hours', async () => {
    const id = await openSession(cluster, WHO, NOW);

    expect(await readSession(cluster, id, at(2 * HOUR - 1))).toBeDefined();
    expect(await readSession(cluster, id, at(2 * HOUR))).toBeUndefined();
    expect(await readSession(cluster, id, at(2 * HOUR + 1))).toBeUndefined();
  });

  it('measures the idle limit from the last use, not from the sign-in', async () => {
    const id = await openSession(cluster, WHO, NOW);
    await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
      new Date(at(HOUR)).toISOString(),
    ]);

    expect(await readSession(cluster, id, at(3 * HOUR - 1))).toBeDefined();
    expect(await readSession(cluster, id, at(3 * HOUR))).toBeUndefined();
  });

  it('is live a millisecond inside twenty-four hours, and over at twenty-four, however lately used', async () => {
    const id = await openSession(cluster, WHO, NOW);
    await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
      new Date(at(23 * HOUR)).toISOString(),
    ]);

    expect(await readSession(cluster, id, at(24 * HOUR - 1))).toBeDefined();
    expect(await readSession(cluster, id, at(24 * HOUR))).toBeUndefined();
    expect(await readSession(cluster, id, at(24 * HOUR + 1))).toBeUndefined();
  });

  it('answers nothing for an id it does not hold, or one that is no id', async () => {
    await openSession(cluster, WHO, NOW);

    for (const id of [randomBytes(32).toString('base64url'), '', 'x', ' '.repeat(43)]) {
      expect([id, await readSession(cluster, id, NOW)]).toEqual([id, undefined]);
    }
  });

  it('answers nothing for a session that was ended', async () => {
    const id = await openSession(cluster, WHO, NOW);
    await endSession(cluster, id);

    expect(await readSession(cluster, id, NOW)).toBeUndefined();
  });

  it('writes nothing, whatever it answers', async () => {
    const live = await openSession(cluster, WHO, NOW);
    const over = await openSession(cluster, { ...WHO, userId: BOB }, NOW);
    const before = await rows();

    await readSession(cluster, live, at(HOUR));
    await readSession(cluster, over, at(3 * HOUR));
    await readSession(cluster, randomBytes(32).toString('base64url'), NOW);

    expect(await rows()).toEqual(before);
  });
});

describe('ending a session', () => {
  it('ends the one it is given, and no other, the same account’s included', async () => {
    const [a, b] = [await openSession(cluster, WHO, NOW), await openSession(cluster, WHO, NOW)];
    const other = await openSession(cluster, { ...WHO, userId: BOB, email: BOB_EMAIL }, NOW);

    await endSession(cluster, a);

    expect(await hashes()).toEqual([hashOf(b), hashOf(other)].sort());
  });

  it('ends nothing for an id it does not hold, and the same one twice is no failure', async () => {
    const id = await openSession(cluster, WHO, NOW);

    await endSession(cluster, randomBytes(32).toString('base64url'));
    await endSession(cluster, id);
    await endSession(cluster, id);

    expect(await rows()).toEqual([]);
  });
});

// A password change renews the session: the same sign-in under a new id, so that an id seen before the
// change opens nothing after it. The old row is its caller's to end, once the new one stands.
describe('renewing a session', () => {
  const at = (ms: number) => NOW + ms;
  const ID = /^[A-Za-z0-9_-]{43}$/;

  /** The new id of a renewal that stands, which every test below but the refused ones asks for. */
  const renewed = async (id: string, token = ACCESS_TOKEN) => {
    const next = await renewSession(cluster, id, token);
    expect(next).toMatch(ID);
    return next as string;
  };
  const rowOf = async (id: string) => (await rows()).find((row) => row.id_hash === hashOf(id));

  it('answers a new 32-byte id as 43 base64url characters, a new one every time, and keeps the old row', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const next: string[] = [];
    for (let i = 0; i < 5; i += 1) next.push(await renewed(id));

    for (const each of next) expect(Buffer.from(each, 'base64url')).toHaveLength(32);
    expect(new Set([id, ...next]).size).toBe(6);
    expect(await hashes()).toEqual([id, ...next].map(hashOf).sort());
  });

  it('copies the row under the hash of the new id, every column but the token as it was', async () => {
    const id = await openSession(cluster, { ...WHO, google: true, emailVerified: false }, NOW);
    await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
      new Date(at(HOUR)).toISOString(),
    ]);
    const [before] = await rows();

    const next = await renewed(id);

    expect(await rowOf(next)).toEqual({
      ...before,
      id_hash: hashOf(next),
      access_token: expect.any(String),
    });
  });

  it('seals the token again under a key the new id alone gives', async () => {
    const id = await openSession(cluster, WHO, NOW);

    const next = await renewed(id);
    const stored = (await rowOf(next))?.access_token ?? '';

    expect(unseal(accessKeyOf(next), stored)).toBe(ACCESS_TOKEN);
    expect(unseal(accessKeyOf(id), stored)).toBeUndefined();
  });

  it('seals the token it is given, not another', async () => {
    const id = await openSession(cluster, WHO, NOW);

    const next = await renewed(id, 'another.access.token');

    expect(await readSession(cluster, next, at(1_000))).toMatchObject({
      accessToken: 'another.access.token',
    });
  });

  it('holds neither the new id nor the token, or any part of either, in any column', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const next = await renewed(id);
    const row = (await rowOf(next)) as Row;

    for (const [column, value] of Object.entries(row)) {
      const text = value instanceof Date ? value.toISOString() : String(value);
      const decoded = Buffer.from(text, 'base64url').toString('latin1');
      for (const secret of [next, ACCESS_TOKEN, ...ACCESS_TOKEN.split('.')]) {
        expect([column, text.includes(secret), decoded.includes(secret)]).toEqual([
          column,
          false,
          false,
        ]);
      }
    }
  });

  it('reads as the same account under the new id, and the old one reads as before until it is ended', async () => {
    const id = await openSession(cluster, { ...WHO, google: true }, NOW);
    const same = {
      userId: ALICE,
      email: ALICE_EMAIL,
      username: 'alice-username',
      google: true,
      authenticatedAt: AUTH_TIME,
      accessToken: ACCESS_TOKEN,
    };

    const next = await renewed(id);

    expect(await readSession(cluster, next, at(1_000))).toEqual(same);
    expect(await readSession(cluster, id, at(1_000))).toEqual(same);
    await endSession(cluster, id);
    expect(await readSession(cluster, next, at(1_000))).toEqual(same);
  });

  it('leaves the old row exactly as it was', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const [before] = await rows();

    await renewed(id);

    expect(await rowOf(id)).toEqual(before);
  });

  // ONE CONNECTION CANNOT SHOW THE RACE: on the cluster a plain read conflicts with nothing, so a sign-out
  // that ends the old row while it is copied would leave the copy standing.
  it('locks the row it copies', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const sent: string[] = [];
    const listening: SqlClient = {
      query: (text, values) => {
        sent.push(text);
        return cluster.query(text, values);
      },
    };

    await renewSession(listening, id, ACCESS_TOKEN);

    expect(sent).toEqual([expect.stringMatching(/WHERE id_hash = \$1\s+FOR UPDATE/)]);
  });

  // NO CLOCK IS GIVEN, so no limit can be given a new start: the day ends where it ended, and the last use
  // is the old row's.
  it('moves neither limit: the day ends where it did, and the idle limit counts from the old last use', async () => {
    const id = await openSession(cluster, WHO, NOW);
    await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
      new Date(at(23 * HOUR)).toISOString(),
    ]);

    const next = await renewed(id);

    expect(await readSession(cluster, next, at(24 * HOUR - 1))).toBeDefined();
    expect(await readSession(cluster, next, at(24 * HOUR))).toBeUndefined();
    expect(await readSession(cluster, next, at(25 * HOUR - 1))).toBeUndefined();
  });

  it('writes nothing, and answers nothing, for a row that is gone or an id the table does not hold', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const other = await openSession(cluster, { ...WHO, userId: BOB, email: BOB_EMAIL }, NOW);
    await endSession(cluster, id);
    const before = await rows();

    expect(await renewSession(cluster, id, ACCESS_TOKEN)).toBeUndefined();
    for (const unheld of [randomBytes(32).toString('base64url'), '', 'x']) {
      expect([unheld, await renewSession(cluster, unheld, ACCESS_TOKEN)]).toEqual([
        unheld,
        undefined,
      ]);
    }

    expect(await rows()).toEqual(before);
    expect(await hashes()).toEqual([hashOf(other)]);
  });

  // A TOKEN THE ID'S KEY DID NOT OPEN IS NONE, as `readSession` reads it: the session is renewed all the
  // same, and asks for a new sign-in wherever a token is wanted.
  it('copies the row when the old one’s token could not be opened, and leaves the new one’s unopenable', async () => {
    const id = await openSession(cluster, { ...WHO, google: true }, NOW);

    const next = (await renewSession(cluster, id, undefined)) as string;
    const stored = (await rowOf(next))?.access_token;

    expect(next).toMatch(ID);

    expect(typeof stored).toBe('string');
    expect(unseal(accessKeyOf(next), stored as string)).toBeUndefined();
    expect(await readSession(cluster, next, at(1_000))).toEqual({
      userId: ALICE,
      email: ALICE_EMAIL,
      username: 'alice-username',
      google: true,
      authenticatedAt: AUTH_TIME,
      accessToken: undefined,
    });
  });
});

// ASVS 5.0 7.4.2: every session of an account, which a disable, a decline and a deletion end. A
// pending application's id is a placeholder and an unlinked Google profile has a `sub` of its own, so
// the address finds what the id cannot.
describe('ending every session of an account', () => {
  const seeded = async () => {
    await openSession(cluster, WHO, NOW);
    await openSession(cluster, WHO, NOW);
    const unlinked = await openSession(cluster, { ...WHO, userId: u(3), google: true }, NOW);
    const other = await openSession(cluster, { ...WHO, userId: BOB, email: BOB_EMAIL }, NOW);
    return { unlinked, other };
  };

  it('ends every one of the user’s, and nobody else’s', async () => {
    const { unlinked, other } = await seeded();

    await endSessionsOf(cluster, ALICE);

    expect(await hashes()).toEqual([hashOf(unlinked), hashOf(other)].sort());
  });

  it('ends those under the address too, whichever user they are under', async () => {
    const { other } = await seeded();

    await endSessionsOf(cluster, ALICE, ALICE_EMAIL);

    expect(await hashes()).toEqual([hashOf(other)]);
  });

  it('ends the address’s sessions alone for a user it holds none of', async () => {
    const { other } = await seeded();

    await endSessionsOf(cluster, u(9), ALICE_EMAIL);

    expect(await hashes()).toEqual([hashOf(other)]);
  });

  it('ends live and expired sessions alike', async () => {
    await insertSessions(db, ALICE, 2);
    await insertSessions(db, ALICE, 2, { expired: true });
    const [kept] = await insertSessions(db, BOB, 1);

    await endSessionsOf(cluster, ALICE);

    expect(await hashes()).toEqual([kept]);
  });

  it('ends more than a batch in the one call, a batch at a time', async () => {
    await insertSessions(db, ALICE, BATCH_ROWS * 2 + 100);
    await insertSessions(db, ALICE, BATCH_ROWS + 1, { expired: true });
    await insertSessions(db, u(3), BATCH_ROWS + 1, { email: ALICE_EMAIL });
    const kept = await insertSessions(db, BOB, 3, { email: BOB_EMAIL });
    // A statement over the batch is refused, as DSQL refuses a transaction over its row ceiling.
    const { client, seen } = ceilingClient(db, BATCH_ROWS);

    await endSessionsOf(client, ALICE, ALICE_EMAIL);

    expect(await hashes()).toEqual(kept.sort());
    expect(seen.peak).toBe(BATCH_ROWS);
  });

  // A RESET KNOWS THE ADDRESS AND NOT THE USER: the account may be one the pool names by `sub`, and a
  // profile left unlinked is under a `sub` of its own.
  it('ends every session under the address with no user, whichever user each is under', async () => {
    const { other } = await seeded();

    await endSessionsOf(cluster, undefined, ALICE_EMAIL);

    expect(await hashes()).toEqual([hashOf(other)]);
  });

  it('ends nothing for an address no session carries', async () => {
    await seeded();
    const before = await hashes();

    await endSessionsOf(cluster, undefined, 'nobody@quirenote.com');

    expect(await hashes()).toEqual(before);
    expect(before).toHaveLength(4);
  });

  it('ends none when it is given neither a user nor an address', async () => {
    await seeded();
    const before = await hashes();

    await endSessionsOf(cluster, undefined);
    await endSessionsOf(cluster, undefined, undefined);
    await endSessionsOf(cluster, undefined, undefined, 'an-id-no-row-holds');

    expect(await hashes()).toEqual(before);
    expect(before).toHaveLength(4);
  });

  it('keeps the session it is told to keep, with no user as with one', async () => {
    const { other } = await seeded();
    const kept = await openSession(cluster, { ...WHO, userId: u(4) }, NOW);

    await endSessionsOf(cluster, undefined, ALICE_EMAIL, kept);

    expect(await hashes()).toEqual([hashOf(kept), hashOf(other)].sort());
  });

  it('ends more than a batch under the address alone, a batch at a time', async () => {
    await insertSessions(db, u(3), BATCH_ROWS * 2 + 100, { email: ALICE_EMAIL });
    await insertSessions(db, u(4), BATCH_ROWS + 1, { expired: true, email: ALICE_EMAIL });
    const kept = await insertSessions(db, BOB, 3, { email: BOB_EMAIL });
    const { client, seen } = ceilingClient(db, BATCH_ROWS);

    await endSessionsOf(client, undefined, ALICE_EMAIL);

    expect(await hashes()).toEqual(kept.sort());
    expect(seen.peak).toBe(BATCH_ROWS);
  });
});

// DSQL REFUSES A CONFLICTING WRITE WITH `40001` OR `XX000`, and may have committed it all the same.
// The retry lands exactly one new row either way: the same id again, over a row that stays.
describe('a write the cluster refuses', () => {
  /** The cluster, refusing the first `times` statements that match with `code`, landed first when
   *  `lands`. */
  const conflicting = (code: string, { times = 1, lands = false, match = /\bINSERT\b/i } = {}) => {
    let writes = 0;
    const client: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        const refused = match.test(text) && ++writes <= times;
        const answered =
          refused && !lands ? undefined : ((await db.query<R>(text, values)) as { rows: R[] });
        if (answered === undefined || refused) {
          throw Object.assign(new Error('change conflicts with another transaction'), { code });
        }
        return answered;
      },
    };
    return { client, writes: () => writes };
  };

  for (const code of ['40001', 'XX000']) {
    for (const lands of [false, true]) {
      it(`is retried after ${code}, ${lands ? 'which had landed' : 'which had not'}, and lands one row`, async () => {
        const sibling = await openSession(cluster, WHO, NOW);
        const { client, writes } = conflicting(code, { lands });

        const id = await openSession(client, WHO, NOW + 1_000);

        expect(await hashes()).toEqual([hashOf(id), hashOf(sibling)].sort());
        expect(await readSession(cluster, id, NOW + 1_000)).toBeDefined();
        expect(writes()).toBe(2);
      });

      // A data call in another tab moves the same row's last use, which is what it conflicts with.
      it(`ends a session all the same after ${code}, ${lands ? 'which had landed' : 'which had not'}`, async () => {
        const [id, sibling] = [
          await openSession(cluster, WHO, NOW),
          await openSession(cluster, WHO, NOW),
        ];
        const { client, writes } = conflicting(code, { lands, match: /\bDELETE\b/i });

        await endSession(client, id);

        expect(await hashes()).toEqual([hashOf(sibling)]);
        expect(writes()).toBe(2);
      });

      it(`renews a session once after ${code}, ${lands ? 'which had landed' : 'which had not'}, and lands one row`, async () => {
        const id = await openSession(cluster, WHO, NOW);
        const { client, writes } = conflicting(code, { lands });

        const next = await renewSession(client, id, ACCESS_TOKEN);

        expect(next).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(await hashes()).toEqual([hashOf(id), hashOf(next as string)].sort());
        expect(await readSession(cluster, next as string, NOW + 1_000)).toMatchObject({
          accessToken: ACCESS_TOKEN,
        });
        expect(writes()).toBe(2);
      });
    }
  }

  it('gives up after the delays the other writes take, with nothing written', async () => {
    const { client, writes } = conflicting('40001', { times: Infinity });

    await expect(openSession(client, WHO, NOW)).rejects.toMatchObject({ code: '40001' });

    expect(writes()).toBe(RETRY_DELAYS_MS.length + 1);
    expect(await hashes()).toEqual([]);
  });

  it('gives up renewing after the delays the other writes take, with nothing written', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const { client, writes } = conflicting('40001', { times: Infinity });

    await expect(renewSession(client, id, ACCESS_TOKEN)).rejects.toMatchObject({ code: '40001' });

    expect(writes()).toBe(RETRY_DELAYS_MS.length + 1);
    expect(await hashes()).toEqual([hashOf(id)]);
  });

  it('does not retry a renewal for any other code', async () => {
    const id = await openSession(cluster, WHO, NOW);
    const { client, writes } = conflicting('08006', { times: Infinity });

    await expect(renewSession(client, id, ACCESS_TOKEN)).rejects.toMatchObject({ code: '08006' });

    expect(writes()).toBe(1);
    expect(await hashes()).toEqual([hashOf(id)]);
  });

  it('is not retried for any other code', async () => {
    const { client, writes } = conflicting('08006', { times: Infinity });

    await expect(openSession(client, WHO, NOW)).rejects.toMatchObject({ code: '08006' });

    expect(writes()).toBe(1);
    expect(await hashes()).toEqual([]);
  });
});

// AES-256-GCM under a key the caller gives, a session's drawn from its id (NIST SP 800-38D §8.2.2: a
// fresh random 96-bit nonce for every seal).
describe('sealing a value under a key', () => {
  const KEY = randomBytes(32);
  const TEXT = 'a.token.that-cognito-takes';

  it('opens what it sealed, as base64url that holds none of the text', () => {
    const value = seal(KEY, TEXT);

    expect(value).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(value, 'base64url').toString('latin1')).not.toContain(TEXT);
    expect(unseal(KEY, value)).toBe(TEXT);
  });

  it('seals the same text differently every time', () => {
    const [a, b] = [seal(KEY, TEXT), seal(KEY, TEXT)];

    expect(a).not.toBe(b);
    expect([unseal(KEY, a), unseal(KEY, b)]).toEqual([TEXT, TEXT]);
  });

  it('opens nothing sealed under another key', () => {
    expect(unseal(randomBytes(32), seal(KEY, TEXT))).toBeUndefined();
  });

  // IN THE MIDDLE, where every bit of a base64url character is data; the last may be padding.
  it('opens nothing that was altered, cut short or is no sealed value', () => {
    const value = seal(KEY, TEXT);
    const altered = value.slice(0, 20) + (value[20] === 'A' ? 'B' : 'A') + value.slice(21);

    for (const bad of [altered, value.slice(0, 20), TEXT, '', 'A']) {
      expect([bad, unseal(KEY, bad)]).toEqual([bad, undefined]);
    }
  });
});
