// The sessions a sign-in opens, one row each: the browser holds the id, the table its hash and an
// access token sealed under a key drawn from the id, so a copy of the table signs nobody in
// (*Auth model*).
import { createHash, hkdfSync, randomBytes } from 'node:crypto';

import { BATCH_ROWS } from './collect';
import type { SqlClient } from './migrate';
import { RETRY_DELAYS_MS, retryable, sleep } from './provision';
import { seal } from './sealed';

/** A session's two limits (ASVS 5.0.0 7.3.1 and 7.3.2): since its last use, and since it opened. */
export const SESSION_IDLE_SECONDS = 7200;
export const SESSION_SECONDS = 86400;

/** ASVS 5.0.0 7.2.3 asks for 128 bits of entropy from a CSPRNG; this is twice that. */
const ID_BYTES = 32;

export type SignIn = {
  userId: string;
  email: string;
  username: string;
  emailVerified: boolean;
  /** Whether it came through Google. */
  google: boolean;
  /** Seconds, as the ID token's `auth_time` spells it. */
  authenticatedAt: number;
  accessToken: string;
};

const INSERT = `INSERT INTO session (id_hash, user_id, email, username, email_verified, google,
                                     authenticated_at, access_token, created_at, last_used_at,
                                     expires_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9::timestamptz,
                        $9::timestamptz, $10::timestamptz)
                ON CONFLICT (id_hash) DO NOTHING`;
const END = `DELETE FROM session WHERE id_hash = $1`;
const LIVE = `SELECT user_id, email, google, authenticated_at
                FROM session
               WHERE id_hash = $1 AND expires_at > $2::timestamptz AND last_used_at > $3::timestamptz`;
// BY THE ADDRESS TOO, as the gate finds a row: a pending application's id is a placeholder, and a
// Google profile left unlinked has a `sub` of its own.
const END_ALL = `DELETE FROM session WHERE id_hash IN (
                   SELECT s.id_hash FROM session s
                    WHERE s.user_id = $1 OR s.email = $2 LIMIT $3)
                 RETURNING id_hash`;

const hashOf = (id: string) => createHash('sha256').update(id).digest('hex');
const iso = (ms: number) => new Date(ms).toISOString();

/** What the access token is sealed under: drawn from the id, which the table does not hold. */
export const accessKeyOf = (id: string): Buffer =>
  Buffer.from(hkdfSync('sha256', id, 'session', 'quirenote session: the access token', 32));

/** A serialization failure may have committed even so, so `write` must be safe to run again. */
async function retrying<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await write();
    } catch (err) {
      if (!retryable(err) || attempt === RETRY_DELAYS_MS.length) throw err;
    }
    await sleep(RETRY_DELAYS_MS[attempt]);
  }
}

/** A NEW ID AT EVERY SIGN-IN, the session the browser presented ending in the same transaction
 *  (ASVS 5.0.0 7.2.4): one that cannot be stored leaves the browser the session it had. */
export async function openSession(
  client: SqlClient,
  who: SignIn,
  now: number,
  earlier?: string,
): Promise<string> {
  const id = randomBytes(ID_BYTES).toString('base64url');
  const row = [
    hashOf(id),
    who.userId,
    who.email,
    who.username,
    who.emailVerified,
    who.google,
    iso(who.authenticatedAt * 1000),
    seal(accessKeyOf(id), who.accessToken),
    iso(now),
    iso(now + SESSION_SECONDS * 1000),
  ];
  await retrying(async () => {
    try {
      await client.query('BEGIN');
      await client.query(INSERT, row);
      if (earlier !== undefined) await client.query(END, [hashOf(earlier)]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  });
  return id;
}

/** The account of a live session, or nothing. It moves neither limit. */
export async function readSession(
  client: SqlClient,
  id: string,
  now: number,
): Promise<Pick<SignIn, 'userId' | 'email' | 'google' | 'authenticatedAt'> | undefined> {
  const { rows } = await client.query<{
    user_id: string;
    email: string;
    google: boolean;
    authenticated_at: Date;
  }>(LIVE, [hashOf(id), iso(now), iso(now - SESSION_IDLE_SECONDS * 1000)]);
  const [row] = rows;
  if (row === undefined) return undefined;
  return {
    userId: row.user_id,
    email: row.email,
    google: row.google,
    authenticatedAt: row.authenticated_at.getTime() / 1000,
  };
}

export const endSession = (client: SqlClient, id: string): Promise<void> =>
  retrying(async () => {
    await client.query(END, [hashOf(id)]);
  });

/** Every session of the user, and every one under `address` when it is given, a batch at a time. */
export async function endSessionsOf(
  client: SqlClient,
  userId: string,
  address?: string,
): Promise<void> {
  const batch = () => client.query(END_ALL, [userId, address ?? null, BATCH_ROWS]);
  while ((await retrying(batch)).rows.length > 0);
}
