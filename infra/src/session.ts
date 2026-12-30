// The sessions a sign-in opens, one row each: the browser holds the id, the table its hash and an
// access token sealed under a key drawn from the id, so a copy of the table signs nobody in
// (*Auth model*).
import { createHash, hkdfSync, randomBytes } from 'node:crypto';

import { BATCH_ROWS } from './collect';
import { codeOf } from './dsql';
import { loggable } from './log';
import type { SqlClient } from './migrate';
import { RETRY_DELAYS_MS, retryable, sleep } from './provision';
import { seal, unseal } from './sealed';

/** A session's two limits (ASVS 5.0.0 7.3.1 and 7.3.2): since its last use, and since it opened. */
export const SESSION_IDLE_SECONDS = 7200;
export const SESSION_SECONDS = 86400;
/** How stale the last use may be before a call writes it, so a page load's calls write once. */
export const EXTEND_AFTER_SECONDS = 300;

/** THE SESSION'S ID, which the table holds only the hash of. `__Host-` makes the browser refuse it
 *  without Secure, with a Domain or off `Path=/`; `Http-` refuses it to `document.cookie`. */
export const SESSION_COOKIE = '__Host-Http-session';

/** ASVS 5.0.0 7.2.3 asks for 128 bits of entropy from a CSPRNG; this is twice that. */
const ID_BYTES = 32;
/** An id as `openSession` makes one: anything else is refused before the table is asked. */
export const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;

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
// `FOR UPDATE`, or a sign-out that ends the old row while it is copied would leave the copy standing: a
// plain read conflicts with nothing. ON A CONFLICT THE ROW IS THIS RENEWAL'S OWN, landed by a try that
// was refused, and is answered as it stands.
const RENEW = `INSERT INTO session (id_hash, user_id, email, username, email_verified, google,
                                    authenticated_at, access_token, created_at, last_used_at,
                                    expires_at)
               SELECT $2, user_id, email, username, email_verified, google, authenticated_at,
                      COALESCE($3, access_token), created_at, last_used_at, expires_at
                 FROM session
                WHERE id_hash = $1
                  FOR UPDATE
               ON CONFLICT (id_hash) DO UPDATE SET email = EXCLUDED.email
               RETURNING id_hash`;
const END = `DELETE FROM session WHERE id_hash = $1`;
// THE CONDITION AGAIN: of the calls a page load makes together, the first moves it and the rest
// match nothing.
const EXTEND = `UPDATE session SET last_used_at = $2::timestamptz
                 WHERE id_hash = $1 AND last_used_at <= $3::timestamptz`;
const LIVE = `SELECT user_id, email, username, google, authenticated_at, access_token
                FROM session
               WHERE id_hash = $1 AND expires_at > $2::timestamptz AND last_used_at > $3::timestamptz`;
// BY THE ADDRESS TOO, as the gate finds a row: a pending application's id is a placeholder, and a
// Google profile left unlinked has a `sub` of its own.
const END_ALL = `DELETE FROM session WHERE id_hash IN (
                   SELECT s.id_hash FROM session s
                    WHERE (s.user_id = $1 OR s.email = $2) AND s.id_hash IS DISTINCT FROM $4
                    LIMIT $3)
                 RETURNING id_hash`;

export const hashOf = (id: string): string => createHash('sha256').update(id).digest('hex');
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

/** A NEW ID AT EVERY SIGN-IN (ASVS 5.0.0 7.2.4). The session the browser presented is its caller's to
 *  end, once the sign-in stands. */
export async function openSession(client: SqlClient, who: SignIn, now: number): Promise<string> {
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
  await retrying(() => client.query(INSERT, row));
  return id;
}

/** The same sign-in under a new id, both limits where they were, or nothing when the session is over. The
 *  old row is its caller's to end. A token that could not be opened is copied as it is, and the new id
 *  does not open it either. */
export async function renewSession(
  client: SqlClient,
  id: string,
  accessToken: string | undefined,
): Promise<string | undefined> {
  const renewed = randomBytes(ID_BYTES).toString('base64url');
  const sealed = accessToken === undefined ? null : seal(accessKeyOf(renewed), accessToken);
  const { rows } = await retrying(() => client.query(RENEW, [hashOf(id), hashOf(renewed), sealed]));
  return rows.length > 0 ? renewed : undefined;
}

/** The account of a live session and the token it holds, or nothing. It moves neither limit. A token
 *  the id's key does not open is none, and costs the session nothing else. */
export async function readSession(
  client: SqlClient,
  id: string,
  now: number,
): Promise<
  | (Pick<SignIn, 'userId' | 'email' | 'username' | 'google' | 'authenticatedAt'> & {
      accessToken: string | undefined;
    })
  | undefined
> {
  const { rows } = await client.query<{
    user_id: string;
    email: string;
    username: string;
    google: boolean;
    authenticated_at: Date;
    access_token: string;
  }>(LIVE, [hashOf(id), iso(now), iso(now - SESSION_IDLE_SECONDS * 1000)]);
  const [row] = rows;
  if (row === undefined) return undefined;
  return {
    userId: row.user_id,
    email: row.email,
    username: row.username,
    google: row.google,
    authenticatedAt: row.authenticated_at.getTime() / 1000,
    accessToken: unseal(accessKeyOf(id), row.access_token),
  };
}

export const endSession = (client: SqlClient, id: string): Promise<void> =>
  retrying(async () => {
    await client.query(END, [hashOf(id)]);
  });

/** `write` and the session's end in one transaction, so neither lands without the other. */
export async function endSessionWith<T>(
  client: SqlClient,
  id: string,
  write: () => Promise<T>,
): Promise<T> {
  try {
    await client.query('BEGIN');
    const written = await write();
    await client.query(END, [hashOf(id)]);
    await client.query('COMMIT');
    return written;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

/** Moves the idle limit, never the day's. It fails no call: a conflict is another call's having moved
 *  it, and a limit left where it was is asked about again by the next. */
export async function extendSession(client: SqlClient, id: string, now: number): Promise<void> {
  try {
    await client.query(EXTEND, [hashOf(id), iso(now), iso(now - EXTEND_AFTER_SECONDS * 1000)]);
  } catch (err) {
    if (codeOf(err) !== '40001') console.error('session: extending it failed', loggable(err));
  }
}

/** Every session of the user, and every one under `address` when it is given, a batch at a time. A
 *  password reset has the address alone. `keep` is the id of the one a caller still needs to ask again with. */
export async function endSessionsOf(
  client: SqlClient,
  userId: string | undefined,
  address?: string,
  keep?: string,
): Promise<void> {
  const kept = keep === undefined ? null : hashOf(keep);
  const batch = () => client.query(END_ALL, [userId ?? null, address ?? null, BATCH_ROWS, kept]);
  while ((await retrying(batch)).rows.length > 0);
}
