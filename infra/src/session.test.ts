// The session the auth relay keeps for each signed-in browser, on PGlite with every migration: what a
// sign-in writes, what a request may read of it, and every way it ends. The id is the browser's alone
// and the table holds its hash, so a copy of the table signs nobody in (*Auth model*).
import { createHash, randomBytes } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';

import { insertSessions, u } from './__fixtures__/account-rows';
import { ceilingClient, refusingCommit, userDb } from './__fixtures__/pglite';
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

/** The cluster, and every statement it was sent, in order. */
const recording = () => {
  const sent: string[] = [];
  const client: SqlClient = {
    query: (text, values) => {
      sent.push(text);
      return db.query(text, values);
    },
  };
  return { client, sent };
};
const verb = (text: string) => text.trimStart().split(/\s/, 1)[0].toUpperCase();

/** The cluster, except that each statement matching `match` fails, with `code` when it is given. */
const refusing = (match: RegExp, code?: string) => {
  const sent: string[] = [];
  const client: SqlClient = {
    query: async <R>(text: string, values?: unknown[]) => {
      sent.push(text);
      if (match.test(text)) {
        throw Object.assign(new Error('the cluster said no'), code === undefined ? {} : { code });
      }
      return db.query<R>(text, values) as Promise<{ rows: R[] }>;
    },
  };
  return { client, sent };
};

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

  it('answers the account of a live session', async () => {
    const id = await openSession(cluster, { ...WHO, google: true }, NOW);

    expect(await readSession(cluster, id, at(1_000))).toEqual({
      userId: ALICE,
      email: ALICE_EMAIL,
      google: true,
      authenticatedAt: AUTH_TIME,
    });
  });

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
});

// THE ROW IS INSERTED AND THE PRESENTED SESSION DELETED IN ONE TRANSACTION (ASVS 5.0 7.2.4: a new
// token at re-authentication, "the current session token is terminated"): a browser holds one
// session, and one that fails to open leaves the one it had.
describe('opening a session over the one the browser presented', () => {
  it('ends the presented session as it opens the new one, and no other', async () => {
    const presented = await openSession(cluster, WHO, NOW);
    const sibling = await openSession(cluster, WHO, NOW);
    const other = await openSession(cluster, { ...WHO, userId: BOB, email: BOB_EMAIL }, NOW);

    const id = await openSession(cluster, WHO, NOW + 1_000, presented);

    expect(id).not.toBe(presented);
    expect(await hashes()).toEqual([hashOf(id), hashOf(sibling), hashOf(other)].sort());
  });

  it('does the insert and the delete between one BEGIN and one COMMIT', async () => {
    const presented = await openSession(cluster, WHO, NOW);
    const { client, sent } = recording();

    await openSession(client, WHO, NOW + 1_000, presented);

    const verbs = sent.map(verb);
    const [begin, commit] = [verbs.indexOf('BEGIN'), verbs.indexOf('COMMIT')];
    expect(verbs.filter((v) => v === 'BEGIN')).toHaveLength(1);
    expect(verbs.filter((v) => v === 'COMMIT')).toHaveLength(1);
    for (const statement of [/\bINSERT\b/i, /\bDELETE\b/i]) {
      const at = sent.findIndex((text) => statement.test(text));
      expect([statement.source, at > begin && at < commit]).toEqual([statement.source, true]);
    }
  });

  it('opens a session over an id that holds none, or that is no id', async () => {
    for (const earlier of [randomBytes(32).toString('base64url'), '', 'x']) {
      const id = await openSession(cluster, WHO, NOW, earlier);
      expect(await readSession(cluster, id, NOW)).toBeDefined();
    }
    expect(await rows()).toHaveLength(3);
  });

  // ALL OR NOTHING: a delete that fails takes the insert with it, an insert that fails leaves the delete.
  for (const [what, match] of [
    ['the delete', /\bDELETE\b/i],
    ['the insert', /\bINSERT\b/i],
  ] as const) {
    it(`keeps the presented session and adds none when ${what} fails`, async () => {
      const presented = await openSession(cluster, WHO, NOW);
      const { client, sent } = refusing(match);

      await expect(openSession(client, WHO, NOW + 1_000, presented)).rejects.toThrow(
        'the cluster said no',
      );

      expect(await hashes()).toEqual([hashOf(presented)]);
      expect(sent.map(verb)).toContain('ROLLBACK');
      expect(sent.map(verb)).not.toContain('COMMIT');
    });
  }
});

// DSQL REFUSES A CONFLICTING COMMIT WITH `40001` OR `XX000`, and may have committed it all the same.
// The retry lands exactly one new row either way: the same id again, over a row that stays.
describe('a commit the cluster refuses', () => {
  for (const code of ['40001', 'XX000']) {
    for (const lands of [false, true]) {
      it(`is retried after ${code}, ${lands ? 'which had landed' : 'which had not'}, and lands one row`, async () => {
        const presented = await openSession(cluster, WHO, NOW);
        const sibling = await openSession(cluster, WHO, NOW);
        const { client, sent } = refusingCommit(db, code, { lands });

        const id = await openSession(client, WHO, NOW + 1_000, presented);

        expect(await hashes()).toEqual([hashOf(id), hashOf(sibling)].sort());
        expect(await readSession(cluster, id, NOW + 1_000)).toBeDefined();
        const verbs = sent.map(verb);
        expect(verbs.filter((v) => v === 'BEGIN')).toHaveLength(2);
        expect(verbs).toContain('ROLLBACK');
      });
    }
  }

  it('is retried when a statement, not the commit, is the one refused', async () => {
    let refused = false;
    const client: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        if (/\bINSERT\b/i.test(text) && !refused) {
          refused = true;
          throw Object.assign(new Error('change conflicts with another transaction'), {
            code: '40001',
          });
        }
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };

    const id = await openSession(client, WHO, NOW);

    expect(await hashes()).toEqual([hashOf(id)]);
  });

  it('gives up after the delays the other writes take, with nothing written', async () => {
    const presented = await openSession(cluster, WHO, NOW);
    const sent: string[] = [];
    const client: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        sent.push(text);
        if (text === 'COMMIT') {
          throw Object.assign(new Error('change conflicts with another transaction (OC000)'), {
            code: '40001',
          });
        }
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };

    await expect(openSession(client, WHO, NOW + 1_000, presented)).rejects.toMatchObject({
      code: '40001',
    });

    expect(sent.filter((text) => verb(text) === 'BEGIN')).toHaveLength(RETRY_DELAYS_MS.length + 1);
    expect(await hashes()).toEqual([hashOf(presented)]);
  });

  it('is not retried for any other code', async () => {
    const presented = await openSession(cluster, WHO, NOW);
    const { client, sent } = refusingCommit(db, '08006');

    await expect(openSession(client, WHO, NOW + 1_000, presented)).rejects.toMatchObject({
      code: '08006',
    });

    expect(sent.filter((text) => verb(text) === 'BEGIN')).toHaveLength(1);
    expect(sent.map(verb)).toContain('ROLLBACK');
    expect(await hashes()).toEqual([hashOf(presented)]);
  });
});

// AES-256-GCM under a key the caller gives: the relay seals the access token cookie under one drawn
// from its client secret, and a session its own under one drawn from its id (NIST SP 800-38D §8.2.2:
// a fresh random 96-bit nonce for every seal).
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
