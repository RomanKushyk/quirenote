// `POST /admin/users/{id}/approve` and `/reject` — the two routes a super-admin rules with —
// `/enable`, which undoes an account's rejection, and `DELETE /admin/users/{id}`, the deletion an
// account holder asks the operator for. An account disabled, enabled or deleted here is mailed its
// notice through `notify.ts`. An account whose deletion is scheduled is never disabled, so the
// disabled letter, which says the data is kept, stays true.
//
// APPROVE IS A COGNITO WRITE, NOT A STATUS FLIP. `user_id` holds the Cognito `sub` and the row was
// written before any identity existed, so approval MINTS the identity and REKEYS the row onto it —
// replaced rather than updated, because a DSQL primary key is immutable and changing one is a
// delete and an insert. A pending row owns nothing, so that disturbs no foreign key. It is also
// where the monthly active user is spent and the one invitation goes out, which is what makes
// approval the verification step (*Auth model*). REJECT DEPENDS ON THE ROW: an `active` account,
// which owns a dataset, is a status, a disable and a sign-out; a `pending` application is
// deleted, and the identity under its address with it. DELETE TAKES A DECIDED ACCOUNT through the
// deletion's core (`account-delete.ts`) in purge's order, the row last.
//
// The list a ruling starts from, `GET /admin/users`, is `admin-users.ts`'s, served from this
// function past the same gate.
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminGetUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { settingsOf } from '@quirenote/core/settings';

import { deleteIdentities, deleteRows, keyedBySub, signOutEverywhere } from './account-delete';
import { LIST_ROUTE, listUsers } from './admin-users';
import {
  FORBIDDEN,
  NO_APPLICATION,
  PENDING,
  REJECTED as REJECTED_APPLICANT,
  SCHEDULED,
  TERMS,
  authorize,
  presentedIn,
  superAdminOnly,
} from './authorize';
import { connect } from './dsql';
import {
  CSRF,
  INTERNAL,
  INVALID,
  NOT_AUTHORIZED,
  type ApiEvent,
  type ApiResult,
  type Declared,
  canonicalUuid,
  json,
} from './http';
import { loggable } from './log';
import type { SqlClient } from './migrate';
import { type Notifier, notifier, notify } from './notify';
import { ACCOUNT, giveDataset } from './provision';
import { endSessionsOf } from './session';

export const APPROVE_ROUTE = 'POST /admin/users/{id}/approve';
export const REJECT_ROUTE = 'POST /admin/users/{id}/reject';
export const DELETE_ROUTE = 'DELETE /admin/users/{id}';
export const ENABLE_ROUTE = 'POST /admin/users/{id}/enable';

type UserAttribute = { Name?: string; Value?: string };

/** `adminGetUser` is asked three things: WHICH `sub` holds an address already taken, since
 *  `AdminCreateUser` answers `UsernameExistsException` without handing back the one it made;
 *  whether anybody has PROVED they hold it, which `UserStatus` says; and `Enabled`, which
 *  `UserStatus` cannot stand in for, since a disabled account keeps its status. `adminEnableUser`
 *  only undoes this file's own disable; the last two serve a decline once its row is gone. */
export type IdentityClient = {
  adminCreateUser(input: {
    UserPoolId: string;
    Username: string;
    UserAttributes: { Name: string; Value: string }[];
    // The literal, not `string[]`: the SDK types this as an enum and a widening stops compiling.
    DesiredDeliveryMediums?: ['EMAIL'];
  }): Promise<{ User?: { Attributes?: UserAttribute[] } }>;
  adminGetUser(input: {
    UserPoolId: string;
    Username: string;
  }): Promise<{ UserAttributes?: UserAttribute[]; UserStatus?: string; Enabled?: boolean }>;
  adminDisableUser(input: { UserPoolId: string; Username: string }): Promise<unknown>;
  adminEnableUser(input: { UserPoolId: string; Username: string }): Promise<unknown>;
  adminDeleteUser(input: { UserPoolId: string; Username: string }): Promise<unknown>;
  adminUserGlobalSignOut(input: { UserPoolId: string; Username: string }): Promise<unknown>;
  listUsers(input: {
    UserPoolId: string;
    Filter: string;
    Limit: number;
    PaginationToken?: string;
  }): Promise<{ Users?: { Username?: string; UserStatus?: string }[]; PaginationToken?: string }>;
};

/** Each notice is asked for once its write has landed; a failure is logged and changes no answer. */
export type Notices = {
  notifier: Notifier;
  /** Milliseconds, as `Date.now`. */
  now: () => number;
};

const APPROVED = json(200, '{"status":"approved"}');
const REJECTED = json(200, '{"status":"rejected"}');
/** As the self-service deletion answers; RFC 9110 §9.3.5 lets a DELETE say what it did. */
const DELETED = json(200, '{"status":"deleted"}');
const ENABLED = json(200, '{"status":"enabled"}');
const NOT_FOUND = json(404, '{"error":"not_found"}');
// NOBODY RULES ON THEIR OWN ROW: rejecting yourself sets your row `rejected`, after which the gate
// refuses you, so only another super-admin's enable could undo it, and a sole one has nobody.
const SELF = json(409, '{"error":"self"}');
// Its own refusal rather than folded into "already decided", because the reason is different in
// kind and the caller has to tell them apart: approving a demo row would call `AdminCreateUser` on
// a fabricated address, spend a monthly active user and write to a mailbox whose bounce cannot be
// cleared. The role makes that structural rather than a screen's habit.
const DEMO = json(409, '{"error":"demo"}');
const ALREADY_DECIDED = json(409, '{"error":"already_decided"}');
// A DECLINE DELETES A PENDING APPLICATION ALREADY, and approval, not enable, admits one. Not the
// gate's `pending`, which the app reads as the caller's own application.
const UNDECIDED = json(409, '{"error":"undecided"}');
// THE HOLDER SCHEDULED THEIR OWN DELETION: a disable would break the cancel it promised and the
// letter that the data is kept. Not the gate's `scheduled`, which is about the caller.
const DELETION_SCHEDULED = json(409, '{"error":"deletion_scheduled"}');
// AN UNCONFIRMED ACCOUNT CLAIMED THE ADDRESS AND NEVER PROVED IT: Cognito holds a username as
// taken even for a sign-up nobody confirmed, so an open window lets anyone take one they do not
// hold. Its own refusal because the repair is outside this API — the account has to go.
const UNCLAIMED_IDENTITY = json(409, '{"error":"unclaimed_identity"}');

const GATE = [
  NOT_AUTHORIZED,
  CSRF,
  PENDING,
  REJECTED_APPLICANT,
  NO_APPLICATION,
  FORBIDDEN,
  TERMS,
  SCHEDULED,
] as const;

/** WHAT EACH ROUTE CAN ANSWER, and the only list of it — `openapi.ts` builds the document from
 *  here, and `openapi.test.ts` catches a constant added above and not added to it. They differ
 *  in the success body, in `unclaimed_identity`, which only approve can reach, `deletion_scheduled`,
 *  which only reject can, and in `undecided`,
 *  the pending row delete and enable refuse. Enable also answers `already_decided`, as the rulings
 *  do, for an account already on. */
export const RESPONSES: Record<string, readonly (ApiResult | Declared)[]> = {
  [APPROVE_ROUTE]: [
    APPROVED,
    ...GATE,
    INVALID,
    SELF,
    NOT_FOUND,
    DEMO,
    ALREADY_DECIDED,
    UNCLAIMED_IDENTITY,
    INTERNAL,
  ],
  [REJECT_ROUTE]: [
    REJECTED,
    ...GATE,
    INVALID,
    SELF,
    NOT_FOUND,
    DEMO,
    ALREADY_DECIDED,
    DELETION_SCHEDULED,
    INTERNAL,
  ],
  [DELETE_ROUTE]: [DELETED, ...GATE, INVALID, SELF, NOT_FOUND, DEMO, UNDECIDED, INTERNAL],
  [ENABLE_ROUTE]: [
    ENABLED,
    ...GATE,
    INVALID,
    SELF,
    NOT_FOUND,
    DEMO,
    UNDECIDED,
    ALREADY_DECIDED,
    INTERNAL,
  ],
};

/** The stamps AS TEXT, because pg's Date keeps milliseconds and they hold microseconds. */
const TARGET = `SELECT user_id, email, status, role, applied_at::text AS applied_at,
                       terms_version::text AS terms_version,
                       terms_accepted_at::text AS terms_accepted_at, settings,
                       deletion_due::text AS deletion_due
                  FROM app_user WHERE user_id = $1`;

/** `AND status = 'pending'` is not decoration: two approvals racing resolve to the SAME `sub`, so
 *  the loser's insert collides or aborts at `COMMIT`, the transaction rolls back and the winner's
 *  row is untouched — where an unguarded delete would have removed it. IT REPORTS ITSELF: a
 *  decline is this delete too, and one that won leaves `REPLACE` a free address. */
const REMOVE = `DELETE FROM app_user WHERE user_id = $1 AND status = 'pending' RETURNING user_id`;

/** `applied_at`, THE ACCEPTED TERMS AND THE SETTINGS ARE CARRIED OVER rather than restamped: a delete-and-insert
 *  is where what the pending row held that cannot be reconstructed goes missing. ONE STATEMENT
 *  WRITES BOTH HALVES OF THE DECISION PAIR, because `app_user_decided_ck` reads "not both null". */
const REPLACE = `INSERT INTO app_user (user_id, email, status, role, applied_at,
                                       decided_at, decided_by, terms_version, terms_accepted_at,
                                       settings)
                 VALUES ($1, $2, 'active', $3, $4::timestamptz, now(), $5, $6::date,
                         $7::timestamptz, $8)`;

/** GUARDED ON THE STATUS THAT WAS READ, for the reason `REMOVE` is: a reject racing an approve
 *  must not write over the row the approval just made. AND ON NO HOLD, as the hold is guarded on the
 *  status, so whichever of the two commits second is refused. NO ROWS MEANS THE ROW MOVED UNDER US,
 *  and `MOVED` says which way. `RETURNING` is `asset-delete.ts`'s rule. */
const DECIDE = `UPDATE app_user SET status = 'rejected', decided_at = now(), decided_by = $2
                WHERE user_id = $1 AND status = $3 AND deletion_due IS NULL
                RETURNING user_id`;
const MOVED = `SELECT status, deletion_due IS NOT NULL AS held FROM app_user WHERE user_id = $1`;

/** Guarded on `rejected`, as `DECIDE` is on the status it read. The decision pair names whoever
 *  ruled last, as a reject's does. */
const REINSTATE = `UPDATE app_user SET status = 'active', decided_at = now(), decided_by = $2
                   WHERE user_id = $1 AND status = 'rejected'
                   RETURNING user_id, deletion_due::text AS due`;

/** Read BY ADDRESS rather than by id, because the row this call was rekeying may now be keyed by
 *  another approve's `sub`, or be gone, deleted by a decline. */
const ROW_NOW = `SELECT status FROM app_user WHERE email = $1`;

const subOf = (attributes: UserAttribute[] | undefined): string | undefined =>
  attributes?.find((a) => a.Name === 'sub')?.Value;

type Target = {
  user_id: string;
  email: string;
  status: string;
  role: string;
  applied_at: string;
  terms_version: string | null;
  terms_accepted_at: string | null;
  settings: string | null;
  deletion_due: string | null;
};

/** `minted` IS WHAT THIS CALL MAY UNDO: an identity created here belongs to this approval and
 *  nothing refers to it yet, where an ADOPTED one is somebody else's and turning it off would
 *  disable an account that was just approved. */
async function identify(
  idp: IdentityClient,
  UserPoolId: string,
  email: string,
): Promise<{ sub: string | undefined; minted: boolean } | 'unclaimed'> {
  try {
    const made = await idp.adminCreateUser({
      UserPoolId,
      Username: email,
      UserAttributes: [
        { Name: 'email', Value: email },
        // APPROVAL IS THE VERIFICATION, and marking it verified is also what makes
        // forgot-password work afterwards.
        { Name: 'email_verified', Value: 'true' },
      ],
      // SUPPRESSING THE INVITATION IS A TRAP: a suppressed one, when accepted, leaves an account
      // in `FORCE_CHANGE_PASSWORD` that `ForgotPassword` refuses. The medium defaults to SMS.
      DesiredDeliveryMediums: ['EMAIL'],
    });
    return { sub: subOf(made.User?.Attributes), minted: true };
  } catch (err) {
    if ((err as { name?: string })?.name !== 'UsernameExistsException') throw err;
    // THE HALF-DONE STATE, AND THE ONLY WAY OUT IS THROUGH: an identity made and a row that did
    // not land leaves a `sub` nothing refers to, so approving again must finish the job rather
    // than report a duplicate. Same branch for an owner who signed up during an open window.
    const found = await idp.adminGetUser({ UserPoolId, Username: email });
    // WHAT SEPARATES THE OWNER FROM A STRANGER, and the only thing that can: `CONFIRMED` means
    // somebody received mail at the address, `FORCE_CHANGE_PASSWORD` is this system's own earlier
    // create, and `UNCONFIRMED` is neither — a claim nobody proved.
    if (found.UserStatus === 'UNCONFIRMED') return 'unclaimed';
    // APPROVAL OWNS "ON": a reject that failed leaves a DISABLED identity under a row still
    // `pending`, and this branch would otherwise write a flawless `active` row nobody can sign in
    // as. Safe here precisely because approve refuses every non-pending row.
    if (found.Enabled === false) {
      await idp.adminEnableUser({ UserPoolId, Username: email });
    }
    return { sub: subOf(found.UserAttributes), minted: false };
  }
}

/** Whether the address's row still wants its account ON — the one question both cleanups ask.
 *  `active` wants it, and so does `pending`, where disabling would break the retry that finishes a
 *  half-done approval. `rejected` does not, the address being unique; NOR DOES AN ABSENT ROW,
 *  since an open window lets an enabled orphan self-provision one. A READ THAT FAILS ANSWERS
 *  WANTED — the direction that leaves an account ON, because rejecting again retries a disable
 *  where an account wrongly turned off has no path back through this API. */
async function wanted(client: SqlClient, row: Target): Promise<boolean> {
  return client
    .query<{ status: string }>(ROW_NOW, [row.email])
    .then(({ rows }) => rows[0]?.status === 'active' || rows[0]?.status === 'pending')
    .catch((e: unknown) => {
      // The row's id, never the address it was looked up by (*Deployment*).
      console.error(`approve: could not read back what row ${row.user_id} holds`, loggable(e));
      return true;
    });
}

async function withdraw(
  client: SqlClient,
  idp: IdentityClient,
  UserPoolId: string,
  row: Target,
): Promise<void> {
  if (await wanted(client, row)) return;
  // Best effort: the caller must hear about the failure that actually sent us here.
  await idp.adminDisableUser({ UserPoolId, Username: row.email }).catch((e: unknown) => {
    console.error(`approve: could not disable the identity minted for row ${row.user_id}: ${e}`);
  });
}

/** Puts back the disable a reject made before it knew its own write would land. TWO THINGS MUST BE
 *  TRUE AND NEITHER IS ENOUGH ALONE: `live` says the account was ON WHEN THIS CALL READ IT, which
 *  an operator's out-of-band suspension fails, and the row must still WANT it, which a reject
 *  losing to ANOTHER reject fails. The price of `wanted`'s failed-read arm is paid here — a failed
 *  read cannot tell `rejected` from absent, so it accepts an enabled ORPHAN rather than strand an
 *  approved user on a failure that is not one. */
async function restore(
  client: SqlClient,
  idp: IdentityClient,
  UserPoolId: string,
  row: Target,
): Promise<void> {
  if (!(await wanted(client, row))) return;
  await idp.adminEnableUser({ UserPoolId, Username: row.email }).catch((e: unknown) => {
    // The ordinary applicant has no identity at all, so this is a no-op, not an error.
    if ((e as { name?: string })?.name === 'UserNotFoundException') return;
    console.error(
      `approve: could not re-enable row ${row.user_id} after losing the decision: ${e}`,
    );
  });
}

async function approveRow(
  client: SqlClient,
  idp: IdentityClient,
  UserPoolId: string,
  row: Target,
  decidedBy: string,
): Promise<ApiResult> {
  if (row.status !== 'pending') return ALREADY_DECIDED;

  const identity = await identify(idp, UserPoolId, row.email);
  if (identity === 'unclaimed') return UNCLAIMED_IDENTITY;
  const { sub, minted } = identity;
  if (!sub) {
    console.error(`approve: the pool returned no sub for ${row.user_id}`);
    // Untouched, so `withdraw` finds it `pending`: approving again is what recovers this.
    if (minted) await withdraw(client, idp, UserPoolId, row);
    return INTERNAL;
  }

  // `BEGIN` IS INSIDE THE TRY: past the mint, EVERY way out has to pass the cleanup.
  //
  // THE ACCOUNT AND THE DATASET ARE KEYED BY THE MINTED SUB, which is why they are written here and
  // not when the application was taken: the row is deleted and re-inserted, so either written
  // earlier would belong to an id that no longer exists — and its key to `app_user` being
  // `ON DELETE restrict` would refuse the delete outright.
  //
  // AND THIS TRANSACTION IS NOT `provision`'s, deliberately: a retry on `40001` would re-run
  // `REPLACE` against the row the winning approval just wrote, turning a loser that rolls back
  // cleanly into a `23505`. Nor is there anything for a retry to finish where another approval is
  // what caused the conflict — that transaction wrote both rows. A racing REJECT is the other way
  // in and a retry must not win that one either: the row reads `rejected`, and approving again
  // answering already-decided IS the ruling standing. Where the row is still `pending`, approving
  // again completes it, as it completes every other half-done state here.
  try {
    await client.query('BEGIN');
    const removed = await client.query<{ user_id: string }>(REMOVE, [row.user_id]);
    if (removed.rows.length === 0) {
      await client.query('ROLLBACK');
      if (minted) await withdraw(client, idp, UserPoolId, row);
      return ALREADY_DECIDED;
    }
    await client.query(REPLACE, [
      sub,
      row.email,
      row.role,
      row.applied_at,
      decidedBy,
      row.terms_version,
      row.terms_accepted_at,
      row.settings,
    ]);
    await client.query(ACCOUNT, [sub]);
    await giveDataset(client, sub);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (minted) await withdraw(client, idp, UserPoolId, row);
    throw err;
  }
  return APPROVED;
}

/** Every session of a rejected account (ASVS 5.0.0 7.4.2), a Google profile left unlinked included,
 *  which the disable misses. Past the decision: a failure is reported, rejecting again retries. */
async function endSessions(
  client: SqlClient,
  idp: IdentityClient,
  UserPoolId: string,
  row: Target,
): Promise<boolean> {
  try {
    const also = await keyedBySub(idp, UserPoolId, row.user_id);
    await signOutEverywhere(
      client,
      idp,
      UserPoolId,
      { userId: row.user_id, email: row.email },
      also,
    );
    return true;
  } catch (err) {
    console.error(
      `approve: row ${row.user_id} is rejected and its sessions may not have ended: ${err}`,
    );
    return false;
  }
}

async function rejectRow(
  client: SqlClient,
  idp: IdentityClient,
  UserPoolId: string,
  row: Target,
  decidedBy: string,
  notices: Notices,
): Promise<ApiResult> {
  // THE IDENTITY GOES FIRST, AND THE ORDER CHOOSES THE FAILURE DIRECTION: the other way round, a
  // disable failing after the row was written leaves a `rejected` row whose owner can still sign
  // in, and the retry answers "already decided" and repairs nothing.
  //
  // THE POOL IS ASKED ON EVERY REJECT, because Cognito owns the fact and the schema records none:
  // `status` stops standing in for it the moment a window opens, since somebody who applied BEFORE
  // it can sign up during it and hold an identity while the gate answers with their `pending` row.
  // `UserNotFoundException` is the absence and the only pool answer that is one.
  //
  // AND THE ACCOUNT IS READ BEFORE IT IS TOUCHED, so this call knows whether IT turned it off. The
  // row cannot say: it reads `rejected` whoever ruled, and `active` whether an approve won or an
  // operator suspended it by hand. THE ADDRESS FINDS IT BY ALIAS, not as the username — under
  // `UsernameAttributes: [email]` every account carries a UUID username, so this reaches every
  // LOCAL account however it was made, while a federated-only profile answers not-found
  // (*Auth model*; `docs/reference/COGNITO-POOL-PARAMS.md`).
  //
  // A HELD ACCOUNT IS REFUSED BEFORE ANY OF IT, and left exactly as it was. One disabled before the
  // two were kept apart and held since is the repair below.
  if (row.status === 'active' && row.deletion_due != null) return DELETION_SCHEDULED;
  const live = await idp
    .adminGetUser({ UserPoolId, Username: row.email })
    .then((found) => found.Enabled !== false)
    .catch((err: unknown) => {
      if ((err as { name?: string })?.name !== 'UserNotFoundException') throw err;
      console.log(`approve: ${row.user_id} is being rejected with no local identity to disable`);
      return false;
    });
  if (live) {
    await idp.adminDisableUser({ UserPoolId, Username: row.email }).catch((err: unknown) => {
      if ((err as { name?: string })?.name !== 'UserNotFoundException') throw err;
      console.log(`approve: row ${row.user_id} went between being read and being disabled`);
    });
  }

  // A ROW ALREADY `rejected` IS A REPAIR RATHER THAN A NO-OP, which makes "rule again" an answer
  // to every way an enabled identity or a session can outlive a rejection. What does not repeat is
  // the DECISION: `decided_at` and `decided_by` go on naming whoever ruled first. Such a row is a
  // suspended account, a declined application leaving none.
  if (row.status === 'rejected') {
    return (await endSessions(client, idp, UserPoolId, row)) ? ALREADY_DECIDED : INTERNAL;
  }

  // THE WRITE REPORTS ITSELF, or a reject that matched nothing answers success having changed
  // nothing. AND IT FAILS IN TWO SHAPES, so the repair hangs off the failure rather than one: DSQL
  // aborts a write-write conflict at commit, so a lost reject arrives as `40001` or as no rows.
  //
  // A PENDING APPLICATION IS DELETED, NOT DECIDED, owning no account and no dataset. The delete is
  // the point of no return: an approve that commits first leaves it nothing to match.
  const pending = row.status === 'pending';
  const undone = async (err: unknown) => {
    if (live) await restore(client, idp, UserPoolId, row);
    throw err;
  };
  // ITS SESSIONS BEFORE IT, while a failure can still be asked again: by the address, which alone
  // finds them, the row's id being a placeholder.
  if (pending) await endSessionsOf(client, row.user_id, row.email).catch(undone);
  const { rows } = await client
    .query<{ user_id: string }>(
      pending ? REMOVE : DECIDE,
      pending ? [row.user_id] : [row.user_id, decidedBy, row.status],
    )
    .catch(undone);
  if (rows.length === 0) {
    if (live) await restore(client, idp, UserPoolId, row);
    // A hold that landed after the read: the status reads as it did, and the row is held.
    if (!pending) {
      const [moved] = (await client.query<{ status: string; held: boolean }>(MOVED, [row.user_id]))
        .rows;
      if (moved?.status === row.status && moved.held) return DELETION_SCHEDULED;
    }
    console.error(`approve: reject matched no row for ${row.user_id}; it was decided elsewhere`);
    return ALREADY_DECIDED;
  }
  if (!pending) {
    // BEFORE THE SIGN-OUT, which may fail: rejecting again finds the row decided and sends nothing.
    const params = { disabledAt: new Date(notices.now()).toISOString() };
    await notify(notices.notifier, { kind: 'account-disabled', userId: row.user_id, params });
    return (await endSessions(client, idp, UserPoolId, row)) ? REJECTED : INTERNAL;
  }

  // THE ONE STEP NOTHING UNDOES COMES LAST, once the row delete has ruled out a racing approve. The
  // alias reaches a local account; a Google profile made in an open window answers only the filter.
  try {
    await deleteIdentities(idp, UserPoolId, row.email);
    // AND ITS SESSIONS ONCE MORE, for a sign-in that stored one while this ran.
    await endSessionsOf(client, row.user_id, row.email);
  } catch (err) {
    // NO CALL CAN RETRY THIS, the row being gone: an operator deletes what is left (*Auth model*).
    console.error(
      `approve: row ${row.user_id} is deleted and an identity or a session under it may not be: ${err}`,
    );
    return INTERNAL;
  }
  return REJECTED;
}

/** Undoes an `active` account's rejection, THE IDENTITY FIRST: a row write failing after it leaves
 *  an enabled identity every route still refuses, and enabling again finishes the job. */
async function enableRow(
  client: SqlClient,
  idp: IdentityClient,
  UserPoolId: string,
  row: Target,
  decidedBy: string,
  notices: Notices,
): Promise<ApiResult> {
  // An application is approved, not enabled.
  if (row.status === 'pending') return UNDECIDED;
  if (row.status !== 'rejected') return ALREADY_DECIDED;
  // Enabling an account already on succeeds in Cognito, so a retry needs no read first.
  await idp.adminEnableUser({ UserPoolId, Username: row.email }).catch((err: unknown) => {
    if ((err as { name?: string })?.name !== 'UserNotFoundException') throw err;
    console.log(`approve: ${row.user_id} is being enabled with no local identity to turn on`);
  });
  const { rows } = await client.query<{ due: string | null }>(REINSTATE, [row.user_id, decidedBy]);
  if (rows.length === 0) return ALREADY_DECIDED;
  // None for an account disabled before the two were kept apart and held since: the gate still
  // refuses it all but the cancel.
  if (rows[0].due == null) {
    const params = { enabledAt: new Date(notices.now()).toISOString() };
    await notify(notices.notifier, { kind: 'account-enabled', userId: row.user_id, params });
  }
  return ENABLED;
}

/** Sessions, identities, then THE ROWS LAST, as `purge.ts` orders them: the row is what asking
 *  again finds, so a deletion cut short goes on from there, and a row already gone finished. */
async function deleteUser(
  client: SqlClient,
  idp: IdentityClient,
  UserPoolId: string,
  row: Target,
  callerId: string,
  notices: Notices,
): Promise<ApiResult> {
  if (row.status === 'pending') return UNDECIDED;
  // WHO DELETES WHOM, before anything irreversible: the rows go, and the pool's trail names this
  // function. Ids, never the address (*Deployment*).
  console.log(`approve: ${callerId} is deleting the account of row ${row.user_id}`);
  const also = await keyedBySub(idp, UserPoolId, row.user_id);
  await signOutEverywhere(client, idp, UserPoolId, { userId: row.user_id, email: row.email }, also);
  await deleteIdentities(idp, UserPoolId, row.email, also);
  await deleteRows(client, row.user_id, row.email);
  // The row that held the address and the language is gone, so the notice carries both.
  await notify(notices.notifier, {
    kind: 'account-deleted-by-admin',
    userId: row.user_id,
    to: { address: row.email, language: settingsOf(row.settings).language },
    params: { deletedAt: new Date(notices.now()).toISOString() },
  });
  return DELETED;
}

export async function approve(
  client: SqlClient,
  idp: IdentityClient,
  event: ApiEvent,
  notices: Notices,
): Promise<ApiResult> {
  // THE WHOLE BODY IS INSIDE THE CATCH, THE GATE INCLUDED: `authorize` reads the cluster, so a
  // gate left outside would throw past `handler` and reach the caller as API Gateway's own 502.
  try {
    // THE GATE FIRST, BEFORE THE ROUTE OR THE PATH IS READ: nothing at all is done for a caller
    // the row does not admit.
    const gate = superAdminOnly(await authorize(client, event));
    if ('refusal' in gate) return gate.refusal;

    const routeKey = event.routeKey;
    if (routeKey === LIST_ROUTE) return await listUsers(client, event);
    if (
      routeKey !== APPROVE_ROUTE &&
      routeKey !== REJECT_ROUTE &&
      routeKey !== DELETE_ROUTE &&
      routeKey !== ENABLE_ROUTE
    ) {
      return INVALID;
    }

    // FOLDED BEFORE IT IS COMPARED TO ANYTHING, and the guard below is why: a `uuid` column
    // compares canonically, so unfolded the self check is skipped by an id typed in capitals.
    const id = canonicalUuid(event.pathParameters?.id);
    if (id === undefined) return INVALID;

    // BEFORE THE ROW IS EVEN READ, because the state it prevents has no repair in code.
    if (id === gate.caller.userId) return SELF;

    const UserPoolId = process.env.USER_POOL_ID;
    if (!UserPoolId) {
      console.error('approve: USER_POOL_ID is not set on this function');
      return INTERNAL;
    }

    const { rows } = await client.query<Target>(TARGET, [id]);
    const row = rows[0];
    if (row === undefined) return NOT_FOUND;
    // ASKED BEFORE ANYTHING IRREVERSIBLE, approve's mint and the deletes alike.
    if (row.role === 'demo') return DEMO;

    if (routeKey === DELETE_ROUTE) {
      return await deleteUser(client, idp, UserPoolId, row, gate.caller.userId, notices);
    }
    if (routeKey === ENABLE_ROUTE) {
      return await enableRow(client, idp, UserPoolId, row, gate.caller.userId, notices);
    }
    return routeKey === APPROVE_ROUTE
      ? await approveRow(client, idp, UserPoolId, row, gate.caller.userId)
      : await rejectRow(client, idp, UserPoolId, row, gate.caller.userId, notices);
  } catch (err) {
    // LOGGED, NOT RETURNED: the caller gets no constraint name.
    console.error('approve failed', loggable(err));
    return INTERNAL;
  }
}

const identityClient = new CognitoIdentityProviderClient({});
const sdk: IdentityClient = {
  adminCreateUser: (input) => identityClient.send(new AdminCreateUserCommand(input)),
  adminGetUser: (input) => identityClient.send(new AdminGetUserCommand(input)),
  adminDisableUser: (input) => identityClient.send(new AdminDisableUserCommand(input)),
  adminEnableUser: (input) => identityClient.send(new AdminEnableUserCommand(input)),
  adminDeleteUser: (input) => identityClient.send(new AdminDeleteUserCommand(input)),
  adminUserGlobalSignOut: (input) => identityClient.send(new AdminUserGlobalSignOutCommand(input)),
  listUsers: (input) => identityClient.send(new ListUsersCommand(input)),
};

export async function handler(event: ApiEvent): Promise<ApiResult> {
  const shown = presentedIn(event);
  if ('statusCode' in shown) return shown;

  // A connection failure answers rather than throws, as the applications endpoint's does.
  const client = await connect().catch((err: unknown) => {
    console.error('approve connect failed', err);
    return undefined;
  });
  if (client === undefined) return INTERNAL;
  // As the relay's: a dropped connection is emitted too, and unheard it ends the process before a
  // decline has put its disable back.
  client.on('error', () => undefined);

  try {
    return await approve(client, sdk, event, { notifier, now: Date.now });
  } finally {
    await client.end().catch((err: unknown) => console.error('approve disconnect failed', err));
  }
}
