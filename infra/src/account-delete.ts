// Deleting an account — its sessions, its rows, its `app_user` row, then its identity — so that
// asking again goes on from where one stopped (*User schema and deletes*, *Auth model*).
import { BATCH_ROWS } from './collect';
import type { SqlClient } from './migrate';
import { endSession, endSessionsOf } from './session';

/** The pool's three calls a deletion makes, each of which takes the address as an alias. */
export type AccountIdentity = {
  adminUserGlobalSignOut(input: { UserPoolId: string; Username: string }): Promise<unknown>;
  adminDeleteUser(input: { UserPoolId: string; Username: string }): Promise<unknown>;
  listUsers(input: {
    UserPoolId: string;
    Filter: string;
    Limit: number;
    PaginationToken?: string;
  }): Promise<{ Users?: { Username?: string; UserStatus?: string }[]; PaginationToken?: string }>;
};

const ROLE = `SELECT role FROM app_user WHERE user_id = $1`;

/** An active super-admin with no other free one, a held one reaching no route: deleting them
 *  leaves no way back in, the bootstrap refusing a row with no pool user (`migrate.ts`). */
const SOLE = `SELECT EXISTS (SELECT 1 FROM app_user
                              WHERE user_id = $1 AND role = 'super_admin' AND status = 'active')
                 AND NOT EXISTS (SELECT 1 FROM app_user
                                  WHERE role = 'super_admin' AND status = 'active'
                                    AND deletion_due IS NULL AND user_id <> $1) AS sole`;

// Children first, over EVERY dataset the user owns, which `dataset-scope.test.ts` lets this module
// alone reach; each its own transaction under DSQL's row ceiling, a key-set taking the `LIMIT`.
const BATCHES = [
  `DELETE FROM user_price WHERE (dataset_id, asset_id, as_of) IN (
     SELECT p.dataset_id, p.asset_id, p.as_of FROM user_price p
       JOIN dataset g ON g.id = p.dataset_id JOIN app_user u ON u.user_id = g.user_id
      WHERE u.user_id = $1 LIMIT $2)
   RETURNING asset_id`,
  `DELETE FROM "transaction" WHERE (dataset_id, id) IN (
     SELECT t.dataset_id, t.id FROM "transaction" t
       JOIN dataset g ON g.id = t.dataset_id JOIN app_user u ON u.user_id = g.user_id
      WHERE u.user_id = $1 LIMIT $2)
   RETURNING id`,
  `DELETE FROM asset WHERE (dataset_id, id) IN (
     SELECT a.dataset_id, a.id FROM asset a
       JOIN dataset g ON g.id = a.dataset_id JOIN app_user u ON u.user_id = g.user_id
      WHERE u.user_id = $1 LIMIT $2)
   RETURNING id`,
  `DELETE FROM import_part WHERE (dataset_id, part) IN (
     SELECT x.dataset_id, x.part FROM import_part x
       JOIN dataset g ON g.id = x.dataset_id JOIN app_user u ON u.user_id = g.user_id
      WHERE u.user_id = $1 LIMIT $2)
   RETURNING part`,
  `DELETE FROM import_manifest WHERE dataset_id IN (
     SELECT m.dataset_id FROM import_manifest m
       JOIN dataset g ON g.id = m.dataset_id JOIN app_user u ON u.user_id = g.user_id
      WHERE u.user_id = $1 LIMIT $2)
   RETURNING dataset_id`,
  `DELETE FROM mutation_key WHERE (user_id, key) IN (
     SELECT k.user_id, k.key FROM mutation_key k WHERE k.user_id = $1 LIMIT $2)
   RETURNING key`,
];

// THE ROW GOES IN ONE TRANSACTION WITH WHAT IT POINTS AT; a write that raced in from another tab
// makes a key refuse it, and asking again empties that too.
const LAST = [
  `UPDATE app_user SET dataset_id = NULL, import_dataset_id = NULL WHERE user_id = $1`,
  `DELETE FROM dataset WHERE user_id = $1`,
  `DELETE FROM account WHERE user_id = $1`,
  `DELETE FROM app_user WHERE user_id = $1`,
];

/** Every row the user owns, then its `app_user` row: what a deletion takes, and what an open
 *  window's gate takes back when the identity it provisioned for is gone (`authorize.ts`). With
 *  `email`, the address's sessions too, for a sign-in that stored one while the deletion ran; all
 *  but `keep`, the session its caller asks again with. */
export async function deleteRows(
  client: SqlClient,
  userId: string,
  email?: string,
  keep?: string,
): Promise<void> {
  // SESSIONS FIRST: until a deploy's migration has made their table, a deletion stops here with no
  // row gone.
  await endSessionsOf(client, userId, email, keep);
  for (const sql of BATCHES) {
    while ((await client.query(sql, [userId, BATCH_ROWS])).rows.length > 0);
  }

  try {
    await client.query('BEGIN');
    for (const sql of LAST) await client.query(sql, [userId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

/** Whether `userId` is the only active super-admin. */
export async function soleSuperAdmin(client: SqlClient, userId: string): Promise<boolean> {
  return (await client.query<{ sole: boolean }>(SOLE, [userId])).rows[0].sole;
}

/** One already gone counts as done. */
const ignoringGone = (err: unknown) => {
  if ((err as { name?: string })?.name !== 'UserNotFoundException') throw err;
};

/** Each Google profile under the address, which the alias misses and only the filter finds, read
 *  to the last page: a page may come back short before the end (`pre-signup.ts`). */
async function federated(
  idp: Pick<AccountIdentity, 'listUsers'>,
  UserPoolId: string,
  email: string,
): Promise<string[]> {
  const found: string[] = [];
  let PaginationToken: string | undefined;
  do {
    const page = await idp.listUsers({
      UserPoolId,
      Filter: `email = "${email}"`,
      Limit: 60,
      ...(PaginationToken === undefined ? {} : { PaginationToken }),
    });
    for (const { Username, UserStatus } of page.Users ?? []) {
      if (UserStatus === 'EXTERNAL_PROVIDER' && Username) found.push(Username);
    }
    PaginationToken = page.PaginationToken;
  } while (PaginationToken);
  return found;
}

/** Deletes every identity under the address and each of `also`, those named FIRST, so a
 *  `ListUsers` that fails after them leaves only the Google profiles behind. */
export async function deleteIdentities(
  idp: Pick<AccountIdentity, 'adminDeleteUser' | 'listUsers'>,
  UserPoolId: string,
  email: string,
  also: string[] = [],
): Promise<void> {
  const named = new Set([email, ...also]);
  for (const Username of named) {
    await idp.adminDeleteUser({ UserPoolId, Username }).catch(ignoringGone);
  }
  for (const Username of await federated(idp, UserPoolId, email)) {
    if (!named.has(Username))
      await idp.adminDeleteUser({ UserPoolId, Username }).catch(ignoringGone);
  }
}

/** Every username keyed by `sub`, which a profile whose address moved answers alone: Cognito maps a
 *  federated address again at each sign-in. Read to the last page, as `federated` reads. */
export async function keyedBySub(
  idp: Pick<AccountIdentity, 'listUsers'>,
  UserPoolId: string,
  sub: string,
): Promise<string[]> {
  const found: string[] = [];
  let PaginationToken: string | undefined;
  do {
    const page = await idp.listUsers({
      UserPoolId,
      Filter: `sub = "${sub}"`,
      Limit: 60,
      ...(PaginationToken === undefined ? {} : { PaginationToken }),
    });
    for (const { Username } of page.Users ?? []) if (Username) found.push(Username);
    PaginationToken = page.PaginationToken;
  } while (PaginationToken);
  return found;
}

/** Ends every session of the user and under the address but `keep`, then Cognito's for the address,
 *  each Google profile it finds and each of `also` (ASVS 5.0.0 7.4.2); one already gone counts as
 *  ended. */
export async function signOutEverywhere(
  client: SqlClient,
  idp: Pick<AccountIdentity, 'adminUserGlobalSignOut' | 'listUsers'>,
  UserPoolId: string,
  { userId, email }: { userId: string; email: string },
  also: string[] = [],
  keep?: string,
): Promise<void> {
  await endSessionsOf(client, userId, email, keep);
  for (const Username of new Set([email, ...(await federated(idp, UserPoolId, email)), ...also])) {
    await idp.adminUserGlobalSignOut({ UserPoolId, Username }).catch(ignoringGone);
  }
  // AND ONCE MORE, for a sign-in Cognito had answered before that and stored after the first pass; one
  // that stores after this pass finds its token dead (`auth-relay.ts`).
  await endSessionsOf(client, userId, email, keep);
}

/** Deletes the account, or answers why it may not, having touched nothing. */
export async function deleteAccount(
  client: SqlClient,
  idp: AccountIdentity,
  UserPoolId: string,
  // `username` is the caller's own pool username, which a profile whose address no longer matches
  // the row's is reached by alone; `session`, the one they ask with, ended last.
  account: { userId: string; email: string; username?: string; session?: string },
): Promise<'deleted' | 'demo' | 'sole_super_admin'> {
  const { userId, email, session } = account;
  const also = account.username === undefined ? [] : [account.username];
  // A row already gone is a deletion that stopped before its identity: nothing to refuse.
  const [row] = (await client.query<{ role: string }>(ROLE, [userId])).rows;
  if (row?.role === 'demo') return 'demo';
  if (await soleSuperAdmin(client, userId)) return 'sole_super_admin';

  // SESSIONS FIRST (ASVS 5.0.0 7.4.2), all but the caller's own: a deletion cut short is finished by
  // asking again, which takes a session.
  await signOutEverywhere(client, idp, UserPoolId, account, also, session);

  await deleteRows(client, userId, undefined, session);

  // THE IDENTITY LAST: while it stands, its holder can sign in and ask again.
  await deleteIdentities(idp, UserPoolId, email, also);
  // AND THE ROWS ONCE MORE, for an open window's gate that provisioned between the two; one that
  // writes after this pass finds the identity gone and takes its write back (`authorize.ts`).
  await deleteRows(client, userId, email, session);
  if (session !== undefined) await endSession(client, session);
  return 'deleted';
}
