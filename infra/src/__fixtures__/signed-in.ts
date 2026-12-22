// A caller the gate admits: a live row in `session`, and what the app sends to name it.
import { createHash } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';

/** The app's two headers and the cookie, as API Gateway delivers them. */
export type Presented = { cookies: string[]; headers: Record<string, string> };

/** The id a user's session has unless a test gives its own: 43 base64url characters, as the relay
 *  makes them, and the same for the same user, so a request can be built before its row is. */
export const sessionIdOf = (userId: string): string =>
  createHash('sha256').update(`the session of ${userId.toLowerCase()}`).digest('base64url');

export const idHashOf = (id: string): string => createHash('sha256').update(id).digest('hex');

/** The request a tab showing `userId` sends, with `headers` beside its own. */
export const signedIn = (
  userId: string,
  headers: Record<string, string> = {},
  id = sessionIdOf(userId),
): Presented => ({
  cookies: [`__Host-Http-session=${id}`],
  headers: { 'x-csrf': '1', 'sec-fetch-site': 'same-site', 'account-id': userId, ...headers },
});

/** The same request with no session's cookie, and as another site's page would send it: the gate's two
 *  refusals before it asks for anything. */
type Request = { cookies?: string[]; headers?: Record<string, string | undefined> };
export const signedOut = <T extends Request>(request: T): T => ({
  ...request,
  cookies: [],
});
export const crossSite = <T extends Request>(request: T): T => ({
  ...request,
  headers: { ...request.headers, 'sec-fetch-site': 'cross-site' },
});

export type SessionRow = {
  userId: string;
  email: string;
  id?: string;
  username?: string;
  emailVerified?: boolean;
  google?: boolean;
  /** Seconds, as a token's `auth_time` is. */
  authenticatedAt?: number;
  lastUsedAt?: Date;
  expiresAt?: Date;
};

/** LIVE AT ANY CLOCK A TEST SETS, and never due an extension, unless its times are given: a test
 *  about something else neither ages it nor writes to it. Written again, it replaces itself. */
export async function insertSession(db: PGlite, row: SessionRow): Promise<string> {
  const id = row.id ?? sessionIdOf(row.userId);
  await db.query(
    `INSERT INTO "session" (id_hash, user_id, email, username, email_verified, google,
                            authenticated_at, access_token, created_at, last_used_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'sealed', '2020-01-01T00:00:00Z', $8, $9)
     ON CONFLICT (id_hash) DO UPDATE
        SET user_id = excluded.user_id, email = excluded.email, username = excluded.username,
            email_verified = excluded.email_verified, google = excluded.google,
            authenticated_at = excluded.authenticated_at, last_used_at = excluded.last_used_at,
            expires_at = excluded.expires_at`,
    [
      idHashOf(id),
      row.userId,
      row.email,
      row.username ?? row.userId,
      row.emailVerified ?? true,
      row.google ?? false,
      new Date((row.authenticatedAt ?? 1_577_836_800) * 1000).toISOString(),
      (row.lastUsedAt ?? new Date('2999-01-01T00:00:00Z')).toISOString(),
      (row.expiresAt ?? new Date('2999-01-02T00:00:00Z')).toISOString(),
    ],
  );
  return id;
}
